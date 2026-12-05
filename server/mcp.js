import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import { validateHomework, validateNote, normalizeNote } from '../lib.js';
import { noteContentHash } from './notes-sync.js';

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

export function createMcpServer({ sql, key }) {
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
      const rows = await sql`SELECT s.id,s.homework_id,s.answers,s.results,s.skipped,s.self_checks,s.hints_opened,s.comments,s.created_at,h.title AS homework_title,h.data FROM submissions s JOIN homework h ON h.id=s.homework_id ORDER BY s.created_at DESC LIMIT ${capped}`;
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

  return server;
}

async function authorizeMcpToken({ token, sql, key }) {
  if (!token) return false;
  if (safeEqual(token, key)) return true;
  if (token.length >= 16) {
    try {
      const tokenHash = createHash('sha256').update(token).digest('hex');
      const rows = await sql`
        UPDATE mcp_tokens
        SET last_used_at = now()
        WHERE token_hash = ${tokenHash}
        RETURNING id
      `;
      if (rows.length) return true;
    } catch {
      // mcp_tokens table may not exist on unmigrated DB
    }
  }
  return false;
}

export async function handleMcpRequest({ req, res, sql, key }) {
  if (!(await authorizeMcpToken({ token: tokenFrom(req), sql, key }))) {
    sendJson(res, 401, { error: 'Нет доступа' });
    return;
  }
  try {
    const parsedBody = req.method === 'POST' ? await readBody(req) : undefined;
    const server = createMcpServer({ sql, key });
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

  if (!(await authorizeMcpToken({ token, sql, key }))) {
    return new Response(JSON.stringify({ error: 'Нет доступа' }), {
      status: 401,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }

  try {
    const server = createMcpServer({ sql, key });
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
