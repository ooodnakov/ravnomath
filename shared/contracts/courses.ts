import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import {
  CommonErrorResponses,
  ErrorSchema,
  IdParamSchema,
  OkSchema,
  StaffSecurity,
  jsonBody,
  jsonContent,
} from './common.ts';

export const CourseStatusSchema = z.enum(['active', 'draft', 'archived']).openapi('CourseStatus');
export type CourseStatus = z.infer<typeof CourseStatusSchema>;

export const CourseModuleNoteSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    topic: z.string(),
    summary: z.string(),
    order: z.number().int(),
  })
  .openapi('CourseModuleNote');

export type CourseModuleNote = z.infer<typeof CourseModuleNoteSchema>;

export const CourseModuleSchema = z
  .object({
    id: z.string(),
    courseId: z.string(),
    title: z.string(),
    topic: z.string(),
    sortOrder: z.number().int(),
    createdAt: z.string(),
    notes: z.array(CourseModuleNoteSchema).optional(),
  })
  .openapi('CourseModule');

export type CourseModule = z.infer<typeof CourseModuleSchema>;

export const CourseModuleWithNotesSchema = CourseModuleSchema.extend({
  notes: z.array(CourseModuleNoteSchema),
}).openapi('CourseModuleWithNotes');

export type CourseModuleWithNotes = z.infer<typeof CourseModuleWithNotesSchema>;

export const CourseSchema = z
  .object({
    id: z.string(),
    slug: z.string(),
    title: z.string(),
    description: z.string(),
    gradeRange: z.string(),
    status: CourseStatusSchema,
    ownerId: z.string().nullable(),
    createdAt: z.string(),
    modules: z.array(CourseModuleSchema),
  })
  .openapi('Course');

export type Course = z.infer<typeof CourseSchema>;

export const CourseDetailSchema = CourseSchema.extend({
  modules: z.array(CourseModuleWithNotesSchema),
}).openapi('CourseDetail');

export type CourseDetail = z.infer<typeof CourseDetailSchema>;

export const CreateCourseBodySchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, 'Укажите название курса до 160 символов')
      .max(160, 'Укажите название курса до 160 символов'),
    slug: z.string().max(80).optional(),
    description: z.string().max(2000).optional(),
    gradeRange: z.string().max(40).optional(),
    status: CourseStatusSchema.optional(),
  })
  .openapi('CreateCourseBody');

export type CreateCourseBody = z.infer<typeof CreateCourseBodySchema>;

export const UpdateCourseBodySchema = z
  .object({
    id: z.string().optional(),
    title: z
      .string()
      .trim()
      .min(1, 'Укажите название курса до 160 символов')
      .max(160, 'Укажите название курса до 160 символов')
      .optional(),
    description: z.string().max(2000).optional(),
    gradeRange: z.string().max(40).optional(),
    status: CourseStatusSchema.optional(),
  })
  .openapi('UpdateCourseBody');

export type UpdateCourseBody = z.infer<typeof UpdateCourseBodySchema>;

export const CreateCourseModuleBodySchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, 'Укажите название модуля до 160 символов')
      .max(160, 'Укажите название модуля до 160 символов'),
    topic: z.string().max(60).optional(),
    sortOrder: z.number().int().optional(),
  })
  .openapi('CreateCourseModuleBody');

export type CreateCourseModuleBody = z.infer<typeof CreateCourseModuleBodySchema>;

export const UpdateCourseModuleBodySchema = z
  .object({
    title: z
      .string({ error: 'Укажите название модуля до 160 символов' })
      .trim()
      .min(1, 'Укажите название модуля до 160 символов')
      .max(160, 'Укажите название модуля до 160 символов')
      .optional(),
    topic: z
      .string({ error: 'Тема модуля должна быть строкой до 60 символов' })
      .trim()
      .max(60, 'Тема модуля должна быть строкой до 60 символов')
      .optional(),
    sortOrder: z
      .number({ error: 'Порядок сортировки должен быть целым числом' })
      .int('Порядок сортировки должен быть целым числом')
      .optional(),
  })
  .openapi('UpdateCourseModuleBody');

export type UpdateCourseModuleBody = z.infer<typeof UpdateCourseModuleBodySchema>;

export const CourseModuleParamsSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1, 'Укажите идентификатор курса')
    .openapi({ param: { name: 'id', in: 'path' } }),
  moduleId: z
    .string()
    .trim()
    .min(1, 'Укажите идентификатор модуля')
    .openapi({ param: { name: 'moduleId', in: 'path' } }),
});

export type CourseModuleParams = z.infer<typeof CourseModuleParamsSchema>;

export const CoursesListResponseSchema = z
  .object({
    courses: z.array(CourseSchema),
  })
  .openapi('CoursesListResponse');

export type CoursesListResponse = z.infer<typeof CoursesListResponseSchema>;

export const CourseResponseSchema = z
  .object({
    course: CourseSchema,
  })
  .openapi('CourseResponse');

export type CourseResponse = z.infer<typeof CourseResponseSchema>;

export const CourseDetailResponseSchema = z
  .object({
    course: CourseDetailSchema,
  })
  .openapi('CourseDetailResponse');

export type CourseDetailResponse = z.infer<typeof CourseDetailResponseSchema>;

export const CourseModuleResponseSchema = z
  .object({
    module: CourseModuleSchema,
  })
  .openapi('CourseModuleResponse');

export type CourseModuleResponse = z.infer<typeof CourseModuleResponseSchema>;

export const listCoursesRoute = createRoute({
  method: 'get',
  path: '/api/courses',
  tags: ['Courses'],
  summary: 'Список доступных курсов',
  security: StaffSecurity,
  responses: {
    200: jsonContent(CoursesListResponseSchema, 'Список курсов'),
    401: CommonErrorResponses[401],
  },
});

export const getCourseRoute = createRoute({
  method: 'get',
  path: '/api/courses/{id}',
  tags: ['Courses'],
  summary: 'Карточка курса с модулями и уроками',
  security: StaffSecurity,
  request: {
    params: IdParamSchema,
  },
  responses: {
    200: jsonContent(CourseDetailResponseSchema, 'Курс найден'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
    404: CommonErrorResponses[404],
  },
});

export const createCourseRoute = createRoute({
  method: 'post',
  path: '/api/courses',
  tags: ['Courses'],
  summary: 'Создать курс',
  security: StaffSecurity,
  request: {
    body: jsonBody(CreateCourseBodySchema, 'Параметры нового курса'),
  },
  responses: {
    201: jsonContent(CourseResponseSchema, 'Курс создан'),
    400: CommonErrorResponses[400],
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
    409: jsonContent(ErrorSchema, 'Курс с таким slug уже существует'),
  },
});

export const updateCourseRoute = createRoute({
  method: 'put',
  path: '/api/courses/{id}',
  tags: ['Courses'],
  summary: 'Обновить курс',
  security: StaffSecurity,
  request: {
    params: IdParamSchema,
    body: jsonBody(UpdateCourseBodySchema, 'Обновлённые параметры курса'),
  },
  responses: {
    200: jsonContent(CourseResponseSchema, 'Курс обновлён'),
    ...CommonErrorResponses,
  },
});

export const deleteCourseRoute = createRoute({
  method: 'delete',
  path: '/api/courses/{id}',
  tags: ['Courses'],
  summary: 'Удалить курс',
  security: StaffSecurity,
  request: {
    params: IdParamSchema,
  },
  responses: {
    200: jsonContent(OkSchema, 'Курс удалён'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
    404: CommonErrorResponses[404],
  },
});

export const createCourseModuleRoute = createRoute({
  method: 'post',
  path: '/api/courses/{id}/modules',
  tags: ['Courses'],
  summary: 'Создать модуль курса',
  security: StaffSecurity,
  request: {
    params: IdParamSchema,
    body: jsonBody(CreateCourseModuleBodySchema, 'Параметры нового модуля'),
  },
  responses: {
    201: jsonContent(CourseModuleResponseSchema, 'Модуль создан'),
    ...CommonErrorResponses,
  },
});

export const updateCourseModuleRoute = createRoute({
  method: 'put',
  path: '/api/courses/{id}/modules/{moduleId}',
  tags: ['Courses'],
  summary: 'Обновить модуль курса',
  security: StaffSecurity,
  request: {
    params: CourseModuleParamsSchema,
    body: jsonBody(UpdateCourseModuleBodySchema, 'Обновлённые параметры модуля'),
  },
  responses: {
    200: jsonContent(CourseModuleResponseSchema, 'Модуль обновлён'),
    ...CommonErrorResponses,
  },
});

export const deleteCourseModuleRoute = createRoute({
  method: 'delete',
  path: '/api/courses/{id}/modules/{moduleId}',
  tags: ['Courses'],
  summary: 'Удалить модуль курса',
  security: StaffSecurity,
  request: {
    params: CourseModuleParamsSchema,
  },
  responses: {
    200: jsonContent(OkSchema, 'Модуль удалён'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
    404: CommonErrorResponses[404],
  },
});

// Type-only RPC contract derived purely from RouteConfig specs (never called at runtime; erased in client bundles).
function _rpcContract() {
  return new OpenAPIHono()
    .openapi(listCoursesRoute, null as never)
    .openapi(getCourseRoute, null as never)
    .openapi(createCourseRoute, null as never)
    .openapi(updateCourseRoute, null as never)
    .openapi(deleteCourseRoute, null as never)
    .openapi(createCourseModuleRoute, null as never)
    .openapi(updateCourseModuleRoute, null as never)
    .openapi(deleteCourseModuleRoute, null as never);
}

export type CoursesRpcApp = ReturnType<typeof _rpcContract>;
