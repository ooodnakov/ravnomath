import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import { flattenQuestions, sanitizeHomework, type HomeworkData } from '../../lib.ts';
import {
  createTeacherAssignmentRoute,
  deleteTeacherAssignmentRoute,
  getAssignmentDetailRoute,
  getAssignmentDraftRoute,
  getMyAssignmentsRoute,
  listTeacherAssignmentsRoute,
  saveAssignmentDraftRoute,
  updateTeacherAssignmentRoute,
  type Assignment,
  type AssignmentDraftPayload,
  type AssignmentHomework,
  type AssignmentStatus,
  type AssignmentSubmissionStatus,
  type AssignmentsRpcApp,
} from '../../shared/contracts/assignments.ts';
import {
  toIso,
  toIsoOrNull,
  type AssertSatisfies,
  type ExtractHonoSchema,
} from '../../shared/contracts/common.ts';
import type { GradingMode } from '../../shared/contracts/homework.ts';
import { parseOptionalIsoDate, readJsonBody, runInTx } from '../shared/http.ts';
import { createOpenApiSubApp } from '../shared/openapi.ts';
import type {
  AppContext,
  AppDeps,
  AppEnv,
  AppLogger,
  DbRow,
  JobQueue,
  SqlClient,
  StorageProvider,
} from '../types.ts';
import { canAccessStudent, writeAuditLog } from './auth.ts';
import { deleteStorageKeysWithRetry } from './media.ts';
import { createNotification } from './notifications.ts';

const VALID_ASSIGNMENT_STATUSES = new Set<AssignmentStatus>([
  'todo',
  'in_progress',
  'submitted',
  'reviewed',
  'needs_revision',
  'revision',
]);

const VALID_SUBMISSION_STATUSES = new Set<AssignmentSubmissionStatus>([
  'submitted',
  'in_review',
  'reviewed',
  'needs_revision',
]);

export type FormattedAssignment = Assignment;

type UpdateAssignmentResult =
  | { ok: false; status: 400 | 403 | 404; error: string }
  | { ok: true; assignment: Assignment };

type DeleteResult =
  | { ok: false; status: 403 | 404; error: string }
  | { ok: true };

type CreateAssignmentResult =
  | { ok: false; status: 400 | 403 | 404; error: string }
  | { ok: true; assignment: Assignment; studentName: string };

export interface AssignmentCoreDeps {
  sql: SqlClient;
  storage?: Pick<StorageProvider, 'delete'> | null;
  jobs?: Pick<JobQueue, 'enqueueJob'> | null;
  logger?: Pick<AppLogger, 'warn'> | null;
  actorId?: string | null;
  canAccessStudent: (sql: SqlClient, studentId: string) => Promise<boolean>;
}

export interface CreateAssignmentCoreDeps {
  sql: SqlClient;
  jobs?: JobQueue | null;
  actorId?: string | null;
  canAccessStudent: (sql: SqlClient, studentId: string) => Promise<boolean>;
}

function normalizeAssignmentStatus(raw: unknown): AssignmentStatus {
  return typeof raw === 'string' && VALID_ASSIGNMENT_STATUSES.has(raw as AssignmentStatus)
    ? (raw as AssignmentStatus)
    : 'todo';
}

function normalizeSubmissionStatus(raw: unknown): AssignmentSubmissionStatus {
  return typeof raw === 'string' && VALID_SUBMISSION_STATUSES.has(raw as AssignmentSubmissionStatus)
    ? (raw as AssignmentSubmissionStatus)
    : 'submitted';
}

function normalizeGradingMode(raw: unknown): GradingMode {
  return raw === 'mixed' || raw === 'manual' ? raw : 'auto';
}

function normalizeDraftPayload(raw: unknown): AssignmentDraftPayload {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as AssignmentDraftPayload;
  }
  return {};
}

function formatAssignment(row: DbRow): Assignment {
  return {
    id: String(row.id),
    studentId: String(row.student_id),
    homeworkId: String(row.homework_id),
    teacherId: row.teacher_id ? String(row.teacher_id) : null,
    titleOverride: typeof row.title_override === 'string' ? row.title_override : '',
    title: String(row.title_override || row.homework_title || ''),
    dueAt: toIsoOrNull(row.due_at),
    maxAttempts: Number(row.max_attempts ?? 3),
    status: normalizeAssignmentStatus(row.status),
    showAnswersAfterReview: Boolean(row.show_answers_after_review),
    createdAt: toIso(row.created_at),
    ...(row.grading_mode !== undefined ? { gradingMode: normalizeGradingMode(row.grading_mode) } : {}),
    ...(row.allow_attachments !== undefined ? { allowAttachments: Boolean(row.allow_attachments) } : {}),
    ...(row.attempts_used !== undefined ? { attemptsUsed: Number(row.attempts_used || 0) } : {}),
  };
}

export async function createAssignmentCore(
  deps: CreateAssignmentCoreDeps,
  body: DbRow,
): Promise<CreateAssignmentResult> {
  const { sql } = deps;
  const studentId = typeof body.studentId === 'string' ? body.studentId.trim() : '';
  const homeworkId = typeof body.homeworkId === 'string' ? body.homeworkId.trim() : '';
  if (!studentId || !homeworkId) {
    return { ok: false, status: 400, error: 'Укажите studentId и homeworkId' };
  }

  const allowed = await deps.canAccessStudent(sql, studentId);
  if (!allowed) return { ok: false, status: 403, error: 'Нет доступа к этому ученику' };

  const [studentRows, hwRows] = await Promise.all([
    sql`SELECT id, full_name FROM users WHERE id = ${studentId} AND role = 'student' LIMIT 1`,
    sql`SELECT id, title, grading_mode, allow_attachments FROM homework WHERE id = ${homeworkId} LIMIT 1`,
  ]);
  if (!studentRows.length) return { ok: false, status: 404, error: 'Ученик не найден' };
  if (!hwRows.length) return { ok: false, status: 404, error: 'Домашнее задание не найдено' };

  const due = parseOptionalIsoDate(body.dueAt);
  if (!due.ok) return { ok: false, status: 400, error: 'Некорректная дата dueAt' };

  const maxAttempts = body.maxAttempts === undefined ? 3 : Number(body.maxAttempts);
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 50) {
    return { ok: false, status: 400, error: 'maxAttempts должен быть целым числом от 1 до 50' };
  }

  const titleOverride =
    typeof body.titleOverride === 'string' ? body.titleOverride.trim().slice(0, 160) : '';
  const showAnswersAfterReview =
    body.showAnswersAfterReview !== undefined ? Boolean(body.showAnswersAfterReview) : true;
  const id = randomUUID();

  const rows = await sql`
    INSERT INTO assignments (id, student_id, homework_id, teacher_id, title_override, due_at, max_attempts, status, show_answers_after_review)
    VALUES (${id}, ${studentId}, ${homeworkId}, ${deps.actorId || null}, ${titleOverride}, ${due.value}::timestamptz, ${maxAttempts}, 'todo', ${showAnswersAfterReview})
    RETURNING *
  `;

  const displayTitle = titleOverride || String(hwRows[0].title || '');
  await createNotification({
    sql,
    jobs: deps.jobs ?? null,
    userId: studentId,
    kind: 'assignment_assigned',
    title: 'Новое задание',
    body: displayTitle,
    link: `/assignment/${id}`,
    payload: { assignmentId: id, homeworkId },
    enqueueTelegram: true,
  });

  await writeAuditLog(sql, {
    actorId: deps.actorId || null,
    action: 'assignment.create',
    entityType: 'assignment',
    entityId: id,
    meta: { studentId, homeworkId },
  });

  return {
    ok: true,
    assignment: formatAssignment({
      ...rows[0],
      homework_title: hwRows[0].title,
      grading_mode: hwRows[0].grading_mode,
      allow_attachments: hwRows[0].allow_attachments,
    }),
    studentName: String(studentRows[0].full_name || ''),
  };
}

export async function updateAssignmentCore(
  deps: AssignmentCoreDeps,
  id: string,
  body: DbRow,
): Promise<UpdateAssignmentResult> {
  const { sql } = deps;
  if (!id) return { ok: false, status: 404, error: 'Назначение не найдено' };

  const existing = await sql`SELECT * FROM assignments WHERE id = ${id} AND archived_at IS NULL LIMIT 1`;
  if (!existing.length) return { ok: false, status: 404, error: 'Назначение не найдено' };

  const allowed = await deps.canAccessStudent(sql, String(existing[0].student_id));
  if (!allowed) return { ok: false, status: 403, error: 'Нет доступа к этому назначению' };

  const cur = existing[0];
  const titleOverride =
    body.titleOverride !== undefined
      ? String(body.titleOverride).trim().slice(0, 160)
      : String(cur.title_override ?? '');
  const due = body.dueAt !== undefined ? parseOptionalIsoDate(body.dueAt) : { ok: true, value: toIsoOrNull(cur.due_at) };
  if (!due.ok) return { ok: false, status: 400, error: 'Некорректная дата dueAt' };
  const maxAttempts = body.maxAttempts !== undefined ? Number(body.maxAttempts) : Number(cur.max_attempts ?? 3);
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 50) {
    return { ok: false, status: 400, error: 'maxAttempts должен быть целым числом от 1 до 50' };
  }
  const status =
    typeof body.status === 'string' && VALID_ASSIGNMENT_STATUSES.has(body.status as AssignmentStatus)
      ? (body.status as AssignmentStatus)
      : normalizeAssignmentStatus(cur.status);
  const showAnswersAfterReview =
    body.showAnswersAfterReview !== undefined
      ? Boolean(body.showAnswersAfterReview)
      : Boolean(cur.show_answers_after_review);

  const rows = await sql`
    UPDATE assignments
    SET title_override = ${titleOverride}, due_at = ${due.value}::timestamptz, max_attempts = ${maxAttempts}, status = ${status}, show_answers_after_review = ${showAnswersAfterReview}
    WHERE id = ${id} AND archived_at IS NULL
    RETURNING *
  `;
  if (!rows.length) return { ok: false, status: 404, error: 'Назначение не найдено' };

  await writeAuditLog(sql, {
    actorId: deps.actorId ?? null,
    action: 'assignment.update',
    entityType: 'assignment',
    entityId: id,
    meta: { studentId: String(cur.student_id), status, maxAttempts },
  });

  return { ok: true, assignment: formatAssignment(rows[0]) };
}

export async function deleteAssignmentCore(
  deps: AssignmentCoreDeps,
  id: string,
): Promise<DeleteResult> {
  const { sql, storage, jobs, logger } = deps;
  if (!id) return { ok: false, status: 404, error: 'Назначение не найдено' };

  const txResult = await runInTx(sql, async (txSql) => {
    const existing = await txSql`
      SELECT * FROM assignments WHERE id = ${id} AND archived_at IS NULL FOR UPDATE
    `;
    if (!existing.length) {
      return { ok: false as const, status: 404 as const, error: 'Назначение не найдено' };
    }

    const allowed = await deps.canAccessStudent(txSql, String(existing[0].student_id));
    if (!allowed) {
      return { ok: false as const, status: 403 as const, error: 'Нет доступа к этому назначению' };
    }

    const subRows = await txSql<{ cnt: number | string }>`
      SELECT COUNT(*)::int AS cnt FROM submissions WHERE assignment_id = ${id}
    `;
    const hasSubmissions = Number(subRows[0]?.cnt || 0) > 0;

    if (hasSubmissions) {
      await txSql`
        UPDATE assignments SET archived_at = now() WHERE id = ${id} AND archived_at IS NULL
      `;
      await txSql`DELETE FROM drafts WHERE assignment_id = ${id}`;
      await txSql`DELETE FROM qr_upload_tokens WHERE assignment_id = ${id}`;
      const draftAtts = await txSql<{ storage_key: string }>`
        DELETE FROM submission_attachments
        WHERE assignment_id = ${id} AND submission_id IS NULL
        RETURNING storage_key
      `;
      return {
        ok: true as const,
        action: 'archive' as const,
        studentId: String(existing[0].student_id),
        draftStorageKeys: draftAtts,
      };
    }

    const draftAtts = await txSql<{ storage_key: string }>`
      DELETE FROM submission_attachments
      WHERE assignment_id = ${id} AND submission_id IS NULL
      RETURNING storage_key
    `;
    await txSql`DELETE FROM assignments WHERE id = ${id}`;
    return {
      ok: true as const,
      action: 'delete' as const,
      studentId: String(existing[0].student_id),
      draftStorageKeys: draftAtts,
    };
  });

  if (!txResult.ok) return txResult;

  await deleteStorageKeysWithRetry({ storage, jobs, logger }, txResult.draftStorageKeys, {
    assignmentId: id,
  });

  await writeAuditLog(sql, {
    actorId: deps.actorId ?? null,
    action: txResult.action === 'archive' ? 'assignment.archive' : 'assignment.delete',
    entityType: 'assignment',
    entityId: id,
    meta: { studentId: txResult.studentId },
  });

  return { ok: true };
}

export function registerAssignmentRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, storage, jobs, auth, logger } = deps;
  const { requireUser, requireRole } = auth;
  const staffOnly = requireRole('teacher', 'admin');

  function assignmentCoreDeps(c: AppContext): AssignmentCoreDeps & { jobs: JobQueue } {
    return {
      sql,
      storage,
      jobs,
      logger,
      actorId: c.get('user')?.id || null,
      canAccessStudent: (sqlClient, studentId) =>
        canAccessStudent(sqlClient, c.get('user'), studentId, {
          isAdminSecret: Boolean(c.get('isAdminSecret')),
        }),
    };
  }

  const assignmentsRouter = createOpenApiSubApp()
    .openapi({ ...getMyAssignmentsRoute, middleware: requireUser }, async (c) => {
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
          AND a.archived_at IS NULL
        ORDER BY
          CASE WHEN a.due_at IS NULL THEN 1 ELSE 0 END ASC,
          a.due_at ASC,
          a.created_at DESC
        LIMIT 100
      `;

      return c.json(
        {
          assignments: rows.map((row) => ({
            ...formatAssignment(row),
            questionCount: flattenQuestions(row.homework_data).length,
            description: typeof row.homework_data?.description === 'string' ? row.homework_data.description : '',
            lastSubmissionId: row.last_submission_id ? String(row.last_submission_id) : null,
            lastSubmissionStatus: row.last_submission_status
              ? normalizeSubmissionStatus(row.last_submission_status)
              : null,
            draftUpdatedAt: toIsoOrNull(row.draft_updated_at),
          })),
        },
        200,
      );
    })
    .openapi({ ...getAssignmentDetailRoute, middleware: requireUser }, async (c) => {
      const user = c.get('user');
      if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
      const { id } = c.req.valid('param');
      const rows = await sql`
        SELECT a.*, h.title AS homework_title, h.data AS homework_data, h.grading_mode, h.allow_attachments
        FROM assignments a
        JOIN homework h ON h.id = a.homework_id
        WHERE a.id = ${id}
          AND a.archived_at IS NULL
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
      const homework = (
        isStaff
          ? { ...hwData, id: String(row.homework_id) }
          : { ...sanitizeHomework(hwData), id: String(row.homework_id) }
      ) as AssignmentHomework;

      return c.json(
        {
          assignment: {
            ...formatAssignment(row),
            attemptsUsed: subRows.length,
          },
          homework,
          draft: draftRows.length
            ? {
                payload: normalizeDraftPayload(draftRows[0].payload),
                updatedAt: toIsoOrNull(draftRows[0].updated_at),
              }
            : { payload: {} as AssignmentDraftPayload, updatedAt: null },
          attachments: attRows.map((att) => ({
            id: String(att.id),
            questionId: String(att.question_id),
            originalName: String(att.original_name ?? ''),
            mimeType: String(att.mime_type ?? ''),
            sizeBytes: Number(att.size_bytes ?? 0),
            width: att.width !== null && att.width !== undefined ? Number(att.width) : null,
            height: att.height !== null && att.height !== undefined ? Number(att.height) : null,
            pageOrder: Number(att.page_order ?? 0),
            url: storage.signDownloadUrl(String(att.id)),
            createdAt: toIso(att.created_at),
          })),
          submissions: subRows.map((s) => ({
            id: String(s.id),
            attemptNo: Number(s.attempt_no ?? 1),
            status: normalizeSubmissionStatus(s.status),
            manualScore: s.manual_score !== null && s.manual_score !== undefined ? Number(s.manual_score) : null,
            maxScore: s.max_score !== null && s.max_score !== undefined ? Number(s.max_score) : null,
            createdAt: toIso(s.created_at),
            reviewedAt: toIsoOrNull(s.reviewed_at),
          })),
        },
        200,
      );
    })
    .openapi({ ...listTeacherAssignmentsRoute, middleware: staffOnly }, async (c) => {
      const user = c.get('user');
      const isAdminSecret = Boolean(c.get('isAdminSecret'));
      const isAdmin = isAdminSecret || user?.role === 'admin';
      const query = c.req.valid('query');
      const studentId = (query.studentId || '').trim();

      if (studentId) {
        const allowed = await canAccessStudent(sql, user, studentId, { isAdminSecret });
        if (!allowed) return c.json({ error: 'Нет доступа к этому ученику' }, 403);
        const rows = await sql`
          SELECT a.*, h.title AS homework_title, h.grading_mode, h.allow_attachments, u.full_name AS student_name
          FROM assignments a
          JOIN homework h ON h.id = a.homework_id
          JOIN users u ON u.id = a.student_id
          WHERE a.student_id = ${studentId}
            AND a.archived_at IS NULL
          ORDER BY a.created_at DESC
          LIMIT 200
        `;
        return c.json(
          {
            assignments: rows.map((r) => ({
              ...formatAssignment(r),
              studentName: typeof r.student_name === 'string' ? r.student_name : '',
            })),
          },
          200,
        );
      }

      if (!isAdmin && !user) return c.json({ error: 'Нет доступа' }, 403);
      const rows = isAdmin
        ? await sql`
            SELECT a.*, h.title AS homework_title, h.grading_mode, h.allow_attachments, u.full_name AS student_name
            FROM assignments a
            JOIN homework h ON h.id = a.homework_id
            JOIN users u ON u.id = a.student_id
            WHERE a.archived_at IS NULL
            ORDER BY a.created_at DESC
            LIMIT 200
          `
        : await sql`
            SELECT a.*, h.title AS homework_title, h.grading_mode, h.allow_attachments, u.full_name AS student_name
            FROM assignments a
            JOIN teacher_students ts ON ts.student_id = a.student_id AND ts.teacher_id = ${user!.id}
            JOIN homework h ON h.id = a.homework_id
            JOIN users u ON u.id = a.student_id
            WHERE a.archived_at IS NULL
            ORDER BY a.created_at DESC
            LIMIT 200
          `;
      return c.json(
        {
          assignments: rows.map((r) => ({
            ...formatAssignment(r),
            studentName: typeof r.student_name === 'string' ? r.student_name : '',
          })),
        },
        200,
      );
    })
    .openapi({ ...createTeacherAssignmentRoute, middleware: staffOnly }, async (c) => {
      const body = c.req.valid('json');
      const result = await createAssignmentCore(assignmentCoreDeps(c), body);
      if (!result.ok) {
        if (result.status === 400) return c.json({ error: result.error }, 400);
        if (result.status === 403) return c.json({ error: result.error }, 403);
        return c.json({ error: result.error }, 404);
      }
      return c.json({ assignment: result.assignment }, 201);
    })
    .openapi({ ...updateTeacherAssignmentRoute, middleware: staffOnly }, async (c) => {
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');
      const result = await updateAssignmentCore(assignmentCoreDeps(c), id, body);
      if (!result.ok) {
        if (result.status === 400) return c.json({ error: result.error }, 400);
        if (result.status === 403) return c.json({ error: result.error }, 403);
        return c.json({ error: result.error }, 404);
      }
      return c.json({ assignment: result.assignment }, 200);
    })
    .openapi({ ...deleteTeacherAssignmentRoute, middleware: staffOnly }, async (c) => {
      const { id } = c.req.valid('param');
      const result = await deleteAssignmentCore(assignmentCoreDeps(c), id);
      if (!result.ok) {
        if (result.status === 403) return c.json({ error: result.error }, 403);
        return c.json({ error: result.error }, 404);
      }
      return c.json({ ok: true as const }, 200);
    })
    .openapi({ ...getAssignmentDraftRoute, middleware: requireUser }, async (c) => {
      const user = c.get('user');
      if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
      const { id: assignmentId } = c.req.valid('param');

      const rows = await sql`SELECT * FROM assignments WHERE id = ${assignmentId} AND archived_at IS NULL LIMIT 1`;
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
      return c.json(
        {
          draft: draftRows.length
            ? {
                payload: normalizeDraftPayload(draftRows[0].payload),
                updatedAt: toIsoOrNull(draftRows[0].updated_at),
              }
            : { payload: {} as AssignmentDraftPayload, updatedAt: null },
        },
        200,
      );
    })
    .openapi({ ...saveAssignmentDraftRoute, middleware: requireUser }, async (c) => {
      const user = c.get('user');
      if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
      const { id: assignmentId } = c.req.valid('param');
      const body = c.req.valid('json');

      const rows = await sql`SELECT * FROM assignments WHERE id = ${assignmentId} AND archived_at IS NULL LIMIT 1`;
      if (!rows.length) return c.json({ error: 'Назначение не найдено' }, 404);

      // Strictly only the assigned student can write their own draft
      if (rows[0].student_id !== user.id) {
        return c.json({ error: 'Нет доступа к черновику' }, 403);
      }

      const payload =
        body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload)
          ? (body.payload as AssignmentDraftPayload)
          : body;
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

      return c.json(
        {
          draft: {
            payload: normalizeDraftPayload(saved[0].payload),
            updatedAt: toIsoOrNull(saved[0].updated_at),
          },
        },
        200,
      );
    });

  const _verifyAssignmentsContract: AssertSatisfies<
    ExtractHonoSchema<typeof assignmentsRouter>,
    ExtractHonoSchema<AssignmentsRpcApp>
  > = true;
  void _verifyAssignmentsContract;

  app.route('/', assignmentsRouter);

  // Legacy pathless aliases (kept outside OpenAPI schema for backward compatibility)
  app.put('/api/teacher/assignments', staffOnly, async (c) => {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);
    const id = String(body.id || '').trim();
    const result = await updateAssignmentCore(assignmentCoreDeps(c), id, body);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ assignment: result.assignment });
  });

  app.delete('/api/teacher/assignments', staffOnly, async (c) => {
    const body = await readJsonBody(c);
    const id = String(c.req.query('id') || body?.id || '').trim();
    const result = await deleteAssignmentCore(assignmentCoreDeps(c), id);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ ok: true });
  });
}
