import { randomUUID } from 'node:crypto';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import {
  resolveSubmissionHomework,
  shouldAutoFinalizeSubmission,
  type HomeworkLike,
  type QuestionResult,
} from '../../lib.ts';
import { runInTx } from '../shared/http.ts';
import type { DbRow, JobQueue, SqlClient, StorageProvider } from '../types.ts';
import { createNotification } from './notifications.ts';
import { enqueueSubmissionOcr } from './ocr.ts';
import {
  applyAutoMasteryOutcomes,
  normalizeAttachmentIds,
  prepareSubmissionGrading,
  resolveVerifiedAttachments,
  type SubmissionAttachmentRef,
} from './submission-grading.ts';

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

    const hw = assignment.homework_data as HomeworkLike;
    const gradingMode = typeof assignment.grading_mode === 'string' ? assignment.grading_mode : null;
    const rawAttachmentIds = normalizeAttachmentIds(body.attachmentIds);
    let verifiedAttachments: SubmissionAttachmentRef[] = [];
    if (rawAttachmentIds.length) {
      const existingAtts = await txSql<{ id: string; question_id: string }>`
        SELECT id, question_id FROM submission_attachments
        WHERE assignment_id = ${assignmentId}
          AND uploader_id = ${actor.id}
          AND submission_id IS NULL
      `;
      verifiedAttachments = resolveVerifiedAttachments(rawAttachmentIds, existingAtts);
    }

    const grading = prepareSubmissionGrading({
      hw,
      body,
      verifiedAttachments,
      homeworkTitle: typeof assignment.homework_title === 'string' ? assignment.homework_title : '',
      gradingMode,
    });
    if (grading.error !== undefined) return { error: grading.error, status: grading.status };
    const {
      questions,
      hintsOpened,
      selfChecks,
      graded,
      autoScore,
      maxScore,
      autoFinalized,
      status,
      manualScore,
      hwSnapshot,
    } = grading.prepared;

    const submissionId = randomUUID();
    const attemptNo = Math.max(attemptsUsed, maxAttempt) + 1;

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

    await applyAutoMasteryOutcomes({
      sql: txSql,
      studentId: actor.id,
      questions,
      results: graded.results,
      selfChecks,
    });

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
