import type { FireflyCategoryRecord } from '../domain/firefly';
import { detectOtp } from '../domain/otp-guard';
import type {
  ClassificationResult,
  DecisionResult,
  MessageOutcome,
  MessageRecord,
  RawExtraction,
  StageTrace,
} from '../domain/types';
import { validateExtraction, type ValidationResult } from '../domain/validation';
import type { PipelineConfig } from './config';
import { StageError, type StageContext } from './stage-runner';
import { runClassificationStage } from './stages/classification';
import { runDecisionStage } from './stages/decision';
import { runExtractionStage } from './stages/extraction';

export interface PipelineResult {
  outcome: MessageOutcome;
  decision: DecisionResult;
  classification: ClassificationResult | null;
  extraction: RawExtraction | null;
  validation: ValidationResult | null;
  trace: StageTrace[];
}

export interface PipelineOptions {
  /** Synced Firefly III categories; when present, classification chooses one. */
  categories?: FireflyCategoryRecord[];
}

/** Thrown when any stage fails after its retries; carries completed stage traces. */
export class PipelineFailure extends Error {
  readonly trace: StageTrace[];

  constructor(message: string, trace: StageTrace[], cause?: unknown) {
    super(message, { cause });
    this.name = 'PipelineFailure';
    this.trace = trace;
  }
}

/**
 * Orchestrates the multi-stage pipeline:
 *   deterministic OTP guard -> decision -> (not a transaction: stop) -> classification -> extraction -> validation
 * Each stage calls the model independently and can be reconfigured or replaced
 * without changing the others. OTP/verification-code messages are resolved
 * deterministically and never sent to any model.
 */
export async function runPipeline(
  message: MessageRecord,
  ctx: StageContext,
  config: PipelineConfig,
  options: PipelineOptions = {},
): Promise<PipelineResult> {
  const trace: StageTrace[] = [];
  try {
    const otp = detectOtp(message.body);
    if (otp) {
      trace.push({
        stage: 'decision',
        model: 'deterministic-otp-guard',
        status: 'skipped',
        attempts: 0,
        durationMs: 0,
      });
      return {
        outcome: 'not_transaction',
        decision: {
          isTransaction: false,
          confidence: 1,
          reason: `Deterministic OTP guard matched (${otp.reason}); no AI model was called`,
          guard: 'otp',
        },
        classification: null,
        extraction: null,
        validation: null,
        trace,
      };
    }

    const decision = await runDecisionStage(message, ctx, config.models.decision);
    trace.push(decision.trace);
    if (!decision.result.isTransaction) {
      return {
        outcome: 'not_transaction',
        decision: decision.result,
        classification: null,
        extraction: null,
        validation: null,
        trace,
      };
    }

    const classification = await runClassificationStage(
      message,
      ctx,
      config.models.classification,
      options.categories ?? [],
    );
    trace.push(classification.trace);

    const extraction = await runExtractionStage(message, ctx, config.models.extraction);
    trace.push(extraction.trace);

    const validation = validateExtraction({
      message: { receivedAt: message.receivedAt, metadata: message.metadata },
      decision: decision.result,
      classification: classification.result,
      extraction: extraction.result,
      defaultCurrency: config.defaultCurrency,
      acceptThreshold: config.acceptThreshold,
    });

    return {
      outcome: validation.status,
      decision: decision.result,
      classification: classification.result,
      extraction: extraction.result,
      validation,
      trace,
    };
  } catch (err) {
    if (err instanceof StageError) trace.push(err.trace);
    const text = err instanceof Error ? err.message : String(err);
    throw new PipelineFailure(text, trace, err);
  }
}
