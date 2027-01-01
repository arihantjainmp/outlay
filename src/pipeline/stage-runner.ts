import type { z } from 'zod';
import { AiProviderError, type AiProvider } from '../ai/provider';
import type { StageName, StageTrace } from '../domain/types';

export interface StageContext {
  ai: AiProvider;
  /** Extra attempts after the first on model errors or invalid output. */
  retries: number;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

export interface StageRun<T> {
  result: T;
  trace: StageTrace;
}

/** Thrown when a stage exhausts its attempts; carries the trace for persistence. */
export class StageError extends Error {
  readonly trace: StageTrace;

  constructor(message: string, trace: StageTrace, cause?: unknown) {
    super(message, { cause });
    this.name = 'StageError';
    this.trace = trace;
  }
}

export interface StageParams<T> {
  stage: StageName;
  model: string;
  schema: z.ZodType<T>;
  /** Executes one model call and returns the raw payload to validate. */
  invoke: () => Promise<unknown>;
}

/**
 * Runs one model-backed stage: invokes the model, validates the output against
 * the stage schema, and retries on provider errors or invalid output with
 * bounded exponential backoff.
 */
export async function runStage<T>(ctx: StageContext, params: StageParams<T>): Promise<StageRun<T>> {
  const startedAt = ctx.now();
  let attempts = 0;
  let lastError: unknown;
  let lastMessage = 'unknown error';

  for (let attempt = 0; attempt <= ctx.retries; attempt++) {
    attempts++;
    try {
      const raw = await params.invoke();
      const parsed = params.schema.safeParse(raw);
      if (parsed.success) {
        return {
          result: parsed.data,
          trace: {
            stage: params.stage,
            model: params.model,
            status: 'ok',
            attempts,
            durationMs: Math.max(0, ctx.now() - startedAt),
          },
        };
      }
      lastMessage = `invalid ${params.stage} output: ${parsed.error.issues
        .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
        .join('; ')}`;
    } catch (err) {
      lastError = err;
      lastMessage = err instanceof Error ? err.message : String(err);
      if (err instanceof AiProviderError && !err.retryable) break;
    }
    if (attempt < ctx.retries) {
      await ctx.sleep(Math.min(250 * 2 ** attempt, 2_000));
    }
  }

  const trace: StageTrace = {
    stage: params.stage,
    model: params.model,
    status: 'error',
    attempts,
    durationMs: Math.max(0, ctx.now() - startedAt),
    error: lastMessage,
  };
  throw new StageError(`${params.stage} stage failed after ${attempts} attempt(s): ${lastMessage}`, trace, lastError);
}
