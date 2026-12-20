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
import { AnswerValueSchema, QuestionVisualSchema } from './homework.ts';
import { TEXTBOOK_ID_RE } from './textbooks.ts';

export const BankQuestionTypeSchema = z
  .enum([
    'choice',
    'multi_choice',
    'number',
    'number_set',
    'fraction',
    'interval',
    'expression',
    'matching',
    'open',
  ])
  .openapi('BankQuestionType');

export type BankQuestionType = z.infer<typeof BankQuestionTypeSchema>;

export const BankLeafQuestionSchema = z
  .object({
    id: z.string(),
    type: BankQuestionTypeSchema,
    prompt: z.string(),
    number: z.string().optional(),
    displayNumber: z.string().optional(),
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
  .openapi('BankLeafQuestion');

export type BankLeafQuestion = z.infer<typeof BankLeafQuestionSchema>;

export const BankQuestionSchema = z
  .object({
    id: z.string(),
    type: z.union([BankQuestionTypeSchema, z.literal('group')]),
    prompt: z.string(),
    number: z.string().optional(),
    displayNumber: z.string().optional(),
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
    subquestions: z.array(BankLeafQuestionSchema).optional(),
  })
  .openapi('BankQuestion');

export type BankQuestion = z.infer<typeof BankQuestionSchema>;

export const BankLeafQuestionInputSchema = z.object({
  id: z.string().optional(),
  type: BankQuestionTypeSchema.optional(),
  prompt: z.string(),
  number: z.string().optional(),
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
});

export const BankQuestionInputSchema = z
  .object({
    id: z.string().optional(),
    type: z.union([BankQuestionTypeSchema, z.literal('group')]).optional(),
    prompt: z.string(),
    number: z.string().optional(),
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
    subquestions: z.array(BankLeafQuestionInputSchema).optional(),
  })
  .openapi('BankQuestionInput');

export type BankQuestionInput = z.infer<typeof BankQuestionInputSchema>;

export const BankItemTextbookSummarySchema = z
  .object({
    id: z.string(),
    title: z.string(),
    authors: z.string(),
    grade: z.string(),
    year: z.number().int().nullable(),
  })
  .openapi('BankItemTextbookSummary');

export type BankItemTextbookSummary = z.infer<typeof BankItemTextbookSummarySchema>;

export const QuestionBankItemSchema = z
  .object({
    id: z.string(),
    topic: z.string(),
    difficulty: z.number().int(),
    grade: z.number().int().min(5).max(11).nullable(),
    subject: z.string(),
    tags: z.array(z.string()),
    source: z.string(),
    fingerprint: z.string().nullable(),
    verified: z.boolean(),
    textbookId: z.string().nullable(),
    sectionRef: z.string().nullable(),
    exerciseNumber: z.string().nullable(),
    textbook: BankItemTextbookSummarySchema.nullable().optional(),
    question: BankQuestionSchema,
    createdBy: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi('QuestionBankItem');

export type QuestionBankItem = z.infer<typeof QuestionBankItemSchema>;

export const BankListQuerySchema = z.object({
  topic: z.string().optional().openapi({ param: { name: 'topic', in: 'query' } }),
  grade: z.string().optional().openapi({ param: { name: 'grade', in: 'query' } }),
  subject: z.string().optional().openapi({ param: { name: 'subject', in: 'query' } }),
  difficulty: z.string().optional().openapi({ param: { name: 'difficulty', in: 'query' } }),
  tag: z.string().optional().openapi({ param: { name: 'tag', in: 'query' } }),
  source: z.string().optional().openapi({ param: { name: 'source', in: 'query' } }),
  textbookId: z.string().optional().openapi({ param: { name: 'textbookId', in: 'query' } }),
  sectionRef: z.string().optional().openapi({ param: { name: 'sectionRef', in: 'query' } }),
  verified: z.string().optional().openapi({ param: { name: 'verified', in: 'query' } }),
  q: z.string().optional().openapi({ param: { name: 'q', in: 'query' } }),
  limit: z.string().optional().openapi({ param: { name: 'limit', in: 'query' } }),
  offset: z.string().optional().openapi({ param: { name: 'offset', in: 'query' } }),
});

export type BankListQuery = z.infer<typeof BankListQuerySchema>;

const BankMetadataInputFields = {
  grade: z
    .number()
    .int('Класс должен быть целым числом от 5 до 11')
    .min(5, 'Класс должен быть целым числом от 5 до 11')
    .max(11, 'Класс должен быть целым числом от 5 до 11')
    .nullable()
    .optional(),
  subject: z.string().max(80, 'Предмет должен быть строкой до 80 символов').optional(),
  tags: z
    .array(z.string().max(40, 'Тег должен быть строкой до 40 символов'))
    .max(20, 'Можно указать не более 20 тегов')
    .optional(),
  source: z.string().max(60, 'Источник должен быть строкой до 60 символов').optional(),
  fingerprint: z.string().max(80, 'Отпечаток задания должен быть строкой до 80 символов').nullable().optional(),
  verified: z.boolean().optional(),
  textbookId: z
    .string()
    .trim()
    .refine(
      (v) => v === '' || TEXTBOOK_ID_RE.test(v.toLowerCase()),
      'Идентификатор учебника должен содержать строчные латинские буквы, цифры, дефис или подчёркивание',
    )
    .nullable()
    .optional(),
  sectionRef: z
    .string()
    .max(200, 'Раздел учебника должен быть строкой до 200 символов')
    .nullable()
    .optional(),
  exerciseNumber: z
    .string()
    .max(60, 'Номер задачи должен быть строкой до 60 символов')
    .nullable()
    .optional(),
};

export const CreateBankItemBodySchema = z
  .object({
    topic: z.string().max(60, 'Тема должна быть строкой до 60 символов').optional(),
    difficulty: z
      .number()
      .int('Сложность должна быть целым числом от 1 до 5')
      .min(1, 'Сложность должна быть целым числом от 1 до 5')
      .max(5, 'Сложность должна быть целым числом от 1 до 5')
      .optional(),
    ...BankMetadataInputFields,
    question: BankQuestionInputSchema,
  })
  .openapi('CreateBankItemBody');

export type CreateBankItemBody = z.infer<typeof CreateBankItemBodySchema>;

export const UpdateBankItemBodySchema = z
  .object({
    topic: z.string().max(60, 'Тема должна быть строкой до 60 символов').optional(),
    difficulty: z
      .number()
      .int('Сложность должна быть целым числом от 1 до 5')
      .min(1, 'Сложность должна быть целым числом от 1 до 5')
      .max(5, 'Сложность должна быть целым числом от 1 до 5')
      .optional(),
    ...BankMetadataInputFields,
    question: BankQuestionInputSchema.optional(),
  })
  .openapi('UpdateBankItemBody');

export type UpdateBankItemBody = z.infer<typeof UpdateBankItemBodySchema>;

export const BankItemsListResponseSchema = z
  .object({
    items: z.array(QuestionBankItemSchema),
    total: z.number().int().nonnegative(),
    limit: z.number().int().positive(),
    offset: z.number().int().nonnegative(),
  })
  .openapi('BankItemsListResponse');

export type BankItemsListResponse = z.infer<typeof BankItemsListResponseSchema>;

export const BankItemResponseSchema = z
  .object({
    item: QuestionBankItemSchema,
  })
  .openapi('BankItemResponse');

export type BankItemResponse = z.infer<typeof BankItemResponseSchema>;

export const listBankItemsRoute = createRoute({
  method: 'get',
  path: '/api/bank',
  tags: ['Question Bank'],
  summary: 'Список заданий банка с фильтрами',
  security: StaffSecurity,
  request: {
    query: BankListQuerySchema,
  },
  responses: {
    200: jsonContent(BankItemsListResponseSchema, 'Список заданий банка'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
  },
});

export const createBankItemRoute = createRoute({
  method: 'post',
  path: '/api/bank',
  tags: ['Question Bank'],
  summary: 'Добавить задание в банк',
  security: StaffSecurity,
  request: {
    body: jsonBody(CreateBankItemBodySchema, 'Параметры нового задания банка'),
  },
  responses: {
    201: jsonContent(BankItemResponseSchema, 'Задание добавлено'),
    400: CommonErrorResponses[400],
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
    409: jsonContent(ErrorSchema, 'Задание с таким отпечатком уже существует'),
  },
});

export const updateBankItemRoute = createRoute({
  method: 'put',
  path: '/api/bank/{id}',
  tags: ['Question Bank'],
  summary: 'Обновить задание банка',
  security: StaffSecurity,
  request: {
    params: IdParamSchema,
    body: jsonBody(UpdateBankItemBodySchema, 'Обновлённые параметры задания'),
  },
  responses: {
    200: jsonContent(BankItemResponseSchema, 'Задание обновлено'),
    ...CommonErrorResponses,
    409: jsonContent(ErrorSchema, 'Задание с таким отпечатком уже существует'),
  },
});

export const deleteBankItemRoute = createRoute({
  method: 'delete',
  path: '/api/bank/{id}',
  tags: ['Question Bank'],
  summary: 'Удалить задание из банка',
  security: StaffSecurity,
  request: {
    params: IdParamSchema,
  },
  responses: {
    200: jsonContent(OkSchema, 'Задание удалено'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
    404: CommonErrorResponses[404],
  },
});

// Type-only RPC contract derived purely from RouteConfig specs (never called at runtime; erased in client bundles).
function _rpcContract() {
  return new OpenAPIHono()
    .openapi(listBankItemsRoute, null as never)
    .openapi(createBankItemRoute, null as never)
    .openapi(updateBankItemRoute, null as never)
    .openapi(deleteBankItemRoute, null as never);
}

export type BankRpcApp = ReturnType<typeof _rpcContract>;
