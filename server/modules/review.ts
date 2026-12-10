import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import { flattenQuestions, resolveSubmissionHomework, type HomeworkLike } from '../../lib.ts';
import {
  toIso,
  toIsoOrNull,
  type AssertSatisfies,
  type ExtractHonoSchema,
} from '../../shared/contracts/common.ts';
import {
  createAttachmentAnnotationRoute,
  deleteAttachmentAnnotationRoute,
  deleteSubmissionRoute,
  finalizeSubmissionRoute,
  getReviewQueueRoute,
  getSubmissionDetailRoute,
  upsertSubmissionReviewRoute,
  type AnnotationGeometry,
  type AttachmentAnnotation,
  type DetailedSubmission,
  type OcrRunStatus,
  type ReviewQueueItem,
  type ReviewRpcApp,
  type ReviewVerdict,
  type SubmissionReview,
  type SubmissionStatus,
} from '../../shared/contracts/review.ts';
import { deleteStorageKeys, runInTx } from '../shared/http.ts';
import { createOpenApiSubApp } from '../shared/openapi.ts';
import type { AppDeps, AppEnv, AuthUser, DbRow, SqlClient, StorageProvider } from '../types.ts';
import { canAccessStudent, writeAuditLog } from './auth.ts';
import { updateTopicMastery, type MasteryOutcome } from './mastery.ts';
import { formatAttachment } from './media.ts';
import { createNotification } from './notifications.ts';
import { loadLatestSubmissionOcr, loadOcrWorkerHeartbeat } from './ocr.ts';

const NO_TOPIC = 'Без темы';
const VALID_VERDICTS = new Set<ReviewVerdict>(['correct', 'partial', 'incorrect', 'revision']);
const HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;

export type FormattedReview = SubmissionReview;
export type FormattedAnnotation = AttachmentAnnotation;

interface PinGeometry {
  x: number;
  y: number;
}

interface RectGeometry {
  x: number;
  y: number;
  w: number;
  h: number;
}

type ValidatedAnnotationGeometry = PinGeometry | RectGeometry;

type ValidateGeometryResult =
  | { error: string; geometry?: undefined }
  | { error?: undefined; geometry: ValidatedAnnotationGeometry };

interface LoadedDetailedSubmission {
  raw: DbRow;
  submission: DetailedSubmission;
}

type FinalizeTxResult =
  | { error: string; status: 403 | 404 }
  | {
      error?: undefined;
      sub: DbRow;
      hwTitle: string;
      manualScore: number;
      maxScore: number;
      shouldNotify: boolean;
    };

function normalizeSubmissionStatus(raw: unknown): SubmissionStatus {
  if (raw === 'in_review' || raw === 'needs_revision' || raw === 'reviewed') return raw;
  return 'submitted';
}

function normalizeReviewVerdict(raw: unknown): ReviewVerdict {
  if (raw === 'correct' || raw === 'partial' || raw === 'revision') return raw;
  return 'incorrect';
}

function normalizeOcrStatus(raw: unknown): OcrRunStatus | null {
  if (raw === 'queued' || raw === 'processing' || raw === 'done' || raw === 'failed') return raw;
  return null;
}

function normalizeGeometry(raw: unknown): AnnotationGeometry {
  const geo = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const x = Number(geo.x ?? 0);
  const y = Number(geo.y ?? 0);
  const out: AnnotationGeometry = {
    x: Number.isFinite(x) ? x : 0,
    y: Number.isFinite(y) ? y : 0,
  };
  if (geo.w !== undefined && Number.isFinite(Number(geo.w))) out.w = Number(geo.w);
  if (geo.h !== undefined && Number.isFinite(Number(geo.h))) out.h = Number(geo.h);
  return out;
}

function extractTopics(homeworkData: HomeworkLike | null | undefined): string[] {
  const questions = flattenQuestions(homeworkData);
  const seen = new Set<string>();
  for (const q of questions) {
    const label = typeof q?.topic === 'string' && q.topic.trim() ? q.topic.trim() : NO_TOPIC;
    seen.add(label);
  }
  return [...seen];
}

function formatReview(row: DbRow): SubmissionReview {
  return {
    id: String(row.id),
    submissionId: String(row.submission_id),
    questionId: String(row.question_id),
    reviewerId: row.reviewer_id ? String(row.reviewer_id) : null,
    verdict: normalizeReviewVerdict(row.verdict),
    points: Number(row.points),
    maxPoints: Number(row.max_points),
    commentMd: typeof row.comment_md === 'string' ? row.comment_md : '',
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function formatAnnotation(row: DbRow): AttachmentAnnotation {
  return {
    id: String(row.id),
    attachmentId: String(row.attachment_id),
    authorId: row.author_id ? String(row.author_id) : null,
    kind: row.kind === 'rect' ? 'rect' : 'pin',
    geometry: normalizeGeometry(row.geometry),
    commentMd: typeof row.comment_md === 'string' ? row.comment_md : '',
    color: typeof row.color === 'string' && row.color ? row.color : '#1f4fd8',
    createdAt: toIso(row.created_at),
  };
}

async function canAccessSubmissionRow(
  sql: SqlClient,
  user: AuthUser | null | undefined,
  subRow: DbRow | null | undefined,
  isAdminSecret: boolean,
): Promise<boolean> {
  if (isAdminSecret || user?.role === 'admin') return true;
  if (!user || !subRow?.student_id) return false;
  return canAccessStudent(sql, user, subRow.student_id, { isAdminSecret });
}

async function loadDetailedSubmission({
  sql,
  storage,
  submissionId,
}: {
  sql: SqlClient;
  storage: StorageProvider;
  submissionId: string;
}): Promise<LoadedDetailedSubmission | null> {
  const rows = await sql`
    SELECT s.*,
           h.title AS homework_title, h.data AS homework_data,
           a.title_override,
           u.full_name AS student_name, u.email AS student_email,
           u.grammatical_gender AS student_grammatical_gender, u.grade AS student_grade
    FROM submissions s
    JOIN homework h ON h.id = s.homework_id
    LEFT JOIN assignments a ON a.id = s.assignment_id
    LEFT JOIN users u ON u.id = s.student_id
    WHERE s.id = ${submissionId}
    LIMIT 1
  `;
  if (!rows.length) return null;
  const sub = rows[0];

  const [reviewRows, attRows, annRows, prevRows, ocrRun, ocrHeartbeat] = await Promise.all([
    sql`
      SELECT * FROM submission_reviews
      WHERE submission_id = ${submissionId}
      ORDER BY created_at ASC
    `,
    sql`
      SELECT * FROM submission_attachments
      WHERE submission_id = ${submissionId}
      ORDER BY question_id ASC, page_order ASC, created_at ASC
    `,
    sql`
      SELECT aa.*
      FROM attachment_annotations aa
      JOIN submission_attachments sa ON sa.id = aa.attachment_id
      WHERE sa.submission_id = ${submissionId}
      ORDER BY aa.created_at ASC
    `,
    sub.assignment_id && sub.student_id
      ? sql`
          SELECT id, attempt_no, status, auto_score, manual_score, max_score, created_at, reviewed_at
          FROM submissions
          WHERE assignment_id = ${sub.assignment_id}
            AND student_id = ${sub.student_id}
            AND id <> ${submissionId}
          ORDER BY attempt_no DESC, created_at DESC
        `
      : Promise.resolve<DbRow[]>([]),
    loadLatestSubmissionOcr(sql, submissionId),
    loadOcrWorkerHeartbeat(sql),
  ]);

  const annotationsByAttachment = new Map<string, AttachmentAnnotation[]>();
  for (const ann of annRows) {
    const list = annotationsByAttachment.get(ann.attachment_id) || [];
    list.push(formatAnnotation(ann));
    annotationsByAttachment.set(ann.attachment_id, list);
  }

  const effectiveHomework = resolveSubmissionHomework(sub.homework_snapshot, sub.homework_data, sub.homework_title);
  const questions = flattenQuestions(effectiveHomework);

  return {
    raw: sub,
    submission: {
      id: String(sub.id),
      assignmentId: sub.assignment_id ? String(sub.assignment_id) : null,
      homeworkId: String(sub.homework_id),
      homeworkTitle: String(sub.title_override || effectiveHomework.title || sub.homework_title || ''),
      studentId: sub.student_id ? String(sub.student_id) : null,
      studentName: typeof sub.student_name === 'string' ? sub.student_name : '',
      studentEmail: typeof sub.student_email === 'string' ? sub.student_email : '',
      studentGrammaticalGender:
        typeof sub.student_grammatical_gender === 'string' && sub.student_grammatical_gender
          ? sub.student_grammatical_gender
          : 'neutral',
      studentGrade: typeof sub.student_grade === 'string' ? sub.student_grade : '',
      student: sub.student_id
        ? {
            id: String(sub.student_id),
            fullName: typeof sub.student_name === 'string' ? sub.student_name : '',
            email: typeof sub.student_email === 'string' ? sub.student_email : '',
            grammaticalGender:
              typeof sub.student_grammatical_gender === 'string' && sub.student_grammatical_gender
                ? sub.student_grammatical_gender
                : 'neutral',
            grade: typeof sub.student_grade === 'string' ? sub.student_grade : '',
          }
        : null,
      attemptNo: Number(sub.attempt_no || 1),
      status: normalizeSubmissionStatus(sub.status),
      answers: sub.answers && typeof sub.answers === 'object' ? (sub.answers as Record<string, unknown>) : {},
      results: sub.results && typeof sub.results === 'object' ? (sub.results as Record<string, unknown>) : {},
      skipped: Array.isArray(sub.skipped) ? sub.skipped : [],
      selfChecks:
        sub.self_checks && typeof sub.self_checks === 'object' ? (sub.self_checks as Record<string, unknown>) : {},
      hintsOpened: Array.isArray(sub.hints_opened) ? sub.hints_opened : [],
      comments: sub.comments && typeof sub.comments === 'object' ? (sub.comments as Record<string, unknown>) : {},
      autoScore: sub.auto_score !== null && sub.auto_score !== undefined ? Number(sub.auto_score) : null,
      manualScore: sub.manual_score !== null && sub.manual_score !== undefined ? Number(sub.manual_score) : null,
      maxScore: sub.max_score !== null && sub.max_score !== undefined ? Number(sub.max_score) : null,
      summaryComment: typeof sub.summary_comment === 'string' ? sub.summary_comment : '',
      submittedAt: toIso(sub.created_at),
      reviewedAt: toIsoOrNull(sub.reviewed_at),
      questions,
      reviews: reviewRows.map(formatReview),
      attachments: attRows.map((att) => {
        const formatted = formatAttachment(att, storage, annotationsByAttachment.get(att.id) || []);
        return {
          ...formatted,
          createdAt: toIso(formatted.createdAt),
        };
      }),
      ocr: ocrRun
        ? {
            ...ocrRun,
            createdAt: toIso(ocrRun.createdAt),
            startedAt: toIsoOrNull(ocrRun.startedAt),
            completedAt: toIsoOrNull(ocrRun.completedAt),
            updatedAt: toIso(ocrRun.updatedAt),
          }
        : null,
      ocrWorkerOnline: ocrHeartbeat.workerOnline,
      previousAttempts: prevRows.map((p) => ({
        id: String(p.id),
        attemptNo: Number(p.attempt_no || 1),
        status: normalizeSubmissionStatus(p.status),
        autoScore: p.auto_score !== null && p.auto_score !== undefined ? Number(p.auto_score) : null,
        manualScore: p.manual_score !== null && p.manual_score !== undefined ? Number(p.manual_score) : null,
        maxScore: p.max_score !== null && p.max_score !== undefined ? Number(p.max_score) : null,
        submittedAt: toIso(p.created_at),
        reviewedAt: toIsoOrNull(p.reviewed_at),
      })),
    },
  };
}

function validateAnnotationGeometry(kind: 'pin' | 'rect', geometry: unknown): ValidateGeometryResult {
  if (!geometry || typeof geometry !== 'object' || Array.isArray(geometry)) {
    return { error: 'Некорректная геометрия аннотации' };
  }
  const geo = geometry as Record<string, unknown>;
  const x = Number(geo.x);
  const y = Number(geo.y);
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) {
    return { error: 'Координаты x и y должны быть числами от 0 до 1' };
  }

  if (kind === 'pin') {
    return { geometry: { x, y } };
  }

  const w = Number(geo.w);
  const h = Number(geo.h);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || w > 1 || h <= 0 || h > 1) {
    return { error: 'Размеры рамки w и h должны быть числами в пределах (0, 1]' };
  }
  return { geometry: { x, y, w, h } };
}

export function registerReviewRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, storage, jobs, auth } = deps;
  const { requireRole } = auth;
  const staffOnly = requireRole('teacher', 'admin');

  const reviewRouter = createOpenApiSubApp()
    // -------------------------------------------------------------------------
    // GET /api/teacher/review-queue
    // -------------------------------------------------------------------------
    .openapi({ ...getReviewQueueRoute, middleware: staffOnly }, async (c) => {
      const user = c.get('user');
      const isAdminSecret = Boolean(c.get('isAdminSecret'));
      const isAdmin = isAdminSecret || user?.role === 'admin';
      const query = c.req.valid('query');

      const statusParam = (query.status || '').trim();
      const studentId = (query.studentId || '').trim();
      const topicParam = (query.topic || '').trim().toLowerCase();

      if (studentId) {
        const allowed = await canAccessStudent(sql, user, studentId, { isAdminSecret });
        if (!allowed) {
          return c.json({ error: 'Нет доступа к этому ученику' }, 403);
        }
      }

      let statusList: string[] | null = null;
      if (statusParam) {
        const parts = statusParam
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const expanded = new Set<string>();
        for (const p of parts) {
          if (p === 'pending') {
            expanded.add('submitted');
            expanded.add('in_review');
          } else {
            expanded.add(p);
          }
        }
        if (expanded.size > 0) statusList = [...expanded];
      }

      if (!isAdmin && !user) {
        return c.json({ error: 'Нет доступа' }, 403);
      }

      const filterStudent = studentId || null;
      const rows = isAdmin
        ? await sql`
            SELECT s.id, s.assignment_id, s.homework_id, s.student_id, s.attempt_no, s.status,
                   s.auto_score, s.manual_score, s.max_score, s.created_at, s.reviewed_at,
                   COALESCE(NULLIF(s.homework_snapshot->>'title', ''), h.title) AS homework_title,
                   COALESCE(s.homework_snapshot, h.data) AS homework_data,
                   a.title_override,
                   u.full_name AS student_name, u.email AS student_email,
                   u.grammatical_gender AS student_grammatical_gender, u.grade AS student_grade,
                   (SELECT COUNT(*)::int FROM submission_attachments sa WHERE sa.submission_id = s.id) AS attachment_count,
                   (SELECT r.status FROM submission_ocr_runs r WHERE r.submission_id = s.id ORDER BY r.created_at DESC LIMIT 1) AS ocr_status
            FROM submissions s
            JOIN homework h ON h.id = s.homework_id
            LEFT JOIN assignments a ON a.id = s.assignment_id
            LEFT JOIN users u ON u.id = s.student_id
            WHERE (${filterStudent}::text IS NULL OR s.student_id = ${filterStudent})
              AND (${statusList}::text[] IS NULL OR s.status = ANY(${statusList}::text[]))
            ORDER BY
              CASE
                WHEN s.status IN ('submitted', 'in_review') THEN 0
                WHEN s.status = 'needs_revision' THEN 1
                ELSE 2
              END ASC,
              s.created_at DESC
            LIMIT 200
          `
        : await sql`
            SELECT s.id, s.assignment_id, s.homework_id, s.student_id, s.attempt_no, s.status,
                   s.auto_score, s.manual_score, s.max_score, s.created_at, s.reviewed_at,
                   COALESCE(NULLIF(s.homework_snapshot->>'title', ''), h.title) AS homework_title,
                   COALESCE(s.homework_snapshot, h.data) AS homework_data,
                   a.title_override,
                   u.full_name AS student_name, u.email AS student_email,
                   u.grammatical_gender AS student_grammatical_gender, u.grade AS student_grade,
                   (SELECT COUNT(*)::int FROM submission_attachments sa WHERE sa.submission_id = s.id) AS attachment_count,
                   (SELECT r.status FROM submission_ocr_runs r WHERE r.submission_id = s.id ORDER BY r.created_at DESC LIMIT 1) AS ocr_status
            FROM submissions s
            JOIN teacher_students ts ON ts.student_id = s.student_id AND ts.teacher_id = ${user!.id}
            JOIN homework h ON h.id = s.homework_id
            LEFT JOIN assignments a ON a.id = s.assignment_id
            LEFT JOIN users u ON u.id = s.student_id
            WHERE (${filterStudent}::text IS NULL OR s.student_id = ${filterStudent})
              AND (${statusList}::text[] IS NULL OR s.status = ANY(${statusList}::text[]))
            ORDER BY
              CASE
                WHEN s.status IN ('submitted', 'in_review') THEN 0
                WHEN s.status = 'needs_revision' THEN 1
                ELSE 2
              END ASC,
              s.created_at DESC
            LIMIT 200
          `;

      const items: ReviewQueueItem[] = [];
      for (const row of rows) {
        const topics = extractTopics(row.homework_data);
        if (topicParam && !topics.some((t) => t.toLowerCase() === topicParam)) continue;

        items.push({
          id: String(row.id),
          assignmentId: row.assignment_id ? String(row.assignment_id) : null,
          homeworkId: String(row.homework_id),
          homeworkTitle: String(row.title_override || row.homework_title || ''),
          studentId: row.student_id ? String(row.student_id) : null,
          studentName: typeof row.student_name === 'string' ? row.student_name : '',
          studentEmail: typeof row.student_email === 'string' ? row.student_email : '',
          studentGrammaticalGender:
            typeof row.student_grammatical_gender === 'string' && row.student_grammatical_gender
              ? row.student_grammatical_gender
              : 'neutral',
          studentGrade: typeof row.student_grade === 'string' ? row.student_grade : '',
          attemptNo: Number(row.attempt_no || 1),
          status: normalizeSubmissionStatus(row.status),
          autoScore: row.auto_score !== null && row.auto_score !== undefined ? Number(row.auto_score) : null,
          manualScore: row.manual_score !== null && row.manual_score !== undefined ? Number(row.manual_score) : null,
          maxScore: row.max_score !== null && row.max_score !== undefined ? Number(row.max_score) : null,
          attachmentCount: Number(row.attachment_count || 0),
          ocrStatus: normalizeOcrStatus(row.ocr_status),
          submittedAt: toIso(row.created_at),
          reviewedAt: toIsoOrNull(row.reviewed_at),
          topics,
        });
      }

      return c.json({ items }, 200);
    })
    // -------------------------------------------------------------------------
    // GET /api/teacher/submissions/:id
    // -------------------------------------------------------------------------
    .openapi({ ...getSubmissionDetailRoute, middleware: staffOnly }, async (c) => {
      const { id: submissionId } = c.req.valid('param');
      const loaded = await loadDetailedSubmission({ sql, storage, submissionId });
      if (!loaded) {
        return c.json({ error: 'Работа не найдена' }, 404);
      }

      const allowed = await canAccessSubmissionRow(
        sql,
        c.get('user'),
        loaded.raw,
        Boolean(c.get('isAdminSecret')),
      );
      if (!allowed) {
        return c.json({ error: 'Нет доступа к этой работе' }, 403);
      }

      return c.json({ submission: loaded.submission }, 200);
    })
    // -------------------------------------------------------------------------
    // DELETE /api/teacher/submissions/:id
    // -------------------------------------------------------------------------
    .openapi({ ...deleteSubmissionRoute, middleware: staffOnly }, async (c) => {
      const { id } = c.req.valid('param');
      const user = c.get('user');
      const isAdminSecret = Boolean(c.get('isAdminSecret'));
      const isAdmin = isAdminSecret || user?.role === 'admin';

      const subRows = await sql`
        SELECT id, student_id, assignment_id, homework_id
        FROM submissions
        WHERE id = ${id}
        LIMIT 1
      `;
      if (!subRows.length) {
        return c.json({ error: 'Ответы не найдены' }, 404);
      }
      const sub = subRows[0];

      if (sub.student_id) {
        const allowed = await canAccessStudent(sql, user, sub.student_id, { isAdminSecret });
        if (!allowed) {
          return c.json({ error: 'Нет доступа к этим ответам' }, 403);
        }
      } else if (!isAdmin) {
        return c.json({ error: 'Нет доступа к этим ответам' }, 403);
      }

      const txResult = await runInTx(sql, async (txSql) => {
        const atts = await txSql<{ storage_key: string }>`
          SELECT storage_key FROM submission_attachments WHERE submission_id = ${id}
        `;
        const deleted = await txSql`
          DELETE FROM submissions WHERE id = ${id} RETURNING id
        `;
        if (!deleted.length) {
          return { deleted: false as const, atts: [] as Array<{ storage_key: string }> };
        }
        if (sub.assignment_id) {
          const remaining = await txSql`
            SELECT COUNT(*)::int AS cnt FROM submissions WHERE assignment_id = ${sub.assignment_id}
          `;
          if (Number(remaining[0]?.cnt || 0) === 0) {
            await txSql`UPDATE assignments SET status = 'todo' WHERE id = ${sub.assignment_id}`;
          }
        }
        return { deleted: true as const, atts };
      });

      if (!txResult.deleted) {
        return c.json({ error: 'Ответы не найдены' }, 404);
      }

      await deleteStorageKeys(storage, txResult.atts);

      await writeAuditLog(sql, {
        actorId: user?.id || null,
        action: 'submission.delete',
        entityType: 'submission',
        entityId: id,
        meta: {
          studentId: sub.student_id || null,
          assignmentId: sub.assignment_id || null,
          homeworkId: sub.homework_id,
        },
      });

      return c.json({ ok: true as const, id }, 200);
    })
    // -------------------------------------------------------------------------
    // POST /api/teacher/submissions/:id/review
    // -------------------------------------------------------------------------
    .openapi({ ...upsertSubmissionReviewRoute, middleware: staffOnly }, async (c) => {
      const { id: submissionId } = c.req.valid('param');
      const body = c.req.valid('json');
      const user = c.get('user');
      const isAdminSecret = Boolean(c.get('isAdminSecret'));

      const subRows = await sql`
        SELECT s.*, COALESCE(s.homework_snapshot, h.data) AS homework_data
        FROM submissions s
        JOIN homework h ON h.id = s.homework_id
        WHERE s.id = ${submissionId}
        LIMIT 1
      `;
      if (!subRows.length) {
        return c.json({ error: 'Работа не найдена' }, 404);
      }
      const sub = subRows[0];

      const allowed = await canAccessSubmissionRow(sql, user, sub, isAdminSecret);
      if (!allowed) {
        return c.json({ error: 'Нет доступа к этой работе' }, 403);
      }

      const questionId = body.questionId.trim();
      const questions = flattenQuestions(sub.homework_data);
      const question = questions.find((q) => q.id === questionId);
      if (!questionId || (questions.length > 0 && !question)) {
        return c.json({ error: 'Задание не найдено в этой работе' }, 400);
      }

      const verdict = body.verdict;
      if (!VALID_VERDICTS.has(verdict)) {
        return c.json({ error: 'Некорректный вердикт проверки' }, 400);
      }

      const points = Number(body.points);
      if (!Number.isFinite(points) || points < 0 || points > 1000) {
        return c.json({ error: 'Баллы должны быть неотрицательным числом' }, 400);
      }

      const defaultMaxPoints =
        typeof question?.maxPoints === 'number' && Number.isInteger(question.maxPoints) ? question.maxPoints : 1;
      const maxPoints = body.maxPoints !== undefined ? Number(body.maxPoints) : defaultMaxPoints;
      if (!Number.isFinite(maxPoints) || maxPoints <= 0 || maxPoints > 1000) {
        return c.json({ error: 'Максимум баллов должен быть положительным числом' }, 400);
      }
      if (points > maxPoints) {
        return c.json({ error: 'Баллы не могут превышать максимум за задание' }, 400);
      }

      const commentMd = typeof body.commentMd === 'string' ? body.commentMd.trim() : '';
      if (commentMd.length > 4000) {
        return c.json({ error: 'Комментарий не должен превышать 4000 символов' }, 400);
      }

      const reviewRows = await sql`
        INSERT INTO submission_reviews (
          id, submission_id, reviewer_id, question_id, verdict, points, max_points, comment_md, updated_at
        )
        VALUES (
          ${randomUUID()},
          ${submissionId},
          ${user?.id || null},
          ${questionId},
          ${verdict},
          ${points},
          ${maxPoints},
          ${commentMd},
          now()
        )
        ON CONFLICT (submission_id, question_id)
        DO UPDATE SET
          reviewer_id = EXCLUDED.reviewer_id,
          verdict = EXCLUDED.verdict,
          points = EXCLUDED.points,
          max_points = EXCLUDED.max_points,
          comment_md = EXCLUDED.comment_md,
          updated_at = now()
        RETURNING *
      `;

      if (sub.status === 'submitted') {
        await sql`
          UPDATE submissions
          SET status = 'in_review'
          WHERE id = ${submissionId} AND status = 'submitted'
        `;
      }

      return c.json({ review: formatReview(reviewRows[0]) }, 200);
    })
    // -------------------------------------------------------------------------
    // POST /api/teacher/submissions/:id/finalize
    // -------------------------------------------------------------------------
    .openapi({ ...finalizeSubmissionRoute, middleware: staffOnly }, async (c) => {
      const { id: submissionId } = c.req.valid('param');
      const body = c.req.valid('json');
      const user = c.get('user');
      const isAdminSecret = Boolean(c.get('isAdminSecret'));

      const status = body.status;
      const rawSummary = typeof body.summaryComment === 'string' ? body.summaryComment.trim() : undefined;
      if (rawSummary !== undefined && rawSummary.length > 4000) {
        return c.json({ error: 'Итоговый комментарий не должен превышать 4000 символов' }, 400);
      }

      const finResult = await runInTx<FinalizeTxResult>(sql, async (txSql) => {
        const lockedRows = await txSql`SELECT * FROM submissions WHERE id = ${submissionId} FOR UPDATE`;
        if (!lockedRows.length) return { error: 'Работа не найдена', status: 404 };
        const lockedSub = lockedRows[0];

        const allowed = await canAccessSubmissionRow(txSql, user, lockedSub, isAdminSecret);
        if (!allowed) return { error: 'Нет доступа к этой работе', status: 403 };

        const [hwRows, assignRows, reviewRows] = await Promise.all([
          txSql`SELECT title AS homework_title, data AS homework_data FROM homework WHERE id = ${lockedSub.homework_id} LIMIT 1`,
          lockedSub.assignment_id
            ? txSql`SELECT title_override FROM assignments WHERE id = ${lockedSub.assignment_id} LIMIT 1`
            : Promise.resolve<DbRow[]>([]),
          txSql`SELECT * FROM submission_reviews WHERE submission_id = ${submissionId}`,
        ]);
        const homeworkData = resolveSubmissionHomework(
          lockedSub.homework_snapshot,
          hwRows[0]?.homework_data,
          hwRows[0]?.homework_title,
        );
        const hwTitle: string = assignRows[0]?.title_override || homeworkData.title || hwRows[0]?.homework_title || 'Работа';
        const summaryComment: string = rawSummary !== undefined ? rawSummary : lockedSub.summary_comment || '';
        const reviewByQuestion = new Map<string, DbRow>(reviewRows.map((r) => [r.question_id, r]));

        const questions = flattenQuestions(homeworkData);
        const autoResults: Record<string, unknown> =
          lockedSub.results && typeof lockedSub.results === 'object' ? lockedSub.results : {};
        const skippedSet = new Set<string>(Array.isArray(lockedSub.skipped) ? lockedSub.skipped : []);
        const selfChecks: Record<string, unknown> =
          lockedSub.self_checks && typeof lockedSub.self_checks === 'object' ? lockedSub.self_checks : {};

        // Record manual open-question FSRS mastery at most once per submission,
        // even if the teacher later flips 'reviewed' -> 'needs_revision' -> 'reviewed'.
        const shouldUpdateMastery = status === 'reviewed' && !lockedSub.manual_mastery_recorded_at;
        const shouldNotify =
          lockedSub.status !== status ||
          !lockedSub.reviewed_at ||
          summaryComment !== (lockedSub.summary_comment || '');

        let manualScore = 0;
        let maxScore = 0;
        const manualOutcomes: MasteryOutcome[] = [];
        const autoOutcomes: MasteryOutcome[] = [];

        for (const q of questions) {
          const rev = reviewByQuestion.get(q.id);
          const qMax = rev
            ? Number(rev.max_points)
            : typeof q.maxPoints === 'number' && Number.isInteger(q.maxPoints)
              ? q.maxPoints
              : 1;
          maxScore += qMax;

          const wasAutoGraded = autoResults[q.id] === true || autoResults[q.id] === false;

          if (rev) {
            manualScore += Number(rev.points);
            if (!wasAutoGraded && !skippedSet.has(q.id)) {
              manualOutcomes.push({
                topic: q.topic || NO_TOPIC,
                correct: rev.verdict === 'correct',
                partial: rev.verdict === 'partial',
                selfCheck: selfChecks[q.id] as MasteryOutcome['selfCheck'],
              });
            }
          } else if (!skippedSet.has(q.id) && wasAutoGraded) {
            if (autoResults[q.id] === true) manualScore += qMax;
            autoOutcomes.push({
              topic: q.topic || NO_TOPIC,
              correct: autoResults[q.id] === true,
              partial: false,
              selfCheck: selfChecks[q.id] as MasteryOutcome['selfCheck'],
            });
          }
        }

        manualScore = Math.round(manualScore * 100) / 100;
        maxScore = Math.round(maxScore * 100) / 100;

        await txSql`
          UPDATE submissions
          SET status = ${status},
              manual_score = ${manualScore},
              max_score = ${maxScore},
              summary_comment = ${summaryComment},
              manual_mastery_recorded_at = COALESCE(
                manual_mastery_recorded_at,
                CASE WHEN ${status === 'reviewed'} THEN now() ELSE NULL END
              ),
              reviewed_at = now()
          WHERE id = ${submissionId}
        `;

        if (lockedSub.assignment_id) {
          const newerRows = await txSql`
            SELECT 1 FROM submissions
            WHERE assignment_id = ${lockedSub.assignment_id}
              AND student_id = ${lockedSub.student_id}
              AND id <> ${submissionId}
              AND (
                attempt_no > ${lockedSub.attempt_no}
                OR (attempt_no = ${lockedSub.attempt_no} AND created_at > ${lockedSub.created_at}::timestamptz)
              )
            LIMIT 1
          `;
          if (!newerRows.length) {
            const planItemStatus = status === 'reviewed' ? 'done' : 'needs_revision';
            await txSql`UPDATE assignments SET status = ${status} WHERE id = ${lockedSub.assignment_id}`;
            await txSql`UPDATE plan_items SET status = ${planItemStatus} WHERE assignment_id = ${lockedSub.assignment_id}`;
          }
        }

        if (lockedSub.student_id && shouldUpdateMastery) {
          if (manualOutcomes.length > 0) {
            await updateTopicMastery({ sql: txSql, studentId: lockedSub.student_id, outcomes: manualOutcomes });
          } else if (autoOutcomes.length > 0) {
            const existingMastery = await txSql`
              SELECT 1 FROM topic_mastery WHERE user_id = ${lockedSub.student_id} LIMIT 1
            `;
            if (!existingMastery.length) {
              await updateTopicMastery({ sql: txSql, studentId: lockedSub.student_id, outcomes: autoOutcomes });
            }
          }
        }

        return { sub: lockedSub, hwTitle, manualScore, maxScore, shouldNotify };
      });

      if (finResult.error !== undefined) {
        if (finResult.status === 403) return c.json({ error: finResult.error }, 403);
        return c.json({ error: finResult.error }, 404);
      }

      const { sub: finSub, hwTitle, manualScore, maxScore, shouldNotify } = finResult;
      if (finSub.student_id && shouldNotify) {
        const notifKind = status === 'reviewed' ? 'submission_reviewed' : 'submission_needs_revision';
        const notifTitle = status === 'reviewed' ? 'Работа проверена' : 'Работа возвращена на доработку';
        const notifBody =
          status === 'reviewed'
            ? `«${hwTitle}»: ${manualScore} из ${maxScore}`
            : `«${hwTitle}»: есть замечания, исправьте и отправьте снова`;

        await createNotification({
          sql,
          jobs,
          userId: finSub.student_id,
          kind: notifKind,
          title: notifTitle,
          body: notifBody,
          link: `/submission/${submissionId}`,
          payload: {
            submissionId,
            assignmentId: finSub.assignment_id || null,
            status,
            manualScore,
            maxScore,
          },
          enqueueTelegram: true,
        });
      }

      await writeAuditLog(sql, {
        actorId: user?.id || null,
        action: 'submission.finalize',
        entityType: 'submission',
        entityId: submissionId,
        meta: { status, manualScore, maxScore },
      });

      const loaded = await loadDetailedSubmission({ sql, storage, submissionId });
      if (!loaded) return c.json({ error: 'Работа не найдена' }, 404);
      return c.json({ submission: loaded.submission }, 200);
    })
    // -------------------------------------------------------------------------
    // POST /api/attachments/:id/annotations
    // -------------------------------------------------------------------------
    .openapi({ ...createAttachmentAnnotationRoute, middleware: staffOnly }, async (c) => {
      const { id: attachmentId } = c.req.valid('param');
      const body = c.req.valid('json');
      const user = c.get('user');
      const isAdminSecret = Boolean(c.get('isAdminSecret'));

      const attRows = await sql`
        SELECT sa.*,
               a.student_id AS assignment_student_id,
               s.student_id AS submission_student_id
        FROM submission_attachments sa
        LEFT JOIN assignments a ON a.id = sa.assignment_id
        LEFT JOIN submissions s ON s.id = sa.submission_id
        WHERE sa.id = ${attachmentId}
        LIMIT 1
      `;
      if (!attRows.length) {
        return c.json({ error: 'Вложение не найдено' }, 404);
      }
      const att = attRows[0];
      const ownerStudentId = att.submission_student_id || att.assignment_student_id || att.uploader_id;

      const allowed = await canAccessStudent(sql, user, ownerStudentId, { isAdminSecret });
      if (!allowed) {
        return c.json({ error: 'Нет доступа к этому вложению' }, 403);
      }

      const kind = body.kind;
      const geoCheck = validateAnnotationGeometry(kind, body.geometry);
      if (geoCheck.error !== undefined) {
        return c.json({ error: geoCheck.error }, 400);
      }

      const commentMd = typeof body.commentMd === 'string' ? body.commentMd.trim() : '';
      if (commentMd.length > 4000) {
        return c.json({ error: 'Комментарий не должен превышать 4000 символов' }, 400);
      }

      let color = '#1f4fd8';
      if (body.color !== undefined) {
        if (!HEX_COLOR_RE.test(body.color.trim())) {
          return c.json({ error: 'Цвет должен быть в hex-формате, например #1f4fd8' }, 400);
        }
        color = body.color.trim();
      }

      const id = randomUUID();
      const inserted = await sql`
        INSERT INTO attachment_annotations (id, attachment_id, author_id, kind, geometry, comment_md, color)
        VALUES (
          ${id},
          ${attachmentId},
          ${user?.id || null},
          ${kind},
          ${JSON.stringify(geoCheck.geometry)}::jsonb,
          ${commentMd},
          ${color}
        )
        RETURNING *
      `;

      return c.json({ annotation: formatAnnotation(inserted[0]) }, 201);
    })
    // -------------------------------------------------------------------------
    // DELETE /api/attachments/:id/annotations/:annId
    // -------------------------------------------------------------------------
    .openapi({ ...deleteAttachmentAnnotationRoute, middleware: staffOnly }, async (c) => {
      const { id: attachmentId, annId } = c.req.valid('param');
      const user = c.get('user');
      const isAdminSecret = Boolean(c.get('isAdminSecret'));

      const attRows = await sql`
        SELECT sa.*,
               a.student_id AS assignment_student_id,
               s.student_id AS submission_student_id
        FROM submission_attachments sa
        LEFT JOIN assignments a ON a.id = sa.assignment_id
        LEFT JOIN submissions s ON s.id = sa.submission_id
        WHERE sa.id = ${attachmentId}
        LIMIT 1
      `;
      if (!attRows.length) {
        return c.json({ error: 'Вложение не найдено' }, 404);
      }
      const att = attRows[0];
      const ownerStudentId = att.submission_student_id || att.assignment_student_id || att.uploader_id;

      const allowed = await canAccessStudent(sql, user, ownerStudentId, { isAdminSecret });
      if (!allowed) {
        return c.json({ error: 'Нет доступа к этому вложению' }, 403);
      }

      const deleted = await sql`
        DELETE FROM attachment_annotations
        WHERE id = ${annId} AND attachment_id = ${attachmentId}
        RETURNING id
      `;
      if (!deleted.length) {
        return c.json({ error: 'Аннотация не найдена' }, 404);
      }

      return c.json({ ok: true as const }, 200);
    });

  const _verifyReviewContract: AssertSatisfies<
    ExtractHonoSchema<typeof reviewRouter>,
    ExtractHonoSchema<ReviewRpcApp>
  > = true;
  void _verifyReviewContract;

  app.route('/', reviewRouter);
}
