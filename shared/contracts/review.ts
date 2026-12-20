import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import { BankQuestionTypeSchema } from './bank.ts';
import {
  CommonErrorResponses,
  IdParamSchema,
  OkSchema,
  StaffSecurity,
  jsonBody,
  jsonContent,
} from './common.ts';
import { AnswerValueSchema, QuestionVisualSchema } from './homework.ts';

export const SubmissionStatusSchema = z
  .enum(['submitted', 'in_review', 'needs_revision', 'reviewed'])
  .openapi('SubmissionStatus');

export type SubmissionStatus = z.infer<typeof SubmissionStatusSchema>;

export const ReviewVerdictSchema = z
  .enum(['correct', 'partial', 'incorrect', 'revision'])
  .openapi('ReviewVerdict');

export type ReviewVerdict = z.infer<typeof ReviewVerdictSchema>;

export const FinalizeStatusSchema = z
  .enum(['reviewed', 'needs_revision'])
  .openapi('FinalizeStatus');

export type FinalizeStatus = z.infer<typeof FinalizeStatusSchema>;

export const AnnotationKindSchema = z.enum(['pin', 'rect']).openapi('AnnotationKind');

export type AnnotationKind = z.infer<typeof AnnotationKindSchema>;

export const OcrRunStatusSchema = z
  .enum(['queued', 'processing', 'done', 'failed'])
  .openapi('OcrRunStatus');

export type OcrRunStatus = z.infer<typeof OcrRunStatusSchema>;

export const OcrConfidenceSchema = z.enum(['high', 'medium', 'low']).openapi('OcrConfidence');

export type OcrConfidence = z.infer<typeof OcrConfidenceSchema>;

export const OcrRegionSchema = z
  .object({
    attachmentId: z.string(),
    pageIndex: z.number().int(),
    x: z.number(),
    y: z.number(),
    w: z.number(),
    h: z.number(),
  })
  .openapi('OcrRegion');

export type OcrRegion = z.infer<typeof OcrRegionSchema>;

export const OcrQuestionMatchSchema = z
  .object({
    questionId: z.string(),
    writtenLabel: z.string(),
    solutionMd: z.string(),
    extractedAnswer: z.string().nullable(),
    confidence: OcrConfidenceSchema,
    autoCheck: z.boolean().nullable(),
    issues: z.string(),
    regions: z.array(OcrRegionSchema),
  })
  .openapi('OcrQuestionMatch');

export type OcrQuestionMatch = z.infer<typeof OcrQuestionMatchSchema>;

export const OcrRawPageSchema = z
  .object({
    attachmentId: z.string(),
    pageIndex: z.number().int(),
    text: z.string(),
    durationMs: z.number().optional(),
  })
  .openapi('OcrRawPage');

export type OcrRawPage = z.infer<typeof OcrRawPageSchema>;

export const SubmissionOcrRunSchema = z
  .object({
    id: z.string(),
    submissionId: z.string(),
    jobId: z.string().nullable(),
    status: OcrRunStatusSchema,
    model: z.string(),
    workerId: z.string(),
    matches: z.array(OcrQuestionMatchSchema),
    rawPages: z.array(OcrRawPageSchema),
    error: z.string().nullable(),
    durationMs: z.number().nullable(),
    createdAt: z.string(),
    startedAt: z.string().nullable(),
    completedAt: z.string().nullable(),
    updatedAt: z.string(),
  })
  .openapi('SubmissionOcrRun');

export type SubmissionOcrRun = z.infer<typeof SubmissionOcrRunSchema>;

export const AnnotationGeometrySchema = z
  .object({
    x: z.number(),
    y: z.number(),
    w: z.number().optional(),
    h: z.number().optional(),
  })
  .openapi('AnnotationGeometry');

export type AnnotationGeometry = z.infer<typeof AnnotationGeometrySchema>;

export const AttachmentAnnotationSchema = z
  .object({
    id: z.string(),
    attachmentId: z.string(),
    authorId: z.string().nullable(),
    kind: AnnotationKindSchema,
    geometry: AnnotationGeometrySchema,
    commentMd: z.string(),
    color: z.string(),
    createdAt: z.string(),
  })
  .openapi('AttachmentAnnotation');

export type AttachmentAnnotation = z.infer<typeof AttachmentAnnotationSchema>;

export const SubmissionAttachmentSchema = z
  .object({
    id: z.string(),
    assignmentId: z.string().nullable(),
    homeworkId: z.string().nullable(),
    submissionId: z.string().nullable(),
    questionId: z.string(),
    originalName: z.string(),
    mimeType: z.string(),
    sizeBytes: z.number(),
    pageOrder: z.number().int(),
    url: z.string(),
    createdAt: z.string(),
    annotations: z.array(AttachmentAnnotationSchema),
  })
  .openapi('SubmissionAttachment');

export type SubmissionAttachment = z.infer<typeof SubmissionAttachmentSchema>;

export const SubmissionReviewSchema = z
  .object({
    id: z.string(),
    submissionId: z.string(),
    questionId: z.string(),
    reviewerId: z.string().nullable(),
    verdict: ReviewVerdictSchema,
    points: z.number(),
    maxPoints: z.number(),
    commentMd: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi('SubmissionReview');

export type SubmissionReview = z.infer<typeof SubmissionReviewSchema>;

export const PreviousAttemptSummarySchema = z
  .object({
    id: z.string(),
    attemptNo: z.number().int(),
    status: SubmissionStatusSchema,
    autoScore: z.number().nullable(),
    manualScore: z.number().nullable(),
    maxScore: z.number().nullable(),
    submittedAt: z.string(),
    reviewedAt: z.string().nullable(),
  })
  .openapi('PreviousAttemptSummary');

export type PreviousAttemptSummary = z.infer<typeof PreviousAttemptSummarySchema>;

export const ReviewSubmissionStudentSchema = z
  .object({
    id: z.string(),
    fullName: z.string(),
    email: z.string(),
    grammaticalGender: z.string(),
    grade: z.string(),
  })
  .openapi('ReviewSubmissionStudent');

export type ReviewSubmissionStudent = z.infer<typeof ReviewSubmissionStudentSchema>;

export const ReviewQuestionSchema = z
  .object({
    id: z.string(),
    type: BankQuestionTypeSchema,
    prompt: z.string(),
    number: z.string(),
    displayNumber: z.string(),
    parentId: z.string().optional(),
    parentNumber: z.string().optional(),
    parentPrompt: z.string().optional(),
    parentHint: z.string().optional(),
    parentVisual: QuestionVisualSchema.optional(),
    topic: z.string().optional(),
    hint: z.string().optional(),
    visual: QuestionVisualSchema.optional(),
    solution: z.string().optional(),
    options: z.array(z.string()).optional(),
    left: z.array(z.string()).optional(),
    right: z.array(z.string()).optional(),
    answer: AnswerValueSchema.optional(),
    correct: z.string().optional(),
    rubric: z.string().optional(),
    modelAnswer: z.string().optional(),
    maxPoints: z.number().optional(),
    placeholder: z.string().optional(),
    variables: z.array(z.string()).optional(),
  })
  .openapi('ReviewQuestion');

export type ReviewQuestion = z.infer<typeof ReviewQuestionSchema>;

export const ReviewQueueItemSchema = z
  .object({
    id: z.string(),
    assignmentId: z.string().nullable(),
    homeworkId: z.string(),
    homeworkTitle: z.string(),
    studentId: z.string().nullable(),
    studentName: z.string(),
    studentEmail: z.string(),
    studentGrammaticalGender: z.string(),
    studentGrade: z.string(),
    attemptNo: z.number().int(),
    status: SubmissionStatusSchema,
    autoScore: z.number().nullable(),
    manualScore: z.number().nullable(),
    maxScore: z.number().nullable(),
    attachmentCount: z.number().int(),
    ocrStatus: OcrRunStatusSchema.nullable(),
    submittedAt: z.string(),
    reviewedAt: z.string().nullable(),
    topics: z.array(z.string()),
  })
  .openapi('ReviewQueueItem');

export type ReviewQueueItem = z.infer<typeof ReviewQueueItemSchema>;

export const DetailedSubmissionSchema = z
  .object({
    id: z.string(),
    assignmentId: z.string().nullable(),
    homeworkId: z.string(),
    homeworkTitle: z.string(),
    studentId: z.string().nullable(),
    studentName: z.string(),
    studentEmail: z.string(),
    studentGrammaticalGender: z.string(),
    studentGrade: z.string(),
    student: ReviewSubmissionStudentSchema.nullable(),
    attemptNo: z.number().int(),
    status: SubmissionStatusSchema,
    answers: z.record(z.string(), z.unknown()),
    results: z.record(z.string(), z.unknown()),
    skipped: z.array(z.unknown()),
    selfChecks: z.record(z.string(), z.unknown()),
    hintsOpened: z.array(z.unknown()),
    comments: z.record(z.string(), z.unknown()),
    autoScore: z.number().nullable(),
    manualScore: z.number().nullable(),
    maxScore: z.number().nullable(),
    summaryComment: z.string(),
    submittedAt: z.string(),
    reviewedAt: z.string().nullable(),
    questions: z.array(ReviewQuestionSchema),
    reviews: z.array(SubmissionReviewSchema),
    attachments: z.array(SubmissionAttachmentSchema),
    ocr: SubmissionOcrRunSchema.nullable(),
    ocrWorkerOnline: z.boolean(),
    previousAttempts: z.array(PreviousAttemptSummarySchema),
  })
  .openapi('DetailedSubmission');

export type DetailedSubmission = z.infer<typeof DetailedSubmissionSchema>;

export const ReviewQueueQuerySchema = z.object({
  status: z.string().optional().openapi({ param: { name: 'status', in: 'query' } }),
  studentId: z.string().optional().openapi({ param: { name: 'studentId', in: 'query' } }),
  topic: z.string().optional().openapi({ param: { name: 'topic', in: 'query' } }),
});

export type ReviewQueueQuery = z.infer<typeof ReviewQueueQuerySchema>;

export const UpsertReviewBodySchema = z
  .object({
    questionId: z
      .string({ error: 'Задание не найдено в этой работе' })
      .trim()
      .min(1, 'Задание не найдено в этой работе'),
    verdict: z.enum(['correct', 'partial', 'incorrect', 'revision'], {
      error: 'Некорректный вердикт проверки',
    }),
    points: z
      .number({ error: 'Баллы должны быть неотрицательным числом' })
      .min(0, 'Баллы должны быть неотрицательным числом')
      .max(1000, 'Баллы должны быть неотрицательным числом'),
    maxPoints: z
      .number({ error: 'Максимум баллов должен быть положительным числом' })
      .gt(0, 'Максимум баллов должен быть положительным числом')
      .max(1000, 'Максимум баллов должен быть положительным числом')
      .optional(),
    commentMd: z
      .string({ error: 'Комментарий должен быть строкой' })
      .trim()
      .max(4000, 'Комментарий не должен превышать 4000 символов')
      .optional(),
  })
  .openapi('UpsertReviewBody');

export type UpsertReviewBody = z.infer<typeof UpsertReviewBodySchema>;

export const FinalizeSubmissionBodySchema = z
  .object({
    status: z.enum(['reviewed', 'needs_revision'], {
      error: 'Статус должен быть reviewed или needs_revision',
    }),
    summaryComment: z
      .string({ error: 'Итоговый комментарий должен быть строкой' })
      .trim()
      .max(4000, 'Итоговый комментарий не должен превышать 4000 символов')
      .optional(),
    sendToChat: z.boolean().optional(),
    chatNote: z
      .string({ error: 'Сообщение для чата должно быть строкой' })
      .trim()
      .max(4000, 'Сообщение для чата не должно превышать 4000 символов')
      .optional(),
  })
  .openapi('FinalizeSubmissionBody');

export type FinalizeSubmissionBody = z.infer<typeof FinalizeSubmissionBodySchema>;

export const CreateAnnotationBodySchema = z
  .object({
    kind: z.enum(['pin', 'rect'], {
      error: 'Тип аннотации должен быть pin или rect',
    }),
    geometry: z.object(
      {
        x: z
          .number({ error: 'Координаты x и y должны быть числами от 0 до 1' })
          .min(0, 'Координаты x и y должны быть числами от 0 до 1')
          .max(1, 'Координаты x и y должны быть числами от 0 до 1'),
        y: z
          .number({ error: 'Координаты x и y должны быть числами от 0 до 1' })
          .min(0, 'Координаты x и y должны быть числами от 0 до 1')
          .max(1, 'Координаты x и y должны быть числами от 0 до 1'),
        w: z.number().optional(),
        h: z.number().optional(),
      },
      { error: 'Некорректная геометрия аннотации' },
    ),
    commentMd: z
      .string({ error: 'Комментарий должен быть строкой' })
      .trim()
      .max(4000, 'Комментарий не должен превышать 4000 символов')
      .optional(),
    color: z
      .string({ error: 'Цвет должен быть в hex-формате, например #1f4fd8' })
      .trim()
      .regex(/^#[0-9a-fA-F]{3,8}$/, 'Цвет должен быть в hex-формате, например #1f4fd8')
      .optional(),
  })
  .superRefine((val, ctx) => {
    if (val.kind === 'rect') {
      const { w, h } = val.geometry;
      if (
        typeof w !== 'number' ||
        typeof h !== 'number' ||
        !Number.isFinite(w) ||
        !Number.isFinite(h) ||
        w <= 0 ||
        w > 1 ||
        h <= 0 ||
        h > 1
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['geometry'],
          message: 'Размеры рамки w и h должны быть числами в пределах (0, 1]',
        });
      }
    }
  })
  .openapi('CreateAnnotationBody');

export type CreateAnnotationBody = z.infer<typeof CreateAnnotationBodySchema>;

export const AttachmentAnnotationParamsSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1, 'Укажите идентификатор вложения')
    .openapi({ param: { name: 'id', in: 'path' } }),
  annId: z
    .string()
    .trim()
    .min(1, 'Укажите идентификатор аннотации')
    .openapi({ param: { name: 'annId', in: 'path' } }),
});

export type AttachmentAnnotationParams = z.infer<typeof AttachmentAnnotationParamsSchema>;

export const ReviewQueueResponseSchema = z
  .object({
    items: z.array(ReviewQueueItemSchema),
  })
  .openapi('ReviewQueueResponse');

export type ReviewQueueResponse = z.infer<typeof ReviewQueueResponseSchema>;

export const DetailedSubmissionResponseSchema = z
  .object({
    submission: DetailedSubmissionSchema,
  })
  .openapi('DetailedSubmissionResponse');

export type DetailedSubmissionResponse = z.infer<typeof DetailedSubmissionResponseSchema>;

export const FinalizeSubmissionResponseSchema = z
  .object({
    submission: DetailedSubmissionSchema,
    chatSent: z.boolean(),
  })
  .openapi('FinalizeSubmissionResponse');

export type FinalizeSubmissionResponse = z.infer<typeof FinalizeSubmissionResponseSchema>;

export const DeleteSubmissionResponseSchema = z
  .object({
    ok: z.literal(true),
    id: z.string(),
  })
  .openapi('DeleteSubmissionResponse');

export type DeleteSubmissionResponse = z.infer<typeof DeleteSubmissionResponseSchema>;

export const SubmissionReviewResponseSchema = z
  .object({
    review: SubmissionReviewSchema,
  })
  .openapi('SubmissionReviewResponse');

export type SubmissionReviewResponse = z.infer<typeof SubmissionReviewResponseSchema>;

export const AnnotationResponseSchema = z
  .object({
    annotation: AttachmentAnnotationSchema,
  })
  .openapi('AnnotationResponse');

export type AnnotationResponse = z.infer<typeof AnnotationResponseSchema>;

export const getReviewQueueRoute = createRoute({
  method: 'get',
  path: '/api/teacher/review-queue',
  tags: ['Review'],
  summary: 'Очередь работ на проверку',
  security: StaffSecurity,
  request: {
    query: ReviewQueueQuerySchema,
  },
  responses: {
    200: jsonContent(ReviewQueueResponseSchema, 'Список работ в очереди проверки'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
  },
});

export const getSubmissionDetailRoute = createRoute({
  method: 'get',
  path: '/api/teacher/submissions/{id}',
  tags: ['Review'],
  summary: 'Детальная карточка работы для проверки',
  security: StaffSecurity,
  request: {
    params: IdParamSchema,
  },
  responses: {
    200: jsonContent(DetailedSubmissionResponseSchema, 'Данные работы'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
    404: CommonErrorResponses[404],
  },
});

export const deleteSubmissionRoute = createRoute({
  method: 'delete',
  path: '/api/teacher/submissions/{id}',
  tags: ['Review'],
  summary: 'Удалить отправленную работу ученика',
  security: StaffSecurity,
  request: {
    params: IdParamSchema,
  },
  responses: {
    200: jsonContent(DeleteSubmissionResponseSchema, 'Работа удалена'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
    404: CommonErrorResponses[404],
  },
});

export const upsertSubmissionReviewRoute = createRoute({
  method: 'post',
  path: '/api/teacher/submissions/{id}/review',
  tags: ['Review'],
  summary: 'Сохранить оценку по заданию в работе',
  security: StaffSecurity,
  request: {
    params: IdParamSchema,
    body: jsonBody(UpsertReviewBodySchema, 'Оценка и комментарий по заданию'),
  },
  responses: {
    200: jsonContent(SubmissionReviewResponseSchema, 'Оценка сохранена'),
    ...CommonErrorResponses,
  },
});

export const finalizeSubmissionRoute = createRoute({
  method: 'post',
  path: '/api/teacher/submissions/{id}/finalize',
  tags: ['Review'],
  summary: 'Завершить проверку или вернуть работу на доработку',
  security: StaffSecurity,
  request: {
    params: IdParamSchema,
    body: jsonBody(FinalizeSubmissionBodySchema, 'Итоговый статус и комментарий проверки'),
  },
  responses: {
    200: jsonContent(FinalizeSubmissionResponseSchema, 'Проверка завершена'),
    ...CommonErrorResponses,
  },
});

export const createAttachmentAnnotationRoute = createRoute({
  method: 'post',
  path: '/api/attachments/{id}/annotations',
  tags: ['Review'],
  summary: 'Добавить аннотацию к фото или PDF работы',
  security: StaffSecurity,
  request: {
    params: IdParamSchema,
    body: jsonBody(CreateAnnotationBodySchema, 'Параметры аннотации'),
  },
  responses: {
    201: jsonContent(AnnotationResponseSchema, 'Аннотация создана'),
    ...CommonErrorResponses,
  },
});

export const deleteAttachmentAnnotationRoute = createRoute({
  method: 'delete',
  path: '/api/attachments/{id}/annotations/{annId}',
  tags: ['Review'],
  summary: 'Удалить аннотацию вложения',
  security: StaffSecurity,
  request: {
    params: AttachmentAnnotationParamsSchema,
  },
  responses: {
    200: jsonContent(OkSchema, 'Аннотация удалена'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
    404: CommonErrorResponses[404],
  },
});

// Type-only RPC contract derived purely from RouteConfig specs (never called at runtime; erased in client bundles).
function _rpcContract() {
  return new OpenAPIHono()
    .openapi(getReviewQueueRoute, null as never)
    .openapi(getSubmissionDetailRoute, null as never)
    .openapi(deleteSubmissionRoute, null as never)
    .openapi(upsertSubmissionReviewRoute, null as never)
    .openapi(finalizeSubmissionRoute, null as never)
    .openapi(createAttachmentAnnotationRoute, null as never)
    .openapi(deleteAttachmentAnnotationRoute, null as never);
}

export type ReviewRpcApp = ReturnType<typeof _rpcContract>;
