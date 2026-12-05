import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { validateHomework } from '../lib.js';

const NO_TOPIC = 'Без темы';
const MAX_BODY = 120000;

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

const annotationsRead = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const annotationsWrite = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const annotationsDelete = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

export function createMcpServer({ sql, key }) {
  const server = new McpServer(
    { name: 'anymath', version: '1.0.0' },
    { instructions: 'Работы по математике и ответы учеников. Начните со списка работ, затем откройте нужную работу или посмотрите ответы.' },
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

  return server;
}

export async function handleMcpRequest({ req, res, sql, key }) {
  if (!safeEqual(tokenFrom(req), key)) {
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
