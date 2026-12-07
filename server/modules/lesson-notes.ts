import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import {
  toIso,
  type AssertSatisfies,
  type ExtractHonoSchema,
} from '../../shared/contracts/common.ts';
import {
  createLessonNoteRoute,
  deleteLessonNoteRoute,
  listLessonNotesRoute,
  listMyLessonNotesRoute,
  updateLessonNoteRoute,
  type LessonNote,
  type LessonNotesRpcApp,
  type MyLessonNote,
} from '../../shared/contracts/lesson-notes.ts';
import { createOpenApiSubApp } from '../shared/openapi.ts';
import type { AppDeps, AppEnv, DbRow } from '../types.ts';

const MAX_NOTE_LENGTH = 5000;
const MAX_QUOTE_LENGTH = 500;
const MAX_CONTEXT_LENGTH = 80;

export type FormattedLessonNote = LessonNote & {
  lessonTitle?: string;
  lessonTopic?: string;
};

interface ParsedAnchor {
  quote: string;
  prefix: string;
  suffix: string;
}

function formatLessonNote(row: DbRow): LessonNote {
  return {
    id: String(row.id),
    noteId: String(row.note_id),
    content: typeof row.content === 'string' ? row.content : '',
    quote: typeof row.quote === 'string' ? row.quote : '',
    prefix: typeof row.prefix === 'string' ? row.prefix : '',
    suffix: typeof row.suffix === 'string' ? row.suffix : '',
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function formatMyLessonNote(row: DbRow): MyLessonNote {
  return {
    ...formatLessonNote(row),
    lessonTitle: typeof row.lesson_title === 'string' ? row.lesson_title : '',
    lessonTopic: typeof row.lesson_topic === 'string' ? row.lesson_topic : '',
  };
}

function parseAnchor(body: { quote?: string; prefix?: string; suffix?: string }): ParsedAnchor {
  const rawQuote = typeof body.quote === 'string' ? body.quote.trim() : '';
  const rawPrefix = typeof body.prefix === 'string' ? body.prefix : '';
  const rawSuffix = typeof body.suffix === 'string' ? body.suffix : '';
  return {
    quote: rawQuote.slice(0, MAX_QUOTE_LENGTH),
    prefix: rawPrefix.slice(-MAX_CONTEXT_LENGTH),
    suffix: rawSuffix.slice(0, MAX_CONTEXT_LENGTH),
  };
}

export function registerLessonNotesRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, auth, checkAccess } = deps;
  const { requireUser } = auth;

  const lessonNotesRouter = createOpenApiSubApp()
    .openapi({ ...listMyLessonNotesRoute, middleware: requireUser }, async (c) => {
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
      return c.json({ notes: rows.map(formatMyLessonNote) }, 200);
    })
    .openapi({ ...listLessonNotesRoute, middleware: requireUser }, async (c) => {
      const user = c.get('user');
      if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
      const { id: noteId } = c.req.valid('param');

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
      return c.json({ notes: rows.map(formatLessonNote) }, 200);
    })
    .openapi({ ...createLessonNoteRoute, middleware: requireUser }, async (c) => {
      const user = c.get('user');
      if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
      const { id: noteId } = c.req.valid('param');
      const body = c.req.valid('json');

      const lessonRows = await sql`SELECT id FROM notes WHERE id = ${noteId} LIMIT 1`;
      if (!lessonRows.length) return c.json({ error: 'Урок не найден' }, 404);

      const allowed = await checkAccess({ sql, user, scopeType: 'lesson', scopeId: noteId });
      if (!allowed) return c.json({ error: 'Нет доступа к уроку' }, 403);

      const content = body.content.trim();
      if (!content || content.length > MAX_NOTE_LENGTH) {
        return c.json({ error: 'Текст заметки должен содержать от 1 до 5000 символов' }, 400);
      }
      const anchor = parseAnchor(body);

      const id = randomUUID();
      const rows = await sql`
        INSERT INTO lesson_notes (id, user_id, note_id, content, quote, prefix, suffix)
        VALUES (${id}, ${user.id}, ${noteId}, ${content}, ${anchor.quote}, ${anchor.prefix}, ${anchor.suffix})
        RETURNING id, note_id, content, quote, prefix, suffix, created_at, updated_at
      `;
      return c.json({ note: formatLessonNote(rows[0]) }, 201);
    })
    .openapi({ ...updateLessonNoteRoute, middleware: requireUser }, async (c) => {
      const user = c.get('user');
      if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');

      const content = body.content.trim();
      if (!content || content.length > MAX_NOTE_LENGTH) {
        return c.json({ error: 'Текст заметки должен содержать от 1 до 5000 символов' }, 400);
      }

      const rows = await sql`
        UPDATE lesson_notes
        SET content = ${content}, updated_at = now()
        WHERE id = ${id} AND user_id = ${user.id}
        RETURNING id, note_id, content, quote, prefix, suffix, created_at, updated_at
      `;
      if (!rows.length) return c.json({ error: 'Заметка не найдена' }, 404);
      return c.json({ note: formatLessonNote(rows[0]) }, 200);
    })
    .openapi({ ...deleteLessonNoteRoute, middleware: requireUser }, async (c) => {
      const user = c.get('user');
      if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
      const { id } = c.req.valid('param');

      const rows = await sql`
        DELETE FROM lesson_notes
        WHERE id = ${id} AND user_id = ${user.id}
        RETURNING id
      `;
      if (!rows.length) return c.json({ error: 'Заметка не найдена' }, 404);
      return c.json({ ok: true as const }, 200);
    });

  const _verifyLessonNotesContract: AssertSatisfies<
    ExtractHonoSchema<typeof lessonNotesRouter>,
    ExtractHonoSchema<LessonNotesRpcApp>
  > = true;
  void _verifyLessonNotesContract;

  app.route('/', lessonNotesRouter);
}
