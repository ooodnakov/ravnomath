import { randomUUID } from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { flattenQuestions, sanitizeHomework, type HomeworkData, type HomeworkLike } from '../lib.ts';
import { formatMasteryRow } from './modules/mastery.ts';
import { MAX_UPLOAD_BYTES, saveUploadedAttachment } from './modules/media.ts';
import { submitAssignmentCore } from './modules/submissions-service.ts';
import { checkAccess } from './shared/entitlements.ts';
import { deleteStorageKeys } from './shared/http.ts';
import type { McpToolContext } from './mcp.ts';
import type { DbRow } from './types.ts';

const MAX_NOTE_LENGTH = 5000;
const MAX_QUOTE_LENGTH = 500;
const MAX_CONTEXT_LENGTH = 80;
const MAX_SUBMIT_PHOTOS = 6;
const MAX_PHOTO_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_PHOTO_BYTES = 16 * 1024 * 1024;
const PHOTO_IMAGE_MIME_TYPES: Record<string, true> = {
  'image/jpeg': true,
  'image/png': true,
  'image/webp': true,
};

function decodeBase64Photo(
  raw: unknown,
): { error: string; buffer?: undefined } | { error?: undefined; buffer: Buffer } {
  if (typeof raw !== 'string') return { error: 'Некорректные данные фото' };
  let value = raw.trim();
  if (!value) return { error: 'Пустой файл' };
  if (value.startsWith('data:')) {
    const comma = value.indexOf(',');
    if (comma < 0) return { error: 'Некорректные данные фото' };
    value = value.slice(comma + 1);
  }
  value = value.replace(/\s+/g, '');
  if (
    !value ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(value) ||
    value.length % 4 === 1 ||
    (value.includes('=') && value.length % 4 !== 0)
  ) {
    return { error: 'Некорректные данные фото' };
  }
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  const decodedLength = Math.floor((value.length * 3) / 4) - padding;
  if (decodedLength > MAX_UPLOAD_BYTES) {
    return { error: 'Размер файла не должен превышать 15 МБ' };
  }
  const buffer = Buffer.from(value, 'base64');
  if (buffer.length === 0) return { error: 'Файл пустой' };
  if (buffer.length > MAX_UPLOAD_BYTES) {
    return { error: 'Размер файла не должен превышать 15 МБ' };
  }
  return { buffer };
}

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

interface StudentPlanItem {
  id: string;
  plan_id: string;
  kind: string;
  lesson_id: string | null;
  assignment_id: string | null;
  title: string;
  due_at: string | null;
  sort_order: number;
  status: string;
  lesson_title: string | null;
  lesson_topic: string | null;
  assignment_status: string | null;
  homework_title: string | null;
}

interface FormattedAnnotation {
  id: string;
  kind: string;
  comment_md: string;
}

const planItemSchema = z.object({
  id: z.string(),
  plan_id: z.string(),
  kind: z.string(),
  lesson_id: z.string().nullable(),
  assignment_id: z.string().nullable(),
  title: z.string(),
  due_at: z.string().nullable(),
  sort_order: z.number().int(),
  status: z.string(),
  lesson_title: z.string().nullable(),
  lesson_topic: z.string().nullable(),
  assignment_status: z.string().nullable(),
  homework_title: z.string().nullable(),
});

const studyPlanSchema = z.object({
  id: z.string(),
  title: z.string(),
  active: z.boolean(),
  created_at: z.string(),
  items: z.array(planItemSchema),
});

const lessonSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  topic: z.string(),
  summary: z.string(),
  order: z.number().int(),
  grade: z.number().int().min(5).max(11).nullable(),
  subject: z.string(),
  source: z.enum(['repo', 'db']),
  progress_status: z.enum(['unread', 'reading', 'completed']),
  completed_at: z.string().nullable(),
  updated_at: z.string(),
});

const personalLessonNoteSchema = z.object({
  id: z.string(),
  lesson_id: z.string(),
  lesson_title: z.string(),
  lesson_topic: z.string(),
  content: z.string(),
  quote: z.string(),
  prefix: z.string(),
  suffix: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
});

function parseStudentLessonGrade(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isInteger(n) && n >= 5 && n <= 11 ? n : null;
}

function formatLessonSummary(row: DbRow, iso: (value: unknown) => string) {
  const progressStatus: 'unread' | 'reading' | 'completed' =
    row.progress_status === 'completed' || row.progress_status === 'reading'
      ? row.progress_status
      : 'unread';
  return {
    id: String(row.id),
    title: String(row.title),
    topic: typeof row.topic === 'string' ? row.topic : '',
    summary: typeof row.summary === 'string' ? row.summary : '',
    order: typeof row.sort_order === 'number' ? row.sort_order : 1000,
    grade: parseStudentLessonGrade(row.grade),
    subject: typeof row.subject === 'string' ? row.subject : '',
    source: (row.source === 'repo' ? 'repo' : 'db') as 'repo' | 'db',
    progress_status: progressStatus,
    completed_at: row.completed_at ? iso(row.completed_at) : null,
    updated_at: iso(row.updated_at),
  };
}

function formatPersonalLessonNote(row: DbRow, iso: (value: unknown) => string) {
  return {
    id: String(row.id),
    lesson_id: String(row.note_id),
    lesson_title: typeof row.lesson_title === 'string' ? row.lesson_title : '',
    lesson_topic: typeof row.lesson_topic === 'string' ? row.lesson_topic : '',
    content: String(row.content || ''),
    quote: String(row.quote || ''),
    prefix: String(row.prefix || ''),
    suffix: String(row.suffix || ''),
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

export function registerStudentMcpTools(server: McpServer, ctx: McpToolContext): void {
  const { sql, storage, actorUserId, iso, okResult, errResult, annotations } = ctx;
  if (!actorUserId) return;
  const studentActor = { id: actorUserId, role: 'student' as const, active: true };

  // 1. get_my_profile_and_plan
  server.registerTool(
    'get_my_profile_and_plan',
    {
      title: 'Мой профиль и учебный план',
      description:
        'Возвращает данные профиля ученика и его учебный план (активный и все планы со списком уроков, заданий и вех).',
      outputSchema: {
        profile: z.object({
          id: z.string(),
          email: z.string(),
          full_name: z.string(),
          role: z.string(),
          grammatical_gender: z.string(),
          grade: z.string(),
          timezone: z.string(),
          email_verified: z.boolean(),
          email_notifications: z.boolean(),
          created_at: z.string(),
        }),
        active_plan: studyPlanSchema.nullable(),
        plans: z.array(studyPlanSchema),
      },
      annotations: annotations.read,
    },
    async () => {
      const userRows = await sql`
        SELECT id, email, full_name, role, grammatical_gender, grade, timezone,
               email_verified_at, email_notifications, created_at
        FROM users
        WHERE id = ${actorUserId} AND active = true
        LIMIT 1
      `;
      if (!userRows.length) return errResult('Профиль не найден');
      const u = userRows[0];

      const [planRows, itemRows] = await Promise.all([
        sql`
          SELECT * FROM study_plans
          WHERE student_id = ${actorUserId}
          ORDER BY active DESC, created_at DESC
        `,
        sql`
          SELECT pi.*,
            n.title AS lesson_title, n.topic AS lesson_topic,
            a.status AS assignment_status, h.title AS homework_title
          FROM plan_items pi
          JOIN study_plans sp ON sp.id = pi.plan_id
          LEFT JOIN notes n ON n.id = pi.lesson_id
          LEFT JOIN assignments a ON a.id = pi.assignment_id AND a.student_id = ${actorUserId}
          LEFT JOIN homework h ON h.id = a.homework_id
          WHERE sp.student_id = ${actorUserId}
          ORDER BY pi.sort_order ASC, pi.created_at ASC
        `,
      ]);

      const itemsByPlan = new Map<string, StudentPlanItem[]>();
      for (const it of itemRows) {
        const pid = String(it.plan_id);
        const list = itemsByPlan.get(pid) || [];
        list.push({
          id: String(it.id),
          plan_id: pid,
          kind: String(it.kind),
          lesson_id: it.lesson_id ? String(it.lesson_id) : null,
          assignment_id: it.assignment_id ? String(it.assignment_id) : null,
          title: String(it.title),
          due_at: it.due_at ? iso(it.due_at) : null,
          sort_order: Number(it.sort_order || 0),
          status: String(it.status),
          lesson_title: it.lesson_title ? String(it.lesson_title) : null,
          lesson_topic: it.lesson_topic ? String(it.lesson_topic) : null,
          assignment_status: it.assignment_status ? String(it.assignment_status) : null,
          homework_title: it.homework_title ? String(it.homework_title) : null,
        });
        itemsByPlan.set(pid, list);
      }

      const plans = planRows.map((p) => ({
        id: String(p.id),
        title: String(p.title),
        active: Boolean(p.active),
        created_at: iso(p.created_at),
        items: itemsByPlan.get(String(p.id)) || [],
      }));
      const activePlan = plans.find((p) => p.active) || plans[0] || null;

      const profile = {
        id: String(u.id),
        email: String(u.email),
        full_name: String(u.full_name),
        role: String(u.role),
        grammatical_gender: String(u.grammatical_gender || 'neutral'),
        grade: String(u.grade || ''),
        timezone: String(u.timezone || 'Europe/Moscow'),
        email_verified: Boolean(u.email_verified_at),
        email_notifications: u.email_notifications !== false,
        created_at: iso(u.created_at),
      };

      const lines = [`Ученик: ${profile.full_name}${profile.grade ? ` (${profile.grade})` : ''}`];
      if (activePlan) {
        lines.push(`Активный план: «${activePlan.title}» (пунктов: ${activePlan.items.length})`);
        for (const item of activePlan.items) {
          lines.push(`- [${item.status}] (${item.kind}) ${item.title}`);
        }
      } else {
        lines.push('Учебный план пока не назначен.');
      }

      return okResult(lines.join('\n'), { profile, active_plan: activePlan, plans });
    },
  );

  // 2. list_my_assignments
  server.registerTool(
    'list_my_assignments',
    {
      title: 'Мои задания',
      description: 'Возвращает список ваших назначенных заданий, их статусы, сроки и число попыток.',
      inputSchema: {
        status: z
          .string()
          .optional()
          .describe('Фильтр по статусу (todo, in_progress, submitted, reviewed, needs_revision)'),
      },
      outputSchema: {
        assignments: z.array(
          z.object({
            id: z.string(),
            homework_id: z.string(),
            title: z.string(),
            description: z.string(),
            status: z.string(),
            due_at: z.string().nullable(),
            max_attempts: z.number().int(),
            attempts_used: z.number().int(),
            question_count: z.number().int(),
            last_submission_id: z.string().nullable(),
            last_submission_status: z.string().nullable(),
            created_at: z.string(),
          }),
        ),
      },
      annotations: annotations.read,
    },
    async ({ status }) => {
      const rows = await sql`
        SELECT a.*,
          h.title AS homework_title,
          h.data AS homework_data,
          (SELECT COUNT(*)::int FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ${actorUserId}) AS attempts_used,
          (SELECT s.id FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ${actorUserId} ORDER BY s.attempt_no DESC, s.created_at DESC LIMIT 1) AS last_submission_id,
          (SELECT s.status FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ${actorUserId} ORDER BY s.attempt_no DESC, s.created_at DESC LIMIT 1) AS last_submission_status
        FROM assignments a
        JOIN homework h ON h.id = a.homework_id
        WHERE a.student_id = ${actorUserId}
        ORDER BY
          CASE WHEN a.due_at IS NULL THEN 1 ELSE 0 END ASC,
          a.due_at ASC,
          a.created_at DESC
        LIMIT 100
      `;

      const statusFilter = typeof status === 'string' && status.trim() ? status.trim() : null;
      const assignments = rows
        .filter((row) => !statusFilter || row.status === statusFilter)
        .map((row) => ({
          id: String(row.id),
          homework_id: String(row.homework_id),
          title: String(row.title_override || row.homework_title || 'Задание'),
          description: typeof row.homework_data?.description === 'string' ? row.homework_data.description : '',
          status: String(row.status),
          due_at: row.due_at ? iso(row.due_at) : null,
          max_attempts: Number(row.max_attempts || 1),
          attempts_used: Number(row.attempts_used || 0),
          question_count: flattenQuestions(row.homework_data as HomeworkLike).length,
          last_submission_id: row.last_submission_id ? String(row.last_submission_id) : null,
          last_submission_status: row.last_submission_status ? String(row.last_submission_status) : null,
          created_at: iso(row.created_at),
        }));

      const lines = assignments.map(
        (a) => `- ${a.title} (${a.id}): статус ${a.status}, заданий ${a.question_count}, попыток ${a.attempts_used}/${a.max_attempts}`,
      );
      return okResult(
        assignments.length ? `Назначений: ${assignments.length}\n${lines.join('\n')}` : 'Назначенных заданий пока нет.',
        { assignments },
      );
    },
  );

  // 3. get_my_assignment (ALWAYS sanitized — never leaks answers, rubrics, or modelAnswer)
  server.registerTool(
    'get_my_assignment',
    {
      title: 'Открыть моё задание',
      description:
        'Возвращает условия, темы и подсказки вашего задания без правильных ответов и критериев проверки, а также ваш черновик и список попыток.',
      inputSchema: {
        assignment_id: z.string().min(1).describe('id назначения из list_my_assignments'),
      },
      outputSchema: {
        assignment: z.object({
          id: z.string(),
          homework_id: z.string(),
          title: z.string(),
          status: z.string(),
          due_at: z.string().nullable(),
          max_attempts: z.number().int(),
          attempts_used: z.number().int(),
          allow_attachments: z.boolean(),
          created_at: z.string(),
        }),
        homework: z.record(z.string(), z.unknown()),
        draft: z.object({
          payload: z.record(z.string(), z.unknown()),
          updated_at: z.string().nullable(),
        }),
        submissions: z.array(
          z.object({
            id: z.string(),
            attempt_no: z.number().int(),
            status: z.string(),
            manual_score: z.number().nullable(),
            max_score: z.number().nullable(),
            created_at: z.string(),
            reviewed_at: z.string().nullable(),
          }),
        ),
      },
      annotations: annotations.read,
    },
    async ({ assignment_id }) => {
      const rows = await sql`
        SELECT a.*, h.title AS homework_title, h.data AS homework_data, h.allow_attachments
        FROM assignments a
        JOIN homework h ON h.id = a.homework_id
        WHERE a.id = ${assignment_id}
          AND a.student_id = ${actorUserId}
        LIMIT 1
      `;
      if (!rows.length) return errResult('Назначение не найдено или нет доступа');
      const row = rows[0];

      const [draftRows, subRows] = await Promise.all([
        sql`
          SELECT payload, updated_at
          FROM drafts
          WHERE assignment_id = ${assignment_id} AND student_id = ${actorUserId}
          LIMIT 1
        `,
        sql`
          SELECT id, attempt_no, status, manual_score, max_score, created_at, reviewed_at
          FROM submissions
          WHERE assignment_id = ${assignment_id} AND student_id = ${actorUserId}
          ORDER BY attempt_no DESC, created_at DESC
        `,
      ]);

      const hwData = (row.homework_data || { title: String(row.homework_title || ''), questions: [] }) as HomeworkData;
      const sanitized = sanitizeHomework(hwData);
      const homework = { ...sanitized, id: String(row.homework_id) };

      const assignment = {
        id: String(row.id),
        homework_id: String(row.homework_id),
        title: String(row.title_override || row.homework_title || 'Задание'),
        status: String(row.status),
        due_at: row.due_at ? iso(row.due_at) : null,
        max_attempts: Number(row.max_attempts || 1),
        attempts_used: subRows.length,
        allow_attachments: row.allow_attachments !== false,
        created_at: iso(row.created_at),
      };

      const draft = draftRows.length
        ? {
            payload:
              draftRows[0].payload && typeof draftRows[0].payload === 'object'
                ? (draftRows[0].payload as Record<string, unknown>)
                : {},
            updated_at: draftRows[0].updated_at ? iso(draftRows[0].updated_at) : null,
          }
        : { payload: {}, updated_at: null };

      const submissions = subRows.map((s) => {
        const hasFeedback = s.status === 'reviewed' || s.status === 'needs_revision';
        return {
          id: String(s.id),
          attempt_no: Number(s.attempt_no || 1),
          status: String(s.status),
          manual_score: hasFeedback && s.manual_score !== null ? Number(s.manual_score) : null,
          max_score: s.max_score !== null ? Number(s.max_score) : null,
          created_at: iso(s.created_at),
          reviewed_at: s.reviewed_at ? iso(s.reviewed_at) : null,
        };
      });

      const qLines = flattenQuestions(homework).map(
        (q) => `${q.displayNumber}. [${q.type}${q.topic ? `, ${q.topic}` : ''}] (${q.id}) ${q.parentPrompt ? `${q.parentPrompt} — ` : ''}${q.prompt}`,
      );
      return okResult(`Задание «${assignment.title}» (${assignment.status}):\n${qLines.join('\n')}`, {
        assignment,
        homework,
        draft,
        submissions,
      });
    },
  );

  // 4. list_my_submissions
  server.registerTool(
    'list_my_submissions',
    {
      title: 'Мои отправленные работы',
      description: 'Возвращает историю ваших отправленных попыток и статусы их проверки.',
      inputSchema: {
        assignment_id: z.string().optional().describe('Фильтр по id назначения'),
        limit: z.number().int().min(1).max(100).optional().describe('Максимум записей (по умолчанию 50)'),
      },
      outputSchema: {
        submissions: z.array(
          z.object({
            id: z.string(),
            homework_id: z.string(),
            assignment_id: z.string().nullable(),
            title: z.string(),
            attempt_no: z.number().int(),
            status: z.string(),
            auto_score: z.number().nullable(),
            manual_score: z.number().nullable(),
            max_score: z.number().nullable(),
            summary_comment: z.string(),
            created_at: z.string(),
            reviewed_at: z.string().nullable(),
          }),
        ),
      },
      annotations: annotations.read,
    },
    async ({ assignment_id, limit }) => {
      const cap = Math.min(100, Math.max(1, Number(limit) || 50));
      const rows = assignment_id
        ? await sql`
            SELECT s.id, s.homework_id, s.assignment_id, s.attempt_no, s.status,
                   s.auto_score, s.manual_score, s.max_score, s.summary_comment,
                   s.created_at, s.reviewed_at,
                   h.title AS homework_title,
                   a.title_override, a.show_answers_after_review
            FROM submissions s
            JOIN homework h ON h.id = s.homework_id
            LEFT JOIN assignments a ON a.id = s.assignment_id
            WHERE s.student_id = ${actorUserId} AND s.assignment_id = ${assignment_id}
            ORDER BY s.created_at DESC
            LIMIT ${cap}
          `
        : await sql`
            SELECT s.id, s.homework_id, s.assignment_id, s.attempt_no, s.status,
                   s.auto_score, s.manual_score, s.max_score, s.summary_comment,
                   s.created_at, s.reviewed_at,
                   h.title AS homework_title,
                   a.title_override, a.show_answers_after_review
            FROM submissions s
            JOIN homework h ON h.id = s.homework_id
            LEFT JOIN assignments a ON a.id = s.assignment_id
            WHERE s.student_id = ${actorUserId}
            ORDER BY s.created_at DESC
            LIMIT ${cap}
          `;

      const submissions = rows.map((row) => {
        const isReviewed = row.status === 'reviewed';
        const hasFeedback = isReviewed || row.status === 'needs_revision';
        const canSeeAnswers = isReviewed && row.show_answers_after_review !== false;
        return {
          id: String(row.id),
          homework_id: String(row.homework_id),
          assignment_id: row.assignment_id ? String(row.assignment_id) : null,
          title: String(row.title_override || row.homework_title || 'Работа'),
          attempt_no: Number(row.attempt_no || 1),
          status: String(row.status),
          auto_score: canSeeAnswers && row.auto_score !== null ? Number(row.auto_score) : null,
          manual_score: hasFeedback && row.manual_score !== null ? Number(row.manual_score) : null,
          max_score: row.max_score !== null ? Number(row.max_score) : null,
          summary_comment: hasFeedback ? String(row.summary_comment || '') : '',
          created_at: iso(row.created_at),
          reviewed_at: row.reviewed_at ? iso(row.reviewed_at) : null,
        };
      });

      const lines = submissions.map(
        (s) => `- ${s.title} (${s.id}): попытка ${s.attempt_no}, статус ${s.status}${s.manual_score !== null ? `, балл ${s.manual_score}/${s.max_score ?? ''}` : ''}`,
      );
      return okResult(
        submissions.length ? `Отправленных работ: ${submissions.length}\n${lines.join('\n')}` : 'Отправленных работ пока нет.',
        { submissions },
      );
    },
  );

  // 5. get_my_submission (hides answer keys & auto results on needs_revision and unreviewed submissions)
  server.registerTool(
    'get_my_submission',
    {
      title: 'Просмотр моей работы',
      description:
        'Возвращает ваши ответы, комментарии преподавателя и оценки по работе. На статусах submitted, in_review и needs_revision правильные ответы и автовердикты скрыты.',
      inputSchema: {
        submission_id: z.string().min(1).describe('id отправленной работы из list_my_submissions'),
      },
      outputSchema: {
        submission: z.object({
          id: z.string(),
          homework_id: z.string(),
          assignment_id: z.string().nullable(),
          title: z.string(),
          attempt_no: z.number().int(),
          status: z.string(),
          answers: z.record(z.string(), z.unknown()),
          results: z.record(z.string(), z.unknown()).nullable(),
          skipped: z.array(z.string()),
          self_checks: z.record(z.string(), z.unknown()),
          hints_opened: z.array(z.string()),
          comments: z.record(z.string(), z.string()),
          auto_score: z.number().nullable(),
          manual_score: z.number().nullable(),
          max_score: z.number().nullable(),
          summary_comment: z.string(),
          answers_visible: z.boolean(),
          created_at: z.string(),
          reviewed_at: z.string().nullable(),
        }),
        homework: z.record(z.string(), z.unknown()),
        reviews: z.array(
          z.object({
            id: z.string(),
            question_id: z.string(),
            verdict: z.string(),
            points: z.number(),
            max_points: z.number(),
            comment_md: z.string(),
          }),
        ),
        attachments: z.array(
          z.object({
            id: z.string(),
            question_id: z.string().nullable(),
            original_name: z.string(),
            mime_type: z.string(),
            url: z.string().nullable(),
            annotations: z.array(
              z.object({
                id: z.string(),
                kind: z.string(),
                comment_md: z.string(),
              }),
            ),
          }),
        ),
      },
      annotations: annotations.read,
    },
    async ({ submission_id }) => {
      const rows = await sql`
        SELECT s.*,
               h.title AS homework_title, h.data AS homework_data,
               a.title_override, a.show_answers_after_review
        FROM submissions s
        JOIN homework h ON h.id = s.homework_id
        LEFT JOIN assignments a ON a.id = s.assignment_id
        WHERE s.id = ${submission_id}
          AND s.student_id = ${actorUserId}
        LIMIT 1
      `;
      if (!rows.length) return errResult('Работа не найдена или нет доступа');
      const sub = rows[0];

      const [reviewRows, attRows] = await Promise.all([
        sql`SELECT * FROM submission_reviews WHERE submission_id = ${submission_id} ORDER BY created_at ASC`,
        sql`
          SELECT * FROM submission_attachments
          WHERE submission_id = ${submission_id}
          ORDER BY question_id ASC, page_order ASC, created_at ASC
        `,
      ]);

      const annotationsByAttachment = new Map<string, FormattedAnnotation[]>();
      if (attRows.length) {
        const annRows = await sql`
          SELECT aa.id, aa.attachment_id, aa.kind, aa.comment_md
          FROM attachment_annotations aa
          JOIN submission_attachments sa ON sa.id = aa.attachment_id
          WHERE sa.submission_id = ${submission_id}
          ORDER BY aa.created_at ASC
        `;
        for (const ann of annRows) {
          const aid = String(ann.attachment_id);
          const list = annotationsByAttachment.get(aid) || [];
          list.push({
            id: String(ann.id),
            kind: String(ann.kind),
            comment_md: String(ann.comment_md || ''),
          });
          annotationsByAttachment.set(aid, list);
        }
      }

      const isReviewed = sub.status === 'reviewed';
      const canSeeFeedback = isReviewed || sub.status === 'needs_revision';
      const canSeeAnswers = isReviewed && sub.show_answers_after_review !== false;

      const hwData = (sub.homework_data || { title: String(sub.homework_title || ''), questions: [] }) as HomeworkData;
      const homework = canSeeAnswers
        ? { ...sanitizeHomework(hwData, { includeAnswers: true }), id: String(sub.homework_id) }
        : { ...sanitizeHomework(hwData), id: String(sub.homework_id) };

      const submission = {
        id: String(sub.id),
        homework_id: String(sub.homework_id),
        assignment_id: sub.assignment_id ? String(sub.assignment_id) : null,
        title: String(sub.title_override || sub.homework_title || 'Работа'),
        attempt_no: Number(sub.attempt_no || 1),
        status: String(sub.status),
        answers: sub.answers && typeof sub.answers === 'object' ? (sub.answers as Record<string, unknown>) : {},
        results:
          canSeeAnswers && sub.results && typeof sub.results === 'object'
            ? (sub.results as Record<string, unknown>)
            : null,
        skipped: Array.isArray(sub.skipped) ? (sub.skipped as string[]) : [],
        self_checks:
          sub.self_checks && typeof sub.self_checks === 'object'
            ? (sub.self_checks as Record<string, unknown>)
            : {},
        hints_opened: Array.isArray(sub.hints_opened) ? (sub.hints_opened as string[]) : [],
        comments:
          canSeeFeedback && sub.comments && typeof sub.comments === 'object'
            ? (sub.comments as Record<string, string>)
            : {},
        auto_score: canSeeAnswers && sub.auto_score !== null ? Number(sub.auto_score) : null,
        manual_score: canSeeFeedback && sub.manual_score !== null ? Number(sub.manual_score) : null,
        max_score: sub.max_score !== null ? Number(sub.max_score) : null,
        summary_comment: canSeeFeedback ? String(sub.summary_comment || '') : '',
        answers_visible: canSeeAnswers,
        created_at: iso(sub.created_at),
        reviewed_at: sub.reviewed_at ? iso(sub.reviewed_at) : null,
      };

      const reviews = (canSeeFeedback ? reviewRows : []).map((r) => ({
        id: String(r.id),
        question_id: String(r.question_id),
        verdict: String(r.verdict),
        points: Number(r.points || 0),
        max_points: Number(r.max_points || 1),
        comment_md: String(r.comment_md || ''),
      }));

      const attachments = attRows.map((att) => ({
        id: String(att.id),
        question_id: att.question_id !== null && att.question_id !== undefined ? String(att.question_id) : null,
        original_name: String(att.original_name || 'Файл'),
        mime_type: String(att.mime_type || 'application/octet-stream'),
        url: storage && typeof storage.signDownloadUrl === 'function' ? storage.signDownloadUrl(String(att.id)) : null,
        annotations: canSeeFeedback ? annotationsByAttachment.get(String(att.id)) || [] : [],
      }));

      return okResult(
        `Работа «${submission.title}» (попытка ${submission.attempt_no}, статус: ${submission.status})${submission.summary_comment ? `\nКомментарий: ${submission.summary_comment}` : ''}`,
        { submission, homework, reviews, attachments },
      );
    },
  );

  // 6. get_my_mastery
  server.registerTool(
    'get_my_mastery',
    {
      title: 'Моё освоение тем',
      description: 'Возвращает ваши показатели освоения тем по алгоритму FSRS: точность, стабильность и темы к повторению.',
      outputSchema: {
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
    async () => {
      const rows = await sql`
        SELECT * FROM topic_mastery
        WHERE user_id = ${actorUserId}
        ORDER BY mastery_score ASC, topic ASC
      `;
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
        topics.length ? `Освоение тем (${topics.length}):\n${lines.join('\n')}` : 'Данных по освоению тем пока нет.',
        { topics },
      );
    },
  );

  // 7. list_lessons
  server.registerTool(
    'list_lessons',
    {
      title: 'Список уроков',
      description: 'Возвращает доступные уроки учебника с темами, краткими описаниями и вашим статусом изучения.',
      inputSchema: {
        topic: z.string().optional().describe('Фильтр по теме'),
        grade: z.number().int().min(5).max(11).optional().describe('Фильтр по классу (5–11)'),
        subject: z.string().optional().describe('Фильтр по предмету'),
        query: z.string().optional().describe('Поиск по названию, теме или описанию'),
      },
      outputSchema: {
        lessons: z.array(lessonSummarySchema),
      },
      annotations: annotations.read,
    },
    async ({ topic, grade, subject, query }) => {
      const rows = await sql`
        SELECT n.id, n.title, n.topic, n.summary, n.sort_order, n.grade, n.subject, n.source, n.module_id, n.updated_at,
               lp.status AS progress_status, lp.completed_at
        FROM notes n
        LEFT JOIN lesson_progress lp ON lp.lesson_id = n.id AND lp.user_id = ${actorUserId}
        ORDER BY n.sort_order ASC, n.created_at ASC
        LIMIT 1000
      `;

      // Batch lesson entitlements & gated module checks instead of N+1 checkAccess() per row
      const entRows = await sql<{
        scope_id: string;
        status: string;
        starts_at: string | Date | null;
        ends_at: string | Date | null;
      }>`
        SELECT scope_id, status, starts_at, ends_at
        FROM entitlements
        WHERE user_id = ${actorUserId} AND scope_type = 'lesson'
      `;
      const now = Date.now();
      const isEntitlementActive = (e: {
        status: string;
        starts_at: string | Date | null;
        ends_at: string | Date | null;
      }) => {
        if (e.status !== 'active') return false;
        if (e.starts_at && new Date(e.starts_at).getTime() > now) return false;
        if (e.ends_at && new Date(e.ends_at).getTime() <= now) return false;
        return true;
      };
      const globalLessonEnts = entRows.filter((e) => e.scope_id === '');
      const entsByLesson = new Map<string, typeof entRows>();
      for (const e of entRows) {
        if (!e.scope_id) continue;
        const list = entsByLesson.get(e.scope_id) ?? [];
        list.push(e);
        entsByLesson.set(e.scope_id, list);
      }

      const gatedModuleIds = [
        ...new Set(rows.filter((r) => r.module_id).map((r) => String(r.module_id))),
      ];
      let moduleCourseMap = new Map<string, string | null>();
      let enrolledCourseIds = new Set<string>();
      let plannedLessonIds = new Set<string>();
      if (gatedModuleIds.length > 0) {
        const [modRows, enrRows, planRows] = await Promise.all([
          sql<{ id: string; course_id: string | null }>`
            SELECT id, course_id FROM modules WHERE id = ANY(${gatedModuleIds}::text[])
          `,
          sql<{ course_id: string }>`
            SELECT course_id FROM enrollments WHERE user_id = ${actorUserId} AND status = 'active'
          `,
          sql<{ lesson_id: string }>`
            SELECT pi.lesson_id
            FROM plan_items pi
            JOIN study_plans sp ON sp.id = pi.plan_id
            WHERE sp.student_id = ${actorUserId} AND pi.lesson_id IS NOT NULL
          `,
        ]);
        moduleCourseMap = new Map(
          modRows.map((m) => [String(m.id), m.course_id ? String(m.course_id) : null]),
        );
        enrolledCourseIds = new Set(enrRows.map((e) => String(e.course_id)));
        plannedLessonIds = new Set(planRows.map((p) => String(p.lesson_id)));
      }

      const topicFilter = typeof topic === 'string' && topic.trim() ? topic.trim().toLowerCase() : null;
      const gradeFilter = typeof grade === 'number' && Number.isInteger(grade) ? grade : null;
      const subjectFilter = typeof subject === 'string' && subject.trim() ? subject.trim().toLowerCase() : null;
      const queryFilter = typeof query === 'string' && query.trim() ? query.trim().toLowerCase() : null;

      const lessons: ReturnType<typeof formatLessonSummary>[] = [];
      for (const row of rows) {
        const lessonId = String(row.id);
        const lessonEnts = entsByLesson.get(lessonId);
        let allowed: boolean;
        if (globalLessonEnts.length > 0 || (lessonEnts && lessonEnts.length > 0)) {
          const combined = lessonEnts ? [...globalLessonEnts, ...lessonEnts] : globalLessonEnts;
          allowed = combined.some(isEntitlementActive);
        } else if (!row.module_id) {
          allowed = true;
        } else {
          const courseId = moduleCourseMap.get(String(row.module_id)) ?? null;
          allowed = !courseId || enrolledCourseIds.has(courseId) || plannedLessonIds.has(lessonId);
        }
        if (!allowed) continue;

        const item = formatLessonSummary(row, iso);
        if (topicFilter && item.topic.toLowerCase() !== topicFilter) continue;
        if (gradeFilter !== null && item.grade !== gradeFilter) continue;
        if (subjectFilter && item.subject.toLowerCase() !== subjectFilter) continue;
        if (queryFilter) {
          const hay = `${item.title}\n${item.topic}\n${item.subject}\n${item.summary}`.toLowerCase();
          if (!hay.includes(queryFilter)) continue;
        }
        lessons.push(item);
      }

      const lines = lessons.map(
        (l) =>
          `- ${l.title} (${l.id})${l.grade ? ` · ${l.grade} кл.` : ''}${l.subject ? ` · ${l.subject}` : ''}${l.topic ? ` · ${l.topic}` : ''} [${l.progress_status}]`,
      );
      return okResult(lessons.length ? `Уроков: ${lessons.length}\n${lines.join('\n')}` : 'Уроков не найдено.', {
        lessons,
      });
    },
  );

  // 8. get_lesson
  server.registerTool(
    'get_lesson',
    {
      title: 'Открыть урок',
      description: 'Возвращает полный текст урока в Markdown + KaTeX, ваш прогресс изучения и личные заметки к этому уроку.',
      inputSchema: {
        id: z.string().min(1).describe('id урока из list_lessons'),
      },
      outputSchema: {
        lesson: lessonSummarySchema.extend({ content: z.string() }),
        personal_notes: z.array(personalLessonNoteSchema),
      },
      annotations: annotations.read,
    },
    async ({ id }) => {
      const rows = await sql`
        SELECT n.id, n.title, n.topic, n.summary, n.sort_order, n.grade, n.subject, n.source, n.content, n.updated_at,
               lp.status AS progress_status, lp.completed_at
        FROM notes n
        LEFT JOIN lesson_progress lp ON lp.lesson_id = n.id AND lp.user_id = ${actorUserId}
        WHERE n.id = ${id}
        LIMIT 1
      `;
      if (!rows.length) return errResult('Урок не найден');

      const allowed = await checkAccess({
        sql,
        user: studentActor,
        scopeType: 'lesson',
        scopeId: id,
      });
      if (!allowed) return errResult('Нет доступа к уроку');

      const noteRows = await sql`
        SELECT ln.id, ln.note_id, ln.content, ln.quote, ln.prefix, ln.suffix, ln.created_at, ln.updated_at,
               n.title AS lesson_title, n.topic AS lesson_topic
        FROM lesson_notes ln
        JOIN notes n ON n.id = ln.note_id
        WHERE ln.user_id = ${actorUserId} AND ln.note_id = ${id}
        ORDER BY ln.updated_at DESC, ln.created_at DESC
        LIMIT 200
      `;

      const lesson = {
        ...formatLessonSummary(rows[0], iso),
        content: String(rows[0].content || ''),
      };
      const personalNotes = noteRows.map((r) => formatPersonalLessonNote(r, iso));

      return okResult(`Урок «${lesson.title}» (${lesson.id})\n\n${lesson.content}`, {
        lesson,
        personal_notes: personalNotes,
      });
    },
  );

  // 9. list_my_lesson_notes
  server.registerTool(
    'list_my_lesson_notes',
    {
      title: 'Мои заметки по урокам',
      description: 'Возвращает ваши личные заметки к урокам (все или по конкретному уроку).',
      inputSchema: {
        lesson_id: z.string().optional().describe('id урока для фильтрации заметок'),
      },
      outputSchema: {
        notes: z.array(personalLessonNoteSchema),
      },
      annotations: annotations.read,
    },
    async ({ lesson_id }) => {
      const cleanLessonId = typeof lesson_id === 'string' && lesson_id.trim() ? lesson_id.trim() : null;
      const rows = cleanLessonId
        ? await sql`
            SELECT ln.id, ln.note_id, ln.content, ln.quote, ln.prefix, ln.suffix, ln.created_at, ln.updated_at,
                   n.title AS lesson_title, n.topic AS lesson_topic
            FROM lesson_notes ln
            JOIN notes n ON n.id = ln.note_id
            WHERE ln.user_id = ${actorUserId} AND ln.note_id = ${cleanLessonId}
            ORDER BY ln.updated_at DESC, ln.created_at DESC
            LIMIT 200
          `
        : await sql`
            SELECT ln.id, ln.note_id, ln.content, ln.quote, ln.prefix, ln.suffix, ln.created_at, ln.updated_at,
                   n.title AS lesson_title, n.topic AS lesson_topic
            FROM lesson_notes ln
            JOIN notes n ON n.id = ln.note_id
            WHERE ln.user_id = ${actorUserId}
            ORDER BY ln.updated_at DESC, ln.created_at DESC
            LIMIT 200
          `;

      const notes = rows.map((r) => formatPersonalLessonNote(r, iso));
      const lines = notes.map((n) => `- [${n.lesson_title}] (${n.id}): ${n.content.slice(0, 120)}`);
      return okResult(notes.length ? `Личных заметок: ${notes.length}\n${lines.join('\n')}` : 'Личных заметок пока нет.', {
        notes,
      });
    },
  );

  // 10. save_my_lesson_note
  server.registerTool(
    'save_my_lesson_note',
    {
      title: 'Сохранить заметку к уроку',
      description:
        'Создаёт новую личную заметку к уроку (укажите lesson_id) или обновляет существующую вашу заметку (укажите note_id).',
      inputSchema: {
        note_id: z.string().optional().describe('id существующей заметки для редактирования'),
        lesson_id: z.string().optional().describe('id урока при создании новой заметки'),
        content: z.string().min(1).max(MAX_NOTE_LENGTH).describe('Текст заметки'),
        quote: z.string().max(MAX_QUOTE_LENGTH).optional().describe('Цитируемый фрагмент урока'),
        prefix: z.string().max(MAX_CONTEXT_LENGTH).optional().describe('Контекст до цитаты'),
        suffix: z.string().max(MAX_CONTEXT_LENGTH).optional().describe('Контекст после цитаты'),
      },
      outputSchema: {
        note: personalLessonNoteSchema,
      },
      annotations: annotations.write,
    },
    async ({ note_id, lesson_id, content, quote, prefix, suffix }) => {
      const cleanContent = typeof content === 'string' ? content.trim() : '';
      if (!cleanContent || cleanContent.length > MAX_NOTE_LENGTH) {
        return errResult('Текст заметки должен содержать от 1 до 5000 символов');
      }

      const cleanNoteId = typeof note_id === 'string' ? note_id.trim() : '';
      if (cleanNoteId) {
        const updated = await sql`
          UPDATE lesson_notes ln
          SET content = ${cleanContent}, updated_at = now()
          FROM notes n
          WHERE ln.id = ${cleanNoteId}
            AND ln.user_id = ${actorUserId}
            AND n.id = ln.note_id
          RETURNING ln.id, ln.note_id, ln.content, ln.quote, ln.prefix, ln.suffix,
                    ln.created_at, ln.updated_at, n.title AS lesson_title, n.topic AS lesson_topic
        `;
        if (!updated.length) return errResult('Заметка не найдена или нет доступа');
        const note = formatPersonalLessonNote(updated[0], iso);
        return okResult(`Заметка ${note.id} обновлена.`, { note });
      }

      const cleanLessonId = typeof lesson_id === 'string' ? lesson_id.trim() : '';
      if (!cleanLessonId) return errResult('Укажите lesson_id для создания заметки или note_id для обновления');

      const lessonRows = await sql`SELECT id, title, topic FROM notes WHERE id = ${cleanLessonId} LIMIT 1`;
      if (!lessonRows.length) return errResult('Урок не найден');

      const allowed = await checkAccess({
        sql,
        user: studentActor,
        scopeType: 'lesson',
        scopeId: cleanLessonId,
      });
      if (!allowed) return errResult('Нет доступа к уроку');

      const cleanQuote = typeof quote === 'string' ? quote.trim().slice(0, MAX_QUOTE_LENGTH) : '';
      const cleanPrefix = typeof prefix === 'string' ? prefix.slice(-MAX_CONTEXT_LENGTH) : '';
      const cleanSuffix = typeof suffix === 'string' ? suffix.slice(0, MAX_CONTEXT_LENGTH) : '';
      const id = randomUUID();

      const inserted = await sql`
        INSERT INTO lesson_notes (id, user_id, note_id, content, quote, prefix, suffix)
        VALUES (${id}, ${actorUserId}, ${cleanLessonId}, ${cleanContent}, ${cleanQuote}, ${cleanPrefix}, ${cleanSuffix})
        RETURNING id, note_id, content, quote, prefix, suffix, created_at, updated_at
      `;
      const note = formatPersonalLessonNote(
        {
          ...inserted[0],
          lesson_title: lessonRows[0].title,
          lesson_topic: lessonRows[0].topic || '',
        },
        iso,
      );
      return okResult(`Заметка к уроку «${lessonRows[0].title}» сохранена (${note.id}).`, { note });
    },
  );

  // 11. delete_my_lesson_note
  server.registerTool(
    'delete_my_lesson_note',
    {
      title: 'Удалить личную заметку',
      description: 'Удаляет вашу личную заметку к уроку по её id.',
      inputSchema: {
        id: z.string().min(1).describe('id заметки из list_my_lesson_notes'),
      },
      outputSchema: {
        ok: z.boolean(),
        id: z.string(),
      },
      annotations: annotations.del,
    },
    async ({ id }) => {
      const deleted = await sql`
        DELETE FROM lesson_notes
        WHERE id = ${id} AND user_id = ${actorUserId}
        RETURNING id
      `;
      if (!deleted.length) return errResult('Заметка не найдена или нет доступа');
      return okResult(`Заметка ${id} удалена.`, { ok: true, id });
    },
  );

  // 12. submit_my_assignment
  server.registerTool(
    'submit_my_assignment',
    {
      title: 'Отправить мою работу',
      description:
        'Отправляет ответы ученика по назначению, при необходимости добавляет снимки решения (до 6 файлов JPEG, PNG, WebP или PDF; каждый ≤15 МБ, всего ≤16 МБ, тело запроса ≤24 МБ с учётом base64 ~4/3) и возвращает созданную попытку со статусом и баллами. Для повторной отправки с тем же idempotency_key возвращается та же работа.',
      inputSchema: {
        assignment_id: z.string().min(1).describe('id назначения из list_my_assignments'),
        answers: z.record(z.string(), z.unknown()).describe('Ответы ученика по id заданий'),
        skipped: z.array(z.string()).optional().describe('id пропущенных заданий'),
        hints_opened: z.array(z.string()).optional().describe('id открытых подсказок'),
        self_checks: z
          .record(z.string(), z.unknown())
          .optional()
          .describe('Отметки о самостоятельности по id заданий'),
        photos: z
          .array(
            z.object({
              data_base64: z.string().describe('Содержимое файла в base64'),
              question_id: z
                .string()
                .optional()
                .describe('id задания, к которому относится файл; не указывайте для всей работы'),
              name: z.string().optional().describe('Имя файла'),
              mime_type: z.string().optional().describe('Тип файла, если известен'),
            }),
          )
          .max(MAX_SUBMIT_PHOTOS)
          .optional()
          .describe(
            'Снимки решения, до 6 файлов: каждый ≤15 МБ, всего ≤16 МБ (тело запроса ≤24 МБ, base64 ~4/3)',
          ),
        idempotency_key: z.string().optional().describe('Ключ идемпотентности для повторной отправки'),
      },
      outputSchema: {
        submission: z.object({
          id: z.string(),
          assignmentId: z.string(),
          homeworkId: z.string(),
          attemptNo: z.number().int(),
          status: z.string(),
          autoGraded: z.boolean(),
          autoScore: z.number().nullable(),
          manualScore: z.number().nullable(),
          maxScore: z.number(),
          answersVisible: z.boolean(),
          results: z.record(z.string(), z.unknown()).optional(),
          createdAt: z.string(),
          reviewedAt: z.string().nullable(),
        }),
        autoFinalized: z.boolean(),
        attachmentCount: z.number().int(),
        idempotent: z.boolean(),
      },
      annotations: annotations.write,
    },
    async ({ assignment_id, answers, skipped, hints_opened, self_checks, photos, idempotency_key }) => {
      const cleanAssignmentId = typeof assignment_id === 'string' ? assignment_id.trim() : '';
      if (!cleanAssignmentId) return errResult('Укажите assignment_id');

      const trimmedKey = typeof idempotency_key === 'string' ? idempotency_key.trim() : '';
      if (trimmedKey.length > 200) return errResult('Некорректный ключ идемпотентности');
      const idempotencyKey = trimmedKey || null;

      const photoList = Array.isArray(photos) ? photos : [];
      if (photoList.length > MAX_SUBMIT_PHOTOS) {
        return errResult(`Можно прикрепить не более ${MAX_SUBMIT_PHOTOS} фото`);
      }

      let replaySubmissionId: string | null = null;
      if (idempotencyKey) {
        const replayRows = await sql<{ id: string }>`
          SELECT id FROM submissions
          WHERE idempotency_scope = ${`assignment:${cleanAssignmentId}:${actorUserId}`}
            AND idempotency_key = ${idempotencyKey}
          LIMIT 1
        `;
        if (replayRows.length) replaySubmissionId = String(replayRows[0].id);
      }

      const userRows = await sql`SELECT full_name FROM users WHERE id = ${actorUserId} LIMIT 1`;
      if (!userRows.length) return errResult('Профиль не найден');
      const fullName = String(userRows[0].full_name || '');

      if (photoList.length && !replaySubmissionId) {
        if (!storage) return errResult('Хранилище файлов недоступно');
        const assignmentRows = await sql`
          SELECT a.student_id, h.allow_attachments
          FROM assignments a
          JOIN homework h ON h.id = a.homework_id
          WHERE a.id = ${cleanAssignmentId}
          LIMIT 1
        `;
        if (!assignmentRows.length) return errResult('Назначение не найдено');
        if (assignmentRows[0].student_id !== actorUserId) return errResult('Нельзя сдать чужое задание');
        if (assignmentRows[0].allow_attachments === false) {
          return errResult('Вложения отключены для этой работы');
        }
      }

      const decodedPhotos: Array<{ questionId: string; name: string | undefined; buffer: Buffer }> = [];
      if (!replaySubmissionId) {
        let totalPhotoBytes = 0;
        for (const photo of photoList) {
          const decoded = decodeBase64Photo(photo.data_base64);
          if (decoded.error !== undefined) return errResult(decoded.error);
          totalPhotoBytes += decoded.buffer.length;
          if (totalPhotoBytes > MAX_TOTAL_PHOTO_BYTES) {
            return errResult('Общий размер фото не должен превышать 16 МБ');
          }
          decodedPhotos.push({
            questionId: typeof photo.question_id === 'string' ? photo.question_id.trim() : '',
            name: typeof photo.name === 'string' && photo.name.trim() ? photo.name.trim() : undefined,
            buffer: decoded.buffer,
          });
        }
      }

      const savedAttachmentIds: string[] = [];
      const cleanupSavedAttachments = async () => {
        if (savedAttachmentIds.length === 0) return;
        const ids = [...savedAttachmentIds];
        const removed = await sql<{ storage_key: string }>`
          DELETE FROM submission_attachments
          WHERE id = ANY(${ids}::text[])
            AND uploader_id = ${actorUserId}
            AND submission_id IS NULL
          RETURNING storage_key
        `;
        savedAttachmentIds.length = 0;
        await deleteStorageKeys(storage, removed);
      };

      try {
        if (decodedPhotos.length) {
          const activeStorage = storage;
          if (!activeStorage) return errResult('Хранилище файлов недоступно');
          for (const photo of decodedPhotos) {
            const buffer = photo.buffer;
            const arrayBuffer = buffer.buffer.slice(
              buffer.byteOffset,
              buffer.byteOffset + buffer.byteLength,
            ) as ArrayBuffer;
            const file = {
              ...(photo.name ? { name: photo.name } : {}),
              size: buffer.length,
              arrayBuffer: async () => arrayBuffer,
            };
            const saved = await saveUploadedAttachment({
              sql,
              storage: activeStorage,
              file,
              assignmentId: cleanAssignmentId,
              questionId: photo.questionId,
              uploaderId: actorUserId,
            });
            if (saved.error !== undefined) {
              await cleanupSavedAttachments();
              return errResult(saved.error);
            }
            savedAttachmentIds.push(saved.attachment.id);
          }
        }

        const core = await submitAssignmentCore({
          sql,
          storage,
          jobs: ctx.jobs,
          actor: { id: actorUserId, fullName },
          assignmentId: cleanAssignmentId,
          body: {
            answers,
            skipped: skipped ?? [],
            hintsOpened: hints_opened ?? [],
            selfChecks: self_checks ?? {},
            attachmentIds: [...savedAttachmentIds],
          },
          idempotencyKey,
        });

        if (core.error !== undefined) {
          await cleanupSavedAttachments().catch(() => {});
          return errResult(core.error);
        }
        if (core.replayed) {
          await cleanupSavedAttachments().catch(() => {});
        }

        const submission = {
          ...core.submission,
          createdAt: iso(core.submission.createdAt),
          reviewedAt: core.submission.reviewedAt ? iso(core.submission.reviewedAt) : null,
        };
        const score = submission.autoScore ?? submission.manualScore;
        const lines = [
          `Работа отправлена: ${submission.id}`,
          `Статус: ${submission.status}`,
          `Баллы: ${score === null ? '—' : score} из ${submission.maxScore}`,
          `Попытка: ${submission.attemptNo}`,
        ];
        return okResult(lines.join('\n'), {
          submission,
          autoFinalized: core.autoFinalized,
          attachmentCount: core.attachedCount,
          idempotent: Boolean(core.replayed),
        });
      } catch (err) {
        await cleanupSavedAttachments().catch(() => {});
        return errResult('Не удалось сохранить работу');
      }
    },
  );

  // 13. get_my_submission_photo
  server.registerTool(
    'get_my_submission_photo',
    {
      title: 'Фото моей работы',
      description:
        'Возвращает изображение вложения из вашей отправленной работы (JPEG, PNG или WebP до 8 МБ) или ссылку на файл, если это PDF либо файл больше 8 МБ.',
      inputSchema: {
        submission_id: z.string().min(1).describe('id вашей работы из list_my_submissions'),
        attachment_id: z.string().min(1).describe('id вложения из get_my_submission'),
      },
      outputSchema: {
        attachmentId: z.string(),
        mimeType: z.string(),
        sizeBytes: z.number(),
        url: z.string(),
        imageIncluded: z.boolean(),
      },
      annotations: annotations.read,
    },
    async ({ submission_id, attachment_id }) => {
      const subRows = await sql`
        SELECT student_id FROM submissions WHERE id = ${submission_id} LIMIT 1
      `;
      if (!subRows.length || String(subRows[0].student_id || '') !== actorUserId) {
        return errResult('Работа не найдена');
      }

      const attRows = await sql`
        SELECT id, storage_key, mime_type, size_bytes, original_name
        FROM submission_attachments
        WHERE id = ${attachment_id} AND submission_id = ${submission_id}
        LIMIT 1
      `;
      if (!attRows.length) return errResult('Вложение не найдено');
      if (!storage) return errResult('Хранилище файлов недоступно');

      const row = attRows[0];
      const id = String(row.id);
      const mimeType = String(row.mime_type || '');
      const sizeBytes = Number(row.size_bytes || 0);
      const url =
        typeof storage.signDownloadUrl === 'function'
          ? storage.signDownloadUrl(id)
          : `/api/media/${encodeURIComponent(id)}/file`;

      const content: Array<
        | { type: 'text'; text: string }
        | { type: 'image'; data: string; mimeType: string }
      > = [];
      let imageIncluded = false;
      let note = '';

      if (PHOTO_IMAGE_MIME_TYPES[mimeType] && sizeBytes <= MAX_PHOTO_IMAGE_BYTES) {
        const file = await storage.get(String(row.storage_key || ''));
        if (!file || !file.buffer) return errResult('Файл не найден в хранилище');
        if (file.buffer.length <= MAX_PHOTO_IMAGE_BYTES) {
          content.push({ type: 'image', data: file.buffer.toString('base64'), mimeType });
          imageIncluded = true;
        } else {
          note = 'Файл больше 8 МБ: доступен по ссылке.';
        }
      } else if (mimeType === 'application/pdf') {
        note = 'PDF: доступен по ссылке.';
      } else if (!PHOTO_IMAGE_MIME_TYPES[mimeType]) {
        note = 'Файл не является изображением: доступен по ссылке.';
      } else {
        note = 'Файл больше 8 МБ: доступен по ссылке.';
      }

      const originalName = String(row.original_name || '');
      const nameSuffix = originalName ? ` «${originalName}»` : '';
      const text = imageIncluded
        ? `Фото ${id}${nameSuffix}: ${mimeType}, ${sizeBytes} Б.`
        : `Файл ${id}${nameSuffix}: ${mimeType}, ${sizeBytes} Б. ${note} Ссылка: ${url}`;
      if (imageIncluded) content.unshift({ type: 'text', text });
      else content.push({ type: 'text', text });

      return {
        content,
        structuredContent: {
          attachmentId: id,
          mimeType,
          sizeBytes,
          url,
          imageIncluded,
        },
      };
    },
  );
}
