import { Hono } from 'hono';
import type { AppDependencies } from '../deps';
import { authenticateRequest } from '../http/auth';
import { ApiError } from '../http/errors';
import type { AppContext } from '../http/types';
import { createOutlayMcpHandler } from '../mcp/server';

export function createMcpRoutes(deps: AppDependencies = {}): Hono<AppContext> {
  const routes = new Hono<AppContext>();

  /** MCP Streamable HTTP endpoint (stateless). */
  routes.all('/', async (c) => {
    const now = deps.now ? deps.now() : Date.now();
    const { user, auth } = await authenticateRequest(c, now);
    if (auth.interface === 'api-token' && auth.scopes.length === 0) {
      throw new ApiError(403, 'insufficient_scope', 'This API token has no scopes');
    }
    // Hono's context exposes the same runtime execution context with an older type shape.
    const executionCtx = c.executionCtx as ExecutionContext;
    const handler = createOutlayMcpHandler({
      user,
      auth,
      env: c.env,
      executionCtx,
      origin: new URL(c.req.url).origin,
      deps,
    });
    return handler(c.req.raw);
  });

  return routes;
}
