import { randomUUID } from 'node:crypto';
import { flattenQuestions, resolveSubmissionHomework, type HomeworkLike } from '../../lib.ts';
import { toIso, toIsoOrNull } from '../../shared/contracts/common.ts';
import type {
  AnnotationGeometry,
  AttachmentAnnotation,
  DetailedSubmission,
  ReviewVerdict,
  SubmissionReview,
  SubmissionStatus,
} from '../../shared/contracts/review.ts';
import { runInTx } from '../shared/http.ts';
import type {
  AppLogger,
  AuthUser,
  DbRow,
  JobQueue,
  Mailer,
  SqlClient,
  StorageProvider,
} from '../types.ts';
import { writeAuditLog } from './auth.ts';
import { sendChatMessageService, type ChatContextRef, type ChatHub } from './chat.ts';
import { updateTopicMastery, type MasteryOutcome } from './mastery.ts';
import { formatAttachment } from './media.ts';
import { createNotification } from './notifications.ts';
import { loadLatestSubmissionOcr, loadOcrWorkerHeartbeat } from './ocr.ts';

const NO_TOPIC = 'Без темы';
const VALID_VERDICTS: Record<string, true> = {
  correct: true,
  partial: true,
  incorrect: true,
  revision: true,
};
const HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;

export type AnnotationKind = 'pin' | 'rect';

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

export interface LoadedDetailedSubmission {
  raw: DbRow;
  submission: DetailedSubmission;
}

type FinalizeTxResult =
  | { error: string; status: 403 | 404 }
  | {
      error?: undefined;
      sub: DbRow;
      hwTitle: string;
      resolvedSummary: string;
      manualScore: number;
      maxScore: number;
      shouldNotify: boolean;
    };

type FinalizeTxSuccess = Extract<FinalizeTxResult, { error?: undefined }>;

type PreparedSubmissionReview = {
  questionId: string;
  verdict: ReviewVerdict;
  points: number;
  maxPoints: number;
  commentMd: string;
};

type PrepareReviewResult =
  | { error: string; prepared?: undefined }
  | { error?: undefined; prepared: PreparedSubmissionReview };

type ApplyReviewTxResult =
  | { error: string; code: 400 | 403 | 404 }
  | {
      error?: undefined;
      finResult?: FinalizeTxSuccess;
      statusAfter: string;
      manualScore: number | null;
      maxScore: number | null;
      reviews: SubmissionReview[];
    };

/**
 * Thrown inside the review transaction so failed checks roll back earlier writes.
 * Caught around runInTx and converted back into the public `{ error, code }` shape.
 */
class ReviewTxAbort extends Error {
  readonly payload: { error: string; code: 400 | 403 | 404 };

  constructor(payload: { error: string; code: 400 | 403 | 404 }) {
    super(payload.error);
    this.name = 'ReviewTxAbort';
    this.payload = payload;
  }
}

function normalizeSubmissionStatus(raw: unknown): SubmissionStatus {
  if (raw === 'in_review' || raw === 'needs_revision' || raw === 'reviewed') return raw;
  return 'submitted';
}

function normalizeReviewVerdict(raw: unknown): ReviewVerdict {
  if (raw === 'correct' || raw === 'partial' || raw === 'revision') return raw;
  return 'incorrect';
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

export function formatReview(row: DbRow): SubmissionReview {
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

export function formatAnnotation(row: DbRow): AttachmentAnnotation {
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

export async function loadDetailedSubmission({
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

export function validateAnnotationGeometry(
  kind: AnnotationKind,
  geometry: unknown,
): ValidateGeometryResult {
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

function prepareSubmissionReview(args: {
  homeworkData: unknown;
  questionId: string;
  verdict: ReviewVerdict;
  points?: number;
  maxPoints?: number;
  commentMd?: string;
}): PrepareReviewResult {
  const questionId = args.questionId.trim();
  const questions = flattenQuestions(args.homeworkData as HomeworkLike | null | undefined);
  const question = questions.find((q) => q.id === questionId);
  if (!questionId || (questions.length > 0 && !question)) {
    return { error: 'Задание не найдено в этой работе' };
  }

  if (!VALID_VERDICTS[args.verdict]) {
    return { error: 'Некорректный вердикт проверки' };
  }

  const defaultMaxPoints =
    typeof question?.maxPoints === 'number' && Number.isInteger(question.maxPoints) ? question.maxPoints : 1;
  const maxPoints = args.maxPoints !== undefined ? Number(args.maxPoints) : defaultMaxPoints;

  let points: number;
  if (args.points === undefined) {
    if (args.verdict === 'correct') {
      points = maxPoints;
    } else if (args.verdict === 'incorrect') {
      points = 0;
    } else {
      return { error: 'Для вердикта partial или revision укажите баллы' };
    }
  } else {
    points = Number(args.points);
  }

  if (!Number.isFinite(points) || points < 0 || points > 1000) {
    return { error: 'Баллы должны быть неотрицательным числом' };
  }
  if (!Number.isFinite(maxPoints) || maxPoints <= 0 || maxPoints > 1000) {
    return { error: 'Максимум баллов должен быть положительным числом' };
  }
  if (points > maxPoints) {
    return { error: 'Баллы не могут превышать максимум за задание' };
  }

  const commentMd = typeof args.commentMd === 'string' ? args.commentMd.trim() : '';
  if (commentMd.length > 4000) {
    return { error: 'Комментарий не должен превышать 4000 символов' };
  }

  return { prepared: { questionId, verdict: args.verdict, points, maxPoints, commentMd } };
}

async function writeSubmissionReview(args: {
  sql: SqlClient;
  submissionId: string;
  prepared: PreparedSubmissionReview;
  reviewerId: string | null;
}): Promise<{ review: SubmissionReview; statusAfter: string }> {
  const { sql, submissionId, prepared, reviewerId } = args;
  const reviewRows = await sql`
    INSERT INTO submission_reviews (
      id, submission_id, reviewer_id, question_id, verdict, points, max_points, comment_md, updated_at
    )
    VALUES (
      ${randomUUID()},
      ${submissionId},
      ${reviewerId},
      ${prepared.questionId},
      ${prepared.verdict},
      ${prepared.points},
      ${prepared.maxPoints},
      ${prepared.commentMd},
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

  const flipped = await sql`
    UPDATE submissions
    SET status = 'in_review'
    WHERE id = ${submissionId} AND status = 'submitted'
    RETURNING status
  `;
  let statusAfter = 'in_review';
  if (!flipped.length) {
    const current = await sql`SELECT status FROM submissions WHERE id = ${submissionId} LIMIT 1`;
    statusAfter = current.length && current[0].status ? String(current[0].status) : 'submitted';
  }

  return { review: formatReview(reviewRows[0]), statusAfter };
}

export async function upsertSubmissionReview(args: {
  sql: SqlClient;
  submissionId: string;
  homeworkData: unknown;
  questionId: string;
  verdict: ReviewVerdict;
  points: number;
  maxPoints?: number;
  commentMd?: string;
  reviewerId: string | null;
}): Promise<
  { error: string; review?: undefined } | { error?: undefined; review: SubmissionReview; statusAfter: string }
> {
  const prepared = prepareSubmissionReview({
    homeworkData: args.homeworkData,
    questionId: args.questionId,
    verdict: args.verdict,
    points: args.points,
    maxPoints: args.maxPoints,
    commentMd: args.commentMd,
  });
  if (prepared.error !== undefined) return { error: prepared.error };
  return writeSubmissionReview({
    sql: args.sql,
    submissionId: args.submissionId,
    prepared: prepared.prepared,
    reviewerId: args.reviewerId,
  });
}

async function finalizeSubmissionTx(
  txSql: SqlClient,
  args: {
    submissionId: string;
    status: 'reviewed' | 'needs_revision';
    summaryComment?: string;
    canAccess: (txSql: SqlClient, subRow: DbRow) => Promise<boolean>;
  },
): Promise<FinalizeTxResult> {
    const { submissionId, status, summaryComment, canAccess } = args;
    const lockedRows = await txSql`SELECT * FROM submissions WHERE id = ${submissionId} FOR UPDATE`;
    if (!lockedRows.length) return { error: 'Работа не найдена', status: 404 };
    const lockedSub = lockedRows[0];

    const allowed = await canAccess(txSql, lockedSub);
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
    const resolvedSummary: string = summaryComment !== undefined ? summaryComment : lockedSub.summary_comment || '';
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
      resolvedSummary !== (lockedSub.summary_comment || '');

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
          summary_comment = ${resolvedSummary},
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

    return { sub: lockedSub, hwTitle, resolvedSummary, manualScore, maxScore, shouldNotify };
}

function buildReviewChatBody(args: {
  status: 'reviewed' | 'needs_revision';
  hwTitle: string;
  manualScore: number;
  maxScore: number;
  summaryComment: string;
  chatNote?: string;
}): string {
  const customNote = typeof args.chatNote === 'string' ? args.chatNote.trim() : '';
  if (customNote) {
    return customNote.slice(0, 4000);
  }
  const header =
    args.status === 'reviewed'
      ? `Проверка работы завершена: «${args.hwTitle}» (${args.manualScore} из ${args.maxScore} б.)`
      : `Работа возвращена на доработку: «${args.hwTitle}»`;
  const summary = args.summaryComment.trim();
  const combined = summary ? `${header}\n\n${summary}` : header;
  return combined.slice(0, 4000);
}

async function finalizeAfterCommit(args: {
  sql: SqlClient;
  storage: StorageProvider;
  jobs?: JobQueue | null;
  mailer?: Mailer | null;
  appUrl?: string;
  logger?: AppLogger | null;
  chatHub?: ChatHub | null;
  submissionId: string;
  status: 'reviewed' | 'needs_revision';
  actorId: string | null;
  actor?: AuthUser | null;
  sendToChat?: boolean;
  chatNote?: string;
  finResult: FinalizeTxSuccess;
}): Promise<
  | { error: string; code: 403 | 404; submission?: undefined }
  | { error?: undefined; submission: DetailedSubmission; manualScore: number; maxScore: number; chatSent: boolean }
> {
  const {
    sql,
    storage,
    jobs = null,
    mailer = null,
    appUrl = '',
    logger = null,
    chatHub = null,
    submissionId,
    status,
    actorId,
    actor = null,
    sendToChat = false,
    chatNote,
    finResult,
  } = args;
  const { sub: finSub, hwTitle, resolvedSummary, manualScore, maxScore, shouldNotify } = finResult;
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

  let chatSent = false;
  if (sendToChat && finSub.student_id) {
    if (!actor) {
      logger?.warn('review.finalize.chat_no_actor', {
        submissionId,
        studentId: String(finSub.student_id),
      });
    } else {
      const submissionUrl = `/submission/${encodeURIComponent(submissionId)}`;
      const contextRef: ChatContextRef = {
        type: 'submission',
        id: submissionId,
        ...(finSub.assignment_id ? { assignmentId: String(finSub.assignment_id) } : {}),
        title: hwTitle,
        status,
        score: manualScore,
        maxScore,
        url: submissionUrl,
      };
      const chatBody = buildReviewChatBody({
        status,
        hwTitle,
        manualScore,
        maxScore,
        summaryComment: resolvedSummary,
        chatNote,
      });

      try {
        const chatResult = await sendChatMessageService(
          { sql, storage, jobs, mailer, appUrl, logger, chatHub },
          {
            user: actor,
            peerId: String(finSub.student_id),
            body: chatBody,
            contextRef,
            source: 'review',
          },
        );
        if (chatResult.ok) {
          chatSent = true;
        } else {
          logger?.warn('review.finalize.chat_rejected', {
            submissionId,
            studentId: String(finSub.student_id),
            status: chatResult.status,
            error: chatResult.error,
          });
        }
      } catch (err) {
        logger?.error('review.finalize.chat_failed', {
          submissionId,
          studentId: String(finSub.student_id),
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  await writeAuditLog(sql, {
    actorId,
    action: 'submission.finalize',
    entityType: 'submission',
    entityId: submissionId,
    meta: { status, manualScore, maxScore, chatSent },
  });

  const loaded = await loadDetailedSubmission({ sql, storage, submissionId });
  if (!loaded) return { error: 'Работа не найдена', code: 404 };
  return { submission: loaded.submission, manualScore, maxScore, chatSent };
}

export async function finalizeSubmission(args: {
  sql: SqlClient;
  storage: StorageProvider;
  jobs?: JobQueue | null;
  mailer?: Mailer | null;
  appUrl?: string;
  logger?: AppLogger | null;
  chatHub?: ChatHub | null;
  submissionId: string;
  status: 'reviewed' | 'needs_revision';
  summaryComment?: string;
  sendToChat?: boolean;
  chatNote?: string;
  actorId: string | null;
  actor?: AuthUser | null;
  canAccess: (txSql: SqlClient, subRow: DbRow) => Promise<boolean>;
}): Promise<
  | { error: string; code: 403 | 404; submission?: undefined }
  | { error?: undefined; submission: DetailedSubmission; manualScore: number; maxScore: number; chatSent: boolean }
> {
  const {
    sql,
    storage,
    jobs = null,
    mailer = null,
    appUrl = '',
    logger = null,
    chatHub = null,
    submissionId,
    status,
    summaryComment,
    sendToChat = false,
    chatNote,
    actorId,
    actor = null,
    canAccess,
  } = args;

  const finResult = await runInTx<FinalizeTxResult>(sql, (txSql) =>
    finalizeSubmissionTx(txSql, { submissionId, status, summaryComment, canAccess }),
  );
  if (finResult.error !== undefined) {
    return { error: finResult.error, code: finResult.status };
  }

  return finalizeAfterCommit({
    sql,
    storage,
    jobs,
    mailer,
    appUrl,
    logger,
    chatHub,
    submissionId,
    status,
    actorId,
    actor,
    sendToChat,
    chatNote,
    finResult,
  });
}

export async function applySubmissionReview(args: {
  sql: SqlClient;
  storage: StorageProvider;
  jobs?: JobQueue | null;
  submissionId: string;
  homeworkData: unknown;
  reviews: {
    questionId: string;
    verdict: ReviewVerdict;
    points?: number;
    maxPoints?: number;
    commentMd?: string;
  }[];
  status?: 'reviewed' | 'needs_revision' | 'in_review';
  summaryComment?: string;
  actorId: string | null;
  canAccess: (txSql: SqlClient, subRow: DbRow) => Promise<boolean>;
}): Promise<
  | {
      error: string;
      code: 400 | 403 | 404;
      submission?: undefined;
      manualScore?: undefined;
      maxScore?: undefined;
      statusAfter?: undefined;
      reviews?: undefined;
    }
  | {
      error?: undefined;
      submission: DetailedSubmission | null;
      manualScore: number | null;
      maxScore: number | null;
      statusAfter: string;
      reviews: SubmissionReview[];
    }
> {
  const {
    sql,
    storage,
    jobs = null,
    submissionId,
    homeworkData,
    reviews,
    status,
    summaryComment,
    actorId,
    canAccess,
  } = args;

  let txResult: ApplyReviewTxResult;
  try {
    txResult = await runInTx<ApplyReviewTxResult>(sql, async (txSql) => {
      const lockedRows = await txSql`SELECT * FROM submissions WHERE id = ${submissionId} FOR UPDATE`;
      if (!lockedRows.length) throw new ReviewTxAbort({ error: 'Работа не найдена', code: 404 });
      const lockedSub = lockedRows[0];

      const allowed = await canAccess(txSql, lockedSub);
      if (!allowed) throw new ReviewTxAbort({ error: 'Нет доступа к этой работе', code: 403 });

      const preparedReviews: PreparedSubmissionReview[] = [];
      for (const input of reviews) {
        const prepared = prepareSubmissionReview({
          homeworkData,
          questionId: input.questionId,
          verdict: input.verdict,
          points: input.points,
          maxPoints: input.maxPoints,
          commentMd: input.commentMd,
        });
        if (prepared.error !== undefined) throw new ReviewTxAbort({ error: prepared.error, code: 400 });
        preparedReviews.push(prepared.prepared);
      }

      let statusAfter: string = normalizeSubmissionStatus(lockedSub.status);
      let manualScore =
        lockedSub.manual_score !== null && lockedSub.manual_score !== undefined ? Number(lockedSub.manual_score) : null;
      let maxScore =
        lockedSub.max_score !== null && lockedSub.max_score !== undefined ? Number(lockedSub.max_score) : null;

      for (const prepared of preparedReviews) {
        const saved = await writeSubmissionReview({
          sql: txSql,
          submissionId,
          prepared,
          reviewerId: actorId,
        });
        statusAfter = saved.statusAfter;
      }

      let finResult: FinalizeTxSuccess | undefined;
      if (status === 'reviewed' || status === 'needs_revision') {
        const finalized = await finalizeSubmissionTx(txSql, {
          submissionId,
          status,
          summaryComment,
          canAccess,
        });
        if (finalized.error !== undefined) {
          throw new ReviewTxAbort({ error: finalized.error, code: finalized.status });
        }
        finResult = finalized;
        statusAfter = status;
        manualScore = finalized.manualScore;
        maxScore = finalized.maxScore;
      } else if (status === 'in_review') {
        await txSql`
          UPDATE submissions
          SET status = 'in_review'
          WHERE id = ${submissionId} AND status <> 'in_review'
        `;
        statusAfter = 'in_review';
      }

      const reviewRows = await txSql`
        SELECT * FROM submission_reviews
        WHERE submission_id = ${submissionId}
        ORDER BY created_at ASC
      `;
      return {
        finResult,
        statusAfter,
        manualScore,
        maxScore,
        reviews: reviewRows.map(formatReview),
      };
    });
  } catch (error) {
    if (error instanceof ReviewTxAbort) {
      return { error: error.payload.error, code: error.payload.code };
    }
    throw error;
  }

  if (txResult.error !== undefined) {
    return { error: txResult.error, code: txResult.code };
  }

  if (txResult.finResult) {
    const finalized = await finalizeAfterCommit({
      sql,
      storage,
      jobs,
      submissionId,
      status: status as 'reviewed' | 'needs_revision',
      actorId,
      finResult: txResult.finResult,
    });
    if (finalized.error !== undefined) {
      return { error: finalized.error, code: finalized.code };
    }
    return {
      submission: finalized.submission,
      manualScore: finalized.manualScore,
      maxScore: finalized.maxScore,
      statusAfter: txResult.statusAfter,
      reviews: finalized.submission.reviews,
    };
  }

  return {
    submission: null,
    manualScore: txResult.manualScore,
    maxScore: txResult.maxScore,
    statusAfter: txResult.statusAfter,
    reviews: txResult.reviews,
  };
}

export async function addAttachmentAnnotation(args: {
  sql: SqlClient;
  attachmentId: string;
  authorId: string | null;
  kind: AnnotationKind;
  geometry: unknown;
  commentMd?: string;
  color?: string;
}): Promise<{ error: string; annotation?: undefined } | { error?: undefined; annotation: AttachmentAnnotation }> {
  const { sql, attachmentId, authorId, kind, geometry } = args;

  const geoCheck = validateAnnotationGeometry(kind, geometry);
  if (geoCheck.error !== undefined) {
    return { error: geoCheck.error };
  }

  const commentMd = typeof args.commentMd === 'string' ? args.commentMd.trim() : '';
  if (commentMd.length > 4000) {
    return { error: 'Комментарий не должен превышать 4000 символов' };
  }

  let color = '#1f4fd8';
  if (args.color !== undefined) {
    if (!HEX_COLOR_RE.test(args.color.trim())) {
      return { error: 'Цвет должен быть в hex-формате, например #1f4fd8' };
    }
    color = args.color.trim();
  }

  const id = randomUUID();
  const inserted = await sql`
    INSERT INTO attachment_annotations (id, attachment_id, author_id, kind, geometry, comment_md, color)
    VALUES (
      ${id},
      ${attachmentId},
      ${authorId},
      ${kind},
      ${JSON.stringify(geoCheck.geometry)}::jsonb,
      ${commentMd},
      ${color}
    )
    RETURNING *
  `;

  return { annotation: formatAnnotation(inserted[0]) };
}

export async function deleteAttachmentAnnotation(args: {
  sql: SqlClient;
  annotationId: string;
  canAccessOwner?: (ownerStudentId: string | null) => Promise<boolean>;
}): Promise<{ error: string; ok?: undefined } | { error?: undefined; ok: true }> {
  const { sql, annotationId, canAccessOwner } = args;

  const annRows = await sql`
    SELECT id, attachment_id
    FROM attachment_annotations
    WHERE id = ${annotationId}
    LIMIT 1
  `;
  if (!annRows.length) return { error: 'Аннотация не найдена' };
  const attachmentId = String(annRows[0].attachment_id);

  const attCtx = await loadAttachmentContext({ sql, attachmentId });
  if (attCtx.error !== undefined) return { error: 'Аннотация не найдена' };
  if (canAccessOwner && !(await canAccessOwner(attCtx.ownerStudentId))) {
    return { error: 'Нет доступа к этому вложению' };
  }

  const deleted = await sql`
    DELETE FROM attachment_annotations
    WHERE id = ${annotationId} AND attachment_id = ${attachmentId}
    RETURNING id
  `;
  if (!deleted.length) return { error: 'Аннотация не найдена' };
  return { ok: true };
}

export async function markSubmissionInReview({
  sql,
  submissionId,
}: {
  sql: SqlClient;
  submissionId: string;
}): Promise<string> {
  await sql`
    UPDATE submissions
    SET status = 'in_review'
    WHERE id = ${submissionId} AND status <> 'in_review'
  `;
  return 'in_review';
}

export async function loadAttachmentContext({
  sql,
  attachmentId,
}: {
  sql: SqlClient;
  attachmentId: string;
}): Promise<
  | { error: string; attachment?: undefined; ownerStudentId?: undefined }
  | { error?: undefined; attachment: DbRow; ownerStudentId: string | null }
> {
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
    return { error: 'Вложение не найдено' };
  }
  const att = attRows[0];
  const ownerStudentId = att.submission_student_id || att.assignment_student_id || att.uploader_id || null;
  return { attachment: att, ownerStudentId };
}
