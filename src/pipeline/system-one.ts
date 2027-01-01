import { z } from 'zod';

/**
 * Model-reported confidence. Accepts 0-1, percentages (0-100), or numeric
 * strings; missing values stay undefined so callers can fall back to
 * probabilities, and anything invalid falls back to 0 rather than failing.
 */
export const confidenceField = z.preprocess(
  (value) => {
    if (value === undefined || value === null) return undefined;
    if (typeof value === 'string') {
      const trimmed = value.trim().replace(/%$/, '');
      if (trimmed === '') return 0;
      const parsed = Number(trimmed);
      if (!Number.isFinite(parsed)) return 0;
      return parsed > 1 && parsed <= 100 ? parsed / 100 : parsed;
    }
    if (typeof value === 'number' && Number.isFinite(value) && value > 1 && value <= 100) {
      return value / 100;
    }
    return value;
  },
  z.number().min(0).max(1).optional().catch(0),
);

/**
 * Coerces common model quirks into a single string: arrays collapse to their
 * first non-empty string element, and numbers/booleans become strings.
 */
export function firstStringValue(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      const candidate = firstStringValue(item);
      if (candidate !== null && candidate.trim() !== '') return candidate;
    }
    return null;
  }
  return null;
}

/** One System One `choice` question answer, as returned by Clef models. */
export const choiceAnswerSchema = z.object({
  type: z.string().optional(),
  choice: z.preprocess(firstStringValue, z.string()),
  probabilities: z.record(z.string(), z.number()).optional(),
  confidence: confidenceField,
});

export type ChoiceAnswer = z.infer<typeof choiceAnswerSchema>;

export interface NormalizedChoiceAnswer {
  choice: string;
  /** Confidence in [0, 1]: reported confidence, else probability of the chosen option, else 0. */
  confidence: number;
  probabilities?: Record<string, number>;
  /** Human-readable probability breakdown, or empty string when none was returned. */
  summary: string;
}

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

/** Deterministically normalizes a Clef choice answer. */
export function normalizeChoiceAnswer(answer: ChoiceAnswer): NormalizedChoiceAnswer {
  const probabilities: Record<string, number> = {};
  for (const [option, probability] of Object.entries(answer.probabilities ?? {})) {
    probabilities[option] = clamp01(probability);
  }
  const hasProbabilities = Object.keys(probabilities).length > 0;
  const choice = answer.choice.trim();
  const confidence = clamp01(answer.confidence ?? probabilities[choice] ?? 0);
  const summary = Object.entries(probabilities)
    .map(([option, probability]) => `${option}=${probability}`)
    .join(', ');
  return {
    choice,
    confidence,
    ...(hasProbabilities ? { probabilities } : {}),
    summary,
  };
}
