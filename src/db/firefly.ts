import {
  buildCategorySlugs,
  type FireflyCategoryRecord,
  type FireflyInstanceRecord,
  type FireflySyncRecord,
  type FireflySyncStatus,
} from '../domain/firefly';

interface InstanceRow {
  id: string;
  name: string;
  base_url: string;
  token_ciphertext: string;
  source_account: string;
  is_active: number;
  last_connected_at: number | null;
  last_error: string | null;
  created_at: number;
  updated_at: number;
}

interface CategoryRow {
  instance_id: string;
  firefly_category_id: string;
  name: string;
  slug: string;
  created_at: number;
  updated_at: number;
}

interface SyncRow {
  transaction_id: string;
  instance_id: string;
  status: string;
  firefly_transaction_id: string | null;
  firefly_journal_id: string | null;
  fingerprint: string | null;
  payload: string | null;
  error: string | null;
  attempts: number;
  created_at: number;
  updated_at: number;
  synced_at: number | null;
}

function mapInstanceRow(row: InstanceRow): FireflyInstanceRecord {
  return {
    id: row.id,
    name: row.name,
    baseUrl: row.base_url,
    tokenCiphertext: row.token_ciphertext,
    sourceAccount: row.source_account,
    isActive: row.is_active === 1,
    lastConnectedAt: row.last_connected_at,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapCategoryRow(row: CategoryRow): FireflyCategoryRecord {
  return {
    instanceId: row.instance_id,
    fireflyCategoryId: row.firefly_category_id,
    name: row.name,
    slug: row.slug,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function parsePayload(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function mapSyncRow(row: SyncRow): FireflySyncRecord {
  return {
    transactionId: row.transaction_id,
    instanceId: row.instance_id,
    status: row.status as FireflySyncStatus,
    fireflyTransactionId: row.firefly_transaction_id,
    fireflyJournalId: row.firefly_journal_id,
    fingerprint: row.fingerprint,
    payload: parsePayload(row.payload),
    error: row.error,
    attempts: row.attempts,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    syncedAt: row.synced_at,
  };
}

export async function listFireflyInstances(db: D1Database): Promise<FireflyInstanceRecord[]> {
  const { results } = await db
    .prepare('SELECT * FROM firefly_instances ORDER BY is_active DESC, created_at ASC, id ASC')
    .all<InstanceRow>();
  return (results ?? []).map(mapInstanceRow);
}

export async function findFireflyInstanceById(db: D1Database, id: string): Promise<FireflyInstanceRecord | null> {
  const row = await db.prepare('SELECT * FROM firefly_instances WHERE id = ?').bind(id).first<InstanceRow>();
  return row ? mapInstanceRow(row) : null;
}

export async function findActiveFireflyInstance(db: D1Database): Promise<FireflyInstanceRecord | null> {
  const row = await db
    .prepare('SELECT * FROM firefly_instances WHERE is_active = 1 ORDER BY updated_at DESC LIMIT 1')
    .first<InstanceRow>();
  return row ? mapInstanceRow(row) : null;
}

export function prepareDeactivateFireflyInstances(db: D1Database, now: number): D1PreparedStatement {
  return db
    .prepare('UPDATE firefly_instances SET is_active = 0, updated_at = ? WHERE is_active = 1')
    .bind(now);
}

export function prepareInsertFireflyInstance(
  db: D1Database,
  instance: Omit<FireflyInstanceRecord, 'isActive' | 'lastConnectedAt' | 'lastError'> & {
    isActive: boolean;
    lastConnectedAt: number | null;
    lastError: string | null;
  },
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO firefly_instances
        (id, name, base_url, token_ciphertext, source_account, is_active, last_connected_at, last_error, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      instance.id,
      instance.name,
      instance.baseUrl,
      instance.tokenCiphertext,
      instance.sourceAccount,
      instance.isActive ? 1 : 0,
      instance.lastConnectedAt,
      instance.lastError,
      instance.createdAt,
      instance.updatedAt,
    );
}

export async function createActiveFireflyInstance(
  db: D1Database,
  instance: FireflyInstanceRecord,
  categories: Array<{ fireflyCategoryId: string; name: string }>,
): Promise<void> {
  const now = instance.createdAt;
  const withSlugs = buildCategorySlugs(categories);
  const categoryStatements = withSlugs.map((category) =>
    db
      .prepare(
        `INSERT INTO firefly_categories
          (instance_id, firefly_category_id, name, slug, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(instance.id, category.fireflyCategoryId, category.name, category.slug, now, now),
  );
  await db.batch([
    prepareDeactivateFireflyInstances(db, now),
    prepareInsertFireflyInstance(db, instance),
    ...categoryStatements,
  ]);
}

export async function activateFireflyInstance(db: D1Database, id: string, now: number): Promise<boolean> {
  const existing = await findFireflyInstanceById(db, id);
  if (!existing) return false;
  await db.batch([
    prepareDeactivateFireflyInstances(db, now),
    db.prepare('UPDATE firefly_instances SET is_active = 1, updated_at = ? WHERE id = ?').bind(now, id),
  ]);
  return true;
}

export async function deleteFireflyInstance(db: D1Database, id: string): Promise<boolean> {
  const result = await db.prepare('DELETE FROM firefly_instances WHERE id = ?').bind(id).run();
  return result.meta.changes > 0;
}

export async function updateFireflyConnectionState(
  db: D1Database,
  id: string,
  state: { lastConnectedAt?: number | null; lastError: string | null; now: number },
): Promise<void> {
  if (state.lastConnectedAt === undefined) {
    await db
      .prepare('UPDATE firefly_instances SET last_error = ?, updated_at = ? WHERE id = ?')
      .bind(state.lastError, state.now, id)
      .run();
  } else {
    await db
      .prepare(
        'UPDATE firefly_instances SET last_connected_at = ?, last_error = ?, updated_at = ? WHERE id = ?',
      )
      .bind(state.lastConnectedAt, state.lastError, state.now, id)
      .run();
  }
}

export async function listFireflyCategories(
  db: D1Database,
  instanceId: string,
): Promise<FireflyCategoryRecord[]> {
  const { results } = await db
    .prepare('SELECT * FROM firefly_categories WHERE instance_id = ? ORDER BY name COLLATE NOCASE ASC, slug ASC')
    .bind(instanceId)
    .all<CategoryRow>();
  return (results ?? []).map(mapCategoryRow);
}

export async function countFireflyCategories(db: D1Database, instanceId: string): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) AS count FROM firefly_categories WHERE instance_id = ?')
    .bind(instanceId)
    .first<{ count: number }>();
  return row?.count ?? 0;
}

export async function replaceFireflyCategories(
  db: D1Database,
  instanceId: string,
  categories: Array<{ fireflyCategoryId: string; name: string }>,
  now: number,
): Promise<FireflyCategoryRecord[]> {
  const withSlugs = buildCategorySlugs(categories);
  const statements: D1PreparedStatement[] = [
    db.prepare('DELETE FROM firefly_categories WHERE instance_id = ?').bind(instanceId),
    ...withSlugs.map((category) =>
      db
        .prepare(
          `INSERT INTO firefly_categories
            (instance_id, firefly_category_id, name, slug, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind(instanceId, category.fireflyCategoryId, category.name, category.slug, now, now),
    ),
  ];
  await db.batch(statements);
  return listFireflyCategories(db, instanceId);
}

export async function findFireflySyncByTransactionId(
  db: D1Database,
  transactionId: string,
): Promise<FireflySyncRecord | null> {
  const row = await db
    .prepare('SELECT * FROM firefly_syncs WHERE transaction_id = ?')
    .bind(transactionId)
    .first<SyncRow>();
  return row ? mapSyncRow(row) : null;
}

export async function listFireflySyncs(db: D1Database, limit = 100): Promise<FireflySyncRecord[]> {
  const { results } = await db
    .prepare('SELECT * FROM firefly_syncs ORDER BY updated_at DESC, transaction_id DESC LIMIT ?')
    .bind(limit)
    .all<SyncRow>();
  return (results ?? []).map(mapSyncRow);
}

export async function startFireflySync(
  db: D1Database,
  input: { transactionId: string; instanceId: string; now: number },
): Promise<FireflySyncRecord | null> {
  await db
    .prepare(
      `INSERT INTO firefly_syncs
        (transaction_id, instance_id, status, firefly_transaction_id, firefly_journal_id, fingerprint,
         payload, error, attempts, created_at, updated_at, synced_at)
       VALUES (?, ?, 'pending', NULL, NULL, NULL, NULL, NULL, 1, ?, ?, NULL)
       ON CONFLICT(transaction_id) DO UPDATE SET
         instance_id = excluded.instance_id,
         status = 'pending',
         firefly_transaction_id = CASE WHEN firefly_syncs.instance_id = excluded.instance_id
           THEN firefly_syncs.firefly_transaction_id ELSE NULL END,
         firefly_journal_id = CASE WHEN firefly_syncs.instance_id = excluded.instance_id
           THEN firefly_syncs.firefly_journal_id ELSE NULL END,
         fingerprint = CASE WHEN firefly_syncs.instance_id = excluded.instance_id
           THEN firefly_syncs.fingerprint ELSE NULL END,
         payload = CASE WHEN firefly_syncs.instance_id = excluded.instance_id
           THEN firefly_syncs.payload ELSE NULL END,
         synced_at = CASE WHEN firefly_syncs.instance_id = excluded.instance_id
           THEN firefly_syncs.synced_at ELSE NULL END,
         error = NULL,
         attempts = firefly_syncs.attempts + 1,
         updated_at = excluded.updated_at`,
    )
    .bind(input.transactionId, input.instanceId, input.now, input.now)
    .run();
  return findFireflySyncByTransactionId(db, input.transactionId);
}

export async function completeFireflySync(
  db: D1Database,
  input: {
    transactionId: string;
    fireflyTransactionId: string;
    fireflyJournalId: string | null;
    fingerprint: string;
    payload: Record<string, unknown>;
    now: number;
  },
): Promise<FireflySyncRecord | null> {
  await db
    .prepare(
      `UPDATE firefly_syncs
       SET status = 'synced', firefly_transaction_id = ?, firefly_journal_id = ?, fingerprint = ?,
           payload = ?, error = NULL, synced_at = ?, updated_at = ?
       WHERE transaction_id = ?`,
    )
    .bind(
      input.fireflyTransactionId,
      input.fireflyJournalId,
      input.fingerprint,
      JSON.stringify(input.payload),
      input.now,
      input.now,
      input.transactionId,
    )
    .run();
  return findFireflySyncByTransactionId(db, input.transactionId);
}

export async function failFireflySync(
  db: D1Database,
  transactionId: string,
  error: string,
  now: number,
  status: Extract<FireflySyncStatus, 'failed' | 'skipped'> = 'failed',
): Promise<FireflySyncRecord | null> {
  await db
    .prepare('UPDATE firefly_syncs SET status = ?, error = ?, updated_at = ? WHERE transaction_id = ?')
    .bind(status, error.slice(0, 1000), now, transactionId)
    .run();
  return findFireflySyncByTransactionId(db, transactionId);
}
