import { SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';

interface HealthBody {
  data: { status: string; service: string };
}

interface ErrorBody {
  error: { code: string; message: string };
}

interface AuthBody {
  data: { token: string };
}

describe('worker entrypoint', () => {
  it('serves health and API routes through the default export and its bindings', async () => {
    const health = await SELF.fetch('https://api.test/healthz');
    expect(health.status).toBe(200);
    const healthBody = (await health.json()) as HealthBody;
    expect(healthBody.data).toEqual(expect.objectContaining({ status: 'ok', service: 'outlay' }));

    const anonymous = await SELF.fetch('https://api.test/v1/nope');
    expect(anonymous.status).toBe(401);
    const anonymousBody = (await anonymous.json()) as ErrorBody;
    expect(anonymousBody.error.code).toBe('unauthorized');

    const email = `worker-${crypto.randomUUID()}@example.com`;
    const registered = await SELF.fetch('https://api.test/v1/auth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'correct-horse-battery' }),
    });
    expect(registered.status).toBe(201);
    const auth = (await registered.json()) as AuthBody;

    const missing = await SELF.fetch('https://api.test/v1/nope', {
      headers: { authorization: `Bearer ${auth.data.token}` },
    });
    expect(missing.status).toBe(404);
    const missingBody = (await missing.json()) as ErrorBody;
    expect(missingBody.error.code).toBe('not_found');
  });
});
