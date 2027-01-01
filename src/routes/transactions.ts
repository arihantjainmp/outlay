import { Hono } from 'hono';
import { z } from 'zod';
import { findMessageById } from '../db/messages';
import {
  findTransactionIdempotency,
  prepareInsertTransactionIdempotency,
} from '../db/transaction-idempotency';
import {
  findTransactionById,
  listTransactions,
  prepareInsertTransaction,
  prepareUpdateTransaction,
  prepareUpsertTransaction,
} from '../db/transactions';
import type { AppDependencies } from '../deps';
import { parseDateValue, parseFilterTime } from '../domain/dates';
import { sha256Hex } from '../domain/hash';
import { normalizeCurrency, parseAmountToMinor } from '../domain/money';
import { categorySlug } from '../domain/tracker';
import {
  TRANSACTION_STATUSES,
  TRANSACTION_TYPES,
  type Direction,
  type TransactionRecord,
  type TransactionType,
} from '../domain/types';
import { ApiError } from '../http/errors';
import { decodeCursor, encodeCursor } from '../http/pagination';
import { serializeMessage, serializeTransaction } from '../http/serializers';
import type { AppContext } from '../http/types';
import { parseQuery, readJsonBody, validateInput } from '../http/validation';

const listTransactionsQuerySchema = z.strictObject({
  status: z.enum(TRANSACTION_STATUSES).optional(),
  type: z.enum(TRANSACTION_TYPES).optional(),
  currency: z
    .string()
    .transform((value) => value.trim().toUpperCase())
    .refine((value) => /^[A-Z]{3}$/.test(value), 'currency must be a three-letter ISO 4217 code')
    .optional(),
  category: z.string().trim().min(1).max(60).optional(),
  source: z.enum(['sms', 'manual', 'recurring']).optional(),
  tag: z.string().trim().min(1).max(40).optional(),
  q: z.string().trim().min(1).max(200).optional(),
  from: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .refine((value) => parseFilterTime(value, false) !== null, 'from must be an ISO 8601 date or datetime')
    .optional(),
  to: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .refine((value) => parseFilterTime(value, true) !== null, 'to must be an ISO 8601 date or datetime')
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  page: z.coerce.number().int().min(1).optional(),
  cursor: z.string().min(1).max(512).optional(),
});

const nullableText = (max: number) =>
  z
    .union([z.string().trim().max(max), z.null()])
    .transform((value) => (value === null || value === '' ? null : value))
    .optional();

const tagsSchema = z
  .array(z.string().trim().min(1).max(40))
  .max(20)
  .transform((tags) => Array.from(new Set(tags)));

const MANUAL_TYPES = TRANSACTION_TYPES.filter(
  (type): type is Exclude<TransactionType, 'unknown'> => type !== 'unknown',
) as [Exclude<TransactionType, 'unknown'>, ...Array<Exclude<TransactionType, 'unknown'>>];

const createTransactionSchema = z.strictObject({
  type: z.enum(MANUAL_TYPES).default('expense'),
  amount: z.union([z.string().trim().min(1).max(64), z.number().finite()]),
  currency: z.string().trim().min(3).max(3).optional(),
  merchant: nullableText(200),
  transactionDate: z.union([z.string().trim().min(1).max(64), z.number().finite()]).optional(),
  category: nullableText(60),
  reference: nullableText(120),
  account: nullableText(120),
  cardLast4: nullableText(20),
  notes: nullableText(500),
  tags: tagsSchema.optional(),
});

const patchTransactionSchema = z
  .strictObject({
    type: z.enum(MANUAL_TYPES).optional(),
    merchant: nullableText(200),
    amount: z.union([z.string().trim().min(1).max(64), z.number().finite()]).optional(),
    currency: z
      .string()
      .trim()
      .min(3)
      .max(3)
      .transform((value) => value.toUpperCase())
      .optional(),
    transactionDate: z.union([z.string().trim().min(1).max(64), z.number().finite()]).optional(),
    category: nullableText(60),
    reference: nullableText(120),
    account: nullableText(120),
    cardLast4: nullableText(20),
    notes: nullableText(500),
    tags: tagsSchema.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'at least one editable field is required');

function directionForType(type: TransactionType): Direction {
  return type === 'refund' ? 'credit' : 'debit';
}

function normalizeCategoryInput(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const slug = categorySlug(value);
  if (!slug) throw new ApiError(400, 'validation_error', 'category must contain letters or numbers');
  return slug;
}

async function transactionDetail(db: D1Database, transaction: TransactionRecord) {
  const message = transaction.messageId
    ? await findMessageById(db, transaction.messageId, transaction.userId)
    : null;
  return {
    ...serializeTransaction(transaction),
    sourceMessage: message ? serializeMessage(message) : null,
  };
}

export function createTransactionRoutes(deps: AppDependencies = {}): Hono<AppContext> {
  const routes = new Hono<AppContext>();
  const clock = () => (deps.now ? deps.now() : Date.now());
  const id = () => (deps.generateId ? deps.generateId() : crypto.randomUUID());

  /**
   * GET /v1/transactions — newest transactions first, keyset paginated.
   * Supports status/type/currency/category/source/tag/text search and date filters.
   */
  routes.get('/', async (c) => {
    const query = parseQuery(c, listTransactionsQuerySchema);
    const fromMs = query.from === undefined ? undefined : (parseFilterTime(query.from, false) ?? undefined);
    const toMs = query.to === undefined ? undefined : (parseFilterTime(query.to, true) ?? undefined);
    if (fromMs !== undefined && toMs !== undefined && fromMs > toMs) {
      throw new ApiError(400, 'validation_error', 'from must not be later than to');
    }
    if (query.page !== undefined && query.cursor !== undefined) {
      throw new ApiError(400, 'validation_error', 'page and cursor cannot be combined');
    }
    const cursor = decodeCursor(query.cursor);
    const limit = query.limit ?? 20;
    const offset = query.page === undefined ? undefined : (query.page - 1) * limit;
    const { items, hasMore, total } = await listTransactions(c.env.DB, {
      userId: c.get('userId'),
      status: query.status,
      type: query.type,
      currency: query.currency,
      category: query.category ? categorySlug(query.category) ?? undefined : undefined,
      source: query.source,
      tag: query.tag,
      q: query.q,
      fromMs,
      toMs,
      limit,
      cursor,
      offset,
    });
    const last = items[items.length - 1];
    const totalPages = Math.ceil(total / limit);
    const hasNextPage = query.page !== undefined ? query.page < totalPages : hasMore;
    return c.json({
      data: items.map(serializeTransaction),
      pagination: {
        nextCursor: hasNextPage && last ? encodeCursor({ createdAt: last.createdAt, id: last.id }) : null,
        total,
        limit,
        ...(query.page !== undefined
          ? {
              page: query.page,
              totalPages,
              hasNext: query.page < totalPages,
              hasPrevious: query.page > 1,
            }
          : {}),
      },
    });
  });

  /** POST /v1/transactions — create a manual transaction (supports Idempotency-Key). */
  routes.post('/', async (c) => {
    const rawIdempotencyKey = c.req.header('idempotency-key');
    const idempotencyKey = rawIdempotencyKey?.trim();
    if (idempotencyKey !== undefined && (idempotencyKey.length === 0 || idempotencyKey.length > 200)) {
      throw new ApiError(400, 'validation_error', 'Idempotency-Key must be 1–200 characters');
    }
    const input = validateInput(createTransactionSchema, await readJsonBody(c));
    const user = c.get('user');
    const userId = c.get('userId');
    const requestHash = idempotencyKey ? await sha256Hex(JSON.stringify(input)) : null;
    if (idempotencyKey && requestHash) {
      const existing = await findTransactionIdempotency(c.env.DB, userId, idempotencyKey);
      if (existing) {
        if (existing.requestHash !== requestHash) {
          throw new ApiError(
            409,
            'idempotency_conflict',
            'This Idempotency-Key was already used with a different request payload',
          );
        }
        const replay = await findTransactionById(c.env.DB, existing.transactionId, userId);
        if (replay) {
          return c.json({
            data: await transactionDetail(c.env.DB, replay),
            meta: { duplicate: true, matchedBy: 'idempotency_key' },
          });
        }
      }
    }
    let currency = user.baseCurrency;
    if (input.currency !== undefined) {
      const normalized = normalizeCurrency(input.currency);
      if (!normalized || !/^[A-Z]{3}$/.test(normalized)) {
        throw new ApiError(400, 'validation_error', 'currency must be a three-letter ISO 4217 code');
      }
      currency = normalized;
    }
    const parsed = parseAmountToMinor(input.amount, currency);
    if (parsed.problem !== null || parsed.minor === null || parsed.minor <= 0) {
      throw new ApiError(400, 'validation_error', 'amount must be a positive decimal amount');
    }
    let transactionDate = clock();
    if (input.transactionDate !== undefined) {
      const parsedDate = parseDateValue(input.transactionDate);
      if (!parsedDate) {
        throw new ApiError(400, 'validation_error', 'transactionDate must be an ISO 8601 date/datetime or epoch milliseconds');
      }
      transactionDate = parsedDate.ms;
    }
    let cardLast4: string | null = null;
    if (input.cardLast4 !== undefined && input.cardLast4 !== null) {
      const digits = input.cardLast4.replace(/\D/g, '');
      if (digits.length < 4) throw new ApiError(400, 'validation_error', 'cardLast4 must contain the last four digits');
      cardLast4 = digits.slice(-4);
    }
    const now = clock();
    const transaction: TransactionRecord = {
      id: id(),
      userId: c.get('userId'),
      messageId: null,
      source: 'manual',
      recurringId: null,
      type: input.type,
      status: 'accepted',
      amountMinor: parsed.minor,
      currency,
      merchant: input.merchant ?? null,
      transactionDate,
      account: input.account ?? null,
      cardLast4,
      direction: directionForType(input.type),
      category: normalizeCategoryInput(input.category) ?? null,
      reference: input.reference ?? null,
      balanceMinor: null,
      notes: input.notes ?? null,
      tags: input.tags ?? [],
      confidence: 1,
      validationFlags: [],
      details: { source: 'manual' },
      createdAt: now,
      updatedAt: now,
    };
    if (idempotencyKey && requestHash) {
      try {
        await c.env.DB.batch([
          prepareInsertTransaction(c.env.DB, transaction),
          prepareInsertTransactionIdempotency(c.env.DB, {
            userId,
            idempotencyKey,
            transactionId: transaction.id,
            requestHash,
            createdAt: now,
          }),
        ]);
      } catch (err) {
        const raced = await findTransactionIdempotency(c.env.DB, userId, idempotencyKey);
        if (raced) {
          if (raced.requestHash !== requestHash) {
            throw new ApiError(
              409,
              'idempotency_conflict',
              'This Idempotency-Key was already used with a different request payload',
            );
          }
          const replay = await findTransactionById(c.env.DB, raced.transactionId, userId);
          if (replay) {
            return c.json({
              data: await transactionDetail(c.env.DB, replay),
              meta: { duplicate: true, matchedBy: 'idempotency_key' },
            });
          }
        }
        throw err;
      }
    } else {
      await prepareInsertTransaction(c.env.DB, transaction).run();
    }
    const inserted = await findTransactionById(c.env.DB, transaction.id, userId);
    return c.json({ data: await transactionDetail(c.env.DB, inserted ?? transaction) }, 201);
  });

  /** GET /v1/transactions/:id — transaction and optional source SMS. */
  routes.get('/:id', async (c) => {
    const transaction = await findTransactionById(c.env.DB, c.req.param('id'), c.get('userId'));
    if (!transaction) {
      throw new ApiError(404, 'transaction_not_found', `Transaction ${c.req.param('id')} was not found`);
    }
    return c.json({ data: await transactionDetail(c.env.DB, transaction) });
  });

  /** PATCH /v1/transactions/:id — edit fields. */
  routes.patch('/:id', async (c) => {
    const db = c.env.DB;
    const userId = c.get('userId');
    const existing = await findTransactionById(db, c.req.param('id'), userId);
    if (!existing) {
      throw new ApiError(404, 'transaction_not_found', `Transaction ${c.req.param('id')} was not found`);
    }
    const input = validateInput(patchTransactionSchema, await readJsonBody(c));
    const now = clock();
    const next: TransactionRecord = { ...existing, updatedAt: now };

    if (input.currency !== undefined) {
      const currency = normalizeCurrency(input.currency);
      if (!currency || !/^[A-Z]{3}$/.test(currency)) {
        throw new ApiError(400, 'validation_error', 'currency must be a three-letter ISO 4217 code');
      }
      next.currency = currency;
    }
    if (input.amount !== undefined) {
      const parsed = parseAmountToMinor(input.amount, next.currency);
      if (parsed.problem !== null || parsed.minor === null || parsed.minor <= 0) {
        throw new ApiError(400, 'validation_error', 'amount must be a positive decimal amount');
      }
      next.amountMinor = parsed.minor;
    }
    if (input.type !== undefined) {
      next.type = input.type;
      next.direction = directionForType(input.type);
    }
    if (input.transactionDate !== undefined) {
      const parsed = parseDateValue(input.transactionDate);
      if (!parsed) {
        throw new ApiError(400, 'validation_error', 'transactionDate must be an ISO 8601 date/datetime or epoch milliseconds');
      }
      next.transactionDate = parsed.ms;
    }
    if (input.merchant !== undefined) next.merchant = input.merchant;
    if (input.reference !== undefined) next.reference = input.reference;
    if (input.account !== undefined) next.account = input.account;
    if (input.notes !== undefined) next.notes = input.notes;
    if (input.tags !== undefined) next.tags = input.tags;
    if (input.category !== undefined) next.category = normalizeCategoryInput(input.category) ?? null;
    if (input.cardLast4 !== undefined) {
      if (input.cardLast4 === null) {
        next.cardLast4 = null;
      } else {
        const digits = input.cardLast4.replace(/\D/g, '');
        if (digits.length < 4) {
          throw new ApiError(400, 'validation_error', 'cardLast4 must contain the last four digits of a card');
        }
        next.cardLast4 = digits.slice(-4);
      }
    }

    await prepareUpdateTransaction(db, next).run();
    const updated = await findTransactionById(db, next.id, userId);
    return c.json({ data: await transactionDetail(db, updated ?? next) });
  });

  /** DELETE /v1/transactions/:id — delete the transaction. */
  routes.delete('/:id', async (c) => {
    const db = c.env.DB;
    const userId = c.get('userId');
    const transaction = await findTransactionById(db, c.req.param('id'), userId);
    if (!transaction) {
      throw new ApiError(404, 'transaction_not_found', `Transaction ${c.req.param('id')} was not found`);
    }
    await db
      .prepare('DELETE FROM transactions WHERE id = ? AND user_id = ?')
      .bind(transaction.id, userId)
      .run();
    return c.json({ data: { id: transaction.id, deleted: true } });
  });

  return routes;
}
