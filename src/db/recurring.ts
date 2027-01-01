import type { RecurringFrequency, RecurringRecord } from '../domain/tracker';
import type { TransactionType } from '../domain/types';

interface RecurringRow {
  id: string;
  user_id: string;
  type: string;
  amount_minor: number;
  currency: string;
  merchant: string | null;
  category: string | null;
  notes: string | null;
  tags: string;
  account: string | null;
  card_last4: string | null;
  reference: string | null;
  frequency: string;
  next_run_at: number;
  last_run_at: number | null;
  active: number;
  created_at: number;
  updated_at: number;
}

function parseTags(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function mapRow(row: RecurringRow): RecurringRecord {
  return {
    id: row.id,
    userId: row.user_id,
    type: row.type as Exclude<TransactionType, 'unknown'>,
    amountMinor: row.amount_minor,
    currency: row.currency,
    merchant: row.merchant,
    category: row.category,
    notes: row.notes,
    tags: parseTags(row.tags),
    account: row.account,
    cardLast4: row.card_last4,
    reference: row.reference,
    frequency: row.frequency as RecurringFrequency,
    nextRunAt: row.next_run_at,
    lastRunAt: row.last_run_at,
    active: row.active === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listRecurring(
  db: D1Database,
  userId: string,
): Promise<RecurringRecord[]> {
  const { results } = await db
    .prepare('SELECT * FROM recurring_transactions WHERE user_id = ? ORDER BY active DESC, next_run_at ASC, id ASC')
    .bind(userId)
    .all<RecurringRow>();
  return (results ?? []).map(mapRow);
}

export async function listDueRecurring(
  db: D1Database,
  userId: string,
  now: number,
): Promise<RecurringRecord[]> {
  const { results } = await db
    .prepare(
      'SELECT * FROM recurring_transactions WHERE user_id = ? AND active = 1 AND next_run_at <= ? ORDER BY next_run_at ASC, id ASC',
    )
    .bind(userId, now)
    .all<RecurringRow>();
  return (results ?? []).map(mapRow);
}

export async function listAllDueRecurring(
  db: D1Database,
  now: number,
): Promise<RecurringRecord[]> {
  const { results } = await db
    .prepare('SELECT * FROM recurring_transactions WHERE active = 1 AND next_run_at <= ? ORDER BY next_run_at ASC, id ASC')
    .bind(now)
    .all<RecurringRow>();
  return (results ?? []).map(mapRow);
}

export async function findRecurringById(
  db: D1Database,
  userId: string,
  id: string,
): Promise<RecurringRecord | null> {
  const row = await db
    .prepare('SELECT * FROM recurring_transactions WHERE user_id = ? AND id = ?')
    .bind(userId, id)
    .first<RecurringRow>();
  return row ? mapRow(row) : null;
}

export async function createRecurring(
  db: D1Database,
  record: RecurringRecord,
): Promise<RecurringRecord> {
  await db
    .prepare(
      `INSERT INTO recurring_transactions
        (id, user_id, type, amount_minor, currency, merchant, category, notes, tags, account, card_last4,
         reference, frequency, next_run_at, last_run_at, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      record.id,
      record.userId,
      record.type,
      record.amountMinor,
      record.currency,
      record.merchant,
      record.category,
      record.notes,
      JSON.stringify(record.tags),
      record.account,
      record.cardLast4,
      record.reference,
      record.frequency,
      record.nextRunAt,
      record.lastRunAt,
      record.active ? 1 : 0,
      record.createdAt,
      record.updatedAt,
    )
    .run();
  return record;
}

export async function updateRecurring(
  db: D1Database,
  record: RecurringRecord,
): Promise<RecurringRecord> {
  await db
    .prepare(
      `UPDATE recurring_transactions
       SET type = ?, amount_minor = ?, currency = ?, merchant = ?, category = ?, notes = ?, tags = ?,
           account = ?, card_last4 = ?, reference = ?, frequency = ?, next_run_at = ?, active = ?,
           updated_at = ?
       WHERE id = ? AND user_id = ?`,
    )
    .bind(
      record.type,
      record.amountMinor,
      record.currency,
      record.merchant,
      record.category,
      record.notes,
      JSON.stringify(record.tags),
      record.account,
      record.cardLast4,
      record.reference,
      record.frequency,
      record.nextRunAt,
      record.active ? 1 : 0,
      record.updatedAt,
      record.id,
      record.userId,
    )
    .run();
  return record;
}

export async function deleteRecurring(
  db: D1Database,
  userId: string,
  id: string,
): Promise<boolean> {
  const result = await db
    .prepare('DELETE FROM recurring_transactions WHERE user_id = ? AND id = ?')
    .bind(userId, id)
    .run();
  return result.meta.changes > 0;
}

export async function hasRecurringOccurrence(
  db: D1Database,
  recurringId: string,
  scheduledFor: number,
): Promise<boolean> {
  const row = await db
    .prepare('SELECT 1 AS found FROM recurring_occurrences WHERE recurring_id = ? AND scheduled_for = ?')
    .bind(recurringId, scheduledFor)
    .first<{ found: number }>();
  return Boolean(row);
}
