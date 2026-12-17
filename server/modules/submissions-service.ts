import { randomUUID } from 'node:crypto';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import {
  buildHomeworkSnapshot,
  flattenQuestions,
  grade,
  knownHintIds,
  resolveSubmissionHomework,
  shouldAutoFinalizeSubmission,
  type HomeworkData,
  type QuestionResult,
} from '../../lib.ts';
import { runInTx, sanitizeIds, sanitizeSelfChecks } from '../shared/http.ts';
import type { DbRow, JobQueue, SqlClient, StorageProvider } from '../types.ts';
import { updateTopicMastery, type MasteryOutcome } from './mastery.ts';
import { createNotification } from './notifications.ts';
import { enqueueSubmissionOcr } from './ocr.ts';

export type SubmitTxResult =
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

export interface SubmitAssignmentCoreInput {
  sql: SqlClient;
  storage?: StorageProvider | null;
  jobs?: JobQueue | null;
  actor: { id: string; fullName: string };
  assignmentId: string;
  body: Record<string, unknown>;
  idempotencyKey: string | null;
}

export async function submitAssignmentCore({
  sql,
  jobs,
  actor,
  assignmentId,
  body,
  idempotencyKey,
}: SubmitAssignmentCoreInput): Promise<SubmitTxResult> {
  const trimmedIdempotencyKey = typeof idempotencyKey === 'string' ? idempotencyKey.trim() : '';
  if (trimmedIdempotencyKey.length > 200) {
    return { error: 'Некорректный ключ идемпотентности', status: 400 };
  }
  const normalizedIdempotencyKey = trimmedIdempotencyKey || null;
  const idempotencyScope = normalizedIdempotencyKey ? `assignment:${assignmentId}:${actor.id}` : null;

  const txResult = await runInTx<SubmitTxResult>(sql, async (txSql) => {
    const lockedRows = await txSql`
      SELECT * FROM assignments
      WHERE id = ${assignmentId}
        AND archived_at IS NULL
      FOR UPDATE
    `;
    if (!lockedRows.length) return { error: 'Назначение не найдено', status: 404 };
    const lockedAssignment = lockedRows[0];

    if (lockedAssignment.student_id !== actor.id) {
      return { error: 'Нельзя сдать чужое задание', status: 403 };
    }

    if (idempotencyScope && normalizedIdempotencyKey) {
      const existingSubRows = await txSql`
        SELECT s.*, h.title AS homework_title, h.data AS homework_data, h.grading_mode AS hw_grading_mode
        FROM submissions s
        JOIN homework h ON h.id = s.homework_id
        WHERE s.idempotency_scope = ${idempotencyScope}
          AND s.idempotency_key = ${normalizedIdempotencyKey}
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
      WHERE assignment_id = ${assignmentId} AND student_id = ${actor.id}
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
          AND uploader_id = ${actor.id}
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
        ${actor.id},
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
        ${normalizedIdempotencyKey},
        CASE WHEN ${autoFinalized} THEN now() ELSE NULL END,
        CASE WHEN ${autoFinalized} THEN now() ELSE NULL END
      )
      RETURNING id, created_at, reviewed_at
    `;

    if (verifiedAttachments.length > 0) {
      const verifiedAttachmentIds = verifiedAttachments.map((att) => att.id);
      await txSql`
        UPDATE submission_attachments
        SET submission_id = ${submissionId}
        WHERE id = ANY(${verifiedAttachmentIds}::text[])
          AND assignment_id = ${assignmentId}
          AND uploader_id = ${actor.id}
          AND submission_id IS NULL
      `;
    }

    const planItemStatus = autoFinalized ? 'done' : status;
    await txSql`DELETE FROM drafts WHERE assignment_id = ${assignmentId} AND student_id = ${actor.id}`;
    await txSql`UPDATE assignments SET status = ${status} WHERE id = ${assignmentId}`;
    await txSql`UPDATE plan_items SET status = ${planItemStatus} WHERE assignment_id = ${assignmentId}`;

    if (jobs && (!autoFinalized || verifiedAttachments.length > 0)) {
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
      await updateTopicMastery({ sql: txSql, studentId: actor.id, outcomes: masteryOutcomes });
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

  if (txResult.error !== undefined) return txResult;

  const { assignment, submission, autoFinalized, replayed } = txResult;
  if (replayed) return txResult;

  const shouldNotifyTeachers = !autoFinalized || assignment.source_kind !== 'fsrs_practice';
  if (shouldNotifyTeachers) {
    const notifyTeachers = new Set<string>();
    if (assignment.teacher_id) notifyTeachers.add(assignment.teacher_id);
    if (notifyTeachers.size === 0) {
      const linked = await sql<{ teacher_id: string }>`
        SELECT teacher_id FROM teacher_students WHERE student_id = ${actor.id}
      `;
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
      ? `${actor.fullName}: «${title}» — ${submission.autoScore ?? 0} из ${submission.maxScore}`
      : `${actor.fullName}: «${title}» (попытка ${submission.attemptNo})`;
    for (const teacherId of notifyTeachers) {
      await createNotification({
        sql,
        jobs,
        userId: teacherId,
        kind: notifKind,
        title: notifTitle,
        body: notifBody,
        link: `/teacher/submissions/${submission.id}`,
        payload: { submissionId: submission.id, assignmentId, studentId: actor.id, attemptNo: submission.attemptNo },
        enqueueTelegram: !autoFinalized,
      });
    }
  }

  return txResult;
}
