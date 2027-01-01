import { env as testEnv } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { api, makeEnv, resetDatabase } from './helpers';

interface OpenApiPathOperation {
  responses?: Record<string, unknown>;
}

interface OpenApiDocument {
  openapi: string;
  info: { title: string; version: string };
  paths: Record<string, Record<string, OpenApiPathOperation>>;
}

describe('API discovery and OpenAPI', () => {
  beforeEach(async () => {
    await resetDatabase(testEnv.DB);
  });

  it('serves an OpenAPI document covering every registered API route', async () => {
    const app = createApp();
    const env = makeEnv();
    const response = await api<OpenApiDocument>(app, env, 'GET', '/openapi.json', { auth: false });
    expect(response.res.status).toBe(200);
    expect(response.json.openapi).toBe('3.1.0');
    expect(response.json.info.title).toBe('Outlay API');

    const documented = new Set<string>();
    for (const [path, methods] of Object.entries(response.json.paths)) {
      for (const method of Object.keys(methods)) documented.add(`${method.toUpperCase()} ${path}`);
    }

    const ignored = new Set(['OPTIONS', 'ALL']);
    for (const route of app.routes) {
      const method = route.method.toUpperCase();
      if (ignored.has(method)) continue;
      if (!route.path.startsWith('/v1/') && route.path !== '/healthz' && route.path !== '/openapi.json') continue;
      const path = route.path.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
      expect(documented.has(`${method} ${path}`), `${method} ${path} is missing from /openapi.json`).toBe(true);
      expect(response.json.paths[path]?.[method.toLowerCase()]?.responses).toBeTruthy();
    }
  });

  it('exposes authenticated API metadata and capabilities', async () => {
    const app = createApp();
    const env = makeEnv();
    const response = await api<{
      data: {
        service: string;
        apiVersion: string;
        openapiUrl: string;
        user: { id: string; baseCurrency: string };
        capabilities: Record<string, boolean>;
        limits: { maxPageSize: number };
      };
    }>(app, env, 'GET', '/v1/meta');
    expect(response.res.status).toBe(200);
    expect(response.json.data).toMatchObject({
      service: 'outlay',
      apiVersion: 'v1',
      openapiUrl: '/openapi.json',
      user: { id: 'test-user', baseCurrency: 'USD' },
      capabilities: { transactions: true, budgets: true, transactionIdempotency: true },
      limits: { maxPageSize: 100 },
    });
  });
});
