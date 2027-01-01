import type { Hono } from 'hono';
import type { AppEnv } from '../env';

import type { UserRecord } from '../domain/tracker';

export interface AppContext {
  Bindings: AppEnv;
  Variables: {
    requestId: string;
    userId: string;
    user: UserRecord;
  };
}

export type AppHono = Hono<AppContext>;
