import { AiProviderError, type AiProvider } from './ai/provider';
import { createWorkersAiProvider } from './ai/workers-ai';
import type { AppEnv } from './env';
import { loadPipelineConfig } from './pipeline/config';
import type { ProcessorDeps } from './services/processor';

/**
 * Injectable seams for tests and embedding. Production uses the Worker
 * bindings and real clock; tests supply a scripted AiProvider.
 */
export interface AppDependencies {
  ai?: AiProvider;
  now?: () => number;
  generateId?: () => string;
  sleep?: (ms: number) => Promise<void>;
  /** Injectable fetch for Firefly III HTTP calls in tests. */
  fetch?: typeof fetch;
}

function defaultSleep(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

function resolveAiProvider(env: AppEnv, deps: AppDependencies): AiProvider {
  if (deps.ai) return deps.ai;
  if (env.AI) return createWorkersAiProvider(env.AI);
  // Defer the failure to processing time so the message is marked failed with
  // a clear error instead of the request crashing before it is stored.
  const unavailable = () =>
    Promise.reject(
      new AiProviderError('Workers AI binding "AI" is not configured for this Worker', {
        retryable: false,
      }),
    );
  return { decide: unavailable, extract: unavailable };
}

export function resolveProcessorDeps(env: AppEnv, deps: AppDependencies): ProcessorDeps {
  return {
    ai: resolveAiProvider(env, deps),
    config: loadPipelineConfig(env),
    now: deps.now ?? Date.now,
    generateId: deps.generateId ?? (() => crypto.randomUUID()),
    sleep: deps.sleep ?? defaultSleep,
    fetch: deps.fetch,
  };
}
