import { createReadStream, lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FullConfig } from '@playwright/test';
import react from '@vitejs/plugin-react';
import { getMimeType } from 'hono/utils/mime';
import { createServer, type Plugin, type ViteDevServer } from 'vite';
import { devApiPlugin } from '../dev/dev-api.ts';
import { jsxgraphInterpreter } from '../dev/jsxgraph-interpreter.ts';
import { renderHtmlForMode } from '../server/shared/host-routing.ts';
import { applyIsolatedTestEnvironment, removeTempDir } from '../tests/helpers/env.ts';
import { createTestContentFixtures } from '../tests/helpers/fixtures.ts';

const dist = fileURLToPath(new URL('../dist', import.meta.url));

function builtClient(): Plugin {
  // Only serve regular build outputs. Never turn a URL into a filesystem path or follow links.
  const files = new Map<string, string>();
  function collect(dir: string, prefix: string) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const file = path.join(dir, entry.name);
      const url = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) collect(file, url);
      else if (entry.isFile()) files.set(url, file);
    }
  }
  if (lstatSync(dist, { throwIfNoEntry: false })?.isDirectory()) collect(dist, '');
  const index = files.get('/index.html');
  if (!index) throw new Error('Missing dist/index.html. Run bun run build:client before production E2E.');
  const html = renderHtmlForMode(readFileSync(index, 'utf8'), { mode: 'app' });

  return {
    name: 'anymath-e2e-dist',
    configureServer(server) {
      // The API and its WebSockets are registered first. Nothing falls through to Vite transforms.
      server.middlewares.use((req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405, { Allow: 'GET, HEAD' }).end();
          return;
        }
        let pathname: string;
        try {
          pathname = decodeURIComponent(new URL(req.url || '/', 'http://local').pathname);
        } catch {
          res.writeHead(400).end();
          return;
        }
        if (/^\/(?:@|(?:src|node_modules)(?:\/|$))/.test(pathname)) {
          res.writeHead(404).end();
          return;
        }
        const file = files.get(pathname);
        const asset = pathname === '/assets' || pathname.startsWith('/assets/');
        const navigation = req.headers.accept?.includes('text/html') && !asset && !path.posix.extname(pathname);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', file && asset ? 'public, max-age=31536000, immutable' : 'no-cache');
        if (file === index || (!file && (pathname === '/' || navigation))) {
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.end(req.method === 'HEAD' ? undefined : html);
        } else if (file) {
          res.setHeader('Content-Type', getMimeType(file) ?? 'application/octet-stream');
          if (req.method === 'HEAD') {
            res.end();
            return;
          }
          const stream = createReadStream(file);
          res.once('close', () => stream.destroy());
          stream.on('error', (error) => res.destroy(error)).pipe(res);
        } else {
          res.writeHead(404).end();
        }
      });
    },
  };
}

// Run once, not when Playwright reloads the config in each worker. No user .env or shared DB.
export default async function setup(config: FullConfig) {
  const baseURL = new URL(config.projects[0].use.baseURL!);
  const production = process.env.ANYMATH_E2E_PRODUCTION === '1';
  const { rootDir, uploadDir } = applyIsolatedTestEnvironment();
  const fixtures = createTestContentFixtures('anymath-e2e-content-');
  Object.assign(process.env, {
    NODE_ENV: 'development',
    APP_URL: baseURL.origin,
    ANYMATH_E2E_BASE_URL: baseURL.origin,
    ANYMATH_DEV_DIR: rootDir,
    UPLOAD_DIR: uploadDir,
    CONTENT_DIR: fixtures.rootDir,
    NOTES_DIR: fixtures.notesDir,
    STARTER_BANK_PATH: fixtures.starterBankPath,
    INITIAL_HOMEWORK_PATH: fixtures.initialHomeworkPath,
    TEXTBOOKS_PATH: fixtures.textbooksPath,
    DEV_EXTERNAL_DELIVERY: '0',
  });
  let server: ViteDevServer | undefined;
  const teardown = async () => {
    try {
      await server?.close();
    } finally {
      fixtures.cleanup();
      removeTempDir(rootDir);
    }
  };
  try {
    const api = devApiPlugin(process.env);
    server = await createServer({
      configFile: false,
      envDir: false,
      cacheDir: path.join(rootDir, 'vite-cache'),
      root: production ? dist : undefined,
      publicDir: production ? false : undefined,
      appType: production ? 'custom' : 'spa',
      optimizeDeps: production ? { noDiscovery: true } : undefined,
      plugins: production ? [api, builtClient()] : [react(), jsxgraphInterpreter(), api],
      server: {
        host: baseURL.hostname,
        port: Number(baseURL.port),
        strictPort: true,
        watch: production ? null : undefined,
        hmr: production ? false : undefined,
        ws: production ? false : undefined,
      },
    });
    await server.listen();
    const response = await fetch(new URL('/api/health', baseURL));
    if (!response.ok || !(await response.json()).ok) throw new Error('E2E server is not ready');
    return teardown;
  } catch (error) {
    await teardown();
    throw error;
  }
}
