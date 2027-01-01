import { Hono } from 'hono';
import { z } from 'zod';
import {
  deleteFxRate,
  findFxRateById,
  listFxRates,
  upsertFxRate,
} from '../db/fx';
import type { AppDependencies } from '../deps';
import { parseDateValue } from '../domain/dates';
import { normalizeCurrency } from '../domain/money';
import type { FxRateRecord } from '../domain/tracker';
import { ApiError } from '../http/errors';
import { paginateArray, paginationQueryFields } from '../http/pagination';
import type { AppContext } from '../http/types';
import { parseQuery, readJsonBody, validateInput } from '../http/validation';

const putFxSchema = z.strictObject({
  rate: z.number().finite().positive().max(1_000_000_000),
  effectiveDate: z.union([z.string().trim().min(1).max(64), z.number().finite()]).optional(),
});

export function serializeFxRate(rate: FxRateRecord) {
  return {
    id: rate.id,
    baseCurrency: rate.baseCurrency,
    quoteCurrency: rate.quoteCurrency,
    rate: rate.rate,
    effectiveDate: new Date(rate.effectiveDate).toISOString(),
    createdAt: new Date(rate.createdAt).toISOString(),
    updatedAt: new Date(rate.updatedAt).toISOString(),
  };
}

function normalizeEffectiveDate(value: string | number | undefined, now: number): number | null {
  if (value === undefined) {
    const date = new Date(now);
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  }
  const parsed = parseDateValue(value);
  if (!parsed) return null;
  const date = new Date(parsed.ms);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

export function createFxRoutes(deps: AppDependencies = {}): Hono<AppContext> {
  const routes = new Hono<AppContext>();
  const clock = () => (deps.now ? deps.now() : Date.now());
  const id = () => (deps.generateId ? deps.generateId() : crypto.randomUUID());

  /** GET /v1/fx-rates — rates for the user's current base currency, paginated. */
  routes.get('/', async (c) => {
    const query = parseQuery(c, z.strictObject({ ...paginationQueryFields }));
    const baseCurrency = c.get('user').baseCurrency;
    const rates = await listFxRates(c.env.DB, c.get('userId'), baseCurrency);
    const page = paginateArray(rates.map(serializeFxRate), query.page, query.limit);
    return c.json({
      data: page.items,
      pagination: page.pagination,
      meta: { baseCurrency },
    });
  });

  /** GET /v1/fx-rates/:id — a single FX rate. */
  routes.get('/:id', async (c) => {
    const rate = await findFxRateById(c.env.DB, c.get('userId'), c.req.param('id'));
    if (!rate) throw new ApiError(404, 'fx_rate_not_found', 'FX rate was not found');
    return c.json({ data: serializeFxRate(rate) });
  });

  /**
   * PUT /v1/fx-rates/:currency — upsert a manual rate:
   * 1 unit of :currency equals `rate` units of the user's base currency.
   */
  routes.put('/:currency', async (c) => {
    const input = validateInput(putFxSchema, await readJsonBody(c));
    const baseCurrency = c.get('user').baseCurrency;
    const quoteCurrency = normalizeCurrency(c.req.param('currency'));
    if (!quoteCurrency || !/^[A-Z]{3}$/.test(quoteCurrency)) {
      throw new ApiError(400, 'validation_error', 'currency must be a three-letter ISO 4217 code');
    }
    if (quoteCurrency === baseCurrency) {
      throw new ApiError(400, 'validation_error', `FX rate for the base currency ${baseCurrency} is implicit`);
    }
    const now = clock();
    const effectiveDate = normalizeEffectiveDate(input.effectiveDate, now);
    if (effectiveDate === null) {
      throw new ApiError(400, 'validation_error', 'effectiveDate must be an ISO 8601 date/datetime or epoch milliseconds');
    }
    const existing = await listFxRates(c.env.DB, c.get('userId'), baseCurrency);
    const wasExisting = existing.some(
      (rate) => rate.quoteCurrency === quoteCurrency && rate.effectiveDate === effectiveDate,
    );
    const saved = await upsertFxRate(c.env.DB, {
      id: id(),
      userId: c.get('userId'),
      baseCurrency,
      quoteCurrency,
      rate: input.rate,
      effectiveDate,
      now,
    });
    return c.json({ data: serializeFxRate(saved) }, wasExisting ? 200 : 201);
  });

  /** DELETE /v1/fx-rates/:id — delete a rate. */
  routes.delete('/:id', async (c) => {
    const existing = await findFxRateById(c.env.DB, c.get('userId'), c.req.param('id'));
    if (!existing) throw new ApiError(404, 'fx_rate_not_found', 'FX rate was not found');
    await deleteFxRate(c.env.DB, c.get('userId'), existing.id);
    return c.json({ data: { id: existing.id, deleted: true } });
  });

  return routes;
}
