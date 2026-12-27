const CACHE_PREFIX = 'anymath-';
const CACHE_NAME = `${CACHE_PREFIX}shell-v2`;
const MAX_CACHE_ENTRIES = 80;
const PRIVATE_ROUTE_PREFIXES = ['/teacher', '/admin', '/login', '/reset-password', '/oauth', '/upload', '/invite'];

const OFFLINE_HTML = `<!doctype html>
<html lang="ru">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Нет соединения — Математика</title>
    <style>
      body {
        margin: 0;
        min-height: 100vh;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 24px;
        background: #eef1f3;
        color: #151b20;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      }
      main {
        max-width: 440px;
        width: 100%;
        padding: 28px;
        border: 1px solid #d5dde3;
        border-radius: 14px;
        background: #ffffff;
      }
      h1 {
        margin: 0 0 10px;
        font-size: 22px;
        line-height: 1.25;
      }
      p {
        margin: 0 0 18px;
        color: #4b5563;
        font-size: 15px;
        line-height: 1.55;
      }
      button {
        min-height: 44px;
        padding: 10px 18px;
        border: 0;
        border-radius: 10px;
        background: #1f4fd8;
        color: #ffffff;
        font-size: 15px;
        font-weight: 600;
        cursor: pointer;
      }
    </style>
  </head>
  <body>
    <main>
      <h1>Нет соединения с интернетом</h1>
      <p>Проверьте подключение к сети и обновите страницу, чтобы продолжить работу с заданиями и уроками.</p>
      <button type="button" onclick="window.location.reload()">Обновить страницу</button>
    </main>
  </body>
</html>`;

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME).map((key) => caches.delete(key)),
        ),
      )
      .then(() => prunePrivateCacheEntries().catch(() => {}))
      .then(() => self.clients.claim()),
  );
});

function shouldBypass(url) {
  if (url.origin !== self.location.origin) return true;
  const p = url.pathname;
  if (p === '/api' || p.startsWith('/api/')) return true;
  if (p === '/sw.js') return true;
  if (p.startsWith('/@') || p.startsWith('/src/') || p.startsWith('/node_modules/')) {
    return true;
  }
  return false;
}

function isPrivateRoute(pathname) {
  return PRIVATE_ROUTE_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

function shouldCacheNavigation(url) {
  if (url.search) return false;
  if (isPrivateRoute(url.pathname)) return false;
  return true;
}

function isImmutableAsset(pathname) {
  return pathname.startsWith('/assets/');
}

function isStaticShellAsset(pathname) {
  return (
    pathname === '/favicon.svg' ||
    pathname === '/manifest.webmanifest' ||
    pathname === '/icon-192.png' ||
    pathname === '/icon-512.png'
  );
}

async function putInBoundedCache(request, response) {
  const cache = await caches.open(CACHE_NAME);
  await cache.put(request, response);
  const keys = await cache.keys();
  if (keys.length > MAX_CACHE_ENTRIES) {
    const excess = keys.slice(0, keys.length - MAX_CACHE_ENTRIES);
    await Promise.all(excess.map((key) => cache.delete(key)));
  }
}

async function matchShellCache(request) {
  const cache = await caches.open(CACHE_NAME);
  const key = typeof request === 'string' ? new URL(request, self.location.origin).href : request;
  return cache.match(key);
}

async function prunePrivateCacheEntries() {
  const cache = await caches.open(CACHE_NAME);
  const requests = await cache.keys();
  await Promise.all(
    requests.map(async (request) => {
      try {
        const keyUrl = typeof request === 'string' ? request : request.url;
        if (!keyUrl) return;
        const url = new URL(keyUrl, self.location.origin);
        if (isPrivateRoute(url.pathname)) {
          await cache.delete(request);
        }
      } catch {
        // Ignore malformed cache keys during cleanup.
      }
    }),
  );
}

function createCacheWriter(event) {
  let settled = false;
  let resolveWait = () => {};
  const waitPromise = new Promise((resolve) => {
    resolveWait = resolve;
  });
  if (typeof event.waitUntil === 'function') {
    event.waitUntil(waitPromise);
  }
  return {
    write(request, response) {
      if (settled) return;
      settled = true;
      const copy = response.clone();
      putInBoundedCache(request, copy)
        .catch(() => {})
        .finally(() => resolveWait());
    },
    done() {
      if (settled) return;
      settled = true;
      resolveWait();
    },
  };
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (shouldBypass(url)) return;

  if (request.mode === 'navigate') {
    const cacheableNav = shouldCacheNavigation(url);
    const writer = cacheableNav ? createCacheWriter(event) : null;
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (writer && response && response.ok && response.type === 'basic') {
            writer.write(request, response);
          } else {
            writer?.done();
          }
          return response;
        })
        .catch(async () => {
          writer?.done();
          if (cacheableNav) {
            const cached = await matchShellCache(request).catch(() => undefined);
            if (cached) return cached;
            const fallback = await matchShellCache('/').catch(() => undefined);
            if (fallback) return fallback;
          }
          return new Response(OFFLINE_HTML, {
            status: 503,
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          });
        }),
    );
    return;
  }

  if (isImmutableAsset(url.pathname)) {
    const writer = createCacheWriter(event);
    event.respondWith(
      caches
        .open(CACHE_NAME)
        .then((cache) => cache.match(request))
        .catch(() => undefined)
        .then((cached) => {
          if (cached) {
            writer.done();
            return cached;
          }
          return fetch(request)
            .then((response) => {
              if (response && response.ok && response.type === 'basic') {
                writer.write(request, response);
              } else {
                writer.done();
              }
              return response;
            })
            .catch(() => {
              writer.done();
              return new Response('Ресурс недоступен без сети', {
                status: 503,
                statusText: 'Service Unavailable',
                headers: { 'Content-Type': 'text/plain; charset=utf-8' },
              });
            });
        }),
    );
    return;
  }

  if (isStaticShellAsset(url.pathname)) {
    const writer = createCacheWriter(event);
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok && response.type === 'basic') {
            writer.write(request, response);
          } else {
            writer.done();
          }
          return response;
        })
        .catch(async () => {
          writer.done();
          const cached = await matchShellCache(request).catch(() => undefined);
          if (cached) return cached;
          return new Response('Ресурс недоступен без сети', {
            status: 503,
            statusText: 'Service Unavailable',
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          });
        }),
    );
  }
});

self.addEventListener('push', (event) => {
  let data = {};
  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        data = parsed;
      }
    } catch {
      try {
        const text = event.data.text();
        if (text) data = { body: text };
      } catch {
        data = {};
      }
    }
  }

  const title = typeof data.title === 'string' && data.title.trim() ? data.title.trim() : 'Математика';
  const body = typeof data.body === 'string' ? data.body : '';
  const url = typeof data.url === 'string' && data.url.trim() ? data.url.trim() : '/';
  const tag =
    typeof data.tag === 'string' && data.tag.trim()
      ? data.tag.trim()
      : typeof data.kind === 'string' && data.kind.trim()
        ? data.kind.trim()
        : 'anymath';

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag,
      data: { url },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const rawUrl = event.notification && event.notification.data ? event.notification.data.url : '/';
  let targetUrl;
  try {
    const resolved = new URL(typeof rawUrl === 'string' && rawUrl.trim() ? rawUrl.trim() : '/', self.location.origin);
    targetUrl = resolved.origin === self.location.origin ? resolved.href : new URL('/', self.location.origin).href;
  } catch {
    targetUrl = new URL('/', self.location.origin).href;
  }

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (clientList) => {
      for (const client of clientList) {
        try {
          const clientUrl = new URL(client.url);
          if (clientUrl.origin !== self.location.origin) continue;
          if ('focus' in client) {
            await client.focus();
          }
          if ('navigate' in client && client.url !== targetUrl) {
            await client.navigate(targetUrl);
          }
          return client;
        } catch {
          // Try the next open window
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return null;
    }),
  );
});
