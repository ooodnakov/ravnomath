import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import {
  buildHomeworkSnapshot,
  flattenQuestions,
  grade,
  homeworkHasOpenQuestions,
  knownHintIds,
  resolveSubmissionHomework,
  sanitizeHomework,
  shouldAutoFinalizeSubmission,
  type HomeworkData,
  type QuestionResult,
} from '../../lib.ts';
import { readJsonBody, runInTx, sanitizeIds, sanitizeSelfChecks } from '../shared/http.ts';
import type { AppDeps, AppEnv, DbRow } from '../types.ts';
import { canAccessStudent } from './auth.ts';
import { updateTopicMastery, type MasteryOutcome } from './mastery.ts';
import { createNotification } from './notifications.ts';
import { enqueueSubmissionOcr } from './ocr.ts';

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

type SubmitTxResult =
  | {
      error: string;
      status: ContentfulStatusCode;
    }
  | {
      error?: undefined;
      replayed?: boolean;
      assignment: DbRow;
      autoFinalized: boolean;
      attachedCount: number;
      submission: {
        id: string;
        assignmentId: string;
        homeworkId: string;
        attemptNo: number;
        status: string;
        autoGraded: boolean;
        autoScore: number | null;
        manualScore: number | null;
        maxScore: number;
        answersVisible: boolean;
        results?: Record<string, QuestionResult>;
        createdAt: string | Date;
        reviewedAt: string | Date | null;
      };
    };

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
    const idempotencyScope = idempotencyKey ? `assignment:${assignmentId}:${user.id}` : null;

    const txResult = await runInTx<SubmitTxResult>(sql, async (txSql) => {
      const lockedRows = await txSql`SELECT * FROM assignments WHERE id = ${assignmentId} FOR UPDATE`;
      if (!lockedRows.length) return { error: 'Назначение не найдено', status: 404 };
      const lockedAssignment = lockedRows[0];

      if (lockedAssignment.student_id !== user.id) {
        return { error: 'Нельзя сдать чужое задание', status: 403 };
      }

      if (idempotencyScope && idempotencyKey) {
        const existingSubRows = await txSql`
          SELECT s.*, h.title AS homework_title, h.data AS homework_data, h.grading_mode AS hw_grading_mode
          FROM submissions s
          JOIN homework h ON h.id = s.homework_id
          WHERE s.idempotency_scope = ${idempotencyScope}
            AND s.idempotency_key = ${idempotencyKey}
          LIMIT 1
        `;
        if (existingSubRows.length) {
          const existingSub = existingSubRows[0];
          const existingHw = resolveSubmissionHomework(
            existingSub.homework_snapshot,
            existingSub.homework_data,
            existingSub.homework_title,
          );
          const attCountRows = await txSql<{ cnt: number | string }>`
            SELECT COUNT(*)::int AS cnt FROM submission_attachments WHERE submission_id = ${existingSub.id}
          `;
          const attCount = Number(attCountRows[0]?.cnt || 0);
          const existingAutoFinalized =
            existingSub.status === 'reviewed' &&
            shouldAutoFinalizeSubmission({
              hw: existingHw,
              gradingMode:
                typeof existingHw.gradingMode === 'string'
                  ? existingHw.gradingMode
                  : existingSub.hw_grading_mode,
              attachmentCount: attCount,
            });
          const showAnswersToStudent = existingAutoFinalized && lockedAssignment.show_answers_after_review !== false;
          return {
            replayed: true,
            assignment: { ...lockedAssignment, homework_title: existingHw.title },
            autoFinalized: existingAutoFinalized,
            attachedCount: attCount,
            submission: {
              id: String(existingSub.id),
              assignmentId,
              homeworkId: String(existingSub.homework_id),
              attemptNo: Number(existingSub.attempt_no || 1),
              status: String(existingSub.status),
              autoGraded: existingAutoFinalized,
              autoScore: existingAutoFinalized && existingSub.auto_score !== null ? Number(existingSub.auto_score) : null,
              manualScore: existingAutoFinalized && existingSub.manual_score !== null ? Number(existingSub.manual_score) : null,
              maxScore: Number(existingSub.max_score ?? 0),
              answersVisible: showAnswersToStudent,
              ...(showAnswersToStudent ? { results: existingSub.results as Record<string, QuestionResult> } : {}),
              createdAt: existingSub.created_at,
              reviewedAt: existingSub.reviewed_at,
            },
          };
        }
      }

      const hwRows = await txSql`
        SELECT title AS homework_title, data AS homework_data, grading_mode
        FROM homework WHERE id = ${lockedAssignment.homework_id} LIMIT 1
      `;
      if (!hwRows.length) return { error: 'Задание не найдено', status: 404 };
      const assignment: DbRow = { ...lockedAssignment, ...hwRows[0] };

      const attemptRows = await txSql<{ cnt: number | string; max_attempt: number | string }>`
        SELECT COUNT(*)::int AS cnt, COALESCE(MAX(attempt_no), 0)::int AS max_attempt
        FROM submissions
        WHERE assignment_id = ${assignmentId} AND student_id = ${user.id}
      `;
      const attemptsUsed = Number(attemptRows[0]?.cnt || 0);
      const maxAttempt = Number(attemptRows[0]?.max_attempt || 0);
      if (attemptsUsed >= assignment.max_attempts) {
        return { error: 'Превышено максимальное число попыток', status: 400 };
      }

      const hw = assignment.homework_data as HomeworkData;
      const questions = flattenQuestions(hw);
      const ids = new Set(questions.map((q) => q.id));
      const hintIds = knownHintIds(hw);

      const skipped = sanitizeIds(body.skipped, ids);
      const hintsOpened = sanitizeIds(body.hintsOpened, hintIds);
      const selfChecks = sanitizeSelfChecks(body.selfChecks, ids);

      // Resolve optional draft attachments linked to this submission
      const rawAttachmentIds = Array.isArray(body.attachmentIds)
        ? [...new Set(body.attachmentIds.filter((x): x is string => typeof x === 'string' && Boolean(x.trim())))]
        : [];
      let verifiedAttachments: Array<{ id: string; question_id: string }> = [];
      if (rawAttachmentIds.length) {
        const existingAtts = await txSql<{ id: string; question_id: string }>`
          SELECT id, question_id FROM submission_attachments
          WHERE assignment_id = ${assignmentId}
            AND uploader_id = ${user.id}
            AND submission_id IS NULL
        `;
        const allowedAttMap = new Map(existingAtts.map((a) => [a.id, a]));
        verifiedAttachments = rawAttachmentIds
          .map((attId) => allowedAttMap.get(attId))
          .filter((a): a is { id: string; question_id: string } => Boolean(a));
      }

      // Allow photo-backed submissions to leave individual answer fields blank for OCR/manual review
      const answersForGrading: Record<string, unknown> = { ...(body.answers as Record<string, unknown>) };
      const skipSet = new Set(skipped);
      const hasAnyAttachment = verifiedAttachments.length > 0;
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

      const graded = grade(hw, answersForGrading, skipped, { allowBlank: hasAnyAttachment });
      if (graded.error !== undefined) return { error: graded.error, status: 400 };
      if (graded.skipped.length >= questions.length && !hasAnyAttachment) {
        return { error: 'Ответьте хотя бы на одно задание перед отправкой', status: 400 };
      }

      let autoScore = 0;
      let maxScore = 0;
      for (const q of questions) {
        const qMax = typeof q.maxPoints === 'number' && Number.isInteger(q.maxPoints) ? q.maxPoints : 1;
        maxScore += qMax;
        if (graded.results[q.id] === true) autoScore += qMax;
      }

      const submissionId = randomUUID();
      const attemptNo = Math.max(attemptsUsed, maxAttempt) + 1;
      const autoFinalized = shouldAutoFinalizeSubmission({
        hw,
        gradingMode: typeof assignment.grading_mode === 'string' ? assignment.grading_mode : null,
        attachmentCount: verifiedAttachments.length,
      });
      const status = autoFinalized ? 'reviewed' : 'submitted';
      const manualScore = autoFinalized ? autoScore : null;

      const hwSnapshot = buildHomeworkSnapshot(
        hw,
        typeof assignment.homework_title === 'string' ? assignment.homework_title : '',
        typeof assignment.grading_mode === 'string' ? assignment.grading_mode : null,
      );

      const inserted = await txSql<{ id: string; created_at: string | Date; reviewed_at: string | Date | null }>`
        INSERT INTO submissions (
          id, homework_id, student_id, assignment_id, attempt_no, status,
          answers, results, skipped, self_checks, hints_opened,
          auto_score, manual_score, max_score, homework_snapshot,
          idempotency_scope, idempotency_key, manual_mastery_recorded_at, reviewed_at
        )
        VALUES (
          ${submissionId},
          ${assignment.homework_id},
          ${user.id},
          ${assignmentId},
          ${attemptNo},
          ${status},
          ${JSON.stringify(graded.answers)}::jsonb,
          ${JSON.stringify(graded.results)}::jsonb,
          ${JSON.stringify(graded.skipped)}::jsonb,
          ${JSON.stringify(selfChecks)}::jsonb,
          ${JSON.stringify(hintsOpened)}::jsonb,
          ${autoScore},
          ${manualScore},
          ${maxScore},
          ${JSON.stringify(hwSnapshot)}::jsonb,
          ${idempotencyScope},
          ${idempotencyKey},
          CASE WHEN ${autoFinalized} THEN now() ELSE NULL END,
          CASE WHEN ${autoFinalized} THEN now() ELSE NULL END
        )
        RETURNING id, created_at, reviewed_at
      `;

      for (const att of verifiedAttachments) {
        await txSql`
          UPDATE submission_attachments
          SET submission_id = ${submissionId}
          WHERE id = ${att.id} AND assignment_id = ${assignmentId} AND uploader_id = ${user.id} AND submission_id IS NULL
        `;
      }

      const planItemStatus = autoFinalized ? 'done' : status;
      await txSql`DELETE FROM drafts WHERE assignment_id = ${assignmentId} AND student_id = ${user.id}`;
      await txSql`UPDATE assignments SET status = ${status} WHERE id = ${assignmentId}`;
      await txSql`UPDATE plan_items SET status = ${planItemStatus} WHERE assignment_id = ${assignmentId}`;

      if (!autoFinalized || verifiedAttachments.length > 0) {
        await enqueueSubmissionOcr({ sql: txSql, jobs, submissionId });
      }

      const masteryOutcomes: MasteryOutcome[] = [];
      for (const q of questions) {
        const res = graded.results[q.id];
        if (res === true || res === false) {
          masteryOutcomes.push({ topic: q.topic || 'Без темы', correct: res === true, selfCheck: selfChecks[q.id] });
        }
      }
      if (masteryOutcomes.length) {
        await updateTopicMastery({ sql: txSql, studentId: user.id, outcomes: masteryOutcomes });
      }

      const showAnswersToStudent = autoFinalized && assignment.show_answers_after_review !== false;

      return {
        assignment,
        autoFinalized,
        attachedCount: verifiedAttachments.length,
        submission: {
          id: inserted[0].id,
          assignmentId,
          homeworkId: assignment.homework_id,
          attemptNo,
          status,
          autoGraded: autoFinalized,
          autoScore: autoFinalized ? autoScore : null,
          manualScore: autoFinalized ? autoScore : null,
          maxScore,
          answersVisible: showAnswersToStudent,
          ...(showAnswersToStudent ? { results: graded.results } : {}),
          createdAt: inserted[0].created_at,
          reviewedAt: inserted[0].reviewed_at,
        },
      };
    });

    if (txResult.error !== undefined) return c.json({ error: txResult.error }, txResult.status);

    const { assignment, submission, autoFinalized, replayed } = txResult;
    if (replayed) {
      return c.json({ ok: true, submission, idempotent: true }, 200);
    }
    const shouldNotifyTeachers = !autoFinalized || assignment.source_kind !== 'fsrs_practice';
    if (shouldNotifyTeachers) {
      const notifyTeachers = new Set<string>();
      if (assignment.teacher_id) notifyTeachers.add(assignment.teacher_id);
      if (notifyTeachers.size === 0) {
        const linked = await sql<{ teacher_id: string }>`SELECT teacher_id FROM teacher_students WHERE student_id = ${user.id}`;
        for (const row of linked) notifyTeachers.add(row.teacher_id);
      }
      const title = assignment.title_override || assignment.homework_title;
      const isResubmission = submission.attemptNo > 1;
      const notifKind = autoFinalized
        ? 'test_completed'
        : isResubmission
          ? 'submission_resubmitted'
          : 'submission_created';
      const notifTitle = autoFinalized
        ? 'Тест выполнен'
        : isResubmission
          ? 'Работа отправлена на повторную проверку'
          : 'Новая работа на проверку';
      const notifBody = autoFinalized
        ? `${user.full_name}: «${title}» — ${submission.autoScore ?? 0} из ${submission.maxScore}`
        : `${user.full_name}: «${title}» (попытка ${submission.attemptNo})`;
      for (const teacherId of notifyTeachers) {
        await createNotification({
          sql,
          jobs,
          userId: teacherId,
          kind: notifKind,
          title: notifTitle,
          body: notifBody,
          link: `/teacher/submissions/${submission.id}`,
          payload: { submissionId: submission.id, assignmentId, studentId: user.id, attemptNo: submission.attemptNo },
          enqueueTelegram: !autoFinalized,
        });
      }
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
