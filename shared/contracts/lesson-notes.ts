import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import {
  CommonErrorResponses,
  IdParamSchema,
  OkSchema,
  jsonBody,
  jsonContent,
} from './common.ts';

const UserSecurity: Array<Record<string, string[]>> = [{ cookieAuth: [] }];

export const LessonNoteSchema = z
  .object({
    id: z.string(),
    noteId: z.string(),
    content: z.string(),
    quote: z.string(),
    prefix: z.string(),
    suffix: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi('LessonNote');

export type LessonNote = z.infer<typeof LessonNoteSchema>;

export const MyLessonNoteSchema = LessonNoteSchema.extend({
  lessonTitle: z.string(),
  lessonTopic: z.string(),
}).openapi('MyLessonNote');

export type MyLessonNote = z.infer<typeof MyLessonNoteSchema>;

export const CreateLessonNoteBodySchema = z
  .object({
    content: z
      .string({ error: 'Укажите текст заметки от 1 до 5000 символов' })
      .trim()
      .min(1, 'Текст заметки должен содержать от 1 до 5000 символов')
      .max(5000, 'Текст заметки должен содержать от 1 до 5000 символов'),
    quote: z.string().optional(),
    prefix: z.string().optional(),
    suffix: z.string().optional(),
  })
  .openapi('CreateLessonNoteBody');

export type CreateLessonNoteBody = z.infer<typeof CreateLessonNoteBodySchema>;

export const UpdateLessonNoteBodySchema = z
  .object({
    content: z
      .string({ error: 'Укажите текст заметки от 1 до 5000 символов' })
      .trim()
      .min(1, 'Текст заметки должен содержать от 1 до 5000 символов')
      .max(5000, 'Текст заметки должен содержать от 1 до 5000 символов'),
  })
  .openapi('UpdateLessonNoteBody');

export type UpdateLessonNoteBody = z.infer<typeof UpdateLessonNoteBodySchema>;

export const MyLessonNotesListResponseSchema = z
  .object({
    notes: z.array(MyLessonNoteSchema),
  })
  .openapi('MyLessonNotesListResponse');

export type MyLessonNotesListResponse = z.infer<typeof MyLessonNotesListResponseSchema>;

export const LessonNotesListResponseSchema = z
  .object({
    notes: z.array(LessonNoteSchema),
  })
  .openapi('LessonNotesListResponse');

export type LessonNotesListResponse = z.infer<typeof LessonNotesListResponseSchema>;

export const LessonNoteResponseSchema = z
  .object({
    note: LessonNoteSchema,
  })
  .openapi('LessonNoteResponse');

export type LessonNoteResponse = z.infer<typeof LessonNoteResponseSchema>;

export const listMyLessonNotesRoute = createRoute({
  method: 'get',
  path: '/api/me/lesson-notes',
  tags: ['Lesson Notes'],
  summary: 'Список всех личных заметок пользователя по урокам',
  security: UserSecurity,
  responses: {
    200: jsonContent(MyLessonNotesListResponseSchema, 'Список заметок пользователя'),
    401: CommonErrorResponses[401],
  },
});

export const listLessonNotesRoute = createRoute({
  method: 'get',
  path: '/api/lessons/{id}/notes',
  tags: ['Lesson Notes'],
  summary: 'Список личных заметок к уроку',
  security: UserSecurity,
  request: {
    params: IdParamSchema,
  },
  responses: {
    200: jsonContent(LessonNotesListResponseSchema, 'Список заметок к уроку'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
    404: CommonErrorResponses[404],
  },
});

export const createLessonNoteRoute = createRoute({
  method: 'post',
  path: '/api/lessons/{id}/notes',
  tags: ['Lesson Notes'],
  summary: 'Создать личную заметку к уроку',
  security: UserSecurity,
  request: {
    params: IdParamSchema,
    body: jsonBody(CreateLessonNoteBodySchema, 'Текст и якорь заметки'),
  },
  responses: {
    201: jsonContent(LessonNoteResponseSchema, 'Заметка создана'),
    ...CommonErrorResponses,
  },
});

export const updateLessonNoteRoute = createRoute({
  method: 'patch',
  path: '/api/lesson-notes/{id}',
  tags: ['Lesson Notes'],
  summary: 'Обновить личную заметку к уроку',
  security: UserSecurity,
  request: {
    params: IdParamSchema,
    body: jsonBody(UpdateLessonNoteBodySchema, 'Обновлённый текст заметки'),
  },
  responses: {
    200: jsonContent(LessonNoteResponseSchema, 'Заметка обновлена'),
    400: CommonErrorResponses[400],
    401: CommonErrorResponses[401],
    404: CommonErrorResponses[404],
  },
});

export const deleteLessonNoteRoute = createRoute({
  method: 'delete',
  path: '/api/lesson-notes/{id}',
  tags: ['Lesson Notes'],
  summary: 'Удалить личную заметку к уроку',
  security: UserSecurity,
  request: {
    params: IdParamSchema,
  },
  responses: {
    200: jsonContent(OkSchema, 'Заметка удалена'),
    401: CommonErrorResponses[401],
    404: CommonErrorResponses[404],
  },
});

// Type-only RPC contract derived purely from RouteConfig specs (never called at runtime; erased in client bundles).
function _rpcContract() {
  return new OpenAPIHono()
    .openapi(listMyLessonNotesRoute, null as never)
    .openapi(listLessonNotesRoute, null as never)
    .openapi(createLessonNoteRoute, null as never)
    .openapi(updateLessonNoteRoute, null as never)
    .openapi(deleteLessonNoteRoute, null as never);
}

export type LessonNotesRpcApp = ReturnType<typeof _rpcContract>;
