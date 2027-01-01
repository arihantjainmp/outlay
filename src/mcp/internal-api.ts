import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AppDependencies } from '../deps';
import type { AuthPrincipal } from '../domain/agent';
import type { UserRecord } from '../domain/tracker';
import { ApiError, errorBody } from '../http/errors';
import type { AppContext } from '../http/types';
import { createAgentRoutes } from '../routes/agent';
import { createAuthRoutes } from '../routes/auth';
import { createBudgetRoutes } from '../routes/budgets';
import { createCategoryRoutes } from '../routes/categories';
import { createFxRoutes } from '../routes/fx';
import { createMessageRoutes } from '../routes/messages';
import { createMetaRoutes } from '../routes/meta';
import { createOverviewRoutes } from '../routes/overview';
import { createRecurringRoutes } from '../routes/recurring';
import { createReportRoutes } from '../routes/reports';
import { createSearchRoutes } from '../routes/search';
import { createTransactionRoutes } from '../routes/transactions';

export interface InternalApiContext {
  user: UserRecord;
  auth: AuthPrincipal;
  deps: AppDependencies;
}

/**
 * A route-complete API app with the authenticated caller injected into context,
 * so MCP tools reuse the exact validation, serialization, and error contracts.
 */
export function createInternalApi({ user, auth, deps }: InternalApiContext): Hono<AppContext> {
  const app = new Hono<AppContext>();
  app.use('*', async (c, next) => {
    c.set('requestId', crypto.randomUUID());
    c.set('userId', user.id);
    c.set('user', user);
    c.set('auth', auth);
    await next();
  });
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
  app.route('/v1/agent', createAgentRoutes(deps));

  app.onError((err, c) => {
    if (err instanceof ApiError) {
      return c.json(errorBody(err.code, err.message, err.details), err.status as ContentfulStatusCode);
    }
    if (err instanceof HTTPException) {
      return c.json(errorBody('http_error', err.message || 'HTTP error'), err.status as ContentfulStatusCode);
    }
    return c.json(errorBody('internal_error', err instanceof Error ? err.message : 'Internal error'), 500);
  });
  return app;
}
