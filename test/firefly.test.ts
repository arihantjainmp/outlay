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
import type { Envelope, ListEnvelope, MessageDetailDto, TransactionDetailDto } from './responses';

const TOKEN = 'firefly-personal-access-token-xyz';
const ENCRYPTION_KEY = 'test-token-encryption-key';

interface FakeFireflyState {
  fetch: typeof fetch;
  calls: Array<{ method: string; path: string; auth: string | null; body: unknown }>;
  categories: Array<{ id: string; name: string }>;
  failTransactionCreate: boolean;
  failTransactionDelete: boolean;
  failCategories: boolean;
  nextTransactionId: number;
}

function createFakeFirefly(initial: Partial<FakeFireflyState> = {}): FakeFireflyState {
  const state: FakeFireflyState = {
    categories: [
      { id: '1', name: 'Groceries' },
      { id: '2', name: 'Food & Dining' },
    ],
    failTransactionCreate: false,
    failTransactionDelete: false,
    failCategories: false,
    nextTransactionId: 9001,
    calls: [],
    ...initial,
    fetch: undefined as unknown as typeof fetch,
  };
  state.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const headers = new Headers(init?.headers);
    const method = (init?.method ?? 'GET').toUpperCase();
    let body: unknown = null;
    if (typeof init?.body === 'string') {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    state.calls.push({ method, path: url.pathname + url.search, auth: headers.get('authorization'), body });

    if (url.pathname === '/api/v1/categories' && method === 'GET') {
      if (state.failCategories) {
        return new Response(JSON.stringify({ message: 'Unauthenticated' }), { status: 401 });
      }
      return new Response(
        JSON.stringify({
          data: state.categories.map((category) => ({
            type: 'categories',
            id: category.id,
            attributes: { name: category.name },
          })),
          meta: { pagination: { total_pages: 1, current_page: 1, per_page: 50, total: state.categories.length } },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }

    if (url.pathname === '/api/v1/transactions' && method === 'POST') {
      if (state.failTransactionCreate) {
        return new Response(JSON.stringify({ message: 'Firefly is down' }), { status: 503 });
      }
      const id = String(state.nextTransactionId++);
      return new Response(
        JSON.stringify({
          data: { type: 'transactions', id, attributes: { transactions: [{ transaction_journal_id: `j-${id}` }] } },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }

    if (url.pathname.startsWith('/api/v1/transactions/') && method === 'PUT') {
      const id = url.pathname.split('/').pop()!;
      return new Response(
        JSON.stringify({
          data: { type: 'transactions', id, attributes: { transactions: [{ transaction_journal_id: `j-${id}` }] } },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }

    if (url.pathname.startsWith('/api/v1/transactions/') && method === 'DELETE') {
      if (state.failTransactionDelete) {
        return new Response(JSON.stringify({ message: 'Firefly delete failed' }), { status: 503 });
      }
      return new Response(null, { status: 204 });
    }

    return new Response(JSON.stringify({ message: `unexpected ${method} ${url.pathname}` }), { status: 500 });
  }) as typeof fetch;
  return state;
}

function makeFireflyEnv() {
  return makeEnv({ TOKEN_ENCRYPTION_KEY: ENCRYPTION_KEY });
}

function fireflyClassificationResponse() {
  return {
    answers: {
      transaction_type: {
        type: 'choice',
        choice: 'expense',
        probabilities: { expense: 0.97, unknown: 0.03 },
        confidence: 0.97,
      },
      category: {
        type: 'choice',
        choice: 'groceries',
        probabilities: { groceries: 0.94, food_dining: 0.05, uncategorized: 0.01 },
        confidence: 0.94,
      },
    },
  };
}

describe('Firefly III integration', () => {
  beforeEach(async () => {
    await resetDatabase(testEnv.DB);
  });

  it('connects an instance, encrypts the token, and caches Firefly categories', async () => {
    const firefly = createFakeFirefly();
    const app = createApp({ fetch: firefly.fetch, now: () => 1_800_000_000_000 });
    const env = makeFireflyEnv();

    const created = await api<Envelope<Record<string, unknown>>>(
      app,
      env,
      'POST',
      '/v1/firefly/instances',
      {
        body: {
          name: 'Home Firefly',
          baseUrl: 'https://firefly.example.com/',
          token: TOKEN,
          sourceAccount: 'Checking Account',
        },
      },
    );
    expect(created.res.status).toBe(201);
    expect(created.json.data).toMatchObject({
      name: 'Home Firefly',
      baseUrl: 'https://firefly.example.com',
      sourceAccount: 'Checking Account',
      isActive: true,
      hasToken: true,
      categoryCount: 2,
    });
    expect(JSON.stringify(created.json)).not.toContain(TOKEN);

    const rows = await testEnv.DB.prepare('SELECT token_ciphertext FROM firefly_instances').all<{
      token_ciphertext: string;
    }>();
    const stored = rows.results?.[0];
    expect(stored?.token_ciphertext).toMatch(/^v1\./);
    expect(stored?.token_ciphertext).not.toContain(TOKEN);

    const instanceId = String(created.json.data.id);
    const listed = await api<ListEnvelope<Record<string, unknown>>>(app, env, 'GET', '/v1/firefly/instances');
    expect(listed.json.data).toHaveLength(1);
    expect(listed.json.data[0]).toMatchObject({ id: instanceId, categoryCount: 2 });

    const categories = await api<ListEnvelope<Record<string, unknown>>>(
      app,
      env,
      'GET',
      `/v1/firefly/instances/${instanceId}/categories`,
    );
    expect(categories.json.data.map((category) => category.name)).toEqual(['Food & Dining', 'Groceries']);
    expect(categories.json.data.map((category) => category.slug)).toEqual(['food_dining', 'groceries']);
    expect(firefly.calls[0]).toMatchObject({ method: 'GET', auth: `Bearer ${TOKEN}` });
  });

  it('rejects a broken connection without storing the instance', async () => {
    const firefly = createFakeFirefly({ failCategories: true });
    const app = createApp({ fetch: firefly.fetch });
    const env = makeFireflyEnv();
    const created = await api<Envelope<unknown>>(app, env, 'POST', '/v1/firefly/instances', {
      body: {
        name: 'Broken',
        baseUrl: 'https://firefly.example.com',
        token: TOKEN,
        sourceAccount: 'Checking Account',
      },
    });
    expect(created.res.status).toBe(502);
    expect(created.json).toMatchObject({ error: { code: 'firefly_connection_failed' } });
    const count = await testEnv.DB.prepare('SELECT COUNT(*) AS count FROM firefly_instances').first<{ count: number }>();
    expect(count?.count).toBe(0);
  });

  it('requires TOKEN_ENCRYPTION_KEY before accepting an instance', async () => {
    const firefly = createFakeFirefly();
    const app = createApp({ fetch: firefly.fetch });
    const env = makeEnv();
    const created = await api<Envelope<unknown>>(app, env, 'POST', '/v1/firefly/instances', {
      body: {
        name: 'Home Firefly',
        baseUrl: 'https://firefly.example.com',
        token: TOKEN,
        sourceAccount: 'Checking Account',
      },
    });
    expect(created.res.status).toBe(503);
    expect(created.json).toMatchObject({ error: { code: 'firefly_encryption_key_missing' } });
    expect(firefly.calls).toHaveLength(0);
  });

  it('uses synced Firefly categories in classification and syncs accepted expenses to Firefly', async () => {
    const firefly = createFakeFirefly();
    const ai = createFakeAi({
      ...defaultStages(),
      classification: fireflyClassificationResponse(),
    });
    const app = createApp({ ai, fetch: firefly.fetch, now: () => 1_800_000_000_000, sleep: noSleep });
    const env = makeFireflyEnv();

    const connected = await api<Envelope<{ id: string }>>(app, env, 'POST', '/v1/firefly/instances', {
      body: {
        name: 'Home Firefly',
        baseUrl: 'https://firefly.example.com',
        token: TOKEN,
        sourceAccount: 'Checking Account',
      },
    });
    expect(connected.res.status).toBe(201);

    const submitted = await api<Envelope<MessageDetailDto>>(app, env, 'POST', '/v1/messages?sync=true', {
      body: TRANSACTION_SMS,
    });
    expect(submitted.res.status).toBe(201);
    expect(submitted.json.data.outcome).toBe('accepted');
    const tx = submitted.json.data.transaction!;
    expect(tx.category).toBe('groceries');

    const classificationCall = ai.calls.find((call) => call.stage === 'classification');
    expect(classificationCall?.kind).toBe('decide');
    if (!classificationCall || classificationCall.kind !== 'decide') throw new Error('expected classification call');
    expect(classificationCall.questions.category).toMatchObject({
      type: 'choice',
      criteria: {
        groceries: 'Firefly III category: Groceries',
        food_dining: 'Firefly III category: Food & Dining',
        uncategorized: expect.any(String),
      },
    });

    const createCall = firefly.calls.find(
      (call) => call.method === 'POST' && call.path === '/api/v1/transactions',
    );
    expect(createCall).toBeTruthy();
    expect(createCall?.auth).toBe(`Bearer ${TOKEN}`);
    expect(createCall?.body).toMatchObject({
      error_if_duplicate_hash: false,
      transactions: [
        {
          type: 'withdrawal',
          amount: '45.60',
          currency_code: 'USD',
          description: 'Whole Foods',
          source_name: 'Checking Account',
          destination_name: 'Whole Foods',
          category_name: 'Groceries',
          external_id: `cf-expense:${tx.id}`,
          date: '2026-12-29T00:00:00.000Z',
        },
      ],
    });

    const detail = await api<Envelope<TransactionDetailDto>>(app, env, 'GET', `/v1/transactions/${tx.id}`);
    expect(detail.json.data.fireflySync).toMatchObject({
      status: 'synced',
      fireflyTransactionId: '9001',
      fireflyJournalId: 'j-9001',
      attempts: 1,
      error: null,
      payload: {
        type: 'withdrawal',
        amount: '45.60',
        currency_code: 'USD',
        description: 'Whole Foods',
        source_name: 'Checking Account',
        destination_name: 'Whole Foods',
        category_name: 'Groceries',
        external_id: `cf-expense:${tx.id}`,
      },
    });

    // Reprocessing with identical data does not create a second Firefly entry.
    const before = firefly.calls.filter((call) => call.method === 'POST').length;
    await api(app, env, 'POST', `/v1/messages/${submitted.json.data.id}/reprocess?sync=true`);
    const after = firefly.calls.filter((call) => call.method === 'POST').length;
    expect(after).toBe(before);

    // Changed reprocessing updates the existing Firefly transaction instead of creating another.
    ai.set('extraction', () => extractionResponse({ amount: 12.5 }));
    const reprocessed = await api<Envelope<MessageDetailDto>>(
      app,
      env,
      'POST',
      `/v1/messages/${submitted.json.data.id}/reprocess?sync=true`,
    );
    expect(reprocessed.json.data.transaction?.amount).toBe('12.50');
    const putCall = firefly.calls.find((call) => call.method === 'PUT' && call.path === '/api/v1/transactions/9001');
    expect(putCall).toBeTruthy();
    expect(putCall?.body).toMatchObject({
      transactions: [
        {
          transaction_journal_id: 'j-9001',
          type: 'withdrawal',
          amount: '12.50',
          category_name: 'Groceries',
        },
      ],
    });
    const updatedDetail = await api<Envelope<TransactionDetailDto>>(
      app,
      env,
      'GET',
      `/v1/transactions/${tx.id}`,
    );
    expect(updatedDetail.json.data.fireflySync).toMatchObject({
      status: 'synced',
      fireflyTransactionId: '9001',
      attempts: 2,
      payload: { amount: '12.50' },
    });
  });

  it('stores posted details, edits them to Firefly, and deletes locally and remotely', async () => {
    const firefly = createFakeFirefly();
    const ai = createFakeAi({
      ...defaultStages(),
      classification: fireflyClassificationResponse(),
    });
    const app = createApp({ ai, fetch: firefly.fetch, now: () => 1_800_000_000_000, sleep: noSleep });
    const env = makeFireflyEnv();
    await api(app, env, 'POST', '/v1/firefly/instances', {
      body: {
        name: 'Home Firefly',
        baseUrl: 'https://firefly.example.com',
        token: TOKEN,
        sourceAccount: 'Checking Account',
      },
    });
    const submitted = await api<Envelope<MessageDetailDto>>(app, env, 'POST', '/v1/messages?sync=true', {
      body: TRANSACTION_SMS,
    });
    const txId = submitted.json.data.transaction!.id;

    const edited = await api<Envelope<TransactionDetailDto>>(app, env, 'PATCH', `/v1/transactions/${txId}`, {
      body: {
        merchant: 'Whole Foods Market',
        amount: '52.75',
        category: 'food_dining',
        transactionDate: '2026-12-30',
      },
    });
    expect(edited.res.status).toBe(200);
    expect(edited.json.data).toMatchObject({
      merchant: 'Whole Foods Market',
      amount: '52.75',
      amountMinor: 5275,
      category: 'food_dining',
      transactionDate: '2026-12-30T00:00:00.000Z',
    });
    expect(edited.json.data.fireflySync).toMatchObject({
      status: 'synced',
      fireflyTransactionId: '9001',
      attempts: 2,
      payload: {
        amount: '52.75',
        description: 'Whole Foods Market',
        destination_name: 'Whole Foods Market',
        category_name: 'Food & Dining',
        date: '2026-12-30T00:00:00.000Z',
      },
    });
    const putCall = firefly.calls.find((call) => call.method === 'PUT' && call.path === '/api/v1/transactions/9001');
    expect(putCall).toBeTruthy();
    expect(putCall?.body).toMatchObject({
      transactions: [
        {
          transaction_journal_id: 'j-9001',
          amount: '52.75',
          description: 'Whole Foods Market',
          category_name: 'Food & Dining',
        },
      ],
    });

    const posted = await api<ListEnvelope<Record<string, unknown>>>(app, env, 'GET', '/v1/firefly/syncs');
    expect(posted.json.data).toHaveLength(1);
    expect(posted.json.data[0]).toMatchObject({
      transactionId: txId,
      status: 'synced',
      payload: { amount: '52.75', category_name: 'Food & Dining' },
      transaction: { id: txId, merchant: 'Whole Foods Market', amount: '52.75' },
    });

    firefly.failTransactionDelete = true;
    const failedDelete = await api<Envelope<Record<string, unknown>>>(
      app,
      env,
      'DELETE',
      `/v1/transactions/${txId}`,
    );
    expect(failedDelete.res.status).toBe(502);
    expect(failedDelete.json).toMatchObject({ error: { code: 'firefly_delete_failed' } });
    const stillThere = await api<Envelope<TransactionDetailDto>>(app, env, 'GET', `/v1/transactions/${txId}`);
    expect(stillThere.res.status).toBe(200);

    firefly.failTransactionDelete = false;
    const deleted = await api<Envelope<Record<string, unknown>>>(
      app,
      env,
      'DELETE',
      `/v1/transactions/${txId}`,
    );
    expect(deleted.res.status).toBe(200);
    expect(deleted.json.data).toMatchObject({ id: txId, deleted: true, fireflyDeleted: true });
    const deleteCall = firefly.calls.find(
      (call) => call.method === 'DELETE' && call.path === '/api/v1/transactions/9001',
    );
    expect(deleteCall).toBeTruthy();
    const missing = await api<Envelope<unknown>>(app, env, 'GET', `/v1/transactions/${txId}`);
    expect(missing.res.status).toBe(404);
    const postedAfter = await api<ListEnvelope<Record<string, unknown>>>(app, env, 'GET', '/v1/firefly/syncs');
    expect(postedAfter.json.data).toEqual([]);
  });

  it('keeps the local message accepted when Firefly fails and retries via the sync endpoint', async () => {
    const firefly = createFakeFirefly({ failTransactionCreate: true });
    const ai = createFakeAi({
      ...defaultStages(),
      classification: fireflyClassificationResponse(),
    });
    const app = createApp({ ai, fetch: firefly.fetch, now: () => 1_800_000_000_000, sleep: noSleep });
    const env = makeFireflyEnv();
    await api(app, env, 'POST', '/v1/firefly/instances', {
      body: {
        name: 'Home Firefly',
        baseUrl: 'https://firefly.example.com',
        token: TOKEN,
        sourceAccount: 'Checking Account',
      },
    });

    const submitted = await api<Envelope<MessageDetailDto>>(app, env, 'POST', '/v1/messages?sync=true', {
      body: TRANSACTION_SMS,
    });
    expect(submitted.res.status).toBe(201);
    expect(submitted.json.data.status).toBe('completed');
    expect(submitted.json.data.outcome).toBe('accepted');
    const txId = submitted.json.data.transaction!.id;

    let detail = await api<Envelope<TransactionDetailDto>>(app, env, 'GET', `/v1/transactions/${txId}`);
    expect(detail.json.data.fireflySync).toMatchObject({
      status: 'failed',
      attempts: 1,
      error: expect.stringContaining('Firefly is down'),
    });

    firefly.failTransactionCreate = false;
    const retried = await api<Envelope<Record<string, unknown>>>(
      app,
      env,
      'POST',
      `/v1/transactions/${txId}/firefly-sync`,
    );
    expect(retried.res.status).toBe(200);
    expect(retried.json.data).toMatchObject({
      status: 'synced',
      fireflyTransactionId: '9001',
      attempts: 2,
      error: null,
    });
    detail = await api<Envelope<TransactionDetailDto>>(app, env, 'GET', `/v1/transactions/${txId}`);
    expect(detail.json.data.fireflySync?.status).toBe('synced');
  });

  it('does not sync OTPs, non-expenses, or unaccepted transactions', async () => {
    const firefly = createFakeFirefly();
    const ai = createFakeAi({
      ...defaultStages(),
      decision: decisionResponse('not_transaction', 0.98),
    });
    const app = createApp({ ai, fetch: firefly.fetch, now: () => 1_800_000_000_000, sleep: noSleep });
    const env = makeFireflyEnv();
    await api(app, env, 'POST', '/v1/firefly/instances', {
      body: {
        name: 'Home Firefly',
        baseUrl: 'https://firefly.example.com',
        token: TOKEN,
        sourceAccount: 'Checking Account',
      },
    });
    const submitted = await api<Envelope<MessageDetailDto>>(app, env, 'POST', '/v1/messages?sync=true', {
      body: { sender: 'BANK', body: 'Your account balance is USD 1200.50 as of today.', timestamp: '2026-12-30T18:22:00Z' },
    });
    expect(submitted.json.data.outcome).toBe('not_transaction');
    expect(firefly.calls.filter((call) => call.method === 'POST')).toHaveLength(0);
  });

  it('syncs category changes from Firefly and ignores tokens in listings', async () => {
    const firefly = createFakeFirefly();
    const app = createApp({ fetch: firefly.fetch, now: () => 1_800_000_000_000 });
    const env = makeFireflyEnv();
    const created = await api<Envelope<{ id: string }>>(app, env, 'POST', '/v1/firefly/instances', {
      body: {
        name: 'Home Firefly',
        baseUrl: 'https://firefly.example.com',
        token: TOKEN,
        sourceAccount: 'Checking Account',
      },
    });
    const id = created.json.data.id;
    firefly.categories = [
      { id: '1', name: 'Groceries' },
      { id: '2', name: 'Food & Dining' },
      { id: '3', name: 'Utilities' },
    ];
    const synced = await api<Envelope<{ count: number; categories: Array<{ slug: string }> }>>(
      app,
      env,
      'POST',
      `/v1/firefly/instances/${id}/sync-categories`,
    );
    expect(synced.res.status).toBe(200);
    expect(synced.json.data.count).toBe(3);
    expect(synced.json.data.categories.map((category) => category.slug)).toContain('utilities');
    expect(JSON.stringify(synced.json)).not.toContain(TOKEN);
  });
});
