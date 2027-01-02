import { Hono, type Context } from 'hono';
import { z } from 'zod';
import {
  consumeSignupInvite,
  findSignupInviteByTokenHash,
  getSignupMode,
} from '../db/admin';
import {
  createApiToken,
  createSession,
  createUser,
  deleteApiToken,
  deleteSession,
  findUserByEmail,
  findUserById,
  listApiTokens,
  updateUser,
} from '../db/users';
import type { AppDependencies } from '../deps';
import {
  SESSION_COOKIE,
  SESSION_TTL_MS,
  generateToken,
  hashPassword,
  hashToken,
  tokenPrefix,
  verifyPassword,
} from '../domain/auth';
import { normalizeCurrency } from '../domain/money';
import {
  DEFAULT_TOKEN_SCOPES,
  TOKEN_SCOPES,
  type TokenScope,
} from '../domain/agent';
import type { PublicUser, UserRecord } from '../domain/tracker';
import { ApiError } from '../http/errors';
import { paginateArray, paginationQueryFields } from '../http/pagination';
import type { AppContext } from '../http/types';
import { parseQuery, readJsonBody, validateInput } from '../http/validation';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const registerSchema = z.strictObject({
  email: z
    .string()
    .trim()
    .min(3)
    .max(254)
    .transform((value) => value.toLowerCase())
    .refine((value) => EMAIL_PATTERN.test(value), 'email must be a valid email address'),
  password: z.string().min(8).max(200),
  displayName: z.string().trim().min(1).max(120).optional(),
  baseCurrency: z
    .string()
    .trim()
    .min(3)
    .max(3)
    .transform((value) => value.toUpperCase())
    .optional(),
  inviteToken: z.string().trim().min(1).max(200).optional(),
});

const loginSchema = z.strictObject({
  email: z
    .string()
    .trim()
    .min(1)
    .max(254)
    .transform((value) => value.toLowerCase()),
  password: z.string().min(1).max(200),
});

const updateMeSchema = z
  .strictObject({
    displayName: z.union([z.string().trim().min(1).max(120), z.null()]).optional(),
    baseCurrency: z.string().trim().min(3).max(3).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'at least one field is required');

const createTokenSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  scopes: z.array(z.enum(TOKEN_SCOPES)).min(1).max(4).optional(),
});

export function serializeUser(user: UserRecord): PublicUser {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    baseCurrency: user.baseCurrency,
    role: user.role,
    createdAt: new Date(user.createdAt).toISOString(),
    updatedAt: new Date(user.updatedAt).toISOString(),
  };
}

function setSessionCookie(c: Context<AppContext>, token: string, maxAgeSeconds: number): void {
  const secure = new URL(c.req.url).protocol === 'https:' ? '; Secure' : '';
  c.header(
    'Set-Cookie',
    `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`,
  );
}

function clearSessionCookie(c: Context<AppContext>): void {
  const secure = new URL(c.req.url).protocol === 'https:' ? '; Secure' : '';
  c.header('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`);
}

async function issueSession(
  c: Context<AppContext>,
  user: UserRecord,
  now: number,
): Promise<{ token: string; expiresAt: string }> {
  const token = generateToken('outlay_s_');
  const tokenHash = await hashToken(token);
  const expiresAt = now + SESSION_TTL_MS;
  await createSession(c.env.DB, { tokenHash, userId: user.id, expiresAt, now });
  setSessionCookie(c, token, Math.floor(SESSION_TTL_MS / 1000));
  return { token, expiresAt: new Date(expiresAt).toISOString() };
}

export function createAuthRoutes(deps: AppDependencies = {}): Hono<AppContext> {
  const routes = new Hono<AppContext>();
  const clock = () => (deps.now ? deps.now() : Date.now());
  const id = () => (deps.generateId ? deps.generateId() : crypto.randomUUID());

  /** GET /v1/auth/config — public signup configuration. */
  routes.get('/config', async (c) => {
    const signupMode = await getSignupMode(c.env.DB);
    return c.json({ data: { signupMode } });
  });

  /** POST /v1/auth/register — create an account and start a session. */
  routes.post('/register', async (c) => {
    const input = validateInput(registerSchema, await readJsonBody(c));
    const db = c.env.DB;
    const now = clock();
    const signupMode = await getSignupMode(db);
    const inviteToken = input.inviteToken;
    let inviteTokenHash: string | null = null;
    if (signupMode === 'invite' || inviteToken) {
      if (!inviteToken) {
        throw new ApiError(
          403,
          'signup_invite_required',
          'Signup is invite-only. Ask an administrator for an invite link.',
        );
      }
      inviteTokenHash = await hashToken(inviteToken);
      const invite = await findSignupInviteByTokenHash(db, inviteTokenHash);
      const valid =
        invite !== null &&
        invite.revokedAt === null &&
        invite.expiresAt > now &&
        invite.uses < invite.maxUses &&
        (invite.email === null || invite.email === input.email);
      if (!valid) {
        throw new ApiError(400, 'invite_invalid', 'Invite link is invalid, expired, revoked, or already used');
      }
    }
    const existing = await findUserByEmail(db, input.email);
    if (existing) {
      throw new ApiError(409, 'email_exists', 'An account with this email already exists');
    }
    let baseCurrency = 'INR';
    if (input.baseCurrency !== undefined) {
      const normalized = normalizeCurrency(input.baseCurrency);
      if (!normalized || !/^[A-Z]{3}$/.test(normalized)) {
        throw new ApiError(400, 'validation_error', 'baseCurrency must be a three-letter ISO 4217 code');
      }
      baseCurrency = normalized;
    }
    const passwordHash = await hashPassword(input.password);
    if (inviteTokenHash) {
      const consumed = await consumeSignupInvite(db, inviteTokenHash, input.email, now);
      if (!consumed) {
        throw new ApiError(400, 'invite_invalid', 'Invite link is invalid, expired, revoked, or already used');
      }
    }
    let user: UserRecord;
    try {
      user = await createUser(db, {
        id: id(),
        email: input.email,
        passwordHash,
        displayName: input.displayName ?? null,
        baseCurrency,
        now,
      });
    } catch (err) {
      const raced = await findUserByEmail(db, input.email);
      if (raced) throw new ApiError(409, 'email_exists', 'An account with this email already exists');
      throw err;
    }
    const session = await issueSession(c, user, now);
    return c.json({ data: { user: serializeUser(user), ...session } }, 201);
  });

  /** POST /v1/auth/login — email/password login. */
  routes.post('/login', async (c) => {
    const input = validateInput(loginSchema, await readJsonBody(c));
    const db = c.env.DB;
    const user = await findUserByEmail(db, input.email);
    if (!user || !(await verifyPassword(input.password, user.passwordHash))) {
      throw new ApiError(401, 'invalid_credentials', 'Invalid email or password');
    }
    if (user.disabledAt !== null) {
      throw new ApiError(403, 'account_disabled', 'This account has been disabled');
    }
    const session = await issueSession(c, user, clock());
    return c.json({ data: { user: serializeUser(user), ...session } });
  });

  /** POST /v1/auth/logout — end the current session if present. */
  routes.post('/logout', async (c) => {
    const token = extractAuthToken(c);
    if (token) {
      const tokenHash = await hashToken(token);
      await deleteSession(c.env.DB, tokenHash);
    }
    clearSessionCookie(c);
    return c.json({ data: { loggedOut: true } });
  });

  /** GET /v1/auth/me — current account. */
  routes.get('/me', async (c) => {
    const userId = c.get('userId');
    const user = await findUserById(c.env.DB, userId);
    if (!user) throw new ApiError(401, 'unauthorized', 'Account no longer exists');
    return c.json({ data: serializeUser(user) });
  });

  /** PATCH /v1/auth/me — update display name or base currency. */
  routes.patch('/me', async (c) => {
    const input = validateInput(updateMeSchema, await readJsonBody(c));
    let baseCurrency: string | undefined;
    if (input.baseCurrency !== undefined) {
      const normalized = normalizeCurrency(input.baseCurrency);
      if (!normalized || !/^[A-Z]{3}$/.test(normalized)) {
        throw new ApiError(400, 'validation_error', 'baseCurrency must be a three-letter ISO 4217 code');
      }
      baseCurrency = normalized;
    }
    const updated = await updateUser(c.env.DB, c.get('userId'), {
      ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
      ...(baseCurrency !== undefined ? { baseCurrency } : {}),
      now: clock(),
    });
    if (!updated) throw new ApiError(401, 'unauthorized', 'Account no longer exists');
    return c.json({ data: serializeUser(updated) });
  });

  /** GET /v1/auth/tokens — list API tokens (never returns raw tokens), paginated. */
  routes.get('/tokens', async (c) => {
    const query = parseQuery(c, z.strictObject({ ...paginationQueryFields }));
    const tokens = await listApiTokens(c.env.DB, c.get('userId'));
    const page = paginateArray(
      tokens.map((token) => ({
        id: token.id,
        name: token.name,
        tokenPrefix: token.tokenPrefix,
        scopes: token.scopes,
        lastUsedAt: token.lastUsedAt === null ? null : new Date(token.lastUsedAt).toISOString(),
        createdAt: new Date(token.createdAt).toISOString(),
      })),
      query.page,
      query.limit,
    );
    return c.json({ data: page.items, pagination: page.pagination });
  });

  /** POST /v1/auth/tokens — create an API token; the raw token is returned once. */
  routes.post('/tokens', async (c) => {
    const input = validateInput(createTokenSchema, await readJsonBody(c));
    const raw = generateToken('outlay_');
    const now = clock();
    const scopes: TokenScope[] = input.scopes ? Array.from(new Set(input.scopes)) : [...DEFAULT_TOKEN_SCOPES];
    const token = await createApiToken(c.env.DB, {
      id: id(),
      userId: c.get('userId'),
      name: input.name,
      tokenPrefix: tokenPrefix(raw),
      tokenHash: await hashToken(raw),
      scopes,
      now,
    });
    return c.json(
      {
        data: {
          id: token.id,
          name: token.name,
          tokenPrefix: token.tokenPrefix,
          scopes: token.scopes,
          token: raw,
          createdAt: new Date(token.createdAt).toISOString(),
        },
      },
      201,
    );
  });

  /** DELETE /v1/auth/tokens/:id — revoke an API token. */
  routes.delete('/tokens/:id', async (c) => {
    const deleted = await deleteApiToken(c.env.DB, c.get('userId'), c.req.param('id'), clock());
    if (!deleted) throw new ApiError(404, 'token_not_found', 'API token was not found');
    return c.json({ data: { id: c.req.param('id'), deleted: true } });
  });

  return routes;
}

export function extractAuthToken(c: Context<AppContext>): string | null {
  const authorization = c.req.header('authorization');
  if (authorization && authorization.slice(0, 7).toLowerCase() === 'bearer ') {
    const token = authorization.slice(7).trim();
    if (token) return token;
  }
  const cookieHeader = c.req.header('cookie');
  if (cookieHeader) {
    for (const part of cookieHeader.split(';')) {
      const [name, ...rest] = part.trim().split('=');
      if (name === SESSION_COOKIE) {
        const value = rest.join('=').trim();
        if (value) return value;
      }
    }
  }
  const apiKey = c.req.header('x-api-key')?.trim();
  if (apiKey) return apiKey;
  return null;
}
