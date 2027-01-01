import { env as testEnv } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { AppEnv } from '../src/env';
import type { AppHono } from '../src/http/types';
import {
  api,
  classificationResponse,
  createFakeAi,
  decisionResponse,
  extractionResponse,
  makeEnv,
  noSleep,
  resetDatabase,
  TRANSACTION_SMS,
} from './helpers';

interface AuthData {
  user: { id: string; email: string; baseCurrency: string };
  token: string;
}

interface CategoryData {
  id: string;
  name: string;
  slug: string;
  isSystem: boolean;
}

interface TransactionData {
  id: string;
  source: string;
  type: string;
  amountMinor: number;
  currency: string;
  merchant: string | null;
  category: string | null;
  notes: string | null;
  tags: string[];
  transactionDate: string;
}

interface BudgetItem {
  id: string;
  categorySlug: string;
  categoryName: string | null;
  amountMinor: number;
  spentMinor: number;
  remainingMinor: number;
  percentUsed: number;
  status: string;
  isOverride: boolean;
}

interface MonthlyReportData {
  month: string;
  baseCurrency: string;
  spendingMinor: number;
  budgetMinor: number;
  budgetSpentMinor: number;
  budgets: BudgetItem[];
  alerts: Array<{ categorySlug: string; status: string }>;
  byCategory: Array<{ category: string | null; spendingMinor: number }>;
  unconverted: Array<{ currency: string }>;
}

interface RecurringData {
  id: string;
  nextRunAt: string;
  active: boolean;
}

let clockNow = Date.parse('2027-02-20T12:00:00Z');
const clock = () => clockNow;

async function registerUser(
  app: AppHono,
  env: AppEnv,
  email: string,
  baseCurrency = 'USD',
): Promise<AuthData> {
  const res = await api<{ data: AuthData }>(app, env, 'POST', '/v1/auth/register', {
    auth: false,
    body: { email, password: 'correct-horse-battery', baseCurrency },
  });
  expect(res.res.status).toBe(201);
  return res.json.data;
}

describe('built-in tracker', () => {
  beforeEach(async () => {
    clockNow = Date.parse('2027-02-20T12:00:00Z');
    await resetDatabase(testEnv.DB);
  });

  it('supports registration, login, sessions, API tokens, and profile settings', async () => {
    const app = createApp({ now: clock });
    const env = makeEnv();
    const auth = await registerUser(app, env, 'Alice@Example.com', 'EUR');
    expect(auth.user.email).toBe('alice@example.com');
    expect(auth.user.baseCurrency).toBe('EUR');
    expect(auth.token).toMatch(/^outlay_s_/);

    const me = await api<{ data: { email: string; baseCurrency: string } }>(app, env, 'GET', '/v1/auth/me', {
      auth: false,
      headers: { authorization: `Bearer ${auth.token}` },
    });
    expect(me.res.status).toBe(200);
    expect(me.json.data.email).toBe('alice@example.com');

    const duplicate = await api(app, env, 'POST', '/v1/auth/register', {
      auth: false,
      body: { email: 'alice@example.com', password: 'correct-horse-battery' },
    });
    expect(duplicate.res.status).toBe(409);

    const defaultUser = await api<{ data: AuthData }>(app, env, 'POST', '/v1/auth/register', {
      auth: false,
      body: { email: 'default@example.com', password: 'correct-horse-battery' },
    });
    expect(defaultUser.res.status).toBe(201);
    expect(defaultUser.json.data.user.baseCurrency).toBe('INR');

    const wrong = await api(app, env, 'POST', '/v1/auth/login', {
      auth: false,
      body: { email: 'alice@example.com', password: 'wrong-password' },
    });
    expect(wrong.res.status).toBe(401);

    const login = await api<{ data: AuthData }>(app, env, 'POST', '/v1/auth/login', {
      auth: false,
      body: { email: 'alice@example.com', password: 'correct-horse-battery' },
    });
    expect(login.res.status).toBe(200);
    const cookie = login.res.headers.get('set-cookie');
    expect(cookie).toContain('outlay_session=');

    const viaCookie = await api<{ data: { email: string } }>(app, env, 'GET', '/v1/auth/me', {
      auth: false,
      headers: { cookie: cookie?.split(';')[0] ?? '' },
    });
    expect(viaCookie.json.data.email).toBe('alice@example.com');

    const tokenRes = await api<{ data: { id: string; token: string; tokenPrefix: string } }>(
      app,
      env,
      'POST',
      '/v1/auth/tokens',
      { auth: false, headers: { authorization: `Bearer ${auth.token}` }, body: { name: 'Shortcut' } },
    );
    expect(tokenRes.res.status).toBe(201);
    expect(tokenRes.json.data.token).toMatch(/^outlay_/);
    expect(tokenRes.json.data.tokenPrefix.length).toBeGreaterThan(4);

    const viaToken = await api<{ data: { email: string } }>(app, env, 'GET', '/v1/auth/me', {
      auth: false,
      headers: { authorization: `Bearer ${tokenRes.json.data.token}` },
    });
    expect(viaToken.json.data.email).toBe('alice@example.com');

    const tokens = await api<{
      data: Array<{ id: string; token?: string }>;
      pagination: { total: number; page: number; totalPages: number };
    }>(app, env, 'GET', '/v1/auth/tokens?limit=25&page=1', {
      auth: false,
      headers: { authorization: `Bearer ${auth.token}` },
    });
    expect(tokens.json.data).toHaveLength(1);
    expect(tokens.json.data[0].token).toBeUndefined();
    expect(tokens.json.pagination).toEqual({ page: 1, limit: 25, total: 1, totalPages: 1, hasNext: false, hasPrevious: false });

    const revoked = await api(app, env, 'DELETE', `/v1/auth/tokens/${tokenRes.json.data.id}`, {
      auth: false,
      headers: { authorization: `Bearer ${auth.token}` },
    });
    expect(revoked.res.status).toBe(200);
    const afterRevoke = await api(app, env, 'GET', '/v1/auth/me', {
      auth: false,
      headers: { authorization: `Bearer ${tokenRes.json.data.token}` },
    });
    expect(afterRevoke.res.status).toBe(401);

    const patched = await api<{ data: { displayName: string; baseCurrency: string } }>(
      app,
      env,
      'PATCH',
      '/v1/auth/me',
      {
        auth: false,
        headers: { authorization: `Bearer ${auth.token}` },
        body: { displayName: 'Alice', baseCurrency: 'GBP' },
      },
    );
    expect(patched.json.data).toMatchObject({ displayName: 'Alice', baseCurrency: 'GBP' });

    const categories = await api<{ data: CategoryData[]; pagination: { total: number } }>(
      app,
      env,
      'GET',
      '/v1/categories?limit=25&page=1',
      { auth: false, headers: { authorization: `Bearer ${auth.token}` } },
    );
    expect(categories.json.data.some((category) => category.slug === 'groceries')).toBe(true);
    expect(categories.json.data.find((category) => category.slug === 'uncategorized')?.isSystem).toBe(true);
    expect(categories.json.pagination.total).toBeGreaterThanOrEqual(14);

    const logout = await api(app, env, 'POST', '/v1/auth/logout', {
      auth: false,
      headers: { authorization: `Bearer ${auth.token}` },
    });
    expect(logout.res.status).toBe(200);
    const afterLogout = await api(app, env, 'GET', '/v1/auth/me', {
      auth: false,
      headers: { authorization: `Bearer ${auth.token}` },
    });
    expect(afterLogout.res.status).toBe(401);
  });

  it('isolates users and supports category CRUD with reference updates', async () => {
    const app = createApp({ now: clock });
    const env = makeEnv();
    const alice = await registerUser(app, env, 'alice@example.com');
    const bob = await registerUser(app, env, 'bob@example.com');
    const aliceAuth = { authorization: `Bearer ${alice.token}` };
    const bobAuth = { authorization: `Bearer ${bob.token}` };

    const created = await api<{ data: CategoryData }>(app, env, 'POST', '/v1/categories', {
      auth: false,
      headers: aliceAuth,
      body: { name: 'Coffee' },
    });
    expect(created.res.status).toBe(201);
    expect(created.json.data.slug).toBe('coffee');

    const fetchedCategory = await api<{ data: CategoryData }>(
      app,
      env,
      'GET',
      `/v1/categories/${created.json.data.id}`,
      { auth: false, headers: aliceAuth },
    );
    expect(fetchedCategory.res.status).toBe(200);
    expect(fetchedCategory.json.data.name).toBe('Coffee');
    const categoryPage = await api<{
      data: CategoryData[];
      pagination: { page: number; total: number; totalPages: number; hasNext: boolean; hasPrevious: boolean };
    }>(app, env, 'GET', '/v1/categories?limit=5&page=2', { auth: false, headers: aliceAuth });
    expect(categoryPage.json.data).toHaveLength(5);
    expect(categoryPage.json.pagination).toMatchObject({
      page: 2,
      total: 15,
      totalPages: 3,
      hasNext: true,
      hasPrevious: true,
    });

    const conflict = await api(app, env, 'POST', '/v1/categories', {
      auth: false,
      headers: aliceAuth,
      body: { name: 'Coffee' },
    });
    expect(conflict.res.status).toBe(409);

    const manual = await api<{ data: TransactionData }>(app, env, 'POST', '/v1/transactions', {
      auth: false,
      headers: aliceAuth,
      body: { type: 'expense', amount: '12.50', merchant: 'Blue Bottle', category: 'coffee', tags: ['work'] },
    });
    expect(manual.res.status).toBe(201);
    expect(manual.json.data.source).toBe('manual');
    expect(manual.json.data.category).toBe('coffee');

    const bobList = await api<{ data: TransactionData[] }>(app, env, 'GET', '/v1/transactions', {
      auth: false,
      headers: bobAuth,
    });
    expect(bobList.json.data).toEqual([]);
    const bobGet = await api(app, env, 'GET', `/v1/transactions/${manual.json.data.id}`, {
      auth: false,
      headers: bobAuth,
    });
    expect(bobGet.res.status).toBe(404);

    const renamed = await api<{ data: CategoryData }>(
      app,
      env,
      'PATCH',
      `/v1/categories/${created.json.data.id}`,
      { auth: false, headers: aliceAuth, body: { name: 'Coffee Shops' } },
    );
    expect(renamed.json.data.slug).toBe('coffee_shops');
    const afterRename = await api<{ data: TransactionData }>(
      app,
      env,
      'GET',
      `/v1/transactions/${manual.json.data.id}`,
      { auth: false, headers: aliceAuth },
    );
    expect(afterRename.json.data.category).toBe('coffee_shops');

    const system = await api<{ data: CategoryData[] }>(app, env, 'GET', '/v1/categories', {
      auth: false,
      headers: aliceAuth,
    });
    const uncategorized = system.json.data.find((category) => category.slug === 'uncategorized');
    expect(uncategorized).toBeTruthy();
    const blocked = await api(app, env, 'DELETE', `/v1/categories/${uncategorized?.id}`, {
      auth: false,
      headers: aliceAuth,
    });
    expect(blocked.res.status).toBe(409);

    const deleted = await api<{ data: { transactionsUpdated: number } }>(
      app,
      env,
      'DELETE',
      `/v1/categories/${created.json.data.id}`,
      { auth: false, headers: aliceAuth },
    );
    expect(deleted.res.status).toBe(200);
    expect(deleted.json.data.transactionsUpdated).toBe(1);
    const detached = await api<{ data: TransactionData }>(
      app,
      env,
      'GET',
      `/v1/transactions/${manual.json.data.id}`,
      { auth: false, headers: aliceAuth },
    );
    expect(detached.json.data.category).toBeNull();
  });

  it('creates, searches, edits, and deletes manual transactions', async () => {
    const app = createApp({ now: clock });
    const env = makeEnv();
    const auth = await registerUser(app, env, 'alice@example.com');
    const headers = { authorization: `Bearer ${auth.token}` };

    const created = await api<{ data: TransactionData }>(app, env, 'POST', '/v1/transactions', {
      auth: false,
      headers,
      body: {
        type: 'expense',
        amount: '42.75',
        merchant: 'Trader Joe\'s',
        category: 'groceries',
        notes: 'Weekly shop',
        tags: ['food', 'weekly'],
        transactionDate: '2027-02-14',
      },
    });
    expect(created.res.status).toBe(201);
    expect(created.json.data.amountMinor).toBe(4275);
    expect(created.json.data.tags).toEqual(['food', 'weekly']);

    const bySearch = await api<{ data: TransactionData[] }>(
      app,
      env,
      'GET',
      '/v1/transactions?q=weekly',
      { auth: false, headers },
    );
    expect(bySearch.json.data).toHaveLength(1);
    const byTag = await api<{ data: TransactionData[] }>(app, env, 'GET', '/v1/transactions?tag=work', {
      auth: false,
      headers,
    });
    expect(byTag.json.data).toEqual([]);

    const patched = await api<{ data: TransactionData }>(
      app,
      env,
      'PATCH',
      `/v1/transactions/${created.json.data.id}`,
      {
        auth: false,
        headers,
        body: { amount: '45.00', notes: 'Updated note', tags: ['food'], type: 'refund' },
      },
    );
    expect(patched.res.status).toBe(200);
    expect(patched.json.data).toMatchObject({
      amountMinor: 4500,
      notes: 'Updated note',
      tags: ['food'],
      type: 'refund',
    });

    const removed = await api(app, env, 'DELETE', `/v1/transactions/${created.json.data.id}`, {
      auth: false,
      headers,
    });
    expect(removed.res.status).toBe(200);
    const after = await api(app, env, 'GET', `/v1/transactions/${created.json.data.id}`, {
      auth: false,
      headers,
    });
    expect(after.res.status).toBe(404);
  });

  it('makes manual transaction creation idempotent with Idempotency-Key', async () => {
    const app = createApp({ now: clock });
    const env = makeEnv();
    const auth = await registerUser(app, env, 'alice@example.com');
    const headers = { authorization: `Bearer ${auth.token}`, 'idempotency-key': 'manual-tx-1' };
    const body = { type: 'expense', amount: '19.99', merchant: 'Corner Shop', category: 'groceries' };

    const first = await api<{ data: TransactionData; meta?: { duplicate: boolean } }>(
      app,
      env,
      'POST',
      '/v1/transactions',
      { auth: false, headers, body },
    );
    expect(first.res.status).toBe(201);
    expect(first.json.meta).toBeUndefined();

    const replay = await api<{ data: TransactionData; meta?: { duplicate: boolean; matchedBy: string } }>(
      app,
      env,
      'POST',
      '/v1/transactions',
      { auth: false, headers, body },
    );
    expect(replay.res.status).toBe(200);
    expect(replay.json.meta).toEqual({ duplicate: true, matchedBy: 'idempotency_key' });
    expect(replay.json.data.id).toBe(first.json.data.id);

    const conflict = await api<{ error: { code: string } }>(app, env, 'POST', '/v1/transactions', {
      auth: false,
      headers,
      body: { ...body, amount: '20.99' },
    });
    expect(conflict.res.status).toBe(409);
    expect(conflict.json.error.code).toBe('idempotency_conflict');

    const listed = await api<{ data: TransactionData[] }>(app, env, 'GET', '/v1/transactions', {
      auth: false,
      headers: { authorization: `Bearer ${auth.token}` },
    });
    expect(listed.json.data).toHaveLength(1);
    expect(listed.json.data[0].id).toBe(first.json.data.id);
  });

  it('tracks monthly budgets with overrides, FX conversion, alerts, and reports', async () => {
    const app = createApp({ now: clock });
    const env = makeEnv();
    const auth = await registerUser(app, env, 'alice@example.com', 'USD');
    const headers = { authorization: `Bearer ${auth.token}` };

    const groceriesBudget = await api<{ data: BudgetItem }>(app, env, 'POST', '/v1/budgets', {
      auth: false,
      headers,
      body: { category: 'groceries', amount: '100', alertThresholdPct: 80 },
    });
    expect(groceriesBudget.res.status).toBe(201);
    expect(groceriesBudget.json.data.amountMinor).toBe(10000);

    const diningBudget = await api<{ data: BudgetItem }>(app, env, 'POST', '/v1/budgets', {
      auth: false,
      headers,
      body: { category: 'dining', amount: '20' },
    });
    const budgetId = diningBudget.json.data.id;

    // Manual USD spending: $60 groceries + $25 dining (over budget)
    for (const body of [
      { type: 'expense', amount: '60', merchant: 'Whole Foods', category: 'groceries', transactionDate: '2027-02-05' },
      { type: 'expense', amount: '25', merchant: 'Cafe', category: 'dining', transactionDate: '2027-02-06' },
    ]) {
      const res = await api(app, env, 'POST', '/v1/transactions', { auth: false, headers, body });
      expect(res.res.status).toBe(201);
    }

    // INR expense: 1000 INR with manual rate 0.012 -> $12 groceries.
    const inr = await api<{ data: TransactionData }>(app, env, 'POST', '/v1/transactions', {
      auth: false,
      headers,
      body: {
        type: 'expense',
        amount: '1000',
        currency: 'INR',
        merchant: 'Local Market',
        category: 'groceries',
        transactionDate: '2027-02-10',
      },
    });
    expect(inr.res.status).toBe(201);
    const rateRes = await api(app, env, 'PUT', '/v1/fx-rates/INR', {
      auth: false,
      headers,
      body: { rate: 0.012, effectiveDate: '2027-02-01' },
    });
    expect(rateRes.res.status).toBe(201);
    const rates = await api<{
      data: Array<{ id: string; quoteCurrency: string }>;
      pagination: { total: number; page: number };
    }>(app, env, 'GET', '/v1/fx-rates?limit=25&page=1', { auth: false, headers });
    expect(rates.json.data[0].quoteCurrency).toBe('INR');
    expect(rates.json.pagination).toMatchObject({ total: 1, page: 1 });
    const fetchedRate = await api<{ data: { quoteCurrency: string; rate: number } }>(
      app,
      env,
      'GET',
      `/v1/fx-rates/${rates.json.data[0].id}`,
      { auth: false, headers },
    );
    expect(fetchedRate.res.status).toBe(200);
    expect(fetchedRate.json.data).toMatchObject({ quoteCurrency: 'INR', rate: 0.012 });

    const feb = await api<{ data: MonthlyReportData }>(app, env, 'GET', '/v1/reports/monthly?month=2027-02', {
      auth: false,
      headers,
    });
    expect(feb.res.status).toBe(200);
    expect(feb.json.data.baseCurrency).toBe('USD');
    expect(feb.json.data.spendingMinor).toBe(9700); // 60 + 25 + 12 dollars
    expect(feb.json.data.unconverted).toEqual([]);

    const groceries = feb.json.data.budgets.find((budget) => budget.categorySlug === 'groceries');
    expect(groceries).toMatchObject({
      amountMinor: 10000,
      spentMinor: 7200,
      remainingMinor: 2800,
      percentUsed: 72,
      status: 'ok',
    });
    const dining = feb.json.data.budgets.find((budget) => budget.categorySlug === 'dining');
    expect(dining).toMatchObject({ spentMinor: 2500, remainingMinor: -500, status: 'exceeded' });
    expect(feb.json.data.budgetSpentMinor).toBe(9700);
    expect(feb.json.data.alerts.map((alert) => alert.categorySlug)).toEqual(['dining']);

    // Per-month override drops groceries limit to $70 -> warning (72% < 80? no; use $60 -> 120% exceeded)
    const override = await api<{ data: { amountMinor: number } }>(
      app,
      env,
      'PUT',
      `/v1/budgets/${groceries?.id}/overrides/2027-02`,
      { auth: false, headers, body: { amount: '60' } },
    );
    expect(override.res.status).toBe(200);
    const detail = await api<{ data: BudgetItem }>(
      app,
      env,
      'GET',
      `/v1/budgets/${groceries?.id}?month=2027-02`,
      { auth: false, headers },
    );
    expect(detail.res.status).toBe(200);
    expect(detail.json.data).toMatchObject({ categorySlug: 'groceries', amountMinor: 6000, isOverride: true });
    const overrides = await api<{ data: Array<{ month: string; amountMinor: number }> }>(
      app,
      env,
      'GET',
      `/v1/budgets/${groceries?.id}/overrides`,
      { auth: false, headers },
    );
    expect(overrides.json.data).toEqual([expect.objectContaining({ month: '2027-02', amountMinor: 6000 })]);
    const overridden = await api<{ data: BudgetItem[]; pagination: { total: number } }>(
      app,
      env,
      'GET',
      '/v1/budgets?month=2027-02',
      { auth: false, headers },
    );
    expect(overridden.json.pagination.total).toBe(2);
    const budgetPage = await api<{
      data: BudgetItem[];
      pagination: { page: number; totalPages: number; hasNext: boolean; hasPrevious: boolean };
    }>(app, env, 'GET', '/v1/budgets?month=2027-02&limit=1&page=2', { auth: false, headers });
    expect(budgetPage.json.data).toHaveLength(1);
    expect(budgetPage.json.pagination).toMatchObject({ page: 2, totalPages: 2, hasNext: false, hasPrevious: true });
    const updatedGroceries = overridden.json.data.find((budget) => budget.categorySlug === 'groceries');
    expect(updatedGroceries).toMatchObject({
      amountMinor: 6000,
      isOverride: true,
      status: 'exceeded',
      percentUsed: 120,
    });

    // March has no override and no spending; template limit restored.
    const march = await api<{ data: BudgetItem[] }>(app, env, 'GET', '/v1/budgets?month=2027-03', {
      auth: false,
      headers,
    });
    expect(march.json.data.find((budget) => budget.categorySlug === 'groceries')).toMatchObject({
      amountMinor: 10000,
      isOverride: false,
      spentMinor: 0,
      status: 'ok',
    });

    const alerts = await api<{ data: Array<{ categorySlug: string }> }>(
      app,
      env,
      'GET',
      '/v1/budgets/alerts?month=2027-02',
      { auth: false, headers },
    );
    expect(alerts.json.data.map((alert) => alert.categorySlug).sort()).toEqual(['dining', 'groceries']);

    await api(app, env, 'DELETE', `/v1/budgets/${budgetId}/overrides/2027-02`, { auth: false, headers });
    const trend = await api<{ data: Array<{ month: string; spendingMinor: number }> }>(
      app,
      env,
      'GET',
      '/v1/reports/trend?toMonth=2027-02&months=2',
      { auth: false, headers },
    );
    expect(trend.json.data.map((point) => point.month)).toEqual(['2027-01', '2027-02']);
    expect(trend.json.data[1].spendingMinor).toBe(9700);

    // Missing FX rate excludes foreign transactions and reports them as unconverted.
    await api(app, env, 'POST', '/v1/transactions', {
      auth: false,
      headers,
      body: { type: 'expense', amount: '50', currency: 'EUR', category: 'groceries', transactionDate: '2027-02-11' },
    });
    const withMissing = await api<{ data: MonthlyReportData }>(app, env, 'GET', '/v1/reports/monthly?month=2027-02', {
      auth: false,
      headers,
    });
    expect(withMissing.json.data.unconverted).toHaveLength(1);
    expect(withMissing.json.data.unconverted[0].currency).toBe('EUR');
  });

  it('builds a visual report dashboard with comparisons, budgets, daily and merchant splits', async () => {
    const app = createApp({ now: clock });
    const env = makeEnv();
    const auth = await registerUser(app, env, 'alice@example.com', 'USD');
    const headers = { authorization: `Bearer ${auth.token}` };

    for (const budget of [
      { category: 'groceries', amount: '100', alertThresholdPct: 80 },
      { category: 'dining', amount: '20' },
    ]) {
      const res = await api(app, env, 'POST', '/v1/budgets', { auth: false, headers, body: budget });
      expect(res.res.status).toBe(201);
    }

    const transactions = [
      { type: 'expense', amount: '40', merchant: 'Whole Foods', category: 'groceries', transactionDate: '2027-01-15' },
      { type: 'expense', amount: '60', merchant: 'Whole Foods', category: 'groceries', transactionDate: '2027-02-05' },
      { type: 'expense', amount: '25', merchant: 'Cafe', category: 'dining', transactionDate: '2027-02-06' },
      { type: 'expense', amount: '15', merchant: 'Target', category: 'shopping', transactionDate: '2027-02-07' },
    ];
    for (const body of transactions) {
      const res = await api(app, env, 'POST', '/v1/transactions', { auth: false, headers, body });
      expect(res.res.status).toBe(201);
    }

    const res = await api<{
      data: {
        month: string;
        previousMonth: string;
        baseCurrency: string;
        elapsedDays: number;
        daysInMonth: number;
        availableMonths: string[];
        summary: {
          spendingMinor: number;
          previousSpendingMinor: number;
          changeMinor: number;
          changePct: number | null;
          averagePerDayMinor: number;
          transactionCount: number;
          averageTransactionMinor: number;
          budgetMinor: number;
          budgetSpentMinor: number;
          budgetRemainingMinor: number;
          budgetPercentUsed: number;
          budgetCount: number;
          unbudgetedMinor: number;
          unbudgetedCount: number;
          largestCategory: { categoryName: string; spendingMinor: number } | null;
        };
        byCategory: Array<{
          categoryName: string;
          spendingMinor: number;
          count: number;
          sharePct: number;
          previousSpendingMinor: number;
          changePct: number | null;
          averageMinor: number;
        }>;
        budgets: Array<{ categorySlug: string; status: string }>;
        alerts: Array<{ categorySlug: string }>;
        merchants: Array<{ merchant: string; spendingMinor: number; sharePct: number }>;
        merchantCount: number;
        daily: Array<{ date: string; spendingMinor: number; count: number }>;
        trend: Array<{
          month: string;
          spendingMinor: number;
          budgetMinor: number;
          transactionCount: number;
        }>;
      };
    }>(app, env, 'GET', '/v1/reports/dashboard?month=2027-02&months=3', {
      auth: false,
      headers,
    });
    expect(res.res.status).toBe(200);
    expect(res.json.data).toMatchObject({
      month: '2027-02',
      previousMonth: '2027-01',
      baseCurrency: 'USD',
      elapsedDays: 20,
      daysInMonth: 28,
    });
    expect(res.json.data.availableMonths).toEqual(['2027-02', '2027-01']);
    expect(res.json.data.summary).toMatchObject({
      spendingMinor: 10000,
      previousSpendingMinor: 4000,
      changeMinor: 6000,
      changePct: 150,
      averagePerDayMinor: 500,
      transactionCount: 3,
      averageTransactionMinor: 3333,
      budgetMinor: 12000,
      budgetSpentMinor: 8500,
      budgetRemainingMinor: 3500,
      budgetPercentUsed: 70.8,
      budgetCount: 2,
      unbudgetedMinor: 1500,
      unbudgetedCount: 1,
      largestCategory: { categoryName: 'Groceries', spendingMinor: 6000 },
    });

    const groceries = res.json.data.byCategory.find((item) => item.categoryName === 'Groceries');
    expect(groceries).toMatchObject({
      spendingMinor: 6000,
      count: 1,
      sharePct: 60,
      previousSpendingMinor: 4000,
      changePct: 50,
      averageMinor: 6000,
    });
    const dining = res.json.data.byCategory.find((item) => item.categoryName === 'Dining');
    expect(dining).toMatchObject({ spendingMinor: 2500, sharePct: 25, previousSpendingMinor: 0, changePct: null });
    expect(res.json.data.budgets.find((budget) => budget.categorySlug === 'dining')?.status).toBe('exceeded');
    expect(res.json.data.alerts.map((alert) => alert.categorySlug)).toEqual(['dining']);
    expect(res.json.data.merchants[0]).toMatchObject({
      merchant: 'Whole Foods',
      spendingMinor: 6000,
      sharePct: 60,
    });
    expect(res.json.data.merchantCount).toBe(3);
    expect(res.json.data.daily).toHaveLength(28);
    expect(res.json.data.daily.find((day) => day.date === '2027-02-05')).toMatchObject({
      spendingMinor: 6000,
      count: 1,
    });
    expect(res.json.data.trend.map((point) => point.month)).toEqual(['2026-12', '2027-01', '2027-02']);
    expect(res.json.data.trend[2]).toMatchObject({
      spendingMinor: 10000,
      budgetMinor: 12000,
      transactionCount: 3,
    });
  });

  it('searches transactions, messages, and categories globally', async () => {
    const app = createApp({ now: clock });
    const env = makeEnv();
    const auth = await registerUser(app, env, 'alice@example.com', 'USD');
    const headers = { authorization: `Bearer ${auth.token}` };

    const category = await api(app, env, 'POST', '/v1/categories', {
      auth: false,
      headers,
      body: { name: 'Coffee Shops' },
    });
    expect(category.res.status).toBe(201);

    const transaction = await api(app, env, 'POST', '/v1/transactions', {
      auth: false,
      headers,
      body: {
        type: 'expense',
        amount: '12',
        merchant: 'Blue Bottle Coffee',
        category: 'coffee_shops',
        transactionDate: '2027-02-05',
      },
    });
    expect(transaction.res.status).toBe(201);

    const message = await api(app, env, 'POST', '/v1/messages?sync=true', {
      auth: false,
      headers,
      body: {
        sender: 'BANK',
        body: 'Your OTP is 123456 for Blue Bottle Coffee',
        timestamp: '2027-02-05T10:00:00.000Z',
      },
    });
    expect(message.res.status).toBe(201);

    const res = await api<{
      data: {
        query: string;
        transactions: Array<{ merchant: string | null }>;
        messages: Array<{ sender: string; body: string }>;
        categories: Array<{ name: string; slug: string }>;
      };
      meta: { limit: number };
    }>(app, env, 'GET', '/v1/search?q=coffee&limit=5', { auth: false, headers });
    expect(res.res.status).toBe(200);
    expect(res.json.data.query).toBe('coffee');
    expect(res.json.data.transactions.map((item) => item.merchant)).toEqual(['Blue Bottle Coffee']);
    expect(res.json.data.messages).toHaveLength(1);
    expect(res.json.data.messages[0].body).toContain('Blue Bottle Coffee');
    expect(res.json.data.categories.map((item) => item.name)).toEqual(['Coffee Shops']);
    expect(res.json.meta.limit).toBe(5);

    const invalid = await api(app, env, 'GET', '/v1/search', { auth: false, headers });
    expect(invalid.res.status).toBe(400);
  });

  it('materializes recurring templates due and advances their next run date', async () => {
    const app = createApp({ now: clock });
    const env = makeEnv();
    const auth = await registerUser(app, env, 'alice@example.com');
    const headers = { authorization: `Bearer ${auth.token}` };

    const template = await api<{ data: RecurringData }>(app, env, 'POST', '/v1/recurring', {
      auth: false,
      headers,
      body: {
        type: 'expense',
        amount: '15.00',
        merchant: 'Streaming Co',
        category: 'subscriptions',
        frequency: 'monthly',
        nextRunDate: '2027-01-15',
        tags: ['entertainment'],
      },
    });
    expect(template.res.status).toBe(201);
    expect(template.json.data.nextRunAt).toBe('2027-01-15T00:00:00.000Z');
    const templates = await api<{
      data: RecurringData[];
      pagination: { total: number; page: number; totalPages: number };
    }>(app, env, 'GET', '/v1/recurring?limit=25&page=1', { auth: false, headers });
    expect(templates.json.data).toHaveLength(1);
    expect(templates.json.pagination).toMatchObject({ total: 1, page: 1, totalPages: 1 });

    const due = await api<{ data: TransactionData[]; meta: { created: number } }>(
      app,
      env,
      'POST',
      '/v1/recurring/run-due',
      { auth: false, headers },
    );
    expect(due.res.status).toBe(200);
    expect(due.json.data).toHaveLength(2); // Jan 15 and Feb 15 are due by Feb 20
    expect(due.json.data.every((tx) => tx.source === 'recurring' && tx.amountMinor === 1500)).toBe(true);
    expect(due.json.data[0].tags).toContain('recurring');

    const again = await api<{ data: TransactionData[] }>(app, env, 'POST', '/v1/recurring/run-due', {
      auth: false,
      headers,
    });
    expect(again.json.data).toEqual([]);

    const after = await api<{ data: RecurringData }>(
      app,
      env,
      'GET',
      `/v1/recurring/${template.json.data.id}`,
      { auth: false, headers },
    );
    expect(after.json.data.nextRunAt).toBe('2027-03-15T00:00:00.000Z');

    const ranNow = await api<{ data: TransactionData }>(
      app,
      env,
      'POST',
      `/v1/recurring/${template.json.data.id}/run`,
      { auth: false, headers },
    );
    expect(ranNow.res.status).toBe(201);
    expect(ranNow.json.data.transactionDate).toBe('2027-03-15T00:00:00.000Z');

    const paused = await api<{ data: RecurringData }>(
      app,
      env,
      'PATCH',
      `/v1/recurring/${template.json.data.id}`,
      { auth: false, headers, body: { active: false } },
    );
    expect(paused.json.data.active).toBe(false);

    const transactions = await api<{ data: TransactionData[] }>(
      app,
      env,
      'GET',
      '/v1/transactions?source=recurring',
      { auth: false, headers },
    );
    expect(transactions.json.data).toHaveLength(3);

    const removed = await api(app, env, 'DELETE', `/v1/recurring/${template.json.data.id}`, {
      auth: false,
      headers,
    });
    expect(removed.res.status).toBe(200);
  });

  it('uses the user built-in categories during SMS classification', async () => {
    const app = createApp({ now: clock });
    const env = makeEnv();
    const auth = await registerUser(app, env, 'alice@example.com');
    const headers = { authorization: `Bearer ${auth.token}` };

    const ai = createFakeAi({
      decision: decisionResponse('transaction', 0.99),
      extraction: extractionResponse(),
    });
    const customApp = createApp({ ai, now: clock, sleep: noSleep });
    ai.set('classification', () => {
      const base = classificationResponse('expense', 0.97) as {
        answers: Record<string, unknown>;
      };
      base.answers.category = {
        type: 'choice',
        choice: 'groceries',
        probabilities: { groceries: 0.95, uncategorized: 0.05 },
        confidence: 0.95,
      };
      return base;
    });

    const submitted = await api<{ data: { id: string; transaction: TransactionData | null } }>(
      customApp,
      env,
      'POST',
      '/v1/messages?sync=true',
      { auth: false, headers, body: TRANSACTION_SMS },
    );
    expect(submitted.res.status).toBe(201);
    expect(submitted.json.data.transaction?.category).toBe('groceries');
    const call = ai.calls.find((entry) => entry.stage === 'classification');
    expect(call?.kind).toBe('decide');
  });
});
