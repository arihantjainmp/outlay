import { createMcpHandler } from 'agents/mcp/server';
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { AppDependencies } from '../deps';
import { hasScope, type AuthPrincipal, type TokenScope } from '../domain/agent';
import type { AppEnv } from '../env';
import type { UserRecord } from '../domain/tracker';
import type { AppContext } from '../http/types';
import { recordAgentAudit } from '../services/agent-audit';
import { createInternalApi } from './internal-api';

type QueryValue = string | number | boolean | null | undefined;

export interface McpRuntime {
  user: UserRecord;
  auth: AuthPrincipal;
  env: AppEnv;
  executionCtx: ExecutionContext;
  origin: string;
  deps: AppDependencies;
}

interface ApiCall {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  query?: Record<string, QueryValue>;
  body?: unknown;
  headers?: Record<string, string>;
}

interface ApiResult {
  status: number;
  body: unknown;
}

type ToolSpec = {
  name: string;
  title: string;
  description: string;
  scope: TokenScope;
  annotations: {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
  inputSchema: z.ZodObject<z.ZodRawShape>;
  build: (args: Record<string, unknown>) => ApiCall;
};

function defineTool<S extends z.ZodObject<z.ZodRawShape>>(spec: {
  name: string;
  title: string;
  description: string;
  scope: TokenScope;
  annotations: ToolSpec['annotations'];
  inputSchema: S;
  build: (args: z.infer<S>) => ApiCall;
}): ToolSpec {
  return spec as unknown as ToolSpec;
}

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const write = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const idempotentWrite = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const destructive = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };

const idSchema = z.string().min(1).describe('Resource ID');
const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).describe('Month in YYYY-MM format');
const nullableText = (max: number) => z.union([z.string().max(max), z.null()]).optional();
const amountSchema = z.union([z.string(), z.number()]);

const TOOL_SPECS: ToolSpec[] = [
  defineTool({
    name: 'get_meta',
    title: 'API metadata',
    description: 'Return Outlay API capabilities, auth schemes, configured AI models, limits, and agent/MCP discovery details.',
    scope: 'read',
    annotations: readOnly,
    inputSchema: z.object({}),
    build: () => ({ method: 'GET', path: '/v1/meta' }),
  }),
  defineTool({
    name: 'get_overview',
    title: 'Account overview',
    description: 'Return message/transaction counts and the current month spending and budget summary.',
    scope: 'read',
    annotations: readOnly,
    inputSchema: z.object({}),
    build: () => ({ method: 'GET', path: '/v1/overview' }),
  }),
  defineTool({
    name: 'search',
    title: 'Global search',
    description: 'Search transactions, SMS messages, and categories by text.',
    scope: 'read',
    annotations: readOnly,
    inputSchema: z.object({
      q: z.string().min(1).max(200).describe('Search text'),
      limit: z.number().int().min(1).max(20).optional().describe('Maximum results per collection'),
    }),
    build: (args) => ({ method: 'GET', path: '/v1/search', query: args }),
  }),
  defineTool({
    name: 'list_transactions',
    title: 'List transactions',
    description: 'Query expenses, refunds, transfers, fees, and withdrawals with filters and pagination.',
    scope: 'read',
    annotations: readOnly,
    inputSchema: z.object({
      status: z.enum(['accepted', 'needs_review', 'rejected']).optional(),
      type: z.enum(['expense', 'refund', 'transfer', 'fee', 'cash_withdrawal', 'unknown']).optional(),
      currency: z.string().optional(),
      category: z.string().optional(),
      source: z.enum(['sms', 'manual', 'recurring']).optional(),
      tag: z.string().optional(),
      q: z.string().max(200).optional(),
      from: z.string().optional().describe('ISO 8601 lower date/datetime bound'),
      to: z.string().optional().describe('ISO 8601 upper date/datetime bound'),
      limit: z.number().int().min(1).max(100).optional(),
      page: z.number().int().min(1).optional(),
      cursor: z.string().optional(),
    }),
    build: (args) => ({ method: 'GET', path: '/v1/transactions', query: args }),
  }),
  defineTool({
    name: 'get_transaction',
    title: 'Get transaction',
    description: 'Fetch one transaction by ID, including its original SMS source when present.',
    scope: 'read',
    annotations: readOnly,
    inputSchema: z.object({ id: idSchema }),
    build: (args) => ({ method: 'GET', path: `/v1/transactions/${encodeURIComponent(args.id)}` }),
  }),
  defineTool({
    name: 'list_categories',
    title: 'List categories',
    description: 'List spending categories, including default/system categories.',
    scope: 'read',
    annotations: readOnly,
    inputSchema: z.object({
      page: z.number().int().min(1).optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }),
    build: (args) => ({ method: 'GET', path: '/v1/categories', query: args }),
  }),
  defineTool({
    name: 'list_budgets',
    title: 'List budgets',
    description: 'Return monthly category budgets with effective limits, actual spend, remaining amounts, and alerts.',
    scope: 'read',
    annotations: readOnly,
    inputSchema: z.object({
      month: monthSchema.optional(),
      page: z.number().int().min(1).optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }),
    build: (args) => ({ method: 'GET', path: '/v1/budgets', query: args }),
  }),
  defineTool({
    name: 'list_fx_rates',
    title: 'List FX rates',
    description: 'List manual currency conversion rates to the account base currency.',
    scope: 'read',
    annotations: readOnly,
    inputSchema: z.object({
      page: z.number().int().min(1).optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }),
    build: (args) => ({ method: 'GET', path: '/v1/fx-rates', query: args }),
  }),
  defineTool({
    name: 'list_recurring',
    title: 'List recurring transactions',
    description: 'List recurring transaction templates and their next run dates.',
    scope: 'read',
    annotations: readOnly,
    inputSchema: z.object({
      page: z.number().int().min(1).optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }),
    build: (args) => ({ method: 'GET', path: '/v1/recurring', query: args }),
  }),
  defineTool({
    name: 'get_monthly_report',
    title: 'Monthly report',
    description: 'Get spending totals, category breakdown, budgets, alerts, and unconverted-currency notes for a month.',
    scope: 'read',
    annotations: readOnly,
    inputSchema: z.object({ month: monthSchema.optional() }),
    build: (args) => ({ method: 'GET', path: '/v1/reports/monthly', query: args }),
  }),
  defineTool({
    name: 'get_report_dashboard',
    title: 'Report dashboard',
    description: 'Get the full visual-report dataset for a month with trend range, budget performance, categories, daily heatmap, and merchants.',
    scope: 'read',
    annotations: readOnly,
    inputSchema: z.object({
      month: monthSchema.optional(),
      months: z.number().int().min(1).max(24).optional(),
    }),
    build: (args) => ({ method: 'GET', path: '/v1/reports/dashboard', query: args }),
  }),
  defineTool({
    name: 'get_spending_trend',
    title: 'Spending trend',
    description: 'Get monthly spending and budget totals over a range of months.',
    scope: 'read',
    annotations: readOnly,
    inputSchema: z.object({
      toMonth: monthSchema.optional(),
      months: z.number().int().min(1).max(24).optional(),
    }),
    build: (args) => ({ method: 'GET', path: '/v1/reports/trend', query: args }),
  }),
  defineTool({
    name: 'list_messages',
    title: 'List SMS messages',
    description: 'List ingested SMS messages with processing status, outcome, sender, text search, date filters, and pagination.',
    scope: 'read',
    annotations: readOnly,
    inputSchema: z.object({
      status: z.enum(['pending', 'processing', 'completed', 'failed']).optional(),
      outcome: z.enum(['not_transaction', 'accepted', 'needs_review', 'rejected']).optional(),
      sender: z.string().max(200).optional(),
      q: z.string().max(200).optional(),
      from: z.string().optional(),
      to: z.string().optional(),
      limit: z.number().int().min(1).max(100).optional(),
      page: z.number().int().min(1).optional(),
      cursor: z.string().optional(),
    }),
    build: (args) => ({ method: 'GET', path: '/v1/messages', query: args }),
  }),
  defineTool({
    name: 'get_message',
    title: 'Get SMS message',
    description: 'Fetch one SMS message with its extracted transaction and latest pipeline run.',
    scope: 'read',
    annotations: readOnly,
    inputSchema: z.object({ id: idSchema }),
    build: (args) => ({ method: 'GET', path: `/v1/messages/${encodeURIComponent(args.id)}` }),
  }),
  defineTool({
    name: 'get_account',
    title: 'Get account',
    description: 'Return the current user profile and base currency.',
    scope: 'read',
    annotations: readOnly,
    inputSchema: z.object({}),
    build: () => ({ method: 'GET', path: '/v1/auth/me' }),
  }),
  defineTool({
    name: 'list_agent_activity',
    title: 'List agent activity',
    description: 'List recent API/MCP actions recorded in the agent audit log.',
    scope: 'read',
    annotations: readOnly,
    inputSchema: z.object({
      interface: z.enum(['api', 'mcp']).optional(),
      page: z.number().int().min(1).optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }),
    build: (args) => ({ method: 'GET', path: '/v1/agent/activity', query: args }),
  }),
  defineTool({
    name: 'create_transaction',
    title: 'Create transaction',
    description: 'Create a manual expense/refund/transfer/fee/withdrawal. Supports idempotencyKey for safe retries.',
    scope: 'write',
    annotations: idempotentWrite,
    inputSchema: z.object({
      type: z.enum(['expense', 'refund', 'transfer', 'fee', 'cash_withdrawal']).optional(),
      amount: amountSchema.describe('Positive decimal amount'),
      currency: z.string().min(3).max(3).optional(),
      merchant: nullableText(200),
      transactionDate: z.union([z.string(), z.number()]).optional(),
      category: nullableText(60),
      reference: nullableText(120),
      account: nullableText(120),
      cardLast4: nullableText(20),
      notes: nullableText(500),
      tags: z.array(z.string()).max(20).optional(),
      idempotencyKey: z.string().min(1).max(200).optional(),
    }),
    build: (args) => {
      const { idempotencyKey, ...body } = args;
      return {
        method: 'POST',
        path: '/v1/transactions',
        body,
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      };
    },
  }),
  defineTool({
    name: 'update_transaction',
    title: 'Update transaction',
    description: 'Edit an existing manual or SMS-derived transaction by ID.',
    scope: 'write',
    annotations: write,
    inputSchema: z.object({
      id: idSchema,
      type: z.enum(['expense', 'refund', 'transfer', 'fee', 'cash_withdrawal']).optional(),
      amount: amountSchema.optional(),
      currency: z.string().min(3).max(3).optional(),
      merchant: nullableText(200),
      transactionDate: z.union([z.string(), z.number()]).optional(),
      category: nullableText(60),
      reference: nullableText(120),
      account: nullableText(120),
      cardLast4: nullableText(20),
      notes: nullableText(500),
      tags: z.array(z.string()).max(20).optional(),
    }),
    build: (args) => {
      const { id, ...body } = args;
      return { method: 'PATCH', path: `/v1/transactions/${encodeURIComponent(id)}`, body };
    },
  }),
  defineTool({
    name: 'delete_transaction',
    title: 'Delete transaction',
    description: 'Permanently delete a transaction by ID. Requires the delete scope.',
    scope: 'delete',
    annotations: destructive,
    inputSchema: z.object({ id: idSchema }),
    build: (args) => ({ method: 'DELETE', path: `/v1/transactions/${encodeURIComponent(args.id)}` }),
  }),
  defineTool({
    name: 'delete_message',
    title: 'Delete SMS message',
    description: 'Permanently delete an SMS message, its pipeline runs, and any linked SMS transaction. Requires the delete scope.',
    scope: 'delete',
    annotations: destructive,
    inputSchema: z.object({ id: idSchema }),
    build: (args) => ({ method: 'DELETE', path: `/v1/messages/${encodeURIComponent(args.id)}` }),
  }),
  defineTool({
    name: 'create_category',
    title: 'Create category',
    description: 'Create a custom spending category.',
    scope: 'write',
    annotations: write,
    inputSchema: z.object({ name: z.string().min(1).max(60) }),
    build: (args) => ({ method: 'POST', path: '/v1/categories', body: args }),
  }),
  defineTool({
    name: 'update_category',
    title: 'Rename category',
    description: 'Rename a custom category by ID; slug changes cascade to budgets, transactions, recurring templates, and reports.',
    scope: 'write',
    annotations: write,
    inputSchema: z.object({ id: idSchema, name: z.string().min(1).max(60) }),
    build: (args) => {
      const { id, ...body } = args;
      return { method: 'PATCH', path: `/v1/categories/${encodeURIComponent(id)}`, body };
    },
  }),
  defineTool({
    name: 'delete_category',
    title: 'Delete category',
    description: 'Delete a custom category and detach it from transactions. Requires the delete scope.',
    scope: 'delete',
    annotations: destructive,
    inputSchema: z.object({ id: idSchema }),
    build: (args) => ({ method: 'DELETE', path: `/v1/categories/${encodeURIComponent(args.id)}` }),
  }),
  defineTool({
    name: 'create_budget',
    title: 'Create budget',
    description: 'Create a recurring monthly budget for a category.',
    scope: 'write',
    annotations: write,
    inputSchema: z.object({
      category: z.string().min(1).max(60),
      amount: amountSchema,
      alertThresholdPct: z.number().int().min(1).max(100).optional(),
    }),
    build: (args) => ({ method: 'POST', path: '/v1/budgets', body: args }),
  }),
  defineTool({
    name: 'update_budget',
    title: 'Update budget',
    description: 'Update a budget amount, category, or alert threshold.',
    scope: 'write',
    annotations: write,
    inputSchema: z.object({
      id: idSchema,
      category: z.string().min(1).max(60).optional(),
      amount: amountSchema.optional(),
      alertThresholdPct: z.number().int().min(1).max(100).optional(),
    }),
    build: (args) => {
      const { id, ...body } = args;
      return { method: 'PATCH', path: `/v1/budgets/${encodeURIComponent(id)}`, body };
    },
  }),
  defineTool({
    name: 'delete_budget',
    title: 'Delete budget',
    description: 'Delete a recurring budget and its monthly overrides. Requires the delete scope.',
    scope: 'delete',
    annotations: destructive,
    inputSchema: z.object({ id: idSchema }),
    build: (args) => ({ method: 'DELETE', path: `/v1/budgets/${encodeURIComponent(args.id)}` }),
  }),
  defineTool({
    name: 'set_budget_override',
    title: 'Set budget override',
    description: 'Set a one-month budget limit override for a budget ID and month.',
    scope: 'write',
    annotations: idempotentWrite,
    inputSchema: z.object({ id: idSchema, month: monthSchema, amount: amountSchema }),
    build: (args) => ({
      method: 'PUT',
      path: `/v1/budgets/${encodeURIComponent(args.id)}/overrides/${encodeURIComponent(args.month)}`,
      body: { amount: args.amount },
    }),
  }),
  defineTool({
    name: 'delete_budget_override',
    title: 'Delete budget override',
    description: 'Remove a one-month budget override. Requires the delete scope.',
    scope: 'delete',
    annotations: destructive,
    inputSchema: z.object({ id: idSchema, month: monthSchema }),
    build: (args) => ({
      method: 'DELETE',
      path: `/v1/budgets/${encodeURIComponent(args.id)}/overrides/${encodeURIComponent(args.month)}`,
    }),
  }),
  defineTool({
    name: 'upsert_fx_rate',
    title: 'Upsert FX rate',
    description: 'Set a manual FX rate: 1 unit of currency equals rate units of the account base currency.',
    scope: 'write',
    annotations: idempotentWrite,
    inputSchema: z.object({
      currency: z.string().min(3).max(3),
      rate: z.number().positive(),
      effectiveDate: z.union([z.string(), z.number()]).optional(),
    }),
    build: (args) => {
      const { currency, ...body } = args;
      return { method: 'PUT', path: `/v1/fx-rates/${encodeURIComponent(currency)}`, body };
    },
  }),
  defineTool({
    name: 'delete_fx_rate',
    title: 'Delete FX rate',
    description: 'Delete a manual FX rate by ID. Requires the delete scope.',
    scope: 'delete',
    annotations: destructive,
    inputSchema: z.object({ id: idSchema }),
    build: (args) => ({ method: 'DELETE', path: `/v1/fx-rates/${encodeURIComponent(args.id)}` }),
  }),
  defineTool({
    name: 'create_recurring',
    title: 'Create recurring transaction',
    description: 'Create a recurring transaction template.',
    scope: 'write',
    annotations: write,
    inputSchema: z.object({
      type: z.enum(['expense', 'refund', 'transfer', 'fee', 'cash_withdrawal']),
      amount: amountSchema,
      currency: z.string().min(3).max(3).optional(),
      merchant: nullableText(200),
      category: nullableText(60),
      notes: nullableText(500),
      tags: z.array(z.string()).max(20).optional(),
      account: nullableText(120),
      cardLast4: nullableText(20),
      reference: nullableText(120),
      frequency: z.enum(['daily', 'weekly', 'monthly', 'yearly']),
      nextRunDate: z.union([z.string(), z.number()]).optional(),
      active: z.boolean().optional(),
    }),
    build: (args) => ({ method: 'POST', path: '/v1/recurring', body: args }),
  }),
  defineTool({
    name: 'update_recurring',
    title: 'Update recurring transaction',
    description: 'Update a recurring transaction template.',
    scope: 'write',
    annotations: write,
    inputSchema: z.object({
      id: idSchema,
      type: z.enum(['expense', 'refund', 'transfer', 'fee', 'cash_withdrawal']).optional(),
      amount: amountSchema.optional(),
      currency: z.string().min(3).max(3).optional(),
      merchant: nullableText(200),
      category: nullableText(60),
      notes: nullableText(500),
      tags: z.array(z.string()).max(20).optional(),
      account: nullableText(120),
      cardLast4: nullableText(20),
      reference: nullableText(120),
      frequency: z.enum(['daily', 'weekly', 'monthly', 'yearly']).optional(),
      nextRunDate: z.union([z.string(), z.number()]).optional(),
      active: z.boolean().optional(),
    }),
    build: (args) => {
      const { id, ...body } = args;
      return { method: 'PATCH', path: `/v1/recurring/${encodeURIComponent(id)}`, body };
    },
  }),
  defineTool({
    name: 'delete_recurring',
    title: 'Delete recurring transaction',
    description: 'Delete a recurring transaction template. Requires the delete scope.',
    scope: 'delete',
    annotations: destructive,
    inputSchema: z.object({ id: idSchema }),
    build: (args) => ({ method: 'DELETE', path: `/v1/recurring/${encodeURIComponent(args.id)}` }),
  }),
  defineTool({
    name: 'run_recurring_due',
    title: 'Run due recurring',
    description: 'Materialize all due recurring transactions for the account.',
    scope: 'write',
    annotations: write,
    inputSchema: z.object({}),
    build: () => ({ method: 'POST', path: '/v1/recurring/run-due', body: {} }),
  }),
  defineTool({
    name: 'run_recurring',
    title: 'Run recurring now',
    description: 'Materialize the next occurrence of one recurring template immediately.',
    scope: 'write',
    annotations: write,
    inputSchema: z.object({ id: idSchema }),
    build: (args) => ({ method: 'POST', path: `/v1/recurring/${encodeURIComponent(args.id)}/run`, body: {} }),
  }),
  defineTool({
    name: 'ingest_sms',
    title: 'Ingest SMS',
    description: 'Submit an SMS message to the OTP guard and AI extraction pipeline. Defaults to synchronous processing.',
    scope: 'write',
    annotations: write,
    inputSchema: z.object({
      sender: z.string().min(1).max(200),
      body: z.string().min(1).max(4096),
      timestamp: z.union([z.string(), z.number()]),
      location: z
        .union([z.string(), z.record(z.string(), z.unknown())])
        .optional()
        .describe('Location label or structured { latitude, longitude, altitude?, name?, street?, city?, state?, postalCode?, country? }'),
      metadata: z.record(z.string(), z.unknown()).optional(),
      idempotencyKey: z.string().min(1).max(200).optional(),
      sync: z.boolean().optional().describe('Wait for processing and return the detail (default true)'),
    }),
    build: (args) => {
      const { sync = true, ...body } = args;
      return { method: 'POST', path: '/v1/messages', query: { sync: sync ? 'true' : 'false' }, body };
    },
  }),
  defineTool({
    name: 'reprocess_message',
    title: 'Reprocess SMS',
    description: 'Reprocess an existing SMS message through the pipeline. Defaults to synchronous processing.',
    scope: 'write',
    annotations: write,
    inputSchema: z.object({
      id: idSchema,
      sync: z.boolean().optional().describe('Wait for processing and return the detail (default true)'),
    }),
    build: (args) => ({
      method: 'POST',
      path: `/v1/messages/${encodeURIComponent(args.id)}/reprocess`,
      query: { sync: (args.sync ?? true) ? 'true' : 'false' },
    }),
  }),
  defineTool({
    name: 'update_account',
    title: 'Update account',
    description: 'Update the account display name or base currency. Requires the admin scope.',
    scope: 'admin',
    annotations: write,
    inputSchema: z.object({
      displayName: z.union([z.string().max(120), z.null()]).optional(),
      baseCurrency: z.string().min(3).max(3).optional(),
    }),
    build: (args) => ({ method: 'PATCH', path: '/v1/auth/me', body: args }),
  }),
];

function applyQuery(path: string, query?: Record<string, QueryValue>): string {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    params.set(key, String(value));
  }
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

function safeAuditArgs(args: Record<string, unknown>): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const key of ['id', 'month', 'currency', 'category', 'limit', 'page', 'from', 'to', 'status', 'interface', 'sync', 'frequency']) {
    if (args[key] !== undefined) safe[key] = args[key];
  }
  return { keys: Object.keys(args).slice(0, 20), ...safe };
}

function errorCode(body: unknown): string | null {
  if (body && typeof body === 'object' && 'error' in body) {
    const error = (body as { error?: { code?: unknown } }).error;
    return typeof error?.code === 'string' ? error.code : null;
  }
  return null;
}

function toolError(status: number, body: unknown) {
  return {
    isError: true,
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(body ?? { error: { code: 'tool_failed', message: `Request failed with status ${status}` } }),
      },
    ],
  };
}

function toolSuccess(body: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(body) }],
  };
}

export function createOutlayMcpServer(runtime: McpRuntime): McpServer {
  const internalApi = createInternalApi({ user: runtime.user, auth: runtime.auth, deps: runtime.deps });
  const server = new McpServer({ name: 'Outlay', version: '1.0.0' });

  const invoke = async (call: ApiCall): Promise<ApiResult> => {
    const url = new URL(applyQuery(call.path, call.query), runtime.origin);
    const headers: Record<string, string> = { ...(call.headers ?? {}) };
    let body: string | undefined;
    if (call.body !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(call.body);
    }
    const response = await internalApi.fetch(
      new Request(url, { method: call.method, headers, body }),
      runtime.env,
      runtime.executionCtx,
    );
    const payload: unknown = await response.json().catch(() => null);
    return { status: response.status, body: payload };
  };

  const withAudit = async <T extends ApiResult>(
    meta: { action: string; toolName: string; method?: string; path?: string },
    run: () => Promise<T>,
  ): Promise<T> => {
    const startedAt = performance.now();
    let status = 200;
    let code: string | null = null;
    try {
      const result = await run();
      status = result.status;
      return result;
    } catch (err) {
      status = 500;
      code = err instanceof Error ? err.name : 'tool_error';
      throw err;
    } finally {
      await recordAgentAudit(runtime.env.DB, {
        userId: runtime.user.id,
        tokenId: runtime.auth.tokenId,
        tokenName: runtime.auth.tokenName,
        interface: 'mcp',
        action: meta.action,
        toolName: meta.toolName,
        method: meta.method ?? null,
        path: meta.path ?? null,
        status,
        errorCode: code,
        durationMs: Math.round(performance.now() - startedAt),
      });
    }
  };

  for (const spec of TOOL_SPECS) {
    if (!hasScope(runtime.auth.scopes, spec.scope)) continue;
    server.registerTool(
      spec.name,
      {
        title: spec.title,
        description: spec.description,
        inputSchema: spec.inputSchema,
        annotations: spec.annotations,
      },
      async (args: Record<string, unknown>) => {
        const call = spec.build(args);
        const startedAt = performance.now();
        try {
          const result = await invoke(call);
          const ok = result.status >= 200 && result.status < 300;
          await recordAgentAudit(runtime.env.DB, {
            userId: runtime.user.id,
            tokenId: runtime.auth.tokenId,
            tokenName: runtime.auth.tokenName,
            interface: 'mcp',
            action: 'mcp.tool_call',
            toolName: spec.name,
            method: call.method,
            path: applyQuery(call.path, call.query),
            status: result.status,
            errorCode: ok ? null : errorCode(result.body),
            durationMs: Math.round(performance.now() - startedAt),
            detail: safeAuditArgs(args),
          });
          return ok ? toolSuccess(result.body) : toolError(result.status, result.body);
        } catch (err) {
          await recordAgentAudit(runtime.env.DB, {
            userId: runtime.user.id,
            tokenId: runtime.auth.tokenId,
            tokenName: runtime.auth.tokenName,
            interface: 'mcp',
            action: 'mcp.tool_call',
            toolName: spec.name,
            method: call.method,
            path: applyQuery(call.path, call.query),
            status: 500,
            errorCode: err instanceof Error ? err.name : 'tool_error',
            durationMs: Math.round(performance.now() - startedAt),
            detail: safeAuditArgs(args),
          });
          return toolError(500, { error: { code: 'tool_error', message: err instanceof Error ? err.message : String(err) } });
        }
      },
    );
  }

  if (hasScope(runtime.auth.scopes, 'read')) {
    const resourceResult = async (method: 'GET', path: string, query?: Record<string, QueryValue>) => {
      const result = await withAudit(
        { action: 'mcp.resource_read', toolName: path, method, path: applyQuery(path, query) },
        () => invoke({ method, path, query }),
      );
      if (result.status < 200 || result.status >= 300) {
        throw new Error(JSON.stringify(result.body));
      }
      return result.body;
    };

    server.registerResource(
      'overview',
      'outlay://overview',
      { title: 'Account overview', description: 'Current message/transaction counts and monthly budget summary', mimeType: 'application/json' },
      async (uri) => ({
        contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(await resourceResult('GET', '/v1/overview')) }],
      }),
    );
    server.registerResource(
      'meta',
      'outlay://meta',
      { title: 'API metadata', description: 'Outlay capabilities, scopes, and discovery info', mimeType: 'application/json' },
      async (uri) => ({
        contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(await resourceResult('GET', '/v1/meta')) }],
      }),
    );

    const monthlyTemplate = new ResourceTemplate('outlay://reports/monthly/{month}', { list: undefined });
    server.registerResource(
      'monthly-report',
      monthlyTemplate,
      { title: 'Monthly report', description: 'Spending and budget report for a YYYY-MM month', mimeType: 'application/json' },
      async (uri, variables) => ({
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(await resourceResult('GET', '/v1/reports/monthly', { month: String(variables.month) })),
          },
        ],
      }),
    );

    const budgetTemplate = new ResourceTemplate('outlay://budgets/{month}', { list: undefined });
    server.registerResource(
      'monthly-budgets',
      budgetTemplate,
      { title: 'Monthly budgets', description: 'Budget limits, spend, remaining, and alerts for a YYYY-MM month', mimeType: 'application/json' },
      async (uri, variables) => ({
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(await resourceResult('GET', '/v1/budgets', { month: String(variables.month) })),
          },
        ],
      }),
    );

    const transactionTemplate = new ResourceTemplate('outlay://transactions/{id}', { list: undefined });
    server.registerResource(
      'transaction',
      transactionTemplate,
      { title: 'Transaction', description: 'A transaction and its source SMS', mimeType: 'application/json' },
      async (uri, variables) => ({
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(await resourceResult('GET', `/v1/transactions/${encodeURIComponent(String(variables.id))}`)),
          },
        ],
      }),
    );

    const messageTemplate = new ResourceTemplate('outlay://messages/{id}', { list: undefined });
    server.registerResource(
      'message',
      messageTemplate,
      { title: 'SMS message', description: 'An SMS message, extracted transaction, and latest pipeline run', mimeType: 'application/json' },
      async (uri, variables) => ({
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(await resourceResult('GET', `/v1/messages/${encodeURIComponent(String(variables.id))}`)),
          },
        ],
      }),
    );

    const promptOut = (text: string) => ({
      messages: [{ role: 'user' as const, content: { type: 'text' as const, text } }],
    });
    const auditPrompt = async <T>(name: string, run: () => Promise<T>): Promise<T> => {
      const startedAt = performance.now();
      let status = 200;
      let code: string | null = null;
      try {
        return await run();
      } catch (err) {
        status = 500;
        code = err instanceof Error ? err.name : 'prompt_error';
        throw err;
      } finally {
        await recordAgentAudit(runtime.env.DB, {
          userId: runtime.user.id,
          tokenId: runtime.auth.tokenId,
          tokenName: runtime.auth.tokenName,
          interface: 'mcp',
          action: 'mcp.prompt_get',
          toolName: name,
          status,
          errorCode: code,
          durationMs: Math.round(performance.now() - startedAt),
        });
      }
    };
    server.registerPrompt(
      'monthly_spending_review',
      {
        title: 'Monthly spending review',
        description: 'Guide an agent through a monthly spending and budget review',
        argsSchema: z.object({ month: monthSchema.optional() }),
      },
      async ({ month }) =>
        auditPrompt('monthly_spending_review', async () =>
          promptOut(
            `Review my Outlay spending${month ? ` for ${month}` : ' for the current month'}. Use get_report_dashboard first, then get_monthly_report for detail. Summarize total spending, budget performance, over-budget and unbudgeted categories, top merchants, unusual days, and 3 concrete actions. Cite exact amounts and mention any unconverted transactions.`,
          ),
        ),
    );
    server.registerPrompt(
      'budget_checkup',
      {
        title: 'Budget checkup',
        description: 'Guide an agent through a budget and alert checkup',
        argsSchema: z.object({ month: monthSchema.optional() }),
      },
      async ({ month }) =>
        auditPrompt('budget_checkup', async () =>
          promptOut(
            `Check my budgets${month ? ` for ${month}` : ' for the current month'}. Use list_budgets, get_monthly_report, and list_transactions as needed. Identify over-budget and near-threshold categories, unbudgeted spending, and whether I should adjust limits. Do not change budgets unless I explicitly ask.`,
          ),
        ),
    );
    server.registerPrompt(
      'sms_review',
      {
        title: 'SMS review',
        description: 'Guide an agent through reviewing SMS ingestion results',
        argsSchema: z.object({}),
      },
      async () =>
        auditPrompt('sms_review', async () =>
          promptOut(
            'Review my recent Outlay SMS ingestion. Use list_messages with status/outcome filters to find failures, pending messages, and needs_review transactions. Summarize what needs attention and suggest reprocessing only where appropriate.',
          ),
        ),
    );
  }

  return server;
}

export function createOutlayMcpHandler(runtime: McpRuntime) {
  const handler = createMcpHandler(() => createOutlayMcpServer(runtime), {
    responseMode: 'auto',
  });
  return (request: Request) => handler(request, runtime.env, runtime.executionCtx);
}
