import { randomBytes, randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import { isQuestionGroup, validateHomework, type HomeworkQuestion } from '../../lib.ts';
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
import type { AppContext, AppDeps, AppEnv, DbRow, SqlClient } from '../types.ts';
import { writeAuditLog } from './auth.ts';

export type FormattedBankItem = QuestionBankItem;

export interface FormattedMcpToken {
  id: string;
  label: string;
  lastUsedAt: string | Date | null;
  createdAt: string | Date;
}

export interface QuestionBankQueryFilter {
  topic?: string;
  grade?: string | number;
  subject?: string;
  difficulty?: string | number;
  tag?: string;
  source?: string;
  verified?: string | boolean;
  q?: string;
  limit?: string | number;
  offset?: string | number;
  defaultLimit?: number;
  maxLimit?: number;
}

export interface QuestionBankQueryResult {
  items: QuestionBankItem[];
  total: number;
  limit: number;
  offset: number;
}

type ValidatedBankQuestionResult =
  | { error: string; question?: undefined; topic?: undefined }
  | { error?: undefined; question: HomeworkQuestion; topic: string };

type NormalizedBankMetaResult =
  | { error: string; meta?: undefined }
  | {
      error?: undefined;
      meta: {
        grade: number | null;
        subject: string;
        tags: string[];
        source: string;
        fingerprint: string | null;
        verified: boolean;
      };
    };

function parseTagsColumn(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
  }
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
      }
    } catch {
      return [];
    }
  }
  return [];
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function parseOptionalInt(raw: string | number | undefined): number | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'number') {
    return Number.isInteger(raw) ? raw : null;
  }
  const trimmed = raw.trim();
  if (!trimmed || !/^-?\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isSafeInteger(n) ? n : null;
}

function parseOptionalBool(raw: string | boolean | undefined): boolean | null {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === 'true' || trimmed === '1') return true;
  if (trimmed === 'false' || trimmed === '0') return false;
  return null;
}

function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: unknown; cause?: { code?: unknown } };
  return rec.code === '23505' || rec.cause?.code === '23505';
}

async function runParameterized<T extends DbRow = DbRow>(
  sql: SqlClient,
  text: string,
  values: unknown[],
): Promise<T[]> {
  if (typeof sql.query === 'function') {
    return sql.query<T>(text, values);
  }
  if (typeof sql.unsafe === 'function') {
    return sql.unsafe<T>(text, values);
  }
  throw new Error('SQL client does not support parameterized queries');
}

export function formatBankItem(row: DbRow): QuestionBankItem {
  const rawGrade = row.grade;
  const parsedGrade =
    rawGrade === null || rawGrade === undefined || rawGrade === '' ? null : Number(rawGrade);
  const grade =
    parsedGrade !== null && Number.isInteger(parsedGrade) && parsedGrade >= 5 && parsedGrade <= 11
      ? parsedGrade
      : null;
  const rawFingerprint = typeof row.fingerprint === 'string' ? row.fingerprint.trim() : '';

  return {
    id: String(row.id),
    topic: row.topic || '',
    difficulty: Number(row.difficulty ?? 2),
    grade,
    subject: typeof row.subject === 'string' ? row.subject : '',
    tags: parseTagsColumn(row.tags),
    source: typeof row.source === 'string' ? row.source : '',
    fingerprint: rawFingerprint ? rawFingerprint : null,
    verified: Boolean(row.verified),
    question: row.question as BankQuestion,
    createdBy: row.created_by || null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export async function queryQuestionBank(
  sql: SqlClient,
  filter: QuestionBankQueryFilter = {},
): Promise<QuestionBankQueryResult> {
  const defaultLimit = filter.defaultLimit ?? 100;
  const maxLimit = filter.maxLimit ?? 500;
  const rawLimit = parseOptionalInt(filter.limit);
  const rawOffset = parseOptionalInt(filter.offset);
  const limit = rawLimit !== null ? Math.min(Math.max(rawLimit, 1), maxLimit) : defaultLimit;
  const offset = rawOffset !== null ? Math.max(rawOffset, 0) : 0;

  const conditions: string[] = [];
  const params: unknown[] = [];

  const topicFilter = typeof filter.topic === 'string' ? filter.topic.trim() : '';
  if (topicFilter) {
    params.push(topicFilter);
    conditions.push(`LOWER(topic) = LOWER($${params.length})`);
  }

  const gradeFilter = parseOptionalInt(filter.grade);
  if (gradeFilter !== null) {
    params.push(gradeFilter);
    conditions.push(`grade = $${params.length}`);
  }

  const subjectFilter = typeof filter.subject === 'string' ? filter.subject.trim() : '';
  if (subjectFilter) {
    params.push(subjectFilter);
    conditions.push(`LOWER(subject) = LOWER($${params.length})`);
  }

  const difficultyFilter = parseOptionalInt(filter.difficulty);
  if (difficultyFilter !== null) {
    params.push(difficultyFilter);
    conditions.push(`difficulty = $${params.length}`);
  }

  const sourceFilter = typeof filter.source === 'string' ? filter.source.trim() : '';
  if (sourceFilter) {
    params.push(sourceFilter);
    conditions.push(`LOWER(source) = LOWER($${params.length})`);
  }

  const verifiedFilter = parseOptionalBool(filter.verified);
  if (verifiedFilter !== null) {
    params.push(verifiedFilter);
    conditions.push(`verified = $${params.length}`);
  }

  const tagFilter = typeof filter.tag === 'string' ? filter.tag.trim() : '';
  if (tagFilter) {
    params.push(tagFilter);
    conditions.push(
      `EXISTS (SELECT 1 FROM jsonb_array_elements_text(tags) AS t(val) WHERE LOWER(t.val) = LOWER($${params.length}))`,
    );
  }

  const queryFilter = typeof filter.q === 'string' ? filter.q.trim() : '';
  if (queryFilter) {
    params.push(`%${escapeLike(queryFilter)}%`);
    const p = `$${params.length}`;
    conditions.push(
      `(topic ILIKE ${p} ESCAPE '\\' OR subject ILIKE ${p} ESCAPE '\\' OR source ILIKE ${p} ESCAPE '\\' OR tags::text ILIKE ${p} ESCAPE '\\' OR question::text ILIKE ${p} ESCAPE '\\')`,
    );
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const countRows = await runParameterized<{ total: number | string }>(
    sql,
    `SELECT COUNT(*)::int AS total FROM question_bank ${whereClause}`,
    params,
  );
  const total = Number(countRows[0]?.total ?? 0);

  const pageParams = [...params, limit, offset];
  const rows = await runParameterized(
    sql,
    `SELECT * FROM question_bank ${whereClause} ORDER BY updated_at DESC, created_at DESC, id ASC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    pageParams,
  );

  return {
    items: rows.map(formatBankItem),
    total,
    limit,
    offset,
  };
}

function normalizeBankMetadata(
  input: {
    grade?: unknown;
    subject?: unknown;
    tags?: unknown;
    source?: unknown;
    fingerprint?: unknown;
    verified?: unknown;
  },
  fallback?: {
    grade?: unknown;
    subject?: unknown;
    tags?: unknown;
    source?: unknown;
    fingerprint?: unknown;
    verified?: unknown;
  },
): NormalizedBankMetaResult {
  const rawGrade = input.grade !== undefined ? input.grade : fallback?.grade;
  let grade: number | null = null;
  if (rawGrade !== undefined && rawGrade !== null && rawGrade !== '') {
    const n = Number(rawGrade);
    if (!Number.isInteger(n) || n < 5 || n > 11) {
      return { error: 'Класс должен быть целым числом от 5 до 11' };
    }
    grade = n;
  }

  const rawSubject = input.subject !== undefined ? input.subject : fallback?.subject;
  if (rawSubject !== undefined && typeof rawSubject !== 'string') {
    return { error: 'Предмет должен быть строкой до 80 символов' };
  }
  const subject = typeof rawSubject === 'string' ? rawSubject.trim() : '';
  if (subject.length > 80) {
    return { error: 'Предмет должен быть строкой до 80 символов' };
  }

  const rawTags = input.tags !== undefined ? input.tags : fallback?.tags;
  let tags: string[] = [];
  if (rawTags !== undefined) {
    const parsedList = Array.isArray(rawTags)
      ? rawTags
      : input.tags === undefined
        ? parseTagsColumn(rawTags)
        : null;
    if (!Array.isArray(parsedList)) {
      return { error: 'Теги должны быть массивом строк' };
    }
    const seen = new Set<string>();
    const cleanTags: string[] = [];
    for (const item of parsedList) {
      if (typeof item !== 'string') {
        return { error: 'Тег должен быть строкой до 40 символов' };
      }
      const trimmed = item.trim();
      if (!trimmed) continue;
      if (trimmed.length > 40) {
        return { error: 'Тег должен быть строкой до 40 символов' };
      }
      const key = trimmed.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        cleanTags.push(trimmed);
      }
    }
    if (cleanTags.length > 20) {
      return { error: 'Можно указать не более 20 тегов' };
    }
    tags = cleanTags;
  }

  const rawSource = input.source !== undefined ? input.source : fallback?.source;
  if (rawSource !== undefined && typeof rawSource !== 'string') {
    return { error: 'Источник должен быть строкой до 60 символов' };
  }
  const source = typeof rawSource === 'string' ? rawSource.trim() : '';
  if (source.length > 60) {
    return { error: 'Источник должен быть строкой до 60 символов' };
  }

  const rawFingerprint = input.fingerprint !== undefined ? input.fingerprint : fallback?.fingerprint;
  let fingerprint: string | null = null;
  if (rawFingerprint !== undefined && rawFingerprint !== null) {
    if (typeof rawFingerprint !== 'string') {
      return { error: 'Отпечаток задания должен быть строкой до 80 символов' };
    }
    const trimmed = rawFingerprint.trim();
    if (trimmed.length > 80) {
      return { error: 'Отпечаток задания должен быть строкой до 80 символов' };
    }
    fingerprint = trimmed ? trimmed : null;
  }

  const rawVerified = input.verified !== undefined ? input.verified : fallback?.verified;
  const verified = Boolean(rawVerified);

  return {
    meta: { grade, subject, tags, source, fingerprint, verified },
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

  const baseId = typeof qRec.id === 'string' && qRec.id.trim() ? qRec.id.trim() : 'q1';

  let candidate: HomeworkQuestion;
  if (isQuestionGroup(qRec)) {
    const rawSubs = Array.isArray(qRec.subquestions) ? qRec.subquestions : [];
    const normalizedSubs = rawSubs.map((sub, idx) => {
      if (!sub || typeof sub !== 'object' || Array.isArray(sub)) return sub;
      const subRec = sub as unknown as Record<string, unknown>;
      return {
        ...subRec,
        id:
          typeof subRec.id === 'string' && subRec.id.trim()
            ? subRec.id.trim()
            : `${baseId}-${idx + 1}`,
      };
    });
    candidate = {
      ...qRec,
      id: baseId,
      type: 'group',
      ...(normalizedTopic ? { topic: normalizedTopic } : {}),
      subquestions: normalizedSubs,
    } as HomeworkQuestion;
  } else {
    candidate = {
      ...qRec,
      id: baseId,
      ...(normalizedTopic ? { topic: normalizedTopic } : {}),
    } as HomeworkQuestion;
  }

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
      const result = await queryQuestionBank(sql, {
        topic: query.topic,
        grade: query.grade,
        subject: query.subject,
        difficulty: query.difficulty,
        tag: query.tag,
        source: query.source,
        verified: query.verified,
        q: query.q,
        limit: query.limit,
        offset: query.offset,
        defaultLimit: 100,
        maxLimit: 500,
      });

      return c.json(result, 200);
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

      const metaRes = normalizeBankMetadata(body);
      if (metaRes.error !== undefined) {
        return c.json({ error: metaRes.error }, 400);
      }
      const { grade, subject, tags, source, fingerprint, verified } = metaRes.meta;

      const id = randomUUID();
      const createdBy = c.get('user')?.id || null;
      let rows: DbRow[];
      try {
        rows = await sql`
          INSERT INTO question_bank (
            id, topic, difficulty, grade, subject, tags, source, fingerprint, verified, question, created_by
          )
          VALUES (
            ${id},
            ${validated.topic},
            ${difficulty},
            ${grade},
            ${subject},
            ${JSON.stringify(tags)}::jsonb,
            ${source},
            ${fingerprint},
            ${verified},
            ${JSON.stringify(validated.question)}::jsonb,
            ${createdBy}
          )
          RETURNING *
        `;
      } catch (err) {
        if (isUniqueViolation(err)) {
          return c.json({ error: 'Задание с таким отпечатком уже существует в банке' }, 409);
        }
        throw err;
      }

      await writeAuditLog(sql, {
        actorId: createdBy,
        action: 'bank.create',
        entityType: 'question_bank',
        entityId: id,
        meta: {
          topic: validated.topic,
          difficulty,
          grade,
          subject,
          source,
          verified,
          type: validated.question.type || 'group',
        },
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

      const metaRes = normalizeBankMetadata(body, cur);
      if (metaRes.error !== undefined) {
        return c.json({ error: metaRes.error }, 400);
      }
      const { grade, subject, tags, source, fingerprint, verified } = metaRes.meta;

      let rows: DbRow[];
      try {
        rows = await sql`
          UPDATE question_bank
          SET topic = ${validated.topic},
              difficulty = ${difficulty},
              grade = ${grade},
              subject = ${subject},
              tags = ${JSON.stringify(tags)}::jsonb,
              source = ${source},
              fingerprint = ${fingerprint},
              verified = ${verified},
              question = ${JSON.stringify(validated.question)}::jsonb,
              updated_at = now()
          WHERE id = ${id}
          RETURNING *
        `;
      } catch (err) {
        if (isUniqueViolation(err)) {
          return c.json({ error: 'Задание с таким отпечатком уже существует в банке' }, 409);
        }
        throw err;
      }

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
