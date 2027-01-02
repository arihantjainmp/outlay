import { Hono, type Context } from 'hono';
import { z } from 'zod';
import {
  createSignupInvite,
  findAdminUser,
  getAdminOverview,
  getSignupMode,
  insertAdminAudit,
  listAdminAudit,
  listAdminUsers,
  listSignupInvites,
  revokeSignupInvite,
  setSignupMode,
  updateUserAdmin,
} from '../db/admin';
import { revokeUserCredentials } from '../db/users';
import type { AppDependencies } from '../deps';
import { generateToken, hashToken } from '../domain/auth';
import {
  SIGNUP_MODES,
  inviteStatus,
  type AdminAuditRecord,
  type AdminUserRecord,
  type SignupInviteRecord,
} from '../domain/admin';
import { USER_ROLES, type UserRole } from '../domain/tracker';
import { ApiError } from '../http/errors';
import { paginationQueryFields } from '../http/pagination';
import type { AppContext } from '../http/types';
import { parseQuery, readJsonBody, validateInput } from '../http/validation';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const usersQuerySchema = z.strictObject({
  q: z.string().trim().min(1).max(200).optional(),
  status: z.enum(['active', 'disabled']).optional(),
  role: z.enum(USER_ROLES).optional(),
  ...paginationQueryFields,
});

const updateUserSchema = z
  .strictObject({
    disabled: z.boolean().optional(),
    role: z.enum(USER_ROLES).optional(),
  })
  .refine((value) => value.disabled !== undefined || value.role !== undefined, 'at least one field is required');

const createInviteSchema = z.strictObject({
  label: z.string().trim().min(1).max(120).optional(),
  email: z
    .string()
    .trim()
    .min(3)
    .max(254)
    .transform((value) => value.toLowerCase())
    .refine((value) => EMAIL_PATTERN.test(value), 'email must be a valid email address')
    .optional(),
  maxUses: z.coerce.number().int().min(1).max(100).optional(),
  expiresInDays: z.coerce.number().int().min(1).max(90).optional(),
});

const settingsSchema = z.strictObject({
  signupMode: z.enum(SIGNUP_MODES),
});

const DAY_MS = 24 * 60 * 60 * 1000;

function iso(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString();
}

function requireSuperAdmin(c: Context<AppContext>): void {
  if (c.get('user').role !== 'super_admin') {
    throw new ApiError(403, 'forbidden', 'Super admin access required');
  }
}

function serializeAdminUser(user: AdminUserRecord) {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    baseCurrency: user.baseCurrency,
    role: user.role,
    disabledAt: iso(user.disabledAt),
    status: user.disabledAt === null ? 'active' : 'disabled',
    createdAt: iso(user.createdAt),
    updatedAt: iso(user.updatedAt),
    lastSeenAt: iso(user.lastSeenAt),
    counts: {
      messages: user.messageCount,
      transactions: user.transactionCount,
      activeTokens: user.activeTokenCount,
    },
  };
}

function serializeInvite(invite: SignupInviteRecord, now: number) {
  return {
    id: invite.id,
    tokenPrefix: invite.tokenPrefix,
    email: invite.email,
    label: invite.label,
    maxUses: invite.maxUses,
    uses: invite.uses,
    status: inviteStatus(invite, now),
    expiresAt: iso(invite.expiresAt),
    revokedAt: iso(invite.revokedAt),
    lastUsedAt: iso(invite.lastUsedAt),
    createdByEmail: invite.creatorEmail,
    createdAt: iso(invite.createdAt),
  };
}

function serializeAudit(record: AdminAuditRecord) {
  return {
    id: record.id,
    actorEmail: record.actorEmail,
    action: record.action,
    targetType: record.targetType,
    targetId: record.targetId,
    detail: record.detail,
    createdAt: iso(record.createdAt),
  };
}

function pageMeta(page: number, limit: number, total: number) {
  const totalPages = Math.ceil(total / limit);
  return {
    page,
    limit,
    total,
    totalPages,
    hasNext: page < totalPages,
    hasPrevious: page > 1,
  };
}

export function createAdminRoutes(deps: AppDependencies = {}): Hono<AppContext> {
  const routes = new Hono<AppContext>();
  const clock = () => (deps.now ? deps.now() : Date.now());

  routes.use('*', async (c, next) => {
    requireSuperAdmin(c);
    await next();
  });

  /** GET /v1/admin/overview — account and invite totals. */
  routes.get('/overview', async (c) => {
    const now = clock();
    const [overview, signupMode] = await Promise.all([
      getAdminOverview(c.env.DB, now),
      getSignupMode(c.env.DB),
    ]);
    return c.json({ data: { ...overview, signupMode } });
  });

  /** GET /v1/admin/users — paginated, filterable account list. */
  routes.get('/users', async (c) => {
    const query = parseQuery(c, usersQuerySchema);
    const page = query.page ?? 1;
    const limit = query.limit ?? 25;
    const result = await listAdminUsers(c.env.DB, {
      q: query.q,
      status: query.status,
      role: query.role as UserRole | undefined,
      limit,
      offset: (page - 1) * limit,
      now: clock(),
    });
    return c.json({
      data: result.items.map(serializeAdminUser),
      pagination: pageMeta(page, limit, result.total),
    });
  });

  /** GET /v1/admin/users/:id — account metadata and aggregate counts. */
  routes.get('/users/:id', async (c) => {
    const user = await findAdminUser(c.env.DB, c.req.param('id'), clock());
    if (!user) throw new ApiError(404, 'user_not_found', 'Account was not found');
    return c.json({ data: serializeAdminUser(user) });
  });

  /** PATCH /v1/admin/users/:id — enable/disable or promote/demote an account. */
  routes.patch('/users/:id', async (c) => {
    const actor = c.get('user');
    const targetId = c.req.param('id');
    if (targetId === actor.id) {
      throw new ApiError(409, 'cannot_modify_self', 'Super admins cannot disable or change their own role');
    }
    const input = validateInput(updateUserSchema, await readJsonBody(c));
    const now = clock();
    const result = await updateUserAdmin(c.env.DB, {
      userId: targetId,
      role: input.role as UserRole | undefined,
      disabled: input.disabled,
      now,
    });
    if (result.status === 'not_found') {
      throw new ApiError(404, 'user_not_found', 'Account was not found');
    }
    if (result.status === 'guard_blocked') {
      throw new ApiError(409, 'last_super_admin', 'Cannot disable or demote the last active super admin');
    }
    const { previous, user, disabledNow } = result;
    if (disabledNow) {
      await revokeUserCredentials(c.env.DB, user.id, now);
    }
    if (previous.role !== user.role) {
      await insertAdminAudit(c.env.DB, {
        actorUserId: actor.id,
        actorEmail: actor.email,
        action: 'admin.user.role_changed',
        targetType: 'user',
        targetId: user.id,
        detail: { from: previous.role, to: user.role },
        now,
      });
    }
    if (previous.disabledAt === null && user.disabledAt !== null) {
      await insertAdminAudit(c.env.DB, {
        actorUserId: actor.id,
        actorEmail: actor.email,
        action: 'admin.user.disabled',
        targetType: 'user',
        targetId: user.id,
        detail: { credentialsRevoked: true },
        now,
      });
    } else if (previous.disabledAt !== null && user.disabledAt === null) {
      await insertAdminAudit(c.env.DB, {
        actorUserId: actor.id,
        actorEmail: actor.email,
        action: 'admin.user.enabled',
        targetType: 'user',
        targetId: user.id,
        now,
      });
    }
    return c.json({ data: serializeAdminUser(user) });
  });

  /** GET /v1/admin/invites — paginated invite links. */
  routes.get('/invites', async (c) => {
    const query = parseQuery(c, z.strictObject({ ...paginationQueryFields }));
    const page = query.page ?? 1;
    const limit = query.limit ?? 25;
    const now = clock();
    const result = await listSignupInvites(c.env.DB, { limit, offset: (page - 1) * limit });
    return c.json({
      data: result.items.map((invite) => serializeInvite(invite, now)),
      pagination: pageMeta(page, limit, result.total),
    });
  });

  /** POST /v1/admin/invites — create an invite link; raw token returned once. */
  routes.post('/invites', async (c) => {
    const actor = c.get('user');
    const input = validateInput(createInviteSchema, await readJsonBody(c));
    const now = clock();
    const raw = generateToken('outlay_invite_');
    const invite = await createSignupInvite(c.env.DB, {
      id: crypto.randomUUID(),
      tokenHash: await hashToken(raw),
      tokenPrefix: raw.slice(0, 20),
      email: input.email ?? null,
      label: input.label ?? null,
      maxUses: input.maxUses ?? 1,
      expiresAt: now + (input.expiresInDays ?? 7) * DAY_MS,
      createdByUserId: actor.id,
      now,
    });
    await insertAdminAudit(c.env.DB, {
      actorUserId: actor.id,
      actorEmail: actor.email,
      action: 'admin.invite.created',
      targetType: 'invite',
      targetId: invite.id,
      detail: {
        email: invite.email,
        maxUses: invite.maxUses,
        expiresAt: new Date(invite.expiresAt).toISOString(),
      },
      now,
    });
    const inviteUrl = `${new URL(c.req.url).origin}/signup?invite=${encodeURIComponent(raw)}`;
    return c.json(
      {
        data: {
          ...serializeInvite(invite, now),
          token: raw,
          inviteUrl,
        },
      },
      201,
    );
  });

  /** DELETE /v1/admin/invites/:id — revoke an invite link. */
  routes.delete('/invites/:id', async (c) => {
    const actor = c.get('user');
    const now = clock();
    const result = await revokeSignupInvite(c.env.DB, c.req.param('id'), now);
    if (!result) throw new ApiError(404, 'invite_not_found', 'Invite was not found');
    if (result.changed) {
      await insertAdminAudit(c.env.DB, {
        actorUserId: actor.id,
        actorEmail: actor.email,
        action: 'admin.invite.revoked',
        targetType: 'invite',
        targetId: result.invite.id,
        now,
      });
    }
    return c.json({ data: serializeInvite(result.invite, now) });
  });

  /** GET /v1/admin/settings — signup settings. */
  routes.get('/settings', async (c) => {
    return c.json({ data: { signupMode: await getSignupMode(c.env.DB) } });
  });

  /** PATCH /v1/admin/settings — update signup mode. */
  routes.patch('/settings', async (c) => {
    const actor = c.get('user');
    const input = validateInput(settingsSchema, await readJsonBody(c));
    const now = clock();
    const previous = await getSignupMode(c.env.DB);
    const signupMode = await setSignupMode(c.env.DB, input.signupMode, actor.id, now);
    if (previous !== signupMode) {
      await insertAdminAudit(c.env.DB, {
        actorUserId: actor.id,
        actorEmail: actor.email,
        action: 'admin.settings.signup_mode_changed',
        targetType: 'settings',
        targetId: 'signup_mode',
        detail: { from: previous, to: signupMode },
        now,
      });
    }
    return c.json({ data: { signupMode } });
  });

  /** GET /v1/admin/audit — paginated admin action history. */
  routes.get('/audit', async (c) => {
    const query = parseQuery(c, z.strictObject({ ...paginationQueryFields }));
    const page = query.page ?? 1;
    const limit = query.limit ?? 25;
    const result = await listAdminAudit(c.env.DB, { limit, offset: (page - 1) * limit });
    return c.json({
      data: result.items.map(serializeAudit),
      pagination: pageMeta(page, limit, result.total),
    });
  });

  return routes;
}
