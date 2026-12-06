import { getRequestListener } from '@hono/node-server';
import { createApp, type CreateAppOptions } from './app-hono.ts';
import type { AnyMathApp } from './types.ts';

export type AnyMathHandler = ReturnType<typeof getRequestListener> & {
  app: AnyMathApp;
};

/**
 * Backward-compatible Node `(req, res)` handler factory backed by the Hono app.
 */
export function createHandler(options: CreateAppOptions): AnyMathHandler {
  const app = createApp(options);
  const listener = getRequestListener(app.fetch) as AnyMathHandler;
  listener.app = app;
  return listener;
}
