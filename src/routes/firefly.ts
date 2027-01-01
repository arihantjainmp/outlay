import { Hono } from 'hono';
import { z } from 'zod';
import {
  activateFireflyInstance,
  countFireflyCategories,
  createActiveFireflyInstance,
  deleteFireflyInstance,
  findFireflyInstanceById,
  listFireflyCategories,
  listFireflyInstances,
  listFireflySyncs,
  replaceFireflyCategories,
  updateFireflyConnectionState,
} from '../db/firefly';
import { findTransactionById } from '../db/transactions';
import type { AppDependencies } from '../deps';
import type { FireflyInstanceRecord } from '../domain/firefly';
import { ApiError } from '../http/errors';
import {
  serializeFireflyCategory,
  serializeFireflyInstance,
  serializeFireflySync,
  serializeTransaction,
} from '../http/serializers';
import type { AppContext } from '../http/types';
import { readJsonBody, validateInput } from '../http/validation';
import { createFireflyClient, FireflyClientError, normalizeFireflyBaseUrl } from '../integrations/firefly/client';
import { decryptToken, encryptToken } from '../integrations/firefly/crypto';

const createInstanceSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  baseUrl: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .refine((value) => normalizeFireflyBaseUrl(value) !== null, 'baseUrl must be an http(s) URL without query or hash'),
  token: z.string().trim().min(1).max(4096),
  sourceAccount: z.string().trim().min(1).max(255),
});

function describeFireflyError(err: unknown): string {
  if (err instanceof FireflyClientError || err instanceof Error) return err.message;
  return String(err);
}

export function createFireflyRoutes(deps: AppDependencies): Hono<AppContext> {
  const routes = new Hono<AppContext>();
  const fetchImpl = deps.fetch;
  const now = () => (deps.now ? deps.now() : Date.now());

  async function clientForInstance(env: { TOKEN_ENCRYPTION_KEY?: string }, instance: FireflyInstanceRecord) {
    if (!env.TOKEN_ENCRYPTION_KEY?.trim()) {
      throw new ApiError(503, 'firefly_encryption_key_missing', 'TOKEN_ENCRYPTION_KEY is not configured');
    }
    let token: string;
    try {
      token = await decryptToken(instance.tokenCiphertext, env.TOKEN_ENCRYPTION_KEY);
    } catch (err) {
      throw new ApiError(503, 'firefly_token_unavailable', describeFireflyError(err));
    }
    return createFireflyClient({ baseUrl: instance.baseUrl, token, fetch: fetchImpl });
  }

  /** POST /v1/firefly/instances — connect, fetch categories, and activate an instance. */
  routes.post('/instances', async (c) => {
    const input = validateInput(createInstanceSchema, await readJsonBody(c));
    if (!c.env.TOKEN_ENCRYPTION_KEY?.trim()) {
      throw new ApiError(503, 'firefly_encryption_key_missing', 'TOKEN_ENCRYPTION_KEY is not configured');
    }
    const baseUrl = normalizeFireflyBaseUrl(input.baseUrl);
    if (!baseUrl) throw new ApiError(400, 'validation_error', 'baseUrl is invalid');
    const client = createFireflyClient({ baseUrl, token: input.token, fetch: fetchImpl });
    let categories;
    try {
      categories = await client.listCategories();
    } catch (err) {
      throw new ApiError(502, 'firefly_connection_failed', describeFireflyError(err));
    }
    const tokenCiphertext = await encryptToken(input.token, c.env.TOKEN_ENCRYPTION_KEY);
    const createdAt = now();
    const instance: FireflyInstanceRecord = {
      id: crypto.randomUUID(),
      name: input.name,
      baseUrl,
      tokenCiphertext,
      sourceAccount: input.sourceAccount,
      isActive: true,
      lastConnectedAt: createdAt,
      lastError: null,
      createdAt,
      updatedAt: createdAt,
    };
    await createActiveFireflyInstance(c.env.DB, instance, categories);
    const stored = await findFireflyInstanceById(c.env.DB, instance.id);
    return c.json(
      {
        data: serializeFireflyInstance(stored ?? instance, categories.length),
        meta: { categoriesSynced: categories.length },
      },
      201,
    );
  });

  /** GET /v1/firefly/syncs — stored Firefly-posted transactions with local summary. */
  routes.get('/syncs', async (c) => {
    const syncs = await listFireflySyncs(c.env.DB);
    const data = [];
    for (const sync of syncs) {
      const transaction = await findTransactionById(c.env.DB, sync.transactionId);
      data.push({
        ...serializeFireflySync(sync),
        transaction: transaction ? serializeTransaction(transaction) : null,
      });
    }
    return c.json({ data });
  });

  /** GET /v1/firefly/instances — all instances, active first, without tokens. */
  routes.get('/instances', async (c) => {
    const instances = await listFireflyInstances(c.env.DB);
    const data = [];
    for (const instance of instances) {
      data.push(serializeFireflyInstance(instance, await countFireflyCategories(c.env.DB, instance.id)));
    }
    return c.json({ data });
  });

  /** GET /v1/firefly/instances/:id — instance config plus synced categories. */
  routes.get('/instances/:id', async (c) => {
    const id = c.req.param('id');
    const instance = await findFireflyInstanceById(c.env.DB, id);
    if (!instance) throw new ApiError(404, 'firefly_instance_not_found', `Firefly instance ${id} was not found`);
    const categories = await listFireflyCategories(c.env.DB, id);
    return c.json({
      data: {
        ...serializeFireflyInstance(instance, categories.length),
        categories: categories.map(serializeFireflyCategory),
      },
    });
  });

  /** GET /v1/firefly/instances/:id/categories — cached Firefly categories. */
  routes.get('/instances/:id/categories', async (c) => {
    const id = c.req.param('id');
    const instance = await findFireflyInstanceById(c.env.DB, id);
    if (!instance) throw new ApiError(404, 'firefly_instance_not_found', `Firefly instance ${id} was not found`);
    const categories = await listFireflyCategories(c.env.DB, id);
    return c.json({ data: categories.map(serializeFireflyCategory) });
  });

  /** POST /v1/firefly/instances/:id/test — verify credentials against Firefly. */
  routes.post('/instances/:id/test', async (c) => {
    const id = c.req.param('id');
    const instance = await findFireflyInstanceById(c.env.DB, id);
    if (!instance) throw new ApiError(404, 'firefly_instance_not_found', `Firefly instance ${id} was not found`);
    const checkedAt = now();
    try {
      const client = await clientForInstance(c.env, instance);
      const categories = await client.listCategories();
      await updateFireflyConnectionState(c.env.DB, id, { lastConnectedAt: checkedAt, lastError: null, now: checkedAt });
      return c.json({
        data: { ok: true, categoryCount: categories.length, checkedAt: new Date(checkedAt).toISOString() },
      });
    } catch (err) {
      const message = describeFireflyError(err);
      await updateFireflyConnectionState(c.env.DB, id, { lastError: message, now: checkedAt });
      if (err instanceof ApiError) throw err;
      throw new ApiError(502, 'firefly_connection_failed', message);
    }
  });

  /** POST /v1/firefly/instances/:id/sync-categories — refresh cached categories. */
  routes.post('/instances/:id/sync-categories', async (c) => {
    const id = c.req.param('id');
    const instance = await findFireflyInstanceById(c.env.DB, id);
    if (!instance) throw new ApiError(404, 'firefly_instance_not_found', `Firefly instance ${id} was not found`);
    const syncedAt = now();
    try {
      const client = await clientForInstance(c.env, instance);
      const categories = await client.listCategories();
      const stored = await replaceFireflyCategories(c.env.DB, id, categories, syncedAt);
      await updateFireflyConnectionState(c.env.DB, id, { lastConnectedAt: syncedAt, lastError: null, now: syncedAt });
      return c.json({
        data: {
          instanceId: id,
          count: stored.length,
          categories: stored.map(serializeFireflyCategory),
          syncedAt: new Date(syncedAt).toISOString(),
        },
      });
    } catch (err) {
      const message = describeFireflyError(err);
      await updateFireflyConnectionState(c.env.DB, id, { lastError: message, now: syncedAt });
      if (err instanceof ApiError) throw err;
      throw new ApiError(502, 'firefly_connection_failed', message);
    }
  });

  /** POST /v1/firefly/instances/:id/activate — make this instance the active one. */
  routes.post('/instances/:id/activate', async (c) => {
    const id = c.req.param('id');
    const activatedAt = now();
    const activated = await activateFireflyInstance(c.env.DB, id, activatedAt);
    if (!activated) throw new ApiError(404, 'firefly_instance_not_found', `Firefly instance ${id} was not found`);
    const instance = await findFireflyInstanceById(c.env.DB, id);
    return c.json({
      data: serializeFireflyInstance(instance!, await countFireflyCategories(c.env.DB, id)),
    });
  });

  /** DELETE /v1/firefly/instances/:id — remove an instance and its cached data. */
  routes.delete('/instances/:id', async (c) => {
    const id = c.req.param('id');
    const deleted = await deleteFireflyInstance(c.env.DB, id);
    if (!deleted) throw new ApiError(404, 'firefly_instance_not_found', `Firefly instance ${id} was not found`);
    return c.json({ data: { id, deleted: true } });
  });

  return routes;
}
