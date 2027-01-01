import type { StageName } from '../domain/types';

/**
 * System One decision request (Clef family): a state plus typed questions.
 * The model returns a probability for every allowed option of every question.
 */
export interface AiDecisionRequest {
  stage: StageName;
  model: string;
  state: string | Record<string, unknown>;
  questions: Record<string, unknown>;
}

/**
 * System One extraction request (Clairic family): a state plus typed fields.
 * The model returns a typed value and confidence score per field.
 */
export interface AiExtractionRequest {
  stage: StageName;
  model: string;
  state: string;
  referenceDate?: string;
  fields: Record<string, unknown>;
}

/**
 * Minimal model gateway used by the pipeline. Stages depend only on this
 * interface, so the backing provider (Workers AI, another vendor, a local
 * model, or a test double) can be swapped without touching pipeline logic.
 */
export interface AiProvider {
  /** Runs a System One decision/classification model and returns its raw `answers` payload. */
  decide(request: AiDecisionRequest): Promise<unknown>;
  /** Runs a System One extraction model and returns its raw `answers` payload. */
  extract(request: AiExtractionRequest): Promise<unknown>;
}

export class AiProviderError extends Error {
  readonly retryable: boolean;

  constructor(message: string, options: { retryable?: boolean; cause?: unknown } = {}) {
    super(message, { cause: options.cause });
    this.name = 'AiProviderError';
    this.retryable = options.retryable ?? true;
  }
}
