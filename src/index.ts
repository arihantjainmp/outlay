import { createApp } from './app';
import type { AppEnv } from './env';
import { runDueRecurringForAllUsers } from './services/recurring';

const app = createApp();

export default {
  fetch(request, env, ctx) {
    return app.fetch(request, env, ctx);
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(
      (async () => {
        const created = await runDueRecurringForAllUsers(env.DB, Date.now());
        console.log(JSON.stringify({ event: 'recurring.cron', created: created.length }));
      })()
        .catch((err) => {
          console.error(
            JSON.stringify({
              event: 'recurring.cron_error',
              error: err instanceof Error ? err.message : String(err),
            }),
          );
        }),
    );
  },
} satisfies ExportedHandler<AppEnv>;
