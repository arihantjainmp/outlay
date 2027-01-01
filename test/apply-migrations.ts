import { applyD1Migrations, env } from 'cloudflare:test';

// Setup files run outside isolated per-test storage. applyD1Migrations only
// applies migrations that have not been applied yet, so re-running is safe.
type TestEnv = { TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] };

await applyD1Migrations(env.DB, (env as unknown as TestEnv).TEST_MIGRATIONS);
