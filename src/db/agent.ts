import { parseTokenScopes, type AgentAuditRecord, type AuditInterface, type TokenScope } from '../domain/agent';

interface AgentAuditRow {
  id: string;
  user_id: string;
  token_id: string | null;
  token_name: string | null;
  interface: AuditInterface;
  action: string;
  tool_name: string | null;
  method: string | null;
  path: string | null;
  status: number;
  error_code: string | null;
  duration_ms: number | null;
  detail: string;
  created_at: number;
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

export function mapAgentAuditRow(row: AgentAuditRow): AgentAuditRecord {
  return {
    id: row.id,
    userId: row.user_id,
    tokenId: row.token_id,
    tokenName: row.token_name,
    interface: row.interface,
    action: row.action,
    toolName: row.tool_name,
    method: row.method,
    path: row.path,
    status: row.status,
    errorCode: row.error_code,
    durationMs: row.duration_ms,
    detail: parseDetail(row.detail),
    createdAt: row.created_at,
  };
}

export async function insertAgentAudit(
  db: D1Database,
  input: Omit<AgentAuditRecord, 'id'> & { id: string },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO agent_audit_logs
        (id, user_id, token_id, token_name, interface, action, tool_name, method, path, status, error_code, duration_ms, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      input.id,
      input.userId,
      input.tokenId,
      input.tokenName,
      input.interface,
      input.action,
      input.toolName,
      input.method,
      input.path,
      input.status,
      input.errorCode,
      input.durationMs,
      JSON.stringify(input.detail ?? {}),
      input.createdAt,
    )
    .run();
}

interface AgentConnectionRow {
  id: string;
  name: string;
  token_prefix: string;
  scopes: string;
  created_at: number;
  last_used_at: number | null;
  last_activity_at: number | null;
  mcp_calls: number;
  api_calls: number;
  last_tool: string | null;
  oauth_client_id: string | null;
  oauth_client_name: string | null;
  expires_at: number | null;
}

export interface AgentConnection {
  id: string;
  name: string;
  tokenPrefix: string;
  scopes: TokenScope[];
  createdAt: number;
  lastUsedAt: number | null;
  lastActivityAt: number | null;
  mcpCalls: number;
  apiCalls: number;
  lastTool: string | null;
  oauthClientId: string | null;
  oauthClientName: string | null;
  expiresAt: number | null;
}

export async function listAgentConnections(
  db: D1Database,
  options: { userId: string; limit: number; offset?: number },
): Promise<{
  items: AgentConnection[];
  total: number;
  connectedTokens: number;
  mcpTokens: number;
}> {
  const countRow = await db
    .prepare('SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN last_used_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS used FROM api_tokens WHERE user_id = ?')
    .bind(options.userId)
    .first<{ total: number; used: number }>();
  const mcpRow = await db
    .prepare(
      `SELECT COUNT(DISTINCT token_id) AS mcp_tokens
       FROM agent_audit_logs
       WHERE user_id = ? AND interface = 'mcp' AND token_id IS NOT NULL`,
    )
    .bind(options.userId)
    .first<{ mcp_tokens: number }>();
  const { results } = await db
    .prepare(
      `SELECT t.id, t.name, t.token_prefix, t.scopes, t.created_at, t.last_used_at,
              t.oauth_client_id, t.expires_at, c.name AS oauth_client_name,
              COALESCE(MAX(a.created_at), NULL) AS last_activity_at,
              COALESCE(SUM(CASE WHEN a.interface = 'mcp' THEN 1 ELSE 0 END), 0) AS mcp_calls,
              COALESCE(SUM(CASE WHEN a.interface = 'api' THEN 1 ELSE 0 END), 0) AS api_calls,
              (SELECT a2.tool_name FROM agent_audit_logs a2
               WHERE a2.token_id = t.id AND a2.action = 'mcp.tool_call' AND a2.tool_name IS NOT NULL
               ORDER BY a2.created_at DESC, a2.id DESC LIMIT 1) AS last_tool
       FROM api_tokens t
       LEFT JOIN oauth_clients c ON c.id = t.oauth_client_id
       LEFT JOIN agent_audit_logs a ON a.token_id = t.id
       WHERE t.user_id = ?
       GROUP BY t.id
       ORDER BY COALESCE(MAX(a.created_at), t.last_used_at, t.created_at) DESC, t.id DESC
       LIMIT ? OFFSET ?`,
    )
    .bind(options.userId, options.limit, options.offset ?? 0)
    .all<AgentConnectionRow>();
  return {
    items: (results ?? []).map((row) => ({
      id: row.id,
      name: row.name,
      tokenPrefix: row.token_prefix,
      scopes: parseTokenScopes(row.scopes),
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at,
      lastActivityAt: row.last_activity_at,
      mcpCalls: row.mcp_calls,
      apiCalls: row.api_calls,
      lastTool: row.last_tool,
      oauthClientId: row.oauth_client_id,
      oauthClientName: row.oauth_client_name,
      expiresAt: row.expires_at,
    })),
    total: countRow?.total ?? 0,
    connectedTokens: countRow?.used ?? 0,
    mcpTokens: mcpRow?.mcp_tokens ?? 0,
  };
}

export interface AgentAuditListOptions {
  userId: string;
  interfaceFilter?: AuditInterface;
  limit: number;
  offset?: number;
}

export async function listAgentAudit(
  db: D1Database,
  options: AgentAuditListOptions,
): Promise<{ items: AgentAuditRecord[]; total: number }> {
  const conditions = ['user_id = ?'];
  const bindings: unknown[] = [options.userId];
  if (options.interfaceFilter) {
    conditions.push('interface = ?');
    bindings.push(options.interfaceFilter);
  }
  const where = conditions.join(' AND ');
  const countRow = await db
    .prepare(`SELECT COUNT(*) AS total FROM agent_audit_logs WHERE ${where}`)
    .bind(...bindings)
    .first<{ total: number }>();
  const { results } = await db
    .prepare(
      `SELECT * FROM agent_audit_logs
       WHERE ${where}
       ORDER BY created_at DESC, id DESC
       LIMIT ? OFFSET ?`,
    )
    .bind(...bindings, options.limit, options.offset ?? 0)
    .all<AgentAuditRow>();
  return {
    items: (results ?? []).map(mapAgentAuditRow),
    total: countRow?.total ?? 0,
  };
}
