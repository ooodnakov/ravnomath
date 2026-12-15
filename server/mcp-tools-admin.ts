import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { buildTeacherAnalytics } from './modules/analytics.ts';
import { deleteAssignmentCore, updateAssignmentCore } from './modules/assignments.ts';
import { createInviteCore, linkStudentCore } from './modules/auth-admin.ts';
import type { McpToolContext } from './mcp.ts';
import type { DbRow } from './types.ts';

const daysSchema = z.union([z.literal(7), z.literal(30), z.literal(90)]);

const assignmentStatusSchema = z.enum([
  'todo',
  'in_progress',
  'submitted',
  'reviewed',
  'needs_revision',
  'revision',
]);

const teacherAnalyticsSchema = z.object({
  scope: z.enum(['platform', 'teacher']),
  days: daysSchema,
  kpis: z.object({
    totalStudents: z.number().int(),
    activeStudentsInPeriod: z.number().int(),
    totalTeachers: z.number().int(),
    submissionsInPeriod: z.number().int(),
    submissionsTotal: z.number().int(),
    pendingReviewCount: z.number().int(),
    needsRevisionCount: z.number().int(),
    avgScorePct: z.number().nullable(),
    lessonsCompletedInPeriod: z.number().int(),
    chatMessagesInPeriod: z.number().int(),
    unreadMessages: z.number().int(),
    totalNotes: z.number().int(),
    totalBankItems: z.number().int(),
    verifiedBankItems: z.number().int(),
    activeCourses: z.number().int(),
    totalEnrollments: z.number().int(),
  }),
  dailyActivity: z.array(
    z.object({
      date: z.string(),
      label: z.string(),
      submissions: z.number().int(),
      reviewed: z.number().int(),
      lessons: z.number().int(),
      messages: z.number().int(),
      newUsers: z.number().int(),
    }),
  ),
  scoreDistribution: z.array(
    z.object({
      label: z.string(),
      count: z.number().int(),
      tone: z.enum(['success', 'accent', 'warn', 'danger']),
    }),
  ),
  submissionBreakdown: z.object({
    reviewed: z.number().int(),
    pending: z.number().int(),
    needsRevision: z.number().int(),
    autoGraded: z.number().int(),
    manualGraded: z.number().int(),
  }),
  topTopics: z.array(
    z.object({
      topic: z.string(),
      avgMasteryPct: z.number().int(),
      attempts: z.number().int(),
      studentCount: z.number().int(),
    }),
  ),
  studentsNeedingAttention: z.array(
    z.object({
      id: z.string(),
      fullName: z.string(),
      grade: z.string(),
      pendingCount: z.number().int(),
      revisionCount: z.number().int(),
      avgMasteryPct: z.number().int().nullable(),
      lastActivityAt: z.string().nullable(),
    }),
  ),
  contentByGrade: z.array(
    z.object({
      grade: z.number().int(),
      label: z.string(),
      notesCount: z.number().int(),
      bankCount: z.number().int(),
      verifiedBankCount: z.number().int(),
    }),
  ),
});

type TeacherAnalytics = z.infer<typeof teacherAnalyticsSchema>;

const inviteSchema = z.object({
  id: z.string(),
  codePreview: z.string(),
  role: z.enum(['student', 'teacher']),
  createdBy: z.string().nullable(),
  teacherId: z.string().nullable(),
  courseId: z.string().nullable(),
  maxUses: z.number().int(),
  usedCount: z.number().int(),
  expiresAt: z.string().nullable(),
  createdAt: z.string(),
});

const assignmentSchema = z.object({
  id: z.string(),
  studentId: z.string(),
  homeworkId: z.string(),
  teacherId: z.string().nullable(),
  titleOverride: z.string(),
  title: z.string(),
  dueAt: z.string().nullable(),
  maxAttempts: z.number().int(),
  status: assignmentStatusSchema,
  showAnswersAfterReview: z.boolean(),
  createdAt: z.string(),
  gradingMode: z.enum(['auto', 'mixed', 'manual']).optional(),
  allowAttachments: z.boolean().optional(),
  attemptsUsed: z.number().int().optional(),
});

function summarizeAnalytics(analytics: TeacherAnalytics): string {
  const k = analytics.kpis;
  const weakTopics = [...analytics.topTopics]
    .sort((a, b) => a.avgMasteryPct - b.avgMasteryPct || b.attempts - a.attempts)
    .slice(0, 5);
  const lines = [
    `Период: ${analytics.days} дн., охват: ${analytics.scope === 'platform' ? 'платформа' : 'преподаватель'}.`,
    `Учеников: ${k.totalStudents}, активных за период: ${k.activeStudentsInPeriod}.`,
    `Отправок за период: ${k.submissionsInPeriod} (всего: ${k.submissionsTotal}), ожидают проверки: ${k.pendingReviewCount}.`,
    `Средний балл: ${k.avgScorePct === null ? 'нет данных' : `${k.avgScorePct}%`}.`,
  ];
  if (weakTopics.length) {
    lines.push(
      `Слабые темы (топ-5):\n${weakTopics
        .map((t) => `- ${t.topic}: освоение ${t.avgMasteryPct}%, попыток ${t.attempts}`)
        .join('\n')}`,
    );
  } else {
    lines.push('Слабые темы: данных пока нет.');
  }
  return lines.join('\n');
}

export function registerAdminMcpTools(server: McpServer, ctx: McpToolContext): void {
  const { sql, storage, jobs, isAdminActor, actorUserId, okResult, errResult, annotations } = ctx;

  server.registerTool(
    'get_teacher_analytics',
    {
      title: 'Аналитика преподавателя',
      description:
        'Возвращает сводку по ученикам, отправленным работам, среднему баллу и слабым темам за выбранный период: 7, 30 или 90 дней.',
      inputSchema: {
        days: daysSchema.optional().describe('Период в днях: 7, 30 или 90 (по умолчанию 30)'),
      },
      outputSchema: { analytics: teacherAnalyticsSchema },
      annotations: annotations.read,
    },
    async ({ days }) => {
      const analytics = await buildTeacherAnalytics({
        sql,
        teacherId: actorUserId ?? '',
        isAdmin: isAdminActor,
        days: days ?? 30,
      });
      return okResult(summarizeAnalytics(analytics), { analytics });
    },
  );

  server.registerTool(
    'create_student_invite',
    {
      title: 'Приглашение ученика',
      description:
        'Создаёт код приглашения для регистрации ученика. Преподаватель приглашает к себе, администратор может указать teacher_id.',
      inputSchema: {
        max_uses: z.number().int().min(1).max(100).optional().describe('Максимум использований, по умолчанию 1'),
        expires_in_days: z
          .number()
          .int()
          .min(1)
          .max(365)
          .optional()
          .describe('Срок действия в днях, по умолчанию 14'),
        teacher_id: z
          .string()
          .min(1)
          .optional()
          .describe('id преподавателя из списка пользователей, доступно только администратору'),
      },
      outputSchema: { invite: inviteSchema, code: z.string() },
      annotations: annotations.write,
    },
    async ({ max_uses, expires_in_days, teacher_id }) => {
      const result = await createInviteCore({
        sql,
        actorId: actorUserId,
        isAdmin: isAdminActor,
        role: 'student',
        maxUses: max_uses ?? 1,
        teacherId: teacher_id,
        expiresInDays: expires_in_days ?? 14,
      });
      if (!result.ok) return errResult(result.error);
      const link = `/invite/${encodeURIComponent(result.code)}`;
      return okResult(
        `Код приглашения ученика: ${result.code}\nСсылка для регистрации: ${link}`,
        { invite: result.invite, code: result.code },
      );
    },
  );

  server.registerTool(
    'link_student',
    {
      title: 'Привязать ученика к преподавателю',
      description:
        'Привязывает существующего ученика к преподавателю с возможностью сохранить заметку. Преподаватель привязывает ученика к себе, администратор может указать teacher_id.',
      inputSchema: {
        student_id: z.string().min(1).describe('id ученика из list_students'),
        notes: z.string().max(2000).optional().describe('Необязательная заметка преподавателя об ученике'),
        teacher_id: z
          .string()
          .min(1)
          .optional()
          .describe('id преподавателя или администратора, доступно только администратору'),
      },
      outputSchema: { teacherId: z.string(), studentId: z.string() },
      annotations: annotations.write,
    },
    async ({ student_id, notes, teacher_id }) => {
      let teacherId: string;
      if (isAdminActor && teacher_id?.trim()) {
        teacherId = teacher_id.trim();
      } else if (actorUserId) {
        teacherId = actorUserId;
      } else {
        return errResult('Укажите teacher_id');
      }
      if (!isAdminActor && teacher_id?.trim() && teacher_id.trim() !== actorUserId) {
        return errResult('Преподаватель может привязать ученика только к себе');
      }

      const result = await linkStudentCore({
        sql,
        teacherId,
        studentId: student_id,
        notes: notes ?? '',
      });
      if (!result.ok) return errResult(result.error);
      return okResult(`Ученик ${result.studentId} привязан к преподавателю ${result.teacherId}.`, {
        teacherId: result.teacherId,
        studentId: result.studentId,
      });
    },
  );

  server.registerTool(
    'update_assignment',
    {
      title: 'Обновить назначение',
      description:
        'Изменяет параметры назначения домашней работы: статус, число попыток, срок, название и показ ответов после проверки.',
      inputSchema: {
        assignment_id: z.string().min(1).describe('id назначения из list_assignments'),
        status: assignmentStatusSchema.optional().describe('Статус назначения'),
        max_attempts: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe('Максимум попыток от 1 до 50'),
        due_at: z.string().nullable().optional().describe('Срок сдачи в ISO-формате или null, чтобы убрать срок'),
        title_override: z.string().max(160).optional().describe('Индивидуальное название назначения'),
        show_answers_after_review: z
          .boolean()
          .optional()
          .describe('Показывать ли правильные ответы после проверки'),
      },
      outputSchema: { assignment: assignmentSchema },
      annotations: annotations.write,
    },
    async ({ assignment_id, status, max_attempts, due_at, title_override, show_answers_after_review }) => {
      const body: DbRow = {};
      if (status !== undefined) body.status = status;
      if (max_attempts !== undefined) body.maxAttempts = max_attempts;
      if (due_at !== undefined) body.dueAt = due_at;
      if (title_override !== undefined) body.titleOverride = title_override;
      if (show_answers_after_review !== undefined) {
        body.showAnswersAfterReview = show_answers_after_review;
      }

      const result = await updateAssignmentCore(
        {
          sql,
          storage,
          jobs: jobs ?? null,
          logger: null,
          actorId: actorUserId,
          canAccessStudent: (_sqlClient, studentId) => ctx.canAccessStudentMcp(studentId),
        },
        assignment_id,
        body,
      );
      if (!result.ok) return errResult(result.error);
      const assignment = result.assignment;
      return okResult(
        `Назначение ${assignment.id} обновлено: статус ${assignment.status}, попыток ${assignment.maxAttempts}, срок ${assignment.dueAt ?? 'не указан'}.`,
        { assignment },
      );
    },
  );

  server.registerTool(
    'delete_assignment',
    {
      title: 'Удалить назначение',
      description:
        'Удаляет назначение домашней работы. Если по назначению уже есть отправки, оно архивируется и скрывается из активных списков.',
      inputSchema: {
        assignment_id: z.string().min(1).describe('id назначения из list_assignments'),
      },
      outputSchema: { ok: z.boolean(), assignmentId: z.string() },
      annotations: annotations.del,
    },
    async ({ assignment_id }) => {
      const rows = await sql`
        SELECT student_id FROM assignments WHERE id = ${assignment_id} AND archived_at IS NULL LIMIT 1
      `;
      if (!rows.length) return errResult('Назначение не найдено');
      const allowed = await ctx.canAccessStudentMcp(String(rows[0].student_id));
      if (!allowed) return errResult('Нет доступа к этому назначению');

      const result = await deleteAssignmentCore(
        {
          sql,
          storage,
          jobs: jobs ?? null,
          logger: null,
          actorId: actorUserId,
          canAccessStudent: async () => true,
        },
        assignment_id,
      );
      if (!result.ok) return errResult(result.error);
      return okResult(`Назначение ${assignment_id} удалено.`, { ok: true, assignmentId: assignment_id });
    },
  );
}
