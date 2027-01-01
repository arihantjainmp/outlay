import { Hono } from 'hono';
import { z } from 'zod';
import {
  createRecurring,
  deleteRecurring,
  findRecurringById,
  listRecurring,
  updateRecurring,
} from '../db/recurring';
import type { AppDependencies } from '../deps';
import { parseDateValue } from '../domain/dates';
import { formatMinor, normalizeCurrency, parseAmountToMinor } from '../domain/money';
import {
  RECURRING_FREQUENCIES,
  categorySlug,
  type RecurringFrequency,
  type RecurringRecord,
} from '../domain/tracker';
import { TRANSACTION_TYPES, type TransactionType } from '../domain/types';
import { ApiError } from '../http/errors';
import { paginateArray, paginationQueryFields } from '../http/pagination';
import { serializeTransaction } from '../http/serializers';
import type { AppContext } from '../http/types';
import { parseQuery, readJsonBody, validateInput } from '../http/validation';
import { materializeRecurringOccurrence, runDueRecurringForUser } from '../services/recurring';

const RECURRING_TYPES = TRANSACTION_TYPES.filter(
  (type): type is Exclude<TransactionType, 'unknown'> => type !== 'unknown',
) as [Exclude<TransactionType, 'unknown'>, ...Array<Exclude<TransactionType, 'unknown'>>];

const nullableText = (max: number) =>
  z
    .union([z.string().trim().max(max), z.null()])
    .transform((value) => (value === null || value === '' ? null : value))
    .optional();

const tagsSchema = z
  .array(z.string().trim().min(1).max(40))
  .max(20)
  .transform((tags) => Array.from(new Set(tags)));

const createRecurringSchema = z.strictObject({
  type: z.enum(RECURRING_TYPES),
  amount: z.union([z.string().trim().min(1).max(64), z.number().finite()]),
  currency: z.string().trim().min(3).max(3).optional(),
  merchant: nullableText(200),
  category: nullableText(60),
  notes: nullableText(500),
  tags: tagsSchema.optional(),
  account: nullableText(120),
  cardLast4: nullableText(20),
  reference: nullableText(120),
  frequency: z.enum(RECURRING_FREQUENCIES),
  nextRunDate: z.union([z.string().trim().min(1).max(64), z.number().finite()]).optional(),
  active: z.boolean().optional(),
});

const updateRecurringSchema = z
  .strictObject({
    type: z.enum(RECURRING_TYPES).optional(),
    amount: z.union([z.string().trim().min(1).max(64), z.number().finite()]).optional(),
    currency: z.string().trim().min(3).max(3).optional(),
    merchant: nullableText(200),
    category: nullableText(60),
    notes: nullableText(500),
    tags: tagsSchema.optional(),
    account: nullableText(120),
    cardLast4: nullableText(20),
    reference: nullableText(120),
    frequency: z.enum(RECURRING_FREQUENCIES).optional(),
    nextRunDate: z.union([z.string().trim().min(1).max(64), z.number().finite()]).optional(),
    active: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'at least one field is required');

function serializeRecurring(recurring: RecurringRecord) {
  return {
    id: recurring.id,
    type: recurring.type,
    amountMinor: recurring.amountMinor,
    amount: formatMinor(recurring.amountMinor, recurring.currency),
    currency: recurring.currency,
    merchant: recurring.merchant,
    category: recurring.category,
    notes: recurring.notes,
    tags: recurring.tags,
    account: recurring.account,
    cardLast4: recurring.cardLast4,
    reference: recurring.reference,
    frequency: recurring.frequency,
    nextRunAt: new Date(recurring.nextRunAt).toISOString(),
    lastRunAt: recurring.lastRunAt === null ? null : new Date(recurring.lastRunAt).toISOString(),
    active: recurring.active,
    createdAt: new Date(recurring.createdAt).toISOString(),
    updatedAt: new Date(recurring.updatedAt).toISOString(),
  };
}

function parseAmount(value: string | number, currency: string): number {
  const parsed = parseAmountToMinor(value, currency);
  if (parsed.problem !== null || parsed.minor === null || parsed.minor <= 0) {
    throw new ApiError(400, 'validation_error', 'amount must be a positive decimal amount');
  }
  return parsed.minor;
}

function parseNextRunDate(value: string | number): number {
  const parsed = parseDateValue(value);
  if (!parsed) {
    throw new ApiError(400, 'validation_error', 'nextRunDate must be an ISO 8601 date/datetime or epoch milliseconds');
  }
  return parsed.ms;
}

function normalizeCategory(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const slug = categorySlug(value);
  if (!slug) throw new ApiError(400, 'validation_error', 'category must contain letters or numbers');
  return slug;
}

export function createRecurringRoutes(deps: AppDependencies = {}): Hono<AppContext> {
  const routes = new Hono<AppContext>();
  const clock = () => (deps.now ? deps.now() : Date.now());
  const id = () => (deps.generateId ? deps.generateId() : crypto.randomUUID());

  routes.get('/', async (c) => {
    const query = parseQuery(c, z.strictObject({ ...paginationQueryFields }));
    const items = await listRecurring(c.env.DB, c.get('userId'));
    const page = paginateArray(items.map(serializeRecurring), query.page, query.limit);
    return c.json({ data: page.items, pagination: page.pagination });
  });

  routes.post('/', async (c) => {
    const input = validateInput(createRecurringSchema, await readJsonBody(c));
    const userId = c.get('userId');
    const user = c.get('user');
    let currency = user.baseCurrency;
    if (input.currency !== undefined) {
      const normalized = normalizeCurrency(input.currency);
      if (!normalized || !/^[A-Z]{3}$/.test(normalized)) {
        throw new ApiError(400, 'validation_error', 'currency must be a three-letter ISO 4217 code');
      }
      currency = normalized;
    }
    const now = clock();
    const nextRunAt = input.nextRunDate === undefined ? now : parseNextRunDate(input.nextRunDate);
    const record: RecurringRecord = {
      id: id(),
      userId,
      type: input.type,
      amountMinor: parseAmount(input.amount, currency),
      currency,
      merchant: input.merchant ?? null,
      category: normalizeCategory(input.category) ?? null,
      notes: input.notes ?? null,
      tags: input.tags ?? [],
      account: input.account ?? null,
      cardLast4: input.cardLast4 ?? null,
      reference: input.reference ?? null,
      frequency: input.frequency as RecurringFrequency,
      nextRunAt,
      lastRunAt: null,
      active: input.active ?? true,
      createdAt: now,
      updatedAt: now,
    };
    await createRecurring(c.env.DB, record);
    return c.json({ data: serializeRecurring(record) }, 201);
  });

  routes.get('/:id', async (c) => {
    const recurring = await findRecurringById(c.env.DB, c.get('userId'), c.req.param('id'));
    if (!recurring) throw new ApiError(404, 'recurring_not_found', 'Recurring template was not found');
    return c.json({ data: serializeRecurring(recurring) });
  });

  routes.patch('/:id', async (c) => {
    const input = validateInput(updateRecurringSchema, await readJsonBody(c));
    const existing = await findRecurringById(c.env.DB, c.get('userId'), c.req.param('id'));
    if (!existing) throw new ApiError(404, 'recurring_not_found', 'Recurring template was not found');
    let currency = existing.currency;
    if (input.currency !== undefined) {
      const normalized = normalizeCurrency(input.currency);
      if (!normalized || !/^[A-Z]{3}$/.test(normalized)) {
        throw new ApiError(400, 'validation_error', 'currency must be a three-letter ISO 4217 code');
      }
      currency = normalized;
    }
    const updated: RecurringRecord = {
      ...existing,
      type: input.type ?? existing.type,
      amountMinor: input.amount === undefined ? existing.amountMinor : parseAmount(input.amount, currency),
      currency,
      merchant: input.merchant === undefined ? existing.merchant : input.merchant,
      category: input.category === undefined ? existing.category : normalizeCategory(input.category) ?? null,
      notes: input.notes === undefined ? existing.notes : input.notes,
      tags: input.tags ?? existing.tags,
      account: input.account === undefined ? existing.account : input.account,
      cardLast4: input.cardLast4 === undefined ? existing.cardLast4 : input.cardLast4,
      reference: input.reference === undefined ? existing.reference : input.reference,
      frequency: input.frequency ?? existing.frequency,
      nextRunAt: input.nextRunDate === undefined ? existing.nextRunAt : parseNextRunDate(input.nextRunDate),
      active: input.active ?? existing.active,
      updatedAt: clock(),
    };
    await updateRecurring(c.env.DB, updated);
    return c.json({ data: serializeRecurring(updated) });
  });

  routes.delete('/:id', async (c) => {
    const existing = await findRecurringById(c.env.DB, c.get('userId'), c.req.param('id'));
    if (!existing) throw new ApiError(404, 'recurring_not_found', 'Recurring template was not found');
    await deleteRecurring(c.env.DB, c.get('userId'), existing.id);
    return c.json({ data: { id: existing.id, deleted: true } });
  });

  /** POST /v1/recurring/run-due — materialize all due occurrences for this user. */
  routes.post('/run-due', async (c) => {
    const now = clock();
    const created = await runDueRecurringForUser(c.env.DB, c.get('userId'), now, {
      now: () => now,
      generateId: id,
    });
    return c.json({ data: created.map(serializeTransaction), meta: { created: created.length } });
  });

  /** POST /v1/recurring/:id/run — materialize the next occurrence of a template now. */
  routes.post('/:id/run', async (c) => {
    const recurring = await findRecurringById(c.env.DB, c.get('userId'), c.req.param('id'));
    if (!recurring) throw new ApiError(404, 'recurring_not_found', 'Recurring template was not found');
    if (!recurring.active) {
      throw new ApiError(409, 'recurring_inactive', 'Recurring template is inactive');
    }
    const now = clock();
    const created = await materializeRecurringOccurrence(c.env.DB, recurring, recurring.nextRunAt, {
      now: () => now,
      generateId: id,
    });
    if (!created) {
      throw new ApiError(409, 'recurring_already_run', 'This occurrence has already been materialized');
    }
    return c.json({ data: serializeTransaction(created) }, 201);
  });

  return routes;
}
