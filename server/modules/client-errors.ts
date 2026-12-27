import { bodyLimit } from 'hono/body-limit';
import type { Hono } from 'hono';
import {
  CLIENT_ERROR_AREAS,
  CLIENT_ERROR_KINDS,
  type ClientErrorArea,
  type ClientErrorKind,
} from '../../shared/contracts/client-errors.ts';
import { resolveRequestOrigin } from '../shared/http.ts';
import { extractClientIp, rateLimit } from '../shared/rate-limit.ts';
import type { AppContext, AppDeps, AppEnv, AppMiddleware } from '../types.ts';

export const CLIENT_ERROR_MAX_BODY_BYTES = 1024;
export const CLIENT_ERROR_RATE_LIMIT_MAX = 60;
const CLIENT_ERROR_RATE_LIMIT_WINDOW_MS = 60_000;

interface ClientErrorSignal {
  kind: ClientErrorKind;
  area: ClientErrorArea;
}

const JSON_MEDIA_TYPE_RE = /^application\/([\w.-]+\+)?json$/i;
const SAME_ORIGIN_ERROR = 'Запрос должен быть отправлен с того же источника';

const clientErrorBodyLimit = bodyLimit({
  maxSize: CLIENT_ERROR_MAX_BODY_BYTES,
  onError: (c) => c.json({ error: 'Слишком большое тело запроса' }, 413),
});

function isAllowlisted<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

function parseClientErrorSignal(raw: unknown): ClientErrorSignal | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (Object.keys(record).length !== 2 || !Object.hasOwn(record, 'kind') || !Object.hasOwn(record, 'area')) {
    return null;
  }
  const kind = record.kind;
  const area = record.area;
  if (!isAllowlisted(kind, CLIENT_ERROR_KINDS) || !isAllowlisted(area, CLIENT_ERROR_AREAS)) {
    return null;
  }
  return { kind, area };
}

function normalizeOrigin(raw: string | null | undefined): string | null {
  const value = (raw || '').trim();
  if (!value || value.toLowerCase() === 'null') return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function isAllowedOrigin(c: AppContext, candidate: string): boolean {
  const requestOrigin = normalizeOrigin(
    resolveRequestOrigin(c, { useEnvFallback: false, fallbackOrigin: 'http://localhost' }),
  );
  return Boolean(requestOrigin && candidate === requestOrigin);
}

function createSameOriginGuard(): AppMiddleware {
  return async (c, next) => {
    const fetchSite = c.req.header('sec-fetch-site')?.trim().toLowerCase();
    if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
      return c.json({ error: SAME_ORIGIN_ERROR }, 403);
    }

    const rawOrigin = c.req.header('origin');
    if (rawOrigin !== undefined) {
      const origin = normalizeOrigin(rawOrigin);
      if (!origin || !isAllowedOrigin(c, origin)) {
        return c.json({ error: SAME_ORIGIN_ERROR }, 403);
      }
      return next();
    }

    const rawReferer = c.req.header('referer');
    if (rawReferer !== undefined) {
      const refererOrigin = normalizeOrigin(rawReferer);
      if (!refererOrigin || !isAllowedOrigin(c, refererOrigin)) {
        return c.json({ error: SAME_ORIGIN_ERROR }, 403);
      }
    }
    return next();
  };
}

function readJsonMediaType(c: AppContext): string {
  return (c.req.header('content-type') || '').split(';')[0].trim().toLowerCase();
}

export function registerClientErrorRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { logger } = deps;
  const clientErrorLimiter = rateLimit({
    windowMs: CLIENT_ERROR_RATE_LIMIT_WINDOW_MS,
    max: CLIENT_ERROR_RATE_LIMIT_MAX,
    keyGenerator: (c) => `client-errors:${extractClientIp(c)}`,
    message: 'Слишком много сообщений об ошибках. Попробуйте позже.',
    // Keep the anonymous beacon rate-limited under the test runner as well.
    force: true,
  });
  const sameOriginGuard = createSameOriginGuard();

  app.post('/api/client-errors', sameOriginGuard, clientErrorLimiter, clientErrorBodyLimit, async (c) => {
    if (!JSON_MEDIA_TYPE_RE.test(readJsonMediaType(c))) {
      return c.json({ error: 'Ожидается Content-Type: application/json' }, 415);
    }

    let payload: unknown;
    try {
      payload = await c.req.json();
    } catch {
      return c.json({ error: 'Некорректные данные' }, 400);
    }

    const signal = parseClientErrorSignal(payload);
    if (!signal) {
      return c.json({ error: 'Некорректные данные' }, 400);
    }

    logger.info('client_error_signal', { kind: signal.kind, area: signal.area });
    return c.body(null, 204);
  });
}
