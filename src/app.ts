import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AppDependencies } from './deps';
import { ensureLegacyUser, findApiTokenUser, findSessionUser } from './db/users';
import { hashToken } from './domain/auth';
import { apiKeysMatch } from './http/auth';
import { ApiError, errorBody } from './http/errors';
import type { AppContext } from './http/types';
import { createAuthRoutes, extractAuthToken } from './routes/auth';
import { createBudgetRoutes } from './routes/budgets';
import { createCategoryRoutes } from './routes/categories';
import { createFxRoutes } from './routes/fx';
import { createMessageRoutes } from './routes/messages';
import { createMetaRoutes } from './routes/meta';
import { createOverviewRoutes } from './routes/overview';
import { createRecurringRoutes } from './routes/recurring';
import { createReportRoutes } from './routes/reports';
import { createSearchRoutes } from './routes/search';
import { createTransactionRoutes } from './routes/transactions';
import { openApiDocument } from './openapi';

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

  // Multi-user auth for /v1/*: session cookie, session Bearer token, API token,
  // or the legacy single-owner API_KEY (mapped to a local owner account).
  app.use('/v1/*', async (c, next) => {
    const path = new URL(c.req.url).pathname;
    if (
      path === '/v1/auth/register' ||
      path === '/v1/auth/login' ||
      path === '/v1/auth/logout'
    ) {
      return next();
    }
    const now = deps.now ? deps.now() : Date.now();
    const token = extractAuthToken(c);
    if (token) {
      const tokenHash = await hashToken(token);
      const sessionUser = await findSessionUser(c.env.DB, tokenHash, now);
      if (sessionUser) {
        c.set('userId', sessionUser.id);
        c.set('user', sessionUser);
        return next();
      }
      const apiTokenUser = await findApiTokenUser(c.env.DB, tokenHash, now);
      if (apiTokenUser) {
        c.set('userId', apiTokenUser.id);
        c.set('user', apiTokenUser);
        return next();
      }
      const expected = c.env.API_KEY?.trim();
      if (expected && (await apiKeysMatch(token, expected))) {
        const legacy = await ensureLegacyUser(c.env.DB, now);
        c.set('userId', legacy.id);
        c.set('user', legacy);
        return next();
      }
    }
    throw new ApiError(401, 'unauthorized', 'Authentication required');
  });

  app.get('/healthz', async (c) => {
    await c.env.DB.prepare('SELECT 1').first();
    return c.json({ data: { status: 'ok', service: 'outlay', time: new Date().toISOString() } });
  });

  app.get('/openapi.json', (c) => c.json(openApiDocument));

  app.route('/v1/auth', createAuthRoutes(deps));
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

  app.notFound((c) =>
    c.json(
      errorBody('not_found', `No route matches ${c.req.method} ${new URL(c.req.url).pathname}`),
      404,
    ),
  );

  app.onError((err, c) => {
    if (err instanceof ApiError) {
      return c.json(errorBody(err.code, err.message, err.details), err.status as ContentfulStatusCode);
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
