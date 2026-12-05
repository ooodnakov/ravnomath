import { timingSafeEqual, createHash, randomUUID } from 'node:crypto';
import { validateHomework, grade, sanitizeHomework } from '../lib.js';
import initialHomework from '../homework-01.json' with { type: 'json' };

function reply(res, status, data) {
  res.statusCode = status;
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(data));
}

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body);
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 120000) throw new Error('too large');
  }
  return JSON.parse(raw || '{}');
}

export function createHandler({ sql, adminSecret }) {
  let initialized = false;

  async function initialize() {
    if (initialized) return;
    await sql`CREATE TABLE IF NOT EXISTS homework (id text PRIMARY KEY, title text NOT NULL, data jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`;
    await sql`CREATE TABLE IF NOT EXISTS submissions (id text PRIMARY KEY, homework_id text NOT NULL REFERENCES homework(id), answers jsonb NOT NULL, results jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`;
    await sql`INSERT INTO homework (id, title, data) VALUES ('initial-homework-01', ${initialHomework.title}, ${JSON.stringify(initialHomework)}::jsonb) ON CONFLICT (id) DO NOTHING`;
    initialized = true;
  }

  function isAdmin(req) {
    if (!adminSecret || adminSecret.length < 32) return false;
    const given = (req.headers.authorization || '').replace(/^Bearer /, '');
    return timingSafeEqual(createHash('sha256').update(given).digest(), createHash('sha256').update(adminSecret).digest());
  }

  return async function handler(req, res) {
    try {
      const path = new URL(req.url, 'http://local').pathname;
      const admin = path.startsWith('/api/admin');
      if (admin && !isAdmin(req)) return reply(res, 401, { error: 'Нет доступа' });
      await initialize();

      if (path === '/api/admin/init' && req.method === 'POST') {
        await sql`CREATE TABLE IF NOT EXISTS homework (id text PRIMARY KEY, title text NOT NULL, data jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`;
        await sql`CREATE TABLE IF NOT EXISTS submissions (id text PRIMARY KEY, homework_id text NOT NULL REFERENCES homework(id), answers jsonb NOT NULL, results jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`;
        return reply(res, 200, { ok: true });
      }
      if (path === '/api/homework' && req.method === 'GET') {
        const rows = await sql`SELECT id,title,data,created_at FROM homework ORDER BY created_at DESC LIMIT 50`;
        return reply(res, 200, { homeworks: rows.map(r => ({ ...sanitizeHomework(r.data), id: r.id, createdAt: r.created_at })) });
      }
      if (path === '/api/admin/homework' && req.method === 'POST') {
        const body = await readBody(req);
        const error = validateHomework(body);
        if (error) return reply(res, 400, { error });
        const id = randomUUID();
        await sql`INSERT INTO homework (id,title,data) VALUES (${id},${body.title},${JSON.stringify(body)}::jsonb)`;
        return reply(res, 201, { id });
      }
      if (path === '/api/submit' && req.method === 'POST') {
        const body = await readBody(req);
        if (typeof body.homeworkId !== 'string' || !body.answers || typeof body.answers !== 'object' || Array.isArray(body.answers)) return reply(res, 400, { error: 'Некорректные данные' });
        const rows = await sql`SELECT data FROM homework WHERE id=${body.homeworkId}`;
        if (!rows.length) return reply(res, 404, { error: 'Задание не найдено' });
        const hw = rows[0].data;
        const result = grade(hw, body.answers);
        if (result.error) return reply(res, 400, { error: result.error });
        const id = randomUUID();
        await sql`INSERT INTO submissions (id, homework_id, answers, results) VALUES (${id}, ${body.homeworkId}, ${JSON.stringify(result.answers)}::jsonb, ${JSON.stringify(result.results)}::jsonb)`;
        return reply(res, 201, { ok: true });
      }
      if (path === '/api/admin/results' && req.method === 'GET') {
        const rows = await sql`SELECT s.id,s.answers,s.results,s.created_at,h.title,h.data FROM submissions s JOIN homework h ON h.id=s.homework_id ORDER BY s.created_at DESC LIMIT 200`;
        return reply(res, 200, { submissions: rows });
      }
      if (path === '/api/admin/homework' && req.method === 'GET') {
        const rows = await sql`SELECT id,title,data,created_at FROM homework ORDER BY created_at DESC LIMIT 100`;
        return reply(res, 200, { homeworks: rows });
      }
      return reply(res, 404, { error: 'Не найдено' });
    } catch (e) {
      console.error('API error:', e.message);
      return reply(res, 500, { error: 'Ошибка сервера. Проверьте подключение базы и настройки.' });
    }
  };
}
