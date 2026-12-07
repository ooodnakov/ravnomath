import { randomBytes, randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import { validateHomework, type HomeworkQuestion } from '../../lib.ts';
import {
  createBankItemRoute,
  deleteBankItemRoute,
  listBankItemsRoute,
  updateBankItemRoute,
  type BankQuestion,
  type BankRpcApp,
  type QuestionBankItem,
} from '../../shared/contracts/bank.ts';
import {
  toIso,
  type AssertSatisfies,
  type ExtractHonoSchema,
} from '../../shared/contracts/common.ts';
import { sha256Hex } from '../shared/crypto.ts';
import { readJsonBody } from '../shared/http.ts';
import { createOpenApiSubApp } from '../shared/openapi.ts';
import type { AppContext, AppDeps, AppEnv, DbRow } from '../types.ts';
import { writeAuditLog } from './auth.ts';

export type FormattedBankItem = QuestionBankItem;

export interface FormattedMcpToken {
  id: string;
  label: string;
  lastUsedAt: string | Date | null;
  createdAt: string | Date;
}

type ValidatedBankQuestionResult =
  | { error: string; question?: undefined; topic?: undefined }
  | { error?: undefined; question: HomeworkQuestion; topic: string };

function formatBankItem(row: DbRow): QuestionBankItem {
  return {
    id: String(row.id),
    topic: row.topic || '',
    difficulty: Number(row.difficulty ?? 2),
    question: row.question as BankQuestion,
    createdBy: row.created_by || null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function formatMcpToken(row: DbRow): FormattedMcpToken {
  return {
    id: row.id,
    label: row.label,
    lastUsedAt: row.last_used_at || null,
    createdAt: row.created_at,
  };
}

function validateAndNormalizeBankQuestion(rawQuestion: unknown, rawTopic: unknown): ValidatedBankQuestionResult {
  if (!rawQuestion || typeof rawQuestion !== 'object' || Array.isArray(rawQuestion)) {
    return { error: 'Укажите объект задания question' };
  }

  const qRec = rawQuestion as Record<string, unknown>;
  const normalizedTopic =
    typeof rawTopic === 'string' && rawTopic.trim()
      ? rawTopic.trim().slice(0, 60)
      : typeof qRec.topic === 'string' && qRec.topic.trim()
        ? qRec.topic.trim().slice(0, 60)
        : '';

  const candidate = {
    ...qRec,
    id: typeof qRec.id === 'string' && qRec.id.trim() ? qRec.id.trim() : 'q1',
    ...(normalizedTopic ? { topic: normalizedTopic } : {}),
  } as HomeworkQuestion;

  const err = validateHomework({ title: 'x', questions: [candidate] });
  if (err) {
    return { error: err };
  }

  return { question: candidate, topic: normalizedTopic };
}

export function registerBankRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, auth, appUrl = process.env.APP_URL || '' } = deps;
  const { requireUser, requireRole } = auth;

  function resolveMcpEndpoint(c: AppContext): string {
    if (appUrl && typeof appUrl === 'string' && appUrl.trim()) {
      return `${appUrl.trim().replace(/\/+$/, '')}/api/mcp`;
    }
    const forwardedProto = (c.req.header('x-forwarded-proto') || '').split(',')[0].trim();
    const forwardedHost = (c.req.header('x-forwarded-host') || c.req.header('host') || '').split(',')[0].trim();
    if (forwardedHost) {
      const proto = forwardedProto || (c.req.url.startsWith('https://') ? 'https' : 'http');
      return `${proto}://${forwardedHost}/api/mcp`;
    }
    try {
      return `${new URL(c.req.url).origin}/api/mcp`;
    } catch {
      return 'http://localhost:8095/api/mcp';
    }
  }

  // ---------------------------------------------------------------------------
  // Reusable Question Bank (OpenAPI + Hono RPC typed sub-app)
  // ---------------------------------------------------------------------------

  const staffOnly = requireRole('teacher', 'admin');

  const bankRouter = createOpenApiSubApp()
    .openapi({ ...listBankItemsRoute, middleware: staffOnly }, async (c) => {
      const query = c.req.valid('query');
      const topicFilter = (query.topic || '').trim().toLowerCase();
      const queryFilter = (query.q || '').trim().toLowerCase();
      const difficultyParam = (query.difficulty || '').trim();
      const difficultyFilter = difficultyParam ? Number(difficultyParam) : null;

      const rows = await sql`
        SELECT * FROM question_bank
        ORDER BY updated_at DESC, created_at DESC
        LIMIT 300
      `;

      let items = rows.map(formatBankItem);

      if (topicFilter) {
        items = items.filter((item) => item.topic.toLowerCase() === topicFilter);
      }

      if (difficultyFilter !== null && Number.isInteger(difficultyFilter)) {
        items = items.filter((item) => item.difficulty === difficultyFilter);
      }

      if (queryFilter) {
        items = items.filter((item) => {
          const q = item.question;
          const haystack = [
            item.topic,
            typeof q.prompt === 'string' ? q.prompt : '',
            typeof q.hint === 'string' ? q.hint : '',
            typeof q.rubric === 'string' ? q.rubric : '',
            typeof q.answer === 'string' ? q.answer : '',
            Array.isArray(q.options) ? q.options.join(' ') : '',
          ]
            .join('\n')
            .toLowerCase();
          return haystack.includes(queryFilter);
        });
      }

      return c.json({ items }, 200);
    })
    .openapi({ ...createBankItemRoute, middleware: staffOnly }, async (c) => {
      const body = c.req.valid('json');

      const validated = validateAndNormalizeBankQuestion(body.question, body.topic);
      if (validated.error !== undefined) {
        return c.json({ error: validated.error }, 400);
      }

      const difficulty = body.difficulty === undefined ? 2 : Number(body.difficulty);
      if (!Number.isInteger(difficulty) || difficulty < 1 || difficulty > 5) {
        return c.json({ error: 'Сложность должна быть целым числом от 1 до 5' }, 400);
      }

      const id = randomUUID();
      const createdBy = c.get('user')?.id || null;
      const rows = await sql`
        INSERT INTO question_bank (id, topic, difficulty, question, created_by)
        VALUES (${id}, ${validated.topic}, ${difficulty}, ${JSON.stringify(validated.question)}::jsonb, ${createdBy})
        RETURNING *
      `;

      await writeAuditLog(sql, {
        actorId: createdBy,
        action: 'bank.create',
        entityType: 'question_bank',
        entityId: id,
        meta: { topic: validated.topic, difficulty, type: validated.question.type },
      });

      return c.json({ item: formatBankItem(rows[0]) }, 201);
    })
    .openapi({ ...updateBankItemRoute, middleware: staffOnly }, async (c) => {
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');

      const existing = await sql`SELECT * FROM question_bank WHERE id = ${id} LIMIT 1`;
      if (!existing.length) return c.json({ error: 'Задание не найдено' }, 404);
      const cur = existing[0];

      const user = c.get('user');
      const isAdmin = Boolean(c.get('isAdminSecret')) || user?.role === 'admin';
      if (!isAdmin && (!user || cur.created_by !== user.id)) {
        return c.json({ error: 'Нет доступа к этому заданию банка' }, 403);
      }

      const nextRawQuestion = body.question !== undefined ? body.question : cur.question;
      const nextRawTopic = body.topic !== undefined ? body.topic : cur.topic;
      const validated = validateAndNormalizeBankQuestion(nextRawQuestion, nextRawTopic);
      if (validated.error !== undefined) {
        return c.json({ error: validated.error }, 400);
      }

      const difficulty = body.difficulty !== undefined ? Number(body.difficulty) : Number(cur.difficulty ?? 2);
      if (!Number.isInteger(difficulty) || difficulty < 1 || difficulty > 5) {
        return c.json({ error: 'Сложность должна быть целым числом от 1 до 5' }, 400);
      }

      const rows = await sql`
        UPDATE question_bank
        SET topic = ${validated.topic},
            difficulty = ${difficulty},
            question = ${JSON.stringify(validated.question)}::jsonb,
            updated_at = now()
        WHERE id = ${id}
        RETURNING *
      `;

      return c.json({ item: formatBankItem(rows[0]) }, 200);
    })
    .openapi({ ...deleteBankItemRoute, middleware: staffOnly }, async (c) => {
      const { id } = c.req.valid('param');

      const existing = await sql`SELECT * FROM question_bank WHERE id = ${id} LIMIT 1`;
      if (!existing.length) return c.json({ error: 'Задание не найдено' }, 404);

      const user = c.get('user');
      const isAdmin = Boolean(c.get('isAdminSecret')) || user?.role === 'admin';
      if (!isAdmin && (!user || existing[0].created_by !== user.id)) {
        return c.json({ error: 'Нет доступа к этому заданию банка' }, 403);
      }

      await sql`DELETE FROM question_bank WHERE id = ${id}`;
      return c.json({ ok: true as const }, 200);
    });

  const _verifyBankContract: AssertSatisfies<ExtractHonoSchema<typeof bankRouter>, ExtractHonoSchema<BankRpcApp>> = true;
  void _verifyBankContract;

  app.route('/', bankRouter);

  // ---------------------------------------------------------------------------
  // Personal MCP Tokens (all signed-in roles via /api/me/mcp-tokens + compatible /api/teacher/mcp-tokens alias)
  // ---------------------------------------------------------------------------

  async function listMcpTokensHandler(c: AppContext) {
    const user = c.get('user');
    if (!user) {
      return c.json({ error: 'Войдите под учётной записью для просмотра личных MCP-токенов' }, 400);
    }

    const rows = await sql`
      SELECT id, label, last_used_at, created_at
      FROM mcp_tokens
      WHERE user_id = ${user.id}
      ORDER BY created_at DESC
      LIMIT 50
    `;
    return c.json({
      tokens: rows.map(formatMcpToken),
      role: user.role,
      endpoint: resolveMcpEndpoint(c),
    });
  }

  async function createMcpTokenHandler(c: AppContext) {
    const user = c.get('user');
    if (!user) {
      return c.json({ error: 'Войдите под учётной записью для создания личного MCP-токена' }, 400);
    }

    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    const label = typeof body.label === 'string' ? body.label.trim() : '';
    if (!label || label.length > 100) {
      return c.json({ error: 'Укажите название токена до 100 символов' }, 400);
    }

    const rawToken = randomBytes(32).toString('hex');
    const tokenHash = sha256Hex(rawToken);
    const id = randomUUID();

    const rows = await sql`
      INSERT INTO mcp_tokens (id, user_id, label, token_hash)
      VALUES (${id}, ${user.id}, ${label}, ${tokenHash})
      RETURNING id, label, last_used_at, created_at
    `;

    await writeAuditLog(sql, {
      actorId: user.id,
      action: 'mcp_token.create',
      entityType: 'mcp_token',
      entityId: id,
      meta: { label, role: user.role },
    });

    return c.json(
      {
        token: rawToken,
        item: formatMcpToken(rows[0]),
        role: user.role,
        endpoint: resolveMcpEndpoint(c),
      },
      201,
    );
  }

  async function deleteMcpTokenHandler(c: AppContext) {
    const user = c.get('user');
    if (!user) {
      return c.json({ error: 'Войдите под учётной записью для удаления личного MCP-токена' }, 400);
    }
    const id = (c.req.param('id') || c.req.query('id') || '').trim();
    if (!id) return c.json({ error: 'Токен не найден' }, 404);

    const rows = await sql`
      DELETE FROM mcp_tokens
      WHERE id = ${id} AND user_id = ${user.id}
      RETURNING id
    `;
    if (!rows.length) {
      return c.json({ error: 'Токен не найден' }, 404);
    }

    await writeAuditLog(sql, {
      actorId: user.id,
      action: 'mcp_token.delete',
      entityType: 'mcp_token',
      entityId: id,
    });

    return c.json({ ok: true });
  }

  // Universal endpoints for all signed-in roles (student, teacher, admin)
  app.get('/api/me/mcp-tokens', requireUser, listMcpTokensHandler);
  app.post('/api/me/mcp-tokens', requireUser, createMcpTokenHandler);
  app.delete('/api/me/mcp-tokens/:id', requireUser, deleteMcpTokenHandler);
  app.delete('/api/me/mcp-tokens', requireUser, deleteMcpTokenHandler);

  // Backward-compatible teacher/admin aliases
  app.get('/api/teacher/mcp-tokens', requireRole('teacher', 'admin'), listMcpTokensHandler);
  app.post('/api/teacher/mcp-tokens', requireRole('teacher', 'admin'), createMcpTokenHandler);
  app.delete('/api/teacher/mcp-tokens/:id', requireRole('teacher', 'admin'), deleteMcpTokenHandler);
  app.delete('/api/teacher/mcp-tokens', requireRole('teacher', 'admin'), deleteMcpTokenHandler);
}
