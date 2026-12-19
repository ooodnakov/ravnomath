import { randomUUID } from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { flattenQuestions, validateHomework, validateNote, normalizeNote, type HomeworkLike } from '../lib.ts';
import { TEXTBOOK_ID_RE, type NoteTextbookRef } from '../shared/contracts/textbooks.ts';
import { getNoteTextbooksMap, listTextbooksWithLessons, replaceNoteTextbooks } from './modules/textbooks.ts';
import { noteContentHash } from './notes-sync.ts';
import { deleteStorageKeys, runInTx } from './shared/http.ts';
import { validateNoteMarkup } from './shared/note-validator.ts';
import type { McpToolContext } from './mcp.ts';
import type { DbRow } from './types.ts';

const NO_TOPIC = 'Без темы';

interface TopicBucket {
  topic: string;
  correct: number;
  answered: number;
  skipped: number;
}

function topicStats(data: unknown, row: { results?: unknown; skipped?: unknown }) {
  const results: Record<string, unknown> =
    row.results && typeof row.results === 'object' ? (row.results as Record<string, unknown>) : {};
  const skipped = new Set<string>(Array.isArray(row.skipped) ? (row.skipped as string[]) : []);
  const questions = flattenQuestions(data as HomeworkLike);
  const topics = new Map<string, TopicBucket>();
  let correct = 0;
  let answered = 0;
  for (const question of questions) {
    const id = question?.id;
    if (typeof id !== 'string') continue;
    const label = typeof question.topic === 'string' && question.topic.trim() ? question.topic.trim() : NO_TOPIC;
    const bucket = topics.get(label) || { topic: label, correct: 0, answered: 0, skipped: 0 };
    const result = results[id];
    if (skipped.has(id) || result === null) {
      bucket.skipped += 1;
    } else if (result === true || result === false) {
      bucket.answered += 1;
      answered += 1;
      if (result === true) {
        bucket.correct += 1;
        correct += 1;
      }
    }
    topics.set(label, bucket);
  }
  return { topics: [...topics.values()], correct, answered };
}

function submissionRow(row: DbRow, iso: (value: unknown) => string) {
  const answers = row.answers && typeof row.answers === 'object' ? (row.answers as Record<string, unknown>) : {};
  const results = row.results && typeof row.results === 'object' ? (row.results as Record<string, unknown>) : {};
  const selfChecks =
    row.self_checks && typeof row.self_checks === 'object' ? (row.self_checks as Record<string, unknown>) : {};
  const comments = row.comments && typeof row.comments === 'object' ? (row.comments as Record<string, unknown>) : {};
  return {
    id: String(row.id),
    homework_id: String(row.homework_id),
    homework_title: String(row.homework_title ?? ''),
    created_at: iso(row.created_at),
    answers,
    results,
    skipped: Array.isArray(row.skipped) ? (row.skipped as string[]) : [],
    self_checks: selfChecks,
    hints_opened: Array.isArray(row.hints_opened) ? (row.hints_opened as string[]) : [],
    comments,
    attachment_count: Number(row.attachment_count || 0),
    ocr_status: row.ocr_status ? String(row.ocr_status) : null,
    ...topicStats(row.data, { results, skipped: row.skipped }),
  };
}

function parseMcpGrade(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isInteger(n) && n >= 5 && n <= 11 ? n : null;
}

function noteSummaryItem(
  row: DbRow,
  iso: (value: unknown) => string,
  textbooks: NoteTextbookRef[] = [],
) {
  return {
    id: String(row.id),
    title: String(row.title),
    topic: typeof row.topic === 'string' ? row.topic : '',
    summary: typeof row.summary === 'string' ? row.summary : '',
    order: typeof row.sort_order === 'number' ? row.sort_order : 1000,
    grade: parseMcpGrade(row.grade),
    subject: typeof row.subject === 'string' ? row.subject : '',
    source: (row.source === 'repo' ? 'repo' : 'db') as 'repo' | 'db',
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
    textbooks,
  };
}

function noteItem(
  row: DbRow,
  iso: (value: unknown) => string,
  textbooks: NoteTextbookRef[] = [],
) {
  return { ...noteSummaryItem(row, iso, textbooks), content: String(row.content ?? '') };
}

const noteTextbookRefInputShape = z.object({
  textbookId: z
    .string()
    .regex(TEXTBOOK_ID_RE)
    .describe('Идентификатор учебника из list_textbooks (например: vilenkin-6)'),
  section: z.string().max(200).optional().describe('Раздел или параграф учебника'),
  pages: z.string().max(80).optional().describe('Номера страниц'),
});

const noteTextbookRefShape = z.object({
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
});

const textbookWithLessonsShape = z.object({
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
  lessonCount: z.number().int(),
  lessons: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      topic: z.string(),
      section: z.string(),
      pages: z.string(),
    }),
  ),
});

const noteSummaryShape = z.object({
  id: z.string(),
  title: z.string(),
  topic: z.string(),
  summary: z.string(),
  order: z.number().int(),
  grade: z.number().int().min(5).max(11).nullable(),
  subject: z.string(),
  source: z.enum(['repo', 'db']),
  created_at: z.string(),
  updated_at: z.string(),
  textbooks: z.array(noteTextbookRefShape),
});

const noteOutputShape = noteSummaryShape.extend({ content: z.string() });

export function registerCoreMcpTools(server: McpServer, ctx: McpToolContext): void {
  const { sql, storage, isAdminActor, actorUserId, canAccessStudentMcp, iso, okResult, errResult, annotations } = ctx;

  server.registerTool(
    'list_homeworks',
    {
      title: 'Список работ',
      description: 'Показывает последние 50 работ с числом заданий. Используйте, чтобы найти работу по названию или получить её id перед просмотром.',
      outputSchema: {
        homeworks: z.array(z.object({ id: z.string(), title: z.string(), questions: z.number().int(), created_at: z.string() })),
      },
      annotations: annotations.read,
    },
    async () => {
      const rows = await sql`
        SELECT id,title,data,created_at
        FROM homework
        WHERE id NOT LIKE 'prac-%'
        ORDER BY created_at DESC
        LIMIT 50
      `;
      const homeworks = rows.map((row) => ({
        id: String(row.id),
        title: String(row.title),
        questions: flattenQuestions(row.data as HomeworkLike).length,
        created_at: iso(row.created_at),
      }));
      const lines = homeworks.map((item) => `- ${item.title} (${item.id}): заданий ${item.questions}, ${item.created_at}`);
      return okResult(homeworks.length ? `Работ: ${homeworks.length}\n${lines.join('\n')}` : 'Работ пока нет.', { homeworks });
    },
  );

  server.registerTool(
    'get_homework',
    {
      title: 'Работа',
      description: 'Возвращает полную работу с заданиями, темами, подсказками и правильными ответами. Используйте, когда нужны условия заданий или проверка ответов.',
      inputSchema: { id: z.string().min(1).describe('id работы из списка работ') },
      outputSchema: { homework: z.record(z.string(), z.unknown()) },
      annotations: annotations.read,
    },
    async ({ id }) => {
      const rows = await sql`SELECT data FROM homework WHERE id=${id}`;
      if (!rows.length) return errResult('Работа не найдена');
      const homework = rows[0].data as Record<string, unknown>;
      return okResult(JSON.stringify(homework, null, 2), { homework });
    },
  );

  server.registerTool(
    'list_submissions',
    {
      title: 'Ответы учеников',
      description: 'Показывает последние ответы учеников со статистикой по темам. Используйте, чтобы проверить результаты и найти темы, где ученик ошибался.',
      inputSchema: {
        limit: z.number().int().min(1).max(100).optional().describe('Сколько ответов вернуть, по умолчанию 20, максимум 100'),
        offset: z.number().int().min(0).optional().describe('Сколько последних ответов пропустить, по умолчанию 0'),
      },
      outputSchema: {
        submissions: z.array(
          z.object({
            id: z.string(),
            homework_id: z.string(),
            homework_title: z.string(),
            created_at: z.string(),
            answers: z.record(z.string(), z.unknown()),
            results: z.record(z.string(), z.unknown()),
            skipped: z.array(z.string()),
            self_checks: z.record(z.string(), z.unknown()),
            hints_opened: z.array(z.string()),
            comments: z.record(z.string(), z.unknown()),
            attachment_count: z.number().int(),
            ocr_status: z.string().nullable(),
            topics: z.array(z.object({ topic: z.string(), correct: z.number().int(), answered: z.number().int(), skipped: z.number().int() })),
            correct: z.number().int(),
            answered: z.number().int(),
          }),
        ),
      },
      annotations: annotations.read,
    },
    async ({ limit, offset }) => {
      const capped = Math.min(Math.max(Math.trunc(limit ?? 20), 1), 100);
      const skippedCount = Math.max(Math.trunc(offset ?? 0), 0);
      const rows = isAdminActor
        ? await sql`
            SELECT s.id,s.homework_id,s.answers,s.results,s.skipped,s.self_checks,s.hints_opened,s.comments,s.created_at,
                   h.title AS homework_title,h.data,
                   (SELECT COUNT(*)::int FROM submission_attachments sa WHERE sa.submission_id = s.id) AS attachment_count,
                   (SELECT r.status FROM submission_ocr_runs r WHERE r.submission_id = s.id ORDER BY r.created_at DESC LIMIT 1) AS ocr_status
            FROM submissions s
            JOIN homework h ON h.id=s.homework_id
            ORDER BY s.created_at DESC
            LIMIT ${capped} OFFSET ${skippedCount}
          `
        : await sql`
            SELECT s.id,s.homework_id,s.answers,s.results,s.skipped,s.self_checks,s.hints_opened,s.comments,s.created_at,
                   h.title AS homework_title,h.data,
                   (SELECT COUNT(*)::int FROM submission_attachments sa WHERE sa.submission_id = s.id) AS attachment_count,
                   (SELECT r.status FROM submission_ocr_runs r WHERE r.submission_id = s.id ORDER BY r.created_at DESC LIMIT 1) AS ocr_status
            FROM submissions s
            JOIN teacher_students ts ON ts.student_id = s.student_id AND ts.teacher_id = ${actorUserId}
            JOIN homework h ON h.id = s.homework_id
            ORDER BY s.created_at DESC
            LIMIT ${capped} OFFSET ${skippedCount}
          `;
      const submissions = rows.map((r) => submissionRow(r, iso));
      const lines = submissions.map(
        (item) =>
          `- ${item.homework_title} (${item.id}): верно ${item.correct}, отвечено ${item.answered}, вложений ${item.attachment_count}, OCR ${item.ocr_status || 'нет'}, ${item.created_at}`,
      );
      return okResult(submissions.length ? `Ответов: ${submissions.length}\n${lines.join('\n')}` : 'Ответов пока нет.', { submissions });
    },
  );

  server.registerTool(
    'publish_homework',
    {
      title: 'Опубликовать работу',
      description: 'Проверяет и публикует новую работу с заданиями. Используйте, когда нужно добавить готовую работу в каталог для учеников.',
      inputSchema: {
        homework: z.record(z.string(), z.unknown()).describe('Работа целиком: title, description, questions с id, number (необяз.), type, prompt, answer, topic и необязательными subquestions (type: "group")'),
      },
      outputSchema: { id: z.string() },
      annotations: annotations.write,
    },
    async ({ homework }) => {
      const error = validateHomework(homework);
      if (error) return errResult(error);
      const id = randomUUID();
      const hwTitle = String(homework.title ?? '');
      const flatQuestions = flattenQuestions(homework as HomeworkLike);
      const hasOpen = flatQuestions.some((q) => q.type === 'open');
      const hasAuto = flatQuestions.some((q) => q.type !== 'open');
      const gradingMode =
        typeof homework.gradingMode === 'string' && ['auto', 'mixed', 'manual'].includes(homework.gradingMode)
          ? homework.gradingMode
          : hasOpen && hasAuto
            ? 'mixed'
            : hasOpen
              ? 'manual'
              : 'auto';
      await sql`
        INSERT INTO homework (id, title, data, grading_mode, created_by)
        VALUES (${id}, ${hwTitle}, ${JSON.stringify(homework)}::jsonb, ${gradingMode}, ${actorUserId})
      `;
      return okResult(`Работа «${hwTitle}» опубликована. id: ${id}`, { id });
    },
  );

  server.registerTool(
    'update_homework',
    {
      title: 'Обновить работу',
      description: 'Обновляет существующую работу по её id: можно изменить название, описание, задания, ответы, темы и режим проверки.',
      inputSchema: {
        id: z.string().min(1).describe('id работы из списка работ'),
        homework: z
          .record(z.string(), z.unknown())
          .describe('Работа целиком: title, description, questions с id, number (необяз.), type, prompt, answer, topic и необязательными subquestions (type: "group")'),
      },
      outputSchema: { id: z.string(), title: z.string() },
      annotations: annotations.write,
    },
    async ({ id, homework }) => {
      const cleanId = id.trim();
      if (!cleanId || cleanId.startsWith('prac-')) return errResult('Работа не найдена');

      const existingRows = await sql<{
        id: string;
        created_by: string | null;
        module_id: string | null;
        allow_attachments: boolean;
      }>`
        SELECT id, created_by, module_id, allow_attachments
        FROM homework
        WHERE id = ${cleanId}
          AND id NOT LIKE 'prac-%'
        LIMIT 1
      `;
      if (!existingRows.length) return errResult('Работа не найдена');
      const existing = existingRows[0];
      if (!isAdminActor && (!actorUserId || existing.created_by !== actorUserId)) {
        return errResult('Нет доступа к этой работе');
      }

      const { id: _transportId, ...cleanData } = homework;
      const error = validateHomework(cleanData);
      if (error) return errResult(error);

      const hwTitle = String(cleanData.title ?? '');
      const flatQuestions = flattenQuestions(cleanData as HomeworkLike);
      const hasOpen = flatQuestions.some((q) => q.type === 'open');
      const hasAuto = flatQuestions.some((q) => q.type !== 'open');
      const gradingMode =
        typeof cleanData.gradingMode === 'string' && ['auto', 'mixed', 'manual'].includes(cleanData.gradingMode)
          ? cleanData.gradingMode
          : hasOpen && hasAuto
            ? 'mixed'
            : hasOpen
              ? 'manual'
              : 'auto';
      const allowAttachments =
        cleanData.allowAttachments !== undefined
          ? Boolean(cleanData.allowAttachments)
          : existing.allow_attachments !== false;
      const moduleId =
        cleanData.moduleId !== undefined
          ? typeof cleanData.moduleId === 'string' && cleanData.moduleId.trim()
            ? cleanData.moduleId.trim()
            : null
          : existing.module_id || null;

      await sql`
        UPDATE homework
        SET title = ${hwTitle},
            data = ${JSON.stringify(cleanData)}::jsonb,
            module_id = ${moduleId},
            grading_mode = ${gradingMode},
            allow_attachments = ${allowAttachments}
        WHERE id = ${cleanId}
      `;
      return okResult(`Работа «${hwTitle}» обновлена. id: ${cleanId}`, { id: cleanId, title: hwTitle });
    },
  );

  server.registerTool(
    'delete_homework',
    {
      title: 'Удалить работу',
      description: 'Удаляет работу по id вместе со связанными назначениями и вложениями. Если у работы уже есть отправленные ответы учеников, требуется подтверждение confirm_with_submissions: true.',
      inputSchema: {
        id: z.string().min(1).describe('id работы из списка работ'),
        confirm_with_submissions: z
          .boolean()
          .optional()
          .describe('Подтверждение удаления работы вместе с ответами учеников'),
      },
      outputSchema: { deleted: z.number().int(), deleted_submissions: z.number().int() },
      annotations: annotations.del,
    },
    async ({ id, confirm_with_submissions }) => {
      const cleanId = id.trim();
      if (!cleanId || cleanId.startsWith('prac-')) return errResult('Работа не найдена');

      type DeleteHomeworkTxResult =
        | { error: string }
        | { error?: undefined; deletedSubmissions: number; atts: Array<{ storage_key: string }> };

      const txResult = await runInTx<DeleteHomeworkTxResult>(sql, async (txSql) => {
        const existingRows = await txSql<{ id: string; created_by: string | null }>`
          SELECT id, created_by
          FROM homework
          WHERE id = ${cleanId}
            AND id NOT LIKE 'prac-%'
          LIMIT 1
        `;
        if (!existingRows.length) return { error: 'Работа не найдена' };
        const existing = existingRows[0];
        if (!isAdminActor && (!actorUserId || existing.created_by !== actorUserId)) {
          return { error: 'Нет доступа к этой работе' };
        }

        const countRows = await txSql<{ cnt: number }>`
          SELECT COUNT(*)::int AS cnt
          FROM submissions
          WHERE homework_id = ${cleanId}
        `;
        const submissionCount = Number(countRows[0]?.cnt ?? 0);
        if (submissionCount > 0 && !confirm_with_submissions) {
          return {
            error: `У работы есть отправленные ответы учеников (${submissionCount}). Для удаления вместе со всеми ответами повторите вызов с confirm_with_submissions: true.`,
          };
        }

        const atts = await txSql<{ storage_key: string }>`
          SELECT DISTINCT storage_key
          FROM submission_attachments
          WHERE homework_id = ${cleanId}
             OR submission_id IN (SELECT id FROM submissions WHERE homework_id = ${cleanId})
             OR assignment_id IN (SELECT id FROM assignments WHERE homework_id = ${cleanId})
        `;

        await txSql`
          UPDATE plan_items
          SET assignment_id = NULL
          WHERE assignment_id IN (SELECT id FROM assignments WHERE homework_id = ${cleanId})
        `;

        const deletedSubs = await txSql<{ id: string }>`
          DELETE FROM submissions
          WHERE homework_id = ${cleanId}
          RETURNING id
        `;

        const deletedHw = await txSql<{ id: string }>`
          DELETE FROM homework
          WHERE id = ${cleanId}
          RETURNING id
        `;
        if (!deletedHw.length) return { error: 'Работа не найдена' };

        if (cleanId === 'initial-homework-01') {
          await txSql`
            INSERT INTO app_meta (key, value)
            VALUES ('deleted_seed_homework:initial-homework-01', '1')
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
          `;
        }

        return { deletedSubmissions: deletedSubs.length, atts };
      });

      if (txResult.error !== undefined) return errResult(txResult.error);
      await deleteStorageKeys(storage, txResult.atts);
      return okResult(`Удалено работ: 1. Удалено ответов: ${txResult.deletedSubmissions}.`, {
        deleted: 1,
        deleted_submissions: txResult.deletedSubmissions,
      });
    },
  );

  server.registerTool(
    'delete_submission',
    {
      title: 'Удалить ответы',
      description: 'Удаляет один ответ ученика по id. Используйте для ошибочных или тестовых отправок, когда ответ нужно убрать из результатов.',
      inputSchema: { id: z.string().min(1).describe('id ответа из списка ответов') },
      outputSchema: { deleted: z.number().int() },
      annotations: annotations.del,
    },
    async ({ id }) => {
      if (!isAdminActor) {
        const subRows = await sql`SELECT student_id FROM submissions WHERE id=${id} LIMIT 1`;
        if (!subRows.length) return errResult('Ответы не найдены');
        if (!(await canAccessStudentMcp(subRows[0].student_id as string | null))) return errResult('Нет доступа к этим ответам');
      }
      const atts = await sql`SELECT storage_key FROM submission_attachments WHERE submission_id = ${id}`;
      const rows = await sql`DELETE FROM submissions WHERE id=${id} RETURNING id`;
      if (!rows.length) return errResult('Ответы не найдены');
      await deleteStorageKeys(storage, atts);
      return okResult('Удалено ответов: 1', { deleted: 1 });
    },
  );

  server.registerTool(
    'delete_all_submissions',
    {
      title: 'Удалить все ответы',
      description: 'Удаляет все ответы учеников. Используйте только для полной очистки результатов; требуется подтверждение confirm: "DELETE".',
      inputSchema: { confirm: z.string().optional().describe('Строка подтверждения DELETE') },
      outputSchema: { deleted: z.number().int() },
      annotations: annotations.del,
    },
    async ({ confirm }) => {
      if (!isAdminActor) return errResult('Удаление всех ответов доступно только администратору.');
      if (confirm !== 'DELETE') return errResult('Удаление всех ответов требует подтверждения. Передайте confirm: "DELETE".');
      const atts = await sql`SELECT storage_key FROM submission_attachments WHERE submission_id IS NOT NULL`;
      const rows = await sql`DELETE FROM submissions RETURNING id`;
      await deleteStorageKeys(storage, atts);
      return okResult(`Удалено ответов: ${rows.length}`, { deleted: rows.length });
    },
  );

  server.registerTool(
    'list_notes',
    {
      title: 'Список конспектов и тем',
      description: 'Показывает список конспектов учебника и список существующих тем с количеством конспектов в каждой. Поддерживает фильтрацию по теме, классу (5–11) и предмету. Используйте перед добавлением нового конспекта, чтобы подобрать существующую тему или не создавать дубликат.',
      inputSchema: {
        topic: z.string().optional().describe('Необязательный фильтр по точному названию темы'),
        grade: z.number().int().min(5).max(11).optional().describe('Необязательный фильтр по классу (5–11)'),
        subject: z.string().optional().describe('Необязательный фильтр по предмету'),
      },
      outputSchema: {
        notes: z.array(noteSummaryShape),
        topics: z.array(z.object({ topic: z.string(), count: z.number().int() })),
      },
      annotations: annotations.read,
    },
    async ({ topic, grade, subject }) => {
      const allRows = await sql`
        SELECT id,title,topic,summary,sort_order,grade,subject,source,created_at,updated_at
        FROM notes
        ORDER BY sort_order ASC, updated_at DESC, created_at DESC
        LIMIT 1000
      `;
      const counts = new Map<string, number>();
      for (const row of allRows) {
        const label = typeof row.topic === 'string' && row.topic.trim() ? row.topic.trim() : NO_TOPIC;
        counts.set(label, (counts.get(label) || 0) + 1);
      }
      const topics = [...counts.entries()]
        .map(([label, count]) => ({ topic: label, count }))
        .sort((a, b) => (a.topic === NO_TOPIC ? 1 : b.topic === NO_TOPIC ? -1 : a.topic.localeCompare(b.topic, 'ru')));
      const filterTopic = typeof topic === 'string' ? topic.trim().toLowerCase() : '';
      const filterGrade = typeof grade === 'number' && Number.isInteger(grade) ? grade : null;
      const filterSubject = typeof subject === 'string' ? subject.trim().toLowerCase() : '';
      const filteredRows = allRows.filter((row) => {
        if (filterTopic) {
          const rowTopic = (typeof row.topic === 'string' && row.topic.trim() ? row.topic.trim() : NO_TOPIC).toLowerCase();
          if (rowTopic !== filterTopic) return false;
        }
        if (filterGrade !== null && parseMcpGrade(row.grade) !== filterGrade) {
          return false;
        }
        if (filterSubject) {
          const rowSubject = typeof row.subject === 'string' ? row.subject.trim().toLowerCase() : '';
          if (rowSubject !== filterSubject) return false;
        }
        return true;
      });
      const textbooksMap = await getNoteTextbooksMap(
        sql,
        filteredRows.map((r) => String(r.id)),
      );
      const notes = filteredRows.map((r) => noteSummaryItem(r, iso, textbooksMap.get(String(r.id)) ?? []));
      const lines = notes.map((item) => {
        const metaParts = [
          item.topic || NO_TOPIC,
          item.grade ? `${item.grade} кл.` : '',
          item.subject || '',
          `порядок ${item.order}`,
        ].filter(Boolean);
        const tbSuffix = item.textbooks.length
          ? `, учебники: ${item.textbooks.map((t) => t.textbookId).join(', ')}`
          : '';
        return `- ${item.title} [${metaParts.join(', ')}] (${item.id})${tbSuffix}, обновлён ${item.updated_at}`;
      });
      const topicsLine = topics.length ? `Темы: ${topics.map((t) => `${t.topic} (${t.count})`).join(', ')}` : 'Тем пока нет.';
      return okResult(
        notes.length ? `Конспектов: ${notes.length}\n${topicsLine}\n${lines.join('\n')}` : `Конспектов не найдено.\n${topicsLine}`,
        { notes, topics },
      );
    },
  );

  server.registerTool(
    'get_note',
    {
      title: 'Открыть конспект',
      description: 'Возвращает полный текст конспекта в Markdown с формулами KaTeX по его id. Используйте, чтобы прочитать или отредактировать существующий конспект.',
      inputSchema: { id: z.string().min(1).describe('id конспекта из list_notes') },
      outputSchema: { note: noteOutputShape },
      annotations: annotations.read,
    },
    async ({ id }) => {
      const rows = await sql`SELECT id,title,topic,summary,content,sort_order,grade,subject,source,created_at,updated_at FROM notes WHERE id=${id}`;
      if (!rows.length) return errResult('Конспект не найден');
      const textbooks = (await getNoteTextbooksMap(sql, [String(rows[0].id)])).get(String(rows[0].id)) ?? [];
      const note = noteItem(rows[0], iso, textbooks);
      return okResult(JSON.stringify(note, null, 2), { note });
    },
  );

  const noteMarkupIssueShape = z.object({
    severity: z.enum(['error', 'warning']),
    code: z.string(),
    message: z.string(),
    detail: z.string().optional(),
  });

  server.registerTool(
    'validate_note',
    {
      title: 'Проверить разметку урока',
      description:
        'Проверяет черновик урока перед публикацией через publish_note/update_note: валидирует KaTeX ($...$/$$...$$), сворачиваемые выноски ([!proof]-/[!solution]-), ссылки @eq:..., инлайн-пропуски [[...]], диаграммы (plot, geometry, numberline, chart), интерактивные блоки (check, steps, explore с геометрией, reactive, order, match, geometry-interactive) и редакционные правила (без эмодзи и восклицательных знаков). Справочник синтаксиса — в ресурсе anymath://schema/lesson.',
      inputSchema: {
        title: z.string().max(160).optional().describe('Название урока (опционально)'),
        topic: z.string().max(60).optional().describe('Тема учебника (опционально)'),
        summary: z.string().max(300).optional().describe('Краткое описание (опционально)'),
        content: z.string().min(1).max(40000).describe('Текст урока в Markdown + KaTeX'),
        strict_editorial: z
          .boolean()
          .optional()
          .describe('Считать ли редакционные нарушения (!, эмодзи, H1 в теле) ошибками (по умолчанию true)'),
      },
      outputSchema: {
        ok: z.boolean(),
        errors: z.array(noteMarkupIssueShape),
        warnings: z.array(noteMarkupIssueShape),
        stats: z.object({
          wordCount: z.number(),
          headingCount: z.number(),
          mathCount: z.number(),
          diagramCount: z.number(),
          calloutCount: z.number(),
          collapsibleCalloutCount: z.number(),
          labeledEquationCount: z.number(),
          interactiveCount: z.number(),
          inlineInteractiveCount: z.number(),
          interactiveByKind: z.record(z.string(), z.number()),
        }),
      },
      annotations: annotations.read,
    },
    async ({ title, topic, summary, content, strict_editorial }) => {
      const result = validateNoteMarkup({
        title,
        topic,
        summary,
        content,
        strictEditorial: strict_editorial ?? true,
      });
      const summaryLine = result.ok
        ? `Проверка пройдена: ошибок 0, предупреждений ${result.warnings.length} (слов: ${result.stats.wordCount}, формул: ${result.stats.mathCount}, интерактивов: ${result.stats.interactiveCount}, инлайн-проверок: ${result.stats.inlineInteractiveCount}).`
        : `Найдено ошибок: ${result.errors.length}, предупреждений: ${result.warnings.length}.`;
      return okResult(`${summaryLine}\n${JSON.stringify(result, null, 2)}`, { ...result });
    },
  );

  server.registerTool(
    'publish_note',
    {
      title: 'Добавить конспект в учебник',
      description:
        'Проверяет и публикует новый конспект в раздел учебника (только администратор). Перед публикацией прочитайте ресурс anymath://schema/lesson и при необходимости проверьте черновик через validate_note. Поддерживаются Markdown (##/###, списки, таблицы), KaTeX ($...$/$$...$$), сворачиваемые выноски (> [!proof]- / > [!solution]-), нумерованные формулы ({#eq:...} и @eq:...), инлайн-пропуски/выбор ([[...]]), SVG-диаграммы (plot, geometry, numberline, chart) и интерактивные блоки (check, steps, explore с геометрией, reactive, order, match, geometry-interactive).',
      inputSchema: {
        title: z.string().min(1).max(160).describe('Название конспекта, до 160 символов'),
        topic: z.string().max(60).optional().describe('Тема учебника (например: Дроби, Уравнения, Алгебра). Новое значение автоматически создаст новую тему в каталоге.'),
        summary: z.string().max(300).optional().describe('Краткое описание для карточки в списке (до 300 символов, можно с $...$)'),
        order: z.number().int().min(-100000).max(100000).optional().describe('Порядок сортировки в учебнике (меньше — выше, по умолчанию 1000)'),
        grade: z.number().int().min(5).max(11).nullable().optional().describe('Класс (целое число от 5 до 11 или null)'),
        subject: z.string().max(80).optional().describe('Предмет (например: Математика, Алгебра, Геометрия)'),
        content: z
          .string()
          .min(1)
          .max(40000)
          .describe(
            'Текст урока в Markdown + KaTeX. Поддерживает [!proof]-/[!solution]-, {#eq:...}/@eq:..., [[...]], диаграммы (plot/geometry/numberline/chart) и интерактивы (check/steps/explore/reactive/order/match/geometry-interactive). Подробная схема: anymath://schema/lesson.',
          ),
        textbooks: z.array(noteTextbookRefInputShape).max(20).optional().describe('Ссылки на учебники (textbookId, section, pages)'),
      },
      outputSchema: {
        id: z.string(),
        note: noteOutputShape,
        warnings: z.array(noteMarkupIssueShape).optional(),
      },
      annotations: annotations.write,
    },
    async ({ title, topic, summary, order, grade, subject, content, textbooks }) => {
      if (!isAdminActor) return errResult('Управление уроками доступно только администратору.');
      const input = {
        title,
        topic: topic ?? '',
        summary: summary ?? '',
        order,
        ...(grade !== undefined ? { grade } : {}),
        ...(subject !== undefined ? { subject } : {}),
        content,
        ...(textbooks !== undefined ? { textbooks } : {}),
      };
      const error = validateNote(input);
      if (error) return errResult(error);
      const markup = validateNoteMarkup({
        title: input.title,
        topic: input.topic,
        summary: input.summary,
        content: input.content,
        strictEditorial: false,
      });
      if (!markup.ok) {
        const details = markup.errors.slice(0, 6).map((item) => `- ${item.message}`).join('\n');
        return errResult(`Ошибки в разметке урока (проверьте схему anymath://schema/lesson):\n${details}`);
      }
      const clean = normalizeNote(input);
      const sortOrder = clean.order ?? 1000;
      const cleanGrade = clean.grade ?? null;
      const cleanSubject = clean.subject ?? '';
      const hash = noteContentHash({ ...clean, order: sortOrder, grade: cleanGrade, subject: cleanSubject });
      const id = randomUUID();
      const rows = await sql`
        INSERT INTO notes (id, title, topic, summary, content, sort_order, grade, subject, source, content_hash, created_by)
        VALUES (${id}, ${clean.title}, ${clean.topic}, ${clean.summary}, ${clean.content}, ${sortOrder}, ${cleanGrade}, ${cleanSubject}, 'db', ${hash}, ${actorUserId})
        RETURNING id,title,topic,summary,content,sort_order,grade,subject,source,created_at,updated_at
      `;
      if (clean.textbooks !== undefined) {
        await replaceNoteTextbooks(sql, id, clean.textbooks);
      }
      const hydratedTextbooks = (await getNoteTextbooksMap(sql, [id])).get(id) ?? [];
      const note = noteItem(rows[0], iso, hydratedTextbooks);
      const warnSuffix =
        markup.warnings.length > 0
          ? ` Предупреждений: ${markup.warnings.length} (${markup.warnings[0].message}).`
          : '';
      return okResult(
        `Конспект «${note.title}» опубликован в теме «${note.topic || NO_TOPIC}». id: ${note.id}.${warnSuffix}`,
        { id: note.id, note, ...(markup.warnings.length > 0 ? { warnings: markup.warnings } : {}) },
      );
    },
  );

  server.registerTool(
    'update_note',
    {
      title: 'Обновить конспект',
      description:
        'Обновляет существующий конспект учебника по id (только администратор): можно изменить название, тему, класс, предмет, краткое описание, порядок сортировки, ссылки на учебники или текст Markdown + KaTeX. Схема разметки и интерактивов: anymath://schema/lesson; предварительная проверка: validate_note.',
      inputSchema: {
        id: z.string().min(1).describe('id конспекта из list_notes'),
        title: z.string().min(1).max(160).describe('Название конспекта, до 160 символов'),
        topic: z.string().max(60).optional().describe('Тема учебника (до 60 символов)'),
        summary: z.string().max(300).optional().describe('Краткое описание (до 300 символов)'),
        order: z.number().int().min(-100000).max(100000).optional().describe('Порядок сортировки в учебнике (если не указан, сохраняется текущий)'),
        grade: z.number().int().min(5).max(11).nullable().optional().describe('Класс (5–11 или null; если не указан, сохраняется текущий)'),
        subject: z.string().max(80).optional().describe('Предмет (если не указан, сохраняется текущий)'),
        content: z
          .string()
          .min(1)
          .max(40000)
          .describe(
            'Обновлённый текст урока в Markdown + KaTeX (поддерживает [!proof]-/[!solution]-, {#eq:...}/@eq:..., [[...]], диаграммы и блоки check/steps/explore/reactive/order/match/geometry-interactive).',
          ),
        textbooks: z.array(noteTextbookRefInputShape).max(20).optional().describe('Обновлённый список ссылок на учебники (передайте [], чтобы очистить)'),
      },
      outputSchema: {
        note: noteOutputShape,
        warnings: z.array(noteMarkupIssueShape).optional(),
      },
      annotations: annotations.write,
    },
    async ({ id, title, topic, summary, order, grade, subject, content, textbooks }) => {
      if (!isAdminActor) return errResult('Управление уроками доступно только администратору.');
      const input = {
        title,
        topic: topic ?? '',
        summary: summary ?? '',
        order,
        ...(grade !== undefined ? { grade } : {}),
        ...(subject !== undefined ? { subject } : {}),
        content,
        ...(textbooks !== undefined ? { textbooks } : {}),
      };
      const error = validateNote(input);
      if (error) return errResult(error);
      const markup = validateNoteMarkup({
        title: input.title,
        topic: input.topic,
        summary: input.summary,
        content: input.content,
        strictEditorial: false,
      });
      if (!markup.ok) {
        const details = markup.errors.slice(0, 6).map((item) => `- ${item.message}`).join('\n');
        return errResult(`Ошибки в разметке урока (проверьте схему anymath://schema/lesson):\n${details}`);
      }
      const clean = normalizeNote(input);
      const existing = await sql`SELECT sort_order, grade, subject FROM notes WHERE id=${id} LIMIT 1`;
      if (!existing.length) return errResult('Конспект не найден');
      const nextOrder = clean.order !== null ? clean.order : Number(existing[0].sort_order ?? 1000);
      const nextGrade = clean.grade !== undefined ? clean.grade : parseMcpGrade(existing[0].grade);
      const nextSubject =
        clean.subject !== undefined ? clean.subject : typeof existing[0].subject === 'string' ? existing[0].subject : '';
      const hash = noteContentHash({ ...clean, order: nextOrder, grade: nextGrade, subject: nextSubject });
      const rows = await sql`
        UPDATE notes
        SET title=${clean.title}, topic=${clean.topic}, summary=${clean.summary}, content=${clean.content},
            sort_order=${nextOrder}, grade=${nextGrade}, subject=${nextSubject}, source='db', content_hash=${hash}, updated_at=now()
        WHERE id=${id}
        RETURNING id,title,topic,summary,content,sort_order,grade,subject,source,created_at,updated_at
      `;
      if (!rows.length) return errResult('Конспект не найден');
      if (clean.textbooks !== undefined) {
        await replaceNoteTextbooks(sql, id, clean.textbooks);
      }
      const hydratedTextbooks = (await getNoteTextbooksMap(sql, [id])).get(id) ?? [];
      const note = noteItem(rows[0], iso, hydratedTextbooks);
      const warnSuffix =
        markup.warnings.length > 0
          ? ` Предупреждений: ${markup.warnings.length} (${markup.warnings[0].message}).`
          : '';
      return okResult(
        `Конспект «${note.title}» обновлён.${warnSuffix}`,
        { note, ...(markup.warnings.length > 0 ? { warnings: markup.warnings } : {}) },
      );
    },
  );

  server.registerTool(
    'list_textbooks',
    {
      title: 'Список учебников и связанных уроков',
      description: 'Показывает реестр учебников в базе и все уроки, которые ссылаются на каждый учебник (с разделами и страницами).',
      outputSchema: {
        textbooks: z.array(textbookWithLessonsShape),
      },
      annotations: annotations.read,
    },
    async () => {
      const textbooks = await listTextbooksWithLessons(sql);
      if (!textbooks.length) {
        return okResult('Учебников пока нет.', { textbooks: [] });
      }
      const lines = textbooks.map((tb) => {
        const meta = [tb.authors, tb.grade, tb.year ? String(tb.year) : ''].filter(Boolean).join(', ');
        const header = `- ${tb.title}${meta ? ` (${meta})` : ''} [${tb.id}] — уроков: ${tb.lessonCount}`;
        if (!tb.lessons.length) return header;
        const refs = tb.lessons
          .map((l) => {
            const loc = [l.section, l.pages ? `с. ${l.pages}` : ''].filter(Boolean).join(', ');
            return `  * ${l.title} (${l.id})${loc ? ` — ${loc}` : ''}`;
          })
          .join('\n');
        return `${header}\n${refs}`;
      });
      return okResult(`Учебников: ${textbooks.length}\n${lines.join('\n')}`, { textbooks });
    },
  );

  server.registerTool(
    'delete_note',
    {
      title: 'Удалить конспект',
      description: 'Удаляет один конспект учебника по id. Используйте только после явного подтверждения пользователя.',
      inputSchema: { id: z.string().min(1).describe('id конспекта из list_notes') },
      outputSchema: { deleted: z.number().int() },
      annotations: annotations.del,
    },
    async ({ id }) => {
      if (!isAdminActor) return errResult('Управление уроками доступно только администратору.');
      const rows = await sql`DELETE FROM notes WHERE id=${id} RETURNING id, source, content_hash`;
      if (!rows.length) return errResult('Конспект не найден');
      if (rows[0].source === 'repo' && rows[0].content_hash) {
        const deletedKey = `deleted_repo_note:${id}`;
        await sql`INSERT INTO app_meta (key, value) VALUES (${deletedKey}, ${rows[0].content_hash}) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`;
      }
      return okResult('Удалено конспектов: 1', { deleted: 1 });
    },
  );
}
