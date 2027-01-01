import { Hono } from 'hono';
import { z } from 'zod';
import {
  findActiveFireflyInstance,
  findFireflyInstanceById,
  findFireflySyncByTransactionId,
} from '../db/firefly';
import { findMessageById } from '../db/messages';
import { findTransactionById, listTransactions, prepareUpsertTransaction } from '../db/transactions';
import type { AppDependencies } from '../deps';
import { parseDateValue, parseFilterTime } from '../domain/dates';
import { categorySlug } from '../domain/firefly';
import { normalizeCurrency, parseAmountToMinor } from '../domain/money';
import { TRANSACTION_STATUSES, TRANSACTION_TYPES, type TransactionRecord } from '../domain/types';
import { ApiError } from '../http/errors';
import { decodeCursor, encodeCursor } from '../http/pagination';
import { serializeFireflySync, serializeMessage, serializeTransaction } from '../http/serializers';
import type { AppContext } from '../http/types';
import { parseQuery, readJsonBody, validateInput } from '../http/validation';
import { createFireflyClient, FireflyClientError } from '../integrations/firefly/client';
import { decryptToken } from '../integrations/firefly/crypto';
import { syncTransactionToFirefly } from '../services/firefly-sync';

const listTransactionsQuerySchema = z.strictObject({
  status: z.enum(TRANSACTION_STATUSES).optional(),
  type: z.enum(TRANSACTION_TYPES).optional(),
  currency: z
    .string()
    .transform((value) => value.trim().toUpperCase())
    .refine((value) => /^[A-Z]{3}$/.test(value), 'currency must be a three-letter ISO 4217 code')
    .optional(),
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
  cursor: z.string().min(1).max(512).optional(),
});

const nullableText = (max: number) =>
  z
    .union([z.string().trim().max(max), z.null()])
    .transform((value) => (value === null || value === '' ? null : value))
    .optional();

const patchTransactionSchema = z
  .strictObject({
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
  })
  .refine((value) => Object.keys(value).length > 0, 'at least one editable field is required');

async function transactionDetail(db: D1Database, transaction: TransactionRecord) {
  const [message, fireflySync] = await Promise.all([
    findMessageById(db, transaction.messageId),
    findFireflySyncByTransactionId(db, transaction.id),
  ]);
  return {
    ...serializeTransaction(transaction),
    sourceMessage: message ? serializeMessage(message) : null,
    fireflySync: fireflySync ? serializeFireflySync(fireflySync) : null,
  };
}

export function createTransactionRoutes(deps: AppDependencies = {}): Hono<AppContext> {
  const routes = new Hono<AppContext>();

  /**
   * GET /v1/transactions — newest extracted transactions first, keyset
   * paginated. `from`/`to` filter on transaction date (UTC); date-only `to`
   * includes the entire UTC day.
   */
  routes.get('/', async (c) => {
    const query = parseQuery(c, listTransactionsQuerySchema);
    const fromMs = query.from === undefined ? undefined : (parseFilterTime(query.from, false) ?? undefined);
    const toMs = query.to === undefined ? undefined : (parseFilterTime(query.to, true) ?? undefined);
    if (fromMs !== undefined && toMs !== undefined && fromMs > toMs) {
      throw new ApiError(400, 'validation_error', 'from must not be later than to');
    }
    const cursor = decodeCursor(query.cursor);
    const { items, hasMore } = await listTransactions(c.env.DB, {
      status: query.status,
      type: query.type,
      currency: query.currency,
      fromMs,
      toMs,
      limit: query.limit ?? 20,
      cursor,
    });
    const last = items[items.length - 1];
    return c.json({
      data: items.map(serializeTransaction),
      pagination: {
        nextCursor: hasMore && last ? encodeCursor({ createdAt: last.createdAt, id: last.id }) : null,
      },
    });
  });

  /** GET /v1/transactions/:id — transaction, source SMS, and Firefly sync state. */
  routes.get('/:id', async (c) => {
    const id = c.req.param('id');
    const db = c.env.DB;
    const transaction = await findTransactionById(db, id);
    if (!transaction) {
      throw new ApiError(404, 'transaction_not_found', `Transaction ${id} was not found`);
    }
    return c.json({ data: await transactionDetail(db, transaction) });
  });

  /**
   * PATCH /v1/transactions/:id — edit extracted fields. If the transaction is
   * (or becomes) an accepted expense with an active Firefly instance, the
   * change is pushed to Firefly and the stored posted payload is refreshed.
   */
  routes.patch('/:id', async (c) => {
    const id = c.req.param('id');
    const db = c.env.DB;
    const existing = await findTransactionById(db, id);
    if (!existing) {
      throw new ApiError(404, 'transaction_not_found', `Transaction ${id} was not found`);
    }
    const input = validateInput(patchTransactionSchema, await readJsonBody(c));
    const now = deps.now ? deps.now() : Date.now();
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
    if (input.category !== undefined) {
      if (input.category === null) {
        next.category = null;
      } else {
        const slug = categorySlug(input.category);
        if (!slug) throw new ApiError(400, 'validation_error', 'category must contain letters or numbers');
        next.category = slug;
      }
    }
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

    await prepareUpsertTransaction(db, next).run();

    if (next.type === 'expense') {
      await syncTransactionToFirefly(c.env, id, {
        fetch: deps.fetch,
        now: deps.now ?? Date.now,
      });
    }
    const updated = await findTransactionById(db, id);
    return c.json({ data: await transactionDetail(db, updated ?? next) });
  });

  /**
   * DELETE /v1/transactions/:id — delete the local transaction and its Firefly
   * III entry when one was posted. Firefly errors keep the local row intact.
   */
  routes.delete('/:id', async (c) => {
    const id = c.req.param('id');
    const db = c.env.DB;
    const transaction = await findTransactionById(db, id);
    if (!transaction) {
      throw new ApiError(404, 'transaction_not_found', `Transaction ${id} was not found`);
    }
    const sync = await findFireflySyncByTransactionId(db, id);
    let fireflyDeleted = false;
    if (sync?.fireflyTransactionId) {
      const instance = await findFireflyInstanceById(db, sync.instanceId);
      if (instance) {
        if (!c.env.TOKEN_ENCRYPTION_KEY?.trim()) {
          throw new ApiError(503, 'firefly_encryption_key_missing', 'TOKEN_ENCRYPTION_KEY is not configured');
        }
        let token: string;
        try {
          token = await decryptToken(instance.tokenCiphertext, c.env.TOKEN_ENCRYPTION_KEY);
        } catch (err) {
          throw new ApiError(
            503,
            'firefly_token_unavailable',
            err instanceof Error ? err.message : String(err),
          );
        }
        const client = createFireflyClient({ baseUrl: instance.baseUrl, token, fetch: deps.fetch });
        try {
          await client.deleteTransaction(sync.fireflyTransactionId);
          fireflyDeleted = true;
        } catch (err) {
          if (err instanceof FireflyClientError && err.status === 404) {
            fireflyDeleted = true;
          } else {
            throw new ApiError(
              502,
              'firefly_delete_failed',
              err instanceof Error ? err.message : String(err),
            );
          }
        }
      }
    }
    await db.prepare('DELETE FROM transactions WHERE id = ?').bind(id).run();
    return c.json({ data: { id, deleted: true, fireflyDeleted } });
  });

  /** POST /v1/transactions/:id/firefly-sync — retry syncing this expense to Firefly. */
  routes.post('/:id/firefly-sync', async (c) => {
    const id = c.req.param('id');
    const db = c.env.DB;
    const transaction = await findTransactionById(db, id);
    if (!transaction) {
      throw new ApiError(404, 'transaction_not_found', `Transaction ${id} was not found`);
    }
    const active = await findActiveFireflyInstance(db);
    if (!active) {
      throw new ApiError(409, 'firefly_not_configured', 'No active Firefly III instance is configured');
    }
    const sync = await syncTransactionToFirefly(c.env, id, {
      fetch: deps.fetch,
      now: deps.now ?? Date.now,
    });
    if (!sync) {
      throw new ApiError(409, 'firefly_sync_not_applicable', 'Transaction is not eligible for Firefly sync');
    }
    return c.json({ data: serializeFireflySync(sync) });
  });

  return routes;
}
