import type { Hono, Next } from 'hono';
import { flattenQuestions, resolveSubmissionHomework } from '../../lib.ts';
import {
  type AssertSatisfies,
  type ExtractHonoSchema,
} from '../../shared/contracts/common.ts';
import {
  createAdminHomeworkRoute,
  createTeacherHomeworkRoute,
  deleteAdminHomeworkRoute,
  deleteTeacherHomeworkRoute,
  listAdminHomeworksRoute,
  listTeacherHomeworksRoute,
  updateAdminHomeworkRoute,
  updateTeacherHomeworkRoute,
  type HomeworkRpcApp,
} from '../../shared/contracts/homework.ts';
import {
  createAdminNoteRoute,
  createTeacherNoteRoute,
  deleteAdminNoteRoute,
  deleteTeacherNoteRoute,
  listAdminNotesRoute,
  listTeacherNotesRoute,
  updateAdminNoteRoute,
  updateTeacherNoteRoute,
  type NotesRpcApp,
} from '../../shared/contracts/notes.ts';
import { syncRepoNotes } from '../notes-sync.ts';
import { deleteStorageKeys, readJsonBody, runInTx } from '../shared/http.ts';
import { createOpenApiSubApp } from '../shared/openapi.ts';
import type { AppContext, AppDeps, AppEnv } from '../types.ts';
import {
  formatHomeworkRow,
  publishHomeworkCore,
  resolveExplicitVisibility,
  updateHomeworkCore,
} from './homework-service.ts';
import { formatAttachment, type FormattedAttachment } from './media.ts';
import {
  createNoteCore,
  deleteNoteCore,
  formatNoteRow,
  updateNoteCore,
} from './notes-service.ts';
import { getNoteTextbooksMap } from './textbooks.ts';

type DeleteHomeworkResult =
  | { ok: false; status: 403 | 404; error: string }
  | { ok: true; deletedSubmissions: number };

function contentActor(c: AppContext) {
  const user = c.get('user');
  return {
    id: user?.id || null,
    isAdmin: Boolean(c.get('isAdminSecret') || user?.role === 'admin'),
  };
}

const MAX_NOTES_LIST = 1000;

export function registerLegacyRoutes(app: Hono<AppEnv>, deps: AppDeps, notesDir?: string): void {
  const { sql, storage, auth, runMigrations } = deps;
  const { requireRole } = auth;

  async function requireTutor(c: AppContext, next: Next): Promise<Response | void> {
    if (!c.get('isTutorSecret')) {
      return c.json({ error: 'Нет доступа' }, 401);
    }
    await next();
  }

  async function resultsPayload() {
    const rows = await sql`
      SELECT s.id, s.answers, s.results, s.skipped, s.self_checks, s.hints_opened, s.comments, s.created_at,
             s.student_id, s.assignment_id, s.status, s.auto_score, s.manual_score, s.max_score,
             s.homework_snapshot, h.title, h.data
      FROM submissions s
      JOIN homework h ON h.id = s.homework_id
      ORDER BY s.created_at DESC
      LIMIT 200
    `;
    if (!rows.length) return { submissions: [] };

    const subIds = rows.map((r) => r.id as string);
    const attRows = await sql`
      SELECT *
      FROM submission_attachments
      WHERE submission_id = ANY(${subIds}::text[])
      ORDER BY question_id ASC, page_order ASC, created_at ASC
    `;
    const attBySub = new Map<string, FormattedAttachment[]>();
    for (const att of attRows) {
      const list = attBySub.get(att.submission_id) || [];
      list.push(formatAttachment(att, storage, []));
      attBySub.set(att.submission_id, list);
    }

    return {
      submissions: rows.map((row) => {
        const effectiveHw = resolveSubmissionHomework(row.homework_snapshot, row.data, row.title);
        const { homework_snapshot: _snap, ...restRow } = row;
        return {
          ...restRow,
          title: effectiveHw.title || row.title,
          data: effectiveHw,
          attachments: attBySub.get(row.id) || [],
        };
      }),
    };
  }

  async function homeworkPayload(limit: number) {
    const rows = await sql`
      SELECT
        h.id,
        h.title,
        h.data,
        h.module_id,
        h.grading_mode,
        h.allow_attachments,
        h.is_public,
        h.created_by,
        h.created_at,
        COALESCE((SELECT COUNT(*)::int FROM submissions s WHERE s.homework_id = h.id), 0) AS submission_count,
        COALESCE((SELECT COUNT(*)::int FROM assignments a WHERE a.homework_id = h.id), 0) AS assignment_count
      FROM homework h
      WHERE h.id NOT LIKE 'prac-%'
      ORDER BY h.created_at DESC
      LIMIT ${limit}
    `;
    return { homeworks: rows.map(formatHomeworkRow) };
  }

  async function notesPayload(limit = MAX_NOTES_LIST) {
    const rows = await sql`
      SELECT id, title, topic, summary, content, sort_order, grade, subject, source, module_id, is_public, created_by, created_at, updated_at
      FROM notes
      ORDER BY sort_order ASC, updated_at DESC, created_at DESC
      LIMIT ${limit}
    `;
    const textbooksMap = await getNoteTextbooksMap(
      sql,
      rows.map((row) => String(row.id)),
    );
    return { notes: rows.map((row) => formatNoteRow(row, textbooksMap.get(String(row.id)) ?? [])) };
  }

  async function deleteHomeworkCore(c: AppContext, rawId: string): Promise<DeleteHomeworkResult> {
    const id = rawId.trim();
    if (!id) return { ok: false, status: 404, error: 'Работа не найдена' };

    const user = c.get('user');
    const isAdmin = Boolean(c.get('isAdminSecret')) || user?.role === 'admin';

    type DeleteHomeworkTxResult =
      | { status: 404 | 403; error: string }
      | { status: 200; deletedSubmissions: number; atts: Array<{ storage_key: string }> };

    const txResult = await runInTx<DeleteHomeworkTxResult>(sql, async (txSql) => {
      const existingRows = await txSql<{ id: string; created_by: string | null }>`
        SELECT id, created_by
        FROM homework
        WHERE id = ${id}
          AND id NOT LIKE 'prac-%'
        LIMIT 1
      `;
      if (!existingRows.length) return { status: 404, error: 'Работа не найдена' };
      const existing = existingRows[0];
      if (!isAdmin && (!user || existing.created_by !== user.id)) {
        return { status: 403, error: 'Нет доступа к этой работе' };
      }

      const atts = await txSql<{ storage_key: string }>`
        SELECT DISTINCT storage_key
        FROM submission_attachments
        WHERE homework_id = ${id}
           OR submission_id IN (SELECT id FROM submissions WHERE homework_id = ${id})
           OR assignment_id IN (SELECT id FROM assignments WHERE homework_id = ${id})
      `;

      await txSql`
        UPDATE plan_items
        SET assignment_id = NULL
        WHERE assignment_id IN (SELECT id FROM assignments WHERE homework_id = ${id})
      `;

      const deletedSubs = await txSql<{ id: string }>`
        DELETE FROM submissions
        WHERE homework_id = ${id}
        RETURNING id
      `;

      const deletedHw = await txSql<{ id: string }>`
        DELETE FROM homework
        WHERE id = ${id}
        RETURNING id
      `;
      if (!deletedHw.length) return { status: 404, error: 'Работа не найдена' };

      if (id === 'initial-homework-01') {
        await txSql`
          INSERT INTO app_meta (key, value)
          VALUES ('deleted_seed_homework:initial-homework-01', '1')
          ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
        `;
      }

      return { status: 200, deletedSubmissions: deletedSubs.length, atts };
    });

    if (txResult.status !== 200) {
      return { ok: false, status: txResult.status, error: txResult.error };
    }
    await deleteStorageKeys(storage, txResult.atts);
    return { ok: true, deletedSubmissions: txResult.deletedSubmissions };
  }

  async function updateHomeworkPathlessHandler(c: AppContext) {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);
    const rawId = typeof body.id === 'string' ? body.id : '';
    const result = await updateHomeworkCore({ sql, id: rawId, body, actor: contentActor(c) });
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ ok: true as const, id: result.id, homework: result.homework }, 200);
  }

  async function deleteHomeworkPathlessHandler(c: AppContext) {
    let rawId = c.req.query('id') || '';
    if (!rawId) {
      const body = await readJsonBody(c);
      rawId = body && typeof body.id === 'string' ? body.id : '';
    }
    const result = await deleteHomeworkCore(c, rawId);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ ok: true as const, deletedSubmissions: result.deletedSubmissions }, 200);
  }

  // OpenAPI + Hono RPC typed sub-apps for Homework and Notes CRUD
  const staffOnly = requireRole('teacher', 'admin');
  const adminOnly = requireRole('admin');

  const homeworkRouter = createOpenApiSubApp()
    .openapi({ ...listTeacherHomeworksRoute, middleware: staffOnly }, async (c) => {
      return c.json(await homeworkPayload(100), 200);
    })
    .openapi({ ...createTeacherHomeworkRoute, middleware: staffOnly }, async (c) => {
      const body = c.req.valid('json');
      const result = await publishHomeworkCore({ sql, body, actor: contentActor(c) });
      if (!result.ok) return c.json({ error: result.error }, result.status);
      return c.json({ id: result.id, homework: result.homework }, 201);
    })
    .openapi({ ...updateTeacherHomeworkRoute, middleware: staffOnly }, async (c) => {
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');
      const result = await updateHomeworkCore({ sql, id, body, actor: contentActor(c) });
      if (!result.ok) {
        if (result.status === 400) return c.json({ error: result.error }, 400);
        if (result.status === 403) return c.json({ error: result.error }, 403);
        return c.json({ error: result.error }, 404);
      }
      return c.json({ ok: true as const, id: result.id, homework: result.homework }, 200);
    })
    .openapi({ ...deleteTeacherHomeworkRoute, middleware: staffOnly }, async (c) => {
      const { id } = c.req.valid('param');
      const result = await deleteHomeworkCore(c, id);
      if (!result.ok) {
        if (result.status === 403) return c.json({ error: result.error }, 403);
        return c.json({ error: result.error }, 404);
      }
      return c.json({ ok: true as const, deletedSubmissions: result.deletedSubmissions }, 200);
    })
    .openapi({ ...listAdminHomeworksRoute, middleware: adminOnly }, async (c) => {
      return c.json(await homeworkPayload(100), 200);
    })
    .openapi({ ...createAdminHomeworkRoute, middleware: adminOnly }, async (c) => {
      const body = c.req.valid('json');
      const result = await publishHomeworkCore({ sql, body, actor: contentActor(c) });
      if (!result.ok) return c.json({ error: result.error }, 400);
      return c.json({ id: result.id, homework: result.homework }, 201);
    })
    .openapi({ ...updateAdminHomeworkRoute, middleware: adminOnly }, async (c) => {
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');
      const result = await updateHomeworkCore({ sql, id, body, actor: contentActor(c) });
      if (!result.ok) {
        if (result.status === 400) return c.json({ error: result.error }, 400);
        if (result.status === 403) return c.json({ error: result.error }, 403);
        return c.json({ error: result.error }, 404);
      }
      return c.json({ ok: true as const, id: result.id, homework: result.homework }, 200);
    })
    .openapi({ ...deleteAdminHomeworkRoute, middleware: adminOnly }, async (c) => {
      const { id } = c.req.valid('param');
      const result = await deleteHomeworkCore(c, id);
      if (!result.ok) {
        if (result.status === 403) return c.json({ error: result.error }, 403);
        return c.json({ error: result.error }, 404);
      }
      return c.json({ ok: true as const, deletedSubmissions: result.deletedSubmissions }, 200);
    });

  const _verifyHomeworkContract: AssertSatisfies<
    ExtractHonoSchema<typeof homeworkRouter>,
    ExtractHonoSchema<HomeworkRpcApp>
  > = true;
  void _verifyHomeworkContract;

  const notesRouter = createOpenApiSubApp()
    .openapi({ ...listTeacherNotesRoute, middleware: staffOnly }, async (c) => {
      return c.json(await notesPayload(MAX_NOTES_LIST), 200);
    })
    .openapi({ ...createTeacherNoteRoute, middleware: staffOnly }, async (c) => {
      const body = c.req.valid('json');
      const result = await createNoteCore({ sql, body, actor: contentActor(c), adminOptions: false });
      if (!result.ok) return c.json({ error: result.error }, 400);
      return c.json({ note: result.note }, 201);
    })
    .openapi({ ...updateTeacherNoteRoute, middleware: staffOnly }, async (c) => {
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');
      const result = await updateNoteCore({ sql, id, body, actor: contentActor(c) });
      if (!result.ok) {
        if (result.status === 400) return c.json({ error: result.error }, 400);
        if (result.status === 403) return c.json({ error: result.error }, 403);
        return c.json({ error: result.error }, 404);
      }
      return c.json({ note: result.note }, 200);
    })
    .openapi({ ...deleteTeacherNoteRoute, middleware: staffOnly }, async (c) => {
      const { id } = c.req.valid('param');
      const result = await deleteNoteCore({ sql, id, actor: contentActor(c) });
      if (!result.ok) {
        if (result.status === 403) return c.json({ error: result.error }, 403);
        return c.json({ error: result.error }, 404);
      }
      return c.json({ ok: true as const }, 200);
    })
    .openapi({ ...listAdminNotesRoute, middleware: adminOnly }, async (c) => {
      return c.json(await notesPayload(MAX_NOTES_LIST), 200);
    })
    .openapi({ ...createAdminNoteRoute, middleware: adminOnly }, async (c) => {
      const body = c.req.valid('json');
      const result = await createNoteCore({ sql, body, actor: contentActor(c), adminOptions: true });
      if (!result.ok) return c.json({ error: result.error }, 400);
      return c.json({ note: result.note }, 201);
    })
    .openapi({ ...updateAdminNoteRoute, middleware: adminOnly }, async (c) => {
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');
      const result = await updateNoteCore({ sql, id, body, actor: contentActor(c) });
      if (!result.ok) {
        if (result.status === 400) return c.json({ error: result.error }, 400);
        return c.json({ error: result.error }, 404);
      }
      return c.json({ note: result.note }, 200);
    })
    .openapi({ ...deleteAdminNoteRoute, middleware: adminOnly }, async (c) => {
      const { id } = c.req.valid('param');
      const result = await deleteNoteCore({ sql, id, actor: contentActor(c) });
      if (!result.ok) return c.json({ error: result.error }, 404);
      return c.json({ ok: true as const }, 200);
    });

  const _verifyNotesContract: AssertSatisfies<
    ExtractHonoSchema<typeof notesRouter>,
    ExtractHonoSchema<NotesRpcApp>
  > = true;
  void _verifyNotesContract;

  app.route('/', homeworkRouter);
  app.route('/', notesRouter);

  // Legacy pathless aliases (kept outside OpenAPI schema for backward compatibility)
  app.put('/api/teacher/homework', staffOnly, updateHomeworkPathlessHandler);
  app.delete('/api/teacher/homework', staffOnly, deleteHomeworkPathlessHandler);

  app.put('/api/teacher/notes', staffOnly, async (c) => {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);
    const rawId = typeof body.id === 'string' ? body.id : '';
    const result = await updateNoteCore({ sql, id: rawId, body, actor: contentActor(c) });
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ note: result.note });
  });

  app.delete('/api/teacher/notes', staffOnly, async (c) => {
    let rawId = c.req.query('id') || '';
    if (!rawId) {
      const body = await readJsonBody(c);
      rawId = body && typeof body.id === 'string' ? body.id : '';
    }
    const result = await deleteNoteCore({ sql, id: rawId, actor: contentActor(c) });
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ ok: true });
  });

  // Admin legacy routes (ADMIN_SECRET bearer OR admin session)
  app.post('/api/admin/init', adminOnly, async (c) => {
    await runMigrations(sql);
    return c.json({ ok: true });
  });

  app.get('/api/admin/results', adminOnly, async (c) => {
    return c.json(await resultsPayload());
  });

  app.put('/api/admin/homework', adminOnly, updateHomeworkPathlessHandler);
  app.delete('/api/admin/homework', adminOnly, deleteHomeworkPathlessHandler);

  app.post('/api/admin/comment', requireRole('admin'), async (c) => {
    const body = await readJsonBody(c);
    if (
      !body ||
      typeof body.submissionId !== 'string' ||
      typeof body.questionId !== 'string' ||
      typeof body.comment !== 'string'
    ) {
      return c.json({ error: 'Некорректные данные' }, 400);
    }
    const comment = body.comment.trim();
    if (comment.length > 2000) return c.json({ error: 'Комментарий слишком длинный' }, 400);
    const rows = await sql`
      SELECT s.comments, COALESCE(s.homework_snapshot, h.data) AS data
      FROM submissions s
      JOIN homework h ON h.id = s.homework_id
      WHERE s.id = ${body.submissionId}
    `;
    if (!rows.length) return c.json({ error: 'Работа не найдена' }, 404);
    const questions = flattenQuestions(rows[0].data);
    if (!questions.some((q) => q.id === body.questionId)) {
      return c.json({ error: 'Некорректные данные' }, 400);
    }
    const current: Record<string, string> =
      rows[0].comments && typeof rows[0].comments === 'object' && !Array.isArray(rows[0].comments)
        ? rows[0].comments
        : {};
    const comments: Record<string, string> = { ...current };
    if (comment) comments[body.questionId] = comment;
    else delete comments[body.questionId];
    await sql`UPDATE submissions SET comments = ${JSON.stringify(comments)}::jsonb WHERE id = ${body.submissionId}`;
    return c.json({ ok: true });
  });

  async function deleteSubmissionHandler(c: AppContext) {
    const body = c.req.method === 'POST' ? await readJsonBody(c) : null;
    const raw = body && typeof body.id === 'string' ? body.id : c.req.query('id');
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (!id) return c.json({ error: 'Ответы не найдены' }, 404);
    const atts = await sql<{ storage_key: string }>`SELECT storage_key FROM submission_attachments WHERE submission_id = ${id}`;
    const rows = await sql`DELETE FROM submissions WHERE id = ${id} RETURNING id`;
    if (!rows.length) return c.json({ error: 'Ответы не найдены' }, 404);
    await deleteStorageKeys(storage, atts);
    return c.json({ ok: true });
  }
  app.post('/api/admin/delete', requireRole('admin'), deleteSubmissionHandler);
  app.delete('/api/admin/delete', requireRole('admin'), deleteSubmissionHandler);

  app.post('/api/admin/delete-all', requireRole('admin'), async (c) => {
    const body = await readJsonBody(c);
    if (!body || body.confirm !== 'DELETE') {
      return c.json({ error: 'Нужно подтверждение: {"confirm":"DELETE"}' }, 400);
    }
    const atts = await sql<{ storage_key: string }>`SELECT storage_key FROM submission_attachments WHERE submission_id IS NOT NULL`;
    const rows = await sql`DELETE FROM submissions RETURNING id`;
    await deleteStorageKeys(storage, atts);
    return c.json({ deleted: rows.length });
  });

  // Legacy pathless admin note aliases (canonical GET/POST/PUT {id}/DELETE {id} live in notesRouter)
  app.post('/api/admin/notes/sync', adminOnly, async (c) => {
    const result = await syncRepoNotes({ sql, notesDir, includeBundledNotes: true });
    return c.json({ ok: true, ...result });
  });

  app.put('/api/admin/notes', adminOnly, async (c) => {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);
    const id = typeof body.id === 'string' ? body.id.trim() : '';
    const result = await updateNoteCore({ sql, id, body, actor: contentActor(c) });
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ note: result.note });
  });

  app.delete('/api/admin/notes', adminOnly, async (c) => {
    let raw = c.req.query('id');
    if (!raw) {
      const body = await readJsonBody(c);
      raw = body && typeof body.id === 'string' ? body.id : '';
    }
    const id = typeof raw === 'string' ? raw.trim() : '';
    const result = await deleteNoteCore({ sql, id, actor: contentActor(c) });
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ ok: true });
  });

  // Tutor legacy routes
  app.get('/api/tutor/results', requireTutor, async (c) => {
    return c.json(await resultsPayload());
  });

  app.get('/api/tutor/homework', requireTutor, async (c) => {
    return c.json(await homeworkPayload(100));
  });

  app.post('/api/tutor/homework', requireTutor, async (c) => {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);
    const hasExplicitVisibility = resolveExplicitVisibility(body) !== undefined;
    const payload = hasExplicitVisibility ? body : { ...body, isPublic: true };
    const result = await publishHomeworkCore({ sql, body: payload, actor: { id: null, isAdmin: false } });
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ id: result.id, homework: result.homework }, 201);
  });
}
