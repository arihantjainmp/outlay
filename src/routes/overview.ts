import { Hono } from 'hono';
import { countFireflyCategories, findActiveFireflyInstance } from '../db/firefly';
import { serializeFireflyInstance } from '../http/serializers';
import type { AppContext } from '../http/types';

interface MessageStatsRow {
  total: number;
  pending: number;
  processing: number;
  completed: number;
  failed: number;
}

interface OutcomeRow {
  outcome: string;
  count: number;
}

interface TransactionStatsRow {
  total: number;
  accepted: number;
  needs_review: number;
  rejected: number;
  accepted_expenses: number;
  accepted_income: number;
}

interface SyncStatusRow {
  status: string;
  count: number;
}

export function createOverviewRoutes(): Hono<AppContext> {
  const routes = new Hono<AppContext>();

  /** GET /v1/overview — aggregate counts for the dashboard overview. */
  routes.get('/', async (c) => {
    const db = c.env.DB;
    const [messageStats, outcomeRows, transactionStats, syncRows, activeInstance] = await Promise.all([
      db
        .prepare(
          `SELECT COUNT(*) AS total,
                  COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) AS pending,
                  COALESCE(SUM(CASE WHEN status = 'processing' THEN 1 ELSE 0 END), 0) AS processing,
                  COALESCE(SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END), 0) AS completed,
                  COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed
           FROM messages`,
        )
        .first<MessageStatsRow>(),
      db.prepare('SELECT outcome, COUNT(*) AS count FROM messages WHERE outcome IS NOT NULL GROUP BY outcome').all<OutcomeRow>(),
      db
        .prepare(
          `SELECT COUNT(*) AS total,
                  COALESCE(SUM(CASE WHEN status = 'accepted' THEN 1 ELSE 0 END), 0) AS accepted,
                  COALESCE(SUM(CASE WHEN status = 'needs_review' THEN 1 ELSE 0 END), 0) AS needs_review,
                  COALESCE(SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END), 0) AS rejected,
                  COALESCE(SUM(CASE WHEN type = 'expense' AND status = 'accepted' THEN 1 ELSE 0 END), 0) AS accepted_expenses,
                  COALESCE(SUM(CASE WHEN type = 'income' AND status = 'accepted' THEN 1 ELSE 0 END), 0) AS accepted_income
           FROM transactions`,
        )
        .first<TransactionStatsRow>(),
      db.prepare('SELECT status, COUNT(*) AS count FROM firefly_syncs GROUP BY status').all<SyncStatusRow>(),
      findActiveFireflyInstance(db),
    ]);

    const byOutcome: Record<string, number> = {
      accepted: 0,
      needs_review: 0,
      rejected: 0,
      not_transaction: 0,
    };
    for (const row of outcomeRows.results ?? []) byOutcome[row.outcome] = row.count;

    const syncs: Record<string, number> = { pending: 0, synced: 0, failed: 0, skipped: 0 };
    for (const row of syncRows.results ?? []) syncs[row.status] = row.count;

    const categoryCount = activeInstance ? await countFireflyCategories(db, activeInstance.id) : 0;

    return c.json({
      data: {
        messages: {
          total: messageStats?.total ?? 0,
          pending: messageStats?.pending ?? 0,
          processing: messageStats?.processing ?? 0,
          completed: messageStats?.completed ?? 0,
          failed: messageStats?.failed ?? 0,
          byOutcome,
        },
        transactions: {
          total: transactionStats?.total ?? 0,
          accepted: transactionStats?.accepted ?? 0,
          needsReview: transactionStats?.needs_review ?? 0,
          rejected: transactionStats?.rejected ?? 0,
          acceptedExpenses: transactionStats?.accepted_expenses ?? 0,
          acceptedIncome: transactionStats?.accepted_income ?? 0,
        },
        firefly: {
          activeInstance: activeInstance
            ? serializeFireflyInstance(activeInstance, categoryCount)
            : null,
          syncs: { ...syncs, total: Object.values(syncs).reduce((sum, count) => sum + count, 0) },
        },
      },
    });
  });

  return routes;
}
