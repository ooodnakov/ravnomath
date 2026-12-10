import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import {
  AdminSecurity,
  CommonErrorResponses,
  IdParamSchema,
  OkSchema,
  StaffSecurity,
  jsonBody,
  jsonContent,
} from './common.ts';
import { NoteTextbookRefInputSchema, NoteTextbookRefSchema } from './textbooks.ts';

export const NoteSourceSchema = z.enum(['repo', 'db']).openapi('NoteSource');
export type NoteSource = z.infer<typeof NoteSourceSchema>;

export const NoteSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    topic: z.string(),
    summary: z.string(),
    content: z.string(),
    order: z.number().int(),
    grade: z.number().int().min(5).max(11).nullable(),
    subject: z.string(),
    sectionCount: z.number().int().min(0).optional(),
    source: NoteSourceSchema,
    moduleId: z.string().nullable(),
    isPublic: z.boolean().optional(),
    createdBy: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
    textbooks: z.array(NoteTextbookRefSchema).optional(),
  })
  .openapi('Note');

export type Note = z.infer<typeof NoteSchema>;

export const NoteWriteBodySchema = z
  .object({
    id: z.string().max(160).optional(),
    title: z
      .string()
      .trim()
      .min(1, 'Укажите название конспекта до 160 символов')
      .max(160, 'Укажите название конспекта до 160 символов'),
    topic: z.string().trim().max(60, 'Тема должна быть строкой до 60 символов').optional(),
    summary: z.string().trim().max(300, 'Краткое описание должно быть до 300 символов').optional(),
    content: z
      .string()
      .refine((v) => v.trim().length > 0, 'Добавьте текст конспекта')
      .max(40000, 'Текст конспекта слишком длинный'),
    order: z
      .number()
      .min(-100000, 'Порядок должен быть числом от -100000 до 100000')
      .max(100000, 'Порядок должен быть числом от -100000 до 100000')
      .nullable()
      .optional(),
    grade: z
      .number()
      .int('Класс должен быть целым числом от 5 до 11')
      .min(5, 'Класс должен быть целым числом от 5 до 11')
      .max(11, 'Класс должен быть целым числом от 5 до 11')
      .nullable()
      .optional(),
    subject: z.string().trim().max(80, 'Предмет должен быть строкой до 80 символов').optional(),
    source: NoteSourceSchema.optional(),
    moduleId: z.string().nullable().optional(),
    isPublic: z.boolean().optional(),
    visibility: z.enum(['public', 'private']).optional(),
    upsert: z.boolean().optional(),
    textbooks: z.array(NoteTextbookRefInputSchema).max(20).optional(),
  })
  .openapi('NoteWriteBody');

export type NoteWriteBody = z.infer<typeof NoteWriteBodySchema>;

export const NotesListResponseSchema = z
  .object({
    notes: z.array(NoteSchema),
  })
  .openapi('NotesListResponse');

export type NotesListResponse = z.infer<typeof NotesListResponseSchema>;

export const NoteResponseSchema = z
  .object({
    note: NoteSchema,
  })
  .openapi('NoteResponse');

export type NoteResponse = z.infer<typeof NoteResponseSchema>;

export const listTeacherNotesRoute = createRoute({
  method: 'get',
  path: '/api/teacher/notes',
  tags: ['Notes'],
  summary: 'Список уроков для преподавателя',
  security: StaffSecurity,
  responses: {
    200: jsonContent(NotesListResponseSchema, 'Список уроков'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
  },
});

export const createTeacherNoteRoute = createRoute({
  method: 'post',
  path: '/api/teacher/notes',
  tags: ['Notes'],
  summary: 'Создать урок (преподаватель)',
  security: StaffSecurity,
  request: {
    body: jsonBody(NoteWriteBodySchema, 'Данные урока'),
  },
  responses: {
    201: jsonContent(NoteResponseSchema, 'Урок создан'),
    400: CommonErrorResponses[400],
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
  },
});

export const updateTeacherNoteRoute = createRoute({
  method: 'put',
  path: '/api/teacher/notes/{id}',
  tags: ['Notes'],
  summary: 'Обновить урок (преподаватель)',
  security: StaffSecurity,
  request: {
    params: IdParamSchema,
    body: jsonBody(NoteWriteBodySchema, 'Обновлённые данные урока'),
  },
  responses: {
    200: jsonContent(NoteResponseSchema, 'Урок обновлён'),
    ...CommonErrorResponses,
  },
});

export const deleteTeacherNoteRoute = createRoute({
  method: 'delete',
  path: '/api/teacher/notes/{id}',
  tags: ['Notes'],
  summary: 'Удалить урок (преподаватель)',
  security: StaffSecurity,
  request: {
    params: IdParamSchema,
  },
  responses: {
    200: jsonContent(OkSchema, 'Урок удалён'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
    404: CommonErrorResponses[404],
  },
});

export const listAdminNotesRoute = createRoute({
  method: 'get',
  path: '/api/admin/notes',
  tags: ['Notes'],
  summary: 'Список уроков для администратора',
  security: AdminSecurity,
  responses: {
    200: jsonContent(NotesListResponseSchema, 'Список уроков'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
  },
});

export const createAdminNoteRoute = createRoute({
  method: 'post',
  path: '/api/admin/notes',
  tags: ['Notes'],
  summary: 'Создать урок (администратор)',
  security: AdminSecurity,
  request: {
    body: jsonBody(NoteWriteBodySchema, 'Данные урока'),
  },
  responses: {
    201: jsonContent(NoteResponseSchema, 'Урок создан'),
    400: CommonErrorResponses[400],
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
  },
});

export const updateAdminNoteRoute = createRoute({
  method: 'put',
  path: '/api/admin/notes/{id}',
  tags: ['Notes'],
  summary: 'Обновить урок (администратор)',
  security: AdminSecurity,
  request: {
    params: IdParamSchema,
    body: jsonBody(NoteWriteBodySchema, 'Обновлённые данные урока'),
  },
  responses: {
    200: jsonContent(NoteResponseSchema, 'Урок обновлён'),
    ...CommonErrorResponses,
  },
});

export const deleteAdminNoteRoute = createRoute({
  method: 'delete',
  path: '/api/admin/notes/{id}',
  tags: ['Notes'],
  summary: 'Удалить урок (администратор)',
  security: AdminSecurity,
  request: {
    params: IdParamSchema,
  },
  responses: {
    200: jsonContent(OkSchema, 'Урок удалён'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
    404: CommonErrorResponses[404],
  },
});

// Type-only RPC contract derived purely from RouteConfig specs (never called at runtime; erased in client bundles).
function _rpcContract() {
  return new OpenAPIHono()
    .openapi(listTeacherNotesRoute, null as never)
    .openapi(createTeacherNoteRoute, null as never)
    .openapi(updateTeacherNoteRoute, null as never)
    .openapi(deleteTeacherNoteRoute, null as never)
    .openapi(listAdminNotesRoute, null as never)
    .openapi(createAdminNoteRoute, null as never)
    .openapi(updateAdminNoteRoute, null as never)
    .openapi(deleteAdminNoteRoute, null as never);
}

export type NotesRpcApp = ReturnType<typeof _rpcContract>;
