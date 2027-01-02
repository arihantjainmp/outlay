import { env as testEnv } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { updateUserAdmin } from '../src/db/admin';
import { OAUTH_SCOPES } from '../src/domain/oauth';
import { api, makeEnv, resetDatabase, TEST_SESSION_TOKEN } from './helpers';

interface AuthData {
  user: { id: string; email: string; role: string };
  token: string;
}

interface AdminUserData {
  id: string;
  email: string;
  role: string;
  status: string;
  disabledAt: string | null;
  counts: { messages: number; transactions: number; activeTokens: number };
}

interface InviteData {
  id: string;
  email: string | null;
  label: string | null;
  status: string;
  maxUses: number;
  uses: number;
  token?: string;
  inviteUrl?: string;
}

interface PaginationData {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

let clockNow = Date.parse('2027-02-20T12:00:00Z');
const clock = () => clockNow;

async function promoteTestUser(): Promise<void> {
  await testEnv.DB.prepare("UPDATE users SET role = 'super_admin' WHERE id = 'test-user'").run();
}

async function registerUser(app: ReturnType<typeof createApp>, env: ReturnType<typeof makeEnv>, email: string) {
  const res = await api<{ data: AuthData }>(app, env, 'POST', '/v1/auth/register', {
    auth: false,
    body: { email, password: 'correct-horse-battery' },
  });
  return res;
}

async function createToken(
  app: ReturnType<typeof createApp>,
  env: ReturnType<typeof makeEnv>,
  token: string,
  scopes: string[],
) {
  return api<{ data: { token: string } }>(app, env, 'POST', '/v1/auth/tokens', {
    headers: { authorization: `Bearer ${token}` },
    body: { name: 'Admin test token', scopes },
  });
}

describe('super admin and account management', () => {
  beforeEach(async () => {
    clockNow = Date.parse('2027-02-20T12:00:00Z');
    await resetDatabase(testEnv.DB);
  });

  it('requires super_admin and admin scope for admin APIs', async () => {
    const app = createApp({ now: clock });
    const env = makeEnv();
    await promoteTestUser();

    const alice = await registerUser(app, env, 'alice@example.com');
    expect(alice.res.status).toBe(201);
    expect(alice.json.data.user.role).toBe('user');

    const normal = await api(app, env, 'GET', '/v1/admin/overview', {
      headers: { authorization: `Bearer ${alice.json.data.token}` },
    });
    expect(normal.res.status).toBe(403);
    expect((normal.json as { error: { code: string } }).error.code).toBe('forbidden');

    const overview = await api<{ data: { totalUsers: number; superAdmins: number; signupMode: string } }>(
      app,
      env,
      'GET',
      '/v1/admin/overview',
    );
    expect(overview.res.status).toBe(200);
    expect(overview.json.data.totalUsers).toBe(2);
    expect(overview.json.data.superAdmins).toBe(1);
    expect(overview.json.data.signupMode).toBe('open');

    const adminToken = await createToken(app, env, TEST_SESSION_TOKEN, ['admin']);
    expect(adminToken.res.status).toBe(201);
    const adminRead = await api<{ data: AdminUserData[] }>(app, env, 'GET', '/v1/admin/users', {
      headers: { authorization: `Bearer ${adminToken.json.data.token}` },
    });
    expect(adminRead.res.status).toBe(200);
    expect(adminRead.json.data.some((user) => user.email === 'alice@example.com')).toBe(true);

    const readToken = await createToken(app, env, TEST_SESSION_TOKEN, ['read']);
    const scopeDenied = await api(app, env, 'GET', '/v1/admin/users', {
      headers: { authorization: `Bearer ${readToken.json.data.token}` },
    });
    expect(scopeDenied.res.status).toBe(403);
    expect((scopeDenied.json as { error: { code: string } }).error.code).toBe('insufficient_scope');
    expect(OAUTH_SCOPES).not.toContain('admin');
  });

  it('disables an account, revokes credentials, re-enables it, and audits the changes', async () => {
    const app = createApp({ now: clock });
    const env = makeEnv();
    await promoteTestUser();

    const bob = await registerUser(app, env, 'bob@example.com');
    expect(bob.res.status).toBe(201);
    const bobSession = bob.json.data.token;
    const bobApiToken = await createToken(app, env, bobSession, ['read']);
    expect(bobApiToken.res.status).toBe(201);

    const disabled = await api<{ data: AdminUserData }>(
      app,
      env,
      'PATCH',
      `/v1/admin/users/${bob.json.data.user.id}`,
      { body: { disabled: true } },
    );
    expect(disabled.res.status).toBe(200);
    expect(disabled.json.data.status).toBe('disabled');
    expect(disabled.json.data.disabledAt).not.toBeNull();

    const sessionAfter = await api(app, env, 'GET', '/v1/auth/me', {
      headers: { authorization: `Bearer ${bobSession}` },
    });
    expect(sessionAfter.res.status).toBe(401);
    const tokenAfter = await api(app, env, 'GET', '/v1/auth/me', {
      headers: { authorization: `Bearer ${bobApiToken.json.data.token}` },
    });
    expect(tokenAfter.res.status).toBe(401);
    const loginBlocked = await api(app, env, 'POST', '/v1/auth/login', {
      auth: false,
      body: { email: 'bob@example.com', password: 'correct-horse-battery' },
    });
    expect(loginBlocked.res.status).toBe(403);
    expect((loginBlocked.json as { error: { code: string } }).error.code).toBe('account_disabled');

    const enabled = await api<{ data: AdminUserData }>(
      app,
      env,
      'PATCH',
      `/v1/admin/users/${bob.json.data.user.id}`,
      { body: { disabled: false } },
    );
    expect(enabled.res.status).toBe(200);
    expect(enabled.json.data.status).toBe('active');

    const loginAgain = await api<{ data: AuthData }>(app, env, 'POST', '/v1/auth/login', {
      auth: false,
      body: { email: 'bob@example.com', password: 'correct-horse-battery' },
    });
    expect(loginAgain.res.status).toBe(200);
    expect(loginAgain.json.data.user.role).toBe('user');

    const oldSessionStillRevoked = await api(app, env, 'GET', '/v1/auth/me', {
      headers: { authorization: `Bearer ${bobSession}` },
    });
    expect(oldSessionStillRevoked.res.status).toBe(401);

    const self = await api(app, env, 'PATCH', '/v1/admin/users/test-user', {
      body: { disabled: true },
    });
    expect(self.res.status).toBe(409);
    expect((self.json as { error: { code: string } }).error.code).toBe('cannot_modify_self');

    const audit = await api<{ data: Array<{ action: string; targetId: string | null }> }>(
      app,
      env,
      'GET',
      '/v1/admin/audit?limit=25',
    );
    expect(audit.res.status).toBe(200);
    expect(audit.json.data.map((entry) => entry.action)).toEqual(
      expect.arrayContaining(['admin.user.disabled', 'admin.user.enabled']),
    );
  });

  it('promotes and demotes accounts while protecting the last active super admin', async () => {
    const app = createApp({ now: clock });
    const env = makeEnv();
    await promoteTestUser();

    const carol = await registerUser(app, env, 'carol@example.com');
    const promoted = await api<{ data: AdminUserData }>(
      app,
      env,
      'PATCH',
      `/v1/admin/users/${carol.json.data.user.id}`,
      { body: { role: 'super_admin' } },
    );
    expect(promoted.res.status).toBe(200);
    expect(promoted.json.data.role).toBe('super_admin');

    const demoted = await api<{ data: AdminUserData }>(
      app,
      env,
      'PATCH',
      `/v1/admin/users/${carol.json.data.user.id}`,
      { body: { role: 'user' } },
    );
    expect(demoted.res.status).toBe(200);
    expect(demoted.json.data.role).toBe('user');

    // Direct DB guard: no other active super admin exists, so the last one cannot be demoted.
    const guarded = await updateUserAdmin(testEnv.DB, {
      userId: 'test-user',
      role: 'user',
      now: clockNow,
    });
    expect(guarded.status).toBe('guard_blocked');
  });

  it('manages invite links, enforces invite-only signup, and records audit events', async () => {
    const app = createApp({ now: clock });
    const env = makeEnv();
    await promoteTestUser();

    const setInvite = await api<{ data: { signupMode: string } }>(
      app,
      env,
      'PATCH',
      '/v1/admin/settings',
      { body: { signupMode: 'invite' } },
    );
    expect(setInvite.res.status).toBe(200);
    expect(setInvite.json.data.signupMode).toBe('invite');
    const publicConfig = await api<{ data: { signupMode: string } }>(app, env, 'GET', '/v1/auth/config', {
      auth: false,
    });
    expect(publicConfig.json.data.signupMode).toBe('invite');

    const blocked = await registerUser(app, env, 'closed@example.com');
    expect(blocked.res.status).toBe(403);
    expect((blocked.json as unknown as { error: { code: string } }).error.code).toBe('signup_invite_required');

    const emailLocked = await api<{ data: InviteData }>(app, env, 'POST', '/v1/admin/invites', {
      body: { label: 'Friend', email: 'friend@example.com', maxUses: 1, expiresInDays: 7 },
    });
    expect(emailLocked.res.status).toBe(201);
    expect(emailLocked.json.data.token).toMatch(/^outlay_invite_/);
    expect(emailLocked.json.data.inviteUrl).toContain('/signup?invite=');

    const listed = await api<{ data: InviteData[]; pagination: PaginationData }>(
      app,
      env,
      'GET',
      '/v1/admin/invites?limit=25&page=1',
    );
    expect(listed.res.status).toBe(200);
    expect(listed.json.data[0].token).toBeUndefined();
    expect(listed.json.data[0].inviteUrl).toBeUndefined();
    expect(listed.json.data[0].status).toBe('active');

    const wrongEmail = await registerUser(app, env, 'other@example.com');
    expect(wrongEmail.res.status).toBe(403);
    const wrongEmailWithInvite = await api(app, env, 'POST', '/v1/auth/register', {
      auth: false,
      body: {
        email: 'other@example.com',
        password: 'correct-horse-battery',
        inviteToken: emailLocked.json.data.token,
      },
    });
    expect(wrongEmailWithInvite.res.status).toBe(400);
    expect((wrongEmailWithInvite.json as { error: { code: string } }).error.code).toBe('invite_invalid');

    const friend = await api<{ data: AuthData }>(app, env, 'POST', '/v1/auth/register', {
      auth: false,
      body: {
        email: 'friend@example.com',
        password: 'correct-horse-battery',
        inviteToken: emailLocked.json.data.token,
      },
    });
    expect(friend.res.status).toBe(201);

    const reusable = await api<{ data: InviteData }>(app, env, 'POST', '/v1/admin/invites', {
      body: { label: 'Reusable once', maxUses: 1, expiresInDays: 7 },
    });
    const reusableToken = reusable.json.data.token ?? '';
    const second = await api(app, env, 'POST', '/v1/auth/register', {
      auth: false,
      body: { email: 'second@example.com', password: 'correct-horse-battery', inviteToken: reusableToken },
    });
    expect(second.res.status).toBe(201);
    const third = await api(app, env, 'POST', '/v1/auth/register', {
      auth: false,
      body: { email: 'third@example.com', password: 'correct-horse-battery', inviteToken: reusableToken },
    });
    expect(third.res.status).toBe(400);
    expect((third.json as { error: { code: string } }).error.code).toBe('invite_invalid');

    const revocable = await api<{ data: InviteData }>(app, env, 'POST', '/v1/admin/invites', {
      body: { label: 'Revoke me', expiresInDays: 7 },
    });
    const revoked = await api<{ data: InviteData }>(
      app,
      env,
      'DELETE',
      `/v1/admin/invites/${revocable.json.data.id}`,
    );
    expect(revoked.res.status).toBe(200);
    expect(revoked.json.data.status).toBe('revoked');

    const expired = await api<{ data: InviteData }>(app, env, 'POST', '/v1/admin/invites', {
      body: { label: 'Expired', expiresInDays: 1 },
    });
    clockNow += 2 * DAY_MS;
    const expiredUse = await api(app, env, 'POST', '/v1/auth/register', {
      auth: false,
      body: {
        email: 'expired@example.com',
        password: 'correct-horse-battery',
        inviteToken: expired.json.data.token,
      },
    });
    expect(expiredUse.res.status).toBe(400);
    expect((expiredUse.json as { error: { code: string } }).error.code).toBe('invite_invalid');

    const open = await api<{ data: { signupMode: string } }>(
      app,
      env,
      'PATCH',
      '/v1/admin/settings',
      { body: { signupMode: 'open' } },
    );
    expect(open.json.data.signupMode).toBe('open');
    const openSignup = await registerUser(app, env, 'open@example.com');
    expect(openSignup.res.status).toBe(201);

    const audit = await api<{ data: Array<{ action: string }> }>(app, env, 'GET', '/v1/admin/audit?limit=25');
    expect(audit.res.status).toBe(200);
    expect(audit.json.data.map((entry) => entry.action)).toEqual(
      expect.arrayContaining([
        'admin.settings.signup_mode_changed',
        'admin.invite.created',
        'admin.invite.revoked',
      ]),
    );
  });
});
