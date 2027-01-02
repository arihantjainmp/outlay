import {
  isSignupMode,
  type AdminAuditRecord,
  type AdminOverview,
  type AdminUserRecord,
  type SignupInviteRecord,
  type SignupMode,
} from '../domain/admin';
import { isUserRole, type UserRole } from '../domain/tracker';

interface InviteRow {
  id: string;
  token_hash: string;
  token_prefix: string;
  email: string | null;
  label: string | null;
  max_uses: number;
  uses: number;
  expires_at: number;
  revoked_at: number | null;
  last_used_at: number | null;
  created_by_user_id: string | null;
  creator_email: string | null;
  created_at: number;
}

interface AdminUserRow {
  id: string;
  email: string;
  display_name: string | null;
  base_currency: string;
  role: string;
  disabled_at: number | null;
  created_at: number;
  updated_at: number;
  message_count: number;
  transaction_count: number;
  active_token_count: number;
  last_seen_at: number | null;
}

interface AdminAuditRow {
  id: string;
  actor_user_id: string | null;
  actor_email: string;
  action: string;
  target_type: string | null;
  target_id: string | null;
  detail: string;
  created_at: number;
}

const ADMIN_USER_SELECT = `
  SELECT u.id, u.email, u.display_name, u.base_currency, u.role, u.disabled_at,
         u.created_at, u.updated_at,
         (SELECT COUNT(*) FROM messages m WHERE m.user_id = u.id) AS message_count,
         (SELECT COUNT(*) FROM transactions t WHERE t.user_id = u.id) AS transaction_count,
         (SELECT COUNT(*) FROM api_tokens k
          WHERE k.user_id = u.id AND (k.expires_at IS NULL OR k.expires_at > ?)) AS active_token_count,
         (SELECT MAX(s.last_seen_at) FROM sessions s WHERE s.user_id = u.id) AS last_seen_at
  FROM users u
`;

function mapInviteRow(row: InviteRow): SignupInviteRecord {
  return {
    id: row.id,
    tokenHash: row.token_hash,
    tokenPrefix: row.token_prefix,
    email: row.email,
    label: row.label,
    maxUses: row.max_uses,
    uses: row.uses,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    lastUsedAt: row.last_used_at,
    createdByUserId: row.created_by_user_id,
    creatorEmail: row.creator_email,
    createdAt: row.created_at,
  };
}

function mapAdminUserRow(row: AdminUserRow): AdminUserRecord {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    baseCurrency: row.base_currency,
    role: isUserRole(row.role) ? row.role : 'user',
    disabledAt: row.disabled_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    messageCount: row.message_count,
    transactionCount: row.transaction_count,
    activeTokenCount: row.active_token_count,
    lastSeenAt: row.last_seen_at,
  };
}

function parseDetail(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export async function getSignupMode(db: D1Database): Promise<SignupMode> {
  const row = await db
    .prepare("SELECT value FROM system_settings WHERE key = 'signup_mode'")
    .first<{ value: string }>();
  return isSignupMode(row?.value) ? row.value : 'open';
}

export async function setSignupMode(
  db: D1Database,
  mode: SignupMode,
  actorUserId: string,
  now: number,
): Promise<SignupMode> {
  await db
    .prepare(
      `INSERT INTO system_settings (key, value, updated_by_user_id, updated_at)
       VALUES ('signup_mode', ?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET
         value = excluded.value,
         updated_by_user_id = excluded.updated_by_user_id,
         updated_at = excluded.updated_at`,
    )
    .bind(mode, actorUserId, now)
    .run();
  return mode;
}

export async function createSignupInvite(
  db: D1Database,
  input: {
    id: string;
    tokenHash: string;
    tokenPrefix: string;
    email: string | null;
    label: string | null;
    maxUses: number;
    expiresAt: number;
    createdByUserId: string;
    now: number;
  },
): Promise<SignupInviteRecord> {
  await db
    .prepare(
      `INSERT INTO signup_invites
        (id, token_hash, token_prefix, email, label, max_uses, uses, expires_at,
         revoked_at, last_used_at, created_by_user_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, NULL, NULL, ?, ?)`,
    )
    .bind(
      input.id,
      input.tokenHash,
      input.tokenPrefix,
      input.email,
      input.label,
      input.maxUses,
      input.expiresAt,
      input.createdByUserId,
      input.now,
    )
    .run();
  const invite = await findSignupInviteById(db, input.id);
  if (!invite) throw new Error('Signup invite was not created');
  return invite;
}

async function findSignupInviteById(db: D1Database, id: string): Promise<SignupInviteRecord | null> {
  const row = await db
    .prepare(
      `SELECT i.*, u.email AS creator_email
       FROM signup_invites i
       LEFT JOIN users u ON u.id = i.created_by_user_id
       WHERE i.id = ?`,
    )
    .bind(id)
    .first<InviteRow>();
  return row ? mapInviteRow(row) : null;
}

export async function findSignupInviteByTokenHash(
  db: D1Database,
  tokenHash: string,
): Promise<SignupInviteRecord | null> {
  const row = await db
    .prepare(
      `SELECT i.*, u.email AS creator_email
       FROM signup_invites i
       LEFT JOIN users u ON u.id = i.created_by_user_id
       WHERE i.token_hash = ?`,
    )
    .bind(tokenHash)
    .first<InviteRow>();
  return row ? mapInviteRow(row) : null;
}

export async function listSignupInvites(
  db: D1Database,
  options: { limit: number; offset?: number },
): Promise<{ items: SignupInviteRecord[]; total: number }> {
  const countRow = await db
    .prepare('SELECT COUNT(*) AS total FROM signup_invites')
    .first<{ total: number }>();
  const { results } = await db
    .prepare(
      `SELECT i.*, u.email AS creator_email
       FROM signup_invites i
       LEFT JOIN users u ON u.id = i.created_by_user_id
       ORDER BY i.created_at DESC, i.id DESC
       LIMIT ? OFFSET ?`,
    )
    .bind(options.limit, options.offset ?? 0)
    .all<InviteRow>();
  return {
    items: (results ?? []).map(mapInviteRow),
    total: countRow?.total ?? 0,
  };
}

export async function revokeSignupInvite(
  db: D1Database,
  id: string,
  now: number,
): Promise<{ invite: SignupInviteRecord; changed: boolean } | null> {
  const existing = await findSignupInviteById(db, id);
  if (!existing) return null;
  if (existing.revokedAt !== null) return { invite: existing, changed: false };
  await db
    .prepare('UPDATE signup_invites SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
    .bind(now, id)
    .run();
  const invite = await findSignupInviteById(db, id);
  return invite ? { invite, changed: true } : null;
}

/** Atomically consumes one use of an active invite for the given email. */
export async function consumeSignupInvite(
  db: D1Database,
  tokenHash: string,
  email: string,
  now: number,
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE signup_invites
       SET uses = uses + 1, last_used_at = ?
       WHERE token_hash = ?
         AND revoked_at IS NULL
         AND expires_at > ?
         AND uses < max_uses
         AND (email IS NULL OR email = ?)`,
    )
    .bind(now, tokenHash, now, email)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export async function listAdminUsers(
  db: D1Database,
  options: {
    q?: string;
    status?: 'active' | 'disabled';
    role?: UserRole;
    limit: number;
    offset?: number;
    now: number;
  },
): Promise<{ items: AdminUserRecord[]; total: number }> {
  const conditions: string[] = [];
  const bindings: unknown[] = [];
  if (options.q) {
    conditions.push('(u.email LIKE ? OR u.display_name LIKE ?)');
    const pattern = `%${options.q}%`;
    bindings.push(pattern, pattern);
  }
  if (options.status === 'active') conditions.push('u.disabled_at IS NULL');
  if (options.status === 'disabled') conditions.push('u.disabled_at IS NOT NULL');
  if (options.role) {
    conditions.push('u.role = ?');
    bindings.push(options.role);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const countRow = await db
    .prepare(`SELECT COUNT(*) AS total FROM users u ${where}`)
    .bind(...bindings)
    .first<{ total: number }>();
  const { results } = await db
    .prepare(
      `${ADMIN_USER_SELECT}
       ${where}
       ORDER BY u.created_at DESC, u.id DESC
       LIMIT ? OFFSET ?`,
    )
    .bind(options.now, ...bindings, options.limit, options.offset ?? 0)
    .all<AdminUserRow>();
  return {
    items: (results ?? []).map(mapAdminUserRow),
    total: countRow?.total ?? 0,
  };
}

export async function findAdminUser(
  db: D1Database,
  id: string,
  now: number,
): Promise<AdminUserRecord | null> {
  const row = await db
    .prepare(`${ADMIN_USER_SELECT} WHERE u.id = ?`)
    .bind(now, id)
    .first<AdminUserRow>();
  return row ? mapAdminUserRow(row) : null;
}

export type AdminUserUpdateResult =
  | { status: 'not_found' }
  | { status: 'guard_blocked'; previous: AdminUserRecord }
  | { status: 'ok'; previous: AdminUserRecord; user: AdminUserRecord; disabledNow: boolean };

export async function updateUserAdmin(
  db: D1Database,
  input: {
    userId: string;
    role?: UserRole;
    disabled?: boolean;
    now: number;
  },
): Promise<AdminUserUpdateResult> {
  const previous = await findAdminUser(db, input.userId, input.now);
  if (!previous) return { status: 'not_found' };
  const nextRole = input.role ?? previous.role;
  let nextDisabledAt = previous.disabledAt;
  if (input.disabled === true) nextDisabledAt = previous.disabledAt ?? input.now;
  else if (input.disabled === false) nextDisabledAt = null;

  const removingActiveAdmin =
    previous.role === 'super_admin' &&
    previous.disabledAt === null &&
    (nextRole !== 'super_admin' || nextDisabledAt !== null);
  const disabledNow = previous.disabledAt === null && nextDisabledAt !== null;

  if (removingActiveAdmin) {
    const guarded = await db
      .prepare(
        `UPDATE users
         SET role = ?, disabled_at = ?, updated_at = ?
         WHERE id = ?
           AND (SELECT COUNT(*) FROM users
                WHERE role = 'super_admin' AND disabled_at IS NULL AND id <> ?) > 0`,
      )
      .bind(nextRole, nextDisabledAt, input.now, input.userId, input.userId)
      .run();
    if ((guarded.meta.changes ?? 0) === 0) {
      return { status: 'guard_blocked', previous };
    }
  } else {
    await db
      .prepare('UPDATE users SET role = ?, disabled_at = ?, updated_at = ? WHERE id = ?')
      .bind(nextRole, nextDisabledAt, input.now, input.userId)
      .run();
  }

  const user = await findAdminUser(db, input.userId, input.now);
  if (!user) return { status: 'not_found' };
  return { status: 'ok', previous, user, disabledNow };
}

export async function insertAdminAudit(
  db: D1Database,
  input: {
    actorUserId: string;
    actorEmail: string;
    action: string;
    targetType?: string | null;
    targetId?: string | null;
    detail?: Record<string, unknown>;
    now: number;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO admin_audit_logs
        (id, actor_user_id, actor_email, action, target_type, target_id, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      crypto.randomUUID(),
      input.actorUserId,
      input.actorEmail,
      input.action,
      input.targetType ?? null,
      input.targetId ?? null,
      JSON.stringify(input.detail ?? {}),
      input.now,
    )
    .run();
}

export async function listAdminAudit(
  db: D1Database,
  options: { limit: number; offset?: number },
): Promise<{ items: AdminAuditRecord[]; total: number }> {
  const countRow = await db
    .prepare('SELECT COUNT(*) AS total FROM admin_audit_logs')
    .first<{ total: number }>();
  const { results } = await db
    .prepare(
      `SELECT * FROM admin_audit_logs
       ORDER BY created_at DESC, id DESC
       LIMIT ? OFFSET ?`,
    )
    .bind(options.limit, options.offset ?? 0)
    .all<AdminAuditRow>();
  return {
    items: (results ?? []).map((row) => ({
      id: row.id,
      actorUserId: row.actor_user_id,
      actorEmail: row.actor_email,
      action: row.action,
      targetType: row.target_type,
      targetId: row.target_id,
      detail: parseDetail(row.detail),
      createdAt: row.created_at,
    })),
    total: countRow?.total ?? 0,
  };
}

export async function getAdminOverview(db: D1Database, now: number): Promise<AdminOverview> {
  const users = await db
    .prepare(
      `SELECT COUNT(*) AS total_users,
              COALESCE(SUM(CASE WHEN disabled_at IS NULL THEN 1 ELSE 0 END), 0) AS active_users,
              COALESCE(SUM(CASE WHEN disabled_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS disabled_users,
              COALESCE(SUM(CASE WHEN role = 'super_admin' THEN 1 ELSE 0 END), 0) AS super_admins
       FROM users`,
    )
    .first<{
      total_users: number;
      active_users: number;
      disabled_users: number;
      super_admins: number;
    }>();
  const invites = await db
    .prepare(
      `SELECT COUNT(*) AS active_invites
       FROM signup_invites
       WHERE revoked_at IS NULL AND expires_at > ? AND uses < max_uses`,
    )
    .bind(now)
    .first<{ active_invites: number }>();
  return {
    totalUsers: users?.total_users ?? 0,
    activeUsers: users?.active_users ?? 0,
    disabledUsers: users?.disabled_users ?? 0,
    superAdmins: users?.super_admins ?? 0,
    activeInvites: invites?.active_invites ?? 0,
  };
}
