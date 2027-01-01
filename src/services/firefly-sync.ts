import { findActiveFireflyInstance, findFireflySyncByTransactionId, listFireflyCategories, startFireflySync, completeFireflySync, failFireflySync } from '../db/firefly';
import { findTransactionByMessageId, findTransactionById } from '../db/transactions';
import { sha256Hex } from '../domain/hash';
import type { FireflyInstanceRecord, FireflySyncRecord } from '../domain/firefly';
import { formatMinor } from '../domain/money';
import type { TransactionRecord } from '../domain/types';
import { createFireflyClient, FireflyClientError, type FireflyTransactionSplit } from '../integrations/firefly/client';
import { decryptToken } from '../integrations/firefly/crypto';

export interface FireflySyncEnv {
  DB: D1Database;
  TOKEN_ENCRYPTION_KEY?: string;
}

export interface FireflySyncDeps {
  fetch?: typeof fetch;
  now?: () => number;
}

function buildNotes(transaction: TransactionRecord): string {
  const parts = [
    `Synced from cf-expense (message ${transaction.messageId})`,
    transaction.reference ? `reference ${transaction.reference}` : null,
    transaction.account ? `account ${transaction.account}` : null,
    transaction.cardLast4 ? `card ending ${transaction.cardLast4}` : null,
    `confidence ${(transaction.confidence * 100).toFixed(1)}%`,
  ].filter((part): part is string => part !== null);
  return parts.join(' · ').slice(0, 1000);
}

function buildWithdrawalSplit(
  transaction: TransactionRecord,
  instance: FireflyInstanceRecord,
  categoryName: string | null,
): FireflyTransactionSplit {
  const amount = transaction.amountMinor === null ? null : formatMinor(Math.abs(transaction.amountMinor), transaction.currency);
  if (amount === null) throw new Error('Expense transaction has no amount to sync');
  const description = transaction.merchant?.trim() || transaction.reference?.trim() || 'SMS expense';
  const destination = transaction.merchant?.trim() || 'Unknown merchant';
  return {
    type: 'withdrawal',
    date: new Date(transaction.transactionDate).toISOString(),
    amount,
    description,
    source_name: instance.sourceAccount,
    destination_name: destination,
    ...(categoryName ? { category_name: categoryName } : {}),
    currency_code: transaction.currency,
    external_id: `cf-expense:${transaction.id}`,
    internal_reference: `cf-expense:${transaction.id}`,
    notes: buildNotes(transaction),
    tags: ['cf-expense', 'sms', ...(transaction.category ? [`category:${transaction.category}`] : [])],
  };
}

function errorText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 1000);
}

/**
 * Syncs one accepted expense transaction to the active Firefly III instance.
 * Never throws for Firefly/configuration errors: the result is persisted on
 * `firefly_syncs` as `synced` or `failed` so callers can inspect and retry.
 */
export async function syncTransactionToFirefly(
  env: FireflySyncEnv,
  transactionId: string,
  deps: FireflySyncDeps = {},
): Promise<FireflySyncRecord | null> {
  const db = env.DB;
  const now = deps.now ?? Date.now;
  const transaction = await findTransactionById(db, transactionId);
  if (!transaction) return null;

  const existing = await findFireflySyncByTransactionId(db, transaction.id);
  const instance = await findActiveFireflyInstance(db);
  if (!instance) return existing;

  const eligible =
    transaction.type === 'expense' &&
    transaction.status === 'accepted' &&
    transaction.amountMinor !== null &&
    transaction.amountMinor > 0;
  if (!eligible) {
    if (!existing) return null;
    if (existing.status === 'skipped') return existing;
    return failFireflySync(
      db,
      transaction.id,
      'Transaction is not an accepted expense; Firefly III sync was skipped',
      now(),
      'skipped',
    );
  }

  const categories = await listFireflyCategories(db, instance.id);
  const matchedCategory = transaction.category
    ? categories.find((category) => category.slug === transaction.category) ?? null
    : null;
  let split: FireflyTransactionSplit;
  let fingerprint: string;
  try {
    split = buildWithdrawalSplit(transaction, instance, matchedCategory?.name ?? null);
    fingerprint = await sha256Hex(
      JSON.stringify({ instanceId: instance.id, sourceAccount: instance.sourceAccount, split }),
    );
  } catch (err) {
    return failFireflySync(db, transaction.id, errorText(err), now());
  }

  if (
    existing &&
    existing.instanceId === instance.id &&
    existing.status === 'synced' &&
    existing.fingerprint === fingerprint
  ) {
    return existing;
  }

  const started = await startFireflySync(db, { transactionId: transaction.id, instanceId: instance.id, now: now() });
  if (!started) return null;

  try {
    if (!env.TOKEN_ENCRYPTION_KEY?.trim()) {
      throw new Error('TOKEN_ENCRYPTION_KEY is not configured; cannot decrypt the Firefly III token');
    }
    const token = await decryptToken(instance.tokenCiphertext, env.TOKEN_ENCRYPTION_KEY);
    const client = createFireflyClient({ baseUrl: instance.baseUrl, token, fetch: deps.fetch });

    let synced;
    if (started.fireflyTransactionId) {
      try {
        synced = await client.updateTransaction(started.fireflyTransactionId, split, started.fireflyJournalId);
      } catch (err) {
        if (err instanceof FireflyClientError && err.status === 404) {
          synced = await client.createTransaction(split);
        } else {
          throw err;
        }
      }
    } else {
      synced = await client.createTransaction(split);
    }

    const completed = await completeFireflySync(db, {
      transactionId: transaction.id,
      fireflyTransactionId: synced.fireflyTransactionId,
      fireflyJournalId: synced.fireflyJournalId,
      fingerprint,
      payload: split as unknown as Record<string, unknown>,
      now: now(),
    });
    console.log(
      JSON.stringify({
        event: 'firefly.synced',
        transactionId: transaction.id,
        instanceId: instance.id,
        fireflyTransactionId: synced.fireflyTransactionId,
      }),
    );
    return completed;
  } catch (err) {
    const failed = await failFireflySync(db, transaction.id, errorText(err), now());
    console.error(
      JSON.stringify({
        event: 'firefly.sync_failed',
        transactionId: transaction.id,
        instanceId: instance.id,
        error: errorText(err),
      }),
    );
    return failed;
  }
}

/** Syncs the transaction created (or kept) for a message, if any. */
export async function syncTransactionForMessage(
  env: FireflySyncEnv,
  messageId: string,
  deps: FireflySyncDeps = {},
): Promise<FireflySyncRecord | null> {
  const transaction = await findTransactionByMessageId(env.DB, messageId);
  if (!transaction) return null;
  return syncTransactionToFirefly(env, transaction.id, deps);
}
