import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import {
  CommonErrorResponses,
  IdParamSchema,
  OkSchema,
  StaffSecurity,
  jsonBody,
  jsonContent,
} from './common.ts';
import { AnswerValueSchema } from './homework.ts';

export const BankQuestionTypeSchema = z
  .enum(['choice', 'number', 'fraction', 'open', 'expression'])
  .openapi('BankQuestionType');

export type BankQuestionType = z.infer<typeof BankQuestionTypeSchema>;

export const BankQuestionSchema = z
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
    topic: z.string().optional(),
    hint: z.string().optional(),
    options: z.array(z.string()).optional(),
    answer: AnswerValueSchema.optional(),
    rubric: z.string().optional(),
    modelAnswer: z.string().optional(),
    maxPoints: z.number().optional(),
    placeholder: z.string().optional(),
    variables: z.array(z.string()).optional(),
  })
  .openapi('BankQuestion');

export type BankQuestion = z.infer<typeof BankQuestionSchema>;

export const BankQuestionInputSchema = z
  .object({
    id: z.string().optional(),
    type: BankQuestionTypeSchema.optional(),
    prompt: z.string(),
    number: z.string().optional(),
    topic: z.string().optional(),
    hint: z.string().optional(),
    options: z.array(z.string()).optional(),
    answer: AnswerValueSchema.optional(),
    rubric: z.string().optional(),
    modelAnswer: z.string().optional(),
    maxPoints: z.number().optional(),
    placeholder: z.string().optional(),
    variables: z.array(z.string()).optional(),
  })
  .openapi('BankQuestionInput');

export type BankQuestionInput = z.infer<typeof BankQuestionInputSchema>;

export const QuestionBankItemSchema = z
  .object({
    id: z.string(),
    topic: z.string(),
    difficulty: z.number().int(),
    question: BankQuestionSchema,
    createdBy: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi('QuestionBankItem');

export type QuestionBankItem = z.infer<typeof QuestionBankItemSchema>;

export const BankListQuerySchema = z.object({
  topic: z.string().optional().openapi({ param: { name: 'topic', in: 'query' } }),
  difficulty: z.string().optional().openapi({ param: { name: 'difficulty', in: 'query' } }),
  q: z.string().optional().openapi({ param: { name: 'q', in: 'query' } }),
});

export type BankListQuery = z.infer<typeof BankListQuerySchema>;

export const CreateBankItemBodySchema = z
  .object({
    topic: z.string().max(60, 'Тема должна быть строкой до 60 символов').optional(),
    difficulty: z
      .number()
      .int('Сложность должна быть целым числом от 1 до 5')
      .min(1, 'Сложность должна быть целым числом от 1 до 5')
      .max(5, 'Сложность должна быть целым числом от 1 до 5')
      .optional(),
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
    question: BankQuestionInputSchema.optional(),
  })
  .openapi('UpdateBankItemBody');

export type UpdateBankItemBody = z.infer<typeof UpdateBankItemBodySchema>;

export const BankItemsListResponseSchema = z
  .object({
    items: z.array(QuestionBankItemSchema),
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
