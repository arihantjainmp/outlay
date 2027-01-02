import type { TokenScope } from './agent';
import type { TransactionType } from './types';

export const USER_ROLES = ['user', 'super_admin'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export function isUserRole(value: unknown): value is UserRole {
  return typeof value === 'string' && (USER_ROLES as readonly string[]).includes(value);
}

export interface UserRecord {
  id: string;
  email: string;
  passwordHash: string;
  displayName: string | null;
  baseCurrency: string;
  role: UserRole;
  disabledAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface PublicUser {
  id: string;
  email: string;
  displayName: string | null;
  baseCurrency: string;
  role: UserRole;
  createdAt: string;
  updatedAt: string;
}

export interface ApiTokenRecord {
  id: string;
  userId: string;
  name: string;
  tokenPrefix: string;
  scopes: TokenScope[];
  lastUsedAt: number | null;
  createdAt: number;
}

export interface CategoryRecord {
  id: string;
  userId: string;
  name: string;
  slug: string;
  isSystem: boolean;
  source: string;
  createdAt: number;
  updatedAt: number;
}

export interface BudgetRecord {
  id: string;
  userId: string;
  categorySlug: string;
  amountMinor: number;
  alertThresholdPct: number;
  createdAt: number;
  updatedAt: number;
}

export interface BudgetOverrideRecord {
  budgetId: string;
  month: string;
  amountMinor: number;
  createdAt: number;
  updatedAt: number;
}

export interface FxRateRecord {
  id: string;
  userId: string;
  baseCurrency: string;
  quoteCurrency: string;
  rate: number;
  effectiveDate: number;
  createdAt: number;
  updatedAt: number;
}

export const RECURRING_FREQUENCIES = ['daily', 'weekly', 'monthly', 'yearly'] as const;
export type RecurringFrequency = (typeof RECURRING_FREQUENCIES)[number];

export interface RecurringRecord {
  id: string;
  userId: string;
  type: Exclude<TransactionType, 'unknown'>;
  amountMinor: number;
  currency: string;
  merchant: string | null;
  category: string | null;
  notes: string | null;
  tags: string[];
  account: string | null;
  cardLast4: string | null;
  reference: string | null;
  frequency: RecurringFrequency;
  nextRunAt: number;
  lastRunAt: number | null;
  active: boolean;
  createdAt: number;
  updatedAt: number;
}

export const DEFAULT_CATEGORIES: ReadonlyArray<{ name: string; slug: string }> = [
  { name: 'Groceries', slug: 'groceries' },
  { name: 'Dining', slug: 'dining' },
  { name: 'Transport', slug: 'transport' },
  { name: 'Shopping', slug: 'shopping' },
  { name: 'Bills & Utilities', slug: 'bills_utilities' },
  { name: 'Rent & Mortgage', slug: 'rent_mortgage' },
  { name: 'Health', slug: 'health' },
  { name: 'Entertainment', slug: 'entertainment' },
  { name: 'Travel', slug: 'travel' },
  { name: 'Education', slug: 'education' },
  { name: 'Subscriptions', slug: 'subscriptions' },
  { name: 'Fees', slug: 'fees' },
  { name: 'Transfers', slug: 'transfers' },
  { name: 'Uncategorized', slug: 'uncategorized' },
];

export const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

/** UTC month key (`YYYY-MM`) for an epoch-ms timestamp. */
export function monthKey(ms: number): string {
  const date = new Date(ms);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Validates a `YYYY-MM` month key and returns the UTC start/end range. */
export function parseMonth(
  value: string,
): { month: string; startMs: number; endMs: number } | null {
  if (!MONTH_PATTERN.test(value)) return null;
  const [yearText, monthText] = value.split('-');
  const year = Number(yearText);
  const month = Number(monthText);
  if (year < 2000 || year > 2100) return null;
  const startMs = Date.UTC(year, month - 1, 1);
  const endMs = Date.UTC(year, month, 1) - 1;
  return { month: value, startMs, endMs };
}

export function currentMonth(nowMs: number): string {
  return monthKey(nowMs);
}

/** Adds calendar months in UTC, clamping the day to the target month's last day. */
export function addMonthsUtc(ms: number, months: number): number {
  const date = new Date(ms);
  const targetYear = date.getUTCFullYear();
  const targetMonth = date.getUTCMonth() + months;
  const day = date.getUTCDate();
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const result = new Date(ms);
  result.setUTCFullYear(targetYear);
  result.setUTCMonth(targetMonth, Math.min(day, lastDay));
  return result.getTime();
}

export function addYearsUtc(ms: number, years: number): number {
  return addMonthsUtc(ms, years * 12);
}

/** Next occurrence for a recurring template. */
export function advanceRecurring(ms: number, frequency: RecurringFrequency): number {
  switch (frequency) {
    case 'daily':
      return ms + 86_400_000;
    case 'weekly':
      return ms + 7 * 86_400_000;
    case 'monthly':
      return addMonthsUtc(ms, 1);
    case 'yearly':
      return addYearsUtc(ms, 1);
  }
}

/** Normalizes a category name into a stable snake_case slug. */
export function categorySlug(value: string): string | null {
  const slug = value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return slug ? slug.slice(0, 60) : null;
}
