function defaultKeyGenerator(c) {
  const forwarded = c.req.header('x-forwarded-for');
  const ip = forwarded ? forwarded.split(',')[0].trim() : c.req.header('x-real-ip') || 'local';
  return `${ip}:${c.req.path}`;
}

/**
 * Sliding-window in-memory rate limiter middleware for Hono.
 * Disabled by default when NODE_ENV === 'test' unless `force: true`.
 */
export function rateLimit({
  windowMs = 60_000,
  max = 60,
  keyGenerator = defaultKeyGenerator,
  message = 'Слишком много запросов. Попробуйте позже.',
  force = false,
} = {}) {
  const hits = new Map();
  let lastPrune = Date.now();

  function prune(now) {
    if (now - lastPrune < windowMs) return;
    lastPrune = now;
    const cutoff = now - windowMs;
    for (const [key, timestamps] of hits.entries()) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) hits.delete(key);
      else hits.set(key, active);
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
    const list = (hits.get(key) || []).filter((ts) => ts > cutoff);

    if (list.length >= max) {
      const retryAfterSec = Math.max(1, Math.ceil((list[0] + windowMs - now) / 1000));
      c.header('Retry-After', String(retryAfterSec));
      return c.json({ error: message }, 429);
    }

    list.push(now);
    hits.set(key, list);
    return next();
  };
}
