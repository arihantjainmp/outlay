import { parseTokenScopes, serializeTokenScopes, type TokenScope } from '../domain/agent';
import {
  DEFAULT_CATEGORIES,
  isUserRole,
  type ApiTokenRecord,
  type CategoryRecord,
  type UserRecord,
  type UserRole,
} from '../domain/tracker';

const LEGACY_USER_ID = 'legacy-owner';
const LEGACY_EMAIL = 'owner@local';

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  display_name: string | null;
  base_currency: string;
  role: UserRole;
  disabled_at: number | null;
  created_at: number;
  updated_at: number;
}

interface ApiTokenRow {
  id: string;
  user_id: string;
  name: string;
  token_prefix: string;
  scopes: string;
  last_used_at: number | null;
  created_at: number;
}

interface CategoryRow {
  id: string;
  user_id: string;
  name: string;
  slug: string;
  is_system: number;
  source: string;
  created_at: number;
  updated_at: number;
}

export function mapUserRow(row: UserRow): UserRecord {
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    displayName: row.display_name,
    baseCurrency: row.base_currency,
    role: isUserRole(row.role) ? row.role : 'user',
    disabledAt: row.disabled_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapApiTokenRow(row: ApiTokenRow): ApiTokenRecord {
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    tokenPrefix: row.token_prefix,
    scopes: parseTokenScopes(row.scopes),
    lastUsedAt: row.last_used_at,
    createdAt: row.created_at,
  };
}

export function mapCategoryRow(row: CategoryRow): CategoryRecord {
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    slug: row.slug,
    isSystem: row.is_system === 1,
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function findUserById(db: D1Database, id: string): Promise<UserRecord | null> {
  const row = await db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first<UserRow>();
  return row ? mapUserRow(row) : null;
}

export async function findUserByEmail(db: D1Database, email: string): Promise<UserRecord | null> {
  const row = await db
    .prepare('SELECT * FROM users WHERE email = ?')
    .bind(email.trim().toLowerCase())
    .first<UserRow>();
  return row ? mapUserRow(row) : null;
}

export function prepareDefaultCategories(
  db: D1Database,
  userId: string,
  now: number,
): D1PreparedStatement[] {
  return DEFAULT_CATEGORIES.map((category) =>
    db
      .prepare(
        `INSERT INTO categories (id, user_id, name, slug, is_system, source, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'default', ?, ?)
         ON CONFLICT (user_id, slug) DO NOTHING`,
      )
      .bind(
        crypto.randomUUID(),
        userId,
        category.name,
        category.slug,
        category.slug === 'uncategorized' ? 1 : 0,
        now,
        now,
      ),
  );
}

export async function createUser(
  db: D1Database,
  input: {
    id: string;
    email: string;
    passwordHash: string;
    displayName: string | null;
    baseCurrency: string;
    now: number;
  },
): Promise<UserRecord> {
  await db.batch([
    db
      .prepare(
        `INSERT INTO users (id, email, password_hash, display_name, base_currency, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        input.id,
        input.email.trim().toLowerCase(),
        input.passwordHash,
        input.displayName,
        input.baseCurrency,
        input.now,
        input.now,
      ),
    ...prepareDefaultCategories(db, input.id, input.now),
  ]);
  const user = await findUserById(db, input.id);
  if (!user) throw new Error('User was not created');
  return user;
}

export async function ensureLegacyUser(db: D1Database, now: number): Promise<UserRecord> {
  const existing = await findUserById(db, LEGACY_USER_ID);
  if (existing) return existing;
  try {
    return await createUser(db, {
      id: LEGACY_USER_ID,
      email: LEGACY_EMAIL,
      passwordHash: 'legacy-api-key',
      displayName: 'Owner',
      baseCurrency: 'INR',
      now,
    });
  } catch {
    const raced = await findUserById(db, LEGACY_USER_ID);
    if (raced) return raced;
    throw new Error('Could not create legacy user');
  }
}

export async function updateUser(
  db: D1Database,
  userId: string,
  patch: { displayName?: string | null; baseCurrency?: string; now: number },
): Promise<UserRecord | null> {
  const existing = await findUserById(db, userId);
  if (!existing) return null;
  await db
    .prepare(
      `UPDATE users
       SET display_name = ?, base_currency = ?, updated_at = ?
       WHERE id = ?`,
    )
    .bind(
      patch.displayName === undefined ? existing.displayName : patch.displayName,
      patch.baseCurrency ?? existing.baseCurrency,
      patch.now,
      userId,
    )
    .run();
  return findUserById(db, userId);
}

export async function createSession(
  db: D1Database,
  input: { tokenHash: string; userId: string; expiresAt: number; now: number },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO sessions (token_hash, user_id, expires_at, created_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(input.tokenHash, input.userId, input.expiresAt, input.now, input.now)
    .run();
}

export async function findSessionUser(
  db: D1Database,
  tokenHash: string,
  now: number,
): Promise<UserRecord | null> {
  const row = await db
    .prepare(
      `SELECT u.* FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ? AND u.disabled_at IS NULL`,
    )
    .bind(tokenHash, now)
    .first<UserRow>();
  if (!row) return null;
  await db
    .prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?')
    .bind(now, tokenHash)
    .run();
  return mapUserRow(row);
}

export async function deleteSession(db: D1Database, tokenHash: string): Promise<void> {
  await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
}

export async function createApiToken(
  db: D1Database,
  input: {
    id: string;
    userId: string;
    name: string;
    tokenPrefix: string;
    tokenHash: string;
    scopes: readonly TokenScope[];
    now: number;
  },
): Promise<ApiTokenRecord> {
  await db
    .prepare(
      `INSERT INTO api_tokens (id, user_id, name, token_prefix, token_hash, scopes, last_used_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
    )
    .bind(
      input.id,
      input.userId,
      input.name,
      input.tokenPrefix,
      input.tokenHash,
      serializeTokenScopes(input.scopes),
      input.now,
    )
    .run();
  const row = await db
    .prepare('SELECT * FROM api_tokens WHERE id = ?')
    .bind(input.id)
    .first<ApiTokenRow>();
  if (!row) throw new Error('API token was not created');
  return mapApiTokenRow(row);
}

export interface ApiTokenAuth {
  user: UserRecord;
  tokenId: string;
  tokenName: string;
  scopes: TokenScope[];
}

export async function findApiTokenAuth(
  db: D1Database,
  tokenHash: string,
  now: number,
): Promise<ApiTokenAuth | null> {
  const row = await db
    .prepare(
      `SELECT u.*, t.id AS token_id, t.name AS token_name, t.scopes AS token_scopes
       FROM api_tokens t
       JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = ? AND (t.expires_at IS NULL OR t.expires_at > ?) AND u.disabled_at IS NULL`,
    )
    .bind(tokenHash, now)
    .first<UserRow & { token_id: string; token_name: string; token_scopes: string }>();
  if (!row) return null;
  await db
    .prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?')
    .bind(now, row.token_id)
    .run();
  return {
    user: mapUserRow(row),
    tokenId: row.token_id,
    tokenName: row.token_name,
    scopes: parseTokenScopes(row.token_scopes),
  };
}

export async function listApiTokens(db: D1Database, userId: string): Promise<ApiTokenRecord[]> {
  const { results } = await db
    .prepare('SELECT * FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC, id DESC')
    .bind(userId)
    .all<ApiTokenRow>();
  return (results ?? []).map(mapApiTokenRow);
}

/**
 * Revokes every credential for a user: sessions, API/OAuth access tokens,
 * OAuth grants and refresh tokens, and pending OAuth authorization records.
 * Existing audit-log rows are retained; their token reference is nulled by FK.
 */
export async function revokeUserCredentials(db: D1Database, userId: string, now: number): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM api_tokens WHERE user_id = ?').bind(userId),
    db
      .prepare('UPDATE oauth_grants SET revoked_at = COALESCE(revoked_at, ?) WHERE user_id = ?')
      .bind(now, userId),
    db
      .prepare(
        `UPDATE oauth_refresh_tokens SET revoked_at = COALESCE(revoked_at, ?)
         WHERE grant_id IN (SELECT id FROM oauth_grants WHERE user_id = ?)`,
      )
      .bind(now, userId),
    db.prepare('DELETE FROM oauth_authorization_requests WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM oauth_authorization_codes WHERE user_id = ?').bind(userId),
  ]);
}

export async function deleteApiToken(
  db: D1Database,
  userId: string,
  id: string,
  now: number,
): Promise<boolean> {
  const row = await db
    .prepare('SELECT oauth_client_id FROM api_tokens WHERE id = ? AND user_id = ?')
    .bind(id, userId)
    .first<{ oauth_client_id: string | null }>();
  if (!row) return false;
  const statements = [db.prepare('DELETE FROM api_tokens WHERE id = ? AND user_id = ?').bind(id, userId)];
  if (row.oauth_client_id) {
    statements.push(
      db
        .prepare('UPDATE oauth_grants SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ? AND user_id = ?')
        .bind(now, id, userId),
    );
    statements.push(
      db
        .prepare('UPDATE oauth_refresh_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE grant_id = ?')
        .bind(now, id),
    );
  }
  const results = await db.batch(statements);
  return (results[0]?.meta.changes ?? 0) > 0;
}

