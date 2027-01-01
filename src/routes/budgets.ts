import { Hono } from 'hono';
import { z } from 'zod';
import {
  createBudget,
  deleteBudget,
  deleteBudgetOverride,
  findBudgetById,
  findBudgetByCategory,
  listBudgetOverrides,
  updateBudget,
  upsertBudgetOverride,
} from '../db/budgets';
import { findCategoryBySlug } from '../db/categories';
import type { AppDependencies } from '../deps';
import { formatMinor, parseAmountToMinor } from '../domain/money';
import {
  MONTH_PATTERN,
  categorySlug,
  currentMonth,
  parseMonth,
  type BudgetOverrideRecord,
  type BudgetRecord,
} from '../domain/tracker';
import { ApiError } from '../http/errors';
import { paginateArray, paginationQueryFields } from '../http/pagination';
import type { AppContext } from '../http/types';
import { parseQuery, readJsonBody, validateInput } from '../http/validation';
import { buildMonthlyReport } from '../services/reports';

const createBudgetSchema = z.strictObject({
  category: z.string().trim().min(1).max(60),
  amount: z.union([z.string().trim().min(1).max(64), z.number().finite()]),
  alertThresholdPct: z.number().int().min(1).max(100).optional(),
});

const updateBudgetSchema = z
  .strictObject({
    category: z.string().trim().min(1).max(60).optional(),
    amount: z.union([z.string().trim().min(1).max(64), z.number().finite()]).optional(),
    alertThresholdPct: z.number().int().min(1).max(100).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'at least one field is required');

const overrideSchema = z.strictObject({
  amount: z.union([z.string().trim().min(1).max(64), z.number().finite()]),
});

const budgetListQuerySchema = z.strictObject({
  month: z.string().trim().min(7).max(7).optional(),
  ...paginationQueryFields,
});

function monthParam(value: string | undefined, now: number): string {
  if (value === undefined || value === '') return currentMonth(now);
  if (!MONTH_PATTERN.test(value) || !parseMonth(value)) {
    throw new ApiError(400, 'validation_error', 'month must be in YYYY-MM format');
  }
  return value;
}

function parseBudgetAmount(value: string | number, currency: string): number {
  const parsed = parseAmountToMinor(value, currency);
  if (parsed.problem !== null || parsed.minor === null || parsed.minor < 0) {
    throw new ApiError(400, 'validation_error', 'amount must be a non-negative decimal amount');
  }
  return parsed.minor;
}

function serializeOverride(override: BudgetOverrideRecord, baseCurrency: string) {
  return {
    budgetId: override.budgetId,
    month: override.month,
    amountMinor: override.amountMinor,
    amount: formatMinor(override.amountMinor, baseCurrency),
    createdAt: new Date(override.createdAt).toISOString(),
    updatedAt: new Date(override.updatedAt).toISOString(),
  };
}

function serializeBudget(budget: BudgetRecord, baseCurrency: string) {
  return {
    id: budget.id,
    categorySlug: budget.categorySlug,
    amountMinor: budget.amountMinor,
    amount: formatMinor(budget.amountMinor, baseCurrency),
    alertThresholdPct: budget.alertThresholdPct,
    createdAt: new Date(budget.createdAt).toISOString(),
    updatedAt: new Date(budget.updatedAt).toISOString(),
  };
}

export function createBudgetRoutes(deps: AppDependencies = {}): Hono<AppContext> {
  const routes = new Hono<AppContext>();
  const clock = () => (deps.now ? deps.now() : Date.now());
  const id = () => (deps.generateId ? deps.generateId() : crypto.randomUUID());

  /** GET /v1/budgets?month=YYYY-MM — budgets with effective limits and spend, paginated. */
  routes.get('/', async (c) => {
    const now = clock();
    const query = parseQuery(c, budgetListQuerySchema);
    const month = monthParam(query.month, now);
    const report = await buildMonthlyReport(c.env.DB, c.get('user'), month);
    if (!report) throw new ApiError(400, 'validation_error', 'month must be in YYYY-MM format');
    const page = paginateArray(report.budgets, query.page, query.limit);
    return c.json({
      data: page.items,
      pagination: page.pagination,
      meta: {
        month: report.month,
        baseCurrency: report.baseCurrency,
        totalBudgetMinor: report.budgetMinor,
        totalBudget: report.budget,
        totalSpentMinor: report.budgetSpentMinor,
        totalSpent: report.budgetSpent,
        totalRemainingMinor: report.budgetRemainingMinor,
        totalRemaining: report.budgetRemaining,
        alerts: report.alerts,
        unconverted: report.unconverted,
      },
    });
  });

  /** GET /v1/budgets/alerts?month=YYYY-MM — budgets at/over their alert threshold, paginated. */
  routes.get('/alerts', async (c) => {
    const query = parseQuery(c, budgetListQuerySchema);
    const month = monthParam(query.month, clock());
    const report = await buildMonthlyReport(c.env.DB, c.get('user'), month);
    if (!report) throw new ApiError(400, 'validation_error', 'month must be in YYYY-MM format');
    const page = paginateArray(report.alerts, query.page, query.limit);
    return c.json({
      data: page.items,
      pagination: page.pagination,
      meta: { month: report.month, baseCurrency: report.baseCurrency, count: report.alerts.length },
    });
  });

  /** GET /v1/budgets/:id?month=YYYY-MM — effective budget detail with spend. */
  routes.get('/:id', async (c) => {
    const now = clock();
    const month = monthParam(c.req.query('month'), now);
    const userId = c.get('userId');
    const existing = await findBudgetById(c.env.DB, userId, c.req.param('id'));
    if (!existing) throw new ApiError(404, 'budget_not_found', 'Budget was not found');
    const report = await buildMonthlyReport(c.env.DB, c.get('user'), month);
    if (!report) throw new ApiError(400, 'validation_error', 'month must be in YYYY-MM format');
    const budget = report.budgets.find((item) => item.id === existing.id);
    if (!budget) throw new ApiError(404, 'budget_not_found', 'Budget was not found');
    return c.json({
      data: budget,
      meta: { month: report.month, baseCurrency: report.baseCurrency },
    });
  });

  /** GET /v1/budgets/:id/overrides — monthly overrides for a budget, paginated. */
  routes.get('/:id/overrides', async (c) => {
    const query = parseQuery(c, z.strictObject({ ...paginationQueryFields }));
    const userId = c.get('userId');
    const baseCurrency = c.get('user').baseCurrency;
    const existing = await findBudgetById(c.env.DB, userId, c.req.param('id'));
    if (!existing) throw new ApiError(404, 'budget_not_found', 'Budget was not found');
    const overrides = await listBudgetOverrides(c.env.DB, existing.id);
    const page = paginateArray(
      overrides.map((override) => serializeOverride(override, baseCurrency)),
      query.page,
      query.limit,
    );
    return c.json({
      data: page.items,
      pagination: page.pagination,
      meta: { budgetId: existing.id, baseCurrency },
    });
  });

  /** POST /v1/budgets — create a recurring monthly category limit. */
  routes.post('/', async (c) => {
    const input = validateInput(createBudgetSchema, await readJsonBody(c));
    const userId = c.get('userId');
    const baseCurrency = c.get('user').baseCurrency;
    const slug = categorySlug(input.category);
    if (!slug) throw new ApiError(400, 'validation_error', 'category must contain letters or numbers');
    const category = await findCategoryBySlug(c.env.DB, userId, slug);
    if (!category) {
      throw new ApiError(400, 'unknown_category', `Category "${slug}" does not exist; create it first`);
    }
    const existing = await findBudgetByCategory(c.env.DB, userId, slug);
    if (existing) throw new ApiError(409, 'budget_exists', `A budget for "${slug}" already exists`);
    const amountMinor = parseBudgetAmount(input.amount, baseCurrency);
    const now = clock();
    const budget = await createBudget(c.env.DB, {
      id: id(),
      userId,
      categorySlug: slug,
      amountMinor,
      alertThresholdPct: input.alertThresholdPct ?? 80,
      createdAt: now,
      updatedAt: now,
    });
    return c.json({ data: serializeBudget(budget, baseCurrency) }, 201);
  });

  /** PATCH /v1/budgets/:id — update the recurring amount, threshold, or category. */
  routes.patch('/:id', async (c) => {
    const input = validateInput(updateBudgetSchema, await readJsonBody(c));
    const userId = c.get('userId');
    const baseCurrency = c.get('user').baseCurrency;
    const existing = await findBudgetById(c.env.DB, userId, c.req.param('id'));
    if (!existing) throw new ApiError(404, 'budget_not_found', 'Budget was not found');
    let categorySlugValue = existing.categorySlug;
    if (input.category !== undefined) {
      const slug = categorySlug(input.category);
      if (!slug) throw new ApiError(400, 'validation_error', 'category must contain letters or numbers');
      const category = await findCategoryBySlug(c.env.DB, userId, slug);
      if (!category) throw new ApiError(400, 'unknown_category', `Category "${slug}" does not exist`);
      if (slug !== existing.categorySlug) {
        const conflict = await findBudgetByCategory(c.env.DB, userId, slug);
        if (conflict && conflict.id !== existing.id) {
          throw new ApiError(409, 'budget_exists', `A budget for "${slug}" already exists`);
        }
      }
      categorySlugValue = slug;
    }
    const updated = await updateBudget(c.env.DB, {
      ...existing,
      categorySlug: categorySlugValue,
      amountMinor:
        input.amount === undefined ? existing.amountMinor : parseBudgetAmount(input.amount, baseCurrency),
      alertThresholdPct: input.alertThresholdPct ?? existing.alertThresholdPct,
      updatedAt: clock(),
    });
    return c.json({ data: serializeBudget(updated, baseCurrency) });
  });

  /** DELETE /v1/budgets/:id — delete a budget (and its monthly overrides). */
  routes.delete('/:id', async (c) => {
    const existing = await findBudgetById(c.env.DB, c.get('userId'), c.req.param('id'));
    if (!existing) throw new ApiError(404, 'budget_not_found', 'Budget was not found');
    await deleteBudget(c.env.DB, c.get('userId'), existing.id);
    return c.json({ data: { id: existing.id, deleted: true } });
  });

  /** PUT /v1/budgets/:id/overrides/:month — set a one-month limit override. */
  routes.put('/:id/overrides/:month', async (c) => {
    const month = c.req.param('month');
    if (!MONTH_PATTERN.test(month) || !parseMonth(month)) {
      throw new ApiError(400, 'validation_error', 'month must be in YYYY-MM format');
    }
    const input = validateInput(overrideSchema, await readJsonBody(c));
    const userId = c.get('userId');
    const baseCurrency = c.get('user').baseCurrency;
    const budget = await findBudgetById(c.env.DB, userId, c.req.param('id'));
    if (!budget) throw new ApiError(404, 'budget_not_found', 'Budget was not found');
    const amountMinor = parseBudgetAmount(input.amount, baseCurrency);
    const override = await upsertBudgetOverride(c.env.DB, {
      budgetId: budget.id,
      month,
      amountMinor,
      now: clock(),
    });
    return c.json({ data: serializeOverride(override, baseCurrency) });
  });

  /** DELETE /v1/budgets/:id/overrides/:month — remove an override. */
  routes.delete('/:id/overrides/:month', async (c) => {
    const month = c.req.param('month');
    if (!MONTH_PATTERN.test(month) || !parseMonth(month)) {
      throw new ApiError(400, 'validation_error', 'month must be in YYYY-MM format');
    }
    const budget = await findBudgetById(c.env.DB, c.get('userId'), c.req.param('id'));
    if (!budget) throw new ApiError(404, 'budget_not_found', 'Budget was not found');
    const deleted = await deleteBudgetOverride(c.env.DB, budget.id, month);
    if (!deleted) throw new ApiError(404, 'override_not_found', 'Budget override was not found');
    return c.json({ data: { budgetId: budget.id, month, deleted: true } });
  });

  return routes;
}
