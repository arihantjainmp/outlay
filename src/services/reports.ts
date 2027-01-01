import { listBudgets, listOverridesForMonth } from '../db/budgets';
import { listCategories } from '../db/categories';
import { listFxRates, pickFxRate } from '../db/fx';
import { listTransactionMonths, listTransactionsInRange } from '../db/transactions';
import { currencyExponent, formatMinor } from '../domain/money';
import {
  addMonthsUtc,
  monthKey,
  parseMonth,
  type BudgetRecord,
  type FxRateRecord,
  type UserRecord,
} from '../domain/tracker';
import type { TransactionRecord } from '../domain/types';

export interface BudgetReport {
  id: string;
  categorySlug: string;
  categoryName: string | null;
  amountMinor: number;
  amount: string;
  isOverride: boolean;
  alertThresholdPct: number;
  spentMinor: number;
  spent: string;
  remainingMinor: number;
  remaining: string;
  percentUsed: number;
  status: 'ok' | 'warning' | 'exceeded';
}

export interface CategorySpend {
  category: string | null;
  categoryName: string;
  spendingMinor: number;
  spending: string;
  count: number;
}

export interface MonthlyReport {
  month: string;
  baseCurrency: string;
  spendingMinor: number;
  spending: string;
  transactionCount: number;
  budgetMinor: number;
  budget: string;
  budgetSpentMinor: number;
  budgetSpent: string;
  budgetRemainingMinor: number;
  budgetRemaining: string;
  byCategory: CategorySpend[];
  budgets: BudgetReport[];
  alerts: BudgetAlert[];
  unconverted: UnconvertedTransaction[];
}

export interface BudgetAlert {
  budgetId: string;
  categorySlug: string;
  categoryName: string | null;
  status: 'warning' | 'exceeded';
  percentUsed: number;
  spentMinor: number;
  amountMinor: number;
  remainingMinor: number;
  message: string;
}

export interface UnconvertedTransaction {
  transactionId: string;
  currency: string;
  amountMinor: number;
  transactionDate: string;
}

export interface DashboardSummary {
  spendingMinor: number;
  spending: string;
  previousSpendingMinor: number;
  previousSpending: string;
  changeMinor: number;
  changePct: number | null;
  averagePerDayMinor: number;
  averagePerDay: string;
  transactionCount: number;
  averageTransactionMinor: number;
  averageTransaction: string;
  budgetMinor: number;
  budget: string;
  budgetSpentMinor: number;
  budgetSpent: string;
  budgetRemainingMinor: number;
  budgetRemaining: string;
  budgetPercentUsed: number;
  budgetCount: number;
  unbudgetedMinor: number;
  unbudgeted: string;
  unbudgetedCount: number;
  largestCategory: {
    category: string | null;
    categoryName: string;
    spendingMinor: number;
    spending: string;
  } | null;
}

export interface DashboardCategorySpend {
  category: string | null;
  categoryName: string;
  spendingMinor: number;
  spending: string;
  count: number;
  sharePct: number;
  previousSpendingMinor: number;
  previousSpending: string;
  changeMinor: number;
  changePct: number | null;
  averageMinor: number;
  average: string;
}

export interface MerchantSpend {
  merchant: string;
  spendingMinor: number;
  spending: string;
  count: number;
  sharePct: number;
}

export interface DailySpending {
  date: string;
  spendingMinor: number;
  spending: string;
  count: number;
}

export interface ReportTrendPoint {
  month: string;
  spendingMinor: number;
  spending: string;
  budgetMinor: number;
  budget: string;
  transactionCount: number;
}

export interface DashboardReport {
  month: string;
  previousMonth: string;
  baseCurrency: string;
  elapsedDays: number;
  daysInMonth: number;
  availableMonths: string[];
  summary: DashboardSummary;
  byCategory: DashboardCategorySpend[];
  budgets: BudgetReport[];
  alerts: BudgetAlert[];
  merchants: MerchantSpend[];
  merchantCount: number;
  daily: DailySpending[];
  trend: ReportTrendPoint[];
  unconverted: UnconvertedTransaction[];
}

function convertMinor(
  amountMinor: number,
  fromCurrency: string,
  toCurrency: string,
  rate: number,
): number {
  if (fromCurrency === toCurrency) return amountMinor;
  const fromExponent = currencyExponent(fromCurrency);
  const toExponent = currencyExponent(toCurrency);
  const major = amountMinor / 10 ** fromExponent;
  return Math.round(major * rate * 10 ** toExponent);
}

/** Converts a transaction into the user's base currency using manual FX rates. */
export function convertTransactionMinor(
  transaction: TransactionRecord,
  baseCurrency: string,
  rates: FxRateRecord[],
): number | null {
  if (transaction.amountMinor === null) return null;
  if (transaction.currency === baseCurrency) return transaction.amountMinor;
  const rate = pickFxRate(rates, baseCurrency, transaction.currency, transaction.transactionDate);
  if (rate === null) return null;
  return convertMinor(transaction.amountMinor, transaction.currency, baseCurrency, rate);
}

function isSpendingType(type: TransactionRecord['type']): boolean {
  return type === 'expense' || type === 'fee' || type === 'cash_withdrawal';
}

function budgetStatus(
  spentMinor: number,
  amountMinor: number,
  thresholdPct: number,
): { status: BudgetReport['status']; percentUsed: number } {
  const percentUsed =
    amountMinor > 0
      ? Math.round((spentMinor / amountMinor) * 1000) / 10
      : spentMinor > 0
        ? 100
        : 0;
  if (spentMinor > amountMinor) return { status: 'exceeded', percentUsed };
  if (amountMinor > 0 && percentUsed >= thresholdPct) return { status: 'warning', percentUsed };
  return { status: 'ok', percentUsed };
}

function evaluateBudgets(
  budgets: BudgetRecord[],
  overrides: Record<string, { amountMinor: number }>,
  categoryNames: Record<string, string>,
  spendingByCategory: Record<string, number>,
  baseCurrency: string,
): BudgetReport[] {
  return budgets.map((budget) => {
    const override = overrides[budget.id];
    const effectiveAmount = override ? override.amountMinor : budget.amountMinor;
    const spentMinor = spendingByCategory[budget.categorySlug] ?? 0;
    const { status, percentUsed } = budgetStatus(spentMinor, effectiveAmount, budget.alertThresholdPct);
    return {
      id: budget.id,
      categorySlug: budget.categorySlug,
      categoryName: categoryNames[budget.categorySlug] ?? null,
      amountMinor: effectiveAmount,
      amount: formatMinor(effectiveAmount, baseCurrency),
      isOverride: Boolean(override),
      alertThresholdPct: budget.alertThresholdPct,
      spentMinor,
      spent: formatMinor(spentMinor, baseCurrency),
      remainingMinor: effectiveAmount - spentMinor,
      remaining: formatMinor(effectiveAmount - spentMinor, baseCurrency),
      percentUsed,
      status,
    };
  });
}

function alertsFromBudgets(budgets: BudgetReport[], baseCurrency: string): BudgetAlert[] {
  return budgets
    .filter((budget) => budget.status !== 'ok')
    .map((budget) => ({
      budgetId: budget.id,
      categorySlug: budget.categorySlug,
      categoryName: budget.categoryName,
      status: budget.status as 'warning' | 'exceeded',
      percentUsed: budget.percentUsed,
      spentMinor: budget.spentMinor,
      amountMinor: budget.amountMinor,
      remainingMinor: budget.remainingMinor,
      message:
        budget.status === 'exceeded'
          ? `${budget.categoryName ?? budget.categorySlug} is over budget (${budget.percentUsed}%): ${formatMinor(budget.spentMinor, baseCurrency)} spent of ${budget.amount} ${baseCurrency}`
          : `${budget.categoryName ?? budget.categorySlug} is at ${budget.percentUsed}% of its ${budget.amount} ${baseCurrency} budget`,
    }));
}

export async function buildMonthlyReport(
  db: D1Database,
  user: UserRecord,
  month: string,
): Promise<MonthlyReport | null> {
  const parsed = parseMonth(month);
  if (!parsed) return null;
  const baseCurrency = user.baseCurrency;
  const [transactions, budgets, overrides, categories, rates] = await Promise.all([
    listTransactionsInRange(db, user.id, parsed.startMs, parsed.endMs),
    listBudgets(db, user.id),
    listOverridesForMonth(db, user.id, parsed.month),
    listCategories(db, user.id),
    listFxRates(db, user.id, baseCurrency),
  ]);

  const categoryNames: Record<string, string> = {};
  for (const category of categories) categoryNames[category.slug] = category.name;

  const spendingByCategory: Record<string, number> = {};
  const categoryStats: Record<string, CategorySpend> = {};
  const unconverted: UnconvertedTransaction[] = [];
  let spendingMinor = 0;
  let counted = 0;

  for (const transaction of transactions) {
    if (transaction.status !== 'accepted') continue;
    if (!isSpendingType(transaction.type) && transaction.type !== 'refund') continue;
    const converted = convertTransactionMinor(transaction, baseCurrency, rates);
    if (converted === null) {
      unconverted.push({
        transactionId: transaction.id,
        currency: transaction.currency,
        amountMinor: transaction.amountMinor ?? 0,
        transactionDate: new Date(transaction.transactionDate).toISOString(),
      });
      continue;
    }
    counted += 1;
    const key = transaction.category ?? 'uncategorized';
    const name = transaction.category
      ? categoryNames[transaction.category] ?? transaction.category
      : 'Uncategorized';
    if (!categoryStats[key]) {
      categoryStats[key] = {
        category: transaction.category,
        categoryName: name,
        spendingMinor: 0,
        spending: '0',
        count: 0,
      };
    }
    const stats = categoryStats[key];
    stats.count += 1;

    const delta = transaction.type === 'refund' ? -converted : converted;
    spendingMinor += delta;
    spendingByCategory[key] = (spendingByCategory[key] ?? 0) + delta;
    stats.spendingMinor += delta;
  }

  for (const stats of Object.values(categoryStats)) {
    stats.spending = formatMinor(stats.spendingMinor, baseCurrency);
  }

  const budgetReports = evaluateBudgets(
    budgets,
    overrides,
    categoryNames,
    spendingByCategory,
    baseCurrency,
  );
  const budgetMinor = budgetReports.reduce((sum, budget) => sum + budget.amountMinor, 0);
  const budgetSpentMinor = budgetReports.reduce((sum, budget) => sum + budget.spentMinor, 0);

  return {
    month: parsed.month,
    baseCurrency,
    spendingMinor,
    spending: formatMinor(spendingMinor, baseCurrency),
    transactionCount: counted,
    budgetMinor,
    budget: formatMinor(budgetMinor, baseCurrency),
    budgetSpentMinor,
    budgetSpent: formatMinor(budgetSpentMinor, baseCurrency),
    budgetRemainingMinor: budgetMinor - budgetSpentMinor,
    budgetRemaining: formatMinor(budgetMinor - budgetSpentMinor, baseCurrency),
    byCategory: Object.values(categoryStats).sort(
      (a, b) => Math.abs(b.spendingMinor) - Math.abs(a.spendingMinor),
    ),
    budgets: budgetReports,
    alerts: alertsFromBudgets(budgetReports, baseCurrency),
    unconverted,
  };
}

export async function buildTrend(
  db: D1Database,
  user: UserRecord,
  toMonth: string,
  months: number,
): Promise<ReportTrendPoint[]> {
  const parsed = parseMonth(toMonth);
  if (!parsed) return [];
  const startMs = Date.UTC(Number(toMonth.slice(0, 4)), Number(toMonth.slice(5, 7)) - 1, 1);
  const result: ReportTrendPoint[] = [];
  for (let index = months - 1; index >= 0; index--) {
    const monthMs = addMonthsUtc(startMs, -index);
    const key = monthKey(monthMs);
    const report = await buildMonthlyReport(db, user, key);
    if (!report) continue;
    result.push({
      month: key,
      spendingMinor: report.spendingMinor,
      spending: report.spending,
      budgetMinor: report.budgetMinor,
      budget: report.budget,
      transactionCount: report.transactionCount,
    });
  }
  return result;
}

interface MonthBucket {
  spendingMinor: number;
  transactionCount: number;
  categories: Record<string, { category: string | null; spendingMinor: number; count: number }>;
  merchants: Record<string, { name: string; spendingMinor: number; count: number }>;
  daily: Record<string, { spendingMinor: number; count: number }>;
}

function createMonthBucket(): MonthBucket {
  return {
    spendingMinor: 0,
    transactionCount: 0,
    categories: {},
    merchants: {},
    daily: {},
  };
}

function roundPct(value: number): number {
  return Math.round(value * 10) / 10;
}

function percentChange(current: number, previous: number): number | null {
  if (previous === 0) return null;
  return roundPct(((current - previous) / Math.abs(previous)) * 100);
}

function categorySpendingMap(bucket: MonthBucket): Record<string, number> {
  const result: Record<string, number> = {};
  for (const [key, stat] of Object.entries(bucket.categories)) result[key] = stat.spendingMinor;
  return result;
}

/**
 * One-pass report dashboard for the reports page: selected month performance,
 * previous-month comparison, trend, daily calendar, category and merchant splits.
 */
export async function buildReportDashboard(
  db: D1Database,
  user: UserRecord,
  month: string,
  months: number,
  nowMs: number,
): Promise<DashboardReport | null> {
  const parsed = parseMonth(month);
  if (!parsed) return null;
  const baseCurrency = user.baseCurrency;
  const monthKeys: string[] = [];
  for (let index = months - 1; index >= 0; index--) {
    monthKeys.push(monthKey(addMonthsUtc(parsed.startMs, -index)));
  }
  const previousMonth = monthKey(addMonthsUtc(parsed.startMs, -1));
  const firstMonth = parseMonth(monthKeys[0]);
  const previousParsed = parseMonth(previousMonth);
  if (!firstMonth || !previousParsed) return null;
  const rangeStartMs = Math.min(firstMonth.startMs, previousParsed.startMs);

  const [transactions, budgets, overridesList, categories, rates, availableMonths] = await Promise.all([
    listTransactionsInRange(db, user.id, rangeStartMs, parsed.endMs),
    listBudgets(db, user.id),
    Promise.all(monthKeys.map((key) => listOverridesForMonth(db, user.id, key))),
    listCategories(db, user.id),
    listFxRates(db, user.id, baseCurrency),
    listTransactionMonths(db, user.id),
  ]);

  const categoryNames: Record<string, string> = {};
  for (const category of categories) categoryNames[category.slug] = category.name;

  const buckets: Record<string, MonthBucket> = {};
  const bucketFor = (key: string): MonthBucket => {
    if (!buckets[key]) buckets[key] = createMonthBucket();
    return buckets[key];
  };
  const unconverted: UnconvertedTransaction[] = [];

  for (const transaction of transactions) {
    if (transaction.status !== 'accepted') continue;
    if (!isSpendingType(transaction.type) && transaction.type !== 'refund') continue;
    const transactionMonth = monthKey(transaction.transactionDate);
    const converted = convertTransactionMinor(transaction, baseCurrency, rates);
    if (converted === null) {
      if (transactionMonth === parsed.month) {
        unconverted.push({
          transactionId: transaction.id,
          currency: transaction.currency,
          amountMinor: transaction.amountMinor ?? 0,
          transactionDate: new Date(transaction.transactionDate).toISOString(),
        });
      }
      continue;
    }

    const delta = transaction.type === 'refund' ? -converted : converted;
    const bucket = bucketFor(transactionMonth);
    bucket.spendingMinor += delta;
    bucket.transactionCount += 1;

    const categoryKey = transaction.category ?? 'uncategorized';
    if (!bucket.categories[categoryKey]) {
      bucket.categories[categoryKey] = {
        category: transaction.category,
        spendingMinor: 0,
        count: 0,
      };
    }
    bucket.categories[categoryKey].spendingMinor += delta;
    bucket.categories[categoryKey].count += 1;

    const merchantName = (transaction.merchant?.trim() || 'Unknown merchant').replace(/\s+/g, ' ');
    const merchantKey = merchantName.toLowerCase();
    if (!bucket.merchants[merchantKey]) {
      bucket.merchants[merchantKey] = { name: merchantName, spendingMinor: 0, count: 0 };
    }
    bucket.merchants[merchantKey].spendingMinor += delta;
    bucket.merchants[merchantKey].count += 1;

    const date = new Date(transaction.transactionDate);
    const dayKey = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
    if (!bucket.daily[dayKey]) bucket.daily[dayKey] = { spendingMinor: 0, count: 0 };
    bucket.daily[dayKey].spendingMinor += delta;
    bucket.daily[dayKey].count += 1;
  }

  const overridesByMonth: Record<string, Record<string, { amountMinor: number }>> = {};
  monthKeys.forEach((key, index) => {
    overridesByMonth[key] = overridesList[index];
  });

  const budgetRowsByMonth: Record<string, BudgetReport[]> = {};
  for (const key of monthKeys) {
    const bucket = buckets[key] ?? createMonthBucket();
    budgetRowsByMonth[key] = evaluateBudgets(
      budgets,
      overridesByMonth[key] ?? {},
      categoryNames,
      categorySpendingMap(bucket),
      baseCurrency,
    );
  }

  const selectedBucket = buckets[parsed.month] ?? createMonthBucket();
  const previousBucket = buckets[previousMonth] ?? createMonthBucket();
  const selectedBudgets = budgetRowsByMonth[parsed.month] ?? [];

  const positiveTotal = Object.values(selectedBucket.categories).reduce(
    (sum, stat) => sum + (stat.spendingMinor > 0 ? stat.spendingMinor : 0),
    0,
  );

  const byCategory: DashboardCategorySpend[] = Object.entries(selectedBucket.categories)
    .map(([key, stat]) => {
      const previousMinor = previousBucket.categories[key]?.spendingMinor ?? 0;
      const averageMinor = stat.count > 0 ? Math.round(stat.spendingMinor / stat.count) : 0;
      return {
        category: stat.category,
        categoryName: stat.category ? categoryNames[stat.category] ?? stat.category : 'Uncategorized',
        spendingMinor: stat.spendingMinor,
        spending: formatMinor(stat.spendingMinor, baseCurrency),
        count: stat.count,
        sharePct:
          stat.spendingMinor > 0 && positiveTotal > 0
            ? roundPct((stat.spendingMinor / positiveTotal) * 100)
            : 0,
        previousSpendingMinor: previousMinor,
        previousSpending: formatMinor(previousMinor, baseCurrency),
        changeMinor: stat.spendingMinor - previousMinor,
        changePct: percentChange(stat.spendingMinor, previousMinor),
        averageMinor,
        average: formatMinor(averageMinor, baseCurrency),
      };
    })
    .sort((a, b) => b.spendingMinor - a.spendingMinor);

  const merchants: MerchantSpend[] = Object.values(selectedBucket.merchants)
    .filter((merchant) => merchant.spendingMinor > 0)
    .sort((a, b) => b.spendingMinor - a.spendingMinor)
    .slice(0, 10)
    .map((merchant) => ({
      merchant: merchant.name,
      spendingMinor: merchant.spendingMinor,
      spending: formatMinor(merchant.spendingMinor, baseCurrency),
      count: merchant.count,
      sharePct: positiveTotal > 0 ? roundPct((merchant.spendingMinor / positiveTotal) * 100) : 0,
    }));

  const daysInMonth = new Date(
    Date.UTC(Number(parsed.month.slice(0, 4)), Number(parsed.month.slice(5, 7)), 0),
  ).getUTCDate();
  const currentKey = monthKey(nowMs);
  const elapsedDays =
    parsed.month === currentKey
      ? Math.max(1, new Date(nowMs).getUTCDate())
      : parsed.month > currentKey
        ? 0
        : daysInMonth;

  const daily: DailySpending[] = [];
  for (let day = 1; day <= daysInMonth; day++) {
    const date = `${parsed.month}-${String(day).padStart(2, '0')}`;
    const stat = selectedBucket.daily[date];
    const spendingMinor = stat?.spendingMinor ?? 0;
    daily.push({
      date,
      spendingMinor,
      spending: formatMinor(spendingMinor, baseCurrency),
      count: stat?.count ?? 0,
    });
  }

  const budgetMinor = selectedBudgets.reduce((sum, budget) => sum + budget.amountMinor, 0);
  const budgetSpentMinor = selectedBudgets.reduce((sum, budget) => sum + budget.spentMinor, 0);
  const budgetPercentUsed =
    budgetMinor > 0
      ? roundPct((budgetSpentMinor / budgetMinor) * 100)
      : budgetSpentMinor > 0
        ? 100
        : 0;
  const budgetedCategories = new Set(budgets.map((budget) => budget.categorySlug));
  let unbudgetedMinor = 0;
  let unbudgetedCount = 0;
  for (const [key, stat] of Object.entries(selectedBucket.categories)) {
    if (!budgetedCategories.has(key)) {
      unbudgetedMinor += stat.spendingMinor;
      unbudgetedCount += stat.count;
    }
  }

  const previousSpendingMinor = previousBucket.spendingMinor;
  const spendingMinor = selectedBucket.spendingMinor;
  const transactionCount = selectedBucket.transactionCount;
  const averagePerDayMinor = elapsedDays > 0 ? Math.round(spendingMinor / elapsedDays) : 0;
  const averageTransactionMinor =
    transactionCount > 0 ? Math.round(spendingMinor / transactionCount) : 0;
  const largest = byCategory.find((category) => category.spendingMinor > 0) ?? null;

  const trend: ReportTrendPoint[] = monthKeys.map((key) => {
    const bucket = buckets[key] ?? createMonthBucket();
    const budgetMinorForMonth = (budgetRowsByMonth[key] ?? []).reduce(
      (sum, budget) => sum + budget.amountMinor,
      0,
    );
    return {
      month: key,
      spendingMinor: bucket.spendingMinor,
      spending: formatMinor(bucket.spendingMinor, baseCurrency),
      budgetMinor: budgetMinorForMonth,
      budget: formatMinor(budgetMinorForMonth, baseCurrency),
      transactionCount: bucket.transactionCount,
    };
  });

  return {
    month: parsed.month,
    previousMonth,
    baseCurrency,
    elapsedDays,
    daysInMonth,
    availableMonths,
    summary: {
      spendingMinor,
      spending: formatMinor(spendingMinor, baseCurrency),
      previousSpendingMinor,
      previousSpending: formatMinor(previousSpendingMinor, baseCurrency),
      changeMinor: spendingMinor - previousSpendingMinor,
      changePct: percentChange(spendingMinor, previousSpendingMinor),
      averagePerDayMinor,
      averagePerDay: formatMinor(averagePerDayMinor, baseCurrency),
      transactionCount,
      averageTransactionMinor,
      averageTransaction: formatMinor(averageTransactionMinor, baseCurrency),
      budgetMinor,
      budget: formatMinor(budgetMinor, baseCurrency),
      budgetSpentMinor,
      budgetSpent: formatMinor(budgetSpentMinor, baseCurrency),
      budgetRemainingMinor: budgetMinor - budgetSpentMinor,
      budgetRemaining: formatMinor(budgetMinor - budgetSpentMinor, baseCurrency),
      budgetPercentUsed,
      budgetCount: selectedBudgets.length,
      unbudgetedMinor,
      unbudgeted: formatMinor(unbudgetedMinor, baseCurrency),
      unbudgetedCount,
      largestCategory: largest
        ? {
            category: largest.category,
            categoryName: largest.categoryName,
            spendingMinor: largest.spendingMinor,
            spending: largest.spending,
          }
        : null,
    },
    byCategory,
    budgets: selectedBudgets,
    alerts: alertsFromBudgets(selectedBudgets, baseCurrency),
    merchants,
    merchantCount: Object.keys(selectedBucket.merchants).length,
    daily,
    trend,
    unconverted,
  };
}
