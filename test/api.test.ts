import { createExecutionContext, env as testEnv, waitOnExecutionContext } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { AiProviderError } from '../src/ai/provider';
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
  TEST_SESSION_TOKEN,
  TRANSACTION_SMS,
} from './helpers';
import type {
  Envelope,
  ListEnvelope,
  MessageDetailDto,
  MessageDto,
  RunDto,
  TransactionDetailDto,
  TransactionDto,
} from './responses';

function makeClock(start = Date.parse('2026-12-30T18:22:00Z')) {
  let current = start;
  return () => (current += 1000);
}

function expectTransaction(transaction: TransactionDto | null): TransactionDto {
  if (!transaction) throw new Error('expected a transaction');
  return transaction;
}

describe('Phase 1 API', () => {
  beforeEach(async () => {
    await resetDatabase(testEnv.DB);
  });

  it('submits an SMS, runs all AI stages, and exposes the extracted transaction', async () => {
    const ai = createFakeAi(defaultStages());
    const fixedNow = Date.parse('2026-12-30T18:30:00Z');
    const app = createApp({ ai, now: () => fixedNow, sleep: noSleep });
    const env = makeEnv();

    const created = await api<Envelope<MessageDetailDto>>(app, env, 'POST', '/v1/messages?sync=true', {
      body: TRANSACTION_SMS,
    });
    expect(created.res.status).toBe(201);
    expect(created.res.headers.get('x-request-id')).toBeTruthy();

    const detail = created.json.data;
    expect(created.res.headers.get('location')).toBe(`/v1/messages/${detail.id}`);
    expect(detail.sender).toBe(TRANSACTION_SMS.sender);
    expect(detail.body).toBe(TRANSACTION_SMS.body);
    expect(detail.location).toBe('San Francisco, CA');
    expect(detail.metadata).toEqual({ location: 'San Francisco, CA' });
    expect(detail.status).toBe('completed');
    expect(detail.outcome).toBe('accepted');
    expect(detail.attempts).toBe(1);
    expect(detail.processedAt).toBe(new Date(fixedNow).toISOString());
    expect(detail.latestRun?.status).toBe('completed');
    expect(detail.latestRun?.attempt).toBe(1);
    expect(
      detail.latestRun?.stageTrace.map((trace) => [trace.stage, trace.status, trace.attempts]),
    ).toEqual([
      ['decision', 'ok', 1],
      ['classification', 'ok', 1],
      ['extraction', 'ok', 1],
    ]);
    expect(ai.calls.map((call) => call.stage)).toEqual(['decision', 'classification', 'extraction']);
    expect(ai.calls.map((call) => call.kind)).toEqual(['decide', 'decide', 'extract']);
    expect(ai.calls.map((call) => call.model)).toEqual([
      '@cf/cloudflare/clef-2',
      '@cf/cloudflare/clef-2',
      '@cf/cloudflare/clairic',
    ]);

    const tx = expectTransaction(detail.transaction);
    expect(tx).toMatchObject({
      messageId: detail.id,
      type: 'expense',
      status: 'accepted',
      amountMinor: 4560,
      currency: 'USD',
      amount: '45.60',
      merchant: 'Whole Foods',
      account: 'Visa',
      cardLast4: '1234',
      direction: 'debit',
      category: 'groceries',
      reference: 'TXN-99881',
      balanceMinor: 120050,
      balance: '1200.50',
      validationFlags: [],
    });
    expect(tx.transactionDate).toBe('2026-12-29T00:00:00.000Z');
    expect(tx.confidence).toBeGreaterThan(0.9);

    const fetched = await api<Envelope<MessageDetailDto>>(app, env, 'GET', `/v1/messages/${detail.id}`);
    expect(fetched.res.status).toBe(200);
    expect(fetched.json.data.transaction?.id).toBe(tx.id);
    expect(fetched.json.data.latestRun?.id).toBe(detail.latestRun?.id);

    const runs = await api<Envelope<RunDto[]>>(app, env, 'GET', `/v1/messages/${detail.id}/runs`);
    expect(runs.json.data).toHaveLength(1);
    expect(runs.json.data[0].result).toMatchObject({ outcome: 'accepted' });

    const listed = await api<ListEnvelope<TransactionDto>>(app, env, 'GET', '/v1/transactions');
    expect(listed.json.data).toHaveLength(1);
    expect(listed.json.data[0].id).toBe(tx.id);
    expect(listed.json.pagination.nextCursor).toBeNull();

    const txDetail = await api<Envelope<TransactionDetailDto>>(app, env, 'GET', `/v1/transactions/${tx.id}`);
    expect(txDetail.res.status).toBe(200);
    expect(txDetail.json.data.sourceMessage?.body).toBe(TRANSACTION_SMS.body);
    expect(txDetail.json.data.sourceMessage?.metadata).toEqual({ location: 'San Francisco, CA' });
    expect(txDetail.json.data.sourceMessage?.locationDetails).toBeNull();
  });

  it('stores structured iOS Shortcuts location details and exposes them on messages', async () => {
    const ai = createFakeAi(defaultStages());
    const app = createApp({ ai, now: makeClock(), sleep: noSleep });
    const env = makeEnv();
    const label = 'Whole Foods, 12 MG Road, Bengaluru, Karnataka, 560001, India';

    const created = await api<Envelope<MessageDetailDto>>(app, env, 'POST', '/v1/messages?sync=true', {
      body: {
        sender: 'iPhone Shortcut',
        body: TRANSACTION_SMS.body,
        timestamp: '2026-12-30T18:22:00Z',
        location: {
          latitude: '12.9716',
          longitude: '77.5946',
          altitude: '920',
          name: 'Whole Foods',
          street: '12 MG Road',
          city: 'Bengaluru',
          state: 'Karnataka',
          postalCode: '560001',
          country: 'India',
        },
      },
    });
    expect(created.res.status).toBe(201);
    expect(created.json.data.location).toBe(label);
    expect(created.json.data.locationDetails).toEqual({
      latitude: 12.9716,
      longitude: 77.5946,
      altitude: 920,
      name: 'Whole Foods',
      street: '12 MG Road',
      city: 'Bengaluru',
      state: 'Karnataka',
      postalCode: '560001',
      country: 'India',
    });
    expect(created.json.data.metadata).toBeNull();
    const extractionCall = ai.calls.find((call) => call.kind === 'extract');
    expect(extractionCall?.state).toContain(`Location: ${label}`);

    const fetched = await api<Envelope<MessageDetailDto>>(app, env, 'GET', `/v1/messages/${created.json.data.id}`);
    expect(fetched.json.data.locationDetails?.latitude).toBe(12.9716);
    expect(fetched.json.data.locationDetails?.longitude).toBe(77.5946);

    const labelOnly = await api<Envelope<MessageDetailDto>>(app, env, 'POST', '/v1/messages?sync=true', {
      body: {
        ...TRANSACTION_SMS,
        timestamp: '2026-12-30T18:23:00Z',
        location: 'San Francisco, CA',
      },
    });
    expect(labelOnly.res.status).toBe(201);
    expect(labelOnly.json.data.location).toBe('San Francisco, CA');
    expect(labelOnly.json.data.locationDetails).toBeNull();
  });

  it('deduplicates identical content and idempotency keys without reprocessing', async () => {
    const ai = createFakeAi(defaultStages());
    const app = createApp({ ai, now: makeClock(), sleep: noSleep });
    const env = makeEnv();

    const first = await api<Envelope<MessageDetailDto>>(app, env, 'POST', '/v1/messages?sync=true', {
      body: { ...TRANSACTION_SMS, idempotencyKey: 'key-a' },
    });
    expect(first.res.status).toBe(201);
    expect(ai.calls).toHaveLength(3);

    const sameContent = await api<Envelope<MessageDetailDto>>(app, env, 'POST', '/v1/messages?sync=true', {
      body: { ...TRANSACTION_SMS, idempotencyKey: 'key-b' },
    });
    expect(sameContent.res.status).toBe(200);
    expect(sameContent.json.meta).toEqual({ duplicate: true, matchedBy: 'content' });
    expect(sameContent.json.data.id).toBe(first.json.data.id);
    expect(ai.calls).toHaveLength(3);

    const sameKeyDifferentBody = await api<Envelope<MessageDetailDto>>(
      app,
      env,
      'POST',
      '/v1/messages?sync=true',
      {
        body: {
          sender: TRANSACTION_SMS.sender,
          body: 'A different message with the same idempotency key',
          timestamp: '2026-12-30T19:00:00Z',
          idempotencyKey: 'key-a',
        },
      },
    );
    expect(sameKeyDifferentBody.res.status).toBe(200);
    expect(sameKeyDifferentBody.json.meta).toEqual({ duplicate: true, matchedBy: 'idempotency_key' });
    expect(sameKeyDifferentBody.json.data.id).toBe(first.json.data.id);
    expect(ai.calls).toHaveLength(3);

    const differentTimestamp = await api<Envelope<MessageDetailDto>>(
      app,
      env,
      'POST',
      '/v1/messages?sync=true',
      { body: { ...TRANSACTION_SMS, timestamp: '2026-12-31T09:00:00Z' } },
    );
    expect(differentTimestamp.res.status).toBe(201);
    expect(differentTimestamp.json.data.id).not.toBe(first.json.data.id);
    expect(ai.calls).toHaveLength(6);

    const all = await api<ListEnvelope<MessageDto>>(app, env, 'GET', '/v1/messages');
    expect(all.json.data).toHaveLength(2);
  });

  it('deletes messages, their runs, and any linked SMS transaction', async () => {
    const ai = createFakeAi(defaultStages());
    const app = createApp({ ai, now: makeClock(), sleep: noSleep });
    const env = makeEnv();

    const created = await api<Envelope<MessageDetailDto>>(app, env, 'POST', '/v1/messages?sync=true', {
      body: TRANSACTION_SMS,
    });
    expect(created.res.status).toBe(201);
    const message = created.json.data;
    const transactionId = expectTransaction(message.transaction).id;

    const runsBefore = await api<Envelope<RunDto[]>>(
      app,
      env,
      'GET',
      `/v1/messages/${message.id}/runs`,
    );
    expect(runsBefore.json.data.length).toBeGreaterThan(0);

    const otherUser = await api<{ data: { token: string } }>(app, env, 'POST', '/v1/auth/register', {
      auth: false,
      body: { email: 'other-message-owner@example.com', password: 'correct-horse-battery' },
    });
    expect(otherUser.res.status).toBe(201);
    const foreignDelete = await api<Envelope<{ id: string; deleted: boolean }>>(
      app,
      env,
      'DELETE',
      `/v1/messages/${message.id}`,
      { auth: false, headers: { authorization: `Bearer ${otherUser.json.data.token}` } },
    );
    expect(foreignDelete.res.status).toBe(404);

    const deleted = await api<
      Envelope<{ id: string; deleted: boolean; deletedTransactionId: string | null }>
    >(app, env, 'DELETE', `/v1/messages/${message.id}`);
    expect(deleted.res.status).toBe(200);
    expect(deleted.json.data).toEqual({
      id: message.id,
      deleted: true,
      deletedTransactionId: transactionId,
    });

    const goneMessage = await api(app, env, 'GET', `/v1/messages/${message.id}`);
    expect(goneMessage.res.status).toBe(404);
    const goneRuns = await api(app, env, 'GET', `/v1/messages/${message.id}/runs`);
    expect(goneRuns.res.status).toBe(404);
    const goneTransaction = await api(app, env, 'GET', `/v1/transactions/${transactionId}`);
    expect(goneTransaction.res.status).toBe(404);
    const messagesAfter = await api<ListEnvelope<MessageDto>>(app, env, 'GET', '/v1/messages');
    expect(messagesAfter.json.pagination.total).toBe(0);
    const transactionsAfter = await api<ListEnvelope<TransactionDto>>(app, env, 'GET', '/v1/transactions');
    expect(transactionsAfter.json.pagination.total).toBe(0);
    const secondDelete = await api(app, env, 'DELETE', `/v1/messages/${message.id}`);
    expect(secondDelete.res.status).toBe(404);

    const otp = await api<Envelope<MessageDetailDto>>(app, env, 'POST', '/v1/messages?sync=true', {
      body: {
        sender: 'BANK',
        body: 'Your OTP is 123456. Do not share it with anyone.',
        timestamp: '2026-12-30T18:25:00Z',
      },
    });
    expect(otp.res.status).toBe(201);
    expect(otp.json.data.transaction).toBeNull();
    const otpDeleted = await api<
      Envelope<{ id: string; deleted: boolean; deletedTransactionId: string | null }>
    >(app, env, 'DELETE', `/v1/messages/${otp.json.data.id}`);
    expect(otpDeleted.res.status).toBe(200);
    expect(otpDeleted.json.data).toEqual({
      id: otp.json.data.id,
      deleted: true,
      deletedTransactionId: null,
    });
  });

  it('queues processing asynchronously and reports pending state until completion', async () => {
    const ai = createFakeAi(defaultStages());
    const app = createApp({ ai, now: makeClock(), sleep: noSleep });
    const env = makeEnv();
    const ctx = createExecutionContext();

    const created = await api<Envelope<MessageDetailDto>>(app, env, 'POST', '/v1/messages', {
      body: TRANSACTION_SMS,
      ctx,
    });
    expect(created.res.status).toBe(202);
    expect(created.json.meta).toEqual({ queued: true });
    expect(created.json.data.status).toBe('pending');
    expect(created.json.data.transaction).toBeNull();
    expect(created.json.data.latestRun).toBeNull();

    await waitOnExecutionContext(ctx);

    const after = await api<Envelope<MessageDetailDto>>(
      app,
      env,
      'GET',
      `/v1/messages/${created.json.data.id}`,
    );
    expect(after.json.data.status).toBe('completed');
    expect(after.json.data.outcome).toBe('accepted');
    expect(after.json.data.transaction?.amountMinor).toBe(4560);
  });

  it('completes non-transaction messages without creating a transaction', async () => {
    const ai = createFakeAi({ decision: decisionResponse('not_transaction', 0.97) });
    const app = createApp({ ai, now: makeClock(), sleep: noSleep });
    const env = makeEnv();

    const created = await api<Envelope<MessageDetailDto>>(app, env, 'POST', '/v1/messages?sync=true', {
      body: {
        sender: 'BANK',
        body: 'Your account balance is USD 1200.50 as of today.',
        timestamp: '2026-12-30T18:22:00Z',
      },
    });
    expect(created.res.status).toBe(201);
    expect(created.json.data.status).toBe('completed');
    expect(created.json.data.outcome).toBe('not_transaction');
    expect(created.json.data.transaction).toBeNull();
    expect(created.json.data.latestRun?.status).toBe('completed');
    expect(created.json.data.latestRun?.result?.classification).toBeNull();
    expect(ai.calls.map((call) => call.stage)).toEqual(['decision']);

    const transactions = await api<ListEnvelope<TransactionDto>>(app, env, 'GET', '/v1/transactions');
    expect(transactions.json.data).toEqual([]);

    const filtered = await api<ListEnvelope<MessageDto>>(
      app,
      env,
      'GET',
      '/v1/messages?outcome=not_transaction',
    );
    expect(filtered.json.data).toHaveLength(1);
  });

  it('skips all AI models for OTP messages using the deterministic guard', async () => {
    // createFakeAi({}) has no scripted responders: any model call would fail the message.
    const ai = createFakeAi({});
    const app = createApp({ ai, now: makeClock(), sleep: noSleep });
    const env = makeEnv();

    const created = await api<Envelope<MessageDetailDto>>(app, env, 'POST', '/v1/messages?sync=true', {
      body: {
        sender: 'BANK',
        body: 'Your OTP is 482913. Do not share it with anyone.',
        timestamp: '2026-12-30T18:22:00Z',
      },
    });
    expect(created.res.status).toBe(201);
    expect(created.json.data.status).toBe('completed');
    expect(created.json.data.outcome).toBe('not_transaction');
    expect(created.json.data.transaction).toBeNull();
    expect(created.json.data.lastError).toBeNull();
    expect(ai.calls).toHaveLength(0);

    const run = created.json.data.latestRun;
    expect(run?.status).toBe('completed');
    expect(run?.stageTrace).toEqual([
      { stage: 'decision', model: 'deterministic-otp-guard', status: 'skipped', attempts: 0, durationMs: 0 },
    ]);
    expect(run?.result?.decision).toMatchObject({
      isTransaction: false,
      guard: 'otp',
      reason: expect.stringContaining('Deterministic OTP guard matched'),
    });
    expect(JSON.stringify(run?.result)).not.toContain('482913');

    const transactions = await api<ListEnvelope<TransactionDto>>(app, env, 'GET', '/v1/transactions');
    expect(transactions.json.data).toEqual([]);
  });

  it('stores ambiguous extractions as needs_review with validation flags', async () => {
    const ai = createFakeAi({
      decision: decisionResponse('transaction', 0.95),
      classification: classificationResponse('expense', 0.9),
      extraction: extractionResponse({
        amount: '45.60',
        currency: null,
        merchant: null,
        transaction_date: null,
        account: null,
        card_last4: null,
        direction: null,
        category: 'Shopping',
        reference: null,
        balance: null,
        notes: null,
        confidence: 0.7,
      }),
    });
    const app = createApp({ ai, now: makeClock(), sleep: noSleep });
    const env = makeEnv();
    const receivedAt = '2026-12-30T18:22:00Z';

    const created = await api<Envelope<MessageDetailDto>>(app, env, 'POST', '/v1/messages?sync=true', {
      body: { sender: 'BANK', body: 'You spent 45.60 somewhere', timestamp: receivedAt },
    });
    expect(created.res.status).toBe(201);
    expect(created.json.data.status).toBe('completed');
    expect(created.json.data.outcome).toBe('needs_review');

    const tx = expectTransaction(created.json.data.transaction);
    expect(tx.status).toBe('needs_review');
    expect(tx.currency).toBe('USD');
    expect(tx.amountMinor).toBe(4560);
    expect(tx.transactionDate).toBe(new Date(Date.parse(receivedAt)).toISOString());
    expect(tx.direction).toBe('debit');
    expect(tx.confidence).toBeLessThan(0.8);
    expect(tx.validationFlags).toEqual(
      expect.arrayContaining([
        'currency_defaulted',
        'merchant_missing',
        'date_defaulted',
        'direction_inferred',
      ]),
    );

    const review = await api<ListEnvelope<TransactionDto>>(
      app,
      env,
      'GET',
      '/v1/transactions?status=needs_review',
    );
    expect(review.json.data).toHaveLength(1);
    const accepted = await api<ListEnvelope<TransactionDto>>(
      app,
      env,
      'GET',
      '/v1/transactions?status=accepted',
    );
    expect(accepted.json.data).toEqual([]);
  });

  it('rejects extractions without a usable amount but keeps them for inspection', async () => {
    const ai = createFakeAi({
      ...defaultStages(),
      extraction: extractionResponse({ amount: null }),
    });
    const app = createApp({ ai, now: makeClock(), sleep: noSleep });
    const env = makeEnv();

    const created = await api<Envelope<MessageDetailDto>>(app, env, 'POST', '/v1/messages?sync=true', {
      body: TRANSACTION_SMS,
    });
    expect(created.res.status).toBe(201);
    expect(created.json.data.status).toBe('completed');
    expect(created.json.data.outcome).toBe('rejected');

    const tx = expectTransaction(created.json.data.transaction);
    expect(tx.status).toBe('rejected');
    expect(tx.amountMinor).toBeNull();
    expect(tx.amount).toBeNull();
    expect(tx.validationFlags).toContain('amount_missing');
    expect(tx.confidence).toBe(0);

    const rejected = await api<ListEnvelope<TransactionDto>>(
      app,
      env,
      'GET',
      '/v1/transactions?status=rejected',
    );
    expect(rejected.json.data).toHaveLength(1);
  });

  it('records pipeline failures and lets a failed message be reprocessed', async () => {
    const ai = createFakeAi(defaultStages());
    let extractionFails = true;
    ai.set('extraction', () => {
      if (extractionFails) throw new AiProviderError('model unavailable');
      return defaultStages().extraction;
    });
    const app = createApp({ ai, now: makeClock(), sleep: noSleep });
    const env = makeEnv({ AI_STAGE_RETRIES: '1' });

    const created = await api<Envelope<MessageDetailDto>>(app, env, 'POST', '/v1/messages?sync=true', {
      body: TRANSACTION_SMS,
    });
    expect(created.res.status).toBe(201);
    const failed = created.json.data;
    expect(failed.status).toBe('failed');
    expect(failed.outcome).toBeNull();
    expect(failed.attempts).toBe(1);
    expect(failed.lastError).toContain('extraction stage failed after 2 attempt(s)');
    expect(failed.latestRun?.status).toBe('failed');
    expect(
      failed.latestRun?.stageTrace.map((trace) => [trace.stage, trace.status, trace.attempts]),
    ).toEqual([
      ['decision', 'ok', 1],
      ['classification', 'ok', 1],
      ['extraction', 'error', 2],
    ]);
    expect(failed.transaction).toBeNull();

    const empty = await api<ListEnvelope<TransactionDto>>(app, env, 'GET', '/v1/transactions');
    expect(empty.json.data).toEqual([]);

    extractionFails = false;
    const reprocessed = await api<Envelope<MessageDetailDto>>(
      app,
      env,
      'POST',
      `/v1/messages/${failed.id}/reprocess?sync=true`,
    );
    expect(reprocessed.res.status).toBe(200);
    expect(reprocessed.json.data.status).toBe('completed');
    expect(reprocessed.json.data.outcome).toBe('accepted');
    expect(reprocessed.json.data.attempts).toBe(2);
    expect(reprocessed.json.data.lastError).toBeNull();
    expect(reprocessed.json.data.latestRun?.attempt).toBe(2);
    expect(reprocessed.json.data.latestRun?.status).toBe('completed');
    expect(reprocessed.json.data.transaction?.amountMinor).toBe(4560);

    const runs = await api<Envelope<RunDto[]>>(app, env, 'GET', `/v1/messages/${failed.id}/runs`);
    expect(runs.json.data.map((run) => [run.attempt, run.status])).toEqual([
      [2, 'completed'],
      [1, 'failed'],
    ]);
  });

  it('updates the transaction in place on reprocess and clears it when no longer a transaction', async () => {
    const ai = createFakeAi(defaultStages());
    const app = createApp({ ai, now: makeClock(), sleep: noSleep });
    const env = makeEnv();

    const first = await api<Envelope<MessageDetailDto>>(app, env, 'POST', '/v1/messages?sync=true', {
      body: TRANSACTION_SMS,
    });
    const original = expectTransaction(first.json.data.transaction);

    ai.set('extraction', () => extractionResponse({ amount: 50.5 }));
    const second = await api<Envelope<MessageDetailDto>>(
      app,
      env,
      'POST',
      `/v1/messages/${first.json.data.id}/reprocess?sync=true`,
    );
    expect(second.json.data.attempts).toBe(2);
    const updated = expectTransaction(second.json.data.transaction);
    expect(updated.id).toBe(original.id);
    expect(updated.amountMinor).toBe(5050);
    expect(updated.createdAt).toBe(original.createdAt);
    expect(updated.updatedAt).not.toBe(original.updatedAt);

    ai.set('decision', () => decisionResponse('not_transaction', 0.99));
    const third = await api<Envelope<MessageDetailDto>>(
      app,
      env,
      'POST',
      `/v1/messages/${first.json.data.id}/reprocess?sync=true`,
    );
    expect(third.json.data.outcome).toBe('not_transaction');
    expect(third.json.data.transaction).toBeNull();

    const list = await api<ListEnvelope<TransactionDto>>(app, env, 'GET', '/v1/transactions');
    expect(list.json.data).toEqual([]);
  });

  it('queues reprocessing asynchronously', async () => {
    const ai = createFakeAi(defaultStages());
    let extractionFails = true;
    ai.set('extraction', () => {
      if (extractionFails) throw new AiProviderError('model unavailable', { retryable: false });
      return defaultStages().extraction;
    });
    const app = createApp({ ai, now: makeClock(), sleep: noSleep });
    const env = makeEnv();

    const failed = await api<Envelope<MessageDetailDto>>(app, env, 'POST', '/v1/messages?sync=true', {
      body: TRANSACTION_SMS,
    });
    expect(failed.json.data.status).toBe('failed');

    extractionFails = false;
    const ctx = createExecutionContext();
    const queued = await api<Envelope<MessageDetailDto>>(
      app,
      env,
      'POST',
      `/v1/messages/${failed.json.data.id}/reprocess`,
      { ctx },
    );
    expect(queued.res.status).toBe(202);
    expect(queued.json.meta).toEqual({ queued: true });
    expect(queued.json.data.status).toBe('processing');

    await waitOnExecutionContext(ctx);
    const after = await api<Envelope<MessageDetailDto>>(
      app,
      env,
      'GET',
      `/v1/messages/${failed.json.data.id}`,
    );
    expect(after.json.data.status).toBe('completed');
    expect(after.json.data.outcome).toBe('accepted');
    expect(after.json.data.attempts).toBe(2);
  });

  it('rejects reprocessing while a message is already being processed', async () => {
    const ai = createFakeAi(defaultStages());
    const app = createApp({ ai, now: makeClock(), sleep: noSleep });
    const env = makeEnv();

    const created = await api<Envelope<MessageDetailDto>>(app, env, 'POST', '/v1/messages?sync=true', {
      body: TRANSACTION_SMS,
    });
    expect(created.json.data.status).toBe('completed');

    // Simulate an in-flight run holding the processing claim.
    await env.DB.prepare(`UPDATE messages SET status = 'processing' WHERE id = ?`)
      .bind(created.json.data.id)
      .run();

    const conflict = await api<Envelope<never>>(
      app,
      env,
      'POST',
      `/v1/messages/${created.json.data.id}/reprocess`,
    );
    expect(conflict.res.status).toBe(409);
    expect(conflict.json.error?.code).toBe('message_processing');
    expect(ai.calls).toHaveLength(3);
  });

  it('reclaims a stale processing claim left by an interrupted run', async () => {
    const ai = createFakeAi(defaultStages());
    const clock = makeClock();
    const app = createApp({ ai, now: clock, sleep: noSleep });
    const env = makeEnv();

    const created = await api<Envelope<MessageDetailDto>>(app, env, 'POST', '/v1/messages?sync=true', {
      body: TRANSACTION_SMS,
    });
    const id = created.json.data.id;

    // Simulate an isolate evicted mid-run 10 minutes ago and its orphaned run row.
    const now = clock();
    const tenMinutesAgo = now - 10 * 60_000;
    await env.DB.batch([
      env.DB.prepare(`UPDATE messages SET status = 'processing', updated_at = ? WHERE id = ?`).bind(
        tenMinutesAgo,
        id,
      ),
      env.DB.prepare(
        `INSERT INTO pipeline_runs (id, message_id, attempt, status, stage_trace, result, error, started_at, finished_at)
         VALUES (?, ?, ?, 'running', '[]', NULL, NULL, ?, NULL)`,
      ).bind('orphan-run', id, 1, tenMinutesAgo),
    ]);

    const reprocessed = await api<Envelope<MessageDetailDto>>(
      app,
      env,
      'POST',
      `/v1/messages/${id}/reprocess?sync=true`,
    );
    expect(reprocessed.res.status).toBe(200);
    expect(reprocessed.json.data.status).toBe('completed');
    expect(reprocessed.json.data.outcome).toBe('accepted');
    expect(reprocessed.json.data.attempts).toBe(2);

    const runs = await api<Envelope<RunDto[]>>(app, env, 'GET', `/v1/messages/${id}/runs`);
    expect(runs.json.data[0].attempt).toBe(2);
    expect(runs.json.data[0].status).toBe('completed');
    const orphan = runs.json.data.find((run) => run.id === 'orphan-run');
    expect(orphan?.status).toBe('failed');
    expect(orphan?.error).toContain('interrupted');
  });

  it('paginates messages and transactions and filters transactions', async () => {
    const ai = createFakeAi(defaultStages());
    ai.set('extraction', (request) => {
      const text = request.kind === 'extract' ? request.state : '';
      const amount = text.includes('purchase one') ? 10 : text.includes('purchase two') ? 20 : 30;
      const date = text.includes('purchase one')
        ? '2026-12-29'
        : text.includes('purchase two')
          ? '2026-12-20'
          : '2026-12-10';
      return extractionResponse({ amount, transaction_date: date });
    });
    const app = createApp({ ai, now: makeClock(), sleep: noSleep });
    const env = makeEnv();

    for (const label of ['purchase one', 'purchase two', 'purchase three']) {
      const res = await api<Envelope<MessageDetailDto>>(app, env, 'POST', '/v1/messages?sync=true', {
        body: { sender: 'BANK', body: `Card charge: ${label}`, timestamp: '2026-12-30T18:22:00Z' },
      });
      expect(res.res.status).toBe(201);
    }

    const page1 = await api<ListEnvelope<MessageDto>>(app, env, 'GET', '/v1/messages?limit=2');
    expect(page1.json.data).toHaveLength(2);
    expect(page1.json.pagination.nextCursor).toBeTruthy();
    expect(page1.json.pagination.total).toBe(3);
    expect(page1.json.pagination.limit).toBe(2);
    const page2 = await api<ListEnvelope<MessageDto>>(
      app,
      env,
      'GET',
      `/v1/messages?limit=2&cursor=${encodeURIComponent(page1.json.pagination.nextCursor ?? '')}`,
    );
    expect(page2.json.data).toHaveLength(1);
    expect(page2.json.pagination.nextCursor).toBeNull();
    expect(page2.json.pagination.total).toBe(3);
    const messageIds = new Set([...page1.json.data, ...page2.json.data].map((message) => message.id));
    expect(messageIds.size).toBe(3);

    const numbered1 = await api<ListEnvelope<MessageDto>>(app, env, 'GET', '/v1/messages?limit=2&page=1');
    expect(numbered1.json.pagination).toMatchObject({
      page: 1,
      total: 3,
      limit: 2,
      totalPages: 2,
      hasNext: true,
      hasPrevious: false,
    });
    const numbered2 = await api<ListEnvelope<MessageDto>>(app, env, 'GET', '/v1/messages?limit=2&page=2');
    expect(numbered2.json.data).toHaveLength(1);
    expect(numbered2.json.pagination).toMatchObject({
      page: 2,
      totalPages: 2,
      hasNext: false,
      hasPrevious: true,
    });
    expect(numbered2.json.pagination.nextCursor).toBeNull();
    const numberedBeyond = await api<ListEnvelope<MessageDto>>(app, env, 'GET', '/v1/messages?limit=2&page=3');
    expect(numberedBeyond.json.data).toEqual([]);
    expect(numberedBeyond.json.pagination).toMatchObject({ page: 3, totalPages: 2, hasNext: false, hasPrevious: true });
    const mixedPagination = await api<Envelope<MessageDto>>(
      app,
      env,
      'GET',
      '/v1/messages?page=1&cursor=abc',
    );
    expect(mixedPagination.res.status).toBe(400);

    const txPage1 = await api<ListEnvelope<TransactionDto>>(app, env, 'GET', '/v1/transactions?limit=2');
    expect(txPage1.json.data).toHaveLength(2);
    expect(txPage1.json.pagination.nextCursor).toBeTruthy();
    const txPage2 = await api<ListEnvelope<TransactionDto>>(
      app,
      env,
      'GET',
      `/v1/transactions?limit=2&cursor=${encodeURIComponent(txPage1.json.pagination.nextCursor ?? '')}`,
    );
    expect(txPage2.json.data).toHaveLength(1);
    expect(txPage2.json.pagination.nextCursor).toBeNull();
    expect([...txPage1.json.data, ...txPage2.json.data].map((tx) => tx.amountMinor)).toEqual([
      3000, 2000, 1000,
    ]);
    const txNumbered = await api<ListEnvelope<TransactionDto>>(
      app,
      env,
      'GET',
      '/v1/transactions?limit=2&page=2',
    );
    expect(txNumbered.json.data).toHaveLength(1);
    expect(txNumbered.json.pagination).toMatchObject({
      page: 2,
      total: 3,
      limit: 2,
      totalPages: 2,
      hasNext: false,
      hasPrevious: true,
    });
    const txMixedPagination = await api<Envelope<TransactionDto>>(
      app,
      env,
      'GET',
      '/v1/transactions?page=1&cursor=abc',
    );
    expect(txMixedPagination.res.status).toBe(400);

    for (const [sender, body, timestamp] of [
      ['HDFCBK', 'Your OTP is 111111 for card purchase', '2026-12-10T10:00:00Z'],
      ['HDFCBK', 'Your OTP is 222222 for login', '2026-12-20T10:00:00Z'],
      ['ICICIB', 'Your OTP is 333333 for login', '2026-12-15T10:00:00Z'],
    ] as const) {
      const res = await api(app, env, 'POST', '/v1/messages?sync=true', {
        body: { sender, body, timestamp },
      });
      expect(res.res.status).toBe(201);
    }
    const bySender = await api<ListEnvelope<MessageDto>>(app, env, 'GET', '/v1/messages?sender=hdfcbk');
    expect(bySender.json.data.map((message) => message.sender)).toEqual(['HDFCBK', 'HDFCBK']);
    expect(bySender.json.pagination.total).toBe(2);
    const bySearch = await api<ListEnvelope<MessageDto>>(app, env, 'GET', '/v1/messages?q=login');
    expect(bySearch.json.pagination.total).toBe(2);
    const byDate = await api<ListEnvelope<MessageDto>>(
      app,
      env,
      'GET',
      '/v1/messages?from=2026-12-14&to=2026-12-16',
    );
    expect(byDate.json.data.map((message) => message.sender)).toEqual(['ICICIB']);
    expect(byDate.json.pagination.total).toBe(1);
    const badMessageRange = await api<Envelope<MessageDto>>(
      app,
      env,
      'GET',
      '/v1/messages?from=2026-12-20&to=2026-12-10',
    );
    expect(badMessageRange.res.status).toBe(400);

    const inRange = await api<ListEnvelope<TransactionDto>>(
      app,
      env,
      'GET',
      '/v1/transactions?from=2026-12-15&to=2026-12-29',
    );
    expect(inRange.json.data).toHaveLength(2);
    const singleDay = await api<ListEnvelope<TransactionDto>>(
      app,
      env,
      'GET',
      '/v1/transactions?from=2026-12-20&to=2026-12-20',
    );
    expect(singleDay.json.data.map((tx) => tx.amountMinor)).toEqual([2000]);
    const filtered = await api<ListEnvelope<TransactionDto>>(
      app,
      env,
      'GET',
      '/v1/transactions?currency=usd&type=expense&status=accepted',
    );
    expect(filtered.json.data).toHaveLength(3);
    const badRange = await api<Envelope<never>>(
      app,
      env,
      'GET',
      '/v1/transactions?from=2026-12-30&to=2026-12-01',
    );
    expect(badRange.res.status).toBe(400);
    expect(badRange.json.error?.code).toBe('validation_error');
  });

  it('enforces API key auth on /v1/* when API_KEY is configured', async () => {
    const ai = createFakeAi(defaultStages());
    const app = createApp({ ai, now: makeClock(), sleep: noSleep });
    const env = makeEnv({ API_KEY: 'top-secret-key' });

    const missing = await api<Envelope<never>>(app, env, 'GET', '/v1/messages', { auth: false });
    expect(missing.res.status).toBe(401);
    expect(missing.json.error?.code).toBe('unauthorized');

    const wrong = await api<Envelope<never>>(app, env, 'GET', '/v1/messages', {
      auth: false,
      headers: { authorization: 'Bearer wrong-key' },
    });
    expect(wrong.res.status).toBe(401);

    const bearer = await api<ListEnvelope<MessageDto>>(app, env, 'GET', '/v1/messages', {
      auth: false,
      headers: { authorization: 'Bearer top-secret-key' },
    });
    expect(bearer.res.status).toBe(200);

    const headerKey = await api<ListEnvelope<MessageDto>>(app, env, 'GET', '/v1/messages', {
      auth: false,
      headers: { 'x-api-key': 'top-secret-key' },
    });
    expect(headerKey.res.status).toBe(200);

    const health = await api<Envelope<{ status: string }>>(app, env, 'GET', '/healthz');
    expect(health.res.status).toBe(200);
    expect(health.json.data.status).toBe('ok');
  });

  it('returns a structured error envelope for invalid requests', async () => {
    const ai = createFakeAi(defaultStages());
    const app = createApp({ ai, now: makeClock(), sleep: noSleep });
    const env = makeEnv();

    const missingFields = await api<Envelope<never>>(app, env, 'POST', '/v1/messages', {
      body: { body: 'hello' },
    });
    expect(missingFields.res.status).toBe(400);
    expect(missingFields.json.error?.code).toBe('validation_error');
    const details = missingFields.json.error?.details as Array<{ path: string }>;
    expect(details.map((detail) => detail.path)).toEqual(expect.arrayContaining(['sender', 'timestamp']));

    const unknownField = await api<Envelope<never>>(app, env, 'POST', '/v1/messages', {
      body: { ...TRANSACTION_SMS, extra: true },
    });
    expect(unknownField.res.status).toBe(400);

    const badTimestamp = await api<Envelope<never>>(app, env, 'POST', '/v1/messages', {
      body: { ...TRANSACTION_SMS, timestamp: 'yesterday' },
    });
    expect(badTimestamp.res.status).toBe(400);
    const timestampDetails = badTimestamp.json.error?.details as Array<{ path: string }>;
    expect(timestampDetails.some((detail) => detail.path === 'timestamp')).toBe(true);

    const badLocation = await api<Envelope<never>>(app, env, 'POST', '/v1/messages', {
      body: { ...TRANSACTION_SMS, metadata: { location: 42 } },
    });
    expect(badLocation.res.status).toBe(400);

    const badCoordinates = await api<Envelope<never>>(app, env, 'POST', '/v1/messages', {
      body: { ...TRANSACTION_SMS, location: { latitude: 91, longitude: 77 } },
    });
    expect(badCoordinates.res.status).toBe(400);
    const coordinateDetails = badCoordinates.json.error?.details as Array<{ path: string }>;
    expect(coordinateDetails.some((detail) => detail.path === 'location' || detail.path.startsWith('location.'))).toBe(true);

    const missingLongitude = await api<Envelope<never>>(app, env, 'POST', '/v1/messages', {
      body: { ...TRANSACTION_SMS, location: { latitude: 12.97 } },
    });
    expect(missingLongitude.res.status).toBe(400);

    const badJsonRes = await app.request(
      'https://api.test/v1/messages',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${TEST_SESSION_TOKEN}` },
        body: '{not json',
      },
      env,
    );
    expect(badJsonRes.status).toBe(400);
    const badJson = (await badJsonRes.json()) as Envelope<never>;
    expect(badJson.error?.code).toBe('invalid_json');

    const notFound = await api<Envelope<never>>(app, env, 'GET', '/v1/messages/nope');
    expect(notFound.res.status).toBe(404);
    expect(notFound.json.error?.code).toBe('message_not_found');

    const txNotFound = await api<Envelope<never>>(app, env, 'GET', '/v1/transactions/nope');
    expect(txNotFound.res.status).toBe(404);
    expect(txNotFound.json.error?.code).toBe('transaction_not_found');

    const routeNotFound = await api<Envelope<never>>(app, env, 'GET', '/v1/nope');
    expect(routeNotFound.res.status).toBe(404);
    expect(routeNotFound.json.error?.code).toBe('not_found');

    const badQuery = await api<Envelope<never>>(app, env, 'GET', '/v1/messages?status=bogus');
    expect(badQuery.res.status).toBe(400);

    const badCursor = await api<Envelope<never>>(app, env, 'GET', '/v1/messages?cursor=@@@');
    expect(badCursor.res.status).toBe(400);
    expect(badCursor.json.error?.code).toBe('invalid_cursor');
  });

  it('marks the message failed with a clear error when the AI binding is missing', async () => {
    const app = createApp({ now: makeClock(), sleep: noSleep });
    const env = makeEnv();

    const created = await api<Envelope<MessageDetailDto>>(app, env, 'POST', '/v1/messages?sync=true', {
      body: TRANSACTION_SMS,
    });
    expect(created.res.status).toBe(201);
    expect(created.json.data.status).toBe('failed');
    expect(created.json.data.lastError).toContain('AI binding "AI" is not configured');
    expect(created.json.data.latestRun?.stageTrace[0]).toMatchObject({
      stage: 'decision',
      status: 'error',
      attempts: 1,
    });
  });
});
