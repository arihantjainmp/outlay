import { Hono } from 'hono';
import { z } from 'zod';
import type { AppDependencies } from '../deps';
import { MONTH_PATTERN, currentMonth, parseMonth } from '../domain/tracker';
import { ApiError } from '../http/errors';
import type { AppContext } from '../http/types';
import { parseQuery } from '../http/validation';
import { buildMonthlyReport, buildReportDashboard, buildTrend } from '../services/reports';

const monthlyQuerySchema = z.strictObject({
  month: z.string().trim().min(7).max(7).optional(),
});

const trendQuerySchema = z.strictObject({
  toMonth: z.string().trim().min(7).max(7).optional(),
  months: z.coerce.number().int().min(1).max(24).optional(),
});

const dashboardQuerySchema = z.strictObject({
  month: z.string().trim().min(7).max(7).optional(),
  months: z.coerce.number().int().min(1).max(24).optional(),
});

export function createReportRoutes(deps: AppDependencies = {}): Hono<AppContext> {
  const routes = new Hono<AppContext>();
  const clock = () => (deps.now ? deps.now() : Date.now());

  /** GET /v1/reports/monthly?month=YYYY-MM — spending, categories, budgets, alerts. */
  routes.get('/monthly', async (c) => {
    const query = parseQuery(c, monthlyQuerySchema);
    const month = query.month ?? currentMonth(clock());
    if (!MONTH_PATTERN.test(month) || !parseMonth(month)) {
      throw new ApiError(400, 'validation_error', 'month must be in YYYY-MM format');
    }
    const report = await buildMonthlyReport(c.env.DB, c.get('user'), month);
    if (!report) throw new ApiError(400, 'validation_error', 'month must be in YYYY-MM format');
    return c.json({ data: report });
  });

  /** GET /v1/reports/dashboard?month=YYYY-MM&months=6 — visual report dashboard. */
  routes.get('/dashboard', async (c) => {
    const query = parseQuery(c, dashboardQuerySchema);
    const month = query.month ?? currentMonth(clock());
    if (!MONTH_PATTERN.test(month) || !parseMonth(month)) {
      throw new ApiError(400, 'validation_error', 'month must be in YYYY-MM format');
    }
    const months = query.months ?? 6;
    const report = await buildReportDashboard(c.env.DB, c.get('user'), month, months, clock());
    if (!report) throw new ApiError(400, 'validation_error', 'month must be in YYYY-MM format');
    return c.json({ data: report });
  });

  /** GET /v1/reports/trend?toMonth=YYYY-MM&months=6 — monthly totals trend. */
  routes.get('/trend', async (c) => {
    const query = parseQuery(c, trendQuerySchema);
    const toMonth = query.toMonth ?? currentMonth(clock());
    if (!MONTH_PATTERN.test(toMonth) || !parseMonth(toMonth)) {
      throw new ApiError(400, 'validation_error', 'toMonth must be in YYYY-MM format');
    }
    const months = query.months ?? 6;
    const trend = await buildTrend(c.env.DB, c.get('user'), toMonth, months);
    return c.json({
      data: trend,
      meta: { toMonth, months, baseCurrency: c.get('user').baseCurrency },
    });
  });

  return routes;
}
