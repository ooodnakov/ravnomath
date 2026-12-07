import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { flattenQuestions, type FlattenedQuestion, type HomeworkLike } from '../../lib.ts';
import { readJsonBody, runInTx } from '../shared/http.ts';
import type { AppDeps, AppEnv, AuthUser, DbRow, SqlClient, StorageProvider } from '../types.ts';
import { canAccessStudent, writeAuditLog } from './auth.ts';
import { updateTopicMastery, type MasteryOutcome } from './mastery.ts';
import { formatAttachment, type FormattedAttachment } from './media.ts';
import { createNotification } from './notifications.ts';
import {
  loadLatestSubmissionOcr,
  loadOcrWorkerHeartbeat,
  type FormattedOcrRun,
} from './ocr.ts';

const NO_TOPIC = 'Без темы';
const VALID_VERDICTS = new Set(['correct', 'partial', 'incorrect', 'revision']);
const VALID_FINAL_STATUSES = new Set(['reviewed', 'needs_revision']);
const HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;

export interface FormattedReview {
  id: string;
  submissionId: string;
  questionId: string;
  reviewerId: string | null;
  verdict: string;
  points: number;
  maxPoints: number;
  commentMd: string;
  createdAt: string | Date;
  updatedAt: string | Date;
}

export interface FormattedAnnotation {
  id: string;
  attachmentId: string;
  authorId: string | null;
  kind: string;
  geometry: unknown;
  commentMd: string;
  color: string;
  createdAt: string | Date;
}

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

type AnnotationGeometry = PinGeometry | RectGeometry;

type ValidateGeometryResult =
  | { error: string; geometry?: undefined }
  | { error?: undefined; geometry: AnnotationGeometry };

interface DetailedSubmissionPayload {
  id: string;
  assignmentId: string | null;
  homeworkId: string;
  homeworkTitle: string;
  studentId: string | null;
  studentName: string;
  studentEmail: string;
  studentGrammaticalGender: string;
  studentGrade: string;
  student: {
    id: string;
    fullName: string;
    email: string;
    grammaticalGender: string;
    grade: string;
  } | null;
  attemptNo: number;
  status: string;
  answers: Record<string, unknown>;
  results: Record<string, unknown>;
  skipped: unknown[];
  selfChecks: Record<string, unknown>;
  hintsOpened: unknown[];
  comments: Record<string, unknown>;
  autoScore: number | null;
  manualScore: number | null;
  maxScore: number | null;
  summaryComment: string;
  submittedAt: string | Date;
  reviewedAt: string | Date | null;
  questions: FlattenedQuestion[];
  reviews: FormattedReview[];
  attachments: FormattedAttachment[];
  ocr: FormattedOcrRun | null;
  ocrWorkerOnline: boolean;
  previousAttempts: Array<{
    id: string;
    attemptNo: number;
    status: string;
    autoScore: number | null;
    manualScore: number | null;
    maxScore: number | null;
    submittedAt: string | Date;
    reviewedAt: string | Date | null;
  }>;
}

interface LoadedDetailedSubmission {
  raw: DbRow;
  submission: DetailedSubmissionPayload;
}

interface ReviewQueueItem {
  id: string;
  assignmentId: string | null;
  homeworkId: string;
  homeworkTitle: string;
  studentId: string | null;
  studentName: string;
  studentEmail: string;
  studentGrammaticalGender: string;
  studentGrade: string;
  attemptNo: number;
  status: string;
  autoScore: number | null;
  manualScore: number | null;
  maxScore: number | null;
  attachmentCount: number;
  ocrStatus: string | null;
  submittedAt: string | Date;
  reviewedAt: string | Date | null;
  topics: string[];
}

type FinalizeTxResult =
  | { error: string; status: ContentfulStatusCode }
  | {
      error?: undefined;
      sub: DbRow;
      hwTitle: string;
      manualScore: number;
      maxScore: number;
      shouldNotify: boolean;
    };

function extractTopics(homeworkData: HomeworkLike | null | undefined): string[] {
  const questions = flattenQuestions(homeworkData);
  const seen = new Set<string>();
  for (const q of questions) {
    const label = typeof q?.topic === 'string' && q.topic.trim() ? q.topic.trim() : NO_TOPIC;
    seen.add(label);
  }
  return [...seen];
}

function formatReview(row: DbRow): FormattedReview {
  return {
    id: row.id,
    submissionId: row.submission_id,
    questionId: row.question_id,
    reviewerId: row.reviewer_id || null,
    verdict: row.verdict,
    points: Number(row.points),
    maxPoints: Number(row.max_points),
    commentMd: row.comment_md || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function formatAnnotation(row: DbRow): FormattedAnnotation {
  return {
    id: row.id,
    attachmentId: row.attachment_id,
    authorId: row.author_id || null,
    kind: row.kind,
    geometry: row.geometry,
    commentMd: row.comment_md || '',
    color: row.color || '#1f4fd8',
    createdAt: row.created_at,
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

  const annotationsByAttachment = new Map<string, FormattedAnnotation[]>();
  for (const ann of annRows) {
    const list = annotationsByAttachment.get(ann.attachment_id) || [];
    list.push(formatAnnotation(ann));
    annotationsByAttachment.set(ann.attachment_id, list);
  }

  const questions = flattenQuestions(sub.homework_data);

  return {
    raw: sub,
    submission: {
      id: sub.id,
      assignmentId: sub.assignment_id || null,
      homeworkId: sub.homework_id,
      homeworkTitle: sub.title_override || sub.homework_title || '',
      studentId: sub.student_id || null,
      studentName: sub.student_name || '',
      studentEmail: sub.student_email || '',
      studentGrammaticalGender: sub.student_grammatical_gender || 'neutral',
      studentGrade: sub.student_grade || '',
      student: sub.student_id
        ? {
            id: sub.student_id,
            fullName: sub.student_name || '',
            email: sub.student_email || '',
            grammaticalGender: sub.student_grammatical_gender || 'neutral',
            grade: sub.student_grade || '',
          }
        : null,
      attemptNo: Number(sub.attempt_no || 1),
      status: sub.status,
      answers: sub.answers && typeof sub.answers === 'object' ? sub.answers : {},
      results: sub.results && typeof sub.results === 'object' ? sub.results : {},
      skipped: Array.isArray(sub.skipped) ? sub.skipped : [],
      selfChecks: sub.self_checks && typeof sub.self_checks === 'object' ? sub.self_checks : {},
      hintsOpened: Array.isArray(sub.hints_opened) ? sub.hints_opened : [],
      comments: sub.comments && typeof sub.comments === 'object' ? sub.comments : {},
      autoScore: sub.auto_score !== null && sub.auto_score !== undefined ? Number(sub.auto_score) : null,
      manualScore: sub.manual_score !== null && sub.manual_score !== undefined ? Number(sub.manual_score) : null,
      maxScore: sub.max_score !== null && sub.max_score !== undefined ? Number(sub.max_score) : null,
      summaryComment: sub.summary_comment || '',
      submittedAt: sub.created_at,
      reviewedAt: sub.reviewed_at || null,
      questions,
      reviews: reviewRows.map(formatReview),
      attachments: attRows.map((att) => formatAttachment(att, storage, annotationsByAttachment.get(att.id) || [])),
      ocr: ocrRun,
      ocrWorkerOnline: ocrHeartbeat.workerOnline,
      previousAttempts: prevRows.map((p) => ({
        id: p.id,
        attemptNo: Number(p.attempt_no || 1),
        status: p.status,
        autoScore: p.auto_score !== null && p.auto_score !== undefined ? Number(p.auto_score) : null,
        manualScore: p.manual_score !== null && p.manual_score !== undefined ? Number(p.manual_score) : null,
        maxScore: p.max_score !== null && p.max_score !== undefined ? Number(p.max_score) : null,
        submittedAt: p.created_at,
        reviewedAt: p.reviewed_at || null,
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

  // ---------------------------------------------------------------------------
  // GET /api/teacher/review-queue
  // ---------------------------------------------------------------------------
  app.get('/api/teacher/review-queue', requireRole('teacher', 'admin'), async (c) => {
    const user = c.get('user');
    const isAdminSecret = Boolean(c.get('isAdminSecret'));
    const isAdmin = isAdminSecret || user?.role === 'admin';

    const statusParam = (c.req.query('status') || '').trim();
    const studentId = (c.req.query('studentId') || '').trim();
    const topicParam = (c.req.query('topic') || '').trim().toLowerCase();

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
                 h.title AS homework_title, h.data AS homework_data,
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
                 h.title AS homework_title, h.data AS homework_data,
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
        id: row.id,
        assignmentId: row.assignment_id || null,
        homeworkId: row.homework_id,
        homeworkTitle: row.title_override || row.homework_title || '',
        studentId: row.student_id || null,
        studentName: row.student_name || '',
        studentEmail: row.student_email || '',
        studentGrammaticalGender: row.student_grammatical_gender || 'neutral',
        studentGrade: row.student_grade || '',
        attemptNo: Number(row.attempt_no || 1),
        status: row.status,
        autoScore: row.auto_score !== null && row.auto_score !== undefined ? Number(row.auto_score) : null,
        manualScore: row.manual_score !== null && row.manual_score !== undefined ? Number(row.manual_score) : null,
        maxScore: row.max_score !== null && row.max_score !== undefined ? Number(row.max_score) : null,
        attachmentCount: Number(row.attachment_count || 0),
        ocrStatus: typeof row.ocr_status === 'string' ? row.ocr_status : null,
        submittedAt: row.created_at,
        reviewedAt: row.reviewed_at || null,
        topics,
      });
    }

    return c.json({ items });
  });

  // ---------------------------------------------------------------------------
  // GET /api/teacher/submissions/:id
  // ---------------------------------------------------------------------------
  app.get('/api/teacher/submissions/:id', requireRole('teacher', 'admin'), async (c) => {
    const submissionId = (c.req.param('id') || '').trim();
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

    return c.json({ submission: loaded.submission });
  });

  // ---------------------------------------------------------------------------
  // POST /api/teacher/submissions/:id/review
  // ---------------------------------------------------------------------------
  app.post('/api/teacher/submissions/:id/review', requireRole('teacher', 'admin'), async (c) => {
    const submissionId = (c.req.param('id') || '').trim();
    const user = c.get('user');
    const isAdminSecret = Boolean(c.get('isAdminSecret'));

    const subRows = await sql`
      SELECT s.*, h.data AS homework_data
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

    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    const questionId = typeof body.questionId === 'string' ? body.questionId.trim() : '';
    const questions = flattenQuestions(sub.homework_data);
    const question = questions.find((q) => q.id === questionId);
    if (!questionId || (questions.length > 0 && !question)) {
      return c.json({ error: 'Задание не найдено в этой работе' }, 400);
    }

    const verdict = typeof body.verdict === 'string' ? body.verdict.trim() : '';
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

    if (body.commentMd !== undefined && typeof body.commentMd !== 'string') {
      return c.json({ error: 'Комментарий должен быть строкой' }, 400);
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

    return c.json({ review: formatReview(reviewRows[0]) });
  });

  // ---------------------------------------------------------------------------
  // POST /api/teacher/submissions/:id/finalize
  // ---------------------------------------------------------------------------
  app.post('/api/teacher/submissions/:id/finalize', requireRole('teacher', 'admin'), async (c) => {
    const submissionId = (c.req.param('id') || '').trim();
    const user = c.get('user');
    const isAdminSecret = Boolean(c.get('isAdminSecret'));

    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    const status = typeof body.status === 'string' ? body.status.trim() : '';
    if (!VALID_FINAL_STATUSES.has(status)) {
      return c.json({ error: 'Статус должен быть reviewed или needs_revision' }, 400);
    }

    if (body.summaryComment !== undefined && typeof body.summaryComment !== 'string') {
      return c.json({ error: 'Итоговый комментарий должен быть строкой' }, 400);
    }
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
      const hwTitle: string = assignRows[0]?.title_override || hwRows[0]?.homework_title || 'Работа';
      const homeworkData = (hwRows[0]?.homework_data || {}) as HomeworkLike;
      const summaryComment: string = rawSummary !== undefined ? rawSummary : lockedSub.summary_comment || '';
      const reviewByQuestion = new Map<string, DbRow>(reviewRows.map((r) => [r.question_id, r]));

      const questions = flattenQuestions(homeworkData);
      const autoResults: Record<string, unknown> =
        lockedSub.results && typeof lockedSub.results === 'object' ? lockedSub.results : {};
      const skippedSet = new Set<string>(Array.isArray(lockedSub.skipped) ? lockedSub.skipped : []);
      const selfChecks: Record<string, unknown> =
        lockedSub.self_checks && typeof lockedSub.self_checks === 'object' ? lockedSub.self_checks : {};

      // Only update open-question FSRS mastery on the first transition to 'reviewed',
      // so finalizing 'needs_revision' never blocks mastery updates on later 'reviewed'.
      const shouldUpdateMastery = status === 'reviewed' && lockedSub.status !== 'reviewed';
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

    if (finResult.error !== undefined) return c.json({ error: finResult.error }, finResult.status);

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
    return c.json({ submission: loaded.submission });
  });

  // ---------------------------------------------------------------------------
  // POST /api/attachments/:id/annotations
  // ---------------------------------------------------------------------------
  app.post('/api/attachments/:id/annotations', requireRole('teacher', 'admin'), async (c) => {
    const attachmentId = (c.req.param('id') || '').trim();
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

    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    const kind: 'pin' | 'rect' | '' = body.kind === 'pin' || body.kind === 'rect' ? body.kind : '';
    if (!kind) {
      return c.json({ error: 'Тип аннотации должен быть pin или rect' }, 400);
    }

    const geoCheck = validateAnnotationGeometry(kind, body.geometry);
    if (geoCheck.error !== undefined) {
      return c.json({ error: geoCheck.error }, 400);
    }

    if (body.commentMd !== undefined && typeof body.commentMd !== 'string') {
      return c.json({ error: 'Комментарий должен быть строкой' }, 400);
    }
    const commentMd = typeof body.commentMd === 'string' ? body.commentMd.trim() : '';
    if (commentMd.length > 4000) {
      return c.json({ error: 'Комментарий не должен превышать 4000 символов' }, 400);
    }

    let color = '#1f4fd8';
    if (body.color !== undefined) {
      if (typeof body.color !== 'string' || !HEX_COLOR_RE.test(body.color.trim())) {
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
  });

  // ---------------------------------------------------------------------------
  // DELETE /api/attachments/:id/annotations/:annId
  // ---------------------------------------------------------------------------
  app.delete('/api/attachments/:id/annotations/:annId', requireRole('teacher', 'admin'), async (c) => {
    const attachmentId = (c.req.param('id') || '').trim();
    const annId = (c.req.param('annId') || '').trim();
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

    return c.json({ ok: true });
  });
}
