import { normalizeCurrency } from '../domain/money';
import type { StageName } from '../domain/types';

export interface PipelineConfig {
  /**
   * Model id per stage; each stage can be pointed at a different model
   * independently. Decision and classification use System One decision models
   * (Clef family); extraction uses a System One extraction model (Clairic family).
   */
  models: Record<StageName, string>;
  defaultCurrency: string;
  /** Overall confidence at or above which a valid extraction is auto-accepted. */
  acceptThreshold: number;
  /** Extra attempts per stage call on transient failures or invalid model output. */
  stageRetries: number;
}

export interface PipelineConfigEnv {
  AI_MODEL_DECISION?: string;
  AI_MODEL_CLASSIFICATION?: string;
  AI_MODEL_EXTRACTION?: string;
  DEFAULT_CURRENCY?: string;
  ACCEPT_CONFIDENCE?: string;
  AI_STAGE_RETRIES?: string;
}

export const DEFAULT_STAGE_MODELS: Record<StageName, string> = {
  decision: '@cf/cloudflare/clef-2',
  classification: '@cf/cloudflare/clef-2',
  extraction: '@cf/cloudflare/clairic',
};

function readNumber(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function loadPipelineConfig(env: PipelineConfigEnv): PipelineConfig {
  return {
    models: {
      decision: env.AI_MODEL_DECISION?.trim() || DEFAULT_STAGE_MODELS.decision,
      classification: env.AI_MODEL_CLASSIFICATION?.trim() || DEFAULT_STAGE_MODELS.classification,
      extraction: env.AI_MODEL_EXTRACTION?.trim() || DEFAULT_STAGE_MODELS.extraction,
    },
    defaultCurrency: normalizeCurrency(env.DEFAULT_CURRENCY) ?? 'USD',
    acceptThreshold: readNumber(env.ACCEPT_CONFIDENCE, 0.8, 0, 1),
    stageRetries: Math.floor(readNumber(env.AI_STAGE_RETRIES, 1, 0, 5)),
  };
}
