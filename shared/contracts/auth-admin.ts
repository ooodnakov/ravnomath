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

export const UserRoleSchema = z.enum(['student', 'teacher', 'admin']).openapi('UserRole');
export type UserRole = z.infer<typeof UserRoleSchema>;

export const InviteRoleSchema = z.enum(['student', 'teacher']).openapi('InviteRole');
export type InviteRole = z.infer<typeof InviteRoleSchema>;

export const GrammaticalGenderSchema = z
  .enum(['female', 'male', 'neutral'])
  .openapi('GrammaticalGender');
export type GrammaticalGender = z.infer<typeof GrammaticalGenderSchema>;

export const UserProfileSchema = z
  .object({
    id: z.string(),
    email: z.string(),
    fullName: z.string(),
    role: UserRoleSchema,
    grammaticalGender: GrammaticalGenderSchema,
    grade: z.string(),
    telegramId: z.string().nullable(),
    telegramUsername: z.string(),
    emailVerified: z.boolean(),
    emailVerifiedAt: z.string().nullable(),
    emailNotifications: z.boolean(),
    timezone: z.string(),
    active: z.boolean(),
    createdAt: z.string(),
  })
  .openapi('UserProfile');

export type UserProfile = z.infer<typeof UserProfileSchema>;

export const InviteSchema = z
  .object({
    id: z.string(),
    codePreview: z.string(),
    role: InviteRoleSchema,
    createdBy: z.string().nullable(),
    teacherId: z.string().nullable(),
    courseId: z.string().nullable(),
    maxUses: z.number().int(),
    usedCount: z.number().int(),
    expiresAt: z.string().nullable(),
    createdAt: z.string(),
  })
  .openapi('Invite');

export type Invite = z.infer<typeof InviteSchema>;

export const CreateInviteBodySchema = z
  .object({
    role: InviteRoleSchema.optional(),
    maxUses: z
      .number({ error: 'maxUses должен быть целым числом от 1 до 100' })
      .int('maxUses должен быть целым числом от 1 до 100')
      .min(1, 'maxUses должен быть целым числом от 1 до 100')
      .max(100, 'maxUses должен быть целым числом от 1 до 100')
      .optional(),
    teacherId: z.string().nullable().optional(),
    courseId: z.string().nullable().optional(),
    expiresAt: z.union([z.string(), z.number()]).nullable().optional(),
    expiresInDays: z
      .number({ error: 'expiresInDays должен быть от 1 до 365' })
      .gt(0, 'expiresInDays должен быть от 1 до 365')
      .max(365, 'expiresInDays должен быть от 1 до 365')
      .nullable()
      .optional(),
  })
  .openapi('CreateInviteBody');

export type CreateInviteBody = z.infer<typeof CreateInviteBodySchema>;

export const InvitesListResponseSchema = z
  .object({
    invites: z.array(InviteSchema),
  })
  .openapi('InvitesListResponse');

export type InvitesListResponse = z.infer<typeof InvitesListResponseSchema>;

export const CreateInviteResponseSchema = z
  .object({
    invite: InviteSchema,
    code: z.string(),
  })
  .openapi('CreateInviteResponse');

export type CreateInviteResponse = z.infer<typeof CreateInviteResponseSchema>;

export const TeacherStudentSummarySchema = UserProfileSchema.extend({
  notes: z.string(),
  assignmentsCount: z.number().int(),
  submissionsCount: z.number().int(),
}).openapi('TeacherStudentSummary');

export type TeacherStudentSummary = z.infer<typeof TeacherStudentSummarySchema>;

export const TeacherStudentsListResponseSchema = z
  .object({
    students: z.array(TeacherStudentSummarySchema),
  })
  .openapi('TeacherStudentsListResponse');

export type TeacherStudentsListResponse = z.infer<typeof TeacherStudentsListResponseSchema>;

export const TeacherStudentProfileSchema = UserProfileSchema.extend({
  notes: z.string(),
}).openapi('TeacherStudentProfile');

export type TeacherStudentProfile = z.infer<typeof TeacherStudentProfileSchema>;

export const StudentEnrollmentRowSchema = z
  .object({
    id: z.string(),
    user_id: z.string(),
    course_id: z.string(),
    teacher_id: z.string().nullable(),
    status: z.string(),
    created_at: z.string(),
    course_title: z.string(),
    course_slug: z.string(),
  })
  .openapi('StudentEnrollmentRow');

export type StudentEnrollmentRow = z.infer<typeof StudentEnrollmentRowSchema>;

export const StudentPlanRowSchema = z
  .object({
    id: z.string(),
    student_id: z.string(),
    teacher_id: z.string().nullable(),
    title: z.string(),
    active: z.boolean(),
    created_at: z.string(),
  })
  .openapi('StudentPlanRow');

export type StudentPlanRow = z.infer<typeof StudentPlanRowSchema>;

export const StudentAssignmentRowSchema = z
  .object({
    id: z.string(),
    student_id: z.string(),
    homework_id: z.string(),
    teacher_id: z.string().nullable(),
    title_override: z.string(),
    due_at: z.string().nullable(),
    max_attempts: z.number().int(),
    status: z.string(),
    show_answers_after_review: z.boolean(),
    source_kind: z.string(),
    created_at: z.string(),
    homework_title: z.string(),
  })
  .openapi('StudentAssignmentRow');

export type StudentAssignmentRow = z.infer<typeof StudentAssignmentRowSchema>;

export const StudentSubmissionRowSchema = z
  .object({
    id: z.string(),
    homework_id: z.string(),
    assignment_id: z.string().nullable(),
    attempt_no: z.number().int(),
    status: z.string(),
    auto_score: z.number().nullable(),
    manual_score: z.number().nullable(),
    max_score: z.number().nullable(),
    created_at: z.string(),
    reviewed_at: z.string().nullable(),
    homework_title: z.string(),
  })
  .openapi('StudentSubmissionRow');

export type StudentSubmissionRow = z.infer<typeof StudentSubmissionRowSchema>;

export const StudentTopicMasteryRowSchema = z
  .object({
    user_id: z.string(),
    topic: z.string(),
    attempts: z.number().int(),
    correct: z.number().int(),
    stability: z.number(),
    difficulty: z.number(),
    mastery_score: z.number(),
    last_practiced_at: z.string(),
    next_review_at: z.string().nullable(),
  })
  .openapi('StudentTopicMasteryRow');

export type StudentTopicMasteryRow = z.infer<typeof StudentTopicMasteryRowSchema>;

export const TeacherStudentDetailResponseSchema = z
  .object({
    student: TeacherStudentProfileSchema,
    enrollments: z.array(StudentEnrollmentRowSchema),
    plans: z.array(StudentPlanRowSchema),
    assignments: z.array(StudentAssignmentRowSchema),
    submissions: z.array(StudentSubmissionRowSchema),
    topicMastery: z.array(StudentTopicMasteryRowSchema),
  })
  .openapi('TeacherStudentDetailResponse');

export type TeacherStudentDetailResponse = z.infer<typeof TeacherStudentDetailResponseSchema>;

export const DeleteTeacherStudentQuerySchema = z.object({
  mode: z.string().optional().openapi({ param: { name: 'mode', in: 'query' }, example: 'unlink' }),
});

export type DeleteTeacherStudentQuery = z.infer<typeof DeleteTeacherStudentQuerySchema>;

export const DeleteTeacherStudentResponseSchema = z
  .union([
    z.object({
      ok: z.literal(true),
      mode: z.literal('unlinked'),
      studentId: z.string(),
    }),
    z.object({
      ok: z.literal(true),
      mode: z.literal('deleted'),
      deletedUserId: z.string(),
    }),
  ])
  .openapi('DeleteTeacherStudentResponse');

export type DeleteTeacherStudentResponse = z.infer<typeof DeleteTeacherStudentResponseSchema>;

export const TeacherStudentLinkSchema = z
  .object({
    teacherId: z.string(),
    studentId: z.string(),
    notes: z.string(),
    createdAt: z.string(),
  })
  .openapi('TeacherStudentLink');

export type TeacherStudentLink = z.infer<typeof TeacherStudentLinkSchema>;

export const AdminUsersListResponseSchema = z
  .object({
    users: z.array(UserProfileSchema),
    teacherStudents: z.array(TeacherStudentLinkSchema),
  })
  .openapi('AdminUsersListResponse');

export type AdminUsersListResponse = z.infer<typeof AdminUsersListResponseSchema>;

export const PatchAdminUserBodySchema = z
  .object({
    id: z.string().optional(),
    role: z.enum(['student', 'teacher', 'admin'], { error: 'Некорректная роль' }).optional(),
    active: z.boolean().optional(),
    fullName: z.string().optional(),
    telegramId: z.string().nullable().optional(),
    timezone: z.string().optional(),
    grammaticalGender: z
      .enum(['female', 'male', 'neutral'], { error: 'Некорректное значение grammaticalGender' })
      .optional(),
    grade: z.string().optional(),
  })
  .openapi('PatchAdminUserBody');

export type PatchAdminUserBody = z.infer<typeof PatchAdminUserBodySchema>;

export const AdminUserResponseSchema = z
  .object({
    user: UserProfileSchema,
  })
  .openapi('AdminUserResponse');

export type AdminUserResponse = z.infer<typeof AdminUserResponseSchema>;

export const DeleteAdminUserResponseSchema = z
  .object({
    ok: z.literal(true),
    deletedUserId: z.string(),
  })
  .openapi('DeleteAdminUserResponse');

export type DeleteAdminUserResponse = z.infer<typeof DeleteAdminUserResponseSchema>;

export const LinkTeacherStudentBodySchema = z
  .object({
    teacherId: z
      .string({ error: 'Укажите teacherId и studentId' })
      .trim()
      .min(1, 'Укажите teacherId и studentId'),
    studentId: z
      .string({ error: 'Укажите teacherId и studentId' })
      .trim()
      .min(1, 'Укажите teacherId и studentId'),
    notes: z.string().max(2000).optional(),
  })
  .openapi('LinkTeacherStudentBody');

export type LinkTeacherStudentBody = z.infer<typeof LinkTeacherStudentBodySchema>;

export const LinkTeacherStudentResponseSchema = z
  .object({
    ok: z.literal(true),
    teacherId: z.string(),
    studentId: z.string(),
    notes: z.string(),
  })
  .openapi('LinkTeacherStudentResponse');

export type LinkTeacherStudentResponse = z.infer<typeof LinkTeacherStudentResponseSchema>;

export const UnlinkTeacherStudentQuerySchema = z.object({
  teacherId: z.string().optional().openapi({ param: { name: 'teacherId', in: 'query' } }),
  studentId: z.string().optional().openapi({ param: { name: 'studentId', in: 'query' } }),
});

export type UnlinkTeacherStudentQuery = z.infer<typeof UnlinkTeacherStudentQuerySchema>;

export const listTeacherInvitesRoute = createRoute({
  method: 'get',
  path: '/api/teacher/invites',
  tags: ['Invites'],
  summary: 'Список приглашений преподавателя или администратора',
  security: StaffSecurity,
  responses: {
    200: jsonContent(InvitesListResponseSchema, 'Список приглашений'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
  },
});

export const createTeacherInviteRoute = createRoute({
  method: 'post',
  path: '/api/teacher/invites',
  tags: ['Invites'],
  summary: 'Создать приглашение для ученика или преподавателя',
  security: StaffSecurity,
  request: {
    body: jsonBody(CreateInviteBodySchema, 'Параметры приглашения'),
  },
  responses: {
    201: jsonContent(CreateInviteResponseSchema, 'Приглашение создано'),
    ...CommonErrorResponses,
  },
});

export const deleteTeacherInviteRoute = createRoute({
  method: 'delete',
  path: '/api/teacher/invites/{id}',
  tags: ['Invites'],
  summary: 'Удалить приглашение',
  security: StaffSecurity,
  request: {
    params: IdParamSchema,
  },
  responses: {
    200: jsonContent(OkSchema, 'Приглашение удалено'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
    404: CommonErrorResponses[404],
  },
});

export const listTeacherStudentsRoute = createRoute({
  method: 'get',
  path: '/api/teacher/students',
  tags: ['Students'],
  summary: 'Список учеников преподавателя',
  security: StaffSecurity,
  responses: {
    200: jsonContent(TeacherStudentsListResponseSchema, 'Список учеников'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
  },
});

export const getTeacherStudentRoute = createRoute({
  method: 'get',
  path: '/api/teacher/students/{id}',
  tags: ['Students'],
  summary: 'Карточка ученика с курсами, планами, работами и прогрессом',
  security: StaffSecurity,
  request: {
    params: IdParamSchema,
  },
  responses: {
    200: jsonContent(TeacherStudentDetailResponseSchema, 'Данные ученика'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
    404: CommonErrorResponses[404],
  },
});

export const deleteTeacherStudentRoute = createRoute({
  method: 'delete',
  path: '/api/teacher/students/{id}',
  tags: ['Students'],
  summary: 'Отвязать или удалить ученика',
  security: StaffSecurity,
  request: {
    params: IdParamSchema,
    query: DeleteTeacherStudentQuerySchema,
  },
  responses: {
    200: jsonContent(DeleteTeacherStudentResponseSchema, 'Ученик отвязан или удалён'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
    404: CommonErrorResponses[404],
  },
});

export const listAdminUsersRoute = createRoute({
  method: 'get',
  path: '/api/admin/users',
  tags: ['Admin Users'],
  summary: 'Список всех пользователей и связей преподаватель-ученик',
  security: AdminSecurity,
  responses: {
    200: jsonContent(AdminUsersListResponseSchema, 'Список пользователей'),
    401: CommonErrorResponses[401],
    403: CommonErrorResponses[403],
  },
});

export const patchAdminUserRoute = createRoute({
  method: 'patch',
  path: '/api/admin/users/{id}',
  tags: ['Admin Users'],
  summary: 'Обновить роль, статус или профиль пользователя',
  security: AdminSecurity,
  request: {
    params: IdParamSchema,
    body: jsonBody(PatchAdminUserBodySchema, 'Обновляемые поля пользователя'),
  },
  responses: {
    200: jsonContent(AdminUserResponseSchema, 'Пользователь обновлён'),
    ...CommonErrorResponses,
  },
});

export const deleteAdminUserRoute = createRoute({
  method: 'delete',
  path: '/api/admin/users/{id}',
  tags: ['Admin Users'],
  summary: 'Удалить учётную запись пользователя',
  security: AdminSecurity,
  request: {
    params: IdParamSchema,
  },
  responses: {
    200: jsonContent(DeleteAdminUserResponseSchema, 'Пользователь удалён'),
    ...CommonErrorResponses,
  },
});

export const linkTeacherStudentRoute = createRoute({
  method: 'post',
  path: '/api/admin/teacher-students',
  tags: ['Admin Users'],
  summary: 'Привязать ученика к преподавателю',
  security: AdminSecurity,
  request: {
    body: jsonBody(LinkTeacherStudentBodySchema, 'Параметры связи преподаватель-ученик'),
  },
  responses: {
    201: jsonContent(LinkTeacherStudentResponseSchema, 'Связь сохранена'),
    ...CommonErrorResponses,
  },
});

export const unlinkTeacherStudentRoute = createRoute({
  method: 'delete',
  path: '/api/admin/teacher-students',
  tags: ['Admin Users'],
  summary: 'Удалить связь преподаватель-ученик',
  security: AdminSecurity,
  request: {
    query: UnlinkTeacherStudentQuerySchema,
  },
  responses: {
    200: jsonContent(OkSchema, 'Связь удалена'),
    ...CommonErrorResponses,
  },
});

// Type-only RPC contract derived purely from RouteConfig specs (never called at runtime; erased in client bundles).
function _rpcContract() {
  return new OpenAPIHono()
    .openapi(listTeacherInvitesRoute, null as never)
    .openapi(createTeacherInviteRoute, null as never)
    .openapi(deleteTeacherInviteRoute, null as never)
    .openapi(listTeacherStudentsRoute, null as never)
    .openapi(getTeacherStudentRoute, null as never)
    .openapi(deleteTeacherStudentRoute, null as never)
    .openapi(listAdminUsersRoute, null as never)
    .openapi(patchAdminUserRoute, null as never)
    .openapi(deleteAdminUserRoute, null as never)
    .openapi(linkTeacherStudentRoute, null as never)
    .openapi(unlinkTeacherStudentRoute, null as never);
}

export type AuthAdminRpcApp = ReturnType<typeof _rpcContract>;
