import { Hono } from 'hono';
import type { AppDependencies } from '../deps';
import { currentMonth } from '../domain/tracker';
import type { AppContext } from '../http/types';
import { buildMonthlyReport } from '../services/reports';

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
}


export function createOverviewRoutes(deps: AppDependencies = {}): Hono<AppContext> {
  const routes = new Hono<AppContext>();
  const clock = () => (deps.now ? deps.now() : Date.now());

  /** GET /v1/overview — aggregate counts and current-month summary for the dashboard. */
  routes.get('/', async (c) => {
    const db = c.env.DB;
    const user = c.get('user');
    const userId = user.id;
    const [messageStats, outcomeRows, transactionStats, report] = await Promise.all([
      db
        .prepare(
          `SELECT COUNT(*) AS total,
                  COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) AS pending,
                  COALESCE(SUM(CASE WHEN status = 'processing' THEN 1 ELSE 0 END), 0) AS processing,
                  COALESCE(SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END), 0) AS completed,
                  COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed
           FROM messages WHERE user_id = ?`,
        )
        .bind(userId)
        .first<MessageStatsRow>(),
      db
        .prepare(
          'SELECT outcome, COUNT(*) AS count FROM messages WHERE user_id = ? AND outcome IS NOT NULL GROUP BY outcome',
        )
        .bind(userId)
        .all<OutcomeRow>(),
      db
        .prepare(
          `SELECT COUNT(*) AS total,
                  COALESCE(SUM(CASE WHEN status = 'accepted' THEN 1 ELSE 0 END), 0) AS accepted,
                  COALESCE(SUM(CASE WHEN status = 'needs_review' THEN 1 ELSE 0 END), 0) AS needs_review,
                  COALESCE(SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END), 0) AS rejected,
                  COALESCE(SUM(CASE WHEN type = 'expense' AND status = 'accepted' THEN 1 ELSE 0 END), 0) AS accepted_expenses
           FROM transactions WHERE user_id = ?`,
        )
        .bind(userId)
        .first<TransactionStatsRow>(),
      buildMonthlyReport(db, user, currentMonth(clock())),
    ]);

    const byOutcome: Record<string, number> = {
      accepted: 0,
      needs_review: 0,
      rejected: 0,
      not_transaction: 0,
    };
    for (const row of outcomeRows.results ?? []) byOutcome[row.outcome] = row.count;

    return c.json({
      data: {
        user: {
          id: user.id,
          email: user.email,
          displayName: user.displayName,
          baseCurrency: user.baseCurrency,
        },
        month: report?.month ?? currentMonth(clock()),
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
        },
        monthly: report
          ? {
              month: report.month,
              baseCurrency: report.baseCurrency,
              spendingMinor: report.spendingMinor,
              spending: report.spending,
              budgetMinor: report.budgetMinor,
              budget: report.budget,
              budgetSpentMinor: report.budgetSpentMinor,
              budgetSpent: report.budgetSpent,
              budgetRemainingMinor: report.budgetRemainingMinor,
              budgetRemaining: report.budgetRemaining,
              alerts: report.alerts,
              alertCount: report.alerts.length,
              unconvertedCount: report.unconverted.length,
            }
          : null,
      },
    });
  });

  return routes;
}
