import { Hono, type Context } from 'hono';
import { z } from 'zod';
import {
  claimMessageForReprocess,
  deleteMessage,
  findDuplicateMessage,
  findMessageById,
  insertMessage,
  listMessages,
} from '../db/messages';
import { listRunsForMessage } from '../db/pipeline-runs';
import { resolveProcessorDeps, type AppDependencies } from '../deps';
import { parseFilterTime, parseTimestampInput } from '../domain/dates';
import { sha256Hex } from '../domain/hash';
import { locationInputSchema, normalizeLocationInput } from '../domain/location';
import { MESSAGE_OUTCOMES, MESSAGE_STATUSES, type MessageRecord } from '../domain/types';
import { ApiError } from '../http/errors';
import { decodeCursor, encodeCursor } from '../http/pagination';
import { serializeMessage, serializeRun } from '../http/serializers';
import type { AppContext } from '../http/types';
import { parseQuery, readJsonBody, validateInput } from '../http/validation';
import { getMessageDetail } from '../services/message-detail';
import { processMessage, runClaimedMessage } from '../services/processor';

const MAX_METADATA_BYTES = 8192;

const submitMessageSchema = z.strictObject({
  sender: z.string().trim().min(1, 'sender must not be empty').max(200),
  body: z
    .string()
    .min(1, 'body must not be empty')
    .max(4096)
    .refine((value) => value.trim().length > 0, 'body must not be blank'),
  timestamp: z
    .union([z.number().finite(), z.string().trim().min(1).max(64)])
    .refine(
      (value) => parseTimestampInput(value) !== null,
      'timestamp must be an ISO 8601 string or epoch milliseconds between 2000 and 2100',
    ),
  location: locationInputSchema.optional(),
  metadata: z
    .record(z.string(), z.unknown())
    .refine(
      (value) => new TextEncoder().encode(JSON.stringify(value)).length <= MAX_METADATA_BYTES,
      `metadata must be at most ${MAX_METADATA_BYTES} bytes of JSON`,
    )
    .refine(
      (value) => value.location === undefined || (typeof value.location === 'string' && value.location.length <= 256),
      'metadata.location must be a string of at most 256 characters',
    )
    .optional(),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
});

const listMessagesQuerySchema = z.strictObject({
  status: z.enum(MESSAGE_STATUSES).optional(),
  outcome: z.enum(MESSAGE_OUTCOMES).optional(),
  sender: z.string().trim().min(1).max(200).optional(),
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

function isSyncRequest(c: Context): boolean {
  const value = c.req.query('sync');
  return value === 'true' || value === '1';
}

function logBackgroundError(messageId: string) {
  return (err: unknown) => {
    console.error(
      JSON.stringify({
        event: 'message.background_error',
        messageId,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
  };
}

async function respondDuplicate(
  c: Context<AppContext>,
  existing: MessageRecord,
  contentHash: string,
) {
  c.header('Location', `/v1/messages/${existing.id}`);
  return c.json(
    {
      data: await getMessageDetail(c.env.DB, existing.id, existing.userId),
      meta: {
        duplicate: true,
        matchedBy: existing.contentHash === contentHash ? 'content' : 'idempotency_key',
      },
    },
    200,
  );
}

export function createMessageRoutes(deps: AppDependencies): Hono<AppContext> {
  const routes = new Hono<AppContext>();

  /**
   * POST /v1/messages
   * Store an SMS and queue processing. Returns 202 with the pending message, or
   * 201 with the processed detail when `?sync=true`. Duplicates (same content
   * hash or idempotency key) return 200 with the existing message. Duplicates
   * are never reprocessed automatically; use the reprocess endpoint.
   */
  routes.post('/', async (c) => {
    const input = validateInput(submitMessageSchema, await readJsonBody(c));
    const db = c.env.DB;
    const userId = c.get('userId');
    const now = deps.now ? deps.now() : Date.now();
    const id = deps.generateId ? deps.generateId() : crypto.randomUUID();
    const receivedAt = parseTimestampInput(input.timestamp);
    if (receivedAt === null) {
      throw new ApiError(400, 'validation_error', 'timestamp is invalid');
    }

    const contentHash = await sha256Hex(`${input.sender}\n${receivedAt}\n${input.body}`);
    const idempotencyKey = input.idempotencyKey ?? null;

    const existing = await findDuplicateMessage(db, userId, contentHash, idempotencyKey);
    if (existing) return respondDuplicate(c, existing, contentHash);

    const metadata = input.metadata ?? null;
    const normalizedLocation = input.location === undefined ? null : normalizeLocationInput(input.location);
    const rawMetadataLocation = metadata?.location;
    const metadataLocation =
      typeof rawMetadataLocation === 'string' && rawMetadataLocation.trim() ? rawMetadataLocation.trim() : null;
    const location = normalizedLocation?.label ?? metadataLocation;
    const locationDetails = normalizedLocation?.details ?? null;

    try {
      await insertMessage(db, {
        id,
        userId,
        sender: input.sender,
        body: input.body,
        receivedAt,
        location,
        locationDetails,
        metadata,
        contentHash,
        idempotencyKey,
        createdAt: now,
      });
    } catch (err) {
      // Unique constraint race: another request stored the same message first.
      const raced = await findDuplicateMessage(db, userId, contentHash, idempotencyKey);
      if (raced) return respondDuplicate(c, raced, contentHash);
      throw err;
    }

    c.header('Location', `/v1/messages/${id}`);
    const processorDeps = resolveProcessorDeps(c.env, deps);

    if (isSyncRequest(c)) {
      await processMessage(c.env, id, processorDeps);
      return c.json({ data: await getMessageDetail(db, id, userId) }, 201);
    }

    const detail = await getMessageDetail(db, id, userId);
    c.executionCtx.waitUntil(processMessage(c.env, id, processorDeps).catch(logBackgroundError(id)));
    return c.json({ data: detail, meta: { queued: true } }, 202);
  });

  /** GET /v1/messages — newest first, keyset paginated, with filters. */
  routes.get('/', async (c) => {
    const query = parseQuery(c, listMessagesQuerySchema);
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
    const { items, hasMore, total } = await listMessages(c.env.DB, {
      userId: c.get('userId'),
      status: query.status,
      outcome: query.outcome,
      sender: query.sender,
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
      data: items.map(serializeMessage),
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

  /** GET /v1/messages/:id — message with current transaction and latest run. */
  routes.get('/:id', async (c) => {
    const id = c.req.param('id');
    const detail = await getMessageDetail(c.env.DB, id, c.get('userId'));
    if (!detail) throw new ApiError(404, 'message_not_found', `Message ${id} was not found`);
    return c.json({ data: detail });
  });

  /**
   * DELETE /v1/messages/:id
   * Deletes the raw SMS, its pipeline runs, and any SMS-derived transaction.
   */
  routes.delete('/:id', async (c) => {
    const id = c.req.param('id');
    const deleted = await deleteMessage(c.env.DB, id, c.get('userId'));
    if (!deleted) throw new ApiError(404, 'message_not_found', `Message ${id} was not found`);
    return c.json({
      data: {
        id: deleted.id,
        deleted: true,
        deletedTransactionId: deleted.deletedTransactionId,
      },
    });
  });

  /** GET /v1/messages/:id/runs — processing attempts, newest first. */
  routes.get('/:id/runs', async (c) => {
    const id = c.req.param('id');
    const message = await findMessageById(c.env.DB, id, c.get('userId'));
    if (!message) throw new ApiError(404, 'message_not_found', `Message ${id} was not found`);
    const runs = await listRunsForMessage(c.env.DB, id);
    return c.json({ data: runs.map(serializeRun) });
  });

  /**
   * POST /v1/messages/:id/reprocess
   * Re-runs the pipeline for a pending, completed, or failed message. Returns
   * 409 while another run is in progress. Supports `?sync=true`.
   */
  routes.post('/:id/reprocess', async (c) => {
    const id = c.req.param('id');
    const db = c.env.DB;
    const userId = c.get('userId');
    const message = await findMessageById(db, id, userId);
    if (!message) throw new ApiError(404, 'message_not_found', `Message ${id} was not found`);

    const processorDeps = resolveProcessorDeps(c.env, deps);
    const claimed = await claimMessageForReprocess(db, id, processorDeps.now());
    if (!claimed) {
      throw new ApiError(409, 'message_processing', `Message ${id} is currently being processed`);
    }

    if (isSyncRequest(c)) {
      await runClaimedMessage(c.env, id, processorDeps);
      return c.json({ data: await getMessageDetail(db, id, userId) });
    }

    c.executionCtx.waitUntil(
      runClaimedMessage(c.env, id, processorDeps).catch(logBackgroundError(id)),
    );
    return c.json({ data: await getMessageDetail(db, id, userId), meta: { queued: true } }, 202);
  });

  return routes;
}
