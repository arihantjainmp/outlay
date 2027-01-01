/** Scopes available to OAuth clients. Manual API tokens may still use admin. */
export const OAUTH_SCOPES = ['read', 'write', 'delete'] as const;
export type OAuthScope = (typeof OAUTH_SCOPES)[number];

export const DEFAULT_OAUTH_SCOPES: readonly OAuthScope[] = ['read', 'write'];

export const OAUTH_ACCESS_TOKEN_TTL_MS = 60 * 60 * 1000;
export const OAUTH_REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const OAUTH_AUTHORIZATION_CODE_TTL_MS = 5 * 60 * 1000;
export const OAUTH_CONSENT_REQUEST_TTL_MS = 10 * 60 * 1000;

export const OAUTH_CLIENT_AUTH_METHODS = ['none', 'client_secret_basic', 'client_secret_post'] as const;
export type OAuthClientAuthMethod = (typeof OAUTH_CLIENT_AUTH_METHODS)[number];

export const OAUTH_SCOPE_DESCRIPTIONS: Record<OAuthScope, string> = {
  read: 'Read transactions, messages, categories, budgets, reports, and overview data.',
  write: 'Create and update transactions, categories, budgets, messages, and recurring templates.',
  delete: 'Delete transactions, categories, budgets, FX rates, recurring templates, and messages.',
};

export function isOAuthScope(value: unknown): value is OAuthScope {
  return typeof value === 'string' && (OAUTH_SCOPES as readonly string[]).includes(value);
}

/**
 * Parses a space-delimited OAuth scope string. Returns null when any requested
 * scope is unsupported. Empty/omitted scope falls back to the default scopes.
 */
export function parseOAuthScopes(
  raw: string | null | undefined,
  fallback: readonly OAuthScope[] = DEFAULT_OAUTH_SCOPES,
): OAuthScope[] | null {
  if (raw === null || raw === undefined || raw.trim() === '') return [...fallback];
  const scopes: OAuthScope[] = [];
  for (const value of raw.trim().split(/\s+/)) {
    if (!isOAuthScope(value)) return null;
    if (!scopes.includes(value)) scopes.push(value);
  }
  return scopes.length > 0 ? scopes : [...fallback];
}

export function serializeOAuthScopes(scopes: readonly OAuthScope[]): string {
  return JSON.stringify(Array.from(new Set(scopes)));
}

export function parseStoredOAuthScopes(raw: string): OAuthScope[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return Array.from(new Set(parsed.filter(isOAuthScope)));
  } catch {
    return [];
  }
}

export function scopeString(scopes: readonly OAuthScope[]): string {
  return scopes.join(' ');
}

export function isScopeSubset(requested: readonly OAuthScope[], allowed: readonly OAuthScope[]): boolean {
  return requested.every((scope) => allowed.includes(scope));
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

export async function pkceChallengeS256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64UrlEncode(new Uint8Array(digest));
}

export function isValidPkceVerifier(verifier: string): boolean {
  return /^[A-Za-z0-9\-._~]{43,128}$/.test(verifier);
}

export function isValidPkceChallenge(challenge: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(challenge);
}

export function constantTimeStringEqual(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  let diff = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  }
  return diff === 0;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function normalizedHost(hostname: string): string {
  const host = hostname.toLowerCase();
  return host === '[::1]' ? '::1' : host;
}

export function isLoopbackHostname(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(normalizedHost(hostname));
}

/** Validates an OAuth redirect URI. Only HTTPS and RFC 8252 loopback HTTP are allowed. */
export function validateRedirectUri(raw: string): string | null {
  if (!raw || raw.length > 2048) return 'redirect_uri must be between 1 and 2048 characters';
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'redirect_uri must be a valid absolute URI';
  }
  if (url.username || url.password) return 'redirect_uri must not contain userinfo';
  if (url.hash) return 'redirect_uri must not contain a fragment';
  if (url.protocol === 'https:') {
    if (!url.hostname) return 'redirect_uri must include a hostname';
    return null;
  }
  if (url.protocol === 'http:') {
    if (!isLoopbackHostname(url.hostname)) {
      return 'http redirect_uri is only allowed for loopback hosts (localhost, 127.0.0.1, ::1)';
    }
    return null;
  }
  return 'redirect_uri must use https, or http for loopback hosts';
}

export function isLoopbackRedirectUri(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' && isLoopbackHostname(url.hostname);
  } catch {
    return false;
  }
}

export function isLoopbackOnlyRedirectUris(uris: readonly string[]): boolean {
  return uris.length > 0 && uris.every((uri) => isLoopbackRedirectUri(uri));
}

/**
 * Matches a requested redirect URI against a registered one. Exact string
 * equality is preferred; for loopback redirects RFC 8252 / Claude Code allow
 * the port to vary.
 */
export function redirectUrisMatch(registered: string, requested: string): boolean {
  if (registered === requested) return true;
  let registeredUrl: URL;
  let requestedUrl: URL;
  try {
    registeredUrl = new URL(registered);
    requestedUrl = new URL(requested);
  } catch {
    return false;
  }
  if (registeredUrl.protocol !== requestedUrl.protocol) return false;
  if (!isLoopbackRedirectUri(registered) || !isLoopbackRedirectUri(requested)) return false;
  return (
    normalizedHost(registeredUrl.hostname) === normalizedHost(requestedUrl.hostname) &&
    registeredUrl.pathname === requestedUrl.pathname &&
    registeredUrl.search === requestedUrl.search
  );
}

export function findMatchingRedirectUri(
  registered: readonly string[],
  requested: string,
): string | null {
  for (const candidate of registered) {
    if (redirectUrisMatch(candidate, requested)) return candidate;
  }
  return null;
}

export function mcpResource(origin: string): string {
  return `${origin}/mcp`;
}

export function isValidResource(resource: string, origin: string): boolean {
  return resource === mcpResource(origin);
}

/** Validates a loopback or HTTPS client metadata URL (client_uri/logo_uri). */
export function validateMetadataUri(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && Boolean(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
}
