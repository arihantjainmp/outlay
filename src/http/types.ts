import type { Hono } from 'hono';
import type { AppEnv } from '../env';

export interface AppContext {
  Bindings: AppEnv;
  Variables: {
    requestId: string;
  };
}

export type AppHono = Hono<AppContext>;
