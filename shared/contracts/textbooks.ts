import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import {
  AdminSecurity,
  CommonErrorResponses,
  ErrorSchema,
  IdParamSchema,
  OkSchema,
  StaffSecurity,
  jsonBody,
  jsonContent,
} from './common.ts';

export const TEXTBOOK_ID_RE = /^[a-z0-9][a-z0-9_-]{0,79}$/;

export const NoteTextbookRefInputSchema = z
  .object({
    textbookId: z
      .string({ error: 'Укажите идентификатор учебника' })
      .trim()
      .regex(
        TEXTBOOK_ID_RE,
        'Идентификатор учебника должен содержать строчные латинские буквы, цифры, дефис или подчёркивание',
      ),
    section: z
      .string()
      .trim()
      .max(200, 'Раздел учебника не должен превышать 200 символов')
      .optional(),
    pages: z
      .string()
      .trim()
      .max(80, 'Страницы не должны превышать 80 символов')
      .optional(),
  })
  .openapi('NoteTextbookRefInput');

export type NoteTextbookRefInput = z.infer<typeof NoteTextbookRefInputSchema>;

export const NoteTextbookRefSchema = z
  .object({
    textbookId: z.string(),
    title: z.string(),
    authors: z.string(),
    grade: z.string(),
    year: z.number().int().nullable(),
    subject: z.string(),
    publisher: z.string(),
    url: z.string(),
    section: z.string(),
    pages: z.string(),
    questionCount: z.number().int().nonnegative().optional(),
  })
  .openapi('NoteTextbookRef');

export type NoteTextbookRef = z.infer<typeof NoteTextbookRefSchema>;

export const TextbookLessonLinkSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    topic: z.string(),
    section: z.string(),
    pages: z.string(),
  })
  .openapi('TextbookLessonLink');

export type TextbookLessonLink = z.infer<typeof TextbookLessonLinkSchema>;

export const TextbookSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    authors: z.string(),
    grade: z.string(),
    year: z.number().int().nullable(),
    subject: z.string(),
    publisher: z.string(),
    url: z.string(),
    sortOrder: z.number().int(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi('Textbook');

export type Textbook = z.infer<typeof TextbookSchema>;

export const TextbookWithLessonsSchema = TextbookSchema.extend({
  lessonCount: z.number().int().nonnegative(),
  questionCount: z.number().int().nonnegative().optional(),
  lessons: z.array(TextbookLessonLinkSchema),
}).openapi('TextbookWithLessons');

export type TextbookWithLessons = z.infer<typeof TextbookWithLessonsSchema>;

export const TextbookWriteBodySchema = z
  .object({
    id: z
      .string()
      .trim()
      .regex(
        TEXTBOOK_ID_RE,
        'Идентификатор учебника должен содержать строчные латинские буквы, цифры, дефис или подчёркивание',
      )
      .optional(),
    title: z
      .string({ error: 'Укажите название учебника до 240 символов' })
      .trim()
      .min(1, 'Укажите название учебника до 240 символов')
      .max(240, 'Укажите название учебника до 240 символов'),
    authors: z
      .string()
      .trim()
      .max(240, 'Поле авторов не должно превышать 240 символов')
      .optional(),
    grade: z
      .string()
      .trim()
      .max(60, 'Поле класса не должно превышать 60 символов')
      .optional(),
    year: z
      .number({ error: 'Год издания должен быть целым числом' })
      .int('Год издания должен быть целым числом')
      .min(1800, 'Укажите год издания от 1800 до 2100')
      .max(2100, 'Укажите год издания от 1800 до 2100')
      .nullable()
      .optional(),
    subject: z
      .string()
      .trim()
      .max(80, 'Предмет не должен превышать 80 символов')
      .optional(),
    publisher: z
      .string()
      .trim()
      .max(160, 'Издательство не должно превышать 160 символов')
      .optional(),
    url: z
      .string()
      .trim()
      .max(500, 'Ссылка не должна превышать 500 символов')
      .refine((v) => v === '' || /^https?:\/\//i.test(v), 'Ссылка должна начинаться с http:// или https://')
      .optional(),
    sortOrder: z
      .number({ error: 'Порядок должен быть целым числом от -100000 до 100000' })
      .int('Порядок должен быть целым числом от -100000 до 100000')
      .min(-100000, 'Порядок должен быть целым числом от -100000 до 100000')
      .max(100000, 'Порядок должен быть целым числом от -100000 до 100000')
      .optional(),
  })
  .openapi('TextbookWriteBody');

export type TextbookWriteBody = z.infer<typeof TextbookWriteBodySchema>;

export const TextbooksListResponseSchema = z
  .object({
    textbooks: z.array(TextbookWithLessonsSchema),
  })
  .openapi('TextbooksListResponse');

export type TextbooksListResponse = z.infer<typeof TextbooksListResponseSchema>;

export const TextbookResponseSchema = z
  .object({
    textbook: TextbookWithLessonsSchema,
  })
  .openapi('TextbookResponse');

export type TextbookResponse = z.infer<typeof TextbookResponseSchema>;

export const TextbookSectionSummarySchema = z
  .object({
    sectionRef: z.string(),
    questionCount: z.number().int().nonnegative(),
    autoCount: z.number().int().nonnegative(),
    topics: z.array(z.string()),
  })
  .openapi('TextbookSectionSummary');

export type TextbookSectionSummary = z.infer<typeof TextbookSectionSummarySchema>;

export const TextbookSectionsResponseSchema = z
  .object({
    textbookId: z.string(),
    sections: z.array(TextbookSectionSummarySchema),
  })
  .openapi('TextbookSectionsResponse');

export type TextbookSectionsResponse = z.infer<typeof TextbookSectionsResponseSchema>;

export const listPublicTextbooksRoute = createRoute({
  method: 'get',
  path: '/api/textbooks',
  tags: ['Textbooks'],
  summary: 'Каталог учебников и связанных уроков',
  responses: {
    200: jsonContent(TextbooksListResponseSchema, 'Список учебников'),
  },
});

export const listTextbookSectionsRoute = createRoute({
  method: 'get',
  path: '/api/textbooks/{id}/sections',
  tags: ['Textbooks'],
  summary: 'Параграфы и разделы учебника с количеством задач в банке',
  request: {
    params: IdParamSchema,
  },
  responses: {
    200: jsonContent(TextbookSectionsResponseSchema, 'Список разделов учебника'),
    400: CommonErrorResponses[400],
    404: CommonErrorResponses[404],
  },
});

export const listTeacherTextbooksRoute = createRoute({
  method: 'get',
  path: '/api/teacher/textbooks',
  tags: ['Textbooks'],
  summary: 'Список учебников для преподавателя',
  security: StaffSecurity,
  responses: {
    200: jsonContent(TextbooksListResponseSchema, 'Список учебников'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
  },
});

export const createTeacherTextbookRoute = createRoute({
  method: 'post',
  path: '/api/teacher/textbooks',
  tags: ['Textbooks'],
  summary: 'Добавить учебник (преподаватель)',
  security: StaffSecurity,
  request: {
    body: jsonBody(TextbookWriteBodySchema, 'Данные учебника'),
  },
  responses: {
    201: jsonContent(TextbookResponseSchema, 'Учебник добавлен'),
    400: CommonErrorResponses[400],
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
    409: jsonContent(ErrorSchema, 'Учебник с таким идентификатором уже существует'),
  },
});

export const createAdminTextbookRoute = createRoute({
  method: 'post',
  path: '/api/admin/textbooks',
  tags: ['Textbooks'],
  summary: 'Добавить учебник (администратор)',
  security: AdminSecurity,
  request: {
    body: jsonBody(TextbookWriteBodySchema, 'Данные учебника'),
  },
  responses: {
    201: jsonContent(TextbookResponseSchema, 'Учебник добавлен'),
    400: CommonErrorResponses[400],
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
    409: jsonContent(ErrorSchema, 'Учебник с таким идентификатором уже существует'),
  },
});

export const updateAdminTextbookRoute = createRoute({
  method: 'put',
  path: '/api/admin/textbooks/{id}',
  tags: ['Textbooks'],
  summary: 'Обновить учебник (администратор)',
  security: AdminSecurity,
  request: {
    params: IdParamSchema,
    body: jsonBody(TextbookWriteBodySchema, 'Обновлённые данные учебника'),
  },
  responses: {
    200: jsonContent(TextbookResponseSchema, 'Учебник обновлён'),
    ...CommonErrorResponses,
  },
});

export const deleteAdminTextbookRoute = createRoute({
  method: 'delete',
  path: '/api/admin/textbooks/{id}',
  tags: ['Textbooks'],
  summary: 'Удалить учебник (администратор)',
  security: AdminSecurity,
  request: {
    params: IdParamSchema,
  },
  responses: {
    200: jsonContent(OkSchema, 'Учебник удалён'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
    404: CommonErrorResponses[404],
  },
});

function _rpcContract() {
  return new OpenAPIHono()
    .openapi(listPublicTextbooksRoute, null as never)
    .openapi(listTextbookSectionsRoute, null as never)
    .openapi(listTeacherTextbooksRoute, null as never)
    .openapi(createTeacherTextbookRoute, null as never)
    .openapi(createAdminTextbookRoute, null as never)
    .openapi(updateAdminTextbookRoute, null as never)
    .openapi(deleteAdminTextbookRoute, null as never);
}

export type TextbooksRpcApp = ReturnType<typeof _rpcContract>;
