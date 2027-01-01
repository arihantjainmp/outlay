import type { MessageOutcome, MessageRecord, MessageStatus } from '../domain/types';

interface MessageRow {
  id: string;
  sender: string;
  body: string;
  received_at: number;
  location: string | null;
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
  return {
    id: row.id,
    sender: row.sender,
    body: row.body,
    receivedAt: row.received_at,
    location: row.location,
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
  sender: string;
  body: string;
  receivedAt: number;
  location: string | null;
  metadata: Record<string, unknown> | null;
  contentHash: string;
  idempotencyKey: string | null;
  createdAt: number;
}

export async function insertMessage(db: D1Database, message: NewMessage): Promise<void> {
  await db
    .prepare(
      `INSERT INTO messages
        (id, sender, body, received_at, location, metadata, content_hash, idempotency_key, status, outcome, attempts, last_error, created_at, updated_at, processed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, 0, NULL, ?, ?, NULL)`,
    )
    .bind(
      message.id,
      message.sender,
      message.body,
      message.receivedAt,
      message.location,
      message.metadata === null ? null : JSON.stringify(message.metadata),
      message.contentHash,
      message.idempotencyKey,
      message.createdAt,
      message.createdAt,
    )
    .run();
}

export async function findMessageById(db: D1Database, id: string): Promise<MessageRecord | null> {
  const row = await db.prepare('SELECT * FROM messages WHERE id = ?').bind(id).first<MessageRow>();
  return row ? mapMessageRow(row) : null;
}

/**
 * Finds an existing message matching either the deterministic content hash or
 * the caller supplied idempotency key. Either signal makes the submission a
 * duplicate.
 */
export async function findDuplicateMessage(
  db: D1Database,
  contentHash: string,
  idempotencyKey: string | null,
): Promise<MessageRecord | null> {
  const row = await db
    .prepare(
      `SELECT * FROM messages
       WHERE content_hash = ? OR (? IS NOT NULL AND idempotency_key = ?)
       ORDER BY created_at ASC, id ASC
       LIMIT 1`,
    )
    .bind(contentHash, idempotencyKey, idempotencyKey)
    .first<MessageRow>();
  return row ? mapMessageRow(row) : null;
}

export interface MessageListFilters {
  status?: MessageStatus;
  outcome?: MessageOutcome;
  limit: number;
  cursor?: { createdAt: number; id: string };
}

export async function listMessages(
  db: D1Database,
  filters: MessageListFilters,
): Promise<{ items: MessageRecord[]; hasMore: boolean }> {
  const conditions: string[] = [];
  const binds: unknown[] = [];
  if (filters.status) {
    conditions.push('status = ?');
    binds.push(filters.status);
  }
  if (filters.outcome) {
    conditions.push('outcome = ?');
    binds.push(filters.outcome);
  }
  if (filters.cursor) {
    conditions.push('(created_at < ? OR (created_at = ? AND id < ?))');
    binds.push(filters.cursor.createdAt, filters.cursor.createdAt, filters.cursor.id);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const { results } = await db
    .prepare(`SELECT * FROM messages ${where} ORDER BY created_at DESC, id DESC LIMIT ?`)
    .bind(...binds, filters.limit + 1)
    .all<MessageRow>();
  const rows = results ?? [];
  return {
    items: rows.slice(0, filters.limit).map(mapMessageRow),
    hasMore: rows.length > filters.limit,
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
