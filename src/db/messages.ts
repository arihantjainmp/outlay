import { parseStoredLocationDetails } from '../domain/location';
import type { MessageLocationDetails, MessageOutcome, MessageRecord, MessageStatus } from '../domain/types';

interface MessageRow {
  id: string;
  user_id: string;
  sender: string;
  body: string;
  received_at: number;
  location: string | null;
  location_details: string | null;
  metadata: string | null;
  content_hash: string;
  idempotency_key: string | null;
  status: string;
  outcome: string | null;
  attempts: number;
  last_error: string | null;
  created_at: number;
  updated_at: number;
  processed_at: number | null;
}

function mapMessageRow(row: MessageRow): MessageRecord {
  let metadata: Record<string, unknown> | null = null;
  if (row.metadata) {
    try {
      const parsed: unknown = JSON.parse(row.metadata);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        metadata = parsed as Record<string, unknown>;
      }
    } catch {
      metadata = null;
    }
  }
  let locationDetails: MessageLocationDetails | null = null;
  if (row.location_details) {
    try {
      locationDetails = parseStoredLocationDetails(JSON.parse(row.location_details));
    } catch {
      locationDetails = null;
    }
  }
  return {
    id: row.id,
    userId: row.user_id,
    sender: row.sender,
    body: row.body,
    receivedAt: row.received_at,
    location: row.location,
    locationDetails,
    metadata,
    contentHash: row.content_hash,
    idempotencyKey: row.idempotency_key,
    status: row.status as MessageStatus,
    outcome: (row.outcome as MessageOutcome | null) ?? null,
    attempts: row.attempts,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    processedAt: row.processed_at,
  };
}

export interface NewMessage {
  id: string;
  userId: string;
  sender: string;
  body: string;
  receivedAt: number;
  location: string | null;
  locationDetails: MessageLocationDetails | null;
  metadata: Record<string, unknown> | null;
  contentHash: string;
  idempotencyKey: string | null;
  createdAt: number;
}

export async function insertMessage(db: D1Database, message: NewMessage): Promise<void> {
  await db
    .prepare(
      `INSERT INTO messages
        (id, user_id, sender, body, received_at, location, location_details, metadata, content_hash, idempotency_key, status, outcome, attempts, last_error, created_at, updated_at, processed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, 0, NULL, ?, ?, NULL)`,
    )
    .bind(
      message.id,
      message.userId,
      message.sender,
      message.body,
      message.receivedAt,
      message.location,
      message.locationDetails === null ? null : JSON.stringify(message.locationDetails),
      message.metadata === null ? null : JSON.stringify(message.metadata),
      message.contentHash,
      message.idempotencyKey,
      message.createdAt,
      message.createdAt,
    )
    .run();
}

export interface DeletedMessage {
  id: string;
  /** SMS-derived transaction removed by the message cascade, if any. */
  deletedTransactionId: string | null;
}

/**
 * Deletes a message owned by the user. Pipeline runs and any linked SMS
 * transaction are removed by the schema's ON DELETE CASCADE constraints.
 */
export async function deleteMessage(
  db: D1Database,
  id: string,
  userId: string,
): Promise<DeletedMessage | null> {
  const [transactionResult, deleteResult] = await db.batch([
    db.prepare('SELECT id FROM transactions WHERE message_id = ? AND user_id = ?').bind(id, userId),
    db.prepare('DELETE FROM messages WHERE id = ? AND user_id = ?').bind(id, userId),
  ]);
  if (deleteResult.meta.changes === 0) return null;
  const transaction = transactionResult.results?.[0] as { id?: string } | undefined;
  return { id, deletedTransactionId: transaction?.id ?? null };
}

export async function findMessageById(
  db: D1Database,
  id: string,
  userId?: string,
): Promise<MessageRecord | null> {
  const row = userId
    ? await db
        .prepare('SELECT * FROM messages WHERE id = ? AND user_id = ?')
        .bind(id, userId)
        .first<MessageRow>()
    : await db.prepare('SELECT * FROM messages WHERE id = ?').bind(id).first<MessageRow>();
  return row ? mapMessageRow(row) : null;
}

/**
 * Finds an existing message matching either the deterministic content hash or
 * the caller supplied idempotency key. Either signal makes the submission a
 * duplicate.
 */
export async function findDuplicateMessage(
  db: D1Database,
  userId: string,
  contentHash: string,
  idempotencyKey: string | null,
): Promise<MessageRecord | null> {
  const row = await db
    .prepare(
      `SELECT * FROM messages
       WHERE user_id = ?
         AND (content_hash = ? OR (? IS NOT NULL AND idempotency_key = ?))
       ORDER BY created_at ASC, id ASC
       LIMIT 1`,
    )
    .bind(userId, contentHash, idempotencyKey, idempotencyKey)
    .first<MessageRow>();
  return row ? mapMessageRow(row) : null;
}

export interface MessageListFilters {
  userId: string;
  status?: MessageStatus;
  outcome?: MessageOutcome;
  sender?: string;
  q?: string;
  fromMs?: number;
  toMs?: number;
  limit: number;
  cursor?: { createdAt: number; id: string };
  offset?: number;
}

export async function listMessages(
  db: D1Database,
  filters: MessageListFilters,
): Promise<{ items: MessageRecord[]; hasMore: boolean; total: number }> {
  const filterConditions: string[] = ['user_id = ?'];
  const filterBinds: unknown[] = [filters.userId];
  if (filters.status) {
    filterConditions.push('status = ?');
    filterBinds.push(filters.status);
  }
  if (filters.outcome) {
    filterConditions.push('outcome = ?');
    filterBinds.push(filters.outcome);
  }
  if (filters.sender) {
    filterConditions.push("LOWER(sender) LIKE ? ESCAPE '\\'");
    const escaped = filters.sender.toLowerCase().replace(/[\\%_]/g, (char) => `\\${char}`);
    filterBinds.push(`%${escaped}%`);
  }
  if (filters.q) {
    filterConditions.push(
      "(LOWER(sender) LIKE ? ESCAPE '\\' OR LOWER(body) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(location, '')) LIKE ? ESCAPE '\\')",
    );
    const escaped = filters.q.toLowerCase().replace(/[\\%_]/g, (char) => `\\${char}`);
    const pattern = `%${escaped}%`;
    filterBinds.push(pattern, pattern, pattern);
  }
  if (filters.fromMs !== undefined) {
    filterConditions.push('received_at >= ?');
    filterBinds.push(filters.fromMs);
  }
  if (filters.toMs !== undefined) {
    filterConditions.push('received_at <= ?');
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
      .prepare(`SELECT * FROM messages ${where} ORDER BY created_at DESC, id DESC ${paginationSql}`)
      .bind(...pageBinds)
      .all<MessageRow>(),
    db
      .prepare(`SELECT COUNT(*) AS total FROM messages ${filterWhere}`)
      .bind(...filterBinds)
      .first<{ total: number }>(),
  ]);
  const rows = results ?? [];
  return {
    items: rows.slice(0, filters.limit).map(mapMessageRow),
    hasMore: rows.length > filters.limit,
    total: totalRow?.total ?? 0,
  };
}

/** Atomically moves a `pending` message to `processing` and bumps attempts. */
export async function claimPendingMessage(db: D1Database, id: string, now: number): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE messages
       SET status = 'processing', attempts = attempts + 1, updated_at = ?
       WHERE id = ? AND status = 'pending'`,
    )
    .bind(now, id)
    .run();
  return result.meta.changes > 0;
}

/**
 * A `processing` claim older than this is considered abandoned (for example,
 * the Worker isolate was evicted mid-run) and may be reclaimed by a reprocess.
 */
export const PROCESSING_STALE_MS = 5 * 60_000;

/**
 * Atomically claims a message for a reprocess run. Prior outcome and
 * transaction remain intact until the new run completes. Messages actively
 * being processed are not claimable; stale `processing` claims are.
 */
export async function claimMessageForReprocess(db: D1Database, id: string, now: number): Promise<boolean> {
  const staleBefore = now - PROCESSING_STALE_MS;
  const result = await db
    .prepare(
      `UPDATE messages
       SET status = 'processing', attempts = attempts + 1, last_error = NULL, updated_at = ?
       WHERE id = ?
         AND (status IN ('pending', 'completed', 'failed') OR (status = 'processing' AND updated_at < ?))`,
    )
    .bind(now, id, staleBefore)
    .run();
  return result.meta.changes > 0;
}
