import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import katex from 'katex';
import {
  evaluateExpression,
  expressionToLatex,
  expressionsEquivalent,
  parseExpression,
} from '../shared/math/expression.ts';
import { ApiError, fetchHomeworks } from '../src/api.ts';

const ROOT = path.resolve(import.meta.dir, '..');

describe('math expression engine: odd roots > 3 and shifted domains', () => {
  test('evaluates odd integer roots of degree > 3 on negative inputs', () => {
    const evalNum = (expr: string, scope: Record<string, number> = {}): number => {
      const parsed = parseExpression(expr);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) throw new Error(parsed.error);
      return evaluateExpression(parsed.ast, scope);
    };

    expect(evalNum('\\sqrt[5]{-32}')).toBeCloseTo(-2, 12);
    expect(evalNum('\\sqrt[5]{32}')).toBeCloseTo(2, 12);
    expect(evalNum('\\sqrt[5]{0}')).toBe(0);
    expect(evalNum('\\sqrt[7]{-128}')).toBeCloseTo(-2, 12);
    expect(evalNum('2\\sqrt[5]{-32}')).toBeCloseTo(-4, 12);
    expect(evalNum('\\sqrt[5]{-x^2 - 1}', { x: 0 })).toBeCloseTo(-1, 12);
    expect(evalNum('\\sqrt[5]{-x^2 - 1}', { x: 2 })).toBeCloseTo(-Math.pow(5, 1 / 5), 12);

    // Even roots on negative inputs remain NaN
    expect(Number.isNaN(evalNum('\\sqrt[4]{-16}'))).toBe(true);
    expect(evalNum('\\sqrt[4]{16}')).toBeCloseTo(2, 12);

    // Non-integer roots on negative inputs remain NaN
    expect(Number.isNaN(evalNum('\\sqrt[2.5]{-8}'))).toBe(true);
  });

  test('checks equivalence and LaTeX formatting for higher-degree roots', () => {
    expect(expressionsEquivalent('\\sqrt[5]{-32}', '-2')).toBe(true);
    expect(expressionsEquivalent('\\sqrt[5]{-x^2 - 1}', '\\sqrt[5]{-x^2 - 1}')).toBe(true);
    expect(expressionsEquivalent('\\sqrt[5]{-x^2 - 1}', '-\\sqrt[5]{x^2 + 1}')).toBe(true);
    expect(expressionsEquivalent('\\sqrt[5]{-x}', '-\\sqrt[5]{x}')).toBe(true);
    expect(expressionsEquivalent('\\sqrt[5]{-x^2 - 1}', '\\sqrt[5]{-x^2 - 2}')).toBe(false);

    // Domain parity: even root matches fractional power on x >= 0, odd root differs on x < 0
    expect(expressionsEquivalent('\\sqrt[4]{x}', 'x^(1/4)')).toBe(true);
    expect(expressionsEquivalent('\\sqrt[2]{x}', 'sqrt(x)')).toBe(true);
    expect(expressionsEquivalent('\\sqrt[5]{x}', 'x^(1/5)')).toBe(false);

    // Implicit multiplication before higher-degree root
    const parsed = parseExpression('x\\sqrt[5]{y}');
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.variables).toEqual(['x', 'y']);
      expect(evaluateExpression(parsed.ast, { x: 3, y: -32 })).toBeCloseTo(-6, 12);
    }

    const latex = expressionToLatex('\\sqrt[5]{-32}');
    expect(latex).toBe('\\sqrt[5]{-32}');
    expect(() => katex.renderToString(latex, { throwOnError: true })).not.toThrow();
  });

  test('adaptively samples shifted domains outside +-37.73 while rejecting unequal expressions', () => {
    expect(expressionsEquivalent('sqrt(x - 40)', 'sqrt(x - 40)')).toBe(true);
    expect(expressionsEquivalent('sqrt(x - 40)', '(x - 40)^(1/2)')).toBe(true);
    expect(expressionsEquivalent('ln(x - 100)', 'ln(x - 100)')).toBe(true);
    expect(expressionsEquivalent('ln(x - 100) + ln(2)', 'ln(2x - 200)')).toBe(true);
    expect(expressionsEquivalent('sqrt(x - 1000)', '(x - 1000)^(1/2)')).toBe(true);
    expect(expressionsEquivalent('sqrt(x - 100000)', '(x - 100000)^(1/2)')).toBe(true);
    expect(expressionsEquivalent('arcsin(x - 50)', 'pi/2 - arccos(x - 50)')).toBe(true);
    expect(expressionsEquivalent('sqrt(-x - 60)', '(-x - 60)^(1/2)')).toBe(true);
    expect(expressionsEquivalent('sqrt(x + y - 100)', '(x + y - 100)^(1/2)')).toBe(true);

    // Unequal expressions and empty domains remain false
    expect(expressionsEquivalent('sqrt(x - 40)', 'sqrt(x - 41)')).toBe(false);
    expect(expressionsEquivalent('sqrt(x - 40)', 'sqrt(x - 50)')).toBe(false);
    expect(expressionsEquivalent('ln(x - 100)', 'ln(x - 100) + 0.01')).toBe(false);
    expect(expressionsEquivalent('sqrt(-x^2 - 1)', 'sqrt(-x^2 - 1)')).toBe(false);
    expect(expressionsEquivalent('sqrt(-x^2 - 1)', 'sqrt(-x^2 - 2)')).toBe(false);
  });
});

describe('src/api.ts: AbortError passthrough', () => {
  test('re-throws DOMException and Error AbortError without wrapping in ApiError', async () => {
    const originalFetch = globalThis.fetch;
    try {
      const domAbort = new DOMException('Aborted', 'AbortError');
      globalThis.fetch = (async () => {
        throw domAbort;
      }) as unknown as typeof fetch;

      await expect(fetchHomeworks()).rejects.toBe(domAbort);

      const errAbort = new Error('Signal aborted');
      errAbort.name = 'AbortError';
      globalThis.fetch = (async () => {
        throw errAbort;
      }) as unknown as typeof fetch;

      await expect(fetchHomeworks()).rejects.toBe(errAbort);

      globalThis.fetch = (async () => {
        throw new TypeError('Failed to fetch');
      }) as unknown as typeof fetch;

      try {
        await fetchHomeworks();
        throw new Error('Expected ApiError to be thrown');
      } catch (err) {
        expect(err).toBeInstanceOf(ApiError);
        expect((err as ApiError).status).toBe(0);
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('public/sw.js: cache v2, bounded cache-first assets, and private navigation bypass', () => {
  function createSwHarness(fetchImpl: (req: Request) => Promise<Response>) {
    const swSource = fs.readFileSync(path.join(ROOT, 'public/sw.js'), 'utf8');
    const listeners = new Map<string, (event: unknown) => void>();
    const cacheStore = new Map<string, Map<string, Response>>();

    const getBucket = (name: string) => {
      let bucket = cacheStore.get(name);
      if (!bucket) {
        bucket = new Map();
        cacheStore.set(name, bucket);
      }
      return bucket;
    };

    const makeCacheObj = (name: string) => ({
      async put(req: Request | string, res: Response) {
        const key = typeof req === 'string' ? req : req.url;
        const bucket = getBucket(name);
        bucket.delete(key);
        bucket.set(key, res);
      },
      async match(req: Request | string) {
        const key = typeof req === 'string' ? req : req.url;
        const hit = getBucket(name).get(key);
        return hit ? hit.clone() : undefined;
      },
      async keys() {
        return Array.from(getBucket(name).keys()).map((url) => ({ url }));
      },
      async delete(req: Request | { url: string } | string) {
        const key = typeof req === 'string' ? req : req.url;
        return getBucket(name).delete(key);
      },
    });

    const mockCaches = {
      async open(name: string) {
        return makeCacheObj(name);
      },
      async keys() {
        return Array.from(cacheStore.keys());
      },
      async delete(name: string) {
        return cacheStore.delete(name);
      },
      async match(req: Request | string) {
        const key =
          typeof req === 'string'
            ? new URL(req, 'https://math.example.com').href
            : req.url;
        for (const bucket of cacheStore.values()) {
          const hit = bucket.get(key);
          if (hit) return hit.clone();
        }
        return undefined;
      },
    };

    const mockSelf = {
      location: new URL('https://math.example.com/sw.js'),
      addEventListener(type: string, fn: (event: unknown) => void) {
        listeners.set(type, fn);
      },
      skipWaiting: async () => undefined,
      clients: {
        claim: async () => undefined,
        matchAll: async () => [],
      },
      registration: {
        showNotification: async () => undefined,
      },
    };

    const runner = new Function('self', 'caches', 'fetch', 'URL', 'Response', swSource);
    runner(mockSelf, mockCaches, fetchImpl, URL, Response);

    const dispatchActivate = async () => {
      const waitPromises: Promise<unknown>[] = [];
      const handler = listeners.get('activate');
      expect(handler).toBeDefined();
      handler?.({
        waitUntil: (p: Promise<unknown>) => waitPromises.push(p),
      });
      await Promise.all(waitPromises);
    };

    const dispatchFetch = async (
      url: string,
      opts: { mode?: 'navigate' | 'cors' | 'no-cors' | 'same-origin'; method?: string } = {},
    ): Promise<{ response: Response | null; waitUntilCount: number }> => {
      const waitPromises: Promise<unknown>[] = [];
      let responsePromise: Promise<Response> | null = null;
      const req = {
        url,
        method: opts.method ?? 'GET',
        mode: opts.mode ?? 'cors',
      } as unknown as Request;
      const handler = listeners.get('fetch');
      expect(handler).toBeDefined();
      handler?.({
        request: req,
        respondWith: (p: Promise<Response>) => {
          responsePromise = p;
        },
        waitUntil: (p: Promise<unknown>) => {
          waitPromises.push(p);
        },
      });
      const resolvedPromise = responsePromise as Promise<Response> | null;
      const response = resolvedPromise ? await resolvedPromise : null;
      await Promise.all(waitPromises);
      return { response, waitUntilCount: waitPromises.length };
    };

    return { cacheStore, dispatchActivate, dispatchFetch };
  }

  function makeBasicResponse(body: string, status = 200): Response {
    const res = new Response(body, { status });
    Object.defineProperty(res, 'type', { value: 'basic', configurable: true });
    const origClone = res.clone.bind(res);
    res.clone = () => {
      const cloned = origClone();
      Object.defineProperty(cloned, 'type', { value: 'basic', configurable: true });
      return cloned;
    };
    return res;
  }

  test('activate removes legacy anymath-shell-v1 cache and keeps anymath-shell-v2', async () => {
    const harness = createSwHarness(async () => makeBasicResponse('ok'));
    harness.cacheStore.set('anymath-shell-v1', new Map([['https://math.example.com/', makeBasicResponse('old')]]));
    harness.cacheStore.set('anymath-shell-v2', new Map([['https://math.example.com/', makeBasicResponse('new')]]));
    harness.cacheStore.set('unrelated-cache', new Map());

    await harness.dispatchActivate();

    expect(harness.cacheStore.has('anymath-shell-v1')).toBe(false);
    expect(harness.cacheStore.has('anymath-shell-v2')).toBe(true);
    expect(harness.cacheStore.has('unrelated-cache')).toBe(true);
  });

  test('uses cache-first with bounded size (<= 80) and waitUntil for /assets/*', async () => {
    let fetchCalls = 0;
    const harness = createSwHarness(async (req) => {
      fetchCalls += 1;
      return makeBasicResponse(`asset:${req.url}`);
    });

    const first = await harness.dispatchFetch('https://math.example.com/assets/app-123.js');
    expect(first.waitUntilCount).toBe(1);
    expect(await first.response?.text()).toBe('asset:https://math.example.com/assets/app-123.js');
    expect(fetchCalls).toBe(1);

    // Second request hits cache without calling fetch
    const second = await harness.dispatchFetch('https://math.example.com/assets/app-123.js');
    expect(await second.response?.text()).toBe('asset:https://math.example.com/assets/app-123.js');
    expect(fetchCalls).toBe(1);

    // Populate 85 unique assets and verify cache stays bounded at 80 entries
    for (let i = 0; i < 85; i += 1) {
      await harness.dispatchFetch(`https://math.example.com/assets/chunk-${i}.js`);
    }
    const bucket = harness.cacheStore.get('anymath-shell-v2');
    expect(bucket).toBeDefined();
    expect(bucket!.size).toBeLessThanOrEqual(80);
  });

  test('never caches navigation HTML with query strings or private routes', async () => {
    let shouldFail = false;
    const harness = createSwHarness(async (req) => {
      if (shouldFail) throw new TypeError('offline');
      return makeBasicResponse(`<html>${req.url}</html>`);
    });

    // Public root navigation IS cached via waitUntil
    const rootRes = await harness.dispatchFetch('https://math.example.com/', { mode: 'navigate' });
    expect(rootRes.waitUntilCount).toBe(1);
    expect(harness.cacheStore.get('anymath-shell-v2')?.has('https://math.example.com/')).toBe(true);

    // Query strings and private routes are NEVER cached
    const uncacheableUrls = [
      'https://math.example.com/?peer=teacher-1',
      'https://math.example.com/notes?q=test',
      'https://math.example.com/teacher',
      'https://math.example.com/teacher/review/42',
      'https://math.example.com/admin',
      'https://math.example.com/admin/users',
      'https://math.example.com/login',
      'https://math.example.com/reset-password',
      'https://math.example.com/oauth/authorize',
      'https://math.example.com/upload/abc123',
    ];

    for (const url of uncacheableUrls) {
      const res = await harness.dispatchFetch(url, { mode: 'navigate' });
      expect(res.waitUntilCount).toBe(0);
      expect(res.response?.status).toBe(200);
      expect(harness.cacheStore.get('anymath-shell-v2')?.has(url)).toBe(false);
    }

    // Offline private route returns 503 offline HTML instead of cached public shell
    shouldFail = true;
    const offlineTeacher = await harness.dispatchFetch('https://math.example.com/teacher', {
      mode: 'navigate',
    });
    expect(offlineTeacher.response?.status).toBe(503);
    expect(await offlineTeacher.response?.text()).toContain('Нет соединения с интернетом');
  });
});
