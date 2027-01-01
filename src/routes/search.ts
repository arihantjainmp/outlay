import { Hono } from 'hono';
import { z } from 'zod';
import { listCategories } from '../db/categories';
import { listMessages } from '../db/messages';
import { listTransactions } from '../db/transactions';
import type { AppDependencies } from '../deps';
import type { AppContext } from '../http/types';
import { parseQuery } from '../http/validation';
import { serializeMessage, serializeTransaction } from '../http/serializers';
import { serializeCategory } from './categories';

const searchQuerySchema = z.strictObject({
  q: z.string().trim().min(1).max(200),
  limit: z.coerce.number().int().min(1).max(20).optional(),
});

export function createSearchRoutes(_deps: AppDependencies = {}): Hono<AppContext> {
  const routes = new Hono<AppContext>();

  /** GET /v1/search?q=...&limit=8 — global search across transactions, messages, and categories. */
  routes.get('/', async (c) => {
    const query = parseQuery(c, searchQuerySchema);
    const limit = query.limit ?? 8;
    const userId = c.get('userId');
    const [transactions, messages, categories] = await Promise.all([
      listTransactions(c.env.DB, { userId, q: query.q, limit }),
      listMessages(c.env.DB, { userId, q: query.q, limit }),
      listCategories(c.env.DB, userId),
    ]);
    const needle = query.q.toLowerCase();
    const matchedCategories = categories
      .filter(
        (category) =>
          category.name.toLowerCase().includes(needle) || category.slug.toLowerCase().includes(needle),
      )
      .slice(0, limit);

    return c.json({
      data: {
        query: query.q,
        transactions: transactions.items.map(serializeTransaction),
        messages: messages.items.map(serializeMessage),
        categories: matchedCategories.map(serializeCategory),
      },
      meta: { limit },
    });
  });

  return routes;
}
