import { createExecutionContext, env as testEnv } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { pkceChallengeS256 } from '../src/domain/oauth';
import { makeEnv, resetDatabase, TEST_SESSION_TOKEN } from './helpers';

const REDIRECT_URI = 'https://claude.ai/api/mcp/auth_callback';
const RESOURCE = 'https://api.test/mcp';
const SESSION_COOKIE = `outlay_session=${TEST_SESSION_TOKEN}`;

type App = ReturnType<typeof createApp>;
type Env = ReturnType<typeof makeEnv>;

interface ClientRegistration {
  client_id: string;
  client_name: string;
  redirect_uris: string[];
  grant_types: string[];
  response_types: string[];
  token_endpoint_auth_method: string;
  client_secret?: string;
  scope?: string;
}

interface TokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  refresh_token: string;
  scope: string;
}

function formBody(values: Record<string, string>): string {
  return new URLSearchParams(values).toString();
}

async function raw(
  app: App,
  env: Env,
  method: string,
  path: string,
  options: { headers?: Record<string, string>; body?: string } = {},
): Promise<Response> {
  return app.request(
    `https://api.test${path}`,
    {
      method,
      headers: options.headers,
      body: options.body,
    },
    env,
    createExecutionContext(),
  );
}

async function registerClient(
  app: App,
  env: Env,
  overrides: Record<string, unknown> = {},
): Promise<ClientRegistration> {
  const res = await raw(app, env, 'POST', '/oauth/register', {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Claude',
      redirect_uris: [REDIRECT_URI],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: 'read write',
      ...overrides,
    }),
  });
  expect(res.status).toBe(201);
  return (await res.json()) as ClientRegistration;
}

async function authorizePage(
  app: App,
  env: Env,
  input: {
    clientId: string;
    redirectUri?: string;
    verifier: string;
    scope?: string;
    state?: string;
    resource?: string;
    cookie?: boolean;
  },
): Promise<Response> {
  const challenge = await pkceChallengeS256(input.verifier);
  const url = new URL('https://api.test/oauth/authorize');
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', input.clientId);
  url.searchParams.set('redirect_uri', input.redirectUri ?? REDIRECT_URI);
  url.searchParams.set('scope', input.scope ?? 'read write');
  if (input.state !== undefined) url.searchParams.set('state', input.state);
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('resource', input.resource ?? RESOURCE);
  return raw(app, env, 'GET', `${url.pathname}${url.search}`, {
    headers: input.cookie === false ? {} : { cookie: SESSION_COOKIE },
  });
}

function extractConsentToken(html: string): string {
  const match = html.match(/name="consent_token" value="([^"]+)"/);
  if (!match) throw new Error('consent token not found in authorization page');
  return match[1];
}

async function decideConsent(
  app: App,
  env: Env,
  consentToken: string,
  decision: 'approve' | 'deny' = 'approve',
): Promise<Response> {
  return raw(app, env, 'POST', '/oauth/authorize', {
    headers: {
      cookie: SESSION_COOKIE,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: formBody({ consent_token: consentToken, decision }),
  });
}

async function obtainCode(
  app: App,
  env: Env,
  input: {
    clientId: string;
    verifier: string;
    redirectUri?: string;
    scope?: string;
    state?: string;
  },
): Promise<string> {
  const page = await authorizePage(app, env, input);
  expect(page.status).toBe(200);
  const html = await page.text();
  expect(html).toContain('Connect ');
  const decision = await decideConsent(app, env, extractConsentToken(html));
  expect(decision.status).toBe(302);
  const location = decision.headers.get('location');
  expect(location).toBeTruthy();
  const redirected = new URL(location ?? '');
  expect(redirected.origin + redirected.pathname).toBe(input.redirectUri ?? REDIRECT_URI);
  expect(redirected.searchParams.get('state')).toBe(input.state ?? 'state-1');
  expect(redirected.searchParams.get('iss')).toBe('https://api.test');
  const code = redirected.searchParams.get('code');
  expect(code).toBeTruthy();
  return code ?? '';
}

async function exchangeCode(
  app: App,
  env: Env,
  input: {
    clientId: string;
    code: string;
    verifier: string;
    redirectUri?: string;
    resource?: string;
    clientSecret?: string;
    authHeader?: string;
  },
): Promise<{ res: Response; body: TokenResponse & { error?: string; error_description?: string } }> {
  const params: Record<string, string> = {
    grant_type: 'authorization_code',
    code: input.code,
    redirect_uri: input.redirectUri ?? REDIRECT_URI,
    code_verifier: input.verifier,
    client_id: input.clientId,
    resource: input.resource ?? RESOURCE,
  };
  if (input.clientSecret) params.client_secret = input.clientSecret;
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
  if (input.authHeader) headers.authorization = input.authHeader;
  const res = await raw(app, env, 'POST', '/oauth/token', { headers, body: formBody(params) });
  return { res, body: (await res.json()) as TokenResponse & { error?: string; error_description?: string } };
}

async function refreshToken(
  app: App,
  env: Env,
  input: { clientId: string; refreshToken: string; resource?: string; scope?: string; clientSecret?: string; authHeader?: string },
): Promise<{ res: Response; body: TokenResponse & { error?: string } }> {
  const params: Record<string, string> = {
    grant_type: 'refresh_token',
    refresh_token: input.refreshToken,
    client_id: input.clientId,
    resource: input.resource ?? RESOURCE,
  };
  if (input.scope) params.scope = input.scope;
  if (input.clientSecret) params.client_secret = input.clientSecret;
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
  if (input.authHeader) headers.authorization = input.authHeader;
  const res = await raw(app, env, 'POST', '/oauth/token', { headers, body: formBody(params) });
  return { res, body: (await res.json()) as TokenResponse & { error?: string } };
}

describe('OAuth 2.1 MCP authorization server', () => {
  beforeEach(async () => {
    await resetDatabase(testEnv.DB);
  });

  it('serves protected resource and authorization server metadata and challenges unauthenticated MCP requests', async () => {
    const app = createApp();
    const env = makeEnv();

    const resource = await raw(app, env, 'GET', '/.well-known/oauth-protected-resource/mcp');
    expect(resource.status).toBe(200);
    expect(await resource.json()).toMatchObject({
      resource: RESOURCE,
      authorization_servers: ['https://api.test'],
      bearer_methods_supported: ['header'],
      scopes_supported: ['read', 'write', 'delete'],
    });
    const rootResource = await raw(app, env, 'GET', '/.well-known/oauth-protected-resource');
    expect(rootResource.status).toBe(200);
    expect(await rootResource.json()).toMatchObject({ resource: RESOURCE });

    const as = await raw(app, env, 'GET', '/.well-known/oauth-authorization-server');
    expect(as.status).toBe(200);
    expect(await as.json()).toMatchObject({
      issuer: 'https://api.test',
      authorization_endpoint: 'https://api.test/oauth/authorize',
      token_endpoint: 'https://api.test/oauth/token',
      registration_endpoint: 'https://api.test/oauth/register',
      revocation_endpoint: 'https://api.test/oauth/revoke',
      code_challenge_methods_supported: ['S256'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      authorization_response_iss_parameter_supported: true,
    });

    const unauthMcp = await raw(app, env, 'POST', '/mcp', {
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    expect(unauthMcp.status).toBe(401);
    expect(unauthMcp.headers.get('www-authenticate')).toContain(
      'resource_metadata="https://api.test/.well-known/oauth-protected-resource/mcp"',
    );
  });

  it('registers public and confidential clients with redirect URI validation', async () => {
    const app = createApp();
    const env = makeEnv();

    const publicClient = await registerClient(app, env);
    expect(publicClient).toMatchObject({
      client_name: 'Claude',
      redirect_uris: [REDIRECT_URI],
      token_endpoint_auth_method: 'none',
      scope: 'read write',
    });
    expect(publicClient.client_id).toMatch(/^outlay_client_/);
    expect(publicClient.client_secret).toBeUndefined();

    const confidential = await registerClient(app, env, {
      client_name: 'Confidential MCP',
      token_endpoint_auth_method: 'client_secret_basic',
    });
    expect(confidential.client_secret).toMatch(/^outlay_cs_/);
    expect(confidential.token_endpoint_auth_method).toBe('client_secret_basic');

    const badRedirect = await raw(app, env, 'POST', '/oauth/register', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Bad',
        redirect_uris: ['http://evil.example/callback'],
      }),
    });
    expect(badRedirect.status).toBe(400);
    expect(await badRedirect.json()).toMatchObject({ error: 'invalid_redirect_uri' });

    const badGrant = await raw(app, env, 'POST', '/oauth/register', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Bad grant',
        redirect_uris: [REDIRECT_URI],
        grant_types: ['client_credentials'],
      }),
    });
    expect(badGrant.status).toBe(400);
    expect(await badGrant.json()).toMatchObject({ error: 'invalid_client_metadata' });

    const missingName = await raw(app, env, 'POST', '/oauth/register', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ redirect_uris: [REDIRECT_URI] }),
    });
    expect(missingName.status).toBe(400);
    expect(await missingName.json()).toMatchObject({ error: 'invalid_client_metadata' });
  });

  it('runs consent, PKCE code exchange, scoped MCP access, replay rejection, and loopback redirects', async () => {
    let now = Date.parse('2027-02-10T10:00:00Z');
    const app = createApp({ now: () => now });
    const env = makeEnv();
    const client = await registerClient(app, env);
    const verifier = 'a'.repeat(64);

    const unauthenticated = await authorizePage(app, env, {
      clientId: client.client_id,
      verifier,
      cookie: false,
    });
    expect(unauthenticated.status).toBe(302);
    const loginLocation = unauthenticated.headers.get('location') ?? '';
    expect(loginLocation).toMatch(/^\/login\?next=%2Foauth%2Fauthorize%3F/);

    const page = await authorizePage(app, env, {
      clientId: client.client_id,
      verifier,
      state: 'state-1',
    });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('Connect Claude');
    expect(html).toContain('claude.ai');
    expect(html).toContain('read');
    expect(html).toContain('write');
    const consentToken = extractConsentToken(html);

    const denied = await decideConsent(app, env, consentToken, 'deny');
    expect(denied.status).toBe(302);
    const deniedLocation = new URL(denied.headers.get('location') ?? '');
    expect(deniedLocation.searchParams.get('error')).toBe('access_denied');
    expect(deniedLocation.searchParams.get('state')).toBe('state-1');

    const secondPage = await authorizePage(app, env, {
      clientId: client.client_id,
      verifier,
      state: 'state-2',
    });
    const decision = await decideConsent(app, env, extractConsentToken(await secondPage.text()));
    const code = new URL(decision.headers.get('location') ?? '').searchParams.get('code') ?? '';
    expect(code).toMatch(/^outlay_ac_/);

    const wrongVerifier = await exchangeCode(app, env, {
      clientId: client.client_id,
      code,
      verifier: 'b'.repeat(64),
    });
    expect(wrongVerifier.res.status).toBe(400);
    expect(wrongVerifier.body).toMatchObject({ error: 'invalid_grant' });

    const exchanged = await exchangeCode(app, env, {
      clientId: client.client_id,
      code,
      verifier,
    });
    expect(exchanged.res.status).toBe(200);
    expect(exchanged.body).toMatchObject({
      token_type: 'Bearer',
      expires_in: 3600,
      scope: 'read write',
    });
    expect(exchanged.body.access_token).toMatch(/^outlay_oa_/);
    expect(exchanged.body.refresh_token).toMatch(/^outlay_rt_/);

    const replay = await exchangeCode(app, env, {
      clientId: client.client_id,
      code,
      verifier,
    });
    expect(replay.res.status).toBe(400);
    expect(replay.body).toMatchObject({ error: 'invalid_grant' });

    const overview = await raw(app, env, 'GET', '/v1/overview', {
      headers: { authorization: `Bearer ${exchanged.body.access_token}` },
    });
    expect(overview.status).toBe(200);

    const mcpInitialize = await raw(app, env, 'POST', '/mcp', {
      headers: {
        authorization: `Bearer ${exchanged.body.access_token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2026-07-28', capabilities: {}, clientInfo: { name: 'Claude', version: '1.0' } },
      }),
    });
    expect(mcpInitialize.status).toBe(200);

    const connections = await raw(app, env, 'GET', '/v1/agent/connections', {
      headers: { authorization: `Bearer ${exchanged.body.access_token}` },
    });
    expect(connections.status).toBe(200);
    expect(await connections.json()).toMatchObject({
      data: [
        expect.objectContaining({
          name: 'Claude (OAuth)',
          oauthClientId: client.client_id,
          oauthClientName: 'Claude',
        }),
      ],
    });

    const loopback = await registerClient(app, env, {
      client_name: 'Claude Code',
      redirect_uris: ['http://localhost/callback'],
    });
    const loopbackVerifier = 'c'.repeat(64);
    const loopbackCode = await obtainCode(app, env, {
      clientId: loopback.client_id,
      verifier: loopbackVerifier,
      redirectUri: 'http://localhost:3118/callback',
      state: 'loopback-state',
    });
    const loopbackExchange = await exchangeCode(app, env, {
      clientId: loopback.client_id,
      code: loopbackCode,
      verifier: loopbackVerifier,
      redirectUri: 'http://localhost:3118/callback',
    });
    expect(loopbackExchange.res.status).toBe(200);

    // Advance past access token lifetime: API rejects the stale access token.
    now += 60 * 60 * 1000 + 1;
    const expired = await raw(app, env, 'GET', '/v1/overview', {
      headers: { authorization: `Bearer ${exchanged.body.access_token}` },
    });
    expect(expired.status).toBe(401);
  });

  it('rotates refresh tokens, detects reuse, enforces scopes, revokes grants, and requires confidential secrets', async () => {
    const now = Date.parse('2027-02-10T10:00:00Z');
    const app = createApp({ now: () => now });
    const env = makeEnv();
    const client = await registerClient(app, env);
    const verifier = 'd'.repeat(64);
    const code = await obtainCode(app, env, {
      clientId: client.client_id,
      verifier,
      scope: 'read',
      state: 'scope-state',
    });
    const initial = await exchangeCode(app, env, { clientId: client.client_id, code, verifier });
    expect(initial.res.status).toBe(200);
    expect(initial.body.scope).toBe('read');

    const writeDenied = await raw(app, env, 'POST', '/v1/categories', {
      headers: {
        authorization: `Bearer ${initial.body.access_token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ name: 'Not allowed' }),
    });
    expect(writeDenied.status).toBe(403);

    const refreshed = await refreshToken(app, env, {
      clientId: client.client_id,
      refreshToken: initial.body.refresh_token,
    });
    expect(refreshed.res.status).toBe(200);
    expect(refreshed.body.access_token).not.toBe(initial.body.access_token);
    expect(refreshed.body.refresh_token).not.toBe(initial.body.refresh_token);

    const oldAccess = await raw(app, env, 'GET', '/v1/overview', {
      headers: { authorization: `Bearer ${initial.body.access_token}` },
    });
    expect(oldAccess.status).toBe(401);
    const newAccess = await raw(app, env, 'GET', '/v1/overview', {
      headers: { authorization: `Bearer ${refreshed.body.access_token}` },
    });
    expect(newAccess.status).toBe(200);

    const reuse = await refreshToken(app, env, {
      clientId: client.client_id,
      refreshToken: initial.body.refresh_token,
    });
    expect(reuse.res.status).toBe(400);
    expect(reuse.body).toMatchObject({ error: 'invalid_grant' });
    const revokedAfterReuse = await raw(app, env, 'GET', '/v1/overview', {
      headers: { authorization: `Bearer ${refreshed.body.access_token}` },
    });
    expect(revokedAfterReuse.status).toBe(401);

    const secondClient = await registerClient(app, env);
    const secondVerifier = 'e'.repeat(64);
    const secondCode = await obtainCode(app, env, {
      clientId: secondClient.client_id,
      verifier: secondVerifier,
      state: 'revoke-state',
    });
    const second = await exchangeCode(app, env, {
      clientId: secondClient.client_id,
      code: secondCode,
      verifier: secondVerifier,
    });
    expect(second.res.status).toBe(200);
    const revoked = await raw(app, env, 'POST', '/oauth/revoke', {
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: formBody({ token: second.body.access_token, client_id: secondClient.client_id }),
    });
    expect(revoked.status).toBe(200);
    const afterRevoke = await raw(app, env, 'GET', '/v1/overview', {
      headers: { authorization: `Bearer ${second.body.access_token}` },
    });
    expect(afterRevoke.status).toBe(401);
    const refreshAfterRevoke = await refreshToken(app, env, {
      clientId: secondClient.client_id,
      refreshToken: second.body.refresh_token,
    });
    expect(refreshAfterRevoke.res.status).toBe(400);

    const confidential = await registerClient(app, env, {
      client_name: 'Confidential MCP',
      token_endpoint_auth_method: 'client_secret_post',
    });
    const confidentialVerifier = 'f'.repeat(64);
    const confidentialCode = await obtainCode(app, env, {
      clientId: confidential.client_id,
      verifier: confidentialVerifier,
      state: 'confidential-state',
    });
    const missingSecret = await exchangeCode(app, env, {
      clientId: confidential.client_id,
      code: confidentialCode,
      verifier: confidentialVerifier,
    });
    expect(missingSecret.res.status).toBe(401);
    expect(missingSecret.body).toMatchObject({ error: 'invalid_client' });
    const goodSecret = await exchangeCode(app, env, {
      clientId: confidential.client_id,
      code: confidentialCode,
      verifier: confidentialVerifier,
      clientSecret: confidential.client_secret,
    });
    expect(goodSecret.res.status).toBe(200);
  });
});
