import {
  listAllDueRecurring,
  listDueRecurring,
  hasRecurringOccurrence,
} from '../db/recurring';
import { prepareInsertTransaction } from '../db/transactions';
import { advanceRecurring, type RecurringRecord } from '../domain/tracker';
import type { Direction, TransactionRecord } from '../domain/types';

export interface RecurringRunDeps {
  now?: () => number;
  generateId?: () => string;
}

const MAX_OCCURRENCES_PER_TEMPLATE_RUN = 24;

function directionForType(type: RecurringRecord['type']): Direction {
  return type === 'refund' ? 'credit' : 'debit';
}

/**
 * Materializes one occurrence of a recurring template and advances next_run_at.
 * Uses a unique occurrence row so concurrent runs cannot duplicate a period.
 */
export async function materializeRecurringOccurrence(
  db: D1Database,
  recurring: RecurringRecord,
  scheduledFor: number,
  deps: RecurringRunDeps = {},
): Promise<TransactionRecord | null> {
  if (await hasRecurringOccurrence(db, recurring.id, scheduledFor)) return null;
  const now = deps.now ? deps.now() : Date.now();
  const id = deps.generateId ? deps.generateId() : crypto.randomUUID();
  const nextRunAt = advanceRecurring(scheduledFor, recurring.frequency);
  const transaction: TransactionRecord = {
    id,
    userId: recurring.userId,
    messageId: null,
    source: 'recurring',
    recurringId: recurring.id,
    type: recurring.type,
    status: 'accepted',
    amountMinor: recurring.amountMinor,
    currency: recurring.currency,
    merchant: recurring.merchant,
    transactionDate: scheduledFor,
    account: recurring.account,
    cardLast4: recurring.cardLast4,
    direction: directionForType(recurring.type),
    category: recurring.category,
    reference: recurring.reference,
    balanceMinor: null,
    notes: recurring.notes,
    tags: Array.from(new Set([...recurring.tags, 'recurring'])),
    confidence: 1,
    validationFlags: [],
    details: { source: 'recurring', recurringId: recurring.id },
    createdAt: now,
    updatedAt: now,
  };
  try {
    await db.batch([
      prepareInsertTransaction(db, transaction),
      db
        .prepare(
          `INSERT INTO recurring_occurrences (recurring_id, scheduled_for, transaction_id, created_at)
           VALUES (?, ?, ?, ?)`,
        )
        .bind(recurring.id, scheduledFor, transaction.id, now),
      db
        .prepare(
          `UPDATE recurring_transactions
           SET next_run_at = ?, last_run_at = ?, updated_at = ?
           WHERE id = ? AND user_id = ?`,
        )
        .bind(nextRunAt, scheduledFor, now, recurring.id, recurring.userId),
    ]);
    return transaction;
  } catch (err) {
    // A racing run inserted the same occurrence first; treat as a no-op.
    if (err instanceof Error && /UNIQUE|constraint/i.test(err.message)) return null;
    throw err;
  }
}

/** Runs all due occurrences for one template (capped to avoid runaway catch-up). */
export async function runDueForTemplate(
  db: D1Database,
  recurring: RecurringRecord,
  now: number,
  deps: RecurringRunDeps = {},
): Promise<TransactionRecord[]> {
  const created: TransactionRecord[] = [];
  let current = recurring;
  for (let i = 0; i < MAX_OCCURRENCES_PER_TEMPLATE_RUN; i++) {
    if (!current.active || current.nextRunAt > now) break;
    const transaction = await materializeRecurringOccurrence(db, current, current.nextRunAt, deps);
    if (transaction) created.push(transaction);
    current = {
      ...current,
      nextRunAt: advanceRecurring(current.nextRunAt, current.frequency),
      lastRunAt: current.nextRunAt,
    };
  }
  return created;
}

export async function runDueRecurringForUser(
  db: D1Database,
  userId: string,
  now: number,
  deps: RecurringRunDeps = {},
): Promise<TransactionRecord[]> {
  const due = await listDueRecurring(db, userId, now);
  const created: TransactionRecord[] = [];
  for (const recurring of due) {
    created.push(...(await runDueForTemplate(db, recurring, now, deps)));
  }
  return created;
}

/** Runs due recurring templates for every user (scheduled cron entrypoint). */
export async function runDueRecurringForAllUsers(
  db: D1Database,
  now: number,
  deps: RecurringRunDeps = {},
): Promise<TransactionRecord[]> {
  const due = await listAllDueRecurring(db, now);
  const created: TransactionRecord[] = [];
  for (const recurring of due) {
    created.push(...(await runDueForTemplate(db, recurring, now, deps)));
  }
  return created;
}
