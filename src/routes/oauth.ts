import { Hono, type Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import {
  consumeAuthorizationCode,
  consumeAuthorizationRequest,
  createAuthorizationCode,
  createAuthorizationRequest,
  createOAuthClient,
  createOAuthGrantWithTokens,
  findAuthorizationCode,
  findAuthorizationRequest,
  findOAuthClient,
  findOAuthRefreshToken,
  revokeOAuthGrant,
  rotateOAuthRefreshToken,
  type OAuthClientRecord,
} from '../db/oauth';
import type { AppDependencies } from '../deps';
import { findUserById } from '../db/users';
import { generateToken, hashToken, tokenPrefix } from '../domain/auth';
import {
  OAUTH_ACCESS_TOKEN_TTL_MS,
  OAUTH_AUTHORIZATION_CODE_TTL_MS,
  OAUTH_CLIENT_AUTH_METHODS,
  OAUTH_CONSENT_REQUEST_TTL_MS,
  OAUTH_REFRESH_TOKEN_TTL_MS,
  OAUTH_SCOPE_DESCRIPTIONS,
  OAUTH_SCOPES,
  constantTimeStringEqual,
  findMatchingRedirectUri,
  isLoopbackOnlyRedirectUris,
  isLoopbackRedirectUri,
  isScopeSubset,
  isValidPkceChallenge,
  isValidPkceVerifier,
  isValidResource,
  mcpResource,
  parseOAuthScopes,
  pkceChallengeS256,
  redirectUrisMatch,
  scopeString,
  validateMetadataUri,
  validateRedirectUri,
  type OAuthClientAuthMethod,
  type OAuthScope,
} from '../domain/oauth';
import { getOptionalSessionUser } from '../http/auth';
import type { AppContext } from '../http/types';

const MAX_BODY_BYTES = 64 * 1024;

const DCR_SCHEMA = z.object({
  client_name: z.string().trim().min(1).max(120),
  redirect_uris: z.array(z.string().min(1).max(2048)).min(1).max(10),
  grant_types: z.array(z.string().min(1).max(64)).max(8).optional(),
  response_types: z.array(z.string().min(1).max(64)).max(4).optional(),
  token_endpoint_auth_method: z.enum(['none', 'client_secret_basic', 'client_secret_post']).optional(),
  scope: z.string().max(1024).optional(),
  client_uri: z.string().max(2048).optional(),
  logo_uri: z.string().max(2048).optional(),
});

class OAuthRouteError extends Error {
  readonly status: number;
  readonly error: string;
  readonly description: string;

  constructor(status: number, error: string, description: string) {
    super(description);
    this.name = 'OAuthRouteError';
    this.status = status;
    this.error = error;
    this.description = description;
  }
}

function originOf(c: Context<AppContext>): string {
  return new URL(c.req.url).origin;
}

function setNoStore(c: Context<AppContext>): void {
  c.header('Cache-Control', 'no-store');
  c.header('Pragma', 'no-cache');
}

function oauthJson(
  c: Context<AppContext>,
  body: unknown,
  status: ContentfulStatusCode = 200,
): Response {
  setNoStore(c);
  return c.json(body, status);
}

function oauthError(
  c: Context<AppContext>,
  status: 400 | 401 | 403 | 415,
  error: string,
  description: string,
): Response {
  return oauthJson(
    c,
    { error, error_description: description },
    status as ContentfulStatusCode,
  );
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function htmlPage(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <title>${escapeHtml(title)} · Outlay</title>
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/styles.css">
</head>
<body class="auth-page oauth-page">
  <header class="auth-header">
    <a class="brand auth-brand" href="/">
      <span class="brand-mark" aria-hidden="true">O</span>
      <span>
        <strong>Outlay</strong>
        <span class="auth-brand-sub">Spend with intent</span>
      </span>
    </a>
  </header>
  <main class="auth-main">
    ${body}
  </main>
  <footer class="auth-foot muted">API-first on Cloudflare · Worker · D1 · Workers AI</footer>
</body>
</html>`;
}

function htmlResponse(
  c: Context<AppContext>,
  html: string,
  status: ContentfulStatusCode = 200,
): Response {
  setNoStore(c);
  c.header('Content-Security-Policy', "default-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
  c.header('X-Content-Type-Options', 'nosniff');
  return c.html(html, status);
}

function errorPage(c: Context<AppContext>, status: ContentfulStatusCode, title: string, message: string): Response {
  return htmlResponse(
    c,
    htmlPage(
      title,
      `<section class="auth-card oauth-card" aria-labelledby="oauth-error-heading">
        <p class="eyebrow">OAuth</p>
        <h1 id="oauth-error-heading">${escapeHtml(title)}</h1>
        <p class="muted auth-lead">${escapeHtml(message)}</p>
        <p class="auth-alt muted"><a href="/">Return to Outlay</a></p>
      </section>`,
    ),
    status,
  );
}

function consentPage(
  client: OAuthClientRecord,
  redirectUri: string,
  scopes: readonly OAuthScope[],
  userEmail: string,
  consentToken: string,
): string {
  const scopeItems = scopes
    .map(
      (scope) => `<li>
        <div class="oauth-scope-name"><code>${escapeHtml(scope)}</code></div>
        <div class="muted small">${escapeHtml(OAUTH_SCOPE_DESCRIPTIONS[scope])}</div>
      </li>`,
    )
    .join('');
  const loopbackWarning =
    isLoopbackOnlyRedirectUris(client.redirectUris) || isLoopbackRedirectUri(redirectUri)
      ? `<div class="banner banner-warning auth-notice"><strong>Local redirect warning.</strong> This client redirects to an address on your device (${escapeHtml(new URL(redirectUri).host)}). Only approve if you started this connection from an app on this device.</div>`
      : '';
  return htmlPage(
    `Connect ${client.name}`,
    `<section class="auth-card oauth-card" aria-labelledby="oauth-heading">
      <p class="eyebrow">Authorize application</p>
      <h1 id="oauth-heading">Connect ${escapeHtml(client.name)}</h1>
      <p class="muted auth-lead">Signed in as ${escapeHtml(userEmail)}. Approve access for this application to your Outlay account.</p>
      <div class="oauth-client-summary">
        <div><span class="field-label">Application</span><strong>${escapeHtml(client.name)}</strong></div>
        <div><span class="field-label">Redirects to</span><code class="oauth-redirect">${escapeHtml(redirectUri)}</code></div>
        <div><span class="field-label">Host</span><span class="mono">${escapeHtml(new URL(redirectUri).host)}</span></div>
      </div>
      ${loopbackWarning}
      <div class="oauth-scope-box">
        <span class="field-label">Requested access</span>
        <ul class="oauth-scopes">${scopeItems}</ul>
      </div>
      <form method="POST" action="/oauth/authorize" class="oauth-form">
        <input type="hidden" name="consent_token" value="${escapeHtml(consentToken)}">
        <div class="oauth-actions">
          <button class="btn" type="submit" name="decision" value="deny">Cancel</button>
          <button class="btn btn-primary" type="submit" name="decision" value="approve">Allow access</button>
        </div>
      </form>
      <p class="auth-alt muted">You can revoke this connection later from the Agents page.</p>
    </section>`,
  );
}

async function readOAuthParams(c: Context<AppContext>): Promise<Record<string, string>> {
  const contentLength = Number(c.req.header('content-length') ?? '0');
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    throw new OAuthRouteError(400, 'invalid_request', `Request body must be at most ${MAX_BODY_BYTES} bytes`);
  }
  const contentType = (c.req.header('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  let text: string;
  try {
    text = await c.req.text();
  } catch {
    throw new OAuthRouteError(400, 'invalid_request', 'Request body could not be read');
  }
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
    throw new OAuthRouteError(400, 'invalid_request', `Request body must be at most ${MAX_BODY_BYTES} bytes`);
  }
  if (contentType === 'application/json') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new OAuthRouteError(400, 'invalid_request', 'Request body must be valid JSON');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new OAuthRouteError(400, 'invalid_request', 'Request body must be a JSON object');
    }
    const params: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        params[key] = String(value);
      }
    }
    return params;
  }
  if (contentType === 'application/x-www-form-urlencoded' || contentType === '') {
    const params: Record<string, string> = {};
    for (const [key, value] of new URLSearchParams(text)) params[key] = value;
    return params;
  }
  throw new OAuthRouteError(415, 'invalid_request', 'Content-Type must be application/x-www-form-urlencoded');
}

async function readJsonObject(c: Context<AppContext>): Promise<Record<string, unknown>> {
  const contentType = (c.req.header('content-type') ?? '').toLowerCase();
  if (!contentType.includes('application/json')) {
    throw new OAuthRouteError(415, 'invalid_request', 'Content-Type must be application/json');
  }
  const text = await c.req.text();
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
    throw new OAuthRouteError(400, 'invalid_request', `Request body must be at most ${MAX_BODY_BYTES} bytes`);
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new OAuthRouteError(400, 'invalid_client_metadata', 'Registration body must be a JSON object');
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof OAuthRouteError) throw err;
    throw new OAuthRouteError(400, 'invalid_client_metadata', 'Registration body must be valid JSON');
  }
}

function parseBasicAuthorization(header: string): { id: string; secret: string } | null {
  if (!header.toLowerCase().startsWith('basic ')) return null;
  try {
    const decoded = atob(header.slice(6).trim());
    const separator = decoded.indexOf(':');
    if (separator < 0) return null;
    return {
      id: decodeURIComponent(decoded.slice(0, separator)),
      secret: decodeURIComponent(decoded.slice(separator + 1)),
    };
  } catch {
    return null;
  }
}

async function authenticateClient(
  c: Context<AppContext>,
  params: Record<string, string>,
): Promise<OAuthClientRecord> {
  const basic = parseBasicAuthorization(c.req.header('authorization') ?? '');
  const bodyId = params.client_id?.trim() || null;
  const bodySecret = params.client_secret;
  if (basic && bodyId && basic.id !== bodyId) {
    throw new OAuthRouteError(401, 'invalid_client', 'client_id does not match the Authorization header');
  }
  const clientId = basic?.id ?? bodyId;
  if (!clientId) throw new OAuthRouteError(401, 'invalid_client', 'client_id is required');
  const client = await findOAuthClient(c.env.DB, clientId);
  if (!client) throw new OAuthRouteError(401, 'invalid_client', 'Unknown OAuth client');
  const method = client.tokenEndpointAuthMethod;
  if (method === 'none') {
    if (basic || bodySecret) {
      throw new OAuthRouteError(401, 'invalid_client', 'This client is public and must not send a client secret');
    }
    return client;
  }
  const provided =
    method === 'client_secret_basic'
      ? basic?.secret
      : bodySecret ?? basic?.secret;
  if (!provided) throw new OAuthRouteError(401, 'invalid_client', 'client_secret is required');
  if (!client.clientSecretHash) {
    throw new OAuthRouteError(401, 'invalid_client', 'Client credentials are not configured');
  }
  const providedHash = await hashToken(provided);
  if (!constantTimeStringEqual(providedHash, client.clientSecretHash)) {
    throw new OAuthRouteError(401, 'invalid_client', 'Invalid client credentials');
  }
  return client;
}

function redirectWithParams(
  c: Context<AppContext>,
  redirectUri: string,
  extra: Record<string, string | null | undefined>,
): Response {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(extra)) {
    if (value !== null && value !== undefined) url.searchParams.set(key, value);
  }
  return c.redirect(url.toString(), 302);
}

function redirectOAuthError(
  c: Context<AppContext>,
  redirectUri: string,
  state: string | null,
  error: string,
  description: string,
  origin: string,
): Response {
  return redirectWithParams(c, redirectUri, {
    error,
    error_description: description,
    state,
    iss: origin,
  });
}

function tokenResponse(
  c: Context<AppContext>,
  accessToken: string,
  refreshToken: string,
  scopes: readonly OAuthScope[],
): Response {
  return oauthJson(c, {
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: Math.floor(OAUTH_ACCESS_TOKEN_TTL_MS / 1000),
    refresh_token: refreshToken,
    scope: scopeString(scopes),
  });
}

/** Public OAuth discovery documents served under /.well-known. */
export function createOAuthMetadataRoutes(_deps: AppDependencies = {}): Hono<AppContext> {
  const routes = new Hono<AppContext>();

  const resourceMetadata = (c: Context<AppContext>) => {
    const origin = originOf(c);
    return {
      resource: mcpResource(origin),
      authorization_servers: [origin],
      scopes_supported: [...OAUTH_SCOPES],
      bearer_methods_supported: ['header'],
      resource_name: 'Outlay MCP',
      resource_documentation: `${origin}/llms.txt`,
    };
  };

  const authorizationServerMetadata = (c: Context<AppContext>) => {
    const origin = originOf(c);
    return {
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      revocation_endpoint: `${origin}/oauth/revoke`,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: [...OAUTH_CLIENT_AUTH_METHODS],
      revocation_endpoint_auth_methods_supported: [...OAUTH_CLIENT_AUTH_METHODS],
      scopes_supported: [...OAUTH_SCOPES],
      authorization_response_iss_parameter_supported: true,
      service_documentation: `${origin}/llms.txt`,
    };
  };

  for (const path of ['/oauth-protected-resource', '/oauth-protected-resource/mcp']) {
    routes.get(path, (c) => oauthJson(c, resourceMetadata(c)));
  }
  routes.get('/oauth-authorization-server', (c) => oauthJson(c, authorizationServerMetadata(c)));
  return routes;
}

export function createOAuthRoutes(deps: AppDependencies = {}): Hono<AppContext> {
  const routes = new Hono<AppContext>();
  const clock = () => (deps.now ? deps.now() : Date.now());
  const id = () => (deps.generateId ? deps.generateId() : crypto.randomUUID());

  /** RFC 7591 dynamic client registration. */
  routes.post('/register', async (c) => {
    try {
      const body = await readJsonObject(c);
      const parsed = DCR_SCHEMA.safeParse(body);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        const field = issue?.path.map(String).join('.') || 'body';
        throw new OAuthRouteError(
          400,
          'invalid_client_metadata',
          `${field}: ${issue?.message ?? 'Invalid client metadata'}`,
        );
      }
      const redirectUris = Array.from(new Set(parsed.data.redirect_uris));
      for (const uri of redirectUris) {
        const problem = validateRedirectUri(uri);
        if (problem) throw new OAuthRouteError(400, 'invalid_redirect_uri', problem);
      }
      const grantTypes = parsed.data.grant_types ?? ['authorization_code', 'refresh_token'];
      if (
        grantTypes.length === 0 ||
        !grantTypes.includes('authorization_code') ||
        grantTypes.some((grant) => grant !== 'authorization_code' && grant !== 'refresh_token')
      ) {
        throw new OAuthRouteError(400, 'invalid_client_metadata', 'Only authorization_code and refresh_token grants are supported');
      }
      const responseTypes = parsed.data.response_types ?? ['code'];
      if (responseTypes.length === 0 || responseTypes.some((response) => response !== 'code')) {
        throw new OAuthRouteError(400, 'invalid_client_metadata', 'Only the code response type is supported');
      }
      const method: OAuthClientAuthMethod = parsed.data.token_endpoint_auth_method ?? 'none';
      const scopes =
        parsed.data.scope === undefined ? null : parseOAuthScopes(parsed.data.scope);
      if (parsed.data.scope !== undefined && scopes === null) {
        throw new OAuthRouteError(400, 'invalid_client_metadata', 'Requested scope is not supported');
      }
      if (parsed.data.client_uri && !validateMetadataUri(parsed.data.client_uri)) {
        throw new OAuthRouteError(400, 'invalid_client_metadata', 'client_uri must be an https URL');
      }
      if (parsed.data.logo_uri && !validateMetadataUri(parsed.data.logo_uri)) {
        throw new OAuthRouteError(400, 'invalid_client_metadata', 'logo_uri must be an https URL');
      }
      const now = clock();
      const rawSecret = method === 'none' ? null : generateToken('outlay_cs_');
      const client = await createOAuthClient(c.env.DB, {
        id: generateToken('outlay_client_'),
        name: parsed.data.client_name,
        redirectUris,
        grantTypes: Array.from(new Set(grantTypes)),
        responseTypes: Array.from(new Set(responseTypes)),
        tokenEndpointAuthMethod: method,
        clientSecretHash: rawSecret ? await hashToken(rawSecret) : null,
        clientUri: parsed.data.client_uri ?? null,
        logoUri: parsed.data.logo_uri ?? null,
        scope: scopes ? scopeString(scopes) : null,
        now,
      });
      return oauthJson(
        c,
        {
          client_id: client.id,
          client_id_issued_at: Math.floor(client.createdAt / 1000),
          client_name: client.name,
          redirect_uris: client.redirectUris,
          grant_types: client.grantTypes,
          response_types: client.responseTypes,
          token_endpoint_auth_method: client.tokenEndpointAuthMethod,
          ...(client.clientUri ? { client_uri: client.clientUri } : {}),
          ...(client.logoUri ? { logo_uri: client.logoUri } : {}),
          ...(client.scope ? { scope: client.scope } : {}),
          ...(rawSecret ? { client_secret: rawSecret, client_secret_expires_at: 0 } : {}),
        },
        201,
      );
    } catch (err) {
      if (err instanceof OAuthRouteError) return oauthError(c, err.status as 400 | 415, err.error, err.description);
      throw err;
    }
  });

  /** Authorization endpoint: validates the request, then shows consent. */
  routes.get('/authorize', async (c) => {
    const origin = originOf(c);
    const params = Object.fromEntries(new URL(c.req.url).searchParams);
    const clientId = params.client_id?.trim();
    const client = clientId ? await findOAuthClient(c.env.DB, clientId) : null;
    if (!client) {
      return errorPage(c, 400, 'Invalid authorization request', 'Unknown OAuth client.');
    }
    const redirectUri = params.redirect_uri?.trim() ?? '';
    if (!redirectUri || !findMatchingRedirectUri(client.redirectUris, redirectUri)) {
      return errorPage(c, 400, 'Invalid authorization request', 'redirect_uri is not registered for this client.');
    }
    const state = params.state ?? null;
    if (params.response_type !== 'code') {
      return redirectOAuthError(c, redirectUri, state, 'unsupported_response_type', 'Only response_type=code is supported', origin);
    }
    const scopes = parseOAuthScopes(params.scope);
    if (!scopes) {
      return redirectOAuthError(c, redirectUri, state, 'invalid_scope', 'One or more requested scopes are not supported', origin);
    }
    if (client.scope) {
      const allowed = parseOAuthScopes(client.scope);
      if (!allowed || !isScopeSubset(scopes, allowed)) {
        return redirectOAuthError(c, redirectUri, state, 'invalid_scope', 'Requested scope exceeds the client registration', origin);
      }
    }
    const codeChallenge = params.code_challenge ?? '';
    const codeChallengeMethod = params.code_challenge_method ?? '';
    if (!isValidPkceChallenge(codeChallenge)) {
      return redirectOAuthError(c, redirectUri, state, 'invalid_request', 'code_challenge is required for PKCE', origin);
    }
    if (codeChallengeMethod !== 'S256') {
      return redirectOAuthError(c, redirectUri, state, 'invalid_request', 'code_challenge_method must be S256', origin);
    }
    const requestedResource = params.resource?.trim();
    const resource = requestedResource || mcpResource(origin);
    if (!isValidResource(resource, origin)) {
      return redirectOAuthError(c, redirectUri, state, 'invalid_target', 'resource must identify this Outlay MCP server', origin);
    }
    const now = clock();
    const user = await getOptionalSessionUser(c, now);
    if (!user) {
      const next = `${new URL(c.req.url).pathname}${new URL(c.req.url).search}`;
      return c.redirect(`/login?next=${encodeURIComponent(next)}`, 302);
    }
    const consentToken = generateToken('outlay_consent_');
    await createAuthorizationRequest(c.env.DB, {
      id: await hashToken(consentToken),
      userId: user.id,
      clientId: client.id,
      redirectUri,
      scopes,
      state,
      codeChallenge,
      codeChallengeMethod,
      resource,
      expiresAt: now + OAUTH_CONSENT_REQUEST_TTL_MS,
      now,
    });
    return htmlResponse(c, consentPage(client, redirectUri, scopes, user.email, consentToken));
  });

  /** Consent decision endpoint. */
  routes.post('/authorize', async (c) => {
    try {
      const params = await readOAuthParams(c);
      const now = clock();
      const user = await getOptionalSessionUser(c, now);
      if (!user) {
        return errorPage(c, 401, 'Sign in required', 'Your session expired before the authorization decision. Sign in again from your MCP client.');
      }
      const consentToken = params.consent_token?.trim();
      if (!consentToken) {
        return errorPage(c, 400, 'Invalid authorization request', 'Missing consent token.');
      }
      const consentHash = await hashToken(consentToken);
      const request = await findAuthorizationRequest(c.env.DB, consentHash);
      if (!request || request.userId !== user.id || request.consumedAt !== null || request.expiresAt <= now) {
        return errorPage(c, 400, 'Authorization request expired', 'This authorization request is invalid or has expired. Start the connection again.');
      }
      const decision = params.decision;
      if (decision !== 'approve' && decision !== 'deny') {
        return errorPage(c, 400, 'Invalid authorization decision', 'The authorization decision was not recognized.');
      }
      const origin = originOf(c);
      const consumed = await consumeAuthorizationRequest(c.env.DB, consentHash, now);
      if (!consumed) {
        return errorPage(c, 400, 'Authorization request expired', 'This authorization request has already been handled.');
      }
      if (decision === 'deny') {
        return redirectOAuthError(c, request.redirectUri, request.state, 'access_denied', 'The user denied the authorization request', origin);
      }
      const code = generateToken('outlay_ac_');
      await createAuthorizationCode(c.env.DB, {
        codeHash: await hashToken(code),
        userId: request.userId,
        clientId: request.clientId,
        redirectUri: request.redirectUri,
        scopes: request.scopes,
        codeChallenge: request.codeChallenge,
        codeChallengeMethod: request.codeChallengeMethod,
        resource: request.resource,
        expiresAt: now + OAUTH_AUTHORIZATION_CODE_TTL_MS,
        now,
      });
      return redirectWithParams(c, request.redirectUri, {
        code,
        state: request.state,
        iss: origin,
      });
    } catch (err) {
      if (err instanceof OAuthRouteError) {
        return errorPage(c, err.status as ContentfulStatusCode, 'Invalid authorization request', err.description);
      }
      throw err;
    }
  });

  /** Token endpoint: authorization code exchange and rotating refresh tokens. */
  routes.post('/token', async (c) => {
    try {
      const params = await readOAuthParams(c);
      const now = clock();
      const origin = originOf(c);
      const client = await authenticateClient(c, params);
      const grantType = params.grant_type;
      if (grantType === 'authorization_code') {
        const codeRaw = params.code?.trim();
        const redirectUri = params.redirect_uri?.trim();
        const verifier = params.code_verifier;
        if (!codeRaw || !redirectUri || !verifier) {
          return oauthError(c, 400, 'invalid_request', 'code, redirect_uri, and code_verifier are required');
        }
        if (!isValidPkceVerifier(verifier)) {
          return oauthError(c, 400, 'invalid_grant', 'code_verifier is invalid');
        }
        const codeHash = await hashToken(codeRaw);
        const code = await findAuthorizationCode(c.env.DB, codeHash);
        if (!code || code.consumedAt !== null || code.expiresAt <= now) {
          return oauthError(c, 400, 'invalid_grant', 'Authorization code is invalid or expired');
        }
        if (code.clientId !== client.id) {
          return oauthError(c, 400, 'invalid_grant', 'Authorization code was issued to another client');
        }
        if (!redirectUrisMatch(code.redirectUri, redirectUri)) {
          return oauthError(c, 400, 'invalid_grant', 'redirect_uri does not match the authorization request');
        }
        const resource = params.resource?.trim() || code.resource;
        if (!isValidResource(resource, origin) || resource !== code.resource) {
          return oauthError(c, 400, 'invalid_target', 'resource does not match the authorization request');
        }
        const challenge = await pkceChallengeS256(verifier);
        if (!constantTimeStringEqual(challenge, code.codeChallenge)) {
          return oauthError(c, 400, 'invalid_grant', 'PKCE verification failed');
        }
        const codeUser = await findUserById(c.env.DB, code.userId);
        if (!codeUser || codeUser.disabledAt !== null) {
          return oauthError(c, 400, 'invalid_grant', 'Account is disabled');
        }
        let scopes = code.scopes;
        if (params.scope !== undefined) {
          const requested = parseOAuthScopes(params.scope);
          if (!requested || !isScopeSubset(requested, code.scopes)) {
            return oauthError(c, 400, 'invalid_scope', 'Requested scope exceeds the authorization grant');
          }
          scopes = requested;
        }
        const consumed = await consumeAuthorizationCode(c.env.DB, codeHash, now);
        if (!consumed) {
          return oauthError(c, 400, 'invalid_grant', 'Authorization code has already been used');
        }
        const grantId = id();
        const accessToken = generateToken('outlay_oa_');
        const refreshToken = generateToken('outlay_rt_');
        await createOAuthGrantWithTokens(c.env.DB, {
          grantId,
          userId: code.userId,
          clientId: client.id,
          clientName: client.name,
          scopes,
          resource,
          accessTokenHash: await hashToken(accessToken),
          accessTokenPrefix: tokenPrefix(accessToken),
          accessExpiresAt: now + OAUTH_ACCESS_TOKEN_TTL_MS,
          refreshTokenHash: await hashToken(refreshToken),
          refreshExpiresAt: now + OAUTH_REFRESH_TOKEN_TTL_MS,
          now,
        });
        return tokenResponse(c, accessToken, refreshToken, scopes);
      }
      if (grantType === 'refresh_token') {
        const raw = params.refresh_token?.trim();
        if (!raw) return oauthError(c, 400, 'invalid_request', 'refresh_token is required');
        const refresh = await findOAuthRefreshToken(c.env.DB, await hashToken(raw));
        if (!refresh || refresh.grant.clientId !== client.id) {
          return oauthError(c, 400, 'invalid_grant', 'Refresh token is invalid or expired');
        }
        if (refresh.grant.revokedAt !== null || refresh.revokedAt !== null) {
          return oauthError(c, 400, 'invalid_grant', 'Refresh token has been revoked');
        }
        if (refresh.rotatedAt !== null) {
          await revokeOAuthGrant(c.env.DB, refresh.grantId, now);
          return oauthError(c, 400, 'invalid_grant', 'Refresh token has already been used');
        }
        if (refresh.expiresAt <= now) {
          return oauthError(c, 400, 'invalid_grant', 'Refresh token is expired');
        }
        const resource = params.resource?.trim() || refresh.grant.resource;
        if (!isValidResource(resource, origin) || resource !== refresh.grant.resource) {
          return oauthError(c, 400, 'invalid_target', 'resource does not match the authorization grant');
        }
        let scopes = refresh.grant.scopes;
        if (params.scope !== undefined) {
          const requested = parseOAuthScopes(params.scope, refresh.grant.scopes);
          if (!requested || !isScopeSubset(requested, refresh.grant.scopes)) {
            return oauthError(c, 400, 'invalid_scope', 'Requested scope exceeds the authorization grant');
          }
          scopes = requested;
        }
        const accessToken = generateToken('outlay_oa_');
        const newRefreshToken = generateToken('outlay_rt_');
        const rotated = await rotateOAuthRefreshToken(c.env.DB, {
          oldTokenHash: refresh.tokenHash,
          grantId: refresh.grantId,
          scopes,
          newAccessTokenHash: await hashToken(accessToken),
          newAccessTokenPrefix: tokenPrefix(accessToken),
          accessExpiresAt: now + OAUTH_ACCESS_TOKEN_TTL_MS,
          newRefreshTokenHash: await hashToken(newRefreshToken),
          refreshExpiresAt: now + OAUTH_REFRESH_TOKEN_TTL_MS,
          now,
        });
        if (!rotated) {
          await revokeOAuthGrant(c.env.DB, refresh.grantId, now);
          return oauthError(c, 400, 'invalid_grant', 'Refresh token could not be rotated');
        }
        return tokenResponse(c, accessToken, newRefreshToken, scopes);
      }
      return oauthError(c, 400, 'unsupported_grant_type', 'grant_type must be authorization_code or refresh_token');
    } catch (err) {
      if (err instanceof OAuthRouteError) {
        return oauthError(c, err.status as 400 | 401 | 415, err.error, err.description);
      }
      throw err;
    }
  });

  /** RFC 7009 token revocation. */
  routes.post('/revoke', async (c) => {
    try {
      const params = await readOAuthParams(c);
      const now = clock();
      let client: OAuthClientRecord | null = null;
      if (c.req.header('authorization') || params.client_id) {
        client = await authenticateClient(c, params);
      }
      const raw = params.token?.trim();
      if (!raw) return oauthError(c, 400, 'invalid_request', 'token is required');
      const tokenHash = await hashToken(raw);
      const refresh = await findOAuthRefreshToken(c.env.DB, tokenHash);
      if (refresh) {
        if (!client || refresh.grant.clientId === client.id) {
          await revokeOAuthGrant(c.env.DB, refresh.grantId, now);
        }
        return oauthJson(c, { revoked: true });
      }
      const tokenRow = await c.env.DB
        .prepare('SELECT id, oauth_client_id FROM api_tokens WHERE token_hash = ?')
        .bind(tokenHash)
        .first<{ id: string; oauth_client_id: string | null }>();
      if (tokenRow?.oauth_client_id) {
        if (!client || tokenRow.oauth_client_id === client.id) {
          await revokeOAuthGrant(c.env.DB, tokenRow.id, now);
          return oauthJson(c, { revoked: true });
        }
      }
      return oauthJson(c, { revoked: true });
    } catch (err) {
      if (err instanceof OAuthRouteError) {
        return oauthError(c, err.status as 400 | 401 | 415, err.error, err.description);
      }
      throw err;
    }
  });

  return routes;
}

