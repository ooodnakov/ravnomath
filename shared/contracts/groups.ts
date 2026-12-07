import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import {
  CommonErrorResponses,
  IdParamSchema,
  StaffSecurity,
  jsonBody,
  jsonContent,
} from './common.ts';

export const GroupMemberSchema = z
  .object({
    id: z.string(),
    fullName: z.string(),
    email: z.string(),
    grade: z.string(),
    addedAt: z.string().nullable(),
  })
  .openapi('GroupMember');

export type GroupMember = z.infer<typeof GroupMemberSchema>;

export const StudentGroupSchema = z
  .object({
    id: z.string(),
    teacherId: z.string(),
    title: z.string(),
    description: z.string(),
    createdAt: z.string(),
    members: z.array(GroupMemberSchema),
  })
  .openapi('StudentGroup');

export type StudentGroup = z.infer<typeof StudentGroupSchema>;

export const GroupMemberParamsSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1, 'Укажите идентификатор группы')
    .openapi({ param: { name: 'id', in: 'path' } }),
  studentId: z
    .string()
    .trim()
    .min(1, 'Укажите идентификатор ученика')
    .openapi({ param: { name: 'studentId', in: 'path' } }),
});

export type GroupMemberParams = z.infer<typeof GroupMemberParamsSchema>;

export const CreateGroupBodySchema = z
  .object({
    teacherId: z.string().trim().optional(),
    title: z
      .string({ error: 'Укажите название группы от 1 до 120 символов' })
      .trim()
      .min(1, 'Укажите название группы от 1 до 120 символов')
      .max(120, 'Укажите название группы от 1 до 120 символов'),
    description: z
      .string({ error: 'Описание группы должно быть строкой' })
      .trim()
      .max(500, 'Описание группы не должно превышать 500 символов')
      .nullable()
      .optional(),
    studentIds: z
      .array(
        z.string({ error: 'Поле studentIds должно быть массивом идентификаторов' }),
        { error: 'Поле studentIds должно быть массивом идентификаторов' },
      )
      .optional(),
  })
  .openapi('CreateGroupBody');

export type CreateGroupBody = z.infer<typeof CreateGroupBodySchema>;

export const UpdateGroupBodySchema = z
  .object({
    title: z
      .string({ error: 'Укажите название группы от 1 до 120 символов' })
      .trim()
      .min(1, 'Укажите название группы от 1 до 120 символов')
      .max(120, 'Укажите название группы от 1 до 120 символов')
      .optional(),
    description: z
      .string({ error: 'Описание группы должно быть строкой' })
      .trim()
      .max(500, 'Описание группы не должно превышать 500 символов')
      .nullable()
      .optional(),
  })
  .openapi('UpdateGroupBody');

export type UpdateGroupBody = z.infer<typeof UpdateGroupBodySchema>;

export const AddGroupMembersBodySchema = z
  .object({
    studentIds: z.array(z.string()).optional(),
    studentId: z.string().optional(),
  })
  .refine(
    (data) => {
      if (data.studentIds !== undefined) {
        return data.studentIds.some((id) => id.trim().length > 0);
      }
      return typeof data.studentId === 'string' && data.studentId.trim().length > 0;
    },
    { message: 'Укажите хотя бы одного ученика' },
  )
  .openapi('AddGroupMembersBody');

export type AddGroupMembersBody = z.infer<typeof AddGroupMembersBodySchema>;

export const BulkAssignGroupBodySchema = z
  .object({
    homeworkId: z
      .string({ error: 'Укажите homeworkId' })
      .trim()
      .min(1, 'Укажите homeworkId'),
    titleOverride: z.string().max(160).optional(),
    dueAt: z.union([z.string(), z.number()]).nullable().optional(),
    maxAttempts: z
      .number({ error: 'maxAttempts должен быть целым числом от 1 до 50' })
      .int('maxAttempts должен быть целым числом от 1 до 50')
      .min(1, 'maxAttempts должен быть целым числом от 1 до 50')
      .max(50, 'maxAttempts должен быть целым числом от 1 до 50')
      .optional(),
    showAnswersAfterReview: z.boolean().optional(),
  })
  .openapi('BulkAssignGroupBody');

export type BulkAssignGroupBody = z.infer<typeof BulkAssignGroupBodySchema>;

export const GroupsListResponseSchema = z
  .object({
    groups: z.array(StudentGroupSchema),
  })
  .openapi('GroupsListResponse');

export type GroupsListResponse = z.infer<typeof GroupsListResponseSchema>;

export const GroupResponseSchema = z
  .object({
    group: StudentGroupSchema,
  })
  .openapi('GroupResponse');

export type GroupResponse = z.infer<typeof GroupResponseSchema>;

export const GroupMutationResponseSchema = z
  .object({
    ok: z.literal(true),
    group: StudentGroupSchema,
  })
  .openapi('GroupMutationResponse');

export type GroupMutationResponse = z.infer<typeof GroupMutationResponseSchema>;

export const DeleteGroupResponseSchema = z
  .object({
    ok: z.literal(true),
    id: z.string(),
  })
  .openapi('DeleteGroupResponse');

export type DeleteGroupResponse = z.infer<typeof DeleteGroupResponseSchema>;

export const BulkAssignGroupResponseSchema = z
  .object({
    ok: z.literal(true),
    assignedCount: z.number().int(),
    assignmentIds: z.array(z.string()),
  })
  .openapi('BulkAssignGroupResponse');

export type BulkAssignGroupResponse = z.infer<typeof BulkAssignGroupResponseSchema>;

export const listTeacherGroupsRoute = createRoute({
  method: 'get',
  path: '/api/teacher/groups',
  tags: ['Groups'],
  summary: 'Список групп преподавателя',
  security: StaffSecurity,
  responses: {
    200: jsonContent(GroupsListResponseSchema, 'Список групп'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
  },
});

export const createTeacherGroupRoute = createRoute({
  method: 'post',
  path: '/api/teacher/groups',
  tags: ['Groups'],
  summary: 'Создать группу учеников',
  security: StaffSecurity,
  request: {
    body: jsonBody(CreateGroupBodySchema, 'Параметры новой группы'),
  },
  responses: {
    201: jsonContent(GroupResponseSchema, 'Группа создана'),
    ...CommonErrorResponses,
  },
});

export const updateTeacherGroupRoute = createRoute({
  method: 'patch',
  path: '/api/teacher/groups/{id}',
  tags: ['Groups'],
  summary: 'Обновить группу учеников',
  security: StaffSecurity,
  request: {
    params: IdParamSchema,
    body: jsonBody(UpdateGroupBodySchema, 'Обновлённые параметры группы'),
  },
  responses: {
    200: jsonContent(GroupResponseSchema, 'Группа обновлена'),
    ...CommonErrorResponses,
  },
});

export const deleteTeacherGroupRoute = createRoute({
  method: 'delete',
  path: '/api/teacher/groups/{id}',
  tags: ['Groups'],
  summary: 'Удалить группу учеников',
  security: StaffSecurity,
  request: {
    params: IdParamSchema,
  },
  responses: {
    200: jsonContent(DeleteGroupResponseSchema, 'Группа удалена'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
    404: CommonErrorResponses[404],
  },
});

export const addGroupMembersRoute = createRoute({
  method: 'post',
  path: '/api/teacher/groups/{id}/members',
  tags: ['Groups'],
  summary: 'Добавить учеников в группу',
  security: StaffSecurity,
  request: {
    params: IdParamSchema,
    body: jsonBody(AddGroupMembersBodySchema, 'Идентификаторы учеников для добавления'),
  },
  responses: {
    200: jsonContent(GroupMutationResponseSchema, 'Ученики добавлены в группу'),
    ...CommonErrorResponses,
  },
});

export const removeGroupMemberRoute = createRoute({
  method: 'delete',
  path: '/api/teacher/groups/{id}/members/{studentId}',
  tags: ['Groups'],
  summary: 'Удалить ученика из группы',
  security: StaffSecurity,
  request: {
    params: GroupMemberParamsSchema,
  },
  responses: {
    200: jsonContent(GroupMutationResponseSchema, 'Ученик удалён из группы'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
    404: CommonErrorResponses[404],
  },
});

export const bulkAssignGroupRoute = createRoute({
  method: 'post',
  path: '/api/teacher/groups/{id}/assign',
  tags: ['Groups'],
  summary: 'Назначить домашнюю работу всей группе',
  security: StaffSecurity,
  request: {
    params: IdParamSchema,
    body: jsonBody(BulkAssignGroupBodySchema, 'Параметры группового назначения'),
  },
  responses: {
    201: jsonContent(BulkAssignGroupResponseSchema, 'Домашняя работа назначена группе'),
    ...CommonErrorResponses,
  },
});

// Type-only RPC contract derived purely from RouteConfig specs (never called at runtime; erased in client bundles).
function _rpcContract() {
  return new OpenAPIHono()
    .openapi(listTeacherGroupsRoute, null as never)
    .openapi(createTeacherGroupRoute, null as never)
    .openapi(updateTeacherGroupRoute, null as never)
    .openapi(deleteTeacherGroupRoute, null as never)
    .openapi(addGroupMembersRoute, null as never)
    .openapi(removeGroupMemberRoute, null as never)
    .openapi(bulkAssignGroupRoute, null as never);
}

export type GroupsRpcApp = ReturnType<typeof _rpcContract>;
