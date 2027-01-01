import { createApp } from './app';
import type { AppEnv } from './env';

const app = createApp();

export default {
  fetch(request, env, ctx) {
    return app.fetch(request, env, ctx);
  },
} satisfies ExportedHandler<AppEnv>;
