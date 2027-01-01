import {
  AiProviderError,
  type AiDecisionRequest,
  type AiExtractionRequest,
  type AiProvider,
} from './provider';

export interface WorkersAiBinding {
  run(model: string, inputs: Record<string, unknown>): Promise<unknown>;
}

/** Errors that will not succeed on retry (bad model id, deprecation, invalid request). */
function isPermanentModelError(message: string): boolean {
  return /deprecated|not found|does not exist|no such model|unauthorized|authentication|unknown options|unknown field|invalid (input|request|field)/i.test(
    message,
  );
}

async function invokeModel(
  ai: WorkersAiBinding,
  model: string,
  inputs: Record<string, unknown>,
): Promise<unknown> {
  try {
    return await ai.run(model, inputs);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new AiProviderError(`Workers AI request failed (${model}): ${message}`, {
      retryable: !isPermanentModelError(message),
      cause: err,
    });
  }
}

/**
 * Workers AI implementation of AiProvider.
 * - `decide` calls System One decision/classification models (Clef family, e.g. `@cf/cloudflare/clef-2`).
 * - `extract` calls System One extraction models (e.g. `@cf/cloudflare/clairic`).
 */
export function createWorkersAiProvider(ai: WorkersAiBinding): AiProvider {
  return {
    async decide(request: AiDecisionRequest): Promise<unknown> {
      const raw = await invokeModel(ai, request.model, {
        state: request.state,
        questions: request.questions,
      });
      return unwrapSystemOnePayload(raw, request.stage);
    },

    async extract(request: AiExtractionRequest): Promise<unknown> {
      const inputs: Record<string, unknown> = {
        state: request.state,
        fields: request.fields,
      };
      if (request.referenceDate) inputs.reference_date = request.referenceDate;
      const raw = await invokeModel(ai, request.model, inputs);
      return unwrapSystemOnePayload(raw, request.stage);
    },
  };
}

/**
 * System One models respond with `{ model, answers, usage }`. Workers AI can
 * also wrap that in a `{ result }` or `{ response }` envelope; normalize both.
 */
export function unwrapSystemOnePayload(raw: unknown, stage: string): unknown {
  if (!raw || typeof raw !== 'object') {
    throw new AiProviderError(`Unexpected System One response at stage "${stage}"`);
  }
  const record = raw as Record<string, unknown>;
  for (const key of ['result', 'response'] as const) {
    const inner = record[key];
    if (inner && typeof inner === 'object' && !Array.isArray(inner)) return inner;
  }
  return record;
}
