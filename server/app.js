import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { createHandler } from './handler.js';
import { handleMcpRequest } from './mcp.js';
import { createPool, createSql } from './db.js';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
};

function requireEnv(name) {
  const value = process.env[name];
  if (!value) {
    console.error(`[startup] ${name} is missing`);
    process.exit(1);
  }
  return value;
}

const staticRoot = resolve(process.env.STATIC_DIR || 'dist');
if (!existsSync(join(staticRoot, 'index.html'))) {
  console.error(`[startup] ${staticRoot}/index.html is missing; run the build first`);
  process.exit(1);
}

const pool = createPool(requireEnv('DATABASE_URL'));
const sql = createSql(pool);
const handler = createHandler({
  sql,
  adminSecret: process.env.ADMIN_SECRET,
  tutorSecret: process.env.TUTOR_SECRET,
});

function sendFile(req, res, filePath) {
  const type = MIME[extname(filePath)] || 'application/octet-stream';
  const stats = statSync(filePath);
  const immutable = filePath.includes(`${sep}assets${sep}`);
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': stats.size,
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  createReadStream(filePath).pipe(res);
}

function serveStatic(req, res, pathname) {
  const relative = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, '');
  let filePath = join(staticRoot, relative);
  if (!filePath.startsWith(staticRoot)) {
    res.writeHead(403).end('Forbidden');
    return;
  }

  if (existsSync(filePath) && statSync(filePath).isFile()) {
    sendFile(req, res, filePath);
    return;
  }

  // SPA routes: /admin, /admin/ and anything without a file extension.
  if (!extname(filePath)) {
    sendFile(req, res, join(staticRoot, 'index.html'));
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
}

const server = (await import('node:http')).createServer(async (req, res) => {
  const url = new URL(req.url, 'http://local');
  try {
    if (url.pathname === '/api/mcp') {
      await handleMcpRequest({ req, res, sql, key: process.env.TUTOR_SECRET });
      return;
    }
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      await handler(req, res);
      return;
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      serveStatic(req, res, url.pathname);
      return;
    }
    res.writeHead(405, { Allow: 'GET, HEAD' }).end('Method not allowed');
  } catch (error) {
    console.error('[server]', error);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Ошибка сервера' }));
    }
  }
});

const port = Number(process.env.PORT || 8095);
const host = process.env.HOST || '0.0.0.0';

server.listen(port, host, () => {
  console.log(`[server] listening on http://${host}:${port}`);
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    server.close(() => pool.end().then(() => process.exit(0)));
  });
}
