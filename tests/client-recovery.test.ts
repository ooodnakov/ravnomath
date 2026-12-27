import { describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ClientErrorArea, ClientErrorKind } from '../shared/contracts/client-errors';
import {
  ClientRecovery,
  ClientRecoveryBoundary,
  createClientErrorReporter,
  installClientRecoveryListeners,
  isChunkLoadError,
  resolveClientErrorArea,
  type ClientErrorReporter,
} from '../src/components/ClientRecovery.tsx';

function createFetchRecorder() {
  const calls: Array<{ input: unknown; init: RequestInit | undefined }> = [];
  const fetchImpl = ((input: unknown, init?: RequestInit) => {
    calls.push({ input, init });
    return Promise.resolve(new Response(null, { status: 204 }));
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

function createFakeTarget() {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const target = {
    addEventListener(type: string, listener: (event: unknown) => void) {
      let bucket = listeners.get(type);
      if (!bucket) {
        bucket = new Set();
        listeners.set(type, bucket);
      }
      bucket.add(listener);
    },
    removeEventListener(type: string, listener: (event: unknown) => void) {
      listeners.get(type)?.delete(listener);
    },
  };
  return {
    target,
    dispatch(type: string, event: unknown) {
      for (const listener of Array.from(listeners.get(type) ?? [])) {
        listener(event);
      }
    },
    listenerCount(type: string) {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

function makeEvent(defaultPrevented = false) {
  return {
    defaultPrevented,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {},
  };
}

describe('chunk error classification', () => {
  test('recognizes browser dynamic import, Vite preload, and ChunkLoadError failures', () => {
    expect(
      isChunkLoadError(new Error('Failed to fetch dynamically imported module: https://math.example/assets/a.js')),
    ).toBe(true);
    expect(
      isChunkLoadError(new Error('error loading dynamically imported module: https://math.example/assets/a.js')),
    ).toBe(true);
    expect(isChunkLoadError(new Error('Importing a module script failed.'))).toBe(true);
    expect(isChunkLoadError(new Error('Unable to preload CSS for /assets/a.css'))).toBe(true);
    expect(isChunkLoadError(new Error('Loading chunk 42 failed.'))).toBe(true);

    const named = new Error('opaque failure');
    named.name = 'ChunkLoadError';
    expect(isChunkLoadError(named)).toBe(true);
    expect(isChunkLoadError('Failed to load module script')).toBe(true);
  });

  test('does not treat generic, network, or cyclic errors as chunk failures', () => {
    expect(isChunkLoadError(new Error('boom'))).toBe(false);
    expect(isChunkLoadError(new TypeError('Failed to fetch'))).toBe(false);
    expect(isChunkLoadError(new Error('401 Unauthorized'))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
    expect(isChunkLoadError(undefined)).toBe(false);
    expect(isChunkLoadError(42)).toBe(false);
    expect(isChunkLoadError({})).toBe(false);

    const outer = new Error('wrapper') as Error & { cause?: unknown };
    outer.cause = new Error('Failed to fetch dynamically imported module: /assets/x.js');
    expect(isChunkLoadError(outer)).toBe(true);

    const cyclicA: { cause?: unknown } = {};
    const cyclicB: { cause?: unknown } = { cause: cyclicA };
    cyclicA.cause = cyclicB;
    expect(isChunkLoadError(cyclicA)).toBe(false);
  });
});

describe('monitoring area resolution', () => {
  test('maps routes to coarse areas without matching lookalike prefixes', () => {
    expect(resolveClientErrorArea('/')).toBe('landing');
    expect(resolveClientErrorArea('/landing')).toBe('landing');
    expect(resolveClientErrorArea('/try')).toBe('landing');
    expect(resolveClientErrorArea('/privacy')).toBe('landing');
    expect(resolveClientErrorArea('/terms')).toBe('landing');
    expect(resolveClientErrorArea('/notes')).toBe('lesson');
    expect(resolveClientErrorArea('/notes/lesson-1')).toBe('lesson');
    expect(resolveClientErrorArea('/lessons/lesson-1/')).toBe('lesson');
    expect(resolveClientErrorArea('/homework/hw-1')).toBe('assignment');
    expect(resolveClientErrorArea('/assignments/a-1')).toBe('assignment');
    expect(resolveClientErrorArea('/submissions/s-1')).toBe('assignment');
    expect(resolveClientErrorArea('/boards')).toBe('board');
    expect(resolveClientErrorArea('/boards/board-1')).toBe('board');
    expect(resolveClientErrorArea('/teacher')).toBe('teacher');
    expect(resolveClientErrorArea('/teacher/boards/1')).toBe('teacher');
    expect(resolveClientErrorArea('/admin/users')).toBe('admin');
    expect(resolveClientErrorArea('/teacherish')).toBe('other');
    expect(resolveClientErrorArea('/administer')).toBe('other');
    expect(resolveClientErrorArea('/login')).toBe('other');
    expect(resolveClientErrorArea('/oauth/authorize')).toBe('other');
    expect(resolveClientErrorArea('')).toBe('other');
    expect(resolveClientErrorArea('/notes/1?draft=secret#section')).toBe('lesson');
    expect(resolveClientErrorArea('https://math.example/teacher/42')).toBe('teacher');
  });
});

describe('client error reporter', () => {
  test('posts only a validated kind/area payload same-origin without credentials', () => {
    const { calls, fetchImpl } = createFetchRecorder();
    const reporter = createClientErrorReporter({
      fetch: fetchImpl,
      now: () => 10_000,
      isOnline: () => true,
    });

    expect(reporter.report('chunk', 'lesson')).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.input).toBe('/api/client-errors');
    const init = calls[0]?.init;
    expect(init?.method).toBe('POST');
    expect(init?.mode).toBe('same-origin');
    expect(init?.credentials).toBe('omit');
    expect(init?.referrerPolicy).toBe('no-referrer');
    expect(init?.keepalive).toBe(true);
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(init?.body).toBe(JSON.stringify({ kind: 'chunk', area: 'lesson' }));

    const parsed = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual(['area', 'kind']);
    expect(parsed).toEqual({ kind: 'chunk', area: 'lesson' });
  });

  test('rejects invalid kinds/areas and skips delivery while offline', () => {
    const { calls, fetchImpl } = createFetchRecorder();
    let online = false;
    const reporter = createClientErrorReporter({
      fetch: fetchImpl,
      now: () => 0,
      isOnline: () => online,
    });

    expect(reporter.report('chunk', 'lesson')).toBe(false);
    expect(calls).toHaveLength(0);

    online = true;
    const invalidArea = 'secret-area' as unknown as ClientErrorArea;
    const invalidKind = 'nope' as unknown as ClientErrorKind;
    expect(reporter.report('chunk', invalidArea)).toBe(false);
    expect(reporter.report(invalidKind, 'lesson')).toBe(false);
    expect(calls).toHaveLength(0);
    expect(reporter.report('chunk', 'lesson')).toBe(true);
    expect(calls).toHaveLength(1);
  });

  test('dedupes repeated failures and throttles bursts per sliding window', () => {
    const { calls, fetchImpl } = createFetchRecorder();
    let now = 0;
    const reporter = createClientErrorReporter({
      fetch: fetchImpl,
      now: () => now,
      isOnline: () => true,
    });

    expect(reporter.report('chunk', 'lesson')).toBe(true);

    // Same kind and area inside the dedupe window are dropped.
    now = 29_999;
    expect(reporter.report('chunk', 'lesson')).toBe(false);

    // The dedupe window elapsed, so the same failure can be sent again.
    now = 30_000;
    expect(reporter.report('chunk', 'lesson')).toBe(true);

    now = 30_001;
    expect(reporter.report('chunk', 'lesson')).toBe(false);
    expect(reporter.report('error', 'board')).toBe(true);
    expect(reporter.report('rejection', 'other')).toBe(true);

    // Four reports were sent inside the sliding throttle window.
    expect(reporter.report('render', 'landing')).toBe(false);
    expect(calls).toHaveLength(4);

    // Once the oldest report leaves the window, new signals are accepted.
    now = 60_000;
    expect(reporter.report('render', 'landing')).toBe(true);
    expect(calls).toHaveLength(5);
    expect(calls.map((call) => JSON.parse(String(call.init?.body)))).toEqual([
      { kind: 'chunk', area: 'lesson' },
      { kind: 'chunk', area: 'lesson' },
      { kind: 'error', area: 'board' },
      { kind: 'rejection', area: 'other' },
      { kind: 'render', area: 'landing' },
    ]);
  });

  test('delivery failures are swallowed and synchronous re-entry is ignored', () => {
    const throwingFetch = (() => {
      throw new Error('network down');
    }) as unknown as typeof fetch;
    const throwingReporter = createClientErrorReporter({
      fetch: throwingFetch,
      now: () => 0,
      isOnline: () => true,
    });
    expect(() => throwingReporter.report('error', 'other')).not.toThrow();

    const reentrantResults: boolean[] = [];
    let reentrantReporter: ClientErrorReporter;
    const reentrantFetch = (() => {
      reentrantResults.push(reentrantReporter.report('rejection', 'other'));
      return Promise.reject(new Error('network down'));
    }) as unknown as typeof fetch;
    reentrantReporter = createClientErrorReporter({
      fetch: reentrantFetch,
      now: () => 0,
      isOnline: () => true,
    });
    expect(reentrantReporter.report('chunk', 'landing')).toBe(true);
    expect(reentrantResults).toEqual([false]);

    const noFetchReporter = createClientErrorReporter({
      fetch: null,
      isOnline: () => true,
    });
    expect(noFetchReporter.report('chunk', 'landing')).toBe(false);
  });
});

describe('client recovery monitoring listeners', () => {
  test('chunk failures show recovery and report without cancelling browser events', () => {
    const fake = createFakeTarget();
    const { calls, fetchImpl } = createFetchRecorder();
    const failures: string[] = [];
    const reporter = createClientErrorReporter({
      fetch: fetchImpl,
      now: () => 0,
      isOnline: () => true,
    });
    const remove = installClientRecoveryListeners({
      target: fake.target,
      getPathname: () => '/notes/lesson-1',
      reporter,
      onFailure: (failure) => failures.push(failure),
    });

    const preloadEvent = {
      ...makeEvent(),
      payload: new Error('Failed to fetch dynamically imported module: /assets/a.js'),
    };
    fake.dispatch('vite:preloadError', preloadEvent);
    expect(preloadEvent.defaultPrevented).toBe(false);
    expect(failures).toEqual(['chunk']);
    expect(calls).toHaveLength(1);
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      kind: 'chunk',
      area: 'lesson',
    });

    // A second chunk signal for the same area is deduped rather than double-reported.
    const chunkErrorEvent = {
      ...makeEvent(),
      error: new Error('Failed to fetch dynamically imported module: /assets/a.js'),
      message: 'Failed to fetch dynamically imported module: /assets/a.js',
    };
    fake.dispatch('error', chunkErrorEvent);
    expect(chunkErrorEvent.defaultPrevented).toBe(false);
    expect(failures).toEqual(['chunk']);
    expect(calls).toHaveLength(1);

    // Non-chunk window and promise errors are reported but never hidden or recovered.
    const genericEvent = {
      ...makeEvent(),
      error: new Error('boom'),
      message: 'boom',
    };
    fake.dispatch('error', genericEvent);
    expect(genericEvent.defaultPrevented).toBe(false);

    const rejectionEvent = {
      ...makeEvent(),
      reason: new Error('network request failed'),
    };
    fake.dispatch('unhandledrejection', rejectionEvent);
    expect(rejectionEvent.defaultPrevented).toBe(false);
    expect(failures).toEqual(['chunk']);
    expect(calls.map((call) => JSON.parse(String(call.init?.body)))).toEqual([
      { kind: 'chunk', area: 'lesson' },
      { kind: 'error', area: 'lesson' },
      { kind: 'rejection', area: 'lesson' },
    ]);

    const chunkRejection = {
      ...makeEvent(),
      reason: new Error('Importing a module script failed.'),
    };
    fake.dispatch('unhandledrejection', chunkRejection);
    expect(chunkRejection.defaultPrevented).toBe(false);
    expect(failures).toEqual(['chunk']);
    expect(calls).toHaveLength(3);

    remove();
    expect(fake.listenerCount('vite:preloadError')).toBe(0);
    expect(fake.listenerCount('error')).toBe(0);
    expect(fake.listenerCount('unhandledrejection')).toBe(0);
  });

  test('falls back to other area when pathname lookup throws', () => {
    const fake = createFakeTarget();
    const { calls, fetchImpl } = createFetchRecorder();
    const reporter = createClientErrorReporter({
      fetch: fetchImpl,
      now: () => 0,
      isOnline: () => true,
    });
    const remove = installClientRecoveryListeners({
      target: fake.target,
      getPathname: () => {
        throw new Error('location unavailable');
      },
      reporter,
    });
    fake.dispatch('unhandledrejection', { reason: new Error('boom') });
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      kind: 'rejection',
      area: 'other',
    });
    remove();
  });
});

describe('ClientRecoveryBoundary classification and reporting', () => {
  test('classifies rejected lazy imports as chunk and other render errors as render', () => {
    expect(
      ClientRecoveryBoundary.getDerivedStateFromError(
        new Error('Failed to fetch dynamically imported module: /assets/route.js'),
      ),
    ).toEqual({ failure: 'chunk' });
    expect(ClientRecoveryBoundary.getDerivedStateFromError(new Error('Importing a module script failed.'))).toEqual({
      failure: 'chunk',
    });
    expect(ClientRecoveryBoundary.getDerivedStateFromError(new Error('render failure'))).toEqual({ failure: 'render' });
    expect(ClientRecoveryBoundary.getDerivedStateFromError('render string')).toEqual({
      failure: 'render',
    });
  });

  test('componentDidCatch reports chunk and render failures once per dedupe window', () => {
    const { calls, fetchImpl } = createFetchRecorder();
    const reporter = createClientErrorReporter({
      fetch: fetchImpl,
      now: () => 0,
      isOnline: () => true,
    });
    const boundary = new ClientRecoveryBoundary({
      children: null,
      reporter,
      getPathname: () => '/boards/42',
    });

    boundary.componentDidCatch(new Error('Failed to fetch dynamically imported module: /assets/board.js'));
    boundary.componentDidCatch(new Error('Failed to fetch dynamically imported module: /assets/board.js'));
    boundary.componentDidCatch(new Error('render failure'));

    const payloads = calls.map((call) => JSON.parse(String(call.init?.body)));
    expect(payloads).toEqual([
      { kind: 'chunk', area: 'board' },
      { kind: 'render', area: 'board' },
    ]);
  });
});

describe('ClientRecovery render fallback', () => {
  test('shows offline messaging and disabled explicit reload button while offline', () => {
    const html = renderToStaticMarkup(React.createElement(ClientRecovery, { failure: 'chunk', online: false }));
    expect(html).toContain('role="alert"');
    expect(html).toContain('Не удалось загрузить страницу');
    expect(html).toContain('Возможно, приложение обновилось во время работы.');
    expect(html).toContain('Нет соединения с интернетом.');
    expect(html).toContain('Черновики и сохранённые данные не будут удалены.');
    expect(html).toContain('Обновить страницу');
    expect(html).toMatch(/<button[^>]*disabled/);
  });

  test('shows render recovery with an enabled explicit reload button when online', () => {
    const html = renderToStaticMarkup(React.createElement(ClientRecovery, { failure: 'render', online: true }));
    expect(html).toContain('Не удалось отобразить страницу');
    expect(html).toContain('Произошла ошибка при отображении.');
    expect(html).not.toContain('Нет соединения с интернетом.');
    expect(html).not.toMatch(/<button[^>]*disabled/);
  });
});
