import type { Hono } from 'hono';
import {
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
  type ReviewRpcApp,
} from '../../shared/contracts/review.ts';
import { deleteStorageKeys, runInTx } from '../shared/http.ts';
import { createOpenApiSubApp } from '../shared/openapi.ts';
import type { AppDeps, AppEnv, AuthUser, DbRow, SqlClient } from '../types.ts';
import { canAccessStudent, writeAuditLog } from './auth.ts';
import {
  addAttachmentAnnotation,
  finalizeSubmission,
  loadAttachmentContext,
  loadDetailedSubmission,
  upsertSubmissionReview,
} from './review-service.ts';
import { queryReviewQueue, REVIEW_QUEUE_DEFAULT_LIMIT } from './review-queue.ts';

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

export function registerReviewRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, storage, jobs, mailer, logger, chatHub, appUrl, auth } = deps;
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

      const studentId = (query.studentId || '').trim();

      if (studentId) {
        const allowed = await canAccessStudent(sql, user, studentId, { isAdminSecret });
        if (!allowed) {
          return c.json({ error: 'Нет доступа к этому ученику' }, 403);
        }
      }

      if (!isAdmin && !user) {
        return c.json({ error: 'Нет доступа' }, 403);
      }

      const items = await queryReviewQueue(sql, {
        actor: { isAdmin, teacherId: user?.id || null },
        status: query.status,
        studentId,
        topic: query.topic,
        limit: REVIEW_QUEUE_DEFAULT_LIMIT,
      });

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

      const result = await upsertSubmissionReview({
        sql,
        submissionId,
        homeworkData: sub.homework_data,
        questionId: body.questionId,
        verdict: body.verdict,
        points: body.points,
        maxPoints: body.maxPoints,
        commentMd: body.commentMd,
        reviewerId: user?.id || null,
      });
      if (result.error !== undefined) {
        return c.json({ error: result.error }, 400);
      }

      return c.json({ review: result.review }, 200);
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
      const sendToChat = Boolean(body.sendToChat);
      const rawChatNote = typeof body.chatNote === 'string' ? body.chatNote.trim() : undefined;
      if (rawChatNote !== undefined && rawChatNote.length > 4000) {
        return c.json({ error: 'Сообщение для чата не должно превышать 4000 символов' }, 400);
      }

      const result = await finalizeSubmission({
        sql,
        storage,
        jobs,
        mailer,
        appUrl,
        logger: c.get('logger') || logger,
        chatHub,
        submissionId,
        status,
        summaryComment: rawSummary,
        sendToChat,
        chatNote: rawChatNote,
        actorId: user?.id || null,
        actor: user,
        canAccess: (txSql, subRow) => canAccessSubmissionRow(txSql, user, subRow, isAdminSecret),
      });
      if (result.error !== undefined) {
        return c.json({ error: result.error }, result.code);
      }

      return c.json({ submission: result.submission, chatSent: result.chatSent }, 200);
    })
    // -------------------------------------------------------------------------
    // POST /api/attachments/:id/annotations
    // -------------------------------------------------------------------------
    .openapi({ ...createAttachmentAnnotationRoute, middleware: staffOnly }, async (c) => {
      const { id: attachmentId } = c.req.valid('param');
      const body = c.req.valid('json');
      const user = c.get('user');
      const isAdminSecret = Boolean(c.get('isAdminSecret'));

      const attCtx = await loadAttachmentContext({ sql, attachmentId });
      if (attCtx.error !== undefined) {
        return c.json({ error: attCtx.error }, 404);
      }
      const ownerStudentId = attCtx.ownerStudentId;

      const allowed = await canAccessStudent(sql, user, ownerStudentId, { isAdminSecret });
      if (!allowed) {
        return c.json({ error: 'Нет доступа к этому вложению' }, 403);
      }

      const result = await addAttachmentAnnotation({
        sql,
        attachmentId,
        authorId: user?.id || null,
        kind: body.kind,
        geometry: body.geometry,
        commentMd: body.commentMd,
        color: body.color,
      });
      if (result.error !== undefined) {
        return c.json({ error: result.error }, 400);
      }

      return c.json({ annotation: result.annotation }, 201);
    })
    // -------------------------------------------------------------------------
    // DELETE /api/attachments/:id/annotations/:annId
    // -------------------------------------------------------------------------
    .openapi({ ...deleteAttachmentAnnotationRoute, middleware: staffOnly }, async (c) => {
      const { id: attachmentId, annId } = c.req.valid('param');
      const user = c.get('user');
      const isAdminSecret = Boolean(c.get('isAdminSecret'));

      const attCtx = await loadAttachmentContext({ sql, attachmentId });
      if (attCtx.error !== undefined) {
        return c.json({ error: attCtx.error }, 404);
      }
      const ownerStudentId = attCtx.ownerStudentId;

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
