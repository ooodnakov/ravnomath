
import type { Hono } from 'hono';
import { homeworkHasOpenQuestions, resolveSubmissionHomework, sanitizeHomework } from '../../lib.ts';
import { readJsonBody } from '../shared/http.ts';
import type { AppDeps, AppEnv } from '../types.ts';
import { canAccessStudent } from './auth.ts';
import { submitAssignmentCore } from './submissions-service.ts';

interface SubmissionAnnotationPayload {
  id: string;
  attachmentId: string;
  authorId: string | null;
  kind: string;
  geometry: unknown;
  commentMd: string;
  color: string;
  createdAt: string | Date;
}

export function registerSubmissionRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, storage, jobs, auth } = deps;
  const { requireUser } = auth;

  app.post('/api/assignments/:id/submit', requireUser, async (c) => {
    const user = c.get('user');
    if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
    const assignmentId = c.req.param('id');

    const body = await readJsonBody(c);
    if (!body || !body.answers || typeof body.answers !== 'object' || Array.isArray(body.answers)) {
      return c.json({ error: 'Некорректные данные' }, 400);
    }

    const rawIdempotencyKey =
      c.req.header('idempotency-key') ||
      c.req.header('x-idempotency-key') ||
      (typeof body.idempotencyKey === 'string' ? body.idempotencyKey : '') ||
      (typeof body.requestId === 'string' ? body.requestId : '');
    const trimmedIdempotencyKey = rawIdempotencyKey.trim();
    if (trimmedIdempotencyKey.length > 200) {
      return c.json({ error: 'Некорректный ключ идемпотентности' }, 400);
    }
    const idempotencyKey = trimmedIdempotencyKey || null;

    const txResult = await submitAssignmentCore({
      sql,
      storage,
      jobs,
      actor: { id: user.id, fullName: user.full_name },
      assignmentId,
      body,
      idempotencyKey,
    });

    if (txResult.error !== undefined) return c.json({ error: txResult.error }, txResult.status);
    const { submission, replayed } = txResult;
    if (replayed) {
      return c.json({ ok: true, submission, idempotent: true }, 200);
    }
    return c.json({ ok: true, submission }, 201);
  });

  app.get('/api/me/submissions', requireUser, async (c) => {
    const user = c.get('user');
    if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
    const rows = await sql`
      SELECT s.id, s.homework_id, s.assignment_id, s.attempt_no, s.status,
             s.auto_score, s.manual_score, s.max_score, s.summary_comment,
             s.homework_snapshot, s.created_at, s.reviewed_at,
             COALESCE(NULLIF(s.homework_snapshot->>'title', ''), h.title) AS homework_title,
             a.title_override, a.show_answers_after_review
      FROM submissions s
      JOIN homework h ON h.id = s.homework_id
      LEFT JOIN assignments a ON a.id = s.assignment_id
      WHERE s.student_id = ${user.id}
      ORDER BY s.created_at DESC
      LIMIT 100
    `;

    return c.json({
      submissions: rows.map((row) => {
        const isReviewed = row.status === 'reviewed';
        const hasFeedback = isReviewed || row.status === 'needs_revision';
        return {
          id: row.id,
          homeworkId: row.homework_id,
          assignmentId: row.assignment_id,
          title: row.title_override || row.homework_title,
          attemptNo: row.attempt_no,
          status: row.status,
          autoScore: isReviewed && row.auto_score !== null ? Number(row.auto_score) : null,
          manualScore: hasFeedback && row.manual_score !== null ? Number(row.manual_score) : null,
          maxScore: row.max_score !== null ? Number(row.max_score) : null,
          summaryComment: hasFeedback ? row.summary_comment || '' : '',
          createdAt: row.created_at,
          reviewedAt: row.reviewed_at,
        };
      }),
    });
  });

  app.get('/api/submissions/:id', requireUser, async (c) => {
    const user = c.get('user');
    if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
    const submissionId = c.req.param('id');

    const rows = await sql`
      SELECT s.*,
             h.title AS homework_title, h.data AS homework_data, h.grading_mode,
             a.title_override, a.show_answers_after_review
      FROM submissions s
      JOIN homework h ON h.id = s.homework_id
      LEFT JOIN assignments a ON a.id = s.assignment_id
      WHERE s.id = ${submissionId}
      LIMIT 1
    `;
    if (!rows.length) return c.json({ error: 'Работа не найдена' }, 404);
    const sub = rows[0];

    const isStaff = user.role === 'teacher' || user.role === 'admin' || Boolean(c.get('isAdminSecret'));
    if (user.role === 'student') {
      if (sub.student_id !== user.id) {
        return c.json({ error: 'Нет доступа к этой работе' }, 403);
      }
    } else if (user.role === 'teacher') {
      if (!sub.student_id) return c.json({ error: 'Нет доступа к этой работе' }, 403);
      const allowed = await canAccessStudent(sql, user, sub.student_id, {
        isAdminSecret: Boolean(c.get('isAdminSecret')),
      });
      if (!allowed) return c.json({ error: 'Нет доступа к этой работе' }, 403);
    }

    const [reviews, attachments] = await Promise.all([
      sql`SELECT * FROM submission_reviews WHERE submission_id = ${submissionId} ORDER BY created_at ASC`,
      sql`
        SELECT * FROM submission_attachments
        WHERE submission_id = ${submissionId}
        ORDER BY question_id ASC, page_order ASC, created_at ASC
      `,
    ]);

    const annotationsByAttachment = new Map<string, SubmissionAnnotationPayload[]>();
    if (attachments.length) {
      const annRows = await sql`
        SELECT aa.*
        FROM attachment_annotations aa
        JOIN submission_attachments sa ON sa.id = aa.attachment_id
        WHERE sa.submission_id = ${submissionId}
        ORDER BY aa.created_at ASC
      `;
      for (const ann of annRows) {
        const list = annotationsByAttachment.get(ann.attachment_id) || [];
        list.push({
          id: ann.id,
          attachmentId: ann.attachment_id,
          authorId: ann.author_id,
          kind: ann.kind,
          geometry: ann.geometry,
          commentMd: ann.comment_md,
          color: ann.color,
          createdAt: ann.created_at,
        });
        annotationsByAttachment.set(ann.attachment_id, list);
      }
    }

    const isReviewed = sub.status === 'reviewed';
    const canSeeFeedback = isStaff || isReviewed || sub.status === 'needs_revision';
    const showAnswersToStudent = isReviewed && sub.show_answers_after_review !== false;
    const canSeeAnswers = isStaff || showAnswersToStudent;

    const hwData = resolveSubmissionHomework(sub.homework_snapshot, sub.homework_data, sub.homework_title);
    const effectiveGradingMode =
      typeof hwData.gradingMode === 'string' && hwData.gradingMode ? hwData.gradingMode : sub.grading_mode;
    const autoGraded =
      isReviewed &&
      reviews.length === 0 &&
      attachments.length === 0 &&
      !homeworkHasOpenQuestions(hwData) &&
      effectiveGradingMode !== 'manual';
    let homeworkPayload: Record<string, unknown>;
    if (isStaff) {
      homeworkPayload = { ...hwData, id: sub.homework_id };
    } else if (canSeeAnswers) {
      homeworkPayload = {
        ...sanitizeHomework(hwData, { includeAnswers: true }),
        id: sub.homework_id,
      };
    } else {
      homeworkPayload = { ...sanitizeHomework(hwData), id: sub.homework_id };
    }

    return c.json({
      submission: {
        id: sub.id,
        homeworkId: sub.homework_id,
        assignmentId: sub.assignment_id,
        studentId: sub.student_id,
        title: sub.title_override || hwData.title || sub.homework_title,
        attemptNo: sub.attempt_no,
        status: sub.status,
        autoGraded,
        answers: sub.answers,
        results: canSeeAnswers ? sub.results : null,
        skipped: sub.skipped || [],
        selfChecks: sub.self_checks || {},
        hintsOpened: sub.hints_opened || [],
        comments: canSeeFeedback ? sub.comments || {} : {},
        autoScore: (isStaff || isReviewed) && sub.auto_score !== null ? Number(sub.auto_score) : null,
        manualScore: canSeeFeedback ? (sub.manual_score !== null ? Number(sub.manual_score) : null) : null,
        maxScore: sub.max_score !== null ? Number(sub.max_score) : null,
        summaryComment: canSeeFeedback ? sub.summary_comment || '' : '',
        createdAt: sub.created_at,
        reviewedAt: sub.reviewed_at,
        answersVisible: canSeeAnswers,
      },
      homework: homeworkPayload,
      reviews: (canSeeFeedback ? reviews : []).map((r) => ({
        id: r.id,
        questionId: r.question_id,
        reviewerId: r.reviewer_id,
        verdict: r.verdict,
        points: Number(r.points),
        maxPoints: Number(r.max_points),
        commentMd: r.comment_md,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      })),
      attachments: attachments.map((att) => ({
        id: att.id,
        questionId: att.question_id,
        originalName: att.original_name,
        mimeType: att.mime_type,
        sizeBytes: att.size_bytes,
        width: att.width,
        height: att.height,
        pageOrder: att.page_order,
        url: storage.signDownloadUrl(att.id),
        annotations: canSeeFeedback ? annotationsByAttachment.get(att.id) || [] : [],
        createdAt: att.created_at,
      })),
    });
  });
}
