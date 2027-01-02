export const TOKEN_SCOPES = ['read', 'write', 'delete', 'admin'] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];

export const DEFAULT_TOKEN_SCOPES: readonly TokenScope[] = ['read', 'write'];

export const ALL_SCOPES: readonly TokenScope[] = TOKEN_SCOPES;

export function isTokenScope(value: unknown): value is TokenScope {
  return typeof value === 'string' && (TOKEN_SCOPES as readonly string[]).includes(value);
}

export function parseTokenScopes(raw: string | null | undefined): TokenScope[] {
  if (!raw) return [...DEFAULT_TOKEN_SCOPES];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_TOKEN_SCOPES];
    const scopes = parsed.filter(isTokenScope);
    return scopes.length > 0 ? Array.from(new Set(scopes)) : [...DEFAULT_TOKEN_SCOPES];
  } catch {
    return [...DEFAULT_TOKEN_SCOPES];
  }
}

export function serializeTokenScopes(scopes: readonly TokenScope[]): string {
  return JSON.stringify(Array.from(new Set(scopes)));
}

export function hasScope(scopes: readonly TokenScope[], required: TokenScope): boolean {
  return scopes.includes(required) || (required !== 'admin' && scopes.includes('admin'));
}

export type AuthInterface = 'session' | 'api-token' | 'legacy-api-key';

export interface AuthPrincipal {
  interface: AuthInterface;
  tokenId: string | null;
  tokenName: string | null;
  scopes: TokenScope[];
}

export function fullScopePrincipal(interfaceName: Exclude<AuthInterface, 'api-token'>): AuthPrincipal {
  return {
    interface: interfaceName,
    tokenId: null,
    tokenName: null,
    scopes: [...ALL_SCOPES],
  };
}

export function requiredScopeForRequest(method: string, path: string): TokenScope {
  const upper = method.toUpperCase();
  if (
    path.startsWith('/v1/admin') ||
    path.startsWith('/v1/auth/tokens') ||
    (path === '/v1/auth/me' && upper !== 'GET' && upper !== 'HEAD' && upper !== 'OPTIONS')
  ) {
    return 'admin';
  }
  if (upper === 'GET' || upper === 'HEAD' || upper === 'OPTIONS') return 'read';
  if (upper === 'DELETE') return 'delete';
  return 'write';
}

export const AUDIT_INTERFACES = ['api', 'mcp'] as const;
export type AuditInterface = (typeof AUDIT_INTERFACES)[number];

export interface AgentAuditRecord {
  id: string;
  userId: string;
  tokenId: string | null;
  tokenName: string | null;
  interface: AuditInterface;
  action: string;
  toolName: string | null;
  method: string | null;
  path: string | null;
  status: number;
  errorCode: string | null;
  durationMs: number | null;
  detail: Record<string, unknown>;
  createdAt: number;
}
