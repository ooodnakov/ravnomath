import { expect, test } from '@playwright/test';
import type { WhiteboardDetail } from '../src/whiteboard/whiteboardApi.ts';
import { applyAuth, createPrivateStudentBoard } from './support/helpers.ts';

test.afterEach(async ({ page }) => {
  expect(await page.pageErrors(), 'Uncaught client errors').toEqual([]);
});

test('built geometry lesson moves the vertex without loading Excalidraw', async ({ page }) => {
  const eagerChunks: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (/\/assets\/(?:excalidraw|WhiteboardCanvas).*\.js$/i.test(pathname)) eagerChunks.push(pathname);
  });

  await page.goto('/try?lesson=geometry');
  await expect(page.locator('script[type="module"][src^="/assets/"]').first()).toBeAttached();
  const drawing = page.locator('.jxgbox svg');
  await expect(drawing).toBeVisible();
  const vertex = drawing.locator('text').filter({ hasText: /^C$/ });
  await expect(vertex).toBeVisible();
  const initialX = Number.parseFloat((await vertex.getAttribute('x')) ?? '');
  const range = page.locator('.geometry-lesson__range');
  const initial = await range.inputValue();
  const step = Number(await range.getAttribute('step'));
  expect(step).toBeGreaterThan(0);
  await range.press('ArrowRight');
  expect(Number(await range.inputValue())).toBeCloseTo(Number(initial) + step, 6);
  await expect.poll(async () => Number.parseFloat((await vertex.getAttribute('x')) ?? '')).toBeGreaterThan(initialX);
  await page.locator('.geometry-lesson__reset').click();
  await expect(range).toHaveValue(initial);
  expect(eagerChunks).toEqual([]);
});

test('a student can draw and persist a rectangle in a private board', async ({ page, request }) => {
  const id = await createPrivateStudentBoard(page, request);
  await page.goto(`/boards/${id}`);
  const canvas = page.locator('.whiteboard-canvas-stage .excalidraw .interactive');
  await expect(canvas).toBeVisible();
  await expect(page.locator('.whiteboard-bar__dot--live')).toBeAttached();
  await canvas.click();
  await page.keyboard.press('r');
  const box = await canvas.boundingBox();
  if (!box) throw new Error('The board canvas disappeared before drawing');
  await page.mouse.move(box.x + box.width * 0.52, box.y + box.height * 0.42);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.73, box.y + box.height * 0.63, { steps: 8 });
  await page.mouse.up();

  // The live indicator acknowledges the socket, not the debounced database write.
  await expect
    .poll(
      async () => {
        const response = await page.request.get(`/api/whiteboards/${id}`);
        await expect(response).toBeOK();
        const { board } = (await response.json()) as { board: WhiteboardDetail };
        return board.sceneData.elements.some(
          (element) =>
            element.type === 'rectangle' &&
            !element.isDeleted &&
            Number(element.width) > 0 &&
            Number(element.height) > 0,
        );
      },
      { message: 'A non-empty rectangle must reach the saved scene' },
    )
    .toBe(true);
});

test.describe('production server and service worker', () => {
  test.skip(({ browserName, isMobile }) => browserName !== 'chromium' || isMobile, 'One desktop Chromium context');

  test('missing assets and development modules never fall back to the SPA', async ({ request }) => {
    for (const url of ['/assets/e2e-missing.js', '/assets/e2e-missing', '/src/main.tsx', '/@vite/client']) {
      const response = await request.get(url, { headers: { Accept: 'text/html' } });
      expect(response.status(), url).toBe(404);
      expect(response.headers()['content-type'] ?? '', url).not.toContain('text/html');
    }
  });

  test('a missing lazy chunk opens manual recovery, reports a coarse chunk signal, and preserves the local draft', async ({
    page,
    request,
  }) => {
    await applyAuth(page.context(), request, 'student');
    await page.goto('/assignment/dev-asgn-1');
    await expect(page.getByRole('heading', { name: 'Стартовая проверочная работа' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Аккаунт и настройки/ })).toBeVisible();
    const answerInput = page.locator('[data-question-id="q2"] input');
    await expect(answerInput).toBeVisible();
    await answerInput.fill('3');

    const draftKey = 'hw-u:dev-student-1:asgn-dev-asgn-1';
    await expect
      .poll(() => page.evaluate((key) => localStorage.getItem(key)?.includes('"q2":"3"') ?? false, draftKey))
      .toBe(true);

    const documentRequests: string[] = [];
    const errorSignals: Array<{ raw: string | null; origin: string; status: number }> = [];
    page.on('request', (request) => {
      if (request.resourceType() === 'document') {
        documentRequests.push(new URL(request.url()).pathname);
      }
    });
    page.on('response', (response) => {
      if (new URL(response.url()).pathname !== '/api/client-errors') return;
      errorSignals.push({
        raw: response.request().postData(),
        origin: new URL(response.url()).origin,
        status: response.status(),
      });
    });

    const lazyChunkPattern = /\/assets\/StudyWorkbench-[^/]+\.js$/;
    const missingChunks: string[] = [];
    let failLazyChunk = true;
    await page.route(lazyChunkPattern, async (route) => {
      if (!failLazyChunk) {
        await route.continue();
        return;
      }
      missingChunks.push(new URL(route.request().url()).pathname);
      await route.fulfill({ status: 404, contentType: 'text/plain', body: 'missing lazy chunk' });
    });

    const signalPromise = page.waitForResponse(
      (response) => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/client-errors',
    );
    await page.reload();

    const reloadButton = page.getByRole('button', { name: /Обновить/ });
    await expect(page.getByRole('heading', { name: 'Не удалось загрузить страницу' })).toBeVisible();
    await expect(page.getByText(/приложение обновилось во время работы/)).toBeVisible();
    await expect(page.getByText('Черновики и сохранённые данные не будут удалены.')).toBeVisible();
    await expect(reloadButton).toBeVisible();
    await expect(reloadButton).toBeEnabled();

    const signal = await signalPromise;
    const signalUrl = new URL(signal.url());
    const rawSignal = signal.request().postData();
    expect(signal.status()).toBe(204);
    expect(signal.fromServiceWorker()).toBe(false);
    expect(await signal.text()).toBe('');
    expect(signalUrl.origin).toBe(new URL(page.url()).origin);
    expect(signalUrl.pathname).toBe('/api/client-errors');
    expect(rawSignal).toBe(JSON.stringify({ kind: 'chunk', area: 'assignment' }));
    expect(rawSignal).not.toContain('dev-asgn-1');
    expect(rawSignal).not.toContain('/assignment');
    expect(missingChunks.length).toBeGreaterThan(0);
    expect(missingChunks.every((pathname) => lazyChunkPattern.test(pathname))).toBe(true);

    // The recovery screen waits for an explicit reload and sends only one strict signal.
    const requestsBeforeWait = documentRequests.length;
    await page.waitForTimeout(1_000);
    expect(documentRequests).toHaveLength(requestsBeforeWait);
    await expect(page.getByRole('heading', { name: 'Не удалось загрузить страницу' })).toBeVisible();
    expect(errorSignals).toHaveLength(1);
    expect(errorSignals[0]).toEqual({
      raw: rawSignal,
      origin: signalUrl.origin,
      status: 204,
    });

    // The pre-existing local draft survives the failure while recovery is on screen.
    await expect
      .poll(() => page.evaluate((key) => localStorage.getItem(key)?.includes('"q2":"3"') ?? false, draftKey))
      .toBe(true);

    // Offline/reconnect state updates the recovery screen without reloading.
    await page.context().setOffline(true);
    await expect(page.getByRole('status').filter({ hasText: 'Нет соединения с интернетом' })).toBeVisible();
    await expect(reloadButton).toBeDisabled();

    await page.context().setOffline(false);
    await expect(page.getByRole('status').filter({ hasText: 'Соединение восстановлено' })).toBeVisible();
    await expect(reloadButton).toBeEnabled();

    // Once the missing chunk is available again, the manual reload restores the route and draft.
    failLazyChunk = false;
    const documentsBeforeReload = documentRequests.length;
    await reloadButton.click();
    await expect.poll(() => documentRequests.length).toBe(documentsBeforeReload + 1);
    await expect(page.getByRole('heading', { name: 'Стартовая проверочная работа' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Аккаунт и настройки/ })).toBeVisible();
    await expect(page.locator('[data-question-id="q2"] input')).toHaveValue('3');
    expect(missingChunks.length).toBeGreaterThan(0);
    expect(errorSignals).toHaveLength(1);
  });

  test('a fresh worker only falls back to the real app cache and never serves private, invite, API or foreign entries', async ({
    page,
    context,
  }) => {
    // App deliberately unregisters workers on loopback. Install the real build from a script-free document.
    await page.goto('/favicon.svg');
    expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);

    // A foreign same-origin cache must survive activation and never become the app shell fallback.
    await page.evaluate(async () => {
      const foreign = await caches.open('e2e-foreign-shell');
      await foreign.put(
        new Request(new URL('/', location.origin).href),
        new Response('<!doctype html><h1>FOREIGN_CACHE_LEAK</h1>', {
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        }),
      );
    });

    await page.evaluate(async () => {
      await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      await navigator.serviceWorker.ready;
    });
    await page.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL.endsWith('/sw.js'));
    expect(await page.evaluate(async () => (await caches.keys()).includes('e2e-foreign-shell'))).toBe(true);

    const health = await page.goto('/api/health');
    expect(health?.status()).toBe(200);
    expect(health?.fromServiceWorker()).toBe(false);

    await context.setOffline(true);
    const noShell = await page.goto('/privacy');
    if (!noShell) throw new Error('Expected the service worker to answer the offline navigation');
    expect(noShell.fromServiceWorker()).toBe(true);
    expect(noShell.status()).toBe(503);
    await expect(page.getByRole('heading', { name: 'Нет соединения с интернетом' })).toBeVisible();
    expect(await noShell.text()).not.toContain('FOREIGN_CACHE_LEAK');

    // Seed the actual app cache, not a stand-in cache name, while the foreign cache still exists.
    await context.setOffline(false);
    await page.evaluate(async () => {
      const cache = await caches.open('anymath-shell-v2');
      await cache.add('/');
    });
    await expect
      .poll(async () =>
        page.evaluate(async () => {
          const cache = await caches.open('anymath-shell-v2');
          return (await cache.keys()).some((request) => new URL(request.url).pathname === '/');
        }),
      )
      .toBe(true);

    await context.setOffline(true);
    const appShell = await page.goto('/privacy');
    if (!appShell) throw new Error('Expected the service worker to answer the cached offline navigation');
    expect(appShell.fromServiceWorker()).toBe(true);
    expect(appShell.status()).toBe(200);
    const shellHtml = await appShell.text();
    expect(shellHtml).toContain('id="root"');
    expect(shellHtml).not.toContain('FOREIGN_CACHE_LEAK');
    await expect(page.locator('#root')).toBeAttached();

    const privateOffline = await page.goto('/teacher');
    if (!privateOffline) throw new Error('Expected the service worker to answer the private offline navigation');
    expect(privateOffline.fromServiceWorker()).toBe(true);
    expect(privateOffline.status()).toBe(503);
    await expect(page.getByRole('heading', { name: 'Нет соединения с интернетом' })).toBeVisible();

    const inviteOffline = await page.goto('/invite/e2e-invite-code');
    if (!inviteOffline) throw new Error('Expected the service worker to answer the invite offline navigation');
    expect(inviteOffline.fromServiceWorker()).toBe(true);
    expect(inviteOffline.status()).toBe(503);
    await expect(page.getByRole('heading', { name: 'Нет соединения с интернетом' })).toBeVisible();

    await expect(page.goto('/api/health')).rejects.toThrow(/ERR_INTERNET_DISCONNECTED/);
  });
});
