import type { Hono } from 'hono';
import { sanitizeHomework, type HomeworkData } from '../../lib.ts';
import { getAccessibleLessonIds } from '../shared/entitlements.ts';
import type { AppDeps, AppEnv } from '../types.ts';
import { getNoteTextbooksMap } from './textbooks.ts';

import { formatNoteRow } from './notes-service.ts';

const MAX_NOTES_LIST = 1000;

export function registerPublicCatalog(app: Hono<AppEnv>, { sql, checkAccess }: AppDeps): void {
  app.get('/api/homework', async (c) => {
    const rows = await sql`
      SELECT id, title, data, grading_mode, allow_attachments, is_public, created_at
      FROM homework
      WHERE is_public = true
        AND id NOT LIKE 'prac-%'
      ORDER BY created_at DESC
      LIMIT 50
    `;
    return c.json({
      homeworks: rows.map((r) => ({
        ...sanitizeHomework(r.data as HomeworkData),
        id: r.id,
        gradingMode: r.grading_mode || 'auto',
        allowAttachments: r.allow_attachments !== false,
        isPublic: Boolean(r.is_public),
        createdAt: r.created_at,
      })),
    });
  });

  app.get('/api/notes', async (c) => {
    const slim = c.req.query('slim') === '1' || c.req.query('slim') === 'true';
    const rows = slim
      ? await sql`
          WITH base AS (
            SELECT
              id, title, topic, summary, sort_order, grade, subject, source, module_id, is_public, created_by, created_at, updated_at,
              regexp_replace(
                regexp_replace(
                  regexp_replace(
                    replace(COALESCE(content, ''), chr(13), ''),
                    '^[[:blank:]]*\`{3,}[^' || chr(10) || ']*' || chr(10) || '(?:.*?' || chr(10) || ')?[[:blank:]]*\`{3,}[[:blank:]]*$',
                    '',
                    'wg'
                  ),
                  '^[[:blank:]]*~{3,}[^' || chr(10) || ']*' || chr(10) || '(?:.*?' || chr(10) || ')?[[:blank:]]*~{3,}[[:blank:]]*$',
                  '',
                  'wg'
                ),
                '^[[:blank:]]*[$][$][[:blank:]]*' || chr(10) || '(?:.*?' || chr(10) || ')?[[:blank:]]*[$][$][[:blank:]]*$',
                '',
                'wg'
              ) AS stripped_content
            FROM notes
            ORDER BY sort_order ASC, updated_at DESC, created_at DESC
            LIMIT ${MAX_NOTES_LIST}
          )
          SELECT
            id, title, topic, summary, sort_order, grade, subject, source, module_id, is_public, created_by, created_at, updated_at,
            (CASE
              WHEN regexp_count(stripped_content, '^[[:blank:]]*#{1,2}[[:blank:]]+[^[:space:]]', 1, 'n') > 0
                THEN regexp_count(stripped_content, '^[[:blank:]]*#{1,2}[[:blank:]]+[^[:space:]]', 1, 'n')
              ELSE regexp_count(stripped_content, '^[[:blank:]]*#{1,3}[[:blank:]]+[^[:space:]]', 1, 'n')
            END)::int AS section_count
          FROM base
        `
      : await sql`
          SELECT id, title, topic, summary, content, sort_order, grade, subject, source, module_id, is_public, created_by, created_at, updated_at
          FROM notes
          ORDER BY sort_order ASC, updated_at DESC, created_at DESC
          LIMIT ${MAX_NOTES_LIST}
        `;
    const user = c.get('user');
    const isPrivileged = Boolean(
      c.get('isAdminSecret') || c.get('isTutorSecret') || user?.role === 'admin' || user?.role === 'teacher',
    );

    if (isPrivileged) {
      const textbooksMap = await getNoteTextbooksMap(
        sql,
        rows.map((row) => String(row.id)),
      );
      return c.json({
        notes: rows.map((row) => formatNoteRow(row, textbooksMap.get(String(row.id)) ?? [], { slim })),
      });
    }

    const allowedIds = await getAccessibleLessonIds({
      sql,
      user,
      lessons: rows.map((row) => ({
        id: String(row.id),
        moduleId: row.module_id ? String(row.module_id) : null,
        isPublic: row.is_public !== false,
      })),
    });
    const visibleRows = rows.filter((row) => allowedIds.has(String(row.id)));
    const textbooksMap = await getNoteTextbooksMap(
      sql,
      visibleRows.map((row) => String(row.id)),
    );
    return c.json({
      notes: visibleRows.map((row) => formatNoteRow(row, textbooksMap.get(String(row.id)) ?? [], { slim })),
    });
  });

  app.get('/api/notes/:id', async (c) => {
    const id = (c.req.param('id') || '').trim();
    if (!id) return c.json({ error: 'Урок не найден' }, 404);
    const rows = await sql`
      SELECT id, title, topic, summary, content, sort_order, grade, subject, source, module_id, is_public, created_by, created_at, updated_at
      FROM notes
      WHERE id = ${id}
      LIMIT 1
    `;
    if (!rows.length) return c.json({ error: 'Урок не найден' }, 404);

    const row = rows[0];
    const user = c.get('user');
    const isPrivileged = Boolean(
      c.get('isAdminSecret') || c.get('isTutorSecret') || user?.role === 'admin' || user?.role === 'teacher',
    );
    if (!isPrivileged) {
      if (row.module_id || row.is_public === false) {
        const allowed = user
          ? await checkAccess({ sql, user, scopeType: 'lesson', scopeId: String(row.id) })
          : false;
        if (!allowed) {
          return c.json({ error: 'Нет доступа к уроку' }, 403);
        }
      }
    }

    const textbooks = (await getNoteTextbooksMap(sql, [String(row.id)])).get(String(row.id)) ?? [];
    return c.json({ note: formatNoteRow(row, textbooks) });
  });
}
