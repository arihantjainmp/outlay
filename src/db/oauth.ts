import {
  parseStoredOAuthScopes,
  serializeOAuthScopes,
  type OAuthClientAuthMethod,
  type OAuthScope,
} from '../domain/oauth';

export interface OAuthClientRecord {
  id: string;
  name: string;
  redirectUris: string[];
  grantTypes: string[];
  responseTypes: string[];
  tokenEndpointAuthMethod: OAuthClientAuthMethod;
  clientSecretHash: string | null;
  clientUri: string | null;
  logoUri: string | null;
  scope: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface OAuthAuthorizationRequestRecord {
  id: string;
  userId: string;
  clientId: string;
  redirectUri: string;
  scopes: OAuthScope[];
  state: string | null;
  codeChallenge: string;
  codeChallengeMethod: string;
  resource: string;
  expiresAt: number;
  consumedAt: number | null;
  createdAt: number;
}

export interface OAuthAuthorizationCodeRecord {
  codeHash: string;
  userId: string;
  clientId: string;
  redirectUri: string;
  scopes: OAuthScope[];
  codeChallenge: string;
  codeChallengeMethod: string;
  resource: string;
  expiresAt: number;
  consumedAt: number | null;
  createdAt: number;
}

export interface OAuthGrantRecord {
  id: string;
  userId: string;
  clientId: string;
  scopes: OAuthScope[];
  resource: string;
  createdAt: number;
  revokedAt: number | null;
}

export interface OAuthRefreshTokenRecord {
  tokenHash: string;
  grantId: string;
  expiresAt: number;
  createdAt: number;
  rotatedAt: number | null;
  revokedAt: number | null;
  grant: OAuthGrantRecord;
}

interface OAuthClientRow {
  id: string;
  name: string;
  redirect_uris: string;
  grant_types: string;
  response_types: string;
  token_endpoint_auth_method: OAuthClientAuthMethod;
  client_secret_hash: string | null;
  client_uri: string | null;
  logo_uri: string | null;
  scope: string | null;
  created_at: number;
  updated_at: number;
}

interface OAuthAuthorizationRequestRow {
  id: string;
  user_id: string;
  client_id: string;
  redirect_uri: string;
  scopes: string;
  state: string | null;
  code_challenge: string;
  code_challenge_method: string;
  resource: string;
  expires_at: number;
  consumed_at: number | null;
  created_at: number;
}

interface OAuthAuthorizationCodeRow {
  code_hash: string;
  user_id: string;
  client_id: string;
  redirect_uri: string;
  scopes: string;
  code_challenge: string;
  code_challenge_method: string;
  resource: string;
  expires_at: number;
  consumed_at: number | null;
  created_at: number;
}

interface OAuthGrantRow {
  id: string;
  user_id: string;
  client_id: string;
  scopes: string;
  resource: string;
  created_at: number;
  revoked_at: number | null;
}

interface OAuthRefreshTokenRow {
  token_hash: string;
  grant_id: string;
  expires_at: number;
  created_at: number;
  rotated_at: number | null;
  revoked_at: number | null;
  g_id?: string;
  g_user_id?: string;
  g_client_id?: string;
  g_scopes?: string;
  g_resource?: string;
  g_created_at?: number;
  g_revoked_at?: number | null;
}

function parseStringArray(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string') : [];
  } catch {
    return [];
  }
}

function mapClientRow(row: OAuthClientRow): OAuthClientRecord {
  return {
    id: row.id,
    name: row.name,
    redirectUris: parseStringArray(row.redirect_uris),
    grantTypes: parseStringArray(row.grant_types),
    responseTypes: parseStringArray(row.response_types),
    tokenEndpointAuthMethod: row.token_endpoint_auth_method,
    clientSecretHash: row.client_secret_hash,
    clientUri: row.client_uri,
    logoUri: row.logo_uri,
    scope: row.scope,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapAuthorizationRequestRow(row: OAuthAuthorizationRequestRow): OAuthAuthorizationRequestRecord {
  return {
    id: row.id,
    userId: row.user_id,
    clientId: row.client_id,
    redirectUri: row.redirect_uri,
    scopes: parseStoredOAuthScopes(row.scopes),
    state: row.state,
    codeChallenge: row.code_challenge,
    codeChallengeMethod: row.code_challenge_method,
    resource: row.resource,
    expiresAt: row.expires_at,
    consumedAt: row.consumed_at,
    createdAt: row.created_at,
  };
}

function mapAuthorizationCodeRow(row: OAuthAuthorizationCodeRow): OAuthAuthorizationCodeRecord {
  return {
    codeHash: row.code_hash,
    userId: row.user_id,
    clientId: row.client_id,
    redirectUri: row.redirect_uri,
    scopes: parseStoredOAuthScopes(row.scopes),
    codeChallenge: row.code_challenge,
    codeChallengeMethod: row.code_challenge_method,
    resource: row.resource,
    expiresAt: row.expires_at,
    consumedAt: row.consumed_at,
    createdAt: row.created_at,
  };
}

function mapGrantRow(row: OAuthGrantRow): OAuthGrantRecord {
  return {
    id: row.id,
    userId: row.user_id,
    clientId: row.client_id,
    scopes: parseStoredOAuthScopes(row.scopes),
    resource: row.resource,
    createdAt: row.created_at,
    revokedAt: row.revoked_at,
  };
}

function mapRefreshTokenRow(row: OAuthRefreshTokenRow): OAuthRefreshTokenRecord {
  return {
    tokenHash: row.token_hash,
    grantId: row.grant_id,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    rotatedAt: row.rotated_at,
    revokedAt: row.revoked_at,
    grant: {
      id: row.g_id ?? row.grant_id,
      userId: row.g_user_id ?? '',
      clientId: row.g_client_id ?? '',
      scopes: parseStoredOAuthScopes(row.g_scopes ?? '[]'),
      resource: row.g_resource ?? '',
      createdAt: row.g_created_at ?? 0,
      revokedAt: row.g_revoked_at ?? null,
    },
  };
}

export async function createOAuthClient(
  db: D1Database,
  input: {
    id: string;
    name: string;
    redirectUris: string[];
    grantTypes: string[];
    responseTypes: string[];
    tokenEndpointAuthMethod: OAuthClientAuthMethod;
    clientSecretHash: string | null;
    clientUri: string | null;
    logoUri: string | null;
    scope: string | null;
    now: number;
  },
): Promise<OAuthClientRecord> {
  await db
    .prepare(
      `INSERT INTO oauth_clients
        (id, name, redirect_uris, grant_types, response_types, token_endpoint_auth_method,
         client_secret_hash, client_uri, logo_uri, scope, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      input.id,
      input.name,
      JSON.stringify(input.redirectUris),
      JSON.stringify(input.grantTypes),
      JSON.stringify(input.responseTypes),
      input.tokenEndpointAuthMethod,
      input.clientSecretHash,
      input.clientUri,
      input.logoUri,
      input.scope,
      input.now,
      input.now,
    )
    .run();
  const client = await findOAuthClient(db, input.id);
  if (!client) throw new Error('OAuth client was not created');
  return client;
}

export async function findOAuthClient(db: D1Database, id: string): Promise<OAuthClientRecord | null> {
  const row = await db.prepare('SELECT * FROM oauth_clients WHERE id = ?').bind(id).first<OAuthClientRow>();
  return row ? mapClientRow(row) : null;
}

export async function createAuthorizationRequest(
  db: D1Database,
  input: {
    id: string;
    userId: string;
    clientId: string;
    redirectUri: string;
    scopes: readonly OAuthScope[];
    state: string | null;
    codeChallenge: string;
    codeChallengeMethod: string;
    resource: string;
    expiresAt: number;
    now: number;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO oauth_authorization_requests
        (id, user_id, client_id, redirect_uri, scopes, state, code_challenge, code_challenge_method,
         resource, expires_at, consumed_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
    )
    .bind(
      input.id,
      input.userId,
      input.clientId,
      input.redirectUri,
      serializeOAuthScopes(input.scopes),
      input.state,
      input.codeChallenge,
      input.codeChallengeMethod,
      input.resource,
      input.expiresAt,
      input.now,
    )
    .run();
}

export async function findAuthorizationRequest(
  db: D1Database,
  id: string,
): Promise<OAuthAuthorizationRequestRecord | null> {
  const row = await db
    .prepare('SELECT * FROM oauth_authorization_requests WHERE id = ?')
    .bind(id)
    .first<OAuthAuthorizationRequestRow>();
  return row ? mapAuthorizationRequestRow(row) : null;
}

export async function consumeAuthorizationRequest(
  db: D1Database,
  id: string,
  now: number,
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE oauth_authorization_requests SET consumed_at = ?
       WHERE id = ? AND consumed_at IS NULL AND expires_at > ?`,
    )
    .bind(now, id, now)
    .run();
  return result.meta.changes > 0;
}

export async function createAuthorizationCode(
  db: D1Database,
  input: {
    codeHash: string;
    userId: string;
    clientId: string;
    redirectUri: string;
    scopes: readonly OAuthScope[];
    codeChallenge: string;
    codeChallengeMethod: string;
    resource: string;
    expiresAt: number;
    now: number;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO oauth_authorization_codes
        (code_hash, user_id, client_id, redirect_uri, scopes, code_challenge, code_challenge_method,
         resource, expires_at, consumed_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
    )
    .bind(
      input.codeHash,
      input.userId,
      input.clientId,
      input.redirectUri,
      serializeOAuthScopes(input.scopes),
      input.codeChallenge,
      input.codeChallengeMethod,
      input.resource,
      input.expiresAt,
      input.now,
    )
    .run();
}

export async function findAuthorizationCode(
  db: D1Database,
  codeHash: string,
): Promise<OAuthAuthorizationCodeRecord | null> {
  const row = await db
    .prepare('SELECT * FROM oauth_authorization_codes WHERE code_hash = ?')
    .bind(codeHash)
    .first<OAuthAuthorizationCodeRow>();
  return row ? mapAuthorizationCodeRow(row) : null;
}

export async function consumeAuthorizationCode(
  db: D1Database,
  codeHash: string,
  now: number,
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE oauth_authorization_codes SET consumed_at = ?
       WHERE code_hash = ? AND consumed_at IS NULL AND expires_at > ?`,
    )
    .bind(now, codeHash, now)
    .run();
  return result.meta.changes > 0;
}

export async function createOAuthGrantWithTokens(
  db: D1Database,
  input: {
    grantId: string;
    userId: string;
    clientId: string;
    clientName: string;
    scopes: readonly OAuthScope[];
    resource: string;
    accessTokenHash: string;
    accessTokenPrefix: string;
    accessExpiresAt: number;
    refreshTokenHash: string;
    refreshExpiresAt: number;
    now: number;
  },
): Promise<void> {
  const scopes = serializeOAuthScopes(input.scopes);
  const tokenName = `${input.clientName} (OAuth)`.slice(0, 120);
  await db.batch([
    db
      .prepare(
        `INSERT INTO oauth_grants (id, user_id, client_id, scopes, resource, created_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL)`,
      )
      .bind(input.grantId, input.userId, input.clientId, scopes, input.resource, input.now),
    db
      .prepare(
        `INSERT INTO api_tokens
          (id, user_id, name, token_prefix, token_hash, scopes, last_used_at, created_at, oauth_client_id, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
      )
      .bind(
        input.grantId,
        input.userId,
        tokenName,
        input.accessTokenPrefix,
        input.accessTokenHash,
        scopes,
        input.now,
        input.clientId,
        input.accessExpiresAt,
      ),
    db
      .prepare(
        `INSERT INTO oauth_refresh_tokens
          (token_hash, grant_id, expires_at, created_at, rotated_at, revoked_at)
         VALUES (?, ?, ?, ?, NULL, NULL)`,
      )
      .bind(input.refreshTokenHash, input.grantId, input.refreshExpiresAt, input.now),
  ]);
}

export async function findOAuthRefreshToken(
  db: D1Database,
  tokenHash: string,
): Promise<OAuthRefreshTokenRecord | null> {
  const row = await db
    .prepare(
       `SELECT r.*, g.id AS g_id, g.user_id AS g_user_id, g.client_id AS g_client_id,
              g.scopes AS g_scopes, g.resource AS g_resource, g.created_at AS g_created_at,
              g.revoked_at AS g_revoked_at
       FROM oauth_refresh_tokens r
       JOIN oauth_grants g ON g.id = r.grant_id
       JOIN users u ON u.id = g.user_id
       WHERE r.token_hash = ? AND u.disabled_at IS NULL`,
    )
    .bind(tokenHash)
    .first<OAuthRefreshTokenRow>();
  return row ? mapRefreshTokenRow(row) : null;
}

/**
 * Rotates a refresh token. Marks the old refresh token rotated first so a
 * concurrent replay cannot also rotate, then updates the access token and
 * inserts the replacement refresh token.
 */
export async function rotateOAuthRefreshToken(
  db: D1Database,
  input: {
    oldTokenHash: string;
    grantId: string;
    scopes: readonly OAuthScope[];
    newAccessTokenHash: string;
    newAccessTokenPrefix: string;
    accessExpiresAt: number;
    newRefreshTokenHash: string;
    refreshExpiresAt: number;
    now: number;
  },
): Promise<boolean> {
  const marked = await db
    .prepare(
      `UPDATE oauth_refresh_tokens SET rotated_at = ?
       WHERE token_hash = ? AND grant_id = ? AND rotated_at IS NULL AND revoked_at IS NULL AND expires_at > ?`,
    )
    .bind(input.now, input.oldTokenHash, input.grantId, input.now)
    .run();
  if (marked.meta.changes === 0) return false;
  const scopes = serializeOAuthScopes(input.scopes);
  const results = await db.batch([
    db
      .prepare(
        `UPDATE api_tokens
         SET token_prefix = ?, token_hash = ?, scopes = ?, expires_at = ?
         WHERE id = ? AND oauth_client_id IS NOT NULL`,
      )
      .bind(
        input.newAccessTokenPrefix,
        input.newAccessTokenHash,
        scopes,
        input.accessExpiresAt,
        input.grantId,
      ),
    db
      .prepare('UPDATE oauth_grants SET scopes = ? WHERE id = ?')
      .bind(scopes, input.grantId),
    db
      .prepare(
        `INSERT INTO oauth_refresh_tokens
          (token_hash, grant_id, expires_at, created_at, rotated_at, revoked_at)
         VALUES (?, ?, ?, ?, NULL, NULL)`,
      )
      .bind(input.newRefreshTokenHash, input.grantId, input.refreshExpiresAt, input.now),
  ]);
  if ((results[0]?.meta.changes ?? 0) === 0) {
    await revokeOAuthGrant(db, input.grantId, input.now);
    return false;
  }
  return true;
}

export async function revokeOAuthGrant(
  db: D1Database,
  grantId: string,
  now: number,
): Promise<void> {
  await db.batch([
    db.prepare('UPDATE oauth_grants SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?').bind(now, grantId),
    db.prepare('DELETE FROM api_tokens WHERE id = ? AND oauth_client_id IS NOT NULL').bind(grantId),
    db
      .prepare('UPDATE oauth_refresh_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE grant_id = ?')
      .bind(now, grantId),
  ]);
}

export async function findOAuthGrant(db: D1Database, grantId: string): Promise<OAuthGrantRecord | null> {
  const row = await db.prepare('SELECT * FROM oauth_grants WHERE id = ?').bind(grantId).first<OAuthGrantRow>();
  return row ? mapGrantRow(row) : null;
}
