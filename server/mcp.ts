import { createHash, timingSafeEqual } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { registerAdminMcpTools } from './mcp-tools-admin.ts';
import { registerChatMcpTools } from './mcp-tools-chat.ts';
import { registerCoreMcpTools } from './mcp-tools-core.ts';
import { registerOcrMcpTools } from './mcp-tools-ocr.ts';
import { registerPlatformMcpTools } from './mcp-tools-platform.ts';
import { registerMcpPrompts, registerMcpResources } from './mcp-prompts.ts';
import { registerReviewMcpTools } from './mcp-tools-review.ts';
import { registerStudentMcpTools } from './mcp-tools-student.ts';
import type { AuthRole, JobQueue, McpActor, SqlClient, StorageProvider } from './types.ts';

const MAX_BODY = 24 * 1024 * 1024;

const MCP_CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version',
  'Access-Control-Expose-Headers': 'WWW-Authenticate, Mcp-Session-Id',
};

export interface McpToolContext {
  sql: SqlClient;
  key?: string;
  storage: StorageProvider | null;
  jobs?: JobQueue | null;
  actorRole: AuthRole;
  isAdminActor: boolean;
  actorUserId: string | null;
  canAccessStudentMcp: (studentId: string | null | undefined) => Promise<boolean>;
  iso: (value: unknown) => string;
  okResult: (text: string, structuredContent?: Record<string, unknown>) => CallToolResult;
  errResult: (text: string) => CallToolResult;
  annotations: {
    read: ToolAnnotations;
    write: ToolAnnotations;
    del: ToolAnnotations;
  };
}

export interface CreateMcpServerOptions {
  sql: SqlClient;
  key?: string;
  storage?: StorageProvider | null;
  jobs?: JobQueue | null;
  mcpActor?: McpActor;
}

export interface HandleMcpWebRequestOptions {
  request: Request;
  sql: SqlClient;
  key?: string;
  storage?: StorageProvider | null;
  jobs?: JobQueue | null;
  appUrl?: string;
}

function resolveMcpOrigin(request: Request, appUrl: string | undefined): string {
  const raw = appUrl !== undefined ? appUrl : process.env.APP_URL;
  const clean = String(raw || '').trim().replace(/\/+$/, '');
  if (clean) return clean;
  const forwardedProto = (request.headers.get('x-forwarded-proto') || '').split(',')[0].trim();
  const forwardedHost = (
    request.headers.get('x-forwarded-host') ||
    request.headers.get('host') ||
    ''
  ).split(',')[0].trim();
  if (forwardedHost) {
    const proto = forwardedProto || (request.url.startsWith('https://') ? 'https' : 'http');
    return `${proto}://${forwardedHost}`.replace(/\/+$/, '');
  }
  return new URL(request.url, 'http://localhost').origin;
}

function withMcpCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(MCP_CORS_HEADERS)) {
    headers.set(name, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

const annotationsRead: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const annotationsWrite: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const annotationsDelete: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

function iso(value: unknown): string {
  const date = value instanceof Date ? value : new Date(value as string | number);
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}

function safeEqual(given: unknown, secret: unknown): boolean {
  if (typeof given !== 'string' || !given) return false;
  if (typeof secret !== 'string' || secret.length < 32) return false;
  return timingSafeEqual(
    createHash('sha256').update(given).digest(),
    createHash('sha256').update(secret).digest(),
  );
}

export function createMcpServer({
  sql,
  key,
  storage = null,
  jobs = null,
  mcpActor = { isTutorSecret: true, role: 'admin', userId: null },
}: CreateMcpServerOptions): McpServer {
  const actorRole: AuthRole = mcpActor?.isTutorSecret ? 'admin' : mcpActor?.role || 'student';
  const isStudentActor = actorRole === 'student';
  const isAdminActor = !isStudentActor && Boolean(mcpActor?.isTutorSecret || actorRole === 'admin');
  const actorUserId = mcpActor?.userId || null;

  async function canAccessStudentMcp(studentId: string | null | undefined): Promise<boolean> {
    if (isAdminActor) return true;
    if (isStudentActor) return Boolean(actorUserId && studentId && actorUserId === studentId);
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
      instructions: isStudentActor
        ? 'Личный кабинет ученика по математике: учебный план, назначенные задания без правильных ответов до проверки, история отправленных работ, освоение тем, уроки и личные заметки к урокам.'
        : 'Домашние работы, ответы учеников и уроки учебника по математике. Начните со списка работ или уроков, чтобы увидеть существующие темы и материалы.',
    },
  );

  const ctx: McpToolContext = {
    sql,
    key,
    storage,
    jobs,
    actorRole,
    isAdminActor,
    actorUserId,
    canAccessStudentMcp,
    iso,
    okResult: (text, structuredContent) => ({
      content: [{ type: 'text', text }],
      ...(structuredContent !== undefined ? { structuredContent } : {}),
    }),
    errResult: (text) => ({ content: [{ type: 'text', text }], isError: true }),
    annotations: { read: annotationsRead, write: annotationsWrite, del: annotationsDelete },
  };

  if (isStudentActor) {
    if (actorUserId) {
      registerStudentMcpTools(server, ctx);
      registerChatMcpTools(server, ctx);
      registerMcpResources(server);
      registerMcpPrompts(server, 'student');
    }
  } else {
    registerCoreMcpTools(server, ctx);
    registerPlatformMcpTools(server, ctx);
    registerChatMcpTools(server, ctx);
    registerReviewMcpTools(server, ctx);
    registerOcrMcpTools(server, ctx);
    registerAdminMcpTools(server, ctx);
    registerMcpResources(server);
    registerMcpPrompts(server, 'staff');
  }

  return server;
}

async function authorizeMcpToken({
  token,
  sql,
  key,
}: {
  token: string;
  sql: SqlClient;
  key?: string;
}): Promise<McpActor | null> {
  if (!token) return null;
  if (safeEqual(token, key)) {
    return { isTutorSecret: true, role: 'admin', userId: null };
  }
  if (token.length >= 16) {
    const tokenHash = createHash('sha256').update(token).digest('hex');
    try {
      const rows = await sql<{
        id: string;
        user_id: string;
        role: AuthRole;
        needs_touch: boolean;
      }>`
        SELECT mt.id,
               u.id AS user_id,
               u.role,
               (mt.last_used_at IS NULL OR mt.last_used_at < now() - interval '5 minutes') AS needs_touch
        FROM mcp_tokens mt
        JOIN users u ON u.id = mt.user_id
        WHERE mt.token_hash = ${tokenHash}
          AND u.active = true
          AND u.role IN ('student', 'teacher', 'admin')
        LIMIT 1
      `;
      if (rows.length) {
        if (rows[0].needs_touch) {
          await sql`
            UPDATE mcp_tokens
            SET last_used_at = now()
            WHERE id = ${rows[0].id}
              AND (last_used_at IS NULL OR last_used_at < now() - interval '5 minutes')
          `;
        }
        return {
          isTutorSecret: false,
          userId: rows[0].user_id,
          role: rows[0].role,
        };
      }
    } catch {
      // mcp_tokens table may not exist on unmigrated DB
    }

    try {
      const oauthRows = await sql<{
        id: string;
        user_id: string;
        role: AuthRole;
        needs_touch: boolean;
      }>`
        SELECT ot.id,
               u.id AS user_id,
               u.role,
               (ot.last_used_at IS NULL OR ot.last_used_at < now() - interval '5 minutes') AS needs_touch
        FROM oauth_tokens ot
        JOIN users u ON u.id = ot.user_id
        WHERE ot.access_token_hash = ${tokenHash}
          AND ot.revoked_at IS NULL
          AND ot.expires_at > now()
          AND u.active = true
          AND u.role IN ('student', 'teacher', 'admin')
        LIMIT 1
      `;
      if (oauthRows.length) {
        if (oauthRows[0].needs_touch) {
          await sql`
            UPDATE oauth_tokens
            SET last_used_at = now()
            WHERE id = ${oauthRows[0].id}
              AND (last_used_at IS NULL OR last_used_at < now() - interval '5 minutes')
          `;
        }
        return {
          isTutorSecret: false,
          userId: oauthRows[0].user_id,
          role: oauthRows[0].role,
        };
      }
    } catch {
      // oauth_tokens table may not exist on unmigrated DB
    }
  }
  return null;
}

type BoundedWebRequestResult =
  | { tooLarge: true; request?: undefined }
  | { tooLarge?: false; request: Request };

async function readBoundedWebRequest(request: Request): Promise<BoundedWebRequestResult> {
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY) {
    return { tooLarge: true };
  }
  if (request.method === 'GET' || request.method === 'HEAD' || !request.body) {
    return { request };
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY) {
      await reader.cancel().catch(() => {});
      return { tooLarge: true };
    }
    chunks.push(value);
  }
  const body = Buffer.concat(chunks.map((c) => Buffer.from(c)));
  const rebuilt = new Request(request.url, {
    method: request.method,
    headers: request.headers,
    body,
  });
  return { request: rebuilt };
}

export async function handleMcpWebRequest({
  request,
  sql,
  key,
  storage = null,
  jobs = null,
  appUrl = undefined,
}: HandleMcpWebRequestOptions): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        ...MCP_CORS_HEADERS,
        'Access-Control-Max-Age': '600',
      },
    });
  }

  const url = new URL(request.url, 'http://local');
  const fromQuery = url.searchParams.get('key');
  const authHeader = request.headers.get('authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  const token = fromQuery || (match ? match[1].trim() : '');

  const mcpActor = await authorizeMcpToken({ token, sql, key });
  if (!mcpActor) {
    const origin = resolveMcpOrigin(request, appUrl);
    return new Response(JSON.stringify({ error: 'Нет доступа' }), {
      status: 401,
      headers: {
        ...MCP_CORS_HEADERS,
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'WWW-Authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/api/mcp", scope="mcp"`,
      },
    });
  }

  const bounded = await readBoundedWebRequest(request);
  if (bounded.tooLarge) {
    return new Response(JSON.stringify({ error: 'Слишком большое тело запроса' }), {
      status: 413,
      headers: {
        ...MCP_CORS_HEADERS,
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }

  let server: McpServer | null = null;
  let transport: WebStandardStreamableHTTPServerTransport | null = null;
  try {
    server = createMcpServer({ sql, key, storage, jobs, mcpActor });
    transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    const response = await transport.handleRequest(bounded.request);
    return withMcpCors(response);
  } catch (error) {
    console.error('[mcp]', error);
    return new Response(JSON.stringify({ error: 'Ошибка сервера' }), {
      status: 500,
      headers: {
        ...MCP_CORS_HEADERS,
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  } finally {
    await transport?.close?.().catch(() => {});
    await server?.close?.().catch(() => {});
  }
}
