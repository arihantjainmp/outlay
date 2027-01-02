import { env as testEnv } from 'cloudflare:test';
import type { AiDecisionRequest, AiExtractionRequest, AiProvider } from '../src/ai/provider';
import { AiProviderError } from '../src/ai/provider';
import type { AppEnv } from '../src/env';
import type { StageName } from '../src/domain/types';
import { sha256Hex } from '../src/domain/hash';
import type { AppHono } from '../src/http/types';

export const noSleep = async (_ms: number): Promise<void> => {};
export const TEST_SESSION_TOKEN = 'test-session-token';

/** Clears all application tables and seeds a default test account/session. */
export async function resetDatabase(db: D1Database): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM admin_audit_logs'),
    db.prepare('DELETE FROM signup_invites'),
    db.prepare('DELETE FROM system_settings'),
    db.prepare('DELETE FROM agent_audit_logs'),
    db.prepare('DELETE FROM oauth_refresh_tokens'),
    db.prepare('DELETE FROM oauth_grants'),
    db.prepare('DELETE FROM oauth_authorization_codes'),
    db.prepare('DELETE FROM oauth_authorization_requests'),
    db.prepare('DELETE FROM recurring_occurrences'),
    db.prepare('DELETE FROM recurring_transactions'),
    db.prepare('DELETE FROM fx_rates'),
    db.prepare('DELETE FROM budget_overrides'),
    db.prepare('DELETE FROM budgets'),
    db.prepare('DELETE FROM transaction_idempotency'),
    db.prepare('DELETE FROM transactions'),
    db.prepare('DELETE FROM pipeline_runs'),
    db.prepare('DELETE FROM messages'),
    db.prepare('DELETE FROM categories'),
    db.prepare('DELETE FROM api_tokens'),
    db.prepare('DELETE FROM oauth_clients'),
    db.prepare('DELETE FROM sessions'),
    db.prepare('DELETE FROM users'),
  ]);
  const now = Date.now();
  const tokenHash = await sha256Hex(TEST_SESSION_TOKEN);
  await db.batch([
    db
      .prepare(
        `INSERT INTO users (id, email, password_hash, display_name, base_currency, created_at, updated_at)
         VALUES ('test-user', 'test@example.com', 'unused', 'Test User', 'USD', ?, ?)`,
      )
      .bind(now, now),
    db
      .prepare(
        `INSERT INTO sessions (token_hash, user_id, expires_at, created_at, last_seen_at)
         VALUES (?, 'test-user', ?, ?, ?)`,
      )
      .bind(tokenHash, now + 365 * 24 * 60 * 60 * 1000, now, now),
  ]);
}

export function makeEnv(overrides: Partial<AppEnv> = {}): AppEnv {
  // Copy only the D1 binding: D1Database methods live on the prototype, so a
  // shallow spread of the binding object would break them.
  return {
    DB: testEnv.DB,
    DEFAULT_CURRENCY: 'USD',
    ...overrides,
  };
}

export type AiCallRequest =
  | ({ kind: 'decide' } & AiDecisionRequest)
  | ({ kind: 'extract' } & AiExtractionRequest);

export type StageResponder = (request: AiCallRequest) => unknown | Promise<unknown>;

export interface FakeAi extends AiProvider {
  calls: AiCallRequest[];
  set(stage: StageName, responder: StageResponder): void;
}

/**
 * Scripted AiProvider. Responders are keyed by pipeline stage. Each call is
 * recorded with its `kind` (chat / decision / extraction) so tests can inspect
 * the exact model inputs. A plain value is returned as-is; a function receives
 * the call request.
 */
export function createFakeAi(initial: Partial<Record<StageName, unknown>> = {}): FakeAi {
  const responders = new Map<StageName, StageResponder>();
  const register = (stage: StageName, responder: StageResponder | unknown) => {
    responders.set(stage, typeof responder === 'function' ? (responder as StageResponder) : () => responder);
  };
  for (const stage of ['decision', 'classification', 'extraction'] as const) {
    if (initial[stage] !== undefined) register(stage, initial[stage]);
  }
  const calls: AiCallRequest[] = [];
  const respond = (request: AiCallRequest) => {
    calls.push(request);
    const responder = responders.get(request.stage);
    if (!responder) {
      throw new AiProviderError(`no scripted responder for stage "${request.stage}"`, { retryable: false });
    }
    return responder(request);
  };
  return {
    calls,
    set(stage, responder) {
      register(stage, responder);
    },
    async decide(request) {
      return respond({ kind: 'decide', ...request });
    },
    async extract(request) {
      return respond({ kind: 'extract', ...request });
    },
  };
}

export const TRANSACTION_SMS = {
  sender: '+15551234567',
  body: 'Your card ending 1234 was charged $45.60 at Whole Foods on 2026-12-29.',
  timestamp: '2026-12-30T18:22:00Z',
  metadata: { location: 'San Francisco, CA' },
};

/** Shape returned by a Clef System One decision model (one choice question). */
export function decisionResponse(
  choice: 'transaction' | 'not_transaction',
  confidence: number,
): Record<string, unknown> {
  const other = choice === 'transaction' ? 'not_transaction' : 'transaction';
  return {
    model: 'clef-test',
    answers: {
      is_transaction: {
        type: 'choice',
        choice,
        probabilities: { [choice]: confidence, [other]: Number((1 - confidence).toFixed(4)) },
        confidence,
      },
    },
    usage: {},
  };
}

/** Shape returned by a Clef System One classification model (one choice question). */
export function classificationResponse(choice: string, confidence: number): Record<string, unknown> {
  const other = choice === 'unknown' ? 'expense' : 'unknown';
  return {
    model: 'clef-test',
    answers: {
      transaction_type: {
        type: 'choice',
        choice,
        probabilities: { [choice]: confidence, [other]: Number((1 - confidence).toFixed(4)) },
        confidence,
      },
    },
    usage: {},
  };
}

export type ExtractionFieldName =
  | 'amount'
  | 'currency'
  | 'merchant'
  | 'transaction_date'
  | 'account'
  | 'card_last4'
  | 'direction'
  | 'category'
  | 'reference'
  | 'balance'
  | 'notes';

export interface ExtractionOverrides {
  amount?: number | string | null;
  currency?: string | null;
  merchant?: string | null;
  transaction_date?: string | number | null;
  account?: string | null;
  card_last4?: string | number | null;
  direction?: string | null;
  category?: string | null;
  reference?: string | null;
  balance?: number | string | null;
  notes?: string | null;
  /** Confidence used for every field unless overridden in `confidences`. */
  confidence?: number;
  confidences?: Partial<Record<ExtractionFieldName, number>>;
}

const DEFAULT_EXTRACTION_VALUES: Record<ExtractionFieldName, string | number | null> = {
  amount: 45.6,
  currency: 'USD',
  merchant: 'Whole Foods',
  transaction_date: '2026-12-29',
  account: 'Visa',
  card_last4: '1234',
  direction: 'debit',
  category: 'groceries',
  reference: 'TXN-99881',
  balance: 1200.5,
  notes: null,
};

/** Shape returned by a Clairic System One extraction model (typed field answers). */
export function extractionResponse(overrides: ExtractionOverrides = {}): Record<string, unknown> {
  const { confidence = 0.95, confidences, ...values } = overrides;
  const merged: Record<ExtractionFieldName, string | number | null> = {
    ...DEFAULT_EXTRACTION_VALUES,
    ...values,
  };
  const answers: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(merged) as Array<[ExtractionFieldName, string | number | null]>) {
    const fieldConfidence = confidences?.[key] ?? confidence;
    const type =
      key === 'amount' || key === 'balance'
        ? 'number'
        : key === 'transaction_date'
          ? 'date'
          : key === 'direction' || key === 'category'
            ? 'enum'
            : 'text';
    const pNull = value === null ? fieldConfidence : Number((1 - fieldConfidence).toFixed(4));
    if (type === 'date') {
      answers[key] = { type, value, guess: value, p_null: pNull, confidence: fieldConfidence };
    } else {
      answers[key] = {
        type,
        value,
        valid: true,
        complete: true,
        p_null: pNull,
        confidence: fieldConfidence,
      };
    }
  }
  return { model: 'clairic-test', answers, truncated: false };
}

export function defaultStages() {
  return {
    decision: decisionResponse('transaction', 0.98),
    classification: classificationResponse('expense', 0.97),
    extraction: extractionResponse(),
  };
}

export interface ApiOptions {
  body?: unknown;
  headers?: Record<string, string>;
  ctx?: ExecutionContext;
  /** Set false to omit the default test session Authorization header. */
  auth?: boolean;
}

/**
 * Calls the app and parses the JSON body as T. T is the shape the test
 * expects, mirroring the API contract in test/responses.ts.
 */
export async function api<T = unknown>(
  app: AppHono,
  env: AppEnv,
  method: string,
  path: string,
  options: ApiOptions = {},
): Promise<{ res: Response; json: T }> {
  const headers: Record<string, string> = { ...options.headers };
  const hasExplicitAuth =
    headers.authorization !== undefined || headers['x-api-key'] !== undefined || headers.cookie !== undefined;
  if (options.auth !== false && !hasExplicitAuth) {
    headers.authorization = `Bearer ${TEST_SESSION_TOKEN}`;
  }
  const init: RequestInit = { method, headers };
  if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
    init.body = JSON.stringify(options.body);
  }
  const res = await app.request(`https://api.test${path}`, init, env, options.ctx);
  const raw: unknown = await res.json().catch(() => null);
  return { res, json: raw as T };
}
