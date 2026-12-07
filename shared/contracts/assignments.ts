import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import {
  CommonErrorResponses,
  IdParamSchema,
  OkSchema,
  StaffSecurity,
  jsonBody,
  jsonContent,
} from './common.ts';
import { AdminHomeworkDataSchema, GradingModeSchema } from './homework.ts';

const UserSecurity: Array<Record<string, string[]>> = [{ cookieAuth: [] }];

export const AssignmentStatusSchema = z
  .enum(['todo', 'in_progress', 'submitted', 'reviewed', 'needs_revision', 'revision'], {
    error: 'Некорректный статус назначения',
  })
  .openapi('AssignmentStatus');

export type AssignmentStatus = z.infer<typeof AssignmentStatusSchema>;

export const AssignmentSubmissionStatusSchema = z
  .enum(['submitted', 'in_review', 'reviewed', 'needs_revision'])
  .openapi('AssignmentSubmissionStatus');

export type AssignmentSubmissionStatus = z.infer<typeof AssignmentSubmissionStatusSchema>;

export const AssignmentSchema = z
  .object({
    id: z.string(),
    studentId: z.string(),
    homeworkId: z.string(),
    teacherId: z.string().nullable(),
    titleOverride: z.string(),
    title: z.string(),
    dueAt: z.string().nullable(),
    maxAttempts: z.number().int(),
    status: AssignmentStatusSchema,
    showAnswersAfterReview: z.boolean(),
    createdAt: z.string(),
    gradingMode: GradingModeSchema.optional(),
    allowAttachments: z.boolean().optional(),
    attemptsUsed: z.number().int().nonnegative().optional(),
  })
  .openapi('Assignment');

export type Assignment = z.infer<typeof AssignmentSchema>;

export const StudentAssignmentItemSchema = AssignmentSchema.extend({
  questionCount: z.number().int().nonnegative(),
  description: z.string(),
  lastSubmissionId: z.string().nullable(),
  lastSubmissionStatus: AssignmentSubmissionStatusSchema.nullable(),
  draftUpdatedAt: z.string().nullable(),
}).openapi('StudentAssignmentItem');

export type StudentAssignmentItem = z.infer<typeof StudentAssignmentItemSchema>;

export const TeacherAssignmentItemSchema = AssignmentSchema.extend({
  studentName: z.string(),
}).openapi('TeacherAssignmentItem');

export type TeacherAssignmentItem = z.infer<typeof TeacherAssignmentItemSchema>;

export const AssignmentDraftPayloadSchema = z
  .record(z.string(), z.unknown())
  .openapi('AssignmentDraftPayload');

export type AssignmentDraftPayload = z.infer<typeof AssignmentDraftPayloadSchema>;

export const AssignmentDraftSchema = z
  .object({
    payload: AssignmentDraftPayloadSchema,
    updatedAt: z.string().nullable(),
  })
  .openapi('AssignmentDraft');

export type AssignmentDraft = z.infer<typeof AssignmentDraftSchema>;

export const AssignmentAttachmentSchema = z
  .object({
    id: z.string(),
    questionId: z.string(),
    originalName: z.string(),
    mimeType: z.string(),
    sizeBytes: z.number().int(),
    width: z.number().int().nullable(),
    height: z.number().int().nullable(),
    pageOrder: z.number().int(),
    url: z.string(),
    createdAt: z.string(),
  })
  .openapi('AssignmentAttachment');

export type AssignmentAttachment = z.infer<typeof AssignmentAttachmentSchema>;

export const AssignmentSubmissionSummarySchema = z
  .object({
    id: z.string(),
    attemptNo: z.number().int(),
    status: AssignmentSubmissionStatusSchema,
    manualScore: z.number().nullable(),
    maxScore: z.number().nullable(),
    createdAt: z.string(),
    reviewedAt: z.string().nullable(),
  })
  .openapi('AssignmentSubmissionSummary');

export type AssignmentSubmissionSummary = z.infer<typeof AssignmentSubmissionSummarySchema>;

export const AssignmentHomeworkSchema = AdminHomeworkDataSchema.extend({
  id: z.string(),
}).openapi('AssignmentHomework');

export type AssignmentHomework = z.infer<typeof AssignmentHomeworkSchema>;

export const TeacherAssignmentsQuerySchema = z.object({
  studentId: z.string().optional().openapi({ param: { name: 'studentId', in: 'query' } }),
});

export type TeacherAssignmentsQuery = z.infer<typeof TeacherAssignmentsQuerySchema>;

export const CreateAssignmentBodySchema = z
  .object({
    studentId: z.string().trim().min(1, 'Укажите studentId и homeworkId'),
    homeworkId: z.string().trim().min(1, 'Укажите studentId и homeworkId'),
    titleOverride: z.string().max(160).optional(),
    dueAt: z.string().nullable().optional(),
    maxAttempts: z
      .number()
      .int('Количество попыток (maxAttempts) должно быть целым числом от 1 до 50')
      .min(1, 'Количество попыток (maxAttempts) должно быть целым числом от 1 до 50')
      .max(50, 'Количество попыток (maxAttempts) должно быть целым числом от 1 до 50')
      .optional(),
    showAnswersAfterReview: z.boolean().optional(),
  })
  .openapi('CreateAssignmentBody');

export type CreateAssignmentBody = z.infer<typeof CreateAssignmentBodySchema>;

export const UpdateAssignmentBodySchema = z
  .object({
    id: z.string().optional(),
    titleOverride: z.string().max(160).optional(),
    dueAt: z.string().nullable().optional(),
    maxAttempts: z
      .number()
      .int('Количество попыток (maxAttempts) должно быть целым числом от 1 до 50')
      .min(1, 'Количество попыток (maxAttempts) должно быть целым числом от 1 до 50')
      .max(50, 'Количество попыток (maxAttempts) должно быть целым числом от 1 до 50')
      .optional(),
    status: AssignmentStatusSchema.optional(),
    showAnswersAfterReview: z.boolean().optional(),
  })
  .openapi('UpdateAssignmentBody');

export type UpdateAssignmentBody = z.infer<typeof UpdateAssignmentBodySchema>;

export const SaveAssignmentDraftBodySchema = AssignmentDraftPayloadSchema;
export type SaveAssignmentDraftBody = AssignmentDraftPayload;

export const MyAssignmentsResponseSchema = z
  .object({
    assignments: z.array(StudentAssignmentItemSchema),
  })
  .openapi('MyAssignmentsResponse');

export type MyAssignmentsResponse = z.infer<typeof MyAssignmentsResponseSchema>;

export const AssignmentDetailResponseSchema = z
  .object({
    assignment: AssignmentSchema.extend({
      attemptsUsed: z.number().int().nonnegative(),
    }),
    homework: AssignmentHomeworkSchema,
    draft: AssignmentDraftSchema,
    attachments: z.array(AssignmentAttachmentSchema),
    submissions: z.array(AssignmentSubmissionSummarySchema),
  })
  .openapi('AssignmentDetailResponse');

export type AssignmentDetailResponse = z.infer<typeof AssignmentDetailResponseSchema>;

export const TeacherAssignmentsListResponseSchema = z
  .object({
    assignments: z.array(TeacherAssignmentItemSchema),
  })
  .openapi('TeacherAssignmentsListResponse');

export type TeacherAssignmentsListResponse = z.infer<typeof TeacherAssignmentsListResponseSchema>;

export const AssignmentResponseSchema = z
  .object({
    assignment: AssignmentSchema,
  })
  .openapi('AssignmentResponse');

export type AssignmentResponse = z.infer<typeof AssignmentResponseSchema>;

export const AssignmentDraftResponseSchema = z
  .object({
    draft: AssignmentDraftSchema,
  })
  .openapi('AssignmentDraftResponse');

export type AssignmentDraftResponse = z.infer<typeof AssignmentDraftResponseSchema>;

export const getMyAssignmentsRoute = createRoute({
  method: 'get',
  path: '/api/me/assignments',
  tags: ['Assignments'],
  summary: 'Список назначений текущего ученика',
  security: UserSecurity,
  responses: {
    200: jsonContent(MyAssignmentsResponseSchema, 'Список назначений ученика'),
    401: CommonErrorResponses[401],
  },
});

export const getAssignmentDetailRoute = createRoute({
  method: 'get',
  path: '/api/assignments/{id}',
  tags: ['Assignments'],
  summary: 'Карточка назначения с заданием, черновиком, вложениями и попытками',
  security: UserSecurity,
  request: {
    params: IdParamSchema,
  },
  responses: {
    200: jsonContent(AssignmentDetailResponseSchema, 'Назначение найдено'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
    404: CommonErrorResponses[404],
  },
});

export const listTeacherAssignmentsRoute = createRoute({
  method: 'get',
  path: '/api/teacher/assignments',
  tags: ['Assignments'],
  summary: 'Список назначений учеников для преподавателя',
  security: StaffSecurity,
  request: {
    query: TeacherAssignmentsQuerySchema,
  },
  responses: {
    200: jsonContent(TeacherAssignmentsListResponseSchema, 'Список назначений'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
  },
});

export const createTeacherAssignmentRoute = createRoute({
  method: 'post',
  path: '/api/teacher/assignments',
  tags: ['Assignments'],
  summary: 'Назначить домашнюю работу ученику',
  security: StaffSecurity,
  request: {
    body: jsonBody(CreateAssignmentBodySchema, 'Параметры нового назначения'),
  },
  responses: {
    201: jsonContent(AssignmentResponseSchema, 'Назначение создано'),
    ...CommonErrorResponses,
  },
});

export const updateTeacherAssignmentRoute = createRoute({
  method: 'put',
  path: '/api/teacher/assignments/{id}',
  tags: ['Assignments'],
  summary: 'Обновить назначение',
  security: StaffSecurity,
  request: {
    params: IdParamSchema,
    body: jsonBody(UpdateAssignmentBodySchema, 'Обновлённые параметры назначения'),
  },
  responses: {
    200: jsonContent(AssignmentResponseSchema, 'Назначение обновлено'),
    ...CommonErrorResponses,
  },
});

export const deleteTeacherAssignmentRoute = createRoute({
  method: 'delete',
  path: '/api/teacher/assignments/{id}',
  tags: ['Assignments'],
  summary: 'Удалить назначение',
  security: StaffSecurity,
  request: {
    params: IdParamSchema,
  },
  responses: {
    200: jsonContent(OkSchema, 'Назначение удалено'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
    404: CommonErrorResponses[404],
  },
});

export const getAssignmentDraftRoute = createRoute({
  method: 'get',
  path: '/api/assignments/{id}/draft',
  tags: ['Assignments'],
  summary: 'Получить черновик по назначению',
  security: UserSecurity,
  request: {
    params: IdParamSchema,
  },
  responses: {
    200: jsonContent(AssignmentDraftResponseSchema, 'Черновик по назначению'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
    404: CommonErrorResponses[404],
  },
});

export const saveAssignmentDraftRoute = createRoute({
  method: 'put',
  path: '/api/assignments/{id}/draft',
  tags: ['Assignments'],
  summary: 'Сохранить серверный черновик по назначению',
  security: UserSecurity,
  request: {
    params: IdParamSchema,
    body: jsonBody(SaveAssignmentDraftBodySchema, 'Содержимое черновика'),
  },
  responses: {
    200: jsonContent(AssignmentDraftResponseSchema, 'Черновик сохранён'),
    ...CommonErrorResponses,
  },
});

// Type-only RPC contract derived purely from RouteConfig specs (never called at runtime; erased in client bundles).
function _rpcContract() {
  return new OpenAPIHono()
    .openapi(getMyAssignmentsRoute, null as never)
    .openapi(getAssignmentDetailRoute, null as never)
    .openapi(listTeacherAssignmentsRoute, null as never)
    .openapi(createTeacherAssignmentRoute, null as never)
    .openapi(updateTeacherAssignmentRoute, null as never)
    .openapi(deleteTeacherAssignmentRoute, null as never)
    .openapi(getAssignmentDraftRoute, null as never)
    .openapi(saveAssignmentDraftRoute, null as never);
}

export type AssignmentsRpcApp = ReturnType<typeof _rpcContract>;
