import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import { readJsonBody } from '../shared/http.ts';
import type { AppDeps, AppEnv, DbRow } from '../types.ts';

const MAX_NOTE_LENGTH = 5000;
const MAX_QUOTE_LENGTH = 500;
const MAX_CONTEXT_LENGTH = 80;

export interface FormattedLessonNote {
  id: string;
  noteId: string;
  content: string;
  quote: string;
  prefix: string;
  suffix: string;
  createdAt: string | Date;
  updatedAt: string | Date;
  lessonTitle?: string;
  lessonTopic?: string;
}

interface ParsedAnchor {
  quote: string;
  prefix: string;
  suffix: string;
}

type ParseContentResult =
  | { error: string; content?: undefined }
  | { error?: undefined; content: string };

function formatLessonNote(row: DbRow): FormattedLessonNote {
  return {
    id: row.id,
    noteId: row.note_id,
    content: row.content || '',
    quote: row.quote || '',
    prefix: row.prefix || '',
    suffix: row.suffix || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.lesson_title !== undefined ? { lessonTitle: row.lesson_title || '' } : {}),
    ...(row.lesson_topic !== undefined ? { lessonTopic: row.lesson_topic || '' } : {}),
  };
}

function parseAnchor(body: Record<string, unknown> | null | undefined): ParsedAnchor {
  const rawQuote = typeof body?.quote === 'string' ? body.quote.trim() : '';
  const rawPrefix = typeof body?.prefix === 'string' ? body.prefix : '';
  const rawSuffix = typeof body?.suffix === 'string' ? body.suffix : '';
  return {
    quote: rawQuote.slice(0, MAX_QUOTE_LENGTH),
    prefix: rawPrefix.slice(-MAX_CONTEXT_LENGTH),
    suffix: rawSuffix.slice(0, MAX_CONTEXT_LENGTH),
  };
}

function parseContent(body: Record<string, unknown> | null | undefined): ParseContentResult {
  if (!body || typeof body.content !== 'string') {
    return { error: 'Укажите текст заметки от 1 до 5000 символов' };
  }
  const content = body.content.trim();
  if (!content || content.length > MAX_NOTE_LENGTH) {
    return { error: 'Текст заметки должен содержать от 1 до 5000 символов' };
  }
  return { content };
}

export function registerLessonNotesRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, auth, checkAccess } = deps;
  const { requireUser } = auth;

  // GET /api/me/lesson-notes
  app.get('/api/me/lesson-notes', requireUser, async (c) => {
    const user = c.get('user');
    if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
    const rows = await sql`
      SELECT ln.id, ln.note_id, ln.content, ln.quote, ln.prefix, ln.suffix, ln.created_at, ln.updated_at,
             n.title AS lesson_title, n.topic AS lesson_topic
      FROM lesson_notes ln
      JOIN notes n ON n.id = ln.note_id
      WHERE ln.user_id = ${user.id}
      ORDER BY ln.updated_at DESC, ln.created_at DESC
      LIMIT 500
    `;
    return c.json({ notes: rows.map(formatLessonNote) });
  });

  // GET /api/lessons/:id/notes
  app.get('/api/lessons/:id/notes', requireUser, async (c) => {
    const user = c.get('user');
    if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
    const noteId = (c.req.param('id') || '').trim();

    const lessonRows = await sql`SELECT id FROM notes WHERE id = ${noteId} LIMIT 1`;
    if (!lessonRows.length) return c.json({ error: 'Урок не найден' }, 404);

    const allowed = await checkAccess({ sql, user, scopeType: 'lesson', scopeId: noteId });
    if (!allowed) return c.json({ error: 'Нет доступа к уроку' }, 403);

    const rows = await sql`
      SELECT id, note_id, content, quote, prefix, suffix, created_at, updated_at
      FROM lesson_notes
      WHERE user_id = ${user.id} AND note_id = ${noteId}
      ORDER BY updated_at DESC, created_at DESC
      LIMIT 200
    `;
    return c.json({ notes: rows.map(formatLessonNote) });
  });

  // POST /api/lessons/:id/notes
  app.post('/api/lessons/:id/notes', requireUser, async (c) => {
    const user = c.get('user');
    if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
    const noteId = (c.req.param('id') || '').trim();

    const lessonRows = await sql`SELECT id FROM notes WHERE id = ${noteId} LIMIT 1`;
    if (!lessonRows.length) return c.json({ error: 'Урок не найден' }, 404);

    const allowed = await checkAccess({ sql, user, scopeType: 'lesson', scopeId: noteId });
    if (!allowed) return c.json({ error: 'Нет доступа к уроку' }, 403);

    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    const parsed = parseContent(body);
    if (parsed.error) return c.json({ error: parsed.error }, 400);
    const anchor = parseAnchor(body);

    const id = randomUUID();
    const rows = await sql`
      INSERT INTO lesson_notes (id, user_id, note_id, content, quote, prefix, suffix)
      VALUES (${id}, ${user.id}, ${noteId}, ${parsed.content}, ${anchor.quote}, ${anchor.prefix}, ${anchor.suffix})
      RETURNING id, note_id, content, quote, prefix, suffix, created_at, updated_at
    `;
    return c.json({ note: formatLessonNote(rows[0]) }, 201);
  });

  // PATCH /api/lesson-notes/:id
  app.patch('/api/lesson-notes/:id', requireUser, async (c) => {
    const user = c.get('user');
    if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
    const id = (c.req.param('id') || '').trim();
    if (!id) return c.json({ error: 'Заметка не найдена' }, 404);

    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    const parsed = parseContent(body);
    if (parsed.error) return c.json({ error: parsed.error }, 400);

    const rows = await sql`
      UPDATE lesson_notes
      SET content = ${parsed.content}, updated_at = now()
      WHERE id = ${id} AND user_id = ${user.id}
      RETURNING id, note_id, content, quote, prefix, suffix, created_at, updated_at
    `;
    if (!rows.length) return c.json({ error: 'Заметка не найдена' }, 404);
    return c.json({ note: formatLessonNote(rows[0]) });
  });

  // DELETE /api/lesson-notes/:id
  app.delete('/api/lesson-notes/:id', requireUser, async (c) => {
    const user = c.get('user');
    if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
    const id = (c.req.param('id') || '').trim();
    if (!id) return c.json({ error: 'Заметка не найдена' }, 404);

    const rows = await sql`
      DELETE FROM lesson_notes
      WHERE id = ${id} AND user_id = ${user.id}
      RETURNING id
    `;
    if (!rows.length) return c.json({ error: 'Заметка не найдена' }, 404);
    return c.json({ ok: true });
  });
}
