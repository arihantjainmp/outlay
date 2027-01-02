import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AppDependencies } from './deps';
import { authenticateRequest, enforceApiScope } from './http/auth';
import { ApiError, errorBody } from './http/errors';
import type { AppContext } from './http/types';
import { createAdminRoutes } from './routes/admin';
import { createAgentRoutes } from './routes/agent';
import { createAuthRoutes } from './routes/auth';
import { createBudgetRoutes } from './routes/budgets';
import { createCategoryRoutes } from './routes/categories';
import { createFxRoutes } from './routes/fx';
import { createMcpRoutes } from './routes/mcp';
import { createMessageRoutes } from './routes/messages';
import { createMetaRoutes } from './routes/meta';
import { createOverviewRoutes } from './routes/overview';
import { createOAuthMetadataRoutes, createOAuthRoutes } from './routes/oauth';
import { createRecurringRoutes } from './routes/recurring';
import { createReportRoutes } from './routes/reports';
import { createSearchRoutes } from './routes/search';
import { createTransactionRoutes } from './routes/transactions';
import { DEFAULT_OAUTH_SCOPES, scopeString } from './domain/oauth';
import { openApiDocument } from './openapi';
import { recordAgentAudit } from './services/agent-audit';

export function createApp(deps: AppDependencies = {}): Hono<AppContext> {
  const app = new Hono<AppContext>();

  // Request id and structured request logging.
  app.use('*', async (c, next) => {
    const incoming = c.req.header('x-request-id');
    const requestId = incoming && incoming.trim() ? incoming.trim().slice(0, 100) : crypto.randomUUID();
    c.set('requestId', requestId);
    c.header('x-request-id', requestId);
    const startedAt = performance.now();
    let thrown: unknown;
    try {
      await next();
    } catch (err) {
      thrown = err;
      throw err;
    } finally {
      const status =
        thrown === undefined
          ? c.res.status
          : thrown instanceof ApiError
            ? thrown.status
            : thrown instanceof HTTPException
              ? thrown.status
              : 500;
      console.log(
        JSON.stringify({
          event: 'http.request',
          requestId,
          method: c.req.method,
          path: new URL(c.req.url).pathname,
          status,
          durationMs: Math.round(performance.now() - startedAt),
        }),
      );
    }
  });

  // Multi-user auth for /v1/*: session cookie, session Bearer token, scoped API
  // token, or the legacy single-owner API_KEY (mapped to a local owner account).
  app.use('/v1/*', async (c, next) => {
    const path = new URL(c.req.url).pathname;
    if (
      path === '/v1/auth/register' ||
      path === '/v1/auth/login' ||
      path === '/v1/auth/logout' ||
      path === '/v1/auth/config'
    ) {
      return next();
    }
    const now = deps.now ? deps.now() : Date.now();
    const { user, auth } = await authenticateRequest(c, now);
    c.set('userId', user.id);
    c.set('user', user);
    c.set('auth', auth);

    const startedAt = performance.now();
    let thrown: unknown;
    try {
      enforceApiScope(c, path);
      await next();
    } catch (err) {
      thrown = err;
      throw err;
    } finally {
      if (auth.interface === 'api-token' && !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
        const status =
          thrown === undefined
            ? c.res.status
            : thrown instanceof ApiError
              ? thrown.status
              : thrown instanceof HTTPException
                ? thrown.status
                : 500;
        await recordAgentAudit(c.env.DB, {
          userId: user.id,
          tokenId: auth.tokenId,
          tokenName: auth.tokenName,
          interface: 'api',
          action: 'api.request',
          method: c.req.method,
          path,
          status,
          errorCode: thrown instanceof ApiError ? thrown.code : null,
          durationMs: Math.round(performance.now() - startedAt),
        });
      }
    }
  });

  app.get('/healthz', async (c) => {
    await c.env.DB.prepare('SELECT 1').first();
    return c.json({ data: { status: 'ok', service: 'outlay', time: new Date().toISOString() } });
  });

  app.get('/openapi.json', (c) => c.json(openApiDocument));

  app.route('/.well-known', createOAuthMetadataRoutes(deps));
  app.route('/oauth', createOAuthRoutes(deps));

  app.route('/v1/auth', createAuthRoutes(deps));
  app.route('/v1/admin', createAdminRoutes(deps));
  app.route('/v1/categories', createCategoryRoutes(deps));
  app.route('/v1/budgets', createBudgetRoutes(deps));
  app.route('/v1/fx-rates', createFxRoutes(deps));
  app.route('/v1/recurring', createRecurringRoutes(deps));
  app.route('/v1/reports', createReportRoutes(deps));
  app.route('/v1/messages', createMessageRoutes(deps));
  app.route('/v1/transactions', createTransactionRoutes(deps));
  app.route('/v1/overview', createOverviewRoutes(deps));
  app.route('/v1/meta', createMetaRoutes(deps));
  app.route('/v1/search', createSearchRoutes(deps));
  app.route('/v1/agent', createAgentRoutes(deps));
  app.route('/mcp', createMcpRoutes(deps));

  app.notFound((c) =>
    c.json(
      errorBody('not_found', `No route matches ${c.req.method} ${new URL(c.req.url).pathname}`),
      404,
    ),
  );

  app.onError((err, c) => {
    if (err instanceof ApiError) {
      const response = c.json(errorBody(err.code, err.message, err.details), err.status as ContentfulStatusCode);
      if (err.status === 401 && new URL(c.req.url).pathname === '/mcp') {
        const origin = new URL(c.req.url).origin;
        response.headers.set(
          'WWW-Authenticate',
          `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="${scopeString(DEFAULT_OAUTH_SCOPES)}"`,
        );
      }
      return response;
    }
    if (err instanceof HTTPException) {
      return c.json(errorBody('http_error', err.message || 'HTTP error'), err.status as ContentfulStatusCode);
    }
    console.error(
      JSON.stringify({
        event: 'http.error',
        requestId: c.get('requestId'),
        method: c.req.method,
        path: new URL(c.req.url).pathname,
        error: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack : undefined,
      }),
    );
    return c.json(errorBody('internal_error', 'Internal server error'), 500);
  });

  return app;
}
