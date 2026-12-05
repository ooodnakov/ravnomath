import { timingSafeEqual, createHash, randomUUID } from 'node:crypto';
import { validateHomework, grade, sanitizeHomework, validateNote, normalizeNote } from '../lib.js';
import initialHomework from '../homework-01.json' with { type: 'json' };
import { syncRepoNotes, noteContentHash } from './notes-sync.js';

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
    if (raw.length > 200000) throw new Error('too large');
  }
  return JSON.parse(raw || '{}');
}

function safeEqual(given, secret) {
  if (!secret || secret.length < 32) return false;
  return timingSafeEqual(createHash('sha256').update(given).digest(), createHash('sha256').update(secret).digest());
}

function knownIds(hw) {
  return new Set(Array.isArray(hw?.questions) ? hw.questions.map(q => q.id) : []);
}

function sanitizeIds(value, ids) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter(id => typeof id === 'string' && ids.has(id)))];
}

function sanitizeSelfChecks(value, ids) {
  const clean = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return clean;
  for (const [id, check] of Object.entries(value)) {
    if (ids.has(id) && (check === 'alone' || check === 'hint' || check === 'stuck')) clean[id] = check;
  }
  return clean;
}

export function createHandler({ sql, adminSecret, tutorSecret }) {
  let initialized = false;

  async function ensureSchema() {
    await sql`CREATE TABLE IF NOT EXISTS homework (id text PRIMARY KEY, title text NOT NULL, data jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`;
    await sql`CREATE TABLE IF NOT EXISTS submissions (id text PRIMARY KEY, homework_id text NOT NULL REFERENCES homework(id), answers jsonb NOT NULL, results jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`;
    await sql`ALTER TABLE submissions ADD COLUMN IF NOT EXISTS skipped jsonb NOT NULL DEFAULT '[]'::jsonb`;
    await sql`ALTER TABLE submissions ADD COLUMN IF NOT EXISTS self_checks jsonb NOT NULL DEFAULT '{}'::jsonb`;
    await sql`ALTER TABLE submissions ADD COLUMN IF NOT EXISTS hints_opened jsonb NOT NULL DEFAULT '[]'::jsonb`;
    await sql`ALTER TABLE submissions ADD COLUMN IF NOT EXISTS comments jsonb NOT NULL DEFAULT '{}'::jsonb`;
    await sql`CREATE TABLE IF NOT EXISTS notes (id text PRIMARY KEY, title text NOT NULL, topic text NOT NULL DEFAULT '', summary text NOT NULL DEFAULT '', content text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`;
    await sql`ALTER TABLE notes ADD COLUMN IF NOT EXISTS sort_order integer NOT NULL DEFAULT 1000`;
    await sql`ALTER TABLE notes ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'db'`;
    await sql`ALTER TABLE notes ADD COLUMN IF NOT EXISTS content_hash text NOT NULL DEFAULT ''`;
    await sql`CREATE TABLE IF NOT EXISTS app_meta (key text PRIMARY KEY, value text NOT NULL)`;
  }

  async function seedInitialNotes() {
    await syncRepoNotes({ sql });
  }

  async function seedTopicBackfill() {
    const rows = await sql`SELECT data FROM homework WHERE id='initial-homework-01'`;
    if (!rows.length) return;
    const data = rows[0].data;
    const questions = data && Array.isArray(data.questions) ? data.questions : [];
    const topics = new Map(initialHomework.questions.map(q => [q.id, q.topic]));
    const canonical = new Map(initialHomework.questions.map(q => [q.id, q]));
    let changed = false;
    for (const question of questions) {
      if (!question.topic && topics.has(question.id)) {
        question.topic = topics.get(question.id);
        changed = true;
      }
      const source = canonical.get(question.id);
      if (!source) continue;
      // The seed content was later rewritten with LaTeX prompts and options.
      // Apply it once per question, keeping ids, types, and answers aligned.
      if (typeof question.prompt === 'string' && !question.prompt.includes('$') && source.prompt.includes('$')) {
        question.prompt = source.prompt;
        question.hint = source.hint;
        question.answer = source.answer;
        changed = true;
      }
      if (
        Array.isArray(source.options) &&
        Array.isArray(question.options) &&
        source.options.length === question.options.length &&
        source.options.some(option => option.includes('$')) &&
        !question.options.some(option => option.includes('$'))
      ) {
        const index = question.options.indexOf(question.answer);
        question.options = source.options;
        if (index >= 0) question.answer = source.options[index];
        changed = true;
      }
    }
    if (changed) await sql`UPDATE homework SET data=${JSON.stringify(data)}::jsonb WHERE id='initial-homework-01'`;
  }

  async function initialize() {
    if (initialized) return;
    await ensureSchema();
    await sql`INSERT INTO homework (id, title, data) VALUES ('initial-homework-01', ${initialHomework.title}, ${JSON.stringify(initialHomework)}::jsonb) ON CONFLICT (id) DO NOTHING`;
    await seedTopicBackfill();
    await seedInitialNotes();
    initialized = true;
  }

  function hasSecret(req, secret) {
    return safeEqual((req.headers.authorization || '').replace(/^Bearer /, ''), secret);
  }

  async function resultsPayload() {
    const rows = await sql`SELECT s.id,s.answers,s.results,s.skipped,s.self_checks,s.hints_opened,s.comments,s.created_at,h.title,h.data FROM submissions s JOIN homework h ON h.id=s.homework_id ORDER BY s.created_at DESC LIMIT 200`;
    return { submissions: rows };
  }

  async function homeworkPayload(limit) {
    return { homeworks: await sql`SELECT id,title,data,created_at FROM homework ORDER BY created_at DESC LIMIT ${limit}` };
  }

  function noteRow(row) {
    return {
      id: row.id,
      title: row.title,
      topic: typeof row.topic === 'string' ? row.topic : '',
      summary: typeof row.summary === 'string' ? row.summary : '',
      content: row.content,
      order: typeof row.sort_order === 'number' ? row.sort_order : 1000,
      source: row.source === 'repo' ? 'repo' : 'db',
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async function notesPayload(limit) {
    const rows = await sql`SELECT id,title,topic,summary,content,sort_order,source,created_at,updated_at FROM notes ORDER BY sort_order ASC, updated_at DESC, created_at DESC LIMIT ${limit}`;
    return { notes: rows.map(noteRow) };
  }

  async function publishHomework(body) {
    const error = validateHomework(body);
    if (error) return { status: 400, data: { error } };
    const id = randomUUID();
    await sql`INSERT INTO homework (id,title,data) VALUES (${id},${body.title},${JSON.stringify(body)}::jsonb)`;
    return { status: 201, data: { id } };
  }

  return async function handler(req, res) {
    try {
      const url = new URL(req.url, 'http://local');
      const path = url.pathname;
      if (path.startsWith('/api/tutor') && !hasSecret(req, tutorSecret)) return reply(res, 401, { error: 'Нет доступа' });
      if (path.startsWith('/api/admin') && !hasSecret(req, adminSecret)) return reply(res, 401, { error: 'Нет доступа' });
      await initialize();

      if (path === '/api/admin/init' && req.method === 'POST') {
        await ensureSchema();
        return reply(res, 200, { ok: true });
      }
      if (path === '/api/homework' && req.method === 'GET') {
        const rows = await sql`SELECT id,title,data,created_at FROM homework ORDER BY created_at DESC LIMIT 50`;
        return reply(res, 200, { homeworks: rows.map(r => ({ ...sanitizeHomework(r.data), id: r.id, createdAt: r.created_at })) });
      }
      if (path === '/api/notes' && req.method === 'GET') {
        return reply(res, 200, await notesPayload(100));
      }
      if (path === '/api/admin/homework' && req.method === 'POST') {
        const result = await publishHomework(await readBody(req));
        return reply(res, result.status, result.data);
      }
      if (path === '/api/submit' && req.method === 'POST') {
        const body = await readBody(req);
        if (typeof body.homeworkId !== 'string' || !body.answers || typeof body.answers !== 'object' || Array.isArray(body.answers)) return reply(res, 400, { error: 'Некорректные данные' });
        const rows = await sql`SELECT data FROM homework WHERE id=${body.homeworkId}`;
        if (!rows.length) return reply(res, 404, { error: 'Задание не найдено' });
        const hw = rows[0].data;
        const ids = knownIds(hw);
        const skipped = sanitizeIds(body.skipped, ids);
        const hintsOpened = sanitizeIds(body.hintsOpened, ids);
        const selfChecks = sanitizeSelfChecks(body.selfChecks, ids);
        const result = grade(hw, body.answers, skipped);
        if (result.error) return reply(res, 400, { error: result.error });
        const id = randomUUID();
        await sql`INSERT INTO submissions (id, homework_id, answers, results, skipped, self_checks, hints_opened) VALUES (${id}, ${body.homeworkId}, ${JSON.stringify(result.answers)}::jsonb, ${JSON.stringify(result.results)}::jsonb, ${JSON.stringify(result.skipped)}::jsonb, ${JSON.stringify(selfChecks)}::jsonb, ${JSON.stringify(hintsOpened)}::jsonb)`;
        return reply(res, 201, { ok: true });
      }
      if (path === '/api/admin/results' && req.method === 'GET') {
        return reply(res, 200, await resultsPayload());
      }
      if (path === '/api/admin/comment' && req.method === 'POST') {
        const body = await readBody(req);
        if (typeof body.submissionId !== 'string' || typeof body.questionId !== 'string' || typeof body.comment !== 'string') return reply(res, 400, { error: 'Некорректные данные' });
        const comment = body.comment.trim();
        if (comment.length > 2000) return reply(res, 400, { error: 'Комментарий слишком длинный' });
        const rows = await sql`SELECT s.comments,h.data FROM submissions s JOIN homework h ON h.id=s.homework_id WHERE s.id=${body.submissionId}`;
        if (!rows.length) return reply(res, 404, { error: 'Работа не найдена' });
        const questions = rows[0].data && Array.isArray(rows[0].data.questions) ? rows[0].data.questions : [];
        if (!questions.some(q => q.id === body.questionId)) return reply(res, 400, { error: 'Некорректные данные' });
        const current = rows[0].comments && typeof rows[0].comments === 'object' && !Array.isArray(rows[0].comments) ? rows[0].comments : {};
        const comments = { ...current };
        if (comment) comments[body.questionId] = comment;
        else delete comments[body.questionId];
        await sql`UPDATE submissions SET comments=${JSON.stringify(comments)}::jsonb WHERE id=${body.submissionId}`;
        return reply(res, 200, { ok: true });
      }
      if (path === '/api/admin/delete' && (req.method === 'POST' || req.method === 'DELETE')) {
        const body = req.method === 'POST' ? await readBody(req) : null;
        const raw = body && typeof body.id === 'string' ? body.id : url.searchParams.get('id');
        const id = typeof raw === 'string' ? raw.trim() : '';
        if (!id) return reply(res, 404, { error: 'Ответы не найдены' });
        const rows = await sql`DELETE FROM submissions WHERE id=${id} RETURNING id`;
        if (!rows.length) return reply(res, 404, { error: 'Ответы не найдены' });
        return reply(res, 200, { ok: true });
      }
      if (path === '/api/admin/delete-all' && req.method === 'POST') {
        const body = await readBody(req);
        if (!body || body.confirm !== 'DELETE') return reply(res, 400, { error: 'Нужно подтверждение: {"confirm":"DELETE"}' });
        const rows = await sql`DELETE FROM submissions RETURNING id`;
        return reply(res, 200, { deleted: rows.length });
      }
      if (path === '/api/admin/homework' && req.method === 'GET') {
        return reply(res, 200, await homeworkPayload(100));
      }
      if (path === '/api/admin/notes' && req.method === 'GET') {
        return reply(res, 200, await notesPayload(200));
      }
      if (path === '/api/admin/notes' && req.method === 'POST') {
        const body = await readBody(req);
        const error = validateNote(body);
        if (error) return reply(res, 400, { error });
        const clean = normalizeNote(body);
        const customId = typeof body.id === 'string' && body.id.trim() && body.id.trim().length <= 160 ? body.id.trim() : '';
        const id = customId || randomUUID();
        const sortOrder = clean.order ?? 1000;
        const source = body.source === 'repo' ? 'repo' : 'db';
        const hash = noteContentHash({ ...clean, order: sortOrder });
        const rows = customId && body.upsert
          ? await sql`INSERT INTO notes (id, title, topic, summary, content, sort_order, source, content_hash) VALUES (${id}, ${clean.title}, ${clean.topic}, ${clean.summary}, ${clean.content}, ${sortOrder}, ${source}, ${hash}) ON CONFLICT (id) DO UPDATE SET title=EXCLUDED.title, topic=EXCLUDED.topic, summary=EXCLUDED.summary, content=EXCLUDED.content, sort_order=EXCLUDED.sort_order, source=EXCLUDED.source, content_hash=EXCLUDED.content_hash, updated_at=now() RETURNING id,title,topic,summary,content,sort_order,source,created_at,updated_at`
          : await sql`INSERT INTO notes (id, title, topic, summary, content, sort_order, source, content_hash) VALUES (${id}, ${clean.title}, ${clean.topic}, ${clean.summary}, ${clean.content}, ${sortOrder}, ${source}, ${hash}) RETURNING id,title,topic,summary,content,sort_order,source,created_at,updated_at`;
        return reply(res, 201, { note: noteRow(rows[0]) });
      }
      if (path === '/api/admin/notes' && req.method === 'PUT') {
        const body = await readBody(req);
        const id = typeof body?.id === 'string' ? body.id.trim() : '';
        if (!id) return reply(res, 400, { error: 'Некорректные данные' });
        const error = validateNote(body);
        if (error) return reply(res, 400, { error });
        const clean = normalizeNote(body);
        const source = body.source === 'repo' ? 'repo' : 'db';
        const hasOrder = clean.order !== null;
        const rows = hasOrder
          ? await sql`UPDATE notes SET title=${clean.title}, topic=${clean.topic}, summary=${clean.summary}, content=${clean.content}, sort_order=${clean.order}, source=${source}, content_hash=${noteContentHash({ ...clean, order: clean.order })}, updated_at=now() WHERE id=${id} RETURNING id,title,topic,summary,content,sort_order,source,created_at,updated_at`
          : await sql`UPDATE notes SET title=${clean.title}, topic=${clean.topic}, summary=${clean.summary}, content=${clean.content}, source=${source}, updated_at=now() WHERE id=${id} RETURNING id,title,topic,summary,content,sort_order,source,created_at,updated_at`;
        if (!rows.length) return reply(res, 404, { error: 'Конспект не найден' });
        return reply(res, 200, { note: noteRow(rows[0]) });
      }
      if (path === '/api/admin/notes' && req.method === 'DELETE') {
        let raw = url.searchParams.get('id');
        if (!raw) {
          const body = await readBody(req);
          raw = body && typeof body.id === 'string' ? body.id : '';
        }
        const id = typeof raw === 'string' ? raw.trim() : '';
        if (!id) return reply(res, 404, { error: 'Конспект не найден' });
        const rows = await sql`DELETE FROM notes WHERE id=${id} RETURNING id, source, content_hash`;
        if (!rows.length) return reply(res, 404, { error: 'Конспект не найден' });
        if (rows[0].source === 'repo' && rows[0].content_hash) {
          const deletedKey = `deleted_repo_note:${id}`;
          await sql`INSERT INTO app_meta (key, value) VALUES (${deletedKey}, ${rows[0].content_hash}) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`;
        }
        return reply(res, 200, { ok: true });
      }
      if (path === '/api/tutor/results' && req.method === 'GET') {
        return reply(res, 200, await resultsPayload());
      }
      if (path === '/api/tutor/homework' && req.method === 'GET') {
        return reply(res, 200, await homeworkPayload(100));
      }
      if (path === '/api/tutor/homework' && req.method === 'POST') {
        const result = await publishHomework(await readBody(req));
        return reply(res, result.status, result.data);
      }
      return reply(res, 404, { error: 'Не найдено' });
    } catch (e) {
      console.error('API error:', e.message);
      return reply(res, 500, { error: 'Ошибка сервера. Проверьте подключение базы и настройки.' });
    }
  };
}
