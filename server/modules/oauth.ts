import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AppContext, AppDeps, AppEnv, AppMiddleware, AuthRole } from '../types.ts';
import { randomToken, sha256Hex } from '../shared/crypto.ts';
import { readJsonBody, runInTx } from '../shared/http.ts';
import { rateLimit } from '../shared/rate-limit.ts';
import { writeAuditLog } from './auth.ts';

const AUTH_CODE_TTL_MS = 5 * 60 * 1000;
const ACCESS_TOKEN_TTL_SEC = 30 * 24 * 60 * 60; // 30 days
const REFRESH_TOKEN_TTL_SEC = 90 * 24 * 60 * 60; // 90 days

const ALLOWED_AUTH_METHODS: ReadonlySet<string> = new Set([
  'none',
  'client_secret_post',
  'client_secret_basic',
]);
const ALLOWED_GRANT_TYPES: ReadonlySet<string> = new Set(['authorization_code', 'refresh_token']);
const PKCE_CHALLENGE_RE = /^[A-Za-z0-9_-]{43,128}$/;
const PKCE_VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;

const OAUTH_CORS_HEADERS: Readonly<Record<string, string>> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept',
  'Access-Control-Max-Age': '600',
};

const PERMISSIONS_BY_ROLE: Record<AuthRole, readonly string[]> = {
  student: [
    'Просмотр учебного плана и назначенных заданий без правильных ответов до проверки',
    'Просмотр истории отправленных работ, комментариев преподавателя и освоения тем',
    'Чтение уроков учебника и работа с личными заметками к урокам',
  ],
  teacher: [
    'Просмотр и создание домашних заданий, уроков и задач из банка вопросов',
    'Просмотр работ, учебного плана и прогресса привязанных учеников',
    'Проверка отправленных решений и назначение новых заданий ученикам',
  ],
  admin: [
    'Полный доступ к домашним заданиям, урокам и банку вопросов',
    'Просмотр работ, учебного плана и прогресса всех учеников',
    'Проверка решений и управление назначениями от имени администратора',
  ],
};

export interface RequestOriginContext {
  req: {
    url: string;
    header(name: string): string | undefined;
  };
}

type ClientAuthResult =
  | {
      error: string;
      description?: string;
      usedBasic?: boolean;
      clientId?: undefined;
      clientSecret?: undefined;
    }
  | {
      error?: undefined;
      clientId: string;
      clientSecret: string;
      usedBasic: boolean;
    };

class RefreshRollbackError extends Error {
  oauthCode: string;
  description: string;

  constructor(oauthCode: string, description: string) {
    super(description);
    this.oauthCode = oauthCode;
    this.description = description;
  }
}

function applyCors(c: AppContext): void {
  for (const [name, value] of Object.entries(OAUTH_CORS_HEADERS)) {
    c.header(name, value);
  }
}

const corsMiddleware: AppMiddleware = (c, next) => {
  applyCors(c);
  return next();
};

function handlePreflight(c: AppContext): Response {
  applyCors(c);
  return c.body(null, 204);
}

export function resolveOrigin(c: RequestOriginContext, appUrl?: string): string {
  const raw = appUrl !== undefined ? appUrl : process.env.APP_URL;
  const clean = String(raw || '').trim().replace(/\/+$/, '');
  if (clean) return clean;

  const forwardedProto = (c.req.header('x-forwarded-proto') || '').split(',')[0].trim();
  const forwardedHost = (c.req.header('x-forwarded-host') || c.req.header('host') || '').split(',')[0].trim();
  if (forwardedHost) {
    const proto = forwardedProto || (c.req.url.startsWith('https://') ? 'https' : 'http');
    return `${proto}://${forwardedHost}`.replace(/\/+$/, '');
  }
  return new URL(c.req.url).origin;
}

function normalizeResource(value: unknown): string {
  return String(value || '').trim().replace(/\/+$/, '');
}

function isValidResource(resource: unknown, origin: string): boolean {
  const clean = normalizeResource(resource);
  if (!clean) return true;
  if (clean.length > 2048) return false;
  let resourceUrl: URL;
  let originUrl: URL;
  try {
    resourceUrl = new URL(clean);
    originUrl = new URL(origin);
  } catch {
    return false;
  }
  if (resourceUrl.origin !== originUrl.origin) return false;
  const cleanOrigin = origin.replace(/\/+$/, '');
  return (
    clean === cleanOrigin ||
    clean === `${cleanOrigin}/api/mcp` ||
    clean.startsWith(`${cleanOrigin}/`)
  );
}

function isLoopbackHostname(hostname: unknown): boolean {
  const clean = String(hostname || '').toLowerCase();
  return clean === 'localhost' || clean === '127.0.0.1' || clean === '::1' || clean === '[::1]';
}

function validateRedirectUri(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.hash) return null;
  if (parsed.protocol === 'https:') {
    return parsed.hostname ? trimmed : null;
  }
  if (parsed.protocol === 'http:' && isLoopbackHostname(parsed.hostname)) {
    return trimmed;
  }
  return null;
}

function parseJsonArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function normalizeScope(raw: unknown): string | null {
  if (typeof raw !== 'string') return 'mcp';
  const cleaned = raw.trim().replace(/\s+/g, ' ');
  if (!cleaned) return 'mcp';
  if (cleaned.length > 200) return null;
  return cleaned;
}

function timingSafeStringEqual(a: unknown, b: unknown): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return timingSafeEqual(bufA, bufB);
}

function verifyPkceS256(codeVerifier: unknown, codeChallenge: unknown): boolean {
  if (typeof codeVerifier !== 'string' || !PKCE_VERIFIER_RE.test(codeVerifier)) return false;
  if (typeof codeChallenge !== 'string' || !PKCE_CHALLENGE_RE.test(codeChallenge)) return false;
  const computed = createHash('sha256').update(codeVerifier, 'utf8').digest('base64url');
  return timingSafeStringEqual(computed, codeChallenge);
}

async function readOAuthBody(c: AppContext): Promise<Record<string, unknown> | null> {
  const contentType = (c.req.header('content-type') || '').toLowerCase();
  if (contentType.includes('application/json')) {
    return readJsonBody<Record<string, unknown>>(c);
  }
  if (contentType.includes('application/x-www-form-urlencoded')) {
    try {
      const text = await c.req.text();
      const params = new URLSearchParams(text);
      const out: Record<string, string> = {};
      for (const [k, v] of params.entries()) {
        out[k] = v;
      }
      return out;
    } catch {
      return null;
    }
  }
  try {
    const text = (await c.req.text()).trim();
    if (!text) return {};
    if (text.startsWith('{')) {
      const parsed: unknown = JSON.parse(text);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    }
    const params = new URLSearchParams(text);
    const out: Record<string, string> = {};
    for (const [k, v] of params.entries()) {
      out[k] = v;
    }
    return out;
  } catch {
    return null;
  }
}

function decodeFormComponent(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, ' '));
  } catch {
    return value;
  }
}

function extractClientAuth(c: AppContext, body: Record<string, unknown>): ClientAuthResult {
  const authHeader = c.req.header('authorization') || '';
  const basicMatch = /^Basic\s+(.+)$/i.exec(authHeader.trim());
  let basicClientId = '';
  let basicClientSecret = '';
  let usedBasic = false;

  if (basicMatch) {
    usedBasic = true;
    try {
      const decoded = Buffer.from(basicMatch[1].trim(), 'base64').toString('utf8');
      const sep = decoded.indexOf(':');
      if (sep === -1) return { error: 'invalid_client', usedBasic: true };
      basicClientId = decodeFormComponent(decoded.slice(0, sep));
      basicClientSecret = decodeFormComponent(decoded.slice(sep + 1));
    } catch {
      return { error: 'invalid_client', usedBasic: true };
    }
  }

  const bodyClientId = typeof body?.client_id === 'string' ? body.client_id.trim() : '';
  const bodyClientSecret = typeof body?.client_secret === 'string' ? body.client_secret : '';

  if (usedBasic && bodyClientId && bodyClientId !== basicClientId) {
    return { error: 'invalid_request', description: 'Conflicting client_id in header and body' };
  }

  return {
    clientId: basicClientId || bodyClientId,
    clientSecret: usedBasic ? basicClientSecret : bodyClientSecret,
    usedBasic,
  };
}

function oauthError(
  c: AppContext,
  status: ContentfulStatusCode,
  error: string,
  description: string,
  extraHeaders: Record<string, string> = {},
): Response {
  applyCors(c);
  c.header('Cache-Control', 'no-store');
  c.header('Pragma', 'no-cache');
  for (const [name, value] of Object.entries(extraHeaders)) {
    c.header(name, value);
  }
  return c.json({ error, error_description: description }, status);
}

export function registerOAuthRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, auth, appUrl } = deps;
  const { requireUser } = auth;

  const registerLimiter = rateLimit({
    windowMs: 10 * 60_000,
    max: 20,
    message: 'Слишком много запросов регистрации OAuth-клиентов. Попробуйте позже.',
  });
  const tokenLimiter = rateLimit({
    windowMs: 5 * 60_000,
    max: 60,
    message: 'Слишком много запросов к токен-эндпоинту OAuth. Попробуйте позже.',
  });

  // RFC 9728 Protected Resource Metadata
  const protectedResourceHandler = (c: AppContext) => {
    const origin = resolveOrigin(c, appUrl);
    applyCors(c);
    c.header('Cache-Control', 'public, max-age=300');
    return c.json({
      resource: `${origin}/api/mcp`,
      authorization_servers: [origin],
      bearer_methods_supported: ['header'],
      scopes_supported: ['mcp'],
    });
  };

  app.options('/.well-known/oauth-protected-resource', handlePreflight);
  app.get('/.well-known/oauth-protected-resource', protectedResourceHandler);
  app.options('/.well-known/oauth-protected-resource/api/mcp', handlePreflight);
  app.get('/.well-known/oauth-protected-resource/api/mcp', protectedResourceHandler);

  // RFC 8414 Authorization Server Metadata (+ OIDC discovery alias)
  const authServerMetadataHandler = (c: AppContext) => {
    const origin = resolveOrigin(c, appUrl);
    applyCors(c);
    c.header('Cache-Control', 'public, max-age=300');
    return c.json({
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/api/oauth/token`,
      registration_endpoint: `${origin}/api/oauth/register`,
      revocation_endpoint: `${origin}/api/oauth/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
      code_challenge_methods_supported: ['S256'],
      scopes_supported: ['mcp'],
    });
  };

  app.options('/.well-known/oauth-authorization-server', handlePreflight);
  app.get('/.well-known/oauth-authorization-server', authServerMetadataHandler);
  app.options('/.well-known/openid-configuration', handlePreflight);
  app.get('/.well-known/openid-configuration', authServerMetadataHandler);

  // RFC 7591 Dynamic Client Registration
  app.options('/api/oauth/register', handlePreflight);
  app.post('/api/oauth/register', corsMiddleware, registerLimiter, async (c) => {
    const body = await readJsonBody(c);
    if (!body) {
      return oauthError(c, 400, 'invalid_client_metadata', 'Expected JSON request body');
    }

    if (!Array.isArray(body.redirect_uris) || body.redirect_uris.length < 1 || body.redirect_uris.length > 10) {
      return oauthError(c, 400, 'invalid_redirect_uri', 'redirect_uris must contain between 1 and 10 valid URIs');
    }

    const validatedUris: string[] = [];
    const seen = new Set<string>();
    for (const rawUri of body.redirect_uris) {
      const valid = validateRedirectUri(rawUri);
      if (!valid) {
        return oauthError(
          c,
          400,
          'invalid_redirect_uri',
          'Each redirect_uri must use https:// or loopback http:// (localhost, 127.0.0.1, [::1]) without fragments',
        );
      }
      if (!seen.has(valid)) {
        seen.add(valid);
        validatedUris.push(valid);
      }
    }

    const authMethod =
      body.token_endpoint_auth_method === undefined
        ? 'none'
        : String(body.token_endpoint_auth_method || '').trim();
    if (!ALLOWED_AUTH_METHODS.has(authMethod)) {
      return oauthError(c, 400, 'invalid_client_metadata', 'Unsupported token_endpoint_auth_method');
    }

    let grantTypes = ['authorization_code', 'refresh_token'];
    if (body.grant_types !== undefined) {
      if (!Array.isArray(body.grant_types) || body.grant_types.length === 0) {
        return oauthError(c, 400, 'invalid_client_metadata', 'grant_types must be a non-empty array');
      }
      const uniqueGrants = [...new Set(body.grant_types.map((g: unknown) => String(g || '').trim()))];
      if (!uniqueGrants.every((g) => ALLOWED_GRANT_TYPES.has(g)) || !uniqueGrants.includes('authorization_code')) {
        return oauthError(c, 400, 'invalid_client_metadata', 'Unsupported grant_types');
      }
      grantTypes = uniqueGrants;
    }

    let responseTypes = ['code'];
    if (body.response_types !== undefined) {
      if (!Array.isArray(body.response_types) || body.response_types.length === 0) {
        return oauthError(c, 400, 'invalid_client_metadata', 'response_types must be a non-empty array');
      }
      const uniqueResponses = [...new Set(body.response_types.map((r: unknown) => String(r || '').trim()))];
      if (uniqueResponses.some((r) => r !== 'code')) {
        return oauthError(c, 400, 'invalid_client_metadata', 'Only response_type "code" is supported');
      }
      responseTypes = uniqueResponses;
    }

    const scope = normalizeScope(body.scope);
    if (scope === null) {
      return oauthError(c, 400, 'invalid_client_metadata', 'Invalid scope');
    }

    const rawName = typeof body.client_name === 'string' ? body.client_name.trim() : '';
    const fallbackName = new URL(validatedUris[0]).hostname || 'MCP-клиент';
    const clientName = (rawName || fallbackName).slice(0, 120);

    const clientId = `am_cli_${randomToken(18)}`;
    const issueSecret = authMethod !== 'none';
    const clientSecret = issueSecret ? `am_sec_${randomToken(32)}` : null;
    const clientSecretHash = clientSecret ? sha256Hex(clientSecret) : null;
    const issuedAt = Math.floor(Date.now() / 1000);

    await sql`
      INSERT INTO oauth_clients (
        client_id,
        client_secret_hash,
        client_name,
        redirect_uris,
        grant_types,
        response_types,
        token_endpoint_auth_method,
        scope
      )
      VALUES (
        ${clientId},
        ${clientSecretHash},
        ${clientName},
        ${JSON.stringify(validatedUris)}::jsonb,
        ${JSON.stringify(grantTypes)}::jsonb,
        ${JSON.stringify(responseTypes)}::jsonb,
        ${authMethod},
        ${scope}
      )
    `;

    applyCors(c);
    c.header('Cache-Control', 'no-store');
    c.header('Pragma', 'no-cache');
    return c.json(
      {
        client_id: clientId,
        ...(clientSecret ? { client_secret: clientSecret, client_secret_expires_at: 0 } : {}),
        client_id_issued_at: issuedAt,
        client_name: clientName,
        redirect_uris: validatedUris,
        grant_types: grantTypes,
        response_types: responseTypes,
        token_endpoint_auth_method: authMethod,
        scope,
      },
      201,
    );
  });

  // Authorization info for the consent UI (signed-in user required)
  app.get('/api/oauth/authorize-info', requireUser, async (c) => {
    const user = c.get('user')!;
    const origin = resolveOrigin(c, appUrl);

    const clientId = (c.req.query('client_id') || '').trim();
    const redirectUri = (c.req.query('redirect_uri') || '').trim();
    const responseType = (c.req.query('response_type') || '').trim();
    const codeChallenge = (c.req.query('code_challenge') || '').trim();
    const codeChallengeMethod = (c.req.query('code_challenge_method') || '').trim();
    const rawScope = c.req.query('scope');
    const rawResource = (c.req.query('resource') || '').trim();

    if (!clientId || !redirectUri) {
      return c.json({ error: 'В запросе авторизации не хватает параметров client_id или redirect_uri.' }, 400);
    }

    const clients = await sql`
      SELECT client_id, client_name, redirect_uris, scope
      FROM oauth_clients
      WHERE client_id = ${clientId}
      LIMIT 1
    `;
    if (!clients.length) {
      return c.json({ error: 'Приложение не зарегистрировано. Повторите подключение из клиента.' }, 400);
    }

    const client = clients[0];
    const registeredUris = parseJsonArray(client.redirect_uris);
    if (!registeredUris.includes(redirectUri)) {
      return c.json({ error: 'Адрес перенаправления не совпадает с зарегистрированным.' }, 400);
    }

    if (responseType !== 'code') {
      return c.json({ error: 'Поддерживается только response_type=code.' }, 400);
    }

    if (!PKCE_CHALLENGE_RE.test(codeChallenge) || codeChallengeMethod !== 'S256') {
      return c.json({ error: 'Требуется корректный параметр PKCE code_challenge с методом S256.' }, 400);
    }

    if (rawResource && !isValidResource(rawResource, origin)) {
      return c.json({ error: 'Запрошенный ресурс (resource) не относится к этому серверу.' }, 400);
    }

    const scope = normalizeScope(rawScope ?? client.scope);
    if (scope === null) {
      return c.json({ error: 'Некорректное значение scope.' }, 400);
    }

    const redirectHost = new URL(redirectUri).host;
    const permissions = PERMISSIONS_BY_ROLE[user.role] || PERMISSIONS_BY_ROLE.student;

    return c.json({
      client: {
        clientId: client.client_id,
        clientName: client.client_name,
        redirectHost,
      },
      scope,
      resource: normalizeResource(rawResource),
      user: {
        id: user.id,
        fullName: user.full_name,
        email: user.email,
        role: user.role,
      },
      permissions,
    });
  });

  // Authorization decision from the consent UI (signed-in user required)
  app.post('/api/oauth/authorize', requireUser, async (c) => {
    const user = c.get('user')!;
    const origin = resolveOrigin(c, appUrl);
    const body = await readJsonBody(c);
    if (!body) {
      return c.json({ error: 'Некорректное тело запроса.' }, 400);
    }

    const decision = typeof body.decision === 'string' ? body.decision.trim() : '';
    const clientId = typeof body.client_id === 'string' ? body.client_id.trim() : '';
    const redirectUri = typeof body.redirect_uri === 'string' ? body.redirect_uri.trim() : '';
    const state = typeof body.state === 'string' ? body.state : '';
    const codeChallenge = typeof body.code_challenge === 'string' ? body.code_challenge.trim() : '';
    const codeChallengeMethod =
      typeof body.code_challenge_method === 'string' ? body.code_challenge_method.trim() : '';
    const rawScope = typeof body.scope === 'string' ? body.scope : undefined;
    const rawResource = typeof body.resource === 'string' ? body.resource.trim() : '';

    if (decision !== 'approve' && decision !== 'deny') {
      return c.json({ error: 'Некорректное решение decision.' }, 400);
    }

    if (!clientId || !redirectUri) {
      return c.json({ error: 'Отсутствуют client_id или redirect_uri.' }, 400);
    }

    const clients = await sql`
      SELECT client_id, client_name, redirect_uris, scope
      FROM oauth_clients
      WHERE client_id = ${clientId}
      LIMIT 1
    `;
    if (!clients.length) {
      return c.json({ error: 'Приложение не зарегистрировано.' }, 400);
    }

    const client = clients[0];
    const registeredUris = parseJsonArray(client.redirect_uris);
    if (!registeredUris.includes(redirectUri)) {
      return c.json({ error: 'Адрес перенаправления не совпадает с зарегистрированным.' }, 400);
    }

    const target = new URL(redirectUri);

    if (decision === 'deny') {
      target.searchParams.set('error', 'access_denied');
      target.searchParams.set('error_description', 'User denied the authorization request');
      if (state) target.searchParams.set('state', state);
      return c.json({ redirectUrl: target.toString() });
    }

    if (!PKCE_CHALLENGE_RE.test(codeChallenge) || codeChallengeMethod !== 'S256') {
      return c.json({ error: 'Требуется корректный параметр PKCE code_challenge с методом S256.' }, 400);
    }

    if (rawResource && !isValidResource(rawResource, origin)) {
      return c.json({ error: 'Запрошенный ресурс (resource) не относится к этому серверу.' }, 400);
    }

    const scope = normalizeScope(rawScope ?? client.scope);
    if (scope === null) {
      return c.json({ error: 'Некорректное значение scope.' }, 400);
    }

    const code = `amc_${randomToken(32)}`;
    const codeHash = sha256Hex(code);
    const expiresAt = new Date(Date.now() + AUTH_CODE_TTL_MS).toISOString();
    const resource = normalizeResource(rawResource);

    await sql`
      INSERT INTO oauth_codes (
        code_hash,
        client_id,
        user_id,
        redirect_uri,
        scope,
        resource,
        code_challenge,
        code_challenge_method,
        expires_at
      )
      VALUES (
        ${codeHash},
        ${client.client_id},
        ${user.id},
        ${redirectUri},
        ${scope},
        ${resource},
        ${codeChallenge},
        'S256',
        ${expiresAt}::timestamptz
      )
    `;

    await writeAuditLog(sql, {
      actorId: user.id,
      action: 'oauth_code_issued',
      entityType: 'oauth_client',
      entityId: String(client.client_id),
      meta: { clientName: client.client_name, scope },
    });

    target.searchParams.set('code', code);
    if (state) target.searchParams.set('state', state);
    return c.json({ redirectUrl: target.toString() });
  });

  // OAuth 2.1 Token Endpoint (authorization_code + refresh_token)
  app.options('/api/oauth/token', handlePreflight);
  app.post('/api/oauth/token', corsMiddleware, tokenLimiter, async (c) => {
    const origin = resolveOrigin(c, appUrl);
    const body = await readOAuthBody(c);
    if (!body) {
      return oauthError(c, 400, 'invalid_request', 'Malformed request body');
    }

    const clientAuth = extractClientAuth(c, body);
    if (clientAuth.error) {
      const status: ContentfulStatusCode = clientAuth.error === 'invalid_client' ? 401 : 400;
      const extra: Record<string, string> = clientAuth.usedBasic
        ? { 'WWW-Authenticate': 'Basic realm="oauth"' }
        : {};
      return oauthError(c, status, clientAuth.error, clientAuth.description || 'Invalid client authentication', extra);
    }

    if (!clientAuth.clientId) {
      return oauthError(c, 401, 'invalid_client', 'Missing client_id');
    }

    const clients = await sql`
      SELECT client_id, client_secret_hash, token_endpoint_auth_method, grant_types
      FROM oauth_clients
      WHERE client_id = ${clientAuth.clientId}
      LIMIT 1
    `;
    if (!clients.length) {
      const extra: Record<string, string> = clientAuth.usedBasic
        ? { 'WWW-Authenticate': 'Basic realm="oauth"' }
        : {};
      return oauthError(c, 401, 'invalid_client', 'Unknown client_id', extra);
    }

    const client = clients[0];
    if (client.token_endpoint_auth_method !== 'none') {
      const secretHash = clientAuth.clientSecret ? sha256Hex(clientAuth.clientSecret) : '';
      if (!client.client_secret_hash || !timingSafeStringEqual(secretHash, client.client_secret_hash)) {
        const extra: Record<string, string> = clientAuth.usedBasic
          ? { 'WWW-Authenticate': 'Basic realm="oauth"' }
          : {};
        return oauthError(c, 401, 'invalid_client', 'Invalid client_secret', extra);
      }
    }

    const grantType = typeof body.grant_type === 'string' ? body.grant_type.trim() : '';

    if (grantType === 'authorization_code') {
      const code = typeof body.code === 'string' ? body.code.trim() : '';
      const redirectUri = typeof body.redirect_uri === 'string' ? body.redirect_uri.trim() : '';
      const codeVerifier = typeof body.code_verifier === 'string' ? body.code_verifier.trim() : '';
      const rawResource = typeof body.resource === 'string' ? body.resource.trim() : '';

      if (!code || !redirectUri || !codeVerifier) {
        return oauthError(c, 400, 'invalid_request', 'code, redirect_uri, and code_verifier are required');
      }

      if (rawResource && !isValidResource(rawResource, origin)) {
        return oauthError(c, 400, 'invalid_request', 'Invalid resource indicator');
      }

      const codeHash = sha256Hex(code);
      const consumed = await sql`
        UPDATE oauth_codes
        SET consumed_at = now()
        WHERE code_hash = ${codeHash}
          AND consumed_at IS NULL
          AND expires_at > now()
        RETURNING *
      `;
      if (!consumed.length) {
        return oauthError(c, 400, 'invalid_grant', 'Authorization code is invalid, expired, or already used');
      }

      const codeRow = consumed[0];
      if (codeRow.client_id !== client.client_id) {
        return oauthError(c, 400, 'invalid_grant', 'Authorization code does not belong to this client');
      }
      if (codeRow.redirect_uri !== redirectUri) {
        return oauthError(c, 400, 'invalid_grant', 'redirect_uri mismatch');
      }

      const reqResource = normalizeResource(rawResource);
      const codeResource = normalizeResource(codeRow.resource);
      if (codeResource && reqResource && reqResource !== codeResource) {
        return oauthError(c, 400, 'invalid_grant', 'Resource mismatch');
      }

      if (codeRow.code_challenge_method !== 'S256' || !verifyPkceS256(codeVerifier, codeRow.code_challenge)) {
        return oauthError(c, 400, 'invalid_grant', 'PKCE code_verifier verification failed');
      }

      const userRows = await sql`
        SELECT id, active
        FROM users
        WHERE id = ${codeRow.user_id}
        LIMIT 1
      `;
      if (!userRows.length || userRows[0].active === false) {
        return oauthError(c, 400, 'invalid_grant', 'User account is inactive');
      }

      const accessToken = `amo_${randomToken(32)}`;
      const refreshToken = `amr_${randomToken(32)}`;
      const tokenId = randomUUID();
      const nowMs = Date.now();
      const expiresAt = new Date(nowMs + ACCESS_TOKEN_TTL_SEC * 1000).toISOString();
      const refreshExpiresAt = new Date(nowMs + REFRESH_TOKEN_TTL_SEC * 1000).toISOString();
      const scope = String(codeRow.scope || 'mcp');
      const finalResource = codeResource || reqResource;

      await sql`
        INSERT INTO oauth_tokens (
          id,
          access_token_hash,
          refresh_token_hash,
          client_id,
          user_id,
          scope,
          resource,
          expires_at,
          refresh_expires_at
        )
        VALUES (
          ${tokenId},
          ${sha256Hex(accessToken)},
          ${sha256Hex(refreshToken)},
          ${client.client_id},
          ${codeRow.user_id},
          ${scope},
          ${finalResource},
          ${expiresAt}::timestamptz,
          ${refreshExpiresAt}::timestamptz
        )
      `;

      applyCors(c);
      c.header('Cache-Control', 'no-store');
      c.header('Pragma', 'no-cache');
      return c.json({
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: ACCESS_TOKEN_TTL_SEC,
        refresh_token: refreshToken,
        scope,
      });
    }

    if (grantType === 'refresh_token') {
      const refreshToken = typeof body.refresh_token === 'string' ? body.refresh_token.trim() : '';
      const rawResource = typeof body.resource === 'string' ? body.resource.trim() : '';

      if (!refreshToken) {
        return oauthError(c, 400, 'invalid_request', 'refresh_token is required');
      }
      if (rawResource && !isValidResource(rawResource, origin)) {
        return oauthError(c, 400, 'invalid_request', 'Invalid resource indicator');
      }

      const refreshHash = sha256Hex(refreshToken);
      const reqResource = normalizeResource(rawResource);

      let rotated: { access_token: string; refresh_token: string; scope: string };
      try {
        rotated = await runInTx(sql, async (txSql) => {
          const revoked = await txSql`
            UPDATE oauth_tokens
            SET revoked_at = now()
            WHERE refresh_token_hash = ${refreshHash}
              AND client_id = ${client.client_id}
              AND revoked_at IS NULL
              AND (refresh_expires_at IS NULL OR refresh_expires_at > now())
            RETURNING *
          `;
          if (!revoked.length) {
            throw new RefreshRollbackError('invalid_grant', 'Refresh token is invalid, expired, or revoked');
          }

          const oldRow = revoked[0];
          const oldResource = normalizeResource(oldRow.resource);
          if (oldResource && reqResource && reqResource !== oldResource) {
            throw new RefreshRollbackError('invalid_grant', 'Resource mismatch');
          }

          const userRows = await txSql`
            SELECT id, active
            FROM users
            WHERE id = ${oldRow.user_id}
            LIMIT 1
          `;
          if (!userRows.length || userRows[0].active === false) {
            throw new RefreshRollbackError('invalid_grant', 'User account is inactive');
          }

          const newAccessToken = `amo_${randomToken(32)}`;
          const newRefreshToken = `amr_${randomToken(32)}`;
          const newTokenId = randomUUID();
          const nowMs = Date.now();
          const expiresAt = new Date(nowMs + ACCESS_TOKEN_TTL_SEC * 1000).toISOString();
          const refreshExpiresAt = new Date(nowMs + REFRESH_TOKEN_TTL_SEC * 1000).toISOString();
          const scope = String(oldRow.scope || 'mcp');
          const finalResource = oldResource || reqResource;

          await txSql`
            INSERT INTO oauth_tokens (
              id,
              access_token_hash,
              refresh_token_hash,
              client_id,
              user_id,
              scope,
              resource,
              expires_at,
              refresh_expires_at
            )
            VALUES (
              ${newTokenId},
              ${sha256Hex(newAccessToken)},
              ${sha256Hex(newRefreshToken)},
              ${client.client_id},
              ${oldRow.user_id},
              ${scope},
              ${finalResource},
              ${expiresAt}::timestamptz,
              ${refreshExpiresAt}::timestamptz
            )
          `;

          return {
            access_token: newAccessToken,
            refresh_token: newRefreshToken,
            scope,
          };
        });
      } catch (err) {
        if (err instanceof RefreshRollbackError) {
          return oauthError(c, 400, err.oauthCode, err.description);
        }
        throw err;
      }

      applyCors(c);
      c.header('Cache-Control', 'no-store');
      c.header('Pragma', 'no-cache');
      return c.json({
        access_token: rotated.access_token,
        token_type: 'Bearer',
        expires_in: ACCESS_TOKEN_TTL_SEC,
        refresh_token: rotated.refresh_token,
        scope: rotated.scope,
      });
    }

    return oauthError(
      c,
      400,
      'unsupported_grant_type',
      'Supported grant_type values are authorization_code and refresh_token',
    );
  });

  // RFC 7009 Token Revocation
  app.options('/api/oauth/revoke', handlePreflight);
  app.post('/api/oauth/revoke', corsMiddleware, async (c) => {
    const body = await readOAuthBody(c);
    const token = typeof body?.token === 'string' ? body.token.trim() : '';
    if (token) {
      const tokenHash = sha256Hex(token);
      await sql`
        UPDATE oauth_tokens
        SET revoked_at = now()
        WHERE revoked_at IS NULL
          AND (access_token_hash = ${tokenHash} OR refresh_token_hash = ${tokenHash})
      `;
    }
    applyCors(c);
    c.header('Cache-Control', 'no-store');
    c.header('Pragma', 'no-cache');
    return c.json({ ok: true });
  });

  // User-facing OAuth connections management
  app.get('/api/me/oauth-connections', requireUser, async (c) => {
    const user = c.get('user')!;
    const rows = await sql`
      SELECT
        ot.id,
        ot.client_id,
        oc.client_name,
        ot.scope,
        ot.created_at,
        ot.last_used_at,
        ot.expires_at
      FROM oauth_tokens ot
      JOIN oauth_clients oc ON oc.client_id = ot.client_id
      WHERE ot.user_id = ${user.id}
        AND ot.revoked_at IS NULL
        AND (
          ot.expires_at > now()
          OR (ot.refresh_expires_at IS NOT NULL AND ot.refresh_expires_at > now())
        )
      ORDER BY ot.created_at DESC
    `;

    return c.json({
      connections: rows.map((row) => ({
        id: row.id,
        clientId: row.client_id,
        clientName: row.client_name,
        scope: row.scope,
        createdAt: row.created_at,
        lastUsedAt: row.last_used_at || null,
        expiresAt: row.expires_at,
      })),
    });
  });

  app.delete('/api/me/oauth-connections/:id', requireUser, async (c) => {
    const user = c.get('user')!;
    const id = (c.req.param('id') || '').trim();
    if (!id) {
      return c.json({ error: 'Укажите идентификатор подключения.' }, 400);
    }

    const revoked = await sql`
      UPDATE oauth_tokens
      SET revoked_at = now()
      WHERE id = ${id}
        AND user_id = ${user.id}
        AND revoked_at IS NULL
      RETURNING id, client_id
    `;

    if (!revoked.length) {
      return c.json({ error: 'Подключение не найдено.' }, 404);
    }

    await writeAuditLog(sql, {
      actorId: user.id,
      action: 'oauth_connection_revoked',
      entityType: 'oauth_token',
      entityId: id,
      meta: { clientId: revoked[0].client_id },
    });

    return c.json({ ok: true });
  });
}
