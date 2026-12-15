import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { resolveSubmissionHomework } from '../lib.ts';
import {
  AttachmentAnnotationSchema,
  DetailedSubmissionSchema,
  SubmissionReviewSchema,
  type DetailedSubmission,
  type ReviewQuestion,
  type ReviewVerdict,
  type SubmissionReview,
} from '../shared/contracts/review.ts';
import type { McpToolContext } from './mcp.ts';
import type { StorageProvider } from './types.ts';
import {
  addAttachmentAnnotation,
  finalizeSubmission,
  loadAttachmentContext,
  loadDetailedSubmission,
  markSubmissionInReview,
  upsertSubmissionReview,
} from './modules/review-service.ts';

const NO_TOPIC = 'Без темы';
const DEFAULT_PHOTO_LIMIT = 4;
const MAX_PHOTO_LIMIT = 8;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const IMAGE_MIME_TYPES: Record<string, true> = {
  'image/jpeg': true,
  'image/png': true,
  'image/webp': true,
};

const STATUS_LABELS: Record<string, string> = {
  submitted: 'отправлена',
  in_review: 'на проверке',
  needs_revision: 'на доработке',
  reviewed: 'проверена',
};

const VERDICT_LABELS: Record<ReviewVerdict, string> = {
  correct: 'верно',
  partial: 'частично',
  incorrect: 'неверно',
  revision: 'на доработку',
};

interface PhotoEntry {
  id: string;
  questionId: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
  imageIncluded: boolean;
  skippedReason: string | null;
}

const URL_ONLY_STORAGE = {
  signUrl: (id: string) => `/api/media/${encodeURIComponent(id)}/file`,
} as unknown as StorageProvider;

async function hasStudentAccess(ctx: McpToolContext, studentId: string | null): Promise<boolean> {
  if (ctx.isAdminActor) return true;
  return ctx.canAccessStudentMcp(studentId);
}

function formatScore(value: number | null): string {
  if (value === null) return '—';
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100);
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 Б';
  if (bytes < 1024) return `${Math.round(bytes)} Б`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} КБ`;
  return `${Math.round((bytes / (1024 * 1024)) * 10) / 10} МБ`;
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function formatAnswerValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value.trim() ? value.trim() : '—';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return value ? 'да' : 'нет';
  if (Array.isArray(value)) {
    const parts = value
      .map((item) => formatAnswerValue(item))
      .filter((part) => part !== '—');
    return parts.length ? parts.join(', ') : '—';
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record.numerator === 'number' && typeof record.denominator === 'number') {
      return `${record.numerator}/${record.denominator}`;
    }
    const entries = Object.entries(record)
      .filter(([, item]) => item !== null && item !== undefined && item !== '')
      .map(([key, item]) => `${key}: ${formatAnswerValue(item)}`);
    return entries.length ? entries.join(', ') : '—';
  }
  return String(value);
}

function formatQuestionResult(
  questionId: string,
  submission: DetailedSubmission,
  reviewByQuestion: Map<string, SubmissionReview>,
  skipped: Set<string>,
): string {
  const review = reviewByQuestion.get(questionId);
  if (review) {
    return `${VERDICT_LABELS[review.verdict]} (${formatScore(review.points)}/${formatScore(review.maxPoints)})`;
  }
  if (skipped.has(questionId)) return 'пропущено';
  const result = submission.results[questionId];
  if (result === true) return 'верно';
  if (result === false) return 'неверно';
  if (result === null) return 'не проверено';
  return 'нет результата';
}

function formatQuestionLine(
  question: ReviewQuestion,
  submission: DetailedSubmission,
  reviewByQuestion: Map<string, SubmissionReview>,
  skipped: Set<string>,
): string {
  const label = question.displayNumber.trim() || question.number.trim() || question.id;
  const topic = question.topic?.trim() || NO_TOPIC;
  const answer = truncate(formatAnswerValue(submission.answers[question.id]), 160);
  const result = formatQuestionResult(question.id, submission, reviewByQuestion, skipped);
  return `- ${label} · ${topic} · ${question.type} · ответ: ${answer} · результат: ${result}`;
}

function formatSubmissionText(submission: DetailedSubmission): string {
  const reviewByQuestion = new Map<string, SubmissionReview>(
    submission.reviews.map((review) => [review.questionId, review]),
  );
  const skipped = new Set(submission.skipped.filter((item): item is string => typeof item === 'string'));
  const statusLabel = STATUS_LABELS[submission.status] || submission.status;
  const student = submission.studentName
    ? `${submission.studentName}${submission.studentEmail ? ` (${submission.studentEmail})` : ''}`
    : 'не указан';

  const lines = [
    `Работа ${submission.id}: ${submission.homeworkTitle || 'без названия'}`,
    `Ученик: ${student}`,
    `Статус: ${statusLabel} (${submission.status}), попытка ${submission.attemptNo}`,
    `Баллы: автоматически ${formatScore(submission.autoScore)} · вручную ${formatScore(submission.manualScore)} · максимум ${formatScore(submission.maxScore)}`,
    `Вложений: ${submission.attachments.length} · проверок: ${submission.reviews.length} · заданий: ${submission.questions.length}`,
  ];

  if (submission.questions.length === 0) {
    lines.push('Задания: нет');
  } else {
    lines.push('Задания:');
    for (const question of submission.questions) {
      lines.push(formatQuestionLine(question, submission, reviewByQuestion, skipped));
    }
  }

  return lines.join('\n');
}

function formatPhotosText(
  submissionId: string,
  entries: PhotoEntry[],
  totalMatched: number,
  totalAll: number,
): string {
  if (entries.length === 0) {
    return totalAll === 0 ? 'У работы нет снимков.' : 'По этому заданию нет снимков.';
  }
  const lines = [`Снимки работы ${submissionId}: показано ${entries.length} из ${totalMatched}`];
  for (const entry of entries) {
    const parts = [
      entry.questionId || 'без задания',
      entry.originalName || 'без имени',
      entry.mimeType || 'неизвестный формат',
      formatFileSize(entry.sizeBytes),
    ];
    if (entry.imageIncluded) parts.push('изображение');
    if (entry.skippedReason) parts.push(entry.skippedReason);
    parts.push(entry.url);
    lines.push(`- ${parts.join(' · ')}`);
  }
  return lines.join('\n');
}

export function registerReviewMcpTools(server: McpServer, ctx: McpToolContext): void {
  const { sql, okResult, errResult, annotations } = ctx;

  server.registerTool(
    'get_submission',
    {
      title: 'Работа ученика целиком',
      description:
        'Возвращает работу ученика целиком: вопросы с ответами и результатами, оценки, комментарии проверки, вложения и прошлые попытки. С этого инструмента начинается проверка: затем откройте снимки через get_submission_photos, выставьте оценки через review_submission и при необходимости отметьте места ошибок через annotate_submission_photo.',
      inputSchema: {
        submission_id: z.string().min(1).describe('id работы из list_review_queue'),
      },
      outputSchema: {
        submission: DetailedSubmissionSchema,
      },
      annotations: annotations.read,
    },
    async ({ submission_id }) => {
      const loaded = await loadDetailedSubmission({
        sql,
        storage: ctx.storage ?? URL_ONLY_STORAGE,
        submissionId: submission_id,
      });
      if (!loaded) return errResult('Работа не найдена');

      const submission = loaded.submission;
      if (!(await hasStudentAccess(ctx, submission.studentId))) {
        return errResult('Нет доступа к этой работе');
      }

      return okResult(formatSubmissionText(submission), { submission });
    },
  );

  server.registerTool(
    'get_submission_photos',
    {
      title: 'Снимки работы ученика',
      description:
        'Возвращает снимки решения по заданиям: по умолчанию первые 4 изображения JPEG, PNG или WebP, остальные файлы доступны по ссылке. Вызывайте после get_submission, чтобы увидеть решение на фото; затем проверьте задания через review_submission и отметьте замечания через annotate_submission_photo.',
      inputSchema: {
        submission_id: z.string().min(1).describe('id работы из get_submission'),
        question_id: z
          .string()
          .optional()
          .describe('Необязательный фильтр по id задания, чтобы открыть снимки только этого задания'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_PHOTO_LIMIT)
          .optional()
          .describe('Сколько снимков вернуть, от 1 до 8, по умолчанию 4'),
        include_images: z
          .boolean()
          .optional()
          .describe('Передавать ли сами изображения, по умолчанию true; при false остаются только ссылки'),
      },
      outputSchema: {
        submissionId: z.string(),
        attachments: z.array(
          z.object({
            id: z.string(),
            questionId: z.string(),
            originalName: z.string(),
            mimeType: z.string(),
            sizeBytes: z.number(),
            url: z.string(),
            imageIncluded: z.boolean(),
            skippedReason: z.string().nullable(),
          }),
        ),
      },
      annotations: annotations.read,
    },
    async ({ submission_id, question_id, limit, include_images }) => {
      const submissionRows = await sql`
        SELECT id, student_id
        FROM submissions
        WHERE id = ${submission_id}
        LIMIT 1
      `;
      if (!submissionRows.length) return errResult('Работа не найдена');

      const studentId = submissionRows[0].student_id ? String(submissionRows[0].student_id) : null;
      if (!(await hasStudentAccess(ctx, studentId))) {
        return errResult('Нет доступа к этой работе');
      }
      if (!ctx.storage) return errResult('Хранилище файлов недоступно');
      const storage = ctx.storage;

      const attachmentRows = await sql`
        SELECT id, question_id, storage_key, original_name, mime_type, size_bytes
        FROM submission_attachments
        WHERE submission_id = ${submission_id}
        ORDER BY question_id ASC, page_order ASC, created_at ASC
      `;

      const questionFilter = question_id?.trim() ?? '';
      const matched = questionFilter
        ? attachmentRows.filter((row) => String(row.question_id || '') === questionFilter)
        : attachmentRows;
      const capped = Math.min(Math.max(Math.trunc(limit ?? DEFAULT_PHOTO_LIMIT), 1), MAX_PHOTO_LIMIT);
      const selected = matched.slice(0, capped);

      const content: Array<
        | { type: 'text'; text: string }
        | { type: 'image'; data: string; mimeType: string }
      > = [];
      const entries: PhotoEntry[] = [];
      const withImages = include_images !== false;

      for (const row of selected) {
        const id = String(row.id);
        const mimeType = String(row.mime_type || '');
        const sizeBytes = Number(row.size_bytes || 0);
        const url =
          typeof storage.signDownloadUrl === 'function'
            ? storage.signDownloadUrl(id)
            : `/api/media/${encodeURIComponent(id)}/file`;

        let imageIncluded = false;
        let skippedReason: string | null = null;

        if (withImages) {
          if (mimeType === 'application/pdf') {
            skippedReason = 'PDF: доступен по ссылке';
          } else if (!IMAGE_MIME_TYPES[mimeType]) {
            skippedReason = mimeType.startsWith('image/')
              ? `Формат ${mimeType}: доступен по ссылке`
              : 'Файл не является изображением: доступен по ссылке';
          } else if (sizeBytes > MAX_IMAGE_BYTES) {
            skippedReason = 'Файл больше 8 МБ: доступен по ссылке';
          } else {
            try {
              const file = await storage.get(String(row.storage_key || ''));
              if (!file || !file.buffer) {
                skippedReason = 'Файл недоступен в хранилище';
              } else if (file.buffer.length > MAX_IMAGE_BYTES) {
                skippedReason = 'Файл больше 8 МБ: доступен по ссылке';
              } else {
                content.push({
                  type: 'image',
                  data: file.buffer.toString('base64'),
                  mimeType,
                });
                imageIncluded = true;
              }
            } catch {
              skippedReason = 'Файл недоступен в хранилище';
            }
          }
        }

        entries.push({
          id,
          questionId: String(row.question_id || ''),
          originalName: String(row.original_name || ''),
          mimeType,
          sizeBytes,
          url,
          imageIncluded,
          skippedReason,
        });
      }

      const text = formatPhotosText(submission_id, entries, matched.length, attachmentRows.length);
      content.unshift({ type: 'text', text });

      return {
        content,
        structuredContent: { submissionId: submission_id, attachments: entries },
      };
    },
  );

  server.registerTool(
    'review_submission',
    {
      title: 'Проверка работы',
      description:
        'Сохраняет оценки заданий и завершает проверку работы. Сначала изучите работу через get_submission и её снимки через get_submission_photos, затем передайте вердикты и баллы по заданиям; статус reviewed или needs_revision фиксирует итог и пересчитывает баллы, статус in_review оставляет работу в проверке.',
      inputSchema: {
        submission_id: z.string().min(1).describe('id работы из get_submission'),
        reviews: z
          .array(
            z.object({
              question_id: z.string().min(1).describe('id задания из get_submission'),
              verdict: z
                .enum(['correct', 'partial', 'incorrect', 'revision'])
                .describe('Вердикт: correct, partial, incorrect или revision'),
              points: z
                .number()
                .min(0)
                .max(1000)
                .optional()
                .describe('Баллы за задание, по умолчанию 0'),
              max_points: z
                .number()
                .gt(0)
                .max(1000)
                .optional()
                .describe('Максимум баллов за задание, по умолчанию из задания'),
              comment_md: z
                .string()
                .trim()
                .max(4000)
                .optional()
                .describe('Комментарий к заданию в Markdown, до 4000 символов'),
            }),
          )
          .optional()
          .describe('Оценки заданий; можно передать несколько за один вызов'),
        status: z
          .enum(['reviewed', 'needs_revision', 'in_review'])
          .optional()
          .describe('Итоговый статус: reviewed или needs_revision завершают проверку, in_review оставляет работу в работе'),
        summary_comment: z
          .string()
          .trim()
          .max(4000)
          .optional()
          .describe('Итоговый комментарий ученику в Markdown, до 4000 символов'),
      },
      outputSchema: {
        submissionId: z.string(),
        status: z.string(),
        manualScore: z.number().nullable(),
        maxScore: z.number().nullable(),
        summaryComment: z.string(),
        reviews: z.array(SubmissionReviewSchema),
      },
      annotations: annotations.write,
    },
    async ({ submission_id, reviews, status, summary_comment }) => {
      const detailStorage = ctx.storage ?? URL_ONLY_STORAGE;
      const loaded = await loadDetailedSubmission({
        sql,
        storage: detailStorage,
        submissionId: submission_id,
      });
      if (!loaded) return errResult('Работа не найдена');

      const submission = loaded.submission;
      if (!(await hasStudentAccess(ctx, submission.studentId))) {
        return errResult('Нет доступа к этой работе');
      }

      const homeworkData = resolveSubmissionHomework(
        loaded.raw.homework_snapshot,
        loaded.raw.homework_data,
        loaded.raw.homework_title,
      );
      const reviewByQuestion = new Map<string, SubmissionReview>(
        submission.reviews.map((review) => [review.questionId, review]),
      );
      let statusAfter: string = submission.status;

      for (const review of reviews ?? []) {
        const saved = await upsertSubmissionReview({
          sql,
          submissionId: submission_id,
          homeworkData,
          questionId: review.question_id,
          verdict: review.verdict,
          points: review.points ?? 0,
          maxPoints: review.max_points,
          commentMd: review.comment_md,
          reviewerId: ctx.actorUserId,
        });
        if (saved.error !== undefined) return errResult(saved.error);
        reviewByQuestion.set(saved.review.questionId, saved.review);
        statusAfter = saved.statusAfter;
      }

      let finalSubmission: DetailedSubmission | null = null;
      let manualScore = submission.manualScore;
      let maxScore = submission.maxScore;

      if (status === 'reviewed' || status === 'needs_revision') {
        const finalized = await finalizeSubmission({
          sql,
          storage: detailStorage,
          jobs: ctx.jobs,
          submissionId: submission_id,
          status,
          summaryComment: summary_comment,
          actorId: ctx.actorUserId,
          canAccess: async (txSql, subRow) => {
            if (ctx.isAdminActor) return true;
            const studentId = subRow.student_id ? String(subRow.student_id) : null;
            if (!studentId || !ctx.actorUserId) return false;
            if (ctx.actorRole === 'student') return ctx.actorUserId === studentId;
            const rows = await txSql`
              SELECT 1 FROM teacher_students
              WHERE teacher_id = ${ctx.actorUserId} AND student_id = ${studentId}
              LIMIT 1
            `;
            return rows.length > 0;
          },
        });
        if (finalized.error !== undefined) return errResult(finalized.error);
        finalSubmission = finalized.submission;
        manualScore = finalized.manualScore;
        maxScore = finalized.maxScore;
      } else if (status === 'in_review') {
        statusAfter = await markSubmissionInReview({ sql, submissionId: submission_id });
      }

      const finalReviews = finalSubmission ? finalSubmission.reviews : [...reviewByQuestion.values()];
      const outputStatus: string = finalSubmission ? finalSubmission.status : statusAfter;
      const summaryComment = finalSubmission ? finalSubmission.summaryComment : submission.summaryComment;
      const outputManualScore = finalSubmission ? manualScore : submission.manualScore;
      const outputMaxScore = finalSubmission ? maxScore : submission.maxScore;
      const statusLabel = STATUS_LABELS[outputStatus] || outputStatus;

      const lines = [
        `Работа ${submission_id}: ${submission.homeworkTitle || 'без названия'}`,
        `Ученик: ${submission.studentName || 'не указан'}`,
        `Статус: ${statusLabel} (${outputStatus})`,
        `Проверено заданий: ${finalReviews.length} из ${submission.questions.length}`,
        `Баллы: ${formatScore(outputManualScore)} из ${formatScore(outputMaxScore)}`,
        `Итог: ${summaryComment || '—'}`,
      ];

      return okResult(lines.join('\n'), {
        submissionId: submission_id,
        status: outputStatus,
        manualScore: outputManualScore,
        maxScore: outputMaxScore,
        summaryComment,
        reviews: finalReviews,
      });
    },
  );

  server.registerTool(
    'annotate_submission_photo',
    {
      title: 'Пометка на снимке решения',
      description:
        'Добавляет пометку на снимок решения: точку или рамку с комментарием. Используйте после get_submission_photos и review_submission, чтобы показать ученику место ошибки; координаты задаются долями от 0 до 1 относительно изображения.',
      inputSchema: {
        attachment_id: z.string().min(1).describe('id снимка из get_submission_photos'),
        kind: z.enum(['pin', 'rect']).describe('Тип пометки: pin — точка, rect — рамка'),
        x: z.number().min(0).max(1).describe('Координата x от 0 до 1'),
        y: z.number().min(0).max(1).describe('Координата y от 0 до 1'),
        w: z.number().gt(0).max(1).optional().describe('Ширина рамки от 0 до 1, только для rect'),
        h: z.number().gt(0).max(1).optional().describe('Высота рамки от 0 до 1, только для rect'),
        comment_md: z
          .string()
          .trim()
          .max(4000)
          .optional()
          .describe('Комментарий к пометке в Markdown, до 4000 символов'),
        color: z
          .string()
          .trim()
          .regex(/^#[0-9a-fA-F]{3,8}$/, 'Цвет должен быть в hex-формате, например #1f4fd8')
          .optional()
          .describe('Цвет пометки в hex-формате, по умолчанию синий'),
      },
      outputSchema: {
        annotation: AttachmentAnnotationSchema,
      },
      annotations: annotations.write,
    },
    async ({ attachment_id, kind, x, y, w, h, comment_md, color }) => {
      const loaded = await loadAttachmentContext({ sql, attachmentId: attachment_id });
      if (loaded.error !== undefined) return errResult(loaded.error);
      if (!(await hasStudentAccess(ctx, loaded.ownerStudentId))) {
        return errResult('Нет доступа к этому вложению');
      }

      const geometry: { x: number; y: number; w?: number; h?: number } = { x, y };
      if (kind === 'rect') {
        if (w !== undefined) geometry.w = w;
        if (h !== undefined) geometry.h = h;
      }

      const saved = await addAttachmentAnnotation({
        sql,
        attachmentId: attachment_id,
        authorId: ctx.actorUserId,
        kind,
        geometry,
        commentMd: comment_md,
        color,
      });
      if (saved.error !== undefined) return errResult(saved.error);

      const annotation = saved.annotation;
      const lines = [
        `Пометка ${annotation.kind === 'rect' ? 'рамкой' : 'точкой'} добавлена на снимок ${attachment_id}.`,
        `Комментарий: ${annotation.commentMd || '—'}`,
      ];

      return okResult(lines.join('\n'), { annotation });
    },
  );
}
