import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AppDependencies } from './deps';
import { apiKeysMatch } from './http/auth';
import { ApiError, errorBody } from './http/errors';
import type { AppContext } from './http/types';
import { createFireflyRoutes } from './routes/firefly';
import { createMessageRoutes } from './routes/messages';
import { createOverviewRoutes } from './routes/overview';
import { createTransactionRoutes } from './routes/transactions';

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

  // Optional API key auth for all /v1/* routes (disabled when API_KEY is unset).
  app.use('/v1/*', async (c, next) => {
    const expected = c.env.API_KEY?.trim();
    if (!expected) return next();
    const authorization = c.req.header('authorization');
    const bearer =
      authorization && authorization.slice(0, 7).toLowerCase() === 'bearer '
        ? authorization.slice(7).trim()
        : undefined;
    const provided = bearer ?? c.req.header('x-api-key')?.trim();
    if (!provided || !(await apiKeysMatch(provided, expected))) {
      throw new ApiError(401, 'unauthorized', 'Missing or invalid API key');
    }
    return next();
  });

  app.get('/healthz', async (c) => {
    await c.env.DB.prepare('SELECT 1').first();
    return c.json({ data: { status: 'ok', service: 'cf-expense', time: new Date().toISOString() } });
  });

  app.route('/v1/messages', createMessageRoutes(deps));
  app.route('/v1/transactions', createTransactionRoutes(deps));
  app.route('/v1/firefly', createFireflyRoutes(deps));
  app.route('/v1/overview', createOverviewRoutes());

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
