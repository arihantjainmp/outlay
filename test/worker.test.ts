import { SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';

interface HealthBody {
  data: { status: string; service: string };
}

interface ErrorBody {
  error: { code: string; message: string };
}

describe('worker entrypoint', () => {
  it('serves health and API routes through the default export and its bindings', async () => {
    const health = await SELF.fetch('https://api.test/healthz');
    expect(health.status).toBe(200);
    const healthBody = (await health.json()) as HealthBody;
    expect(healthBody.data).toEqual(expect.objectContaining({ status: 'ok', service: 'cf-expense' }));

    const missing = await SELF.fetch('https://api.test/v1/nope');
    expect(missing.status).toBe(404);
    const missingBody = (await missing.json()) as ErrorBody;
    expect(missingBody.error.code).toBe('not_found');
  });
});
