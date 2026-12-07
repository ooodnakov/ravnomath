import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import {
  CommonErrorResponses,
  IdParamSchema,
  OkSchema,
  StaffSecurity,
  jsonBody,
  jsonContent,
} from './common.ts';

const UserSecurity: Array<Record<string, string[]>> = [{ cookieAuth: [] }];

export const PlanItemKindSchema = z
  .enum(['lesson', 'assignment', 'milestone'], {
    error: 'Тип пункта должен быть lesson, assignment или milestone',
  })
  .openapi('PlanItemKind');

export type PlanItemKind = z.infer<typeof PlanItemKindSchema>;

export const PlanItemStatusSchema = z
  .enum(['todo', 'in_progress', 'submitted', 'needs_revision', 'done'], {
    error: 'Некорректный статус пункта плана',
  })
  .openapi('PlanItemStatus');

export type PlanItemStatus = z.infer<typeof PlanItemStatusSchema>;

export const LessonProgressStatusSchema = z
  .enum(['unread', 'reading', 'completed'])
  .openapi('LessonProgressStatus');

export type LessonProgressStatus = z.infer<typeof LessonProgressStatusSchema>;

export const PlanItemSchema = z
  .object({
    id: z.string(),
    planId: z.string(),
    kind: PlanItemKindSchema,
    lessonId: z.string().nullable(),
    assignmentId: z.string().nullable(),
    title: z.string(),
    dueAt: z.string().nullable(),
    sortOrder: z.number().int(),
    status: PlanItemStatusSchema,
    createdAt: z.string(),
    lessonTitle: z.string().optional(),
    lessonTopic: z.string().optional(),
    assignmentStatus: z.string().optional(),
    homeworkTitle: z.string().optional(),
  })
  .openapi('PlanItem');

export type PlanItem = z.infer<typeof PlanItemSchema>;

export const StudyPlanSchema = z
  .object({
    id: z.string(),
    studentId: z.string(),
    teacherId: z.string().nullable(),
    title: z.string(),
    active: z.boolean(),
    createdAt: z.string(),
    items: z.array(PlanItemSchema),
  })
  .openapi('StudyPlan');

export type StudyPlan = z.infer<typeof StudyPlanSchema>;

export const LessonProgressSchema = z
  .object({
    userId: z.string(),
    lessonId: z.string(),
    status: LessonProgressStatusSchema,
    scrollPct: z.number().int(),
    bookmarks: z.array(z.unknown()),
    completedAt: z.string().nullable(),
    updatedAt: z.string().nullable(),
  })
  .openapi('LessonProgress');

export type LessonProgress = z.infer<typeof LessonProgressSchema>;

export const TeacherPlansQuerySchema = z.object({
  studentId: z.string().optional().openapi({ param: { name: 'studentId', in: 'query' } }),
});

export type TeacherPlansQuery = z.infer<typeof TeacherPlansQuerySchema>;

export const PlanIdParamSchema = z.object({
  planId: z
    .string()
    .trim()
    .min(1, 'Укажите идентификатор плана')
    .openapi({
      param: { name: 'planId', in: 'path' },
      example: '00000000-0000-0000-0000-000000000001',
    }),
});

export type PlanIdParam = z.infer<typeof PlanIdParamSchema>;

export const PlanItemParamsSchema = z.object({
  planId: z
    .string()
    .trim()
    .min(1, 'Укажите идентификатор плана')
    .openapi({
      param: { name: 'planId', in: 'path' },
      example: '00000000-0000-0000-0000-000000000001',
    }),
  itemId: z
    .string()
    .trim()
    .min(1, 'Укажите идентификатор пункта плана')
    .openapi({
      param: { name: 'itemId', in: 'path' },
      example: '00000000-0000-0000-0000-000000000002',
    }),
});

export type PlanItemParams = z.infer<typeof PlanItemParamsSchema>;

export const CreatePlanItemInputSchema = z
  .object({
    kind: PlanItemKindSchema,
    lessonId: z.string().nullable().optional(),
    assignmentId: z.string().nullable().optional(),
    title: z
      .string()
      .trim()
      .min(1, 'Укажите название пункта до 160 символов')
      .max(160, 'Укажите название пункта до 160 символов'),
    dueAt: z.string().nullable().optional(),
    sortOrder: z.number().int().optional(),
    status: PlanItemStatusSchema.optional(),
  })
  .openapi('CreatePlanItemInput');

export type CreatePlanItemInput = z.infer<typeof CreatePlanItemInputSchema>;

export const CreatePlanBodySchema = z
  .object({
    studentId: z.string().trim().min(1, 'Укажите ученика и название плана до 160 символов'),
    title: z
      .string()
      .trim()
      .min(1, 'Укажите ученика и название плана до 160 символов')
      .max(160, 'Укажите ученика и название плана до 160 символов'),
    active: z.boolean().optional(),
    items: z.array(CreatePlanItemInputSchema).max(100).optional(),
  })
  .openapi('CreatePlanBody');

export type CreatePlanBody = z.infer<typeof CreatePlanBodySchema>;

export const UpdatePlanBodySchema = z
  .object({
    id: z.string().optional(),
    title: z
      .string()
      .trim()
      .min(1, 'Укажите название плана до 160 символов')
      .max(160, 'Укажите название плана до 160 символов')
      .optional(),
    active: z.boolean().optional(),
  })
  .openapi('UpdatePlanBody');

export type UpdatePlanBody = z.infer<typeof UpdatePlanBodySchema>;

export const CreatePlanItemBodySchema = CreatePlanItemInputSchema.openapi('CreatePlanItemBody');

export type CreatePlanItemBody = z.infer<typeof CreatePlanItemBodySchema>;

export const UpdatePlanItemBodySchema = z
  .object({
    id: z.string().optional(),
    itemId: z.string().optional(),
    title: z
      .string()
      .trim()
      .min(1, 'Укажите название пункта до 160 символов')
      .max(160, 'Укажите название пункта до 160 символов')
      .optional(),
    dueAt: z.string().nullable().optional(),
    sortOrder: z.number().int().optional(),
    status: PlanItemStatusSchema.optional(),
  })
  .openapi('UpdatePlanItemBody');

export type UpdatePlanItemBody = z.infer<typeof UpdatePlanItemBodySchema>;

export const UpdateLessonProgressBodySchema = z
  .object({
    status: z.enum(['reading', 'completed']).optional(),
    scrollPct: z.number().optional(),
    bookmarks: z
      .array(z.unknown(), { error: 'Некорректный список закладок' })
      .max(50, 'Некорректный список закладок')
      .optional(),
  })
  .openapi('UpdateLessonProgressBody');

export type UpdateLessonProgressBody = z.infer<typeof UpdateLessonProgressBodySchema>;

export const MyPlanResponseSchema = z
  .object({
    plan: StudyPlanSchema.nullable(),
    plans: z.array(StudyPlanSchema),
  })
  .openapi('MyPlanResponse');

export type MyPlanResponse = z.infer<typeof MyPlanResponseSchema>;

export const PlansListResponseSchema = z
  .object({
    plans: z.array(StudyPlanSchema),
  })
  .openapi('PlansListResponse');

export type PlansListResponse = z.infer<typeof PlansListResponseSchema>;

export const PlanResponseSchema = z
  .object({
    plan: StudyPlanSchema,
  })
  .openapi('PlanResponse');

export type PlanResponse = z.infer<typeof PlanResponseSchema>;

export const PlanItemResponseSchema = z
  .object({
    item: PlanItemSchema,
  })
  .openapi('PlanItemResponse');

export type PlanItemResponse = z.infer<typeof PlanItemResponseSchema>;

export const LessonProgressResponseSchema = z
  .object({
    progress: LessonProgressSchema,
  })
  .openapi('LessonProgressResponse');

export type LessonProgressResponse = z.infer<typeof LessonProgressResponseSchema>;

export const getMyPlanRoute = createRoute({
  method: 'get',
  path: '/api/me/plan',
  tags: ['Plans'],
  summary: 'Учебный план текущего ученика',
  security: UserSecurity,
  responses: {
    200: jsonContent(MyPlanResponseSchema, 'Активный и все учебные планы ученика'),
    401: CommonErrorResponses[401],
  },
});

export const listTeacherPlansRoute = createRoute({
  method: 'get',
  path: '/api/teacher/plans',
  tags: ['Plans'],
  summary: 'Список учебных планов учеников',
  security: StaffSecurity,
  request: {
    query: TeacherPlansQuerySchema,
  },
  responses: {
    200: jsonContent(PlansListResponseSchema, 'Список учебных планов'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
  },
});

export const createTeacherPlanRoute = createRoute({
  method: 'post',
  path: '/api/teacher/plans',
  tags: ['Plans'],
  summary: 'Создать учебный план',
  security: StaffSecurity,
  request: {
    body: jsonBody(CreatePlanBodySchema, 'Параметры нового учебного плана'),
  },
  responses: {
    201: jsonContent(PlanResponseSchema, 'Учебный план создан'),
    ...CommonErrorResponses,
  },
});

export const updateTeacherPlanRoute = createRoute({
  method: 'put',
  path: '/api/teacher/plans/{id}',
  tags: ['Plans'],
  summary: 'Обновить учебный план',
  security: StaffSecurity,
  request: {
    params: IdParamSchema,
    body: jsonBody(UpdatePlanBodySchema, 'Обновлённые параметры плана'),
  },
  responses: {
    200: jsonContent(PlanResponseSchema, 'Учебный план обновлён'),
    ...CommonErrorResponses,
  },
});

export const deleteTeacherPlanRoute = createRoute({
  method: 'delete',
  path: '/api/teacher/plans/{id}',
  tags: ['Plans'],
  summary: 'Удалить учебный план',
  security: StaffSecurity,
  request: {
    params: IdParamSchema,
  },
  responses: {
    200: jsonContent(OkSchema, 'Учебный план удалён'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
    404: CommonErrorResponses[404],
  },
});

export const createPlanItemRoute = createRoute({
  method: 'post',
  path: '/api/teacher/plans/{planId}/items',
  tags: ['Plans'],
  summary: 'Добавить пункт в учебный план',
  security: StaffSecurity,
  request: {
    params: PlanIdParamSchema,
    body: jsonBody(CreatePlanItemBodySchema, 'Параметры нового пункта плана'),
  },
  responses: {
    201: jsonContent(PlanItemResponseSchema, 'Пункт плана добавлен'),
    ...CommonErrorResponses,
  },
});

export const updatePlanItemRoute = createRoute({
  method: 'put',
  path: '/api/teacher/plans/{planId}/items/{itemId}',
  tags: ['Plans'],
  summary: 'Обновить пункт учебного плана',
  security: StaffSecurity,
  request: {
    params: PlanItemParamsSchema,
    body: jsonBody(UpdatePlanItemBodySchema, 'Обновлённые параметры пункта плана'),
  },
  responses: {
    200: jsonContent(PlanItemResponseSchema, 'Пункт плана обновлён'),
    ...CommonErrorResponses,
  },
});

export const deletePlanItemRoute = createRoute({
  method: 'delete',
  path: '/api/teacher/plans/{planId}/items/{itemId}',
  tags: ['Plans'],
  summary: 'Удалить пункт учебного плана',
  security: StaffSecurity,
  request: {
    params: PlanItemParamsSchema,
  },
  responses: {
    200: jsonContent(OkSchema, 'Пункт плана удалён'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
    404: CommonErrorResponses[404],
  },
});

export const getLessonProgressRoute = createRoute({
  method: 'get',
  path: '/api/lessons/{id}/progress',
  tags: ['Plans'],
  summary: 'Получить прогресс по уроку',
  security: UserSecurity,
  request: {
    params: IdParamSchema,
  },
  responses: {
    200: jsonContent(LessonProgressResponseSchema, 'Прогресс по уроку'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
    404: CommonErrorResponses[404],
  },
});

export const updateLessonProgressRoute = createRoute({
  method: 'put',
  path: '/api/lessons/{id}/progress',
  tags: ['Plans'],
  summary: 'Сохранить прогресс и закладки по уроку',
  security: UserSecurity,
  request: {
    params: IdParamSchema,
    body: jsonBody(UpdateLessonProgressBodySchema, 'Обновлённый прогресс и закладки'),
  },
  responses: {
    200: jsonContent(LessonProgressResponseSchema, 'Прогресс по уроку сохранён'),
    ...CommonErrorResponses,
  },
});

// Type-only RPC contract derived purely from RouteConfig specs (never called at runtime; erased in client bundles).
function _rpcContract() {
  return new OpenAPIHono()
    .openapi(getMyPlanRoute, null as never)
    .openapi(listTeacherPlansRoute, null as never)
    .openapi(createTeacherPlanRoute, null as never)
    .openapi(updateTeacherPlanRoute, null as never)
    .openapi(deleteTeacherPlanRoute, null as never)
    .openapi(createPlanItemRoute, null as never)
    .openapi(updatePlanItemRoute, null as never)
    .openapi(deletePlanItemRoute, null as never)
    .openapi(getLessonProgressRoute, null as never)
    .openapi(updateLessonProgressRoute, null as never);
}

export type PlansRpcApp = ReturnType<typeof _rpcContract>;
