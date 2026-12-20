import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import {
  AdminSecurity,
  CommonErrorResponses,
  IdParamSchema,
  StaffSecurity,
  jsonBody,
  jsonContent,
} from './common.ts';

export const FractionAnswerSchema = z
  .object({
    numerator: z.number(),
    denominator: z.number(),
  })
  .openapi('FractionAnswer');

export type FractionAnswer = z.infer<typeof FractionAnswerSchema>;

export const AnswerValueSchema = z
  .union([
    z.string(),
    z.number(),
    FractionAnswerSchema,
    z.array(z.number()),
    z.array(z.string()),
    z.record(z.string(), z.string()),
  ])
  .openapi('AnswerValue');

export type AnswerValue = z.infer<typeof AnswerValueSchema>;

export const QuestionVisualSchema = z
  .object({
    kind: z.enum(['plot', 'geometry', 'numberline', 'chart', 'image']),
    spec: z.string().max(8000).optional(),
    url: z.string().max(1000).optional(),
    alt: z.string().max(300).optional(),
    caption: z.string().max(300).optional(),
  })
  .openapi('QuestionVisual');

export type QuestionVisual = z.infer<typeof QuestionVisualSchema>;

export const GradingModeSchema = z.enum(['auto', 'mixed', 'manual']).openapi('GradingMode');
export type GradingMode = z.infer<typeof GradingModeSchema>;

const QuestionBaseFields = {
  id: z.string(),
  prompt: z.string(),
  number: z.string().optional(),
  hint: z.string().optional(),
  topic: z.string().optional(),
  visual: QuestionVisualSchema.optional(),
};

const AdminLeafExtraFields = {
  answer: AnswerValueSchema.optional(),
  solution: z.string().optional(),
  rubric: z.string().optional(),
  modelAnswer: z.string().optional(),
  correct: z.string().optional(),
  maxPoints: z.number().optional(),
};

export const AdminChoiceQuestionSchema = z.object({
  ...QuestionBaseFields,
  ...AdminLeafExtraFields,
  type: z.literal('choice'),
  options: z.array(z.string()),
});

export const AdminMultiChoiceQuestionSchema = z.object({
  ...QuestionBaseFields,
  ...AdminLeafExtraFields,
  type: z.literal('multi_choice'),
  options: z.array(z.string()),
});

export const AdminNumberQuestionSchema = z.object({
  ...QuestionBaseFields,
  ...AdminLeafExtraFields,
  type: z.literal('number'),
});

export const AdminNumberSetQuestionSchema = z.object({
  ...QuestionBaseFields,
  ...AdminLeafExtraFields,
  type: z.literal('number_set'),
});

export const AdminFractionQuestionSchema = z.object({
  ...QuestionBaseFields,
  ...AdminLeafExtraFields,
  type: z.literal('fraction'),
});

export const AdminIntervalQuestionSchema = z.object({
  ...QuestionBaseFields,
  ...AdminLeafExtraFields,
  type: z.literal('interval'),
  placeholder: z.string().optional(),
});

export const AdminExpressionQuestionSchema = z.object({
  ...QuestionBaseFields,
  ...AdminLeafExtraFields,
  type: z.literal('expression'),
  placeholder: z.string().optional(),
  variables: z.array(z.string()).optional(),
});

export const AdminMatchingQuestionSchema = z.object({
  ...QuestionBaseFields,
  ...AdminLeafExtraFields,
  type: z.literal('matching'),
  left: z.array(z.string()),
  right: z.array(z.string()),
});

export const AdminOpenQuestionSchema = z.object({
  ...QuestionBaseFields,
  ...AdminLeafExtraFields,
  type: z.literal('open'),
});

export const AdminLeafQuestionSchema = z
  .union([
    AdminChoiceQuestionSchema,
    AdminMultiChoiceQuestionSchema,
    AdminNumberQuestionSchema,
    AdminNumberSetQuestionSchema,
    AdminFractionQuestionSchema,
    AdminIntervalQuestionSchema,
    AdminExpressionQuestionSchema,
    AdminMatchingQuestionSchema,
    AdminOpenQuestionSchema,
  ])
  .openapi('AdminLeafQuestion');

export type AdminLeafQuestion = z.infer<typeof AdminLeafQuestionSchema>;

export const AdminQuestionGroupSchema = z
  .object({
    ...QuestionBaseFields,
    type: z.literal('group').optional(),
    solution: z.string().optional(),
    subquestions: z.array(AdminLeafQuestionSchema),
  })
  .openapi('AdminQuestionGroup');

export type AdminQuestionGroup = z.infer<typeof AdminQuestionGroupSchema>;

export const AdminQuestionSchema = z
  .union([AdminLeafQuestionSchema, AdminQuestionGroupSchema])
  .openapi('AdminQuestion');

export type AdminQuestion = z.infer<typeof AdminQuestionSchema>;

export const HomeworkExamSlotMetaSchema = z
  .object({
    slotNumber: z.number().int().positive(),
    label: z.string(),
    isGeometry: z.boolean(),
    maxPoints: z.number().int().positive(),
  })
  .openapi('HomeworkExamSlotMeta');

export const HomeworkExamMetaSchema = z
  .object({
    exam: z.enum(['oge', 'ege_profile', 'ege_base', 'vpr5', 'vpr6', 'vpr7', 'vpr8']),
    mode: z.enum(['part1', 'full']),
    seed: z.string().optional(),
    durationMinutes: z.number().int().positive(),
    totalSlots: z.number().int().nonnegative(),
    slotsMatched: z.number().int().nonnegative(),
    maxPrimaryScore: z.number().int().nonnegative(),
    slots: z.record(z.string(), HomeworkExamSlotMetaSchema),
  })
  .openapi('HomeworkExamMeta');

export const AdminHomeworkDataSchema = z
  .object({
    title: z.string(),
    description: z.string().optional(),
    questions: z.array(AdminQuestionSchema),
    gradingMode: z.string().optional(),
    allowAttachments: z.boolean().optional(),
    moduleId: z.string().nullable().optional(),
    isPublic: z.boolean().optional(),
    visibility: z.enum(['public', 'private']).optional(),
    examMeta: HomeworkExamMetaSchema.optional(),
  })
  .openapi('AdminHomeworkData');

export type AdminHomeworkData = z.infer<typeof AdminHomeworkDataSchema>;

export const AdminHomeworkRowSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    data: AdminHomeworkDataSchema,
    module_id: z.string().nullable(),
    grading_mode: GradingModeSchema,
    allow_attachments: z.boolean(),
    is_public: z.boolean().optional(),
    created_by: z.string().nullable(),
    created_at: z.string(),
    submission_count: z.number().int().nonnegative(),
    assignment_count: z.number().int().nonnegative(),
  })
  .openapi('AdminHomeworkRow');

export type AdminHomeworkRow = z.infer<typeof AdminHomeworkRowSchema>;

export const HomeworkWriteBodySchema = z
  .object({
    id: z.string().optional(),
    title: z
      .string()
      .trim()
      .min(1, 'Нужны название и от 1 до 100 заданий')
      .max(160, 'Нужны название и от 1 до 100 заданий'),
    description: z.string().optional(),
    questions: z
      .array(AdminQuestionSchema)
      .min(1, 'Нужны название и от 1 до 100 заданий')
      .max(100, 'Нужны название и от 1 до 100 заданий'),
    gradingMode: z
      .string()
      .optional()
      .openapi({
        example: 'auto',
        description: 'Режим проверки (auto, mixed, manual; при ином значении определяется по типам заданий)',
      }),
    allowAttachments: z.boolean().optional(),
    moduleId: z.string().nullable().optional(),
    isPublic: z.boolean().optional(),
    visibility: z.enum(['public', 'private']).optional(),
  })
  .openapi('HomeworkWriteBody');

export type HomeworkWriteBody = z.infer<typeof HomeworkWriteBodySchema>;

export const AdminHomeworkListResponseSchema = z
  .object({
    homeworks: z.array(AdminHomeworkRowSchema),
  })
  .openapi('AdminHomeworkListResponse');

export type AdminHomeworkListResponse = z.infer<typeof AdminHomeworkListResponseSchema>;

export const PublishHomeworkResponseSchema = z
  .object({
    id: z.string(),
    homework: AdminHomeworkRowSchema,
  })
  .openapi('PublishHomeworkResponse');

export type PublishHomeworkResponse = z.infer<typeof PublishHomeworkResponseSchema>;

export const UpdateHomeworkResponseSchema = z
  .object({
    ok: z.literal(true),
    id: z.string(),
    homework: AdminHomeworkRowSchema,
  })
  .openapi('UpdateHomeworkResponse');

export type UpdateHomeworkResponse = z.infer<typeof UpdateHomeworkResponseSchema>;

export const DeleteHomeworkResponseSchema = z
  .object({
    ok: z.literal(true),
    deletedSubmissions: z.number().int().nonnegative(),
  })
  .openapi('DeleteHomeworkResponse');

export type DeleteHomeworkResponse = z.infer<typeof DeleteHomeworkResponseSchema>;

export const listTeacherHomeworksRoute = createRoute({
  method: 'get',
  path: '/api/teacher/homework',
  tags: ['Homework'],
  summary: 'Список домашних работ для преподавателя',
  security: StaffSecurity,
  responses: {
    200: jsonContent(AdminHomeworkListResponseSchema, 'Список домашних работ'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
  },
});

export const createTeacherHomeworkRoute = createRoute({
  method: 'post',
  path: '/api/teacher/homework',
  tags: ['Homework'],
  summary: 'Создать домашнюю работу (преподаватель)',
  security: StaffSecurity,
  request: {
    body: jsonBody(HomeworkWriteBodySchema, 'Данные домашней работы'),
  },
  responses: {
    201: jsonContent(PublishHomeworkResponseSchema, 'Работа создана'),
    400: CommonErrorResponses[400],
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
  },
});

export const updateTeacherHomeworkRoute = createRoute({
  method: 'put',
  path: '/api/teacher/homework/{id}',
  tags: ['Homework'],
  summary: 'Обновить домашнюю работу (преподаватель)',
  security: StaffSecurity,
  request: {
    params: IdParamSchema,
    body: jsonBody(HomeworkWriteBodySchema, 'Обновлённые данные работы'),
  },
  responses: {
    200: jsonContent(UpdateHomeworkResponseSchema, 'Работа обновлена'),
    ...CommonErrorResponses,
  },
});

export const deleteTeacherHomeworkRoute = createRoute({
  method: 'delete',
  path: '/api/teacher/homework/{id}',
  tags: ['Homework'],
  summary: 'Удалить домашнюю работу (преподаватель)',
  security: StaffSecurity,
  request: {
    params: IdParamSchema,
  },
  responses: {
    200: jsonContent(DeleteHomeworkResponseSchema, 'Работа удалена'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
    404: CommonErrorResponses[404],
  },
});

export const listAdminHomeworksRoute = createRoute({
  method: 'get',
  path: '/api/admin/homework',
  tags: ['Homework'],
  summary: 'Список домашних работ для администратора',
  security: AdminSecurity,
  responses: {
    200: jsonContent(AdminHomeworkListResponseSchema, 'Список домашних работ'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
  },
});

export const createAdminHomeworkRoute = createRoute({
  method: 'post',
  path: '/api/admin/homework',
  tags: ['Homework'],
  summary: 'Создать домашнюю работу (администратор)',
  security: AdminSecurity,
  request: {
    body: jsonBody(HomeworkWriteBodySchema, 'Данные домашней работы'),
  },
  responses: {
    201: jsonContent(PublishHomeworkResponseSchema, 'Работа создана'),
    400: CommonErrorResponses[400],
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
  },
});

export const updateAdminHomeworkRoute = createRoute({
  method: 'put',
  path: '/api/admin/homework/{id}',
  tags: ['Homework'],
  summary: 'Обновить домашнюю работу (администратор)',
  security: AdminSecurity,
  request: {
    params: IdParamSchema,
    body: jsonBody(HomeworkWriteBodySchema, 'Обновлённые данные работы'),
  },
  responses: {
    200: jsonContent(UpdateHomeworkResponseSchema, 'Работа обновлена'),
    ...CommonErrorResponses,
  },
});

export const deleteAdminHomeworkRoute = createRoute({
  method: 'delete',
  path: '/api/admin/homework/{id}',
  tags: ['Homework'],
  summary: 'Удалить домашнюю работу (администратор)',
  security: AdminSecurity,
  request: {
    params: IdParamSchema,
  },
  responses: {
    200: jsonContent(DeleteHomeworkResponseSchema, 'Работа удалена'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
    404: CommonErrorResponses[404],
  },
});

// Type-only RPC contract derived purely from RouteConfig specs (never called at runtime; erased in client bundles).
function _rpcContract() {
  return new OpenAPIHono()
    .openapi(listTeacherHomeworksRoute, null as never)
    .openapi(createTeacherHomeworkRoute, null as never)
    .openapi(updateTeacherHomeworkRoute, null as never)
    .openapi(deleteTeacherHomeworkRoute, null as never)
    .openapi(listAdminHomeworksRoute, null as never)
    .openapi(createAdminHomeworkRoute, null as never)
    .openapi(updateAdminHomeworkRoute, null as never)
    .openapi(deleteAdminHomeworkRoute, null as never);
}

export type HomeworkRpcApp = ReturnType<typeof _rpcContract>;
