import { getRequestListener } from '@hono/node-server';
import { createApp } from './app-hono.js';

/**
 * Backward-compatible Node `(req, res)` handler factory backed by the Hono app.
 */
export function createHandler(options) {
  const app = createApp(options);
  const listener = getRequestListener(app.fetch);
  listener.app = app;
  return listener;
}
