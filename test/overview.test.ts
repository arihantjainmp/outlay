import { env as testEnv } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import {
  api,
  classificationResponse,
  createFakeAi,
  decisionResponse,
  defaultStages,
  extractionResponse,
  makeEnv,
  noSleep,
  resetDatabase,
  TRANSACTION_SMS,
} from './helpers';
import type { Envelope } from './responses';

interface OverviewDto {
  messages: {
    total: number;
    pending: number;
    processing: number;
    completed: number;
    failed: number;
    byOutcome: Record<string, number>;
  };
  transactions: {
    total: number;
    accepted: number;
    needsReview: number;
    rejected: number;
    acceptedExpenses: number;
    acceptedIncome: number;
  };
  firefly: {
    activeInstance: Record<string, unknown> | null;
    syncs: Record<string, number>;
  };
}

describe('overview API', () => {
  beforeEach(async () => {
    await resetDatabase(testEnv.DB);
  });

  it('returns zeroed stats when the database is empty', async () => {
    const app = createApp();
    const env = makeEnv();
    const res = await api<Envelope<OverviewDto>>(app, env, 'GET', '/v1/overview');
    expect(res.res.status).toBe(200);
    expect(res.json.data.messages.total).toBe(0);
    expect(res.json.data.transactions.total).toBe(0);
    expect(res.json.data.firefly.activeInstance).toBeNull();
    expect(res.json.data.firefly.syncs.total).toBe(0);
  });

  it('aggregates messages, transactions, and Firefly sync state', async () => {
    const ai = createFakeAi({
      ...defaultStages(),
      classification: classificationResponse('expense', 0.96),
      extraction: extractionResponse(),
    });
    const app = createApp({ ai, now: () => 1_800_000_000_000, sleep: noSleep });
    const env = makeEnv();

    await api(app, env, 'POST', '/v1/messages?sync=true', { body: TRANSACTION_SMS });
    ai.set('decision', () => decisionResponse('not_transaction', 0.97));
    await api(app, env, 'POST', '/v1/messages?sync=true', {
      body: {
        sender: 'BANK',
        body: 'Your account balance is USD 1200.50 as of today.',
        timestamp: '2026-12-30T18:25:00Z',
      },
    });

    const res = await api<Envelope<OverviewDto>>(app, env, 'GET', '/v1/overview');
    expect(res.json.data.messages).toMatchObject({
      total: 2,
      completed: 2,
      failed: 0,
      byOutcome: { accepted: 1, not_transaction: 1, needs_review: 0, rejected: 0 },
    });
    expect(res.json.data.transactions).toMatchObject({
      total: 1,
      accepted: 1,
      needsReview: 0,
      rejected: 0,
      acceptedExpenses: 1,
      acceptedIncome: 0,
    });
    expect(res.json.data.firefly.activeInstance).toBeNull();
  });
});
