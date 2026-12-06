import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import { flattenQuestions, sanitizeHomework, type HomeworkData } from '../../lib.ts';
import { deleteStorageKeys, readJsonBody } from '../shared/http.ts';
import type { AppContext, AppDeps, AppEnv, DbRow } from '../types.ts';
import { canAccessStudent, writeAuditLog } from './auth.ts';
import { createNotification } from './notifications.ts';

interface OptionalDateResult {
  ok: boolean;
  value: string | null;
}

export interface FormattedAssignment {
  id: string;
  studentId: string;
  homeworkId: string;
  teacherId: string | null;
  titleOverride: string;
  title: string;
  dueAt: string | Date | null;
  maxAttempts: number;
  status: string;
  showAnswersAfterReview: boolean;
  createdAt: string | Date;
  gradingMode?: string;
  allowAttachments?: boolean;
  attemptsUsed?: number;
}

function parseOptionalDate(value: unknown): OptionalDateResult {
  if (value === undefined || value === null || value === '') return { ok: true, value: null };
  if (typeof value !== 'string' && typeof value !== 'number' && !(value instanceof Date)) {
    return { ok: false, value: null };
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return { ok: false, value: null };
  return { ok: true, value: date.toISOString() };
}

function formatAssignment(row: DbRow): FormattedAssignment {
  return {
    id: row.id,
    studentId: row.student_id,
    homeworkId: row.homework_id,
    teacherId: row.teacher_id,
    titleOverride: row.title_override || '',
    title: row.title_override || row.homework_title || '',
    dueAt: row.due_at,
    maxAttempts: row.max_attempts,
    status: row.status,
    showAnswersAfterReview: row.show_answers_after_review,
    createdAt: row.created_at,
    ...(row.grading_mode !== undefined ? { gradingMode: row.grading_mode } : {}),
    ...(row.allow_attachments !== undefined ? { allowAttachments: row.allow_attachments } : {}),
    ...(row.attempts_used !== undefined ? { attemptsUsed: Number(row.attempts_used || 0) } : {}),
  };
}

export function registerAssignmentRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, storage, jobs, auth } = deps;
  const { requireUser, requireRole } = auth;

  app.get('/api/me/assignments', requireUser, async (c) => {
    const user = c.get('user');
    if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
    const rows = await sql`
      SELECT a.*,
        h.title AS homework_title,
        h.data AS homework_data,
        h.grading_mode,
        h.allow_attachments,
        (SELECT COUNT(*)::int FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ${user.id}) AS attempts_used,
        (SELECT s.id FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ${user.id} ORDER BY s.attempt_no DESC, s.created_at DESC LIMIT 1) AS last_submission_id,
        (SELECT s.status FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ${user.id} ORDER BY s.attempt_no DESC, s.created_at DESC LIMIT 1) AS last_submission_status,
        (SELECT d.updated_at FROM drafts d WHERE d.assignment_id = a.id AND d.student_id = ${user.id} LIMIT 1) AS draft_updated_at
      FROM assignments a
      JOIN homework h ON h.id = a.homework_id
      WHERE a.student_id = ${user.id}
      ORDER BY
        CASE WHEN a.due_at IS NULL THEN 1 ELSE 0 END ASC,
        a.due_at ASC,
        a.created_at DESC
      LIMIT 100
    `;

    return c.json({
      assignments: rows.map((row) => ({
        ...formatAssignment(row),
        questionCount: flattenQuestions(row.homework_data).length,
        description: typeof row.homework_data?.description === 'string' ? row.homework_data.description : '',
        lastSubmissionId: row.last_submission_id || null,
        lastSubmissionStatus: row.last_submission_status || null,
        draftUpdatedAt: row.draft_updated_at || null,
      })),
    });
  });

  app.get('/api/assignments/:id', requireUser, async (c) => {
    const user = c.get('user');
    if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
    const id = c.req.param('id');
    const rows = await sql`
      SELECT a.*, h.title AS homework_title, h.data AS homework_data, h.grading_mode, h.allow_attachments
      FROM assignments a
      JOIN homework h ON h.id = a.homework_id
      WHERE a.id = ${id}
      LIMIT 1
    `;
    if (!rows.length) return c.json({ error: 'Назначение не найдено' }, 404);
    const row = rows[0];

    const allowed = await canAccessStudent(sql, user, row.student_id, {
      isAdminSecret: Boolean(c.get('isAdminSecret')),
    });
    if (!allowed) return c.json({ error: 'Нет доступа к этому заданию' }, 403);

    const [draftRows, attRows, subRows] = await Promise.all([
      sql`SELECT payload, updated_at FROM drafts WHERE assignment_id = ${id} AND student_id = ${row.student_id} LIMIT 1`,
      sql`
        SELECT * FROM submission_attachments
        WHERE assignment_id = ${id} AND submission_id IS NULL
        ORDER BY question_id ASC, page_order ASC, created_at ASC
      `,
      sql`
        SELECT id, attempt_no, status, manual_score, max_score, created_at, reviewed_at
        FROM submissions
        WHERE assignment_id = ${id} AND student_id = ${row.student_id}
        ORDER BY attempt_no DESC, created_at DESC
      `,
    ]);

    const isStaff = user.role === 'teacher' || user.role === 'admin';
    const hwData = row.homework_data as HomeworkData;
    const homework = isStaff
      ? { ...hwData, id: row.homework_id }
      : { ...sanitizeHomework(hwData), id: row.homework_id };

    return c.json({
      assignment: {
        ...formatAssignment(row),
        attemptsUsed: subRows.length,
      },
      homework,
      draft: draftRows.length
        ? { payload: draftRows[0].payload, updatedAt: draftRows[0].updated_at }
        : { payload: {}, updatedAt: null },
      attachments: attRows.map((att) => ({
        id: att.id,
        questionId: att.question_id,
        originalName: att.original_name,
        mimeType: att.mime_type,
        sizeBytes: att.size_bytes,
        width: att.width,
        height: att.height,
        pageOrder: att.page_order,
        url: storage.signDownloadUrl(att.id),
        createdAt: att.created_at,
      })),
      submissions: subRows.map((s) => ({
        id: s.id,
        attemptNo: s.attempt_no,
        status: s.status,
        manualScore: s.manual_score !== null ? Number(s.manual_score) : null,
        maxScore: s.max_score !== null ? Number(s.max_score) : null,
        createdAt: s.created_at,
        reviewedAt: s.reviewed_at,
      })),
    });
  });

  app.get('/api/teacher/assignments', requireRole('teacher', 'admin'), async (c) => {
    const user = c.get('user');
    const isAdminSecret = Boolean(c.get('isAdminSecret'));
    const isAdmin = isAdminSecret || user?.role === 'admin';
    const studentId = (c.req.query('studentId') || '').trim();

    if (studentId) {
      const allowed = await canAccessStudent(sql, user, studentId, { isAdminSecret });
      if (!allowed) return c.json({ error: 'Нет доступа к этому ученику' }, 403);
      const rows = await sql`
        SELECT a.*, h.title AS homework_title, h.grading_mode, h.allow_attachments, u.full_name AS student_name
        FROM assignments a
        JOIN homework h ON h.id = a.homework_id
        JOIN users u ON u.id = a.student_id
        WHERE a.student_id = ${studentId}
        ORDER BY a.created_at DESC
        LIMIT 200
      `;
      return c.json({ assignments: rows.map((r) => ({ ...formatAssignment(r), studentName: r.student_name })) });
    }

    if (!isAdmin && !user) return c.json({ error: 'Нет доступа' }, 403);
    const rows = isAdmin
      ? await sql`
          SELECT a.*, h.title AS homework_title, h.grading_mode, h.allow_attachments, u.full_name AS student_name
          FROM assignments a
          JOIN homework h ON h.id = a.homework_id
          JOIN users u ON u.id = a.student_id
          ORDER BY a.created_at DESC
          LIMIT 200
        `
      : await sql`
          SELECT a.*, h.title AS homework_title, h.grading_mode, h.allow_attachments, u.full_name AS student_name
          FROM assignments a
          JOIN teacher_students ts ON ts.student_id = a.student_id AND ts.teacher_id = ${user!.id}
          JOIN homework h ON h.id = a.homework_id
          JOIN users u ON u.id = a.student_id
          ORDER BY a.created_at DESC
          LIMIT 200
        `;
    return c.json({ assignments: rows.map((r) => ({ ...formatAssignment(r), studentName: r.student_name })) });
  });

  app.post('/api/teacher/assignments', requireRole('teacher', 'admin'), async (c) => {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    const user = c.get('user');
    const isAdminSecret = Boolean(c.get('isAdminSecret'));
    const studentId = typeof body.studentId === 'string' ? body.studentId.trim() : '';
    const homeworkId = typeof body.homeworkId === 'string' ? body.homeworkId.trim() : '';
    if (!studentId || !homeworkId) {
      return c.json({ error: 'Укажите studentId и homeworkId' }, 400);
    }

    const allowed = await canAccessStudent(sql, user, studentId, { isAdminSecret });
    if (!allowed) return c.json({ error: 'Нет доступа к этому ученику' }, 403);

    const [studentRows, hwRows] = await Promise.all([
      sql`SELECT id FROM users WHERE id = ${studentId} AND role = 'student' LIMIT 1`,
      sql`SELECT id, title, grading_mode, allow_attachments FROM homework WHERE id = ${homeworkId} LIMIT 1`,
    ]);
    if (!studentRows.length) return c.json({ error: 'Ученик не найден' }, 404);
    if (!hwRows.length) return c.json({ error: 'Домашнее задание не найдено' }, 404);

    const due = parseOptionalDate(body.dueAt);
    if (!due.ok) return c.json({ error: 'Некорректная дата dueAt' }, 400);

    const maxAttempts = body.maxAttempts === undefined ? 3 : Number(body.maxAttempts);
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 50) {
      return c.json({ error: 'maxAttempts должен быть целым числом от 1 до 50' }, 400);
    }

    const titleOverride = typeof body.titleOverride === 'string' ? body.titleOverride.trim().slice(0, 160) : '';
    const showAnswersAfterReview = body.showAnswersAfterReview !== undefined ? Boolean(body.showAnswersAfterReview) : true;
    const id = randomUUID();

    const rows = await sql`
      INSERT INTO assignments (id, student_id, homework_id, teacher_id, title_override, due_at, max_attempts, status, show_answers_after_review)
      VALUES (${id}, ${studentId}, ${homeworkId}, ${user?.id || null}, ${titleOverride}, ${due.value}::timestamptz, ${maxAttempts}, 'todo', ${showAnswersAfterReview})
      RETURNING *
    `;

    const displayTitle = titleOverride || hwRows[0].title;
    await createNotification({
      sql,
      jobs,
      userId: studentId,
      kind: 'assignment_assigned',
      title: 'Новое задание',
      body: displayTitle,
      link: `/assignment/${id}`,
      payload: { assignmentId: id, homeworkId },
      enqueueTelegram: true,
    });

    await writeAuditLog(sql, {
      actorId: user?.id || null,
      action: 'assignment.create',
      entityType: 'assignment',
      entityId: id,
      meta: { studentId, homeworkId },
    });

    return c.json(
      {
        assignment: formatAssignment({
          ...rows[0],
          homework_title: hwRows[0].title,
          grading_mode: hwRows[0].grading_mode,
          allow_attachments: hwRows[0].allow_attachments,
        }),
      },
      201,
    );
  });

  async function updateAssignmentHandler(c: AppContext) {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);
    const id = String(c.req.param('id') || body.id || '').trim();
    if (!id) return c.json({ error: 'Назначение не найдено' }, 404);

    const existing = await sql`SELECT * FROM assignments WHERE id = ${id} LIMIT 1`;
    if (!existing.length) return c.json({ error: 'Назначение не найдено' }, 404);

    const allowed = await canAccessStudent(sql, c.get('user'), existing[0].student_id, {
      isAdminSecret: Boolean(c.get('isAdminSecret')),
    });
    if (!allowed) return c.json({ error: 'Нет доступа к этому назначению' }, 403);

    const cur = existing[0];
    const titleOverride = body.titleOverride !== undefined ? String(body.titleOverride).trim().slice(0, 160) : cur.title_override;
    const due = body.dueAt !== undefined ? parseOptionalDate(body.dueAt) : { ok: true, value: cur.due_at };
    if (!due.ok) return c.json({ error: 'Некорректная дата dueAt' }, 400);
    const maxAttempts = body.maxAttempts !== undefined ? Number(body.maxAttempts) : cur.max_attempts;
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 50) {
      return c.json({ error: 'maxAttempts должен быть целым числом от 1 до 50' }, 400);
    }
    const status =
      typeof body.status === 'string' &&
      ['todo', 'in_progress', 'submitted', 'reviewed', 'needs_revision', 'revision'].includes(body.status)
        ? body.status
        : cur.status;
    const showAnswersAfterReview =
      body.showAnswersAfterReview !== undefined ? Boolean(body.showAnswersAfterReview) : cur.show_answers_after_review;

    const rows = await sql`
      UPDATE assignments
      SET title_override = ${titleOverride}, due_at = ${due.value}::timestamptz, max_attempts = ${maxAttempts}, status = ${status}, show_answers_after_review = ${showAnswersAfterReview}
      WHERE id = ${id}
      RETURNING *
    `;
    return c.json({ assignment: formatAssignment(rows[0]) });
  }
  app.put('/api/teacher/assignments/:id', requireRole('teacher', 'admin'), updateAssignmentHandler);
  app.put('/api/teacher/assignments', requireRole('teacher', 'admin'), updateAssignmentHandler);

  async function deleteAssignmentHandler(c: AppContext) {
    const body = c.req.param('id') ? null : await readJsonBody(c);
    const id = String(c.req.param('id') || c.req.query('id') || body?.id || '').trim();
    if (!id) return c.json({ error: 'Назначение не найдено' }, 404);

    const existing = await sql`SELECT * FROM assignments WHERE id = ${id} LIMIT 1`;
    if (!existing.length) return c.json({ error: 'Назначение не найдено' }, 404);

    const allowed = await canAccessStudent(sql, c.get('user'), existing[0].student_id, {
      isAdminSecret: Boolean(c.get('isAdminSecret')),
    });
    if (!allowed) return c.json({ error: 'Нет доступа к этому назначению' }, 403);

    const atts = await sql<{ storage_key: string }>`SELECT storage_key FROM submission_attachments WHERE assignment_id = ${id}`;
    await sql`DELETE FROM assignments WHERE id = ${id}`;
    await deleteStorageKeys(storage, atts);
    return c.json({ ok: true });
  }
  app.delete('/api/teacher/assignments/:id', requireRole('teacher', 'admin'), deleteAssignmentHandler);
  app.delete('/api/teacher/assignments', requireRole('teacher', 'admin'), deleteAssignmentHandler);

  // Server-side Drafts
  app.get('/api/assignments/:id/draft', requireUser, async (c) => {
    const user = c.get('user');
    if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
    const assignmentId = c.req.param('id');

    const rows = await sql`SELECT * FROM assignments WHERE id = ${assignmentId} LIMIT 1`;
    if (!rows.length) return c.json({ error: 'Назначение не найдено' }, 404);

    const allowed = await canAccessStudent(sql, user, rows[0].student_id, {
      isAdminSecret: Boolean(c.get('isAdminSecret')),
    });
    if (!allowed) return c.json({ error: 'Нет доступа к черновику' }, 403);

    const draftRows = await sql`
      SELECT payload, updated_at FROM drafts
      WHERE assignment_id = ${assignmentId} AND student_id = ${rows[0].student_id}
      LIMIT 1
    `;
    return c.json({
      draft: draftRows.length
        ? { payload: draftRows[0].payload, updatedAt: draftRows[0].updated_at }
        : { payload: {}, updatedAt: null },
    });
  });

  app.put('/api/assignments/:id/draft', requireUser, async (c) => {
    const user = c.get('user');
    if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
    const assignmentId = c.req.param('id');

    const rows = await sql`SELECT * FROM assignments WHERE id = ${assignmentId} LIMIT 1`;
    if (!rows.length) return c.json({ error: 'Назначение не найдено' }, 404);

    // Strictly only the assigned student can write their own draft
    if (rows[0].student_id !== user.id) {
      return c.json({ error: 'Нет доступа к черновику' }, 403);
    }

    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    const payload =
      body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload) ? body.payload : body;
    const serialized = JSON.stringify(payload);
    if (serialized.length > 200_000) {
      return c.json({ error: 'Черновик слишком большой' }, 400);
    }

    const saved = await sql`
      INSERT INTO drafts (assignment_id, student_id, payload, updated_at)
      VALUES (${assignmentId}, ${user.id}, ${serialized}::jsonb, now())
      ON CONFLICT (assignment_id, student_id)
      DO UPDATE SET payload = EXCLUDED.payload, updated_at = now()
      RETURNING payload, updated_at
    `;

    if (rows[0].status === 'todo') {
      await sql`UPDATE assignments SET status = 'in_progress' WHERE id = ${assignmentId} AND status = 'todo'`;
    }

    return c.json({
      draft: { payload: saved[0].payload, updatedAt: saved[0].updated_at },
    });
  });
}
