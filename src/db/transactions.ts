import type {
  Direction,
  TransactionRecord,
  TransactionType,
  ValidationStatus,
} from '../domain/types';

interface TransactionRow {
  id: string;
  message_id: string;
  type: string;
  status: string;
  amount_minor: number | null;
  currency: string;
  merchant: string | null;
  transaction_date: number;
  account: string | null;
  card_last4: string | null;
  direction: string | null;
  category: string | null;
  reference: string | null;
  balance_minor: number | null;
  confidence: number;
  validation_flags: string;
  details: string;
  created_at: number;
  updated_at: number;
}

function parseStringArray(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function parseObject(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function mapTransactionRow(row: TransactionRow): TransactionRecord {
  return {
    id: row.id,
    messageId: row.message_id,
    type: row.type as TransactionType,
    status: row.status as ValidationStatus,
    amountMinor: row.amount_minor,
    currency: row.currency,
    merchant: row.merchant,
    transactionDate: row.transaction_date,
    account: row.account,
    cardLast4: row.card_last4,
    direction: (row.direction as Direction | null) ?? null,
    category: row.category,
    reference: row.reference,
    balanceMinor: row.balance_minor,
    confidence: row.confidence,
    validationFlags: parseStringArray(row.validation_flags),
    details: parseObject(row.details),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * One transaction row per message. Reprocessing updates the existing row in
 * place (keeping its id and created_at) so transaction ids stay stable.
 */
export function prepareUpsertTransaction(db: D1Database, tx: TransactionRecord): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO transactions
        (id, message_id, type, status, amount_minor, currency, merchant, transaction_date, account, card_last4,
         direction, category, reference, balance_minor, confidence, validation_flags, details, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (message_id) DO UPDATE SET
         type = excluded.type,
         status = excluded.status,
         amount_minor = excluded.amount_minor,
         currency = excluded.currency,
         merchant = excluded.merchant,
         transaction_date = excluded.transaction_date,
         account = excluded.account,
         card_last4 = excluded.card_last4,
         direction = excluded.direction,
         category = excluded.category,
         reference = excluded.reference,
         balance_minor = excluded.balance_minor,
         confidence = excluded.confidence,
         validation_flags = excluded.validation_flags,
         details = excluded.details,
         updated_at = excluded.updated_at`,
    )
    .bind(
      tx.id,
      tx.messageId,
      tx.type,
      tx.status,
      tx.amountMinor,
      tx.currency,
      tx.merchant,
      tx.transactionDate,
      tx.account,
      tx.cardLast4,
      tx.direction,
      tx.category,
      tx.reference,
      tx.balanceMinor,
      tx.confidence,
      JSON.stringify(tx.validationFlags),
      JSON.stringify(tx.details),
      tx.createdAt,
      tx.updatedAt,
    );
}

export async function findTransactionById(db: D1Database, id: string): Promise<TransactionRecord | null> {
  const row = await db.prepare('SELECT * FROM transactions WHERE id = ?').bind(id).first<TransactionRow>();
  return row ? mapTransactionRow(row) : null;
}

export async function findTransactionByMessageId(
  db: D1Database,
  messageId: string,
): Promise<TransactionRecord | null> {
  const row = await db
    .prepare('SELECT * FROM transactions WHERE message_id = ?')
    .bind(messageId)
    .first<TransactionRow>();
  return row ? mapTransactionRow(row) : null;
}

export interface TransactionListFilters {
  status?: ValidationStatus;
  type?: TransactionType;
  currency?: string;
  fromMs?: number;
  toMs?: number;
  limit: number;
  cursor?: { createdAt: number; id: string };
}

export async function listTransactions(
  db: D1Database,
  filters: TransactionListFilters,
): Promise<{ items: TransactionRecord[]; hasMore: boolean }> {
  const conditions: string[] = [];
  const binds: unknown[] = [];
  if (filters.status) {
    conditions.push('status = ?');
    binds.push(filters.status);
  }
  if (filters.type) {
    conditions.push('type = ?');
    binds.push(filters.type);
  }
  if (filters.currency) {
    conditions.push('currency = ?');
    binds.push(filters.currency);
  }
  if (filters.fromMs !== undefined) {
    conditions.push('transaction_date >= ?');
    binds.push(filters.fromMs);
  }
  if (filters.toMs !== undefined) {
    conditions.push('transaction_date <= ?');
    binds.push(filters.toMs);
  }
  if (filters.cursor) {
    conditions.push('(created_at < ? OR (created_at = ? AND id < ?))');
    binds.push(filters.cursor.createdAt, filters.cursor.createdAt, filters.cursor.id);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const { results } = await db
    .prepare(`SELECT * FROM transactions ${where} ORDER BY created_at DESC, id DESC LIMIT ?`)
    .bind(...binds, filters.limit + 1)
    .all<TransactionRow>();
  const rows = results ?? [];
  return {
    items: rows.slice(0, filters.limit).map(mapTransactionRow),
    hasMore: rows.length > filters.limit,
  };
}
