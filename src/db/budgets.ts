import type { BudgetOverrideRecord, BudgetRecord } from '../domain/tracker';

interface BudgetRow {
  id: string;
  user_id: string;
  category_slug: string;
  amount_minor: number;
  alert_threshold_pct: number;
  created_at: number;
  updated_at: number;
}

interface OverrideRow {
  budget_id: string;
  month: string;
  amount_minor: number;
  created_at: number;
  updated_at: number;
}

function mapBudgetRow(row: BudgetRow): BudgetRecord {
  return {
    id: row.id,
    userId: row.user_id,
    categorySlug: row.category_slug,
    amountMinor: row.amount_minor,
    alertThresholdPct: row.alert_threshold_pct,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapOverrideRow(row: OverrideRow): BudgetOverrideRecord {
  return {
    budgetId: row.budget_id,
    month: row.month,
    amountMinor: row.amount_minor,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listBudgets(db: D1Database, userId: string): Promise<BudgetRecord[]> {
  const { results } = await db
    .prepare('SELECT * FROM budgets WHERE user_id = ? ORDER BY category_slug ASC')
    .bind(userId)
    .all<BudgetRow>();
  return (results ?? []).map(mapBudgetRow);
}

export async function findBudgetById(
  db: D1Database,
  userId: string,
  id: string,
): Promise<BudgetRecord | null> {
  const row = await db
    .prepare('SELECT * FROM budgets WHERE user_id = ? AND id = ?')
    .bind(userId, id)
    .first<BudgetRow>();
  return row ? mapBudgetRow(row) : null;
}

export async function findBudgetByCategory(
  db: D1Database,
  userId: string,
  categorySlug: string,
): Promise<BudgetRecord | null> {
  const row = await db
    .prepare('SELECT * FROM budgets WHERE user_id = ? AND category_slug = ?')
    .bind(userId, categorySlug)
    .first<BudgetRow>();
  return row ? mapBudgetRow(row) : null;
}

export async function listBudgetOverrides(
  db: D1Database,
  budgetId: string,
): Promise<BudgetOverrideRecord[]> {
  const { results } = await db
    .prepare('SELECT * FROM budget_overrides WHERE budget_id = ? ORDER BY month DESC')
    .bind(budgetId)
    .all<OverrideRow>();
  return (results ?? []).map(mapOverrideRow);
}

export async function listOverridesForMonth(
  db: D1Database,
  userId: string,
  month: string,
): Promise<Record<string, BudgetOverrideRecord>> {
  const { results } = await db
    .prepare(
      `SELECT o.* FROM budget_overrides o
       JOIN budgets b ON b.id = o.budget_id
       WHERE b.user_id = ? AND o.month = ?`,
    )
    .bind(userId, month)
    .all<OverrideRow>();
  const byBudget: Record<string, BudgetOverrideRecord> = {};
  for (const row of results ?? []) byBudget[row.budget_id] = mapOverrideRow(row);
  return byBudget;
}

export async function createBudget(
  db: D1Database,
  record: BudgetRecord,
): Promise<BudgetRecord> {
  await db
    .prepare(
      `INSERT INTO budgets (id, user_id, category_slug, amount_minor, alert_threshold_pct, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      record.id,
      record.userId,
      record.categorySlug,
      record.amountMinor,
      record.alertThresholdPct,
      record.createdAt,
      record.updatedAt,
    )
    .run();
  return record;
}

export async function updateBudget(
  db: D1Database,
  record: BudgetRecord,
): Promise<BudgetRecord> {
  await db
    .prepare(
      `UPDATE budgets
       SET category_slug = ?, amount_minor = ?, alert_threshold_pct = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`,
    )
    .bind(
      record.categorySlug,
      record.amountMinor,
      record.alertThresholdPct,
      record.updatedAt,
      record.id,
      record.userId,
    )
    .run();
  return record;
}

export async function deleteBudget(db: D1Database, userId: string, id: string): Promise<boolean> {
  const result = await db
    .prepare('DELETE FROM budgets WHERE id = ? AND user_id = ?')
    .bind(id, userId)
    .run();
  return result.meta.changes > 0;
}

export async function upsertBudgetOverride(
  db: D1Database,
  input: { budgetId: string; month: string; amountMinor: number; now: number },
): Promise<BudgetOverrideRecord> {
  await db
    .prepare(
      `INSERT INTO budget_overrides (budget_id, month, amount_minor, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (budget_id, month) DO UPDATE SET
         amount_minor = excluded.amount_minor,
         updated_at = excluded.updated_at`,
    )
    .bind(input.budgetId, input.month, input.amountMinor, input.now, input.now)
    .run();
  const row = await db
    .prepare('SELECT * FROM budget_overrides WHERE budget_id = ? AND month = ?')
    .bind(input.budgetId, input.month)
    .first<OverrideRow>();
  if (!row) throw new Error('Budget override was not saved');
  return mapOverrideRow(row);
}

export async function deleteBudgetOverride(
  db: D1Database,
  budgetId: string,
  month: string,
): Promise<boolean> {
  const result = await db
    .prepare('DELETE FROM budget_overrides WHERE budget_id = ? AND month = ?')
    .bind(budgetId, month)
    .run();
  return result.meta.changes > 0;
}
