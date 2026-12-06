import type { Context } from 'hono';
import type { AppEnv, RateLimitMiddleware } from '../types.ts';

export interface RateLimitOptions {
  windowMs?: number;
  max?: number;
  maxKeys?: number;
  keyGenerator?: (c: Context<AppEnv>) => string;
  message?: string;
  force?: boolean;
}

/**
 * Extracts client IP preferring `x-real-ip` (set by Nginx Proxy Manager) or the
 * rightmost hop in `x-forwarded-for` (appended by the trusted reverse proxy,
 * preventing client-spoofed leftmost entries).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function extractClientIp(c: Context<any>): string {
  const realIp = c.req.header('x-real-ip')?.trim();
  if (realIp) return realIp.slice(0, 100);

  const forwarded = c.req.header('x-forwarded-for');
  if (forwarded) {
    const parts = forwarded
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    if (parts.length > 0) {
      return parts[parts.length - 1].slice(0, 100);
    }
  }

  return 'local';
}

function defaultKeyGenerator(c: Context<AppEnv>): string {
  return `${extractClientIp(c)}:${c.req.path}`;
}

/**
 * Sliding-window in-memory rate limiter middleware for Hono with bounded memory.
 * Disabled by default when NODE_ENV === 'test' unless `force: true`.
 */
export function rateLimit({
  windowMs = 60_000,
  max = 60,
  maxKeys = 10_000,
  keyGenerator = defaultKeyGenerator,
  message = 'Слишком много запросов. Попробуйте позже.',
  force = false,
}: RateLimitOptions = {}): RateLimitMiddleware {
  const hits = new Map<string, number[]>();
  let lastPrune = Date.now();

  function prune(now: number, forcePrune = false): void {
    if (!forcePrune && now - lastPrune < windowMs) return;
    lastPrune = now;
    const cutoff = now - windowMs;
    for (const [key, timestamps] of hits.entries()) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) hits.delete(key);
      else hits.set(key, active);
    }
  }

  function evictIfFull(now: number): void {
    if (hits.size < maxKeys) return;
    prune(now, true);
    while (hits.size >= maxKeys) {
      const oldestKey = hits.keys().next().value;
      if (oldestKey === undefined) break;
      hits.delete(oldestKey);
    }
  }

  return async (c, next) => {
    if (!force && process.env.NODE_ENV === 'test') {
      return next();
    }

    const now = Date.now();
    prune(now);

    const key = keyGenerator(c);
    const cutoff = now - windowMs;
    const existing = hits.get(key);
    const list = existing ? existing.filter((ts) => ts > cutoff) : [];

    if (list.length >= max) {
      const retryAfterSec = Math.max(1, Math.ceil((list[0] + windowMs - now) / 1000));
      c.header('Retry-After', String(retryAfterSec));
      return c.json({ error: message }, 429);
    }

    if (!existing) {
      evictIfFull(now);
    }
    list.push(now);
    hits.delete(key);
    hits.set(key, list);
    return next();
  };
}
