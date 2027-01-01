import type { WorkersAiBinding } from './ai/workers-ai';
import type { PipelineConfigEnv } from './pipeline/config';

/** Worker bindings and configuration used by the app. */
export interface AppEnv extends PipelineConfigEnv {
  DB: D1Database;
  AI?: WorkersAiBinding;
  /** When set, /v1/* requires this key via `Authorization: Bearer` or `X-API-Key`. */
  API_KEY?: string;
  /** Encrypts stored Firefly III API tokens (AES-256-GCM, key derived from this secret). */
  TOKEN_ENCRYPTION_KEY?: string;
}
