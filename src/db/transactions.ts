import type {
  Direction,
  TransactionRecord,
  TransactionSource,
  TransactionType,
  ValidationStatus,
} from '../domain/types';

interface TransactionRow {
  id: string;
  user_id: string;
  message_id: string | null;
  source: string;
  recurring_id: string | null;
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
  notes: string | null;
  tags: string;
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
    userId: row.user_id,
    messageId: row.message_id,
    source: (row.source as TransactionSource) ?? 'sms',
    recurringId: row.recurring_id,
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
    notes: row.notes,
    tags: parseStringArray(row.tags),
    confidence: row.confidence,
    validationFlags: parseStringArray(row.validation_flags),
    details: parseObject(row.details),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * One SMS transaction row per message. Reprocessing updates the existing row
 * in place (keeping its id and created_at) so transaction ids stay stable.
 */
export function prepareUpsertTransaction(db: D1Database, tx: TransactionRecord): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO transactions
        (id, user_id, message_id, source, recurring_id, type, status, amount_minor, currency, merchant,
         transaction_date, account, card_last4, direction, category, reference, balance_minor, notes, tags,
         confidence, validation_flags, details, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
         notes = excluded.notes,
         tags = excluded.tags,
         confidence = excluded.confidence,
         validation_flags = excluded.validation_flags,
         details = excluded.details,
         updated_at = excluded.updated_at`,
    )
    .bind(
      tx.id,
      tx.userId,
      tx.messageId,
      tx.source,
      tx.recurringId,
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
      tx.notes,
      JSON.stringify(tx.tags),
      tx.confidence,
      JSON.stringify(tx.validationFlags),
      JSON.stringify(tx.details),
      tx.createdAt,
      tx.updatedAt,
    );
}

export function prepareInsertTransaction(db: D1Database, tx: TransactionRecord): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO transactions
        (id, user_id, message_id, source, recurring_id, type, status, amount_minor, currency, merchant,
         transaction_date, account, card_last4, direction, category, reference, balance_minor, notes, tags,
         confidence, validation_flags, details, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      tx.id,
      tx.userId,
      tx.messageId,
      tx.source,
      tx.recurringId,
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
      tx.notes,
      JSON.stringify(tx.tags),
      tx.confidence,
      JSON.stringify(tx.validationFlags),
      JSON.stringify(tx.details),
      tx.createdAt,
      tx.updatedAt,
    );
}

export function prepareUpdateTransaction(db: D1Database, tx: TransactionRecord): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE transactions SET
         type = ?, status = ?, amount_minor = ?, currency = ?, merchant = ?, transaction_date = ?,
         account = ?, card_last4 = ?, direction = ?, category = ?, reference = ?, balance_minor = ?,
         notes = ?, tags = ?, validation_flags = ?, details = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`,
    )
    .bind(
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
      tx.notes,
      JSON.stringify(tx.tags),
      JSON.stringify(tx.validationFlags),
      JSON.stringify(tx.details),
      tx.updatedAt,
      tx.id,
      tx.userId,
    );
}

export async function findTransactionById(
  db: D1Database,
  id: string,
  userId?: string,
): Promise<TransactionRecord | null> {
  const row = userId
    ? await db
        .prepare('SELECT * FROM transactions WHERE id = ? AND user_id = ?')
        .bind(id, userId)
        .first<TransactionRow>()
    : await db.prepare('SELECT * FROM transactions WHERE id = ?').bind(id).first<TransactionRow>();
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
  userId: string;
  status?: ValidationStatus;
  type?: TransactionType;
  currency?: string;
  category?: string;
  source?: TransactionSource;
  tag?: string;
  q?: string;
  fromMs?: number;
  toMs?: number;
  limit: number;
  cursor?: { createdAt: number; id: string };
  offset?: number;
}

export async function listTransactions(
  db: D1Database,
  filters: TransactionListFilters,
): Promise<{ items: TransactionRecord[]; hasMore: boolean; total: number }> {
  const filterConditions: string[] = ['user_id = ?'];
  const filterBinds: unknown[] = [filters.userId];
  if (filters.status) {
    filterConditions.push('status = ?');
    filterBinds.push(filters.status);
  }
  if (filters.type) {
    filterConditions.push('type = ?');
    filterBinds.push(filters.type);
  }
  if (filters.currency) {
    filterConditions.push('currency = ?');
    filterBinds.push(filters.currency);
  }
  if (filters.category) {
    filterConditions.push('category = ?');
    filterBinds.push(filters.category);
  }
  if (filters.source) {
    filterConditions.push('source = ?');
    filterBinds.push(filters.source);
  }
  if (filters.tag) {
    filterConditions.push('EXISTS (SELECT 1 FROM json_each(transactions.tags) WHERE json_each.value = ?)');
    filterBinds.push(filters.tag);
  }
  if (filters.q) {
    const pattern = `%${filters.q.toLowerCase()}%`;
    filterConditions.push(
      `(LOWER(COALESCE(merchant, '')) LIKE ? OR LOWER(COALESCE(notes, '')) LIKE ? OR LOWER(COALESCE(reference, '')) LIKE ? OR LOWER(COALESCE(account, '')) LIKE ? OR LOWER(COALESCE(category, '')) LIKE ? OR LOWER(tags) LIKE ?)`,
    );
    filterBinds.push(pattern, pattern, pattern, pattern, pattern, pattern);
  }
  if (filters.fromMs !== undefined) {
    filterConditions.push('transaction_date >= ?');
    filterBinds.push(filters.fromMs);
  }
  if (filters.toMs !== undefined) {
    filterConditions.push('transaction_date <= ?');
    filterBinds.push(filters.toMs);
  }

  const conditions = [...filterConditions];
  const binds = [...filterBinds];
  if (filters.cursor) {
    conditions.push('(created_at < ? OR (created_at = ? AND id < ?))');
    binds.push(filters.cursor.createdAt, filters.cursor.createdAt, filters.cursor.id);
  }
  const where = `WHERE ${conditions.join(' AND ')}`;
  const filterWhere = `WHERE ${filterConditions.join(' AND ')}`;
  const pageBinds = [...binds, filters.limit + 1];
  let paginationSql = 'LIMIT ?';
  if (filters.offset !== undefined) {
    paginationSql += ' OFFSET ?';
    pageBinds.push(filters.offset);
  }
  const [{ results }, totalRow] = await Promise.all([
    db
      .prepare(`SELECT * FROM transactions ${where} ORDER BY created_at DESC, id DESC ${paginationSql}`)
      .bind(...pageBinds)
      .all<TransactionRow>(),
    db
      .prepare(`SELECT COUNT(*) AS total FROM transactions ${filterWhere}`)
      .bind(...filterBinds)
      .first<{ total: number }>(),
  ]);
  const rows = results ?? [];
  return {
    items: rows.slice(0, filters.limit).map(mapTransactionRow),
    hasMore: rows.length > filters.limit,
    total: totalRow?.total ?? 0,
  };
}

export async function listTransactionMonths(db: D1Database, userId: string): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT DISTINCT strftime('%Y-%m', transaction_date / 1000, 'unixepoch') AS month
       FROM transactions
       WHERE user_id = ? AND status = 'accepted'
       ORDER BY month DESC`,
    )
    .bind(userId)
    .all<{ month: string | null }>();
  return (results ?? [])
    .map((row) => row.month)
    .filter((month): month is string => Boolean(month && /^\d{4}-\d{2}$/.test(month)));
}

export async function listTransactionsInRange(
  db: D1Database,
  userId: string,
  startMs: number,
  endMs: number,
): Promise<TransactionRecord[]> {
  const { results } = await db
    .prepare(
      `SELECT * FROM transactions
       WHERE user_id = ? AND transaction_date >= ? AND transaction_date <= ?
       ORDER BY transaction_date ASC, created_at ASC`,
    )
    .bind(userId, startMs, endMs)
    .all<TransactionRow>();
  return (results ?? []).map(mapTransactionRow);
}
