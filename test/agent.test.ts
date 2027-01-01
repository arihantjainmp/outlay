import { createExecutionContext, env as testEnv } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { api, makeEnv, resetDatabase } from './helpers';

interface TokenCreated {
  data: { id: string; name: string; tokenPrefix: string; scopes: string[]; token: string };
}

interface ActivityEnvelope {
  data: Array<{
    interface: string;
    action: string;
    toolName: string | null;
    method: string | null;
    path: string | null;
    status: number;
    errorCode: string | null;
    tokenName: string | null;
  }>;
  pagination: { total: number; page: number; totalPages: number };
}

interface McpEnvelope {
  result?: {
    protocolVersion?: string;
    serverInfo?: { name: string; version: string };
    tools?: Array<{ name: string; annotations?: Record<string, boolean> }>;
    resources?: Array<{ uri: string }>;
    prompts?: Array<{ name: string }>;
    content?: Array<{ type: string; text?: string }>;
    contents?: Array<{ uri: string; text?: string }>;
    messages?: Array<{ role: string; content?: { type: string; text?: string } }>;
  };
  error?: { code: number; message: string };
}

async function createToken(
  app: ReturnType<typeof createApp>,
  env: ReturnType<typeof makeEnv>,
  name: string,
  scopes?: string[],
): Promise<TokenCreated['data']> {
  const created = await api<TokenCreated>(app, env, 'POST', '/v1/auth/tokens', {
    body: { name, ...(scopes ? { scopes } : {}) },
  });
  expect(created.res.status).toBe(201);
  return created.json.data;
}

function parseMcpBody(text: string): McpEnvelope {
  const dataLines = text
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim());
  return JSON.parse(dataLines.length ? dataLines[dataLines.length - 1] : text) as McpEnvelope;
}

async function mcpCall(
  app: ReturnType<typeof createApp>,
  env: ReturnType<typeof makeEnv>,
  token: string,
  payload: Record<string, unknown>,
): Promise<{ status: number; body: McpEnvelope; raw: string }> {
  const ctx = createExecutionContext();
  const res = await app.request(
    'https://api.test/mcp',
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...payload }),
    },
    env,
    ctx,
  );
  const raw = await res.text();
  return { status: res.status, body: parseMcpBody(raw), raw };
}

function toolJson(body: McpEnvelope): Record<string, unknown> {
  const text = body.result?.content?.[0]?.text ?? '{}';
  return JSON.parse(text) as Record<string, unknown>;
}

describe('agent access, scopes, and MCP', () => {
  beforeEach(async () => {
    await resetDatabase(testEnv.DB);
  });

  it('creates scoped tokens, enforces REST scopes, and records API write activity', async () => {
    const app = createApp({ now: () => Date.parse('2027-02-10T10:00:00Z') });
    const env = makeEnv();

    const readToken = await createToken(app, env, 'Read agent', ['read']);
    expect(readToken.scopes).toEqual(['read']);

    const listed = await api<{ data: Array<{ id: string; scopes: string[] }> }>(
      app,
      env,
      'GET',
      '/v1/auth/tokens',
    );
    expect(listed.json.data.find((token) => token.id === readToken.id)?.scopes).toEqual(['read']);

    const read = await api(app, env, 'GET', '/v1/overview', {
      headers: { authorization: `Bearer ${readToken.token}` },
    });
    expect(read.res.status).toBe(200);

    const denied = await api<{ error: { code: string; details: { requiredScope: string } } }>(
      app,
      env,
      'POST',
      '/v1/categories',
      {
        headers: { authorization: `Bearer ${readToken.token}` },
        body: { name: 'Blocked category' },
      },
    );
    expect(denied.res.status).toBe(403);
    expect(denied.json.error.code).toBe('insufficient_scope');
    expect(denied.json.error.details.requiredScope).toBe('write');

    const writeToken = await createToken(app, env, 'Write agent', ['read', 'write']);
    const created = await api<{ data: { name: string } }>(app, env, 'POST', '/v1/categories', {
      headers: { authorization: `Bearer ${writeToken.token}` },
      body: { name: 'Agent category' },
    });
    expect(created.res.status).toBe(201);
    expect(created.json.data.name).toBe('Agent category');

    const tokenAdminDenied = await api<{ error: { code: string; details: { requiredScope: string } } }>(
      app,
      env,
      'POST',
      '/v1/auth/tokens',
      {
        headers: { authorization: `Bearer ${writeToken.token}` },
        body: { name: 'Escalated token' },
      },
    );
    expect(tokenAdminDenied.res.status).toBe(403);
    expect(tokenAdminDenied.json.error.details.requiredScope).toBe('admin');

    const activity = await api<ActivityEnvelope>(app, env, 'GET', '/v1/agent/activity?limit=10');
    const apiEvents = activity.json.data.filter((entry) => entry.interface === 'api');
    expect(apiEvents.some((entry) => entry.tokenName === 'Read agent' && entry.status === 403)).toBe(true);
    expect(apiEvents.some((entry) => entry.tokenName === 'Write agent' && entry.status === 201)).toBe(true);
    expect(activity.json.pagination.total).toBeGreaterThanOrEqual(2);

    const connections = await api<{
      data: Array<{ id: string; name: string; scopes: string[]; status: string; apiCalls: number; mcpCalls: number }>;
      pagination: { total: number };
      meta: { connectedTokens: number; mcpTokens: number };
    }>(app, env, 'GET', '/v1/agent/connections?limit=10');
    expect(connections.res.status).toBe(200);
    expect(connections.json.meta.connectedTokens).toBe(2);
    expect(connections.json.meta.mcpTokens).toBe(0);
    expect(connections.json.pagination.total).toBe(2);
    expect(connections.json.data.find((agent) => agent.name === 'Read agent')).toMatchObject({
      scopes: ['read'],
      status: 'connected',
    });
    expect(connections.json.data.find((agent) => agent.name === 'Write agent')?.apiCalls).toBeGreaterThanOrEqual(1);
  });

  it('serves a scope-filtered MCP server with tools, resources, prompts, and audit entries', async () => {
    const app = createApp({ now: () => Date.parse('2027-02-10T10:00:00Z') });
    const env = makeEnv();
    const readToken = await createToken(app, env, 'MCP read', ['read']);

    const initialized = await mcpCall(app, env, readToken.token, {
      method: 'initialize',
      params: {
        protocolVersion: '2026-07-28',
        capabilities: {},
        clientInfo: { name: 'vitest', version: '1.0.0' },
      },
    });
    expect(initialized.status).toBe(200);
    expect(initialized.body.result?.serverInfo).toMatchObject({ name: 'Outlay', version: '1.0.0' });

    const tools = await mcpCall(app, env, readToken.token, { method: 'tools/list', params: {} });
    const toolNames = (tools.body.result?.tools ?? []).map((tool) => tool.name);
    expect(toolNames).toContain('get_overview');
    expect(toolNames).toContain('list_transactions');
    expect(toolNames).toContain('get_report_dashboard');
    expect(toolNames).not.toContain('create_transaction');
    expect(toolNames).not.toContain('delete_transaction');

    const resources = await mcpCall(app, env, readToken.token, { method: 'resources/list', params: {} });
    expect((resources.body.result?.resources ?? []).map((resource) => resource.uri)).toEqual(
      expect.arrayContaining(['outlay://overview', 'outlay://meta']),
    );

    const prompts = await mcpCall(app, env, readToken.token, { method: 'prompts/list', params: {} });
    expect((prompts.body.result?.prompts ?? []).map((prompt) => prompt.name)).toEqual(
      expect.arrayContaining(['monthly_spending_review', 'budget_checkup', 'sms_review']),
    );

    const overview = await mcpCall(app, env, readToken.token, {
      method: 'tools/call',
      params: { name: 'get_overview', arguments: {} },
    });
    expect(overview.status).toBe(200);
    expect(toolJson(overview.body).data).toMatchObject({ month: '2027-02' });

    const resource = await mcpCall(app, env, readToken.token, {
      method: 'resources/read',
      params: { uri: 'outlay://overview' },
    });
    expect(resource.status).toBe(200);
    expect(resource.body.result?.contents?.[0]?.text).toContain('"month":"2027-02"');

    const prompt = await mcpCall(app, env, readToken.token, {
      method: 'prompts/get',
      params: { name: 'monthly_spending_review', arguments: { month: '2027-02' } },
    });
    expect(prompt.status).toBe(200);
    expect(prompt.body.result?.messages?.[0]?.content?.text).toContain('Review my Outlay spending');

    const activity = await api<ActivityEnvelope>(app, env, 'GET', '/v1/agent/activity?interface=mcp');
    expect(activity.json.data.some((entry) => entry.toolName === 'get_overview' && entry.action === 'mcp.tool_call')).toBe(true);
    expect(activity.json.data.some((entry) => entry.action === 'mcp.resource_read')).toBe(true);
    expect(activity.json.data.some((entry) => entry.action === 'mcp.prompt_get')).toBe(true);

    const connections = await api<{
      data: Array<{ name: string; status: string; mcpCalls: number; lastTool: string | null }>;
      meta: { mcpTokens: number };
    }>(app, env, 'GET', '/v1/agent/connections');
    expect(connections.json.meta.mcpTokens).toBe(1);
    expect(connections.json.data.find((agent) => agent.name === 'MCP read')).toMatchObject({
      status: 'connected',
      mcpCalls: 3,
    });
    expect(connections.json.data.find((agent) => agent.name === 'MCP read')?.lastTool).toBe('get_overview');
  });

  it('exposes write and delete tools according to token scopes and runs them through the REST contracts', async () => {
    const app = createApp({ now: () => Date.parse('2027-02-10T10:00:00Z') });
    const env = makeEnv();
    const writeToken = await createToken(app, env, 'MCP writer', ['read', 'write']);

    const tools = await mcpCall(app, env, writeToken.token, { method: 'tools/list', params: {} });
    const toolNames = (tools.body.result?.tools ?? []).map((tool) => tool.name);
    expect(toolNames).toContain('create_transaction');
    expect(toolNames).not.toContain('delete_transaction');

    const created = await mcpCall(app, env, writeToken.token, {
      method: 'tools/call',
      params: {
        name: 'create_transaction',
        arguments: {
          amount: '12.50',
          merchant: 'Agent Coffee',
          category: 'dining',
          transactionDate: '2027-02-05',
          idempotencyKey: 'agent-tx-1',
        },
      },
    });
    expect(created.status).toBe(200);
    expect(created.body.result?.content?.[0]?.text).toContain('Agent Coffee');
    const firstId = (toolJson(created.body).data as { id: string }).id;

    const replay = await mcpCall(app, env, writeToken.token, {
      method: 'tools/call',
      params: {
        name: 'create_transaction',
        arguments: {
          amount: '12.50',
          merchant: 'Agent Coffee',
          category: 'dining',
          transactionDate: '2027-02-05',
          idempotencyKey: 'agent-tx-1',
        },
      },
    });
    expect(replay.status).toBe(200);
    expect((toolJson(replay.body).meta as { duplicate: boolean }).duplicate).toBe(true);
    expect((toolJson(replay.body).data as { id: string }).id).toBe(firstId);

    const deleteToken = await createToken(app, env, 'MCP deleter', ['read', 'write', 'delete']);
    const deleteTools = await mcpCall(app, env, deleteToken.token, { method: 'tools/list', params: {} });
    expect((deleteTools.body.result?.tools ?? []).map((tool) => tool.name)).toEqual(
      expect.arrayContaining(['delete_transaction', 'delete_message']),
    );

    const deleted = await mcpCall(app, env, deleteToken.token, {
      method: 'tools/call',
      params: { name: 'delete_transaction', arguments: { id: firstId } },
    });
    expect(deleted.status).toBe(200);
    expect(deleted.body.result?.content?.[0]?.text).toContain('"deleted":true');

    const audit = await api<ActivityEnvelope>(app, env, 'GET', '/v1/agent/activity?interface=mcp&limit=20');
    expect(audit.json.data.some((entry) => entry.toolName === 'delete_transaction' && entry.status === 200)).toBe(true);
  });
});
