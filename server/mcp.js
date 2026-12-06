import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import { validateHomework, validateNote, normalizeNote } from '../lib.js';
import { noteContentHash } from './notes-sync.js';
import { formatMasteryRow } from './modules/mastery.js';

const NO_TOPIC = 'Без темы';
const MAX_BODY = 200000;

function iso(value) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}

function sendJson(res, status, data) {
  if (res.headersSent) {
    res.end();
    return;
  }
  res.statusCode = status;
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(data));
}

function tokenFrom(req) {
  const url = new URL(req.url || '/', 'http://local');
  const fromQuery = url.searchParams.get('key');
  if (fromQuery) return fromQuery;
  const header = req.headers?.authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match ? match[1].trim() : '';
}

function safeEqual(given, secret) {
  if (typeof given !== 'string' || !given) return false;
  if (typeof secret !== 'string' || secret.length < 32) return false;
  return timingSafeEqual(createHash('sha256').update(given).digest(), createHash('sha256').update(secret).digest());
}

async function readBody(req) {
  if (Buffer.isBuffer(req.body)) return JSON.parse(req.body.toString('utf8') || '{}');
  if (typeof req.body === 'string') return JSON.parse(req.body);
  if (req.body && typeof req.body === 'object') return req.body;
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > MAX_BODY) throw new Error('Слишком большое тело запроса');
  }
  return JSON.parse(raw || '{}');
}

function topicStats(data, row) {
  const results = row.results && typeof row.results === 'object' ? row.results : {};
  const skipped = new Set(Array.isArray(row.skipped) ? row.skipped : []);
  const questions = Array.isArray(data?.questions) ? data.questions : [];
  const topics = new Map();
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

function submissionRow(row) {
  const answers = row.answers && typeof row.answers === 'object' ? row.answers : {};
  const results = row.results && typeof row.results === 'object' ? row.results : {};
  const selfChecks = row.self_checks && typeof row.self_checks === 'object' ? row.self_checks : {};
  const comments = row.comments && typeof row.comments === 'object' ? row.comments : {};
  return {
    id: row.id,
    homework_id: row.homework_id,
    homework_title: row.homework_title,
    created_at: iso(row.created_at),
    answers,
    results,
    skipped: Array.isArray(row.skipped) ? row.skipped : [],
    self_checks: selfChecks,
    hints_opened: Array.isArray(row.hints_opened) ? row.hints_opened : [],
    comments,
    ...topicStats(row.data, { results, skipped: row.skipped }),
  };
}

function noteItem(row) {
  return {
    id: row.id,
    title: row.title,
    topic: typeof row.topic === 'string' ? row.topic : '',
    summary: typeof row.summary === 'string' ? row.summary : '',
    content: row.content,
    order: typeof row.sort_order === 'number' ? row.sort_order : 1000,
    source: row.source === 'repo' ? 'repo' : 'db',
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

function noteSummaryItem(row) {
  return {
    id: row.id,
    title: row.title,
    topic: typeof row.topic === 'string' ? row.topic : '',
    summary: typeof row.summary === 'string' ? row.summary : '',
    order: typeof row.sort_order === 'number' ? row.sort_order : 1000,
    source: row.source === 'repo' ? 'repo' : 'db',
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

async function ensureNotesTable(sql) {
  await sql`CREATE TABLE IF NOT EXISTS notes (id text PRIMARY KEY, title text NOT NULL, topic text NOT NULL DEFAULT '', summary text NOT NULL DEFAULT '', content text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`;
  await sql`ALTER TABLE notes ADD COLUMN IF NOT EXISTS sort_order integer NOT NULL DEFAULT 1000`;
  await sql`ALTER TABLE notes ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'db'`;
  await sql`ALTER TABLE notes ADD COLUMN IF NOT EXISTS content_hash text NOT NULL DEFAULT ''`;
  await sql`CREATE TABLE IF NOT EXISTS app_meta (key text PRIMARY KEY, value text NOT NULL)`;
}

const annotationsRead = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const annotationsWrite = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const annotationsDelete = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

export function createMcpServer({ sql, key, mcpActor = { isTutorSecret: true, role: 'admin', userId: null } }) {
  const isAdminActor = Boolean(mcpActor?.isTutorSecret || mcpActor?.role === 'admin');
  const actorUserId = mcpActor?.userId || null;

  async function canAccessStudentMcp(studentId) {
    if (isAdminActor) return true;
    if (!actorUserId || !studentId) return false;
    const rows = await sql`
      SELECT 1 FROM teacher_students
      WHERE teacher_id = ${actorUserId} AND student_id = ${studentId}
      LIMIT 1
    `;
    return rows.length > 0;
  }

  const server = new McpServer(
    { name: 'anymath', version: '1.0.0' },
    {
      instructions:
        'Домашние работы, ответы учеников и конспекты учебника по математике. Начните со списка работ или конспектов, чтобы увидеть существующие темы и материалы.',
    },
  );

  server.registerTool(
    'list_homeworks',
    {
      title: 'Список работ',
      description:
        'Показывает последние 50 работ с числом заданий. Используйте, чтобы найти работу по названию или получить её id перед просмотром.',
      outputSchema: {
        homeworks: z.array(
          z.object({
            id: z.string(),
            title: z.string(),
            questions: z.number().int(),
            created_at: z.string(),
          }),
        ),
      },
      annotations: annotationsRead,
    },
    async () => {
      const rows = await sql`SELECT id,title,data,created_at FROM homework ORDER BY created_at DESC LIMIT 50`;
      const homeworks = rows.map(row => ({
        id: row.id,
        title: row.title,
        questions: Array.isArray(row.data?.questions) ? row.data.questions.length : 0,
        created_at: iso(row.created_at),
      }));
      const lines = homeworks.map(item => `- ${item.title} (${item.id}): заданий ${item.questions}, ${item.created_at}`);
      return {
        content: [{ type: 'text', text: homeworks.length ? `Работ: ${homeworks.length}\n${lines.join('\n')}` : 'Работ пока нет.' }],
        structuredContent: { homeworks },
      };
    },
  );

  server.registerTool(
    'get_homework',
    {
      title: 'Работа',
      description:
        'Возвращает полную работу с заданиями, темами, подсказками и правильными ответами. Используйте, когда нужны условия заданий или проверка ответов.',
      inputSchema: { id: z.string().min(1).describe('id работы из списка работ') },
      outputSchema: { homework: z.record(z.string(), z.unknown()) },
      annotations: annotationsRead,
    },
    async ({ id }) => {
      const rows = await sql`SELECT data FROM homework WHERE id=${id}`;
      if (!rows.length) {
        return { content: [{ type: 'text', text: 'Работа не найдена' }], isError: true };
      }
      const homework = rows[0].data;
      return {
        content: [{ type: 'text', text: JSON.stringify(homework, null, 2) }],
        structuredContent: { homework },
      };
    },
  );

  server.registerTool(
    'list_submissions',
    {
      title: 'Ответы учеников',
      description:
        'Показывает последние ответы учеников со статистикой по темам. Используйте, чтобы проверить результаты и найти темы, где ученик ошибался.',
      inputSchema: {
        limit: z.number().int().min(1).max(100).optional().describe('Сколько ответов вернуть, по умолчанию 20, максимум 100'),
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
            topics: z.array(
              z.object({
                topic: z.string(),
                correct: z.number().int(),
                answered: z.number().int(),
                skipped: z.number().int(),
              }),
            ),
            correct: z.number().int(),
            answered: z.number().int(),
          }),
        ),
      },
      annotations: annotationsRead,
    },
    async ({ limit }) => {
      const capped = Math.min(Math.max(Math.trunc(limit ?? 20), 1), 100);
      const rows = isAdminActor
        ? await sql`SELECT s.id,s.homework_id,s.answers,s.results,s.skipped,s.self_checks,s.hints_opened,s.comments,s.created_at,h.title AS homework_title,h.data FROM submissions s JOIN homework h ON h.id=s.homework_id ORDER BY s.created_at DESC LIMIT ${capped}`
        : await sql`
            SELECT s.id,s.homework_id,s.answers,s.results,s.skipped,s.self_checks,s.hints_opened,s.comments,s.created_at,h.title AS homework_title,h.data
            FROM submissions s
            JOIN teacher_students ts ON ts.student_id = s.student_id AND ts.teacher_id = ${actorUserId}
            JOIN homework h ON h.id = s.homework_id
            ORDER BY s.created_at DESC
            LIMIT ${capped}
          `;
      const submissions = rows.map(submissionRow);
      const lines = submissions.map(
        item => `- ${item.homework_title} (${item.id}): верно ${item.correct}, отвечено ${item.answered}, ${item.created_at}`,
      );
      return {
        content: [
          {
            type: 'text',
            text: submissions.length ? `Ответов: ${submissions.length}\n${lines.join('\n')}` : 'Ответов пока нет.',
          },
        ],
        structuredContent: { submissions },
      };
    },
  );

  server.registerTool(
    'publish_homework',
    {
      title: 'Опубликовать работу',
      description:
        'Проверяет и публикует новую работу с заданиями. Используйте, когда нужно добавить готовую работу в каталог для учеников.',
      inputSchema: {
        homework: z.record(z.string(), z.unknown()).describe('Работа целиком: title, description, questions с id, type, prompt, answer, topic'),
      },
      outputSchema: { id: z.string() },
      annotations: annotationsWrite,
    },
    async ({ homework }) => {
      const error = validateHomework(homework);
      if (error) {
        return { content: [{ type: 'text', text: error }], isError: true };
      }
      const id = randomUUID();
      await sql`INSERT INTO homework (id,title,data) VALUES (${id},${homework.title},${JSON.stringify(homework)}::jsonb)`;
      return {
        content: [{ type: 'text', text: `Работа «${homework.title}» опубликована. id: ${id}` }],
        structuredContent: { id },
      };
    },
  );

  server.registerTool(
    'delete_submission',
    {
      title: 'Удалить ответы',
      description:
        'Удаляет один ответ ученика по id. Используйте для ошибочных или тестовых отправок, когда ответ нужно убрать из результатов.',
      inputSchema: { id: z.string().min(1).describe('id ответа из списка ответов') },
      outputSchema: { deleted: z.number().int() },
      annotations: annotationsDelete,
    },
    async ({ id }) => {
      if (!isAdminActor) {
        const subRows = await sql`SELECT student_id FROM submissions WHERE id=${id} LIMIT 1`;
        if (!subRows.length) {
          return { content: [{ type: 'text', text: 'Ответы не найдены' }], isError: true };
        }
        const allowed = await canAccessStudentMcp(subRows[0].student_id);
        if (!allowed) {
          return { content: [{ type: 'text', text: 'Нет доступа к этим ответам' }], isError: true };
        }
      }
      const rows = await sql`DELETE FROM submissions WHERE id=${id} RETURNING id`;
      if (!rows.length) {
        return { content: [{ type: 'text', text: 'Ответы не найдены' }], isError: true };
      }
      return {
        content: [{ type: 'text', text: 'Удалено ответов: 1' }],
        structuredContent: { deleted: 1 },
      };
    },
  );

  server.registerTool(
    'delete_all_submissions',
    {
      title: 'Удалить все ответы',
      description:
        'Удаляет все ответы учеников. Используйте только для полной очистки результатов; требуется подтверждение confirm: "DELETE".',
      inputSchema: {
        confirm: z.string().optional().describe('Строка подтверждения DELETE'),
      },
      outputSchema: { deleted: z.number().int() },
      annotations: annotationsDelete,
    },
    async ({ confirm }) => {
      if (!isAdminActor) {
        return {
          content: [{ type: 'text', text: 'Удаление всех ответов доступно только администратору.' }],
          isError: true,
        };
      }
      if (confirm !== 'DELETE') {
        return {
          content: [
            {
              type: 'text',
              text: 'Удаление всех ответов требует подтверждения. Передайте confirm: "DELETE".',
            },
          ],
          isError: true,
        };
      }
      const rows = await sql`DELETE FROM submissions RETURNING id`;
      return {
        content: [{ type: 'text', text: `Удалено ответов: ${rows.length}` }],
        structuredContent: { deleted: rows.length },
      };
    },
  );

  const noteOutputShape = z.object({
    id: z.string(),
    title: z.string(),
    topic: z.string(),
    summary: z.string(),
    content: z.string(),
    order: z.number().int(),
    source: z.enum(['repo', 'db']),
    created_at: z.string(),
    updated_at: z.string(),
  });

  server.registerTool(
    'list_notes',
    {
      title: 'Список конспектов и тем',
      description:
        'Показывает до 100 конспектов учебника и список существующих тем с количеством конспектов в каждой. Используйте перед добавлением нового конспекта, чтобы подобрать существующую тему или не создавать дубликат.',
      inputSchema: {
        topic: z.string().optional().describe('Необязательный фильтр по точному названию темы'),
      },
      outputSchema: {
        notes: z.array(
          z.object({
            id: z.string(),
            title: z.string(),
            topic: z.string(),
            summary: z.string(),
            order: z.number().int(),
            source: z.enum(['repo', 'db']),
            created_at: z.string(),
            updated_at: z.string(),
          }),
        ),
        topics: z.array(
          z.object({
            topic: z.string(),
            count: z.number().int(),
          }),
        ),
      },
      annotations: annotationsRead,
    },
    async ({ topic }) => {
      await ensureNotesTable(sql);
      const allRows = await sql`SELECT id,title,topic,summary,sort_order,source,created_at,updated_at FROM notes ORDER BY sort_order ASC, updated_at DESC, created_at DESC LIMIT 100`;
      const counts = new Map();
      for (const row of allRows) {
        const label = typeof row.topic === 'string' && row.topic.trim() ? row.topic.trim() : NO_TOPIC;
        counts.set(label, (counts.get(label) || 0) + 1);
      }
      const topics = [...counts.entries()]
        .map(([label, count]) => ({ topic: label, count }))
        .sort((a, b) => {
          if (a.topic === NO_TOPIC) return 1;
          if (b.topic === NO_TOPIC) return -1;
          return a.topic.localeCompare(b.topic, 'ru');
        });
      const filterTopic = typeof topic === 'string' ? topic.trim() : '';
      const filteredRows = filterTopic
        ? allRows.filter(row => {
            const label = typeof row.topic === 'string' && row.topic.trim() ? row.topic.trim() : NO_TOPIC;
            return label.toLowerCase() === filterTopic.toLowerCase();
          })
        : allRows;
      const notes = filteredRows.map(noteSummaryItem);
      const lines = notes.map(
        item => `- ${item.title} [${item.topic || NO_TOPIC}, порядок ${item.order}] (${item.id}), обновлён ${item.updated_at}`,
      );
      const topicsLine = topics.length
        ? `Темы: ${topics.map(t => `${t.topic} (${t.count})`).join(', ')}`
        : 'Тем пока нет.';
      return {
        content: [
          {
            type: 'text',
            text: notes.length
              ? `Конспектов: ${notes.length}\n${topicsLine}\n${lines.join('\n')}`
              : `Конспектов не найдено.\n${topicsLine}`,
          },
        ],
        structuredContent: { notes, topics },
      };
    },
  );

  server.registerTool(
    'get_note',
    {
      title: 'Открыть конспект',
      description:
        'Возвращает полный текст конспекта в Markdown с формулами KaTeX по его id. Используйте, чтобы прочитать или отредактировать существующий конспект.',
      inputSchema: { id: z.string().min(1).describe('id конспекта из list_notes') },
      outputSchema: { note: noteOutputShape },
      annotations: annotationsRead,
    },
    async ({ id }) => {
      await ensureNotesTable(sql);
      const rows = await sql`SELECT id,title,topic,summary,content,sort_order,source,created_at,updated_at FROM notes WHERE id=${id}`;
      if (!rows.length) {
        return { content: [{ type: 'text', text: 'Конспект не найден' }], isError: true };
      }
      const note = noteItem(rows[0]);
      return {
        content: [{ type: 'text', text: JSON.stringify(note, null, 2) }],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    'publish_note',
    {
      title: 'Добавить конспект в учебник',
      description:
        'Проверяет и публикует новый конспект в раздел учебника. Поддерживаются Markdown (заголовки ##, списки, таблицы, блоки > **Правило.** / > **Пример.** / > **Важно.**) и формулы KaTeX ($...$ и $$...$$). Поле topic задаёт тему учебника (существующую или новую), order — порядок сортировки.',
      inputSchema: {
        title: z.string().min(1).max(160).describe('Название конспекта, до 160 символов'),
        topic: z.string().max(60).optional().describe('Тема учебника (например: Дроби, Уравнения, Алгебра). Новое значение автоматически создаст новую тему в каталоге.'),
        summary: z.string().max(300).optional().describe('Краткое описание для карточки в списке (до 300 символов, можно с $...$)'),
        order: z.number().int().min(-100000).max(100000).optional().describe('Порядок сортировки в учебнике (меньше — выше, по умолчанию 1000)'),
        content: z.string().min(1).max(40000).describe('Текст конспекта в Markdown + KaTeX'),
      },
      outputSchema: { id: z.string(), note: noteOutputShape },
      annotations: annotationsWrite,
    },
    async ({ title, topic, summary, order, content }) => {
      await ensureNotesTable(sql);
      const input = { title, topic: topic ?? '', summary: summary ?? '', order, content };
      const error = validateNote(input);
      if (error) {
        return { content: [{ type: 'text', text: error }], isError: true };
      }
      const clean = normalizeNote(input);
      const sortOrder = clean.order ?? 1000;
      const hash = noteContentHash({ ...clean, order: sortOrder });
      const id = randomUUID();
      const rows = await sql`INSERT INTO notes (id, title, topic, summary, content, sort_order, source, content_hash) VALUES (${id}, ${clean.title}, ${clean.topic}, ${clean.summary}, ${clean.content}, ${sortOrder}, 'db', ${hash}) RETURNING id,title,topic,summary,content,sort_order,source,created_at,updated_at`;
      const note = noteItem(rows[0]);
      return {
        content: [
          {
            type: 'text',
            text: `Конспект «${note.title}» опубликован в теме «${note.topic || NO_TOPIC}». id: ${note.id}`,
          },
        ],
        structuredContent: { id: note.id, note },
      };
    },
  );

  server.registerTool(
    'update_note',
    {
      title: 'Обновить конспект',
      description:
        'Обновляет существующий конспект учебника по id: можно изменить название, тему, краткое описание, порядок сортировки или текст Markdown + KaTeX.',
      inputSchema: {
        id: z.string().min(1).describe('id конспекта из list_notes'),
        title: z.string().min(1).max(160).describe('Название конспекта, до 160 символов'),
        topic: z.string().max(60).optional().describe('Тема учебника (до 60 символов)'),
        summary: z.string().max(300).optional().describe('Краткое описание (до 300 символов)'),
        order: z.number().int().min(-100000).max(100000).optional().describe('Порядок сортировки в учебнике (если не указан, сохраняется текущий)'),
        content: z.string().min(1).max(40000).describe('Обновлённый текст конспекта в Markdown + KaTeX'),
      },
      outputSchema: { note: noteOutputShape },
      annotations: annotationsWrite,
    },
    async ({ id, title, topic, summary, order, content }) => {
      await ensureNotesTable(sql);
      const input = { title, topic: topic ?? '', summary: summary ?? '', order, content };
      const error = validateNote(input);
      if (error) {
        return { content: [{ type: 'text', text: error }], isError: true };
      }
      const clean = normalizeNote(input);
      const rows = clean.order !== null
        ? await sql`UPDATE notes SET title=${clean.title}, topic=${clean.topic}, summary=${clean.summary}, content=${clean.content}, sort_order=${clean.order}, source='db', content_hash=${noteContentHash({ ...clean, order: clean.order })}, updated_at=now() WHERE id=${id} RETURNING id,title,topic,summary,content,sort_order,source,created_at,updated_at`
        : await sql`UPDATE notes SET title=${clean.title}, topic=${clean.topic}, summary=${clean.summary}, content=${clean.content}, source='db', updated_at=now() WHERE id=${id} RETURNING id,title,topic,summary,content,sort_order,source,created_at,updated_at`;
      if (!rows.length) {
        return { content: [{ type: 'text', text: 'Конспект не найден' }], isError: true };
      }
      const note = noteItem(rows[0]);
      return {
        content: [{ type: 'text', text: `Конспект «${note.title}» обновлён.` }],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    'delete_note',
    {
      title: 'Удалить конспект',
      description:
        'Удаляет один конспект учебника по id. Используйте только после явного подтверждения пользователя.',
      inputSchema: { id: z.string().min(1).describe('id конспекта из list_notes') },
      outputSchema: { deleted: z.number().int() },
      annotations: annotationsDelete,
    },
    async ({ id }) => {
      await ensureNotesTable(sql);
      const rows = await sql`DELETE FROM notes WHERE id=${id} RETURNING id, source, content_hash`;
      if (!rows.length) {
        return { content: [{ type: 'text', text: 'Конспект не найден' }], isError: true };
      }
      if (rows[0].source === 'repo' && rows[0].content_hash) {
        const deletedKey = `deleted_repo_note:${id}`;
        await sql`INSERT INTO app_meta (key, value) VALUES (${deletedKey}, ${rows[0].content_hash}) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`;
      }
      return {
        content: [{ type: 'text', text: 'Удалено конспектов: 1' }],
        structuredContent: { deleted: 1 },
      };
    },
  );

  server.registerTool(
    'list_students',
    {
      title: 'Список учеников',
      description:
        'Показывает список доступных преподавателю учеников с количеством назначенных работ и отправленных решений.',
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
      annotations: annotationsRead,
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
        id: row.id,
        email: row.email,
        full_name: row.full_name,
        notes: row.teacher_notes || '',
        assignments_count: Number(row.assignments_count || 0),
        submissions_count: Number(row.submissions_count || 0),
        created_at: iso(row.created_at),
      }));
      const lines = students.map(
        (s) => `- ${s.full_name} (${s.id}, ${s.email}): заданий ${s.assignments_count}, решений ${s.submissions_count}`,
      );
      return {
        content: [
          {
            type: 'text',
            text: students.length ? `Учеников: ${students.length}\n${lines.join('\n')}` : 'Учеников пока нет.',
          },
        ],
        structuredContent: { students },
      };
    },
  );

  server.registerTool(
    'get_student_mastery',
    {
      title: 'Освоение тем учеником',
      description:
        'Возвращает показатели освоения тем (FSRS-стабильность, точность, забывание, флаг повторения) для выбранного ученика.',
      inputSchema: {
        student_id: z.string().min(1).describe('id ученика из list_students'),
      },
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
      annotations: annotationsRead,
    },
    async ({ student_id }) => {
      if (!(await canAccessStudentMcp(student_id))) {
        return { content: [{ type: 'text', text: 'Нет доступа к этому ученику' }], isError: true };
      }
      const userRows = await sql`SELECT id, full_name FROM users WHERE id = ${student_id} AND role = 'student' LIMIT 1`;
      if (!userRows.length) {
        return { content: [{ type: 'text', text: 'Ученик не найден' }], isError: true };
      }

      const rows = await sql`
        SELECT * FROM topic_mastery
        WHERE user_id = ${student_id}
        ORDER BY mastery_score ASC, topic ASC
      `;
      const nowMs = Date.now();
      const topics = rows.map((row) => {
        const formatted = formatMasteryRow(row, nowMs);
        return {
          ...formatted,
          lastPracticedAt: iso(formatted.lastPracticedAt),
          nextReviewAt: formatted.nextReviewAt ? iso(formatted.nextReviewAt) : null,
        };
      });
      const lines = topics.map(
        (t) =>
          `- ${t.topic}: освоение ${t.masteryScore}%, точность ${Math.round(t.accuracy * 100)}% (${t.correct}/${t.attempts})${t.dueForReview ? ', пора повторить' : ''}`,
      );
      return {
        content: [
          {
            type: 'text',
            text: topics.length
              ? `Темы ученика ${userRows[0].full_name}:\n${lines.join('\n')}`
              : `У ученика ${userRows[0].full_name} пока нет данных по темам.`,
          },
        ],
        structuredContent: { student_id, topics },
      };
    },
  );

  server.registerTool(
    'list_review_queue',
    {
      title: 'Очередь проверки работ',
      description:
        'Показывает работы учеников в очереди проверки с фильтрами по статусу и ученику.',
      inputSchema: {
        status: z
          .string()
          .optional()
          .describe('Фильтр статуса: submitted, in_review, needs_revision, reviewed или pending'),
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
      annotations: annotationsRead,
    },
    async ({ status, student_id, limit }) => {
      if (student_id && !(await canAccessStudentMcp(student_id))) {
        return { content: [{ type: 'text', text: 'Нет доступа к этому ученику' }], isError: true };
      }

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
            ORDER BY
              CASE WHEN s.status IN ('submitted', 'in_review') THEN 0 WHEN s.status = 'needs_revision' THEN 1 ELSE 2 END ASC,
              s.created_at DESC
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
            ORDER BY
              CASE WHEN s.status IN ('submitted', 'in_review') THEN 0 WHEN s.status = 'needs_revision' THEN 1 ELSE 2 END ASC,
              s.created_at DESC
            LIMIT 200
          `;

      let statusSet = null;
      if (typeof status === 'string' && status.trim()) {
        statusSet = new Set();
        for (const p of status.split(',').map((x) => x.trim()).filter(Boolean)) {
          if (p === 'pending') {
            statusSet.add('submitted');
            statusSet.add('in_review');
          } else {
            statusSet.add(p);
          }
        }
      }

      const items = rows
        .filter((row) => {
          if (student_id && row.student_id !== student_id) return false;
          if (statusSet && !statusSet.has(row.status)) return false;
          return true;
        })
        .slice(0, capped)
        .map((row) => ({
          id: row.id,
          assignment_id: row.assignment_id || null,
          homework_id: row.homework_id,
          homework_title: row.title_override || row.homework_title || '',
          student_id: row.student_id || null,
          student_name: row.student_name || '',
          attempt_no: Number(row.attempt_no || 1),
          status: row.status,
          auto_score: row.auto_score !== null && row.auto_score !== undefined ? Number(row.auto_score) : null,
          manual_score: row.manual_score !== null && row.manual_score !== undefined ? Number(row.manual_score) : null,
          max_score: row.max_score !== null && row.max_score !== undefined ? Number(row.max_score) : null,
          attachment_count: Number(row.attachment_count || 0),
          submitted_at: iso(row.created_at),
          reviewed_at: row.reviewed_at ? iso(row.reviewed_at) : null,
        }));

      const lines = items.map(
        (it) => `- ${it.student_name || 'Ученик'} · ${it.homework_title} (${it.id}): ${it.status}, попытка ${it.attempt_no}, вложений ${it.attachment_count}`,
      );
      return {
        content: [
          {
            type: 'text',
            text: items.length ? `Работ в очереди: ${items.length}\n${lines.join('\n')}` : 'Очередь проверки пуста.',
          },
        ],
        structuredContent: { items },
      };
    },
  );

  server.registerTool(
    'create_assignment',
    {
      title: 'Назначить домашнюю работу ученику',
      description:
        'Создаёт персональное назначение домашней работы для ученика и отправляет ему уведомление.',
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
      annotations: annotationsWrite,
    },
    async ({ student_id, homework_id, title_override, due_at, max_attempts, show_answers_after_review }) => {
      if (!(await canAccessStudentMcp(student_id))) {
        return { content: [{ type: 'text', text: 'Нет доступа к этому ученику' }], isError: true };
      }

      const [studentRows, hwRows] = await Promise.all([
        sql`SELECT id, full_name FROM users WHERE id = ${student_id} AND role = 'student' LIMIT 1`,
        sql`SELECT id, title FROM homework WHERE id = ${homework_id} LIMIT 1`,
      ]);
      if (!studentRows.length) {
        return { content: [{ type: 'text', text: 'Ученик не найден' }], isError: true };
      }
      if (!hwRows.length) {
        return { content: [{ type: 'text', text: 'Работа не найдена' }], isError: true };
      }

      let dueIso = null;
      if (due_at) {
        const parsed = new Date(due_at);
        if (Number.isNaN(parsed.getTime())) {
          return { content: [{ type: 'text', text: 'Некорректная дата due_at' }], isError: true };
        }
        dueIso = parsed.toISOString();
      }

      const titleOverride = typeof title_override === 'string' ? title_override.trim().slice(0, 160) : '';
      const maxAttempts = max_attempts ?? 3;
      const showAnswers = show_answers_after_review ?? true;
      const id = randomUUID();

      const rows = await sql`
        INSERT INTO assignments (id, student_id, homework_id, teacher_id, title_override, due_at, max_attempts, status, show_answers_after_review)
        VALUES (${id}, ${student_id}, ${homework_id}, ${actorUserId}, ${titleOverride}, ${dueIso}::timestamptz, ${maxAttempts}, 'todo', ${showAnswers})
        RETURNING *
      `;

      const displayTitle = titleOverride || hwRows[0].title;
      await sql`
        INSERT INTO notifications (id, user_id, kind, title, body, link, payload)
        VALUES (
          ${randomUUID()},
          ${student_id},
          'assignment_assigned',
          'Новое задание',
          ${displayTitle},
          ${`/assignment/${id}`},
          ${JSON.stringify({ assignmentId: id, homeworkId: homework_id })}::jsonb
        )
      `;

      const assignment = {
        id: rows[0].id,
        student_id: rows[0].student_id,
        homework_id: rows[0].homework_id,
        title: displayTitle,
        due_at: rows[0].due_at ? iso(rows[0].due_at) : null,
        max_attempts: Number(rows[0].max_attempts),
        status: rows[0].status,
        created_at: iso(rows[0].created_at),
      };

      return {
        content: [
          {
            type: 'text',
            text: `Назначение «${displayTitle}» создано для ${studentRows[0].full_name}. id: ${id}`,
          },
        ],
        structuredContent: { assignment },
      };
    },
  );

  server.registerTool(
    'manage_study_plan',
    {
      title: 'Управление учебным планом ученика',
      description:
        'Позволяет просматривать учебные планы ученика, создавать план, добавлять, обновлять или удалять шаги плана.',
      inputSchema: {
        action: z
          .enum(['list', 'create_plan', 'add_item', 'update_item', 'delete_item'])
          .describe('Действие над учебным планом'),
        student_id: z.string().min(1).optional().describe('id ученика (для list, create_plan)'),
        plan_id: z.string().min(1).optional().describe('id плана (для add_item, update_item, delete_item)'),
        item_id: z.string().min(1).optional().describe('id пункта плана (для update_item, delete_item)'),
        title: z.string().max(160).optional().describe('Название плана или пункта'),
        kind: z.enum(['lesson', 'assignment', 'milestone']).optional().describe('Тип пункта для add_item'),
        lesson_id: z.string().optional().describe('id конспекта для kind=lesson'),
        assignment_id: z.string().optional().describe('id назначения для kind=assignment'),
        due_at: z.string().optional().describe('Срок в ISO-формате'),
        sort_order: z.number().int().optional().describe('Порядок сортировки'),
        status: z
          .enum(['todo', 'in_progress', 'submitted', 'needs_revision', 'done'])
          .optional()
          .describe('Статус пункта плана'),
      },
      outputSchema: {
        action: z.string(),
        plans: z.array(z.record(z.string(), z.unknown())).optional(),
        plan: z.record(z.string(), z.unknown()).optional(),
        item: z.record(z.string(), z.unknown()).optional(),
        deleted: z.number().int().optional(),
      },
      annotations: annotationsWrite,
    },
    async ({ action, student_id, plan_id, item_id, title, kind, lesson_id, assignment_id, due_at, sort_order, status }) => {
      if (action === 'list') {
        if (student_id && !(await canAccessStudentMcp(student_id))) {
          return { content: [{ type: 'text', text: 'Нет доступа к этому ученику' }], isError: true };
        }
        const planRows = student_id
          ? await sql`SELECT * FROM study_plans WHERE student_id = ${student_id} ORDER BY active DESC, created_at DESC LIMIT 50`
          : isAdminActor
            ? await sql`SELECT * FROM study_plans ORDER BY created_at DESC LIMIT 50`
            : await sql`
                SELECT sp.* FROM study_plans sp
                JOIN teacher_students ts ON ts.student_id = sp.student_id AND ts.teacher_id = ${actorUserId}
                ORDER BY sp.created_at DESC
                LIMIT 50
              `;
        const itemRows = planRows.length
          ? await sql`SELECT * FROM plan_items ORDER BY sort_order ASC, created_at ASC`
          : [];
        const byPlan = new Map();
        for (const it of itemRows) {
          const list = byPlan.get(it.plan_id) || [];
          list.push({
            id: it.id,
            plan_id: it.plan_id,
            kind: it.kind,
            lesson_id: it.lesson_id,
            assignment_id: it.assignment_id,
            title: it.title,
            due_at: it.due_at ? iso(it.due_at) : null,
            sort_order: Number(it.sort_order),
            status: it.status,
          });
          byPlan.set(it.plan_id, list);
        }
        const plans = planRows.map((p) => ({
          id: p.id,
          student_id: p.student_id,
          title: p.title,
          active: p.active,
          created_at: iso(p.created_at),
          items: byPlan.get(p.id) || [],
        }));
        return {
          content: [{ type: 'text', text: `Найдено планов: ${plans.length}` }],
          structuredContent: { action, plans },
        };
      }

      if (action === 'create_plan') {
        if (!student_id || !title?.trim()) {
          return { content: [{ type: 'text', text: 'Укажите student_id и title' }], isError: true };
        }
        if (!(await canAccessStudentMcp(student_id))) {
          return { content: [{ type: 'text', text: 'Нет доступа к этому ученику' }], isError: true };
        }
        const studentRows = await sql`SELECT id FROM users WHERE id = ${student_id} AND role = 'student' LIMIT 1`;
        if (!studentRows.length) {
          return { content: [{ type: 'text', text: 'Ученик не найден' }], isError: true };
        }
        const id = randomUUID();
        const rows = await sql`
          INSERT INTO study_plans (id, student_id, teacher_id, title, active)
          VALUES (${id}, ${student_id}, ${actorUserId}, ${title.trim()}, true)
          RETURNING *
        `;
        const plan = {
          id: rows[0].id,
          student_id: rows[0].student_id,
          title: rows[0].title,
          active: rows[0].active,
          created_at: iso(rows[0].created_at),
          items: [],
        };
        return {
          content: [{ type: 'text', text: `Учебный план «${plan.title}» создан. id: ${plan.id}` }],
          structuredContent: { action, plan },
        };
      }

      if (!plan_id) {
        return { content: [{ type: 'text', text: 'Укажите plan_id' }], isError: true };
      }
      const planRows = await sql`SELECT * FROM study_plans WHERE id = ${plan_id} LIMIT 1`;
      if (!planRows.length) {
        return { content: [{ type: 'text', text: 'План не найден' }], isError: true };
      }
      if (!(await canAccessStudentMcp(planRows[0].student_id))) {
        return { content: [{ type: 'text', text: 'Нет доступа к этому плану' }], isError: true };
      }

      if (action === 'add_item') {
        if (!kind || !title?.trim()) {
          return { content: [{ type: 'text', text: 'Укажите kind и title' }], isError: true };
        }
        let dueIso = null;
        if (due_at) {
          const parsed = new Date(due_at);
          if (Number.isNaN(parsed.getTime())) {
            return { content: [{ type: 'text', text: 'Некорректная дата due_at' }], isError: true };
          }
          dueIso = parsed.toISOString();
        }
        const rows = await sql`
          INSERT INTO plan_items (id, plan_id, kind, lesson_id, assignment_id, title, due_at, sort_order, status)
          VALUES (
            ${randomUUID()},
            ${plan_id},
            ${kind},
            ${lesson_id?.trim() || null},
            ${assignment_id?.trim() || null},
            ${title.trim()},
            ${dueIso}::timestamptz,
            ${sort_order ?? 100},
            ${status ?? 'todo'}
          )
          RETURNING *
        `;
        const item = {
          id: rows[0].id,
          plan_id: rows[0].plan_id,
          kind: rows[0].kind,
          lesson_id: rows[0].lesson_id,
          assignment_id: rows[0].assignment_id,
          title: rows[0].title,
          due_at: rows[0].due_at ? iso(rows[0].due_at) : null,
          sort_order: Number(rows[0].sort_order),
          status: rows[0].status,
        };
        return {
          content: [{ type: 'text', text: `Шаг «${item.title}» добавлен в план.` }],
          structuredContent: { action, item },
        };
      }

      if (action === 'update_item') {
        if (!item_id) {
          return { content: [{ type: 'text', text: 'Укажите item_id' }], isError: true };
        }
        const existing = await sql`SELECT * FROM plan_items WHERE id = ${item_id} AND plan_id = ${plan_id} LIMIT 1`;
        if (!existing.length) {
          return { content: [{ type: 'text', text: 'Пункт плана не найден' }], isError: true };
        }
        const cur = existing[0];
        let dueIso = cur.due_at ? iso(cur.due_at) : null;
        if (due_at !== undefined) {
          if (!due_at) {
            dueIso = null;
          } else {
            const parsed = new Date(due_at);
            if (Number.isNaN(parsed.getTime())) {
              return { content: [{ type: 'text', text: 'Некорректная дата due_at' }], isError: true };
            }
            dueIso = parsed.toISOString();
          }
        }
        const nextTitle = title !== undefined && title.trim() ? title.trim() : cur.title;
        const nextOrder = sort_order !== undefined ? sort_order : Number(cur.sort_order);
        const nextStatus = status !== undefined ? status : cur.status;
        const rows = await sql`
          UPDATE plan_items
          SET title = ${nextTitle}, due_at = ${dueIso}::timestamptz, sort_order = ${nextOrder}, status = ${nextStatus}
          WHERE id = ${item_id} AND plan_id = ${plan_id}
          RETURNING *
        `;
        const item = {
          id: rows[0].id,
          plan_id: rows[0].plan_id,
          kind: rows[0].kind,
          lesson_id: rows[0].lesson_id,
          assignment_id: rows[0].assignment_id,
          title: rows[0].title,
          due_at: rows[0].due_at ? iso(rows[0].due_at) : null,
          sort_order: Number(rows[0].sort_order),
          status: rows[0].status,
        };
        return {
          content: [{ type: 'text', text: `Шаг «${item.title}» обновлён.` }],
          structuredContent: { action, item },
        };
      }

      if (action === 'delete_item') {
        if (!item_id) {
          return { content: [{ type: 'text', text: 'Укажите item_id' }], isError: true };
        }
        const rows = await sql`DELETE FROM plan_items WHERE id = ${item_id} AND plan_id = ${plan_id} RETURNING id`;
        if (!rows.length) {
          return { content: [{ type: 'text', text: 'Пункт плана не найден' }], isError: true };
        }
        return {
          content: [{ type: 'text', text: 'Удалено шагов плана: 1' }],
          structuredContent: { action, deleted: 1 },
        };
      }

      return { content: [{ type: 'text', text: 'Неизвестное действие' }], isError: true };
    },
  );

  server.registerTool(
    'list_question_bank',
    {
      title: 'Банк заданий',
      description:
        'Показывает задания из переиспользуемого банка с необязательными фильтрами по теме, сложности и поисковой строке.',
      inputSchema: {
        topic: z.string().optional().describe('Фильтр по теме'),
        q: z.string().optional().describe('Поиск по тексту условия или подсказки'),
        difficulty: z.number().int().min(1).max(5).optional().describe('Сложность от 1 до 5'),
        limit: z.number().int().min(1).max(100).optional().describe('Максимум заданий, по умолчанию 50'),
      },
      outputSchema: {
        items: z.array(
          z.object({
            id: z.string(),
            topic: z.string(),
            difficulty: z.number().int(),
            question: z.record(z.string(), z.unknown()),
            created_by: z.string().nullable(),
            created_at: z.string(),
            updated_at: z.string(),
          }),
        ),
      },
      annotations: annotationsRead,
    },
    async ({ topic, q, difficulty, limit }) => {
      const capped = Math.min(Math.max(Math.trunc(limit ?? 50), 1), 100);
      const rows = await sql`SELECT * FROM question_bank ORDER BY updated_at DESC, created_at DESC LIMIT 300`;
      const topicNorm = typeof topic === 'string' ? topic.trim().toLowerCase() : '';
      const qNorm = typeof q === 'string' ? q.trim().toLowerCase() : '';

      const items = rows
        .filter((row) => {
          if (topicNorm && String(row.topic || '').toLowerCase() !== topicNorm) return false;
          if (difficulty !== undefined && Number(row.difficulty) !== difficulty) return false;
          if (qNorm) {
            const qObj = row.question || {};
            const hay = [row.topic || '', qObj.prompt || '', qObj.hint || '', qObj.rubric || '']
              .join('\n')
              .toLowerCase();
            if (!hay.includes(qNorm)) return false;
          }
          return true;
        })
        .slice(0, capped)
        .map((row) => ({
          id: row.id,
          topic: row.topic || '',
          difficulty: Number(row.difficulty ?? 2),
          question: row.question && typeof row.question === 'object' ? row.question : {},
          created_by: row.created_by || null,
          created_at: iso(row.created_at),
          updated_at: iso(row.updated_at),
        }));

      const lines = items.map(
        (it) => `- [${it.topic || NO_TOPIC}, сложность ${it.difficulty}] (${it.id}): ${String(it.question.prompt || '').slice(0, 80)}`,
      );
      return {
        content: [
          {
            type: 'text',
            text: items.length ? `Заданий в банке: ${items.length}\n${lines.join('\n')}` : 'Подходящих заданий в банке нет.',
          },
        ],
        structuredContent: { items },
      };
    },
  );

  return server;
}

async function authorizeMcpToken({ token, sql, key }) {
  if (!token) return null;
  if (safeEqual(token, key)) {
    return { isTutorSecret: true, role: 'admin', userId: null };
  }
  if (token.length >= 16) {
    try {
      const tokenHash = createHash('sha256').update(token).digest('hex');
      const rows = await sql`
        UPDATE mcp_tokens mt
        SET last_used_at = now()
        FROM users u
        WHERE mt.token_hash = ${tokenHash}
          AND u.id = mt.user_id
          AND u.active = true
          AND u.role IN ('teacher', 'admin')
        RETURNING mt.id, u.id AS user_id, u.role
      `;
      if (rows.length) {
        return {
          isTutorSecret: false,
          userId: rows[0].user_id,
          role: rows[0].role,
        };
      }
    } catch {
      // mcp_tokens table may not exist on unmigrated DB
    }
  }
  return null;
}

export async function handleMcpRequest({ req, res, sql, key }) {
  const mcpActor = await authorizeMcpToken({ token: tokenFrom(req), sql, key });
  if (!mcpActor) {
    sendJson(res, 401, { error: 'Нет доступа' });
    return;
  }
  try {
    const parsedBody = req.method === 'POST' ? await readBody(req) : undefined;
    const server = createMcpServer({ sql, key, mcpActor });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, parsedBody);
  } catch (error) {
    console.error('[mcp]', error);
    sendJson(res, 500, { error: 'Ошибка сервера' });
  }
}

export async function handleMcpWebRequest({ request, sql, key }) {
  const url = new URL(request.url, 'http://local');
  const fromQuery = url.searchParams.get('key');
  const authHeader = request.headers.get('authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  const token = fromQuery || (match ? match[1].trim() : '');

  const mcpActor = await authorizeMcpToken({ token, sql, key });
  if (!mcpActor) {
    return new Response(JSON.stringify({ error: 'Нет доступа' }), {
      status: 401,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }

  try {
    const server = createMcpServer({ sql, key, mcpActor });
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    const response = await transport.handleRequest(request);
    return response;
  } catch (error) {
    console.error('[mcp]', error);
    return new Response(JSON.stringify({ error: 'Ошибка сервера' }), {
      status: 500,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }
}
