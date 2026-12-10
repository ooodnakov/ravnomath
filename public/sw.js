const CACHE_PREFIX = 'anymath-';
const CACHE_NAME = `${CACHE_PREFIX}shell-v1`;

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
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

function shouldBypass(url) {
  if (url.origin !== self.location.origin) return true;
  const p = url.pathname;
  if (p === '/api' || p.startsWith('/api/')) return true;
  if (p === '/sw.js') return true;
  if (
    p.startsWith('/@') ||
    p.startsWith('/src/') ||
    p.startsWith('/node_modules/')
  ) {
    return true;
  }
  return false;
}

function isCacheableAsset(pathname) {
  return (
    pathname.startsWith('/assets/') ||
    pathname === '/favicon.svg' ||
    pathname === '/manifest.webmanifest' ||
    pathname === '/icon-192.png' ||
    pathname === '/icon-512.png'
  );
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (shouldBypass(url)) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok && response.type === 'basic') {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return response;
        })
        .catch(async () => {
          const cached = await caches.match(request).catch(() => undefined);
          if (cached) return cached;
          const fallback = await caches.match('/').catch(() => undefined);
          if (fallback) return fallback;
          return new Response(OFFLINE_HTML, {
            status: 503,
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          });
        }),
    );
    return;
  }

  if (isCacheableAsset(url.pathname)) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok && response.type === 'basic') {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return response;
        })
        .catch(async () => {
          const cached = await caches.match(request).catch(() => undefined);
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

  const title =
    typeof data.title === 'string' && data.title.trim() ? data.title.trim() : 'Математика';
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
    const resolved = new URL(
      typeof rawUrl === 'string' && rawUrl.trim() ? rawUrl.trim() : '/',
      self.location.origin,
    );
    targetUrl =
      resolved.origin === self.location.origin
        ? resolved.href
        : new URL('/', self.location.origin).href;
  } catch {
    targetUrl = new URL('/', self.location.origin).href;
  }

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      .then(async (clientList) => {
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
