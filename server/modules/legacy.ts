import { randomUUID } from 'node:crypto';
import type { Hono, Next } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import {
  flattenQuestions,
  grade,
  knownHintIds,
  knownQuestionIds,
  normalizeNote,
  sanitizeHomework,
  validateHomework,
  validateNote,
  type HomeworkData,
  type HomeworkLike,
  type NoteInput,
} from '../../lib.ts';
import initialHomework from '../../homework-01.json' with { type: 'json' };
import { noteContentHash, syncRepoNotes } from '../notes-sync.ts';
import { deleteStorageKeys, readJsonBody, runInTx, sanitizeIds, sanitizeSelfChecks } from '../shared/http.ts';
import { rateLimit } from '../shared/rate-limit.ts';
import type { AppContext, AppDeps, AppEnv, DbRow, SqlClient } from '../types.ts';
import { formatAttachment, type FormattedAttachment } from './media.ts';
import { enqueueSubmissionOcr } from './ocr.ts';

interface InitialHomeworkQuestion {
  id: string;
  type: string;
  topic?: string;
  prompt: string;
  options?: string[];
  answer?: string | number;
  hint?: string;
}

export interface FormattedNoteRow {
  id: string;
  title: string;
  topic: string;
  summary: string;
  content: string;
  order: number;
  source: 'repo' | 'db';
  moduleId: string | null;
  createdAt: string | Date;
  updatedAt: string | Date;
}

export interface SeedInitialContentOptions {
  notesDir?: string;
}

type PublicSubmitTxResult =
  | { error: string; status: ContentfulStatusCode }
  | { error?: undefined; ok: true; submissionId: string; attachedCount: number };

interface PublishHomeworkResult {
  status: ContentfulStatusCode;
  data: Record<string, unknown>;
}

function knownIds(hw: HomeworkLike | null | undefined): Set<string> {
  return knownQuestionIds(hw);
}

function noteRow(row: DbRow): FormattedNoteRow {
  return {
    id: row.id,
    title: row.title,
    topic: typeof row.topic === 'string' ? row.topic : '',
    summary: typeof row.summary === 'string' ? row.summary : '',
    content: row.content,
    order: typeof row.sort_order === 'number' ? row.sort_order : 1000,
    source: row.source === 'repo' ? 'repo' : 'db',
    moduleId: row.module_id || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function seedTopicBackfill(sql: SqlClient): Promise<void> {
  const rows = await sql`SELECT data FROM homework WHERE id = 'initial-homework-01'`;
  if (!rows.length) return;
  const data = rows[0].data as DbRow | null;
  const questions: DbRow[] = data && Array.isArray(data.questions) ? data.questions : [];
  const sourceQuestions = initialHomework.questions as InitialHomeworkQuestion[];
  const topics = new Map<string, string | undefined>(sourceQuestions.map((q) => [q.id, q.topic]));
  const canonical = new Map<string, InitialHomeworkQuestion>(sourceQuestions.map((q) => [q.id, q]));
  let changed = false;

  for (const question of questions) {
    if (!question.topic && topics.has(question.id)) {
      question.topic = topics.get(question.id);
      changed = true;
    }
    const source = canonical.get(question.id);
    if (!source) continue;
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
      source.options.some((option) => option.includes('$')) &&
      !question.options.some((option: unknown) => typeof option === 'string' && option.includes('$'))
    ) {
      const index = question.options.indexOf(question.answer);
      question.options = source.options;
      if (index >= 0) question.answer = source.options[index];
      changed = true;
    }
  }

  if (changed) {
    await sql`UPDATE homework SET data = ${JSON.stringify(data)}::jsonb WHERE id = 'initial-homework-01'`;
  }
}

export async function seedInitialContent(
  sql: SqlClient,
  { notesDir }: SeedInitialContentOptions = {},
): Promise<void> {
  await sql`
    INSERT INTO homework (id, title, data)
    VALUES ('initial-homework-01', ${initialHomework.title}, ${JSON.stringify(initialHomework)}::jsonb)
    ON CONFLICT (id) DO NOTHING
  `;
  await seedTopicBackfill(sql);
  await syncRepoNotes({ sql, ...(notesDir ? { notesDir } : {}) });
}

export function registerLegacyRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, storage, jobs, auth, checkAccess, runMigrations } = deps;
  const { requireRole } = auth;
  const publicSubmitLimiter = rateLimit({ windowMs: 5 * 60_000, max: 60 });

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
             h.title, h.data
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
      submissions: rows.map((row) => ({
        ...row,
        attachments: attBySub.get(row.id) || [],
      })),
    };
  }

  async function homeworkPayload(limit: number) {
    return {
      homeworks: await sql`
        SELECT id, title, data, module_id, grading_mode, allow_attachments, created_by, created_at
        FROM homework
        WHERE id NOT LIKE 'prac-%'
        ORDER BY created_at DESC
        LIMIT ${limit}
      `,
    };
  }

  async function notesPayload(limit: number) {
    const rows = await sql`
      SELECT id, title, topic, summary, content, sort_order, source, module_id, created_at, updated_at
      FROM notes
      ORDER BY sort_order ASC, updated_at DESC, created_at DESC
      LIMIT ${limit}
    `;
    return { notes: rows.map(noteRow) };
  }

  async function publishHomework(body: DbRow, createdBy: string | null = null): Promise<PublishHomeworkResult> {
    const error = validateHomework(body);
    if (error) return { status: 400, data: { error } };
    const id = randomUUID();
    const flatQuestions = flattenQuestions(body as HomeworkLike);
    const hasOpen = flatQuestions.some((q) => q.type === 'open');
    const hasAuto = flatQuestions.some((q) => q.type !== 'open');
    const gradingMode =
      typeof body.gradingMode === 'string' && ['auto', 'mixed', 'manual'].includes(body.gradingMode)
        ? body.gradingMode
        : hasOpen && hasAuto
          ? 'mixed'
          : hasOpen
            ? 'manual'
            : 'auto';
    const allowAttachments = body.allowAttachments !== undefined ? Boolean(body.allowAttachments) : true;
    const moduleId = typeof body.moduleId === 'string' && body.moduleId.trim() ? body.moduleId.trim() : null;

    await sql`
      INSERT INTO homework (id, title, data, module_id, grading_mode, allow_attachments, created_by)
      VALUES (${id}, ${body.title}, ${JSON.stringify(body)}::jsonb, ${moduleId}, ${gradingMode}, ${allowAttachments}, ${createdBy})
    `;
    return { status: 201, data: { id } };
  }

  // Public legacy routes
  app.get('/api/homework', async (c) => {
    const rows = await sql`
      SELECT id, title, data, grading_mode, allow_attachments, created_at
      FROM homework
      WHERE id NOT LIKE 'prac-%'
      ORDER BY created_at DESC
      LIMIT 50
    `;
    return c.json({
      homeworks: rows.map((r) => ({
        ...sanitizeHomework(r.data as HomeworkData),
        id: r.id,
        gradingMode: r.grading_mode || 'auto',
        allowAttachments: r.allow_attachments !== false,
        createdAt: r.created_at,
      })),
    });
  });

  app.get('/api/notes', async (c) => {
    const rows = await sql`
      SELECT id, title, topic, summary, content, sort_order, source, module_id, created_at, updated_at
      FROM notes
      ORDER BY sort_order ASC, updated_at DESC, created_at DESC
      LIMIT 100
    `;
    const user = c.get('user');
    const isPrivileged = Boolean(
      c.get('isAdminSecret') || c.get('isTutorSecret') || user?.role === 'admin' || user?.role === 'teacher',
    );

    if (isPrivileged) {
      return c.json({ notes: rows.map(noteRow) });
    }

    const visible: FormattedNoteRow[] = [];
    for (const row of rows) {
      if (!row.module_id) {
        visible.push(noteRow(row));
      } else if (user && (await checkAccess({ sql, user, scopeType: 'lesson', scopeId: row.id }))) {
        visible.push(noteRow(row));
      }
    }
    return c.json({ notes: visible });
  });

  app.post('/api/submit', publicSubmitLimiter, async (c) => {
    const body = await readJsonBody(c);
    if (
      !body ||
      typeof body.homeworkId !== 'string' ||
      !body.answers ||
      typeof body.answers !== 'object' ||
      Array.isArray(body.answers)
    ) {
      return c.json({ error: 'Некорректные данные' }, 400);
    }
    const homeworkId = body.homeworkId.trim();
    if (!homeworkId) {
      return c.json({ error: 'Некорректные данные' }, 400);
    }

    const user = c.get('user') || null;
    const rawAttachmentIds =
      user && Array.isArray(body.attachmentIds)
        ? [
            ...new Set(
              body.attachmentIds
                .filter((x): x is string => typeof x === 'string' && Boolean(x.trim()))
                .map((x) => x.trim()),
            ),
          ]
        : [];

    const txResult = await runInTx<PublicSubmitTxResult>(sql, async (txSql) => {
      const rows = await txSql`
        SELECT data FROM homework
        WHERE id = ${homeworkId}
          AND id NOT LIKE 'prac-%'
        LIMIT 1
      `;
      if (!rows.length) return { error: 'Задание не найдено', status: 404 };
      const hw = rows[0].data as HomeworkLike;
      const questions = flattenQuestions(hw);
      const ids = knownIds(hw);
      const hintIds = knownHintIds(hw);
      const skipped = sanitizeIds(body.skipped, ids);
      const hintsOpened = sanitizeIds(body.hintsOpened, hintIds);
      const selfChecks = sanitizeSelfChecks(body.selfChecks, ids);

      let verifiedAttachments: Array<{ id: string; question_id: string }> = [];
      if (user && rawAttachmentIds.length) {
        const existingAtts = await txSql<{ id: string; question_id: string }>`
          SELECT id, question_id
          FROM submission_attachments
          WHERE homework_id = ${homeworkId}
            AND assignment_id IS NULL
            AND uploader_id = ${user.id}
            AND submission_id IS NULL
        `;
        const allowedAttMap = new Map(existingAtts.map((a) => [a.id, a]));
        verifiedAttachments = rawAttachmentIds
          .map((attId) => allowedAttMap.get(attId))
          .filter((a): a is { id: string; question_id: string } => Boolean(a));
      }

      const answersForGrading: Record<string, unknown> = { ...(body.answers as Record<string, unknown>) };
      const skipSet = new Set(skipped);
      const attQuestionIds = new Set(verifiedAttachments.map((a) => a.question_id));
      const hasWholeWorkAttachment = attQuestionIds.has('');
      for (const q of questions) {
        if (
          q.type === 'open' &&
          !skipSet.has(q.id) &&
          answersForGrading[q.id] === undefined &&
          (attQuestionIds.has(q.id) || hasWholeWorkAttachment)
        ) {
          answersForGrading[q.id] = '';
        }
      }

      const hasAnyAttachment = verifiedAttachments.length > 0;
      const result = grade(hw, answersForGrading, skipped, { allowBlank: hasAnyAttachment });
      if (result.error !== undefined) return { error: result.error, status: 400 };
      if (questions.length > 0 && result.skipped.length >= questions.length && !hasAnyAttachment) {
        return { error: 'Ответьте хотя бы на одно задание перед отправкой', status: 400 };
      }

      let autoScore = 0;
      let maxScore = 0;
      for (const q of questions) {
        const qMax = typeof q.maxPoints === 'number' && Number.isInteger(q.maxPoints) ? q.maxPoints : 1;
        maxScore += qMax;
        if (result.results[q.id] === true) autoScore += qMax;
      }

      const id = randomUUID();
      const studentId = user ? user.id : null;
      await txSql`
        INSERT INTO submissions (
          id, homework_id, student_id, answers, results, skipped, self_checks, hints_opened,
          auto_score, max_score
        )
        VALUES (
          ${id},
          ${homeworkId},
          ${studentId},
          ${JSON.stringify(result.answers)}::jsonb,
          ${JSON.stringify(result.results)}::jsonb,
          ${JSON.stringify(result.skipped)}::jsonb,
          ${JSON.stringify(selfChecks)}::jsonb,
          ${JSON.stringify(hintsOpened)}::jsonb,
          ${autoScore},
          ${maxScore}
        )
      `;

      let attachedCount = 0;
      if (user) {
        for (const att of verifiedAttachments) {
          const updated = await txSql<{ id: string }>`
            UPDATE submission_attachments
            SET submission_id = ${id}
            WHERE id = ${att.id}
              AND homework_id = ${homeworkId}
              AND assignment_id IS NULL
              AND uploader_id = ${user.id}
              AND submission_id IS NULL
            RETURNING id
          `;
          if (updated.length) attachedCount += 1;
        }
      }

      return { ok: true, submissionId: id, attachedCount };
    });

    if (txResult.error !== undefined) return c.json({ error: txResult.error }, txResult.status);
    if (txResult.attachedCount > 0) {
      await enqueueSubmissionOcr({ sql, jobs, submissionId: txResult.submissionId });
    }
    return c.json(txResult, 201);
  });

  // Teacher homework convenience routes
  app.get('/api/teacher/homework', requireRole('teacher', 'admin'), async (c) => {
    return c.json(await homeworkPayload(100));
  });

  app.post('/api/teacher/homework', requireRole('teacher', 'admin'), async (c) => {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);
    const result = await publishHomework(body, c.get('user')?.id || null);
    return c.json(result.data, result.status);
  });

  // Admin legacy routes (ADMIN_SECRET bearer OR admin session)
  app.post('/api/admin/init', requireRole('admin'), async (c) => {
    await runMigrations(sql);
    return c.json({ ok: true });
  });

  app.get('/api/admin/results', requireRole('admin'), async (c) => {
    return c.json(await resultsPayload());
  });

  app.get('/api/admin/homework', requireRole('admin'), async (c) => {
    return c.json(await homeworkPayload(100));
  });

  app.post('/api/admin/homework', requireRole('admin'), async (c) => {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);
    const result = await publishHomework(body, c.get('user')?.id || null);
    return c.json(result.data, result.status);
  });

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
      SELECT s.comments, h.data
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

  app.get('/api/admin/notes', requireRole('admin'), async (c) => {
    return c.json(await notesPayload(200));
  });

  app.post('/api/admin/notes', requireRole('admin'), async (c) => {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);
    const error = validateNote(body);
    if (error) return c.json({ error }, 400);
    const clean = normalizeNote(body as unknown as NoteInput);
    const customId = typeof body.id === 'string' && body.id.trim() && body.id.trim().length <= 160 ? body.id.trim() : '';
    const id = customId || randomUUID();
    const sortOrder = clean.order ?? 1000;
    const source = body.source === 'repo' ? 'repo' : 'db';
    const hash = noteContentHash({ ...clean, order: sortOrder });
    const moduleId = typeof body.moduleId === 'string' && body.moduleId.trim() ? body.moduleId.trim() : null;

    const rows =
      customId && body.upsert
        ? await sql`
            INSERT INTO notes (id, title, topic, summary, content, sort_order, source, content_hash, module_id)
            VALUES (${id}, ${clean.title}, ${clean.topic}, ${clean.summary}, ${clean.content}, ${sortOrder}, ${source}, ${hash}, ${moduleId})
            ON CONFLICT (id) DO UPDATE SET
              title = EXCLUDED.title,
              topic = EXCLUDED.topic,
              summary = EXCLUDED.summary,
              content = EXCLUDED.content,
              sort_order = EXCLUDED.sort_order,
              source = EXCLUDED.source,
              content_hash = EXCLUDED.content_hash,
              module_id = COALESCE(EXCLUDED.module_id, notes.module_id),
              updated_at = now()
            RETURNING id, title, topic, summary, content, sort_order, source, module_id, created_at, updated_at
          `
        : await sql`
            INSERT INTO notes (id, title, topic, summary, content, sort_order, source, content_hash, module_id)
            VALUES (${id}, ${clean.title}, ${clean.topic}, ${clean.summary}, ${clean.content}, ${sortOrder}, ${source}, ${hash}, ${moduleId})
            RETURNING id, title, topic, summary, content, sort_order, source, module_id, created_at, updated_at
          `;
    return c.json({ note: noteRow(rows[0]) }, 201);
  });

  app.put('/api/admin/notes', requireRole('admin'), async (c) => {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);
    const id = typeof body.id === 'string' ? body.id.trim() : '';
    if (!id) return c.json({ error: 'Некорректные данные' }, 400);
    const error = validateNote(body);
    if (error) return c.json({ error }, 400);
    const clean = normalizeNote(body as unknown as NoteInput);
    const source = body.source === 'repo' ? 'repo' : 'db';
    const existing = await sql<{ sort_order: number | null }>`SELECT sort_order FROM notes WHERE id = ${id} LIMIT 1`;
    if (!existing.length) return c.json({ error: 'Конспект не найден' }, 404);
    const nextOrder = clean.order !== null ? clean.order : Number(existing[0].sort_order ?? 1000);
    const hash = noteContentHash({ ...clean, order: nextOrder });

    const rows = await sql`
      UPDATE notes
      SET title = ${clean.title}, topic = ${clean.topic}, summary = ${clean.summary},
          content = ${clean.content}, sort_order = ${nextOrder}, source = ${source},
          content_hash = ${hash}, updated_at = now()
      WHERE id = ${id}
      RETURNING id, title, topic, summary, content, sort_order, source, module_id, created_at, updated_at
    `;
    if (!rows.length) return c.json({ error: 'Конспект не найден' }, 404);
    return c.json({ note: noteRow(rows[0]) });
  });

  app.delete('/api/admin/notes', requireRole('admin'), async (c) => {
    let raw = c.req.query('id');
    if (!raw) {
      const body = await readJsonBody(c);
      raw = body && typeof body.id === 'string' ? body.id : '';
    }
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (!id) return c.json({ error: 'Конспект не найден' }, 404);
    const rows = await sql<{ id: string; source: string; content_hash: string | null }>`
      DELETE FROM notes WHERE id = ${id} RETURNING id, source, content_hash
    `;
    if (!rows.length) return c.json({ error: 'Конспект не найден' }, 404);
    if (rows[0].source === 'repo' && rows[0].content_hash) {
      const deletedKey = `deleted_repo_note:${id}`;
      await sql`
        INSERT INTO app_meta (key, value)
        VALUES (${deletedKey}, ${rows[0].content_hash})
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
      `;
    }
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
    const result = await publishHomework(body, null);
    return c.json(result.data, result.status);
  });
}
