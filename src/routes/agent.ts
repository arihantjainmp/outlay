import { Hono } from 'hono';
import { z } from 'zod';
import { listAgentAudit, listAgentConnections } from '../db/agent';
import type { AppDependencies } from '../deps';
import { AUDIT_INTERFACES, type AgentAuditRecord, type AuditInterface } from '../domain/agent';
import type { AppContext } from '../http/types';
import { parseQuery } from '../http/validation';

const activityQuerySchema = z.strictObject({
  interface: z.enum(AUDIT_INTERFACES).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  page: z.coerce.number().int().min(1).optional(),
});

function serializeAudit(record: AgentAuditRecord) {
  return {
    id: record.id,
    interface: record.interface,
    action: record.action,
    toolName: record.toolName,
    method: record.method,
    path: record.path,
    status: record.status,
    errorCode: record.errorCode,
    durationMs: record.durationMs,
    tokenId: record.tokenId,
    tokenName: record.tokenName,
    detail: record.detail,
    createdAt: new Date(record.createdAt).toISOString(),
  };
}

export function createAgentRoutes(deps: AppDependencies = {}): Hono<AppContext> {
  const routes = new Hono<AppContext>();
  const clock = () => (deps.now ? deps.now() : Date.now());

  /** GET /v1/agent/connections — scoped tokens/agents with usage and activity summary. */
  routes.get('/connections', async (c) => {
    const query = parseQuery(
      c,
      z.strictObject({
        limit: z.coerce.number().int().min(1).max(100).optional(),
        page: z.coerce.number().int().min(1).optional(),
      }),
    );
    const limit = query.limit ?? 25;
    const page = query.page ?? 1;
    const now = clock();
    const result = await listAgentConnections(c.env.DB, {
      userId: c.get('userId'),
      limit,
      offset: (page - 1) * limit,
    });
    const totalPages = Math.ceil(result.total / limit);
    return c.json({
      data: result.items.map((item) => ({
        id: item.id,
        name: item.name,
        tokenPrefix: item.tokenPrefix,
        scopes: item.scopes,
        status:
          item.lastUsedAt === null
            ? 'ready'
            : now - item.lastUsedAt <= 30 * 24 * 60 * 60 * 1000
              ? 'connected'
              : 'idle',
        createdAt: new Date(item.createdAt).toISOString(),
        lastUsedAt: item.lastUsedAt === null ? null : new Date(item.lastUsedAt).toISOString(),
        lastActivityAt: item.lastActivityAt === null ? null : new Date(item.lastActivityAt).toISOString(),
        mcpCalls: item.mcpCalls,
        apiCalls: item.apiCalls,
        lastTool: item.lastTool,
        oauthClientId: item.oauthClientId,
        oauthClientName: item.oauthClientName,
        expiresAt: item.expiresAt === null ? null : new Date(item.expiresAt).toISOString(),
      })),
      pagination: {
        page,
        limit,
        total: result.total,
        totalPages,
        hasNext: page < totalPages,
        hasPrevious: page > 1,
      },
      meta: {
        connectedTokens: result.connectedTokens,
        mcpTokens: result.mcpTokens,
      },
    });
  });

  /** GET /v1/agent/activity — recent API/MCP agent activity for the caller, paginated. */
  routes.get('/activity', async (c) => {
    const query = parseQuery(c, activityQuerySchema);
    const limit = query.limit ?? 25;
    const page = query.page ?? 1;
    const result = await listAgentAudit(c.env.DB, {
      userId: c.get('userId'),
      interfaceFilter: query.interface as AuditInterface | undefined,
      limit,
      offset: (page - 1) * limit,
    });
    const totalPages = Math.ceil(result.total / limit);
    return c.json({
      data: result.items.map(serializeAudit),
      pagination: {
        page,
        limit,
        total: result.total,
        totalPages,
        hasNext: page < totalPages,
        hasPrevious: page > 1,
      },
    });
  });

  return routes;
}
