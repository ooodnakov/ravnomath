import { randomUUID } from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { queryQuestionBank } from './modules/bank.ts';
import { formatMasteryRow } from './modules/mastery.ts';
import { parseOptionalIsoDate } from './shared/http.ts';
import type { McpToolContext } from './mcp.ts';
import type { DbRow } from './types.ts';

const NO_TOPIC = 'Без темы';

interface FormattedMasteryTopic {
  topic: string;
  attempts: number;
  correct: number;
  accuracy: number;
  stability: number;
  difficulty: number;
  masteryScore: number;
  retrievability: number;
  dueForReview: boolean;
  lastPracticedAt: string;
  nextReviewAt: string | null;
}

interface FormattedPlanItem {
  id: string;
  plan_id: string;
  kind: string;
  lesson_id: string | null;
  assignment_id: string | null;
  title: string;
  due_at: string | null;
  sort_order: number;
  status: string;
}

function formatPlanItemRow(it: DbRow, iso: (value: unknown) => string): FormattedPlanItem {
  return {
    id: String(it.id),
    plan_id: String(it.plan_id),
    kind: String(it.kind),
    lesson_id: it.lesson_id ? String(it.lesson_id) : null,
    assignment_id: it.assignment_id ? String(it.assignment_id) : null,
    title: String(it.title),
    due_at: it.due_at ? iso(it.due_at) : null,
    sort_order: Number(it.sort_order),
    status: String(it.status),
  };
}

export function registerPlatformMcpTools(server: McpServer, ctx: McpToolContext): void {
  const { sql, isAdminActor, actorUserId, canAccessStudentMcp, iso, okResult, errResult, annotations } = ctx;

  server.registerTool(
    'list_students',
    {
      title: 'Список учеников',
      description: 'Показывает список доступных преподавателю учеников с количеством назначенных работ и отправленных решений.',
      outputSchema: {
        students: z.array(
          z.object({
            id: z.string(),
            email: z.string(),
            full_name: z.string(),
            notes: z.string(),
            assignments_count: z.number().int(),
            submissions_count: z.number().int(),
            created_at: z.string(),
          }),
        ),
      },
      annotations: annotations.read,
    },
    async () => {
      const rows = isAdminActor
        ? await sql`
            SELECT u.id, u.email, u.full_name, u.created_at, '' AS teacher_notes,
              (SELECT COUNT(*)::int FROM assignments a WHERE a.student_id = u.id) AS assignments_count,
              (SELECT COUNT(*)::int FROM submissions s WHERE s.student_id = u.id) AS submissions_count
            FROM users u
            WHERE u.role = 'student'
            ORDER BY u.created_at DESC
            LIMIT 200
          `
        : await sql`
            SELECT u.id, u.email, u.full_name, u.created_at, ts.notes AS teacher_notes,
              (SELECT COUNT(*)::int FROM assignments a WHERE a.student_id = u.id) AS assignments_count,
              (SELECT COUNT(*)::int FROM submissions s WHERE s.student_id = u.id) AS submissions_count
            FROM teacher_students ts
            JOIN users u ON u.id = ts.student_id
            WHERE ts.teacher_id = ${actorUserId} AND u.role = 'student'
            ORDER BY u.full_name ASC
            LIMIT 200
          `;

      const students = rows.map((row) => ({
        id: String(row.id),
        email: String(row.email),
        full_name: String(row.full_name),
        notes: String(row.teacher_notes || ''),
        assignments_count: Number(row.assignments_count || 0),
        submissions_count: Number(row.submissions_count || 0),
        created_at: iso(row.created_at),
      }));
      const lines = students.map(
        (s) => `- ${s.full_name} (${s.id}, ${s.email}): заданий ${s.assignments_count}, решений ${s.submissions_count}`,
      );
      return okResult(students.length ? `Учеников: ${students.length}\n${lines.join('\n')}` : 'Учеников пока нет.', { students });
    },
  );

  server.registerTool(
    'get_student_mastery',
    {
      title: 'Освоение тем учеником',
      description: 'Возвращает показатели освоения тем (FSRS-стабильность, точность, забывание, флаг повторения) для выбранного ученика.',
      inputSchema: { student_id: z.string().min(1).describe('id ученика из list_students') },
      outputSchema: {
        student_id: z.string(),
        topics: z.array(
          z.object({
            topic: z.string(),
            attempts: z.number().int(),
            correct: z.number().int(),
            accuracy: z.number(),
            stability: z.number(),
            difficulty: z.number(),
            masteryScore: z.number(),
            retrievability: z.number(),
            dueForReview: z.boolean(),
            lastPracticedAt: z.string(),
            nextReviewAt: z.string().nullable(),
          }),
        ),
      },
      annotations: annotations.read,
    },
    async ({ student_id }) => {
      if (!(await canAccessStudentMcp(student_id))) return errResult('Нет доступа к этому ученику');
      const userRows = await sql`SELECT id, full_name FROM users WHERE id = ${student_id} AND role = 'student' LIMIT 1`;
      if (!userRows.length) return errResult('Ученик не найден');

      const rows = await sql`SELECT * FROM topic_mastery WHERE user_id = ${student_id} ORDER BY mastery_score ASC, topic ASC`;
      const nowMs = Date.now();
      const topics: FormattedMasteryTopic[] = rows.map((row) => {
        const formatted = formatMasteryRow(row, nowMs) as FormattedMasteryTopic;
        return {
          ...formatted,
          lastPracticedAt: iso(formatted.lastPracticedAt),
          nextReviewAt: formatted.nextReviewAt ? iso(formatted.nextReviewAt) : null,
        };
      });
      const lines = topics.map(
        (t) => `- ${t.topic}: освоение ${t.masteryScore}%, точность ${Math.round(t.accuracy * 100)}% (${t.correct}/${t.attempts})${t.dueForReview ? ', пора повторить' : ''}`,
      );
      return okResult(
        topics.length ? `Темы ученика ${userRows[0].full_name}:\n${lines.join('\n')}` : `У ученика ${userRows[0].full_name} пока нет данных по темам.`,
        { student_id, topics },
      );
    },
  );

  server.registerTool(
    'list_review_queue',
    {
      title: 'Очередь проверки работ',
      description: 'Показывает работы учеников в очереди проверки с фильтрами по статусу и ученику.',
      inputSchema: {
        status: z.string().optional().describe('Фильтр статуса: submitted, in_review, needs_revision, reviewed или pending'),
        student_id: z.string().optional().describe('Необязательный фильтр по id ученика'),
        limit: z.number().int().min(1).max(100).optional().describe('Максимум записей, по умолчанию 30'),
      },
      outputSchema: {
        items: z.array(
          z.object({
            id: z.string(),
            assignment_id: z.string().nullable(),
            homework_id: z.string(),
            homework_title: z.string(),
            student_id: z.string().nullable(),
            student_name: z.string(),
            attempt_no: z.number().int(),
            status: z.string(),
            auto_score: z.number().nullable(),
            manual_score: z.number().nullable(),
            max_score: z.number().nullable(),
            attachment_count: z.number().int(),
            submitted_at: z.string(),
            reviewed_at: z.string().nullable(),
          }),
        ),
      },
      annotations: annotations.read,
    },
    async ({ status, student_id, limit }) => {
      if (student_id && !(await canAccessStudentMcp(student_id))) return errResult('Нет доступа к этому ученику');

      const capped = Math.min(Math.max(Math.trunc(limit ?? 30), 1), 100);
      const rows = isAdminActor
        ? await sql`
            SELECT s.id, s.assignment_id, s.homework_id, s.student_id, s.attempt_no, s.status,
                   s.auto_score, s.manual_score, s.max_score, s.created_at, s.reviewed_at,
                   h.title AS homework_title, a.title_override, u.full_name AS student_name,
                   (SELECT COUNT(*)::int FROM submission_attachments sa WHERE sa.submission_id = s.id) AS attachment_count
            FROM submissions s
            JOIN homework h ON h.id = s.homework_id
            LEFT JOIN assignments a ON a.id = s.assignment_id
            LEFT JOIN users u ON u.id = s.student_id
            ORDER BY CASE WHEN s.status IN ('submitted', 'in_review') THEN 0 WHEN s.status = 'needs_revision' THEN 1 ELSE 2 END ASC, s.created_at DESC
            LIMIT 200
          `
        : await sql`
            SELECT s.id, s.assignment_id, s.homework_id, s.student_id, s.attempt_no, s.status,
                   s.auto_score, s.manual_score, s.max_score, s.created_at, s.reviewed_at,
                   h.title AS homework_title, a.title_override, u.full_name AS student_name,
                   (SELECT COUNT(*)::int FROM submission_attachments sa WHERE sa.submission_id = s.id) AS attachment_count
            FROM submissions s
            JOIN teacher_students ts ON ts.student_id = s.student_id AND ts.teacher_id = ${actorUserId}
            JOIN homework h ON h.id = s.homework_id
            LEFT JOIN assignments a ON a.id = s.assignment_id
            LEFT JOIN users u ON u.id = s.student_id
            ORDER BY CASE WHEN s.status IN ('submitted', 'in_review') THEN 0 WHEN s.status = 'needs_revision' THEN 1 ELSE 2 END ASC, s.created_at DESC
            LIMIT 200
          `;

      let statusSet: Set<string> | null = null;
      if (typeof status === 'string' && status.trim()) {
        statusSet = new Set<string>();
        for (const p of status.split(',').map((x) => x.trim()).filter(Boolean)) {
          if (p === 'pending') {
            statusSet.add('submitted');
            statusSet.add('in_review');
          } else {
            statusSet.add(p);
          }
        }
      }

      const toNum = (v: unknown): number | null => (v !== null && v !== undefined ? Number(v) : null);
      const items = rows
        .filter((row) => (!student_id || row.student_id === student_id) && (!statusSet || statusSet.has(String(row.status))))
        .slice(0, capped)
        .map((row) => ({
          id: String(row.id),
          assignment_id: row.assignment_id ? String(row.assignment_id) : null,
          homework_id: String(row.homework_id),
          homework_title: String(row.title_override || row.homework_title || ''),
          student_id: row.student_id ? String(row.student_id) : null,
          student_name: String(row.student_name || ''),
          attempt_no: Number(row.attempt_no || 1),
          status: String(row.status),
          auto_score: toNum(row.auto_score),
          manual_score: toNum(row.manual_score),
          max_score: toNum(row.max_score),
          attachment_count: Number(row.attachment_count || 0),
          submitted_at: iso(row.created_at),
          reviewed_at: row.reviewed_at ? iso(row.reviewed_at) : null,
        }));

      const lines = items.map(
        (it) => `- ${it.student_name || 'Ученик'} · ${it.homework_title} (${it.id}): ${it.status}, попытка ${it.attempt_no}, вложений ${it.attachment_count}`,
      );
      return okResult(items.length ? `Работ в очереди: ${items.length}\n${lines.join('\n')}` : 'Очередь проверки пуста.', { items });
    },
  );

  server.registerTool(
    'list_assignments',
    {
      title: 'Список назначений',
      description:
        'Возвращает персональные назначения домашних работ учеников с их id (для просмотра статусов и привязки к учебному плану через manage_study_plan).',
      inputSchema: {
        student_id: z.string().min(1).optional().describe('Фильтр по id ученика из list_students'),
        homework_id: z.string().min(1).optional().describe('Фильтр по id домашней работы из list_homeworks'),
        status: z
          .enum(['todo', 'in_progress', 'submitted', 'needs_revision', 'reviewed'])
          .optional()
          .describe('Фильтр по статусу назначения'),
        include_archived: z.boolean().optional().describe('Включать архивные назначения (по умолчанию false)'),
        limit: z.number().int().min(1).max(100).optional().describe('Максимум записей, по умолчанию 50'),
      },
      outputSchema: {
        assignments: z.array(
          z.object({
            id: z.string(),
            student_id: z.string(),
            student_name: z.string(),
            homework_id: z.string(),
            homework_title: z.string(),
            title: z.string(),
            due_at: z.string().nullable(),
            max_attempts: z.number().int(),
            status: z.string(),
            submissions_count: z.number().int(),
            show_answers_after_review: z.boolean(),
            archived_at: z.string().nullable(),
            created_at: z.string(),
          }),
        ),
      },
      annotations: annotations.read,
    },
    async ({ student_id, homework_id, status, include_archived, limit = 50 }) => {
      if (student_id && !(await canAccessStudentMcp(student_id))) {
        return errResult('Нет доступа к этому ученику');
      }

      const showArchived = include_archived === true;
      const rows = isAdminActor
        ? await sql`
            SELECT a.id, a.student_id, a.homework_id, a.title_override, a.due_at, a.max_attempts,
                   a.status, a.show_answers_after_review, a.archived_at, a.created_at,
                   u.full_name AS student_name,
                   h.title AS homework_title,
                   (SELECT COUNT(*)::int FROM submissions s WHERE s.assignment_id = a.id) AS submissions_count
            FROM assignments a
            JOIN users u ON u.id = a.student_id
            LEFT JOIN homework h ON h.id = a.homework_id
            WHERE (${showArchived} OR a.archived_at IS NULL)
              AND (${student_id ?? null}::text IS NULL OR a.student_id = ${student_id ?? null})
              AND (${homework_id ?? null}::text IS NULL OR a.homework_id = ${homework_id ?? null})
              AND (${status ?? null}::text IS NULL OR a.status = ${status ?? null})
            ORDER BY a.due_at ASC NULLS LAST, a.created_at DESC
            LIMIT ${limit}
          `
        : await sql`
            SELECT a.id, a.student_id, a.homework_id, a.title_override, a.due_at, a.max_attempts,
                   a.status, a.show_answers_after_review, a.archived_at, a.created_at,
                   u.full_name AS student_name,
                   h.title AS homework_title,
                   (SELECT COUNT(*)::int FROM submissions s WHERE s.assignment_id = a.id) AS submissions_count
            FROM assignments a
            JOIN teacher_students ts ON ts.student_id = a.student_id AND ts.teacher_id = ${actorUserId}
            JOIN users u ON u.id = a.student_id
            LEFT JOIN homework h ON h.id = a.homework_id
            WHERE (${showArchived} OR a.archived_at IS NULL)
              AND (${student_id ?? null}::text IS NULL OR a.student_id = ${student_id ?? null})
              AND (${homework_id ?? null}::text IS NULL OR a.homework_id = ${homework_id ?? null})
              AND (${status ?? null}::text IS NULL OR a.status = ${status ?? null})
            ORDER BY a.due_at ASC NULLS LAST, a.created_at DESC
            LIMIT ${limit}
          `;

      const assignments = rows.map((row) => {
        const homeworkTitle = String(row.homework_title || '');
        const titleOverride = String(row.title_override || '');
        return {
          id: String(row.id),
          student_id: String(row.student_id),
          student_name: String(row.student_name || ''),
          homework_id: String(row.homework_id),
          homework_title: homeworkTitle,
          title: titleOverride || homeworkTitle,
          due_at: row.due_at ? iso(row.due_at) : null,
          max_attempts: Number(row.max_attempts ?? 3),
          status: String(row.status),
          submissions_count: Number(row.submissions_count || 0),
          show_answers_after_review: row.show_answers_after_review !== false,
          archived_at: row.archived_at ? iso(row.archived_at) : null,
          created_at: iso(row.created_at),
        };
      });

      const lines = assignments.map(
        (a) => `- ${a.student_name} · ${a.title} (id: ${a.id}, homework: ${a.homework_id}): ${a.status}, попыток сдано ${a.submissions_count}`,
      );
      return okResult(
        assignments.length ? `Найдено назначений: ${assignments.length}\n${lines.join('\n')}` : 'Назначений не найдено.',
        { assignments },
      );
    },
  );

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
      annotations: annotations.write,
    },
    async ({ student_id, homework_id, title_override, due_at, max_attempts, show_answers_after_review }) => {
      if (!(await canAccessStudentMcp(student_id))) return errResult('Нет доступа к этому ученику');

      const [studentRows, hwRows] = await Promise.all([
        sql`SELECT id, full_name FROM users WHERE id = ${student_id} AND role = 'student' LIMIT 1`,
        sql`SELECT id, title FROM homework WHERE id = ${homework_id} LIMIT 1`,
      ]);
      if (!studentRows.length) return errResult('Ученик не найден');
      if (!hwRows.length) return errResult('Работа не найдена');

      const due = parseOptionalIsoDate(due_at);
      if (!due.ok) return errResult('Некорректная дата due_at');

      const titleOverride = typeof title_override === 'string' ? title_override.trim().slice(0, 160) : '';
      const id = randomUUID();
      const rows = await sql`
        INSERT INTO assignments (id, student_id, homework_id, teacher_id, title_override, due_at, max_attempts, status, show_answers_after_review)
        VALUES (${id}, ${student_id}, ${homework_id}, ${actorUserId}, ${titleOverride}, ${due.value}::timestamptz, ${max_attempts ?? 3}, 'todo', ${show_answers_after_review ?? true})
        RETURNING *
      `;

      const displayTitle = titleOverride || String(hwRows[0].title);
      await sql`
        INSERT INTO notifications (id, user_id, kind, title, body, link, payload)
        VALUES (${randomUUID()}, ${student_id}, 'assignment_assigned', 'Новое задание', ${displayTitle}, ${`/assignment/${id}`}, ${JSON.stringify({ assignmentId: id, homeworkId: homework_id })}::jsonb)
      `;

      const assignment = {
        id: String(rows[0].id),
        student_id: String(rows[0].student_id),
        homework_id: String(rows[0].homework_id),
        title: displayTitle,
        due_at: rows[0].due_at ? iso(rows[0].due_at) : null,
        max_attempts: Number(rows[0].max_attempts),
        status: String(rows[0].status),
        created_at: iso(rows[0].created_at),
      };
      return okResult(`Назначение «${displayTitle}» создано для ${studentRows[0].full_name}. id: ${id}`, { assignment });
    },
  );

  server.registerTool(
    'manage_study_plan',
    {
      title: 'Управление учебным планом ученика',
      description: 'Позволяет просматривать учебные планы ученика, создавать план, добавлять, обновлять или удалять шаги плана.',
      inputSchema: {
        action: z.enum(['list', 'create_plan', 'add_item', 'update_item', 'delete_item']).describe('Действие над учебным планом'),
        student_id: z.string().min(1).optional().describe('id ученика (для list, create_plan)'),
        plan_id: z.string().min(1).optional().describe('id плана (для add_item, update_item, delete_item)'),
        item_id: z.string().min(1).optional().describe('id пункта плана (для update_item, delete_item)'),
        title: z.string().max(160).optional().describe('Название плана или пункта'),
        kind: z.enum(['lesson', 'assignment', 'milestone']).optional().describe('Тип пункта для add_item и update_item'),
        lesson_id: z.string().optional().describe('id конспекта для kind=lesson (передайте пустую строку в update_item, чтобы отвязать)'),
        assignment_id: z.string().optional().describe('id назначения из list_assignments или create_assignment для kind=assignment (передайте пустую строку в update_item, чтобы отвязать)'),
        due_at: z.string().optional().describe('Срок в ISO-формате'),
        sort_order: z.number().int().optional().describe('Порядок сортировки'),
        status: z.enum(['todo', 'in_progress', 'submitted', 'needs_revision', 'done']).optional().describe('Статус пункта плана'),
      },
      outputSchema: {
        action: z.string(),
        plans: z.array(z.record(z.string(), z.unknown())).optional(),
        plan: z.record(z.string(), z.unknown()).optional(),
        item: z.record(z.string(), z.unknown()).optional(),
        deleted: z.number().int().optional(),
      },
      annotations: annotations.write,
    },
    async ({ action, student_id, plan_id, item_id, title, kind, lesson_id, assignment_id, due_at, sort_order, status }) => {
      if (action === 'list') {
        if (student_id && !(await canAccessStudentMcp(student_id))) return errResult('Нет доступа к этому ученику');
        const planRows = student_id
          ? await sql`SELECT * FROM study_plans WHERE student_id = ${student_id} ORDER BY active DESC, created_at DESC LIMIT 50`
          : isAdminActor
            ? await sql`SELECT * FROM study_plans ORDER BY created_at DESC LIMIT 50`
            : await sql`SELECT sp.* FROM study_plans sp JOIN teacher_students ts ON ts.student_id = sp.student_id AND ts.teacher_id = ${actorUserId} ORDER BY sp.created_at DESC LIMIT 50`;
        const planIds = planRows.map((p) => String(p.id));
        const itemRows = planIds.length
          ? await sql`
              SELECT * FROM plan_items
              WHERE plan_id = ANY(${planIds}::text[])
              ORDER BY sort_order ASC, created_at ASC
            `
          : [];
        const byPlan = new Map<string, FormattedPlanItem[]>();
        for (const it of itemRows) {
          const pid = String(it.plan_id);
          const list = byPlan.get(pid) || [];
          list.push(formatPlanItemRow(it, iso));
          byPlan.set(pid, list);
        }
        const plans = planRows.map((p) => ({
          id: String(p.id),
          student_id: String(p.student_id),
          title: String(p.title),
          active: Boolean(p.active),
          created_at: iso(p.created_at),
          items: byPlan.get(String(p.id)) || [],
        }));
        return okResult(`Найдено планов: ${plans.length}`, { action, plans });
      }

      if (action === 'create_plan') {
        if (!student_id || !title?.trim()) return errResult('Укажите student_id и title');
        if (!(await canAccessStudentMcp(student_id))) return errResult('Нет доступа к этому ученику');
        const studentRows = await sql`SELECT id FROM users WHERE id = ${student_id} AND role = 'student' LIMIT 1`;
        if (!studentRows.length) return errResult('Ученик не найден');
        const id = randomUUID();
        const rows = await sql`INSERT INTO study_plans (id, student_id, teacher_id, title, active) VALUES (${id}, ${student_id}, ${actorUserId}, ${title.trim()}, true) RETURNING *`;
        const plan = {
          id: String(rows[0].id),
          student_id: String(rows[0].student_id),
          title: String(rows[0].title),
          active: Boolean(rows[0].active),
          created_at: iso(rows[0].created_at),
          items: [],
        };
        return okResult(`Учебный план «${plan.title}» создан. id: ${plan.id}`, { action, plan });
      }

      if (!plan_id) return errResult('Укажите plan_id');
      const planRows = await sql`SELECT * FROM study_plans WHERE id = ${plan_id} LIMIT 1`;
      if (!planRows.length) return errResult('План не найден');
      if (!(await canAccessStudentMcp(planRows[0].student_id as string | null))) return errResult('Нет доступа к этому плану');

      const planStudentId = String(planRows[0].student_id);

      const validateAssignmentForPlan = async (candidateId: string | null): Promise<string | null> => {
        if (!candidateId) return null;
        const aRows = await sql`
          SELECT id FROM assignments
          WHERE id = ${candidateId} AND student_id = ${planStudentId} AND archived_at IS NULL
          LIMIT 1
        `;
        if (!aRows.length) return 'Назначение не найдено у этого ученика';
        return null;
      };

      if (action === 'add_item') {
        if (!kind || !title?.trim()) return errResult('Укажите kind и title');
        const due = parseOptionalIsoDate(due_at);
        if (!due.ok) return errResult('Некорректная дата due_at');
        const cleanAssignmentId = assignment_id?.trim() || null;
        const assignErr = await validateAssignmentForPlan(cleanAssignmentId);
        if (assignErr) return errResult(assignErr);
        const rows = await sql`
          INSERT INTO plan_items (id, plan_id, kind, lesson_id, assignment_id, title, due_at, sort_order, status)
          VALUES (${randomUUID()}, ${plan_id}, ${kind}, ${lesson_id?.trim() || null}, ${cleanAssignmentId}, ${title.trim()}, ${due.value}::timestamptz, ${sort_order ?? 100}, ${status ?? 'todo'})
          RETURNING *
        `;
        const item = formatPlanItemRow(rows[0], iso);
        return okResult(`Шаг «${item.title}» добавлен в план.`, { action, item });
      }

      if (action === 'update_item') {
        if (!item_id) return errResult('Укажите item_id');
        const existing = await sql`SELECT * FROM plan_items WHERE id = ${item_id} AND plan_id = ${plan_id} LIMIT 1`;
        if (!existing.length) return errResult('Пункт плана не найден');
        const cur = existing[0];
        const due = due_at !== undefined ? parseOptionalIsoDate(due_at) : { ok: true, value: cur.due_at ? iso(cur.due_at) : null };
        if (!due.ok) return errResult('Некорректная дата due_at');
        const nextKind = kind !== undefined ? kind : String(cur.kind);
        const nextLessonId = lesson_id !== undefined ? lesson_id.trim() || null : (cur.lesson_id ? String(cur.lesson_id) : null);
        const nextAssignmentId =
          assignment_id !== undefined ? assignment_id.trim() || null : (cur.assignment_id ? String(cur.assignment_id) : null);
        if (assignment_id !== undefined && nextAssignmentId) {
          const assignErr = await validateAssignmentForPlan(nextAssignmentId);
          if (assignErr) return errResult(assignErr);
        }
        const rows = await sql`
          UPDATE plan_items
          SET kind = ${nextKind},
              lesson_id = ${nextLessonId},
              assignment_id = ${nextAssignmentId},
              title = ${title !== undefined && title.trim() ? title.trim() : cur.title},
              due_at = ${due.value}::timestamptz,
              sort_order = ${sort_order !== undefined ? sort_order : Number(cur.sort_order)},
              status = ${status !== undefined ? status : cur.status}
          WHERE id = ${item_id} AND plan_id = ${plan_id}
          RETURNING *
        `;
        const item = formatPlanItemRow(rows[0], iso);
        return okResult(`Шаг «${item.title}» обновлён.`, { action, item });
      }

      if (action === 'delete_item') {
        if (!item_id) return errResult('Укажите item_id');
        const rows = await sql`DELETE FROM plan_items WHERE id = ${item_id} AND plan_id = ${plan_id} RETURNING id`;
        if (!rows.length) return errResult('Пункт плана не найден');
        return okResult('Удалено шагов плана: 1', { action, deleted: 1 });
      }

      return errResult('Неизвестное действие');
    },
  );

  server.registerTool(
    'list_question_bank',
    {
      title: 'Банк заданий',
      description:
        'Показывает задания из переиспользуемого банка с необязательными фильтрами по теме, классу, предмету, учебнику, тегу, источнику, статусу проверки, сложности, поисковой строке и пагинации.',
      inputSchema: {
        topic: z.string().optional().describe('Фильтр по теме'),
        grade: z.number().int().min(5).max(11).optional().describe('Класс от 5 до 11'),
        subject: z.string().optional().describe('Фильтр по предмету'),
        textbook_id: z.string().optional().describe('Фильтр по идентификатору учебника (например atanasyan-7-9)'),
        tag: z.string().optional().describe('Фильтр по тегу'),
        source: z.string().optional().describe('Фильтр по источнику'),
        verified: z.boolean().optional().describe('Фильтр по флагу проверки'),
        q: z.string().optional().describe('Поиск по тексту условия, темы, учебника или подсказки'),
        difficulty: z.number().int().min(1).max(5).optional().describe('Сложность от 1 до 5'),
        limit: z.number().int().min(1).max(200).optional().describe('Максимум заданий, по умолчанию 50'),
        offset: z.number().int().min(0).optional().describe('Смещение пагинации, по умолчанию 0'),
      },
      outputSchema: {
        items: z.array(
          z.object({
            id: z.string(),
            topic: z.string(),
            difficulty: z.number().int(),
            grade: z.number().int().nullable(),
            subject: z.string(),
            tags: z.array(z.string()),
            source: z.string(),
            fingerprint: z.string().nullable(),
            verified: z.boolean(),
            textbook_id: z.string().nullable(),
            section_ref: z.string().nullable(),
            exercise_number: z.string().nullable(),
            question: z.record(z.string(), z.unknown()),
            created_by: z.string().nullable(),
            created_at: z.string(),
            updated_at: z.string(),
          }),
        ),
        total: z.number().int().nonnegative(),
        limit: z.number().int().positive(),
        offset: z.number().int().nonnegative(),
      },
      annotations: annotations.read,
    },
    async ({ topic, grade, subject, textbook_id, tag, source, verified, q, difficulty, limit, offset }) => {
      const result = await queryQuestionBank(sql, {
        topic,
        grade,
        subject,
        textbookId: textbook_id,
        tag,
        source,
        verified,
        q,
        difficulty,
        limit,
        offset,
        defaultLimit: 50,
        maxLimit: 200,
      });

      const items = result.items.map((item) => ({
        id: item.id,
        topic: item.topic,
        difficulty: item.difficulty,
        grade: item.grade,
        subject: item.subject,
        tags: item.tags,
        source: item.source,
        fingerprint: item.fingerprint,
        verified: item.verified,
        textbook_id: item.textbookId,
        section_ref: item.sectionRef,
        exercise_number: item.exerciseNumber,
        question:
          item.question && typeof item.question === 'object'
            ? (item.question as unknown as Record<string, unknown>)
            : {},
        created_by: item.createdBy,
        created_at: item.createdAt,
        updated_at: item.updatedAt,
      }));

      const lines = items.map(
        (it) =>
          `- [${it.topic || NO_TOPIC}, сложность ${it.difficulty}${it.grade ? `, ${it.grade} кл.` : ''}${it.textbook_id ? `, ${it.textbook_id}${it.exercise_number ? ` № ${it.exercise_number}` : ''}` : ''}] (${it.id}): ${String(it.question.prompt || '').slice(0, 80)}`,
      );
      return okResult(
        items.length
          ? `Заданий в банке: ${items.length} из ${result.total}\n${lines.join('\n')}`
          : 'Подходящих заданий в банке нет.',
        {
          items,
          total: result.total,
          limit: result.limit,
          offset: result.offset,
        },
      );
    },
  );
}
