import type { Context } from 'hono';
import type { AppContext } from './types';
import { ensureLegacyUser, findApiTokenAuth, findSessionUser } from '../db/users';
import { hashToken } from '../domain/auth';
import {
  fullScopePrincipal,
  hasScope,
  requiredScopeForRequest,
  type AuthPrincipal,
} from '../domain/agent';
import type { UserRecord } from '../domain/tracker';
import { ApiError } from './errors';

/**
 * Compares API keys in constant time by hashing both to a fixed length first,
 * so differing input lengths do not leak through timing.
 */
export async function apiKeysMatch(provided: string, expected: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [providedDigest, expectedDigest] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(provided)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ]);
  const a = new Uint8Array(providedDigest);
  const b = new Uint8Array(expectedDigest);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export interface AuthenticatedPrincipal {
  user: UserRecord;
  auth: AuthPrincipal;
}

function cookieSessionToken(c: Context<AppContext>): string | null {
  const header = c.req.header('cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name !== 'outlay_session') continue;
    const value = rest.join('=').trim();
    if (!value) return null;
    try {
      return decodeURIComponent(value);
    } catch {
      return null;
    }
  }
  return null;
}

function bearerSessionToken(c: Context<AppContext>): string | null {
  const authorization = c.req.header('authorization');
  if (authorization && authorization.slice(0, 7).toLowerCase() === 'bearer ') {
    const token = authorization.slice(7).trim();
    if (token) return token;
  }
  return null;
}

/** Returns the logged-in session user only (not API tokens or legacy keys). */
export async function getOptionalSessionUser(
  c: Context<AppContext>,
  now: number,
): Promise<UserRecord | null> {
  const token = cookieSessionToken(c) ?? bearerSessionToken(c);
  if (!token) return null;
  const tokenHash = await hashToken(token);
  return findSessionUser(c.env.DB, tokenHash, now);
}

function bearerToken(c: Context<AppContext>): string | null {
  const authorization = c.req.header('authorization');
  if (authorization && authorization.slice(0, 7).toLowerCase() === 'bearer ') {
    const token = authorization.slice(7).trim();
    return token || null;
  }
  const header = c.req.header('x-api-key');
  if (header && header.trim()) return header.trim();
  return null;
}

/** Resolves the caller from session cookie/token, scoped API token, or legacy API key. */
export async function authenticateRequest(
  c: Context<AppContext>,
  now: number,
): Promise<AuthenticatedPrincipal> {
  const token = bearerToken(c) ?? c.req.header('cookie')?.match(/(?:^|;\s*)outlay_session=([^;]+)/)?.[1] ?? null;
  if (token) {
    const tokenHash = await hashToken(decodeURIComponent(token));
    const sessionUser = await findSessionUser(c.env.DB, tokenHash, now);
    if (sessionUser) {
      return { user: sessionUser, auth: fullScopePrincipal('session') };
    }
    const apiToken = await findApiTokenAuth(c.env.DB, tokenHash, now);
    if (apiToken) {
      return {
        user: apiToken.user,
        auth: {
          interface: 'api-token',
          tokenId: apiToken.tokenId,
          tokenName: apiToken.tokenName,
          scopes: apiToken.scopes,
        },
      };
    }
    const expected = c.env.API_KEY?.trim();
    if (expected && (await apiKeysMatch(token, expected))) {
      const legacy = await ensureLegacyUser(c.env.DB, now);
      if (legacy.disabledAt !== null) {
        throw new ApiError(403, 'account_disabled', 'This account has been disabled');
      }
      return { user: legacy, auth: fullScopePrincipal('legacy-api-key') };
    }
  }
  throw new ApiError(401, 'unauthorized', 'Authentication required');
}

export function enforceApiScope(c: Context<AppContext>, path: string): void {
  const auth = c.get('auth');
  if (auth.interface !== 'api-token') return;
  const required = requiredScopeForRequest(c.req.method, path);
  if (!hasScope(auth.scopes, required)) {
    throw new ApiError(
      403,
      'insufficient_scope',
      `This API token is missing the "${required}" scope`,
      { requiredScope: required, grantedScopes: auth.scopes },
    );
  }
}
