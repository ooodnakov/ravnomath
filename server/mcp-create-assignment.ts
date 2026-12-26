import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { createAssignmentCore } from './modules/assignments.ts';
import type { McpToolContext } from './mcp.ts';

export function registerCreateAssignment(server: McpServer, ctx: McpToolContext): void {
  server.registerTool(
    'create_assignment',
    {
      title: 'Назначить домашнюю работу ученику',
      description: 'Создаёт персональное назначение домашней работы для ученика и отправляет ему уведомление.',
      inputSchema: {
        student_id: z.string().min(1).describe('id ученика из list_students'),
        homework_id: z.string().min(1).describe('id работы из list_homeworks'),
        title_override: z.string().max(160).optional().describe('Необязательное индивидуальное название'),
        due_at: z.string().optional().describe('Необязательный срок сдачи в ISO-формате'),
        max_attempts: z.number().int().min(1).max(50).optional().describe('Максимум попыток, по умолчанию 3'),
        show_answers_after_review: z.boolean().optional().describe('Показывать ли ответы после проверки'),
      },
      outputSchema: {
        assignment: z.object({
          id: z.string(),
          student_id: z.string(),
          homework_id: z.string(),
          title: z.string(),
          due_at: z.string().nullable(),
          max_attempts: z.number().int(),
          status: z.string(),
          created_at: z.string(),
        }),
      },
      annotations: ctx.annotations.write,
    },
    async ({ student_id, homework_id, title_override, due_at, max_attempts, show_answers_after_review }) => {
      const result = await createAssignmentCore(
        {
          sql: ctx.sql,
          jobs: ctx.jobs ?? null,
          actorId: ctx.actorUserId,
          canAccessStudent: (_sql, studentId) => ctx.canAccessStudentMcp(studentId),
        },
        {
          studentId: student_id,
          homeworkId: homework_id,
          titleOverride: title_override,
          dueAt: due_at,
          maxAttempts: max_attempts,
          showAnswersAfterReview: show_answers_after_review,
        },
      );
      if (!result.ok) return ctx.errResult(result.error);

      const { assignment } = result;
      return ctx.okResult(`Назначение «${assignment.title}» создано для ${result.studentName}. id: ${assignment.id}`, {
        assignment: {
          id: assignment.id,
          student_id: assignment.studentId,
          homework_id: assignment.homeworkId,
          title: assignment.title,
          due_at: assignment.dueAt,
          max_attempts: assignment.maxAttempts,
          status: assignment.status,
          created_at: assignment.createdAt,
        },
      });
    },
  );
}
