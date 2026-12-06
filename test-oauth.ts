import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';

import { createPgliteSql } from './server/db.ts';
import { createApp } from './server/app-hono.ts';
import { resolveHostAction } from './server/shared/host-routing.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';

interface ReqOptions {
  body?: unknown;
  form?: Record<string, string>;
  cookie?: string;
  bearer?: string;
  basic?: { clientId: string; clientSecret: string } | null;
  headers?: Record<string, string>;
}

interface ReqResult {
  status: number;
  headers: Headers;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json: any;
  cookie: string;
}

function makePkce() {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier, 'utf8').digest('base64url');
  return { verifier, challenge };
}

async function makeEnv(appOptions: Record<string, unknown> = {}) {
  const db = new PGlite();
  await db.waitReady;
  const sql = createPgliteSql(db);
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-oauth-'));
  const app = createApp({
    sql,
    adminSecret: ADMIN_SECRET,
    tutorSecret: TUTOR_SECRET,
    uploadDir,
    isDev: false,
    ...appOptions,
  });

  async function req(
    method: string,
    urlPath: string,
    {
      body = undefined,
      form = undefined,
      cookie = '',
      bearer = '',
      basic = null,
      headers: extraHeaders = {},
    }: ReqOptions = {},
  ): Promise<ReqResult> {
    const headers = new Headers(extraHeaders);
    let rawBody: string | undefined;
    if (form !== undefined) {
      headers.set('Content-Type', 'application/x-www-form-urlencoded');
      rawBody = new URLSearchParams(form).toString();
    } else if (body !== undefined) {
      headers.set('Content-Type', 'application/json');
      rawBody = JSON.stringify(body);
    }
    if (cookie) headers.set('Cookie', cookie);
    if (bearer) headers.set('Authorization', `Bearer ${bearer}`);
    if (basic) {
      const encoded = Buffer.from(`${basic.clientId}:${basic.clientSecret}`).toString('base64');
      headers.set('Authorization', `Basic ${encoded}`);
    }

    const response = await app.fetch(
      new Request(`https://app.example.com${urlPath}`, {
        method,
        headers,
        body: rawBody,
      }),
    );

    const setCookieHeader = response.headers.get('set-cookie') || '';
    const sessionMatch = /(math_session=[^;]+)/.exec(setCookieHeader);
    const nextCookie = sessionMatch ? sessionMatch[1] : cookie;

    const contentType = response.headers.get('content-type') || '';
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let json: any = null;
    if (contentType.includes('application/json')) {
      try {
        json = await response.json();
      } catch {
        json = null;
      }
    }

    return {
      status: response.status,
      headers: response.headers,
      json,
      cookie: nextCookie,
    };
  }

  async function mcpCall(token: string, method: string, params: Record<string, unknown> = {}) {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (token) headers.Authorization = `Bearer ${token}`;

    const response = await app.fetch(
      new Request('https://app.example.com/api/mcp', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method,
          params,
        }),
      }),
    );
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const json: any = await response.json().catch(() => null);
    return { status: response.status, headers: response.headers, json };
  }

  async function seedUsers() {
    const adminReg = await req('POST', '/api/auth/register', {
      body: { email: 'admin@oauth.test', password: 'password123', fullName: 'Администратор' },
    });
    assert.equal(adminReg.status, 201);

    const teacherInv = await req('POST', '/api/teacher/invites', {
      cookie: adminReg.cookie,
      body: { role: 'teacher', maxUses: 2 },
    });
    assert.equal(teacherInv.status, 201);

    const teacherReg = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacher@oauth.test',
        password: 'password123',
        fullName: 'Мария Петровна',
        inviteCode: teacherInv.json.code,
      },
    });
    assert.equal(teacherReg.status, 201);

    const studentReg = await req('POST', '/api/auth/register', {
      body: {
        email: 'student@oauth.test',
        password: 'password123',
        fullName: 'Софья Орлова',
      },
    });
    assert.equal(studentReg.status, 201);

    const student2Reg = await req('POST', '/api/auth/register', {
      body: {
        email: 'student2@oauth.test',
        password: 'password123',
        fullName: 'Иван Кузнецов',
      },
    });
    assert.equal(student2Reg.status, 201);

    return {
      admin: { user: adminReg.json.user, cookie: adminReg.cookie },
      teacher: { user: teacherReg.json.user, cookie: teacherReg.cookie },
      student: { user: studentReg.json.user, cookie: studentReg.cookie },
      student2: { user: student2Reg.json.user, cookie: student2Reg.cookie },
    };
  }

  async function cleanup() {
    await db.close();
    rmSync(uploadDir, { recursive: true, force: true });
  }

  return { app, sql, req, mcpCall, seedUsers, cleanup };
}

test('OAuth discovery metadata (RFC 9728 + RFC 8414), CORS, WWW-Authenticate, and host routing', async () => {
  // Host routing check
  assert.deepEqual(
    resolveHostAction({ host: 'app.example.com', pathname: '/.well-known/oauth-protected-resource' }),
    { kind: 'api' },
  );
  assert.deepEqual(
    resolveHostAction({ host: 'app.example.com', pathname: '/.well-known/oauth-protected-resource/api/mcp' }),
    { kind: 'api' },
  );
  assert.deepEqual(
    resolveHostAction({ host: 'app.example.com', pathname: '/.well-known/oauth-authorization-server' }),
    { kind: 'api' },
  );
  assert.deepEqual(
    resolveHostAction({ host: 'app.example.com', pathname: '/.well-known/openid-configuration' }),
    { kind: 'api' },
  );
  assert.deepEqual(
    resolveHostAction({ host: 'app.example.com', pathname: '/oauth/authorize' }),
    { kind: 'html', mode: 'app' },
  );

  const env = await makeEnv({ appUrl: 'https://app.example.com' });
  try {
    const { req, mcpCall } = env;

    // RFC 9728 Protected Resource Metadata (both root and resource-scoped path)
    for (const metaPath of [
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/api/mcp',
    ]) {
      const preflight = await req('OPTIONS', metaPath);
      assert.equal(preflight.status, 204);
      assert.equal(preflight.headers.get('access-control-allow-origin'), '*');

      const res = await req('GET', metaPath);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('access-control-allow-origin'), '*');
      assert.equal(res.headers.get('cache-control'), 'public, max-age=300');
      assert.deepEqual(res.json, {
        resource: 'https://app.example.com/api/mcp',
        authorization_servers: ['https://app.example.com'],
        bearer_methods_supported: ['header'],
        scopes_supported: ['mcp'],
      });
    }

    // RFC 8414 Authorization Server Metadata (+ openid-configuration alias)
    for (const asPath of [
      '/.well-known/oauth-authorization-server',
      '/.well-known/openid-configuration',
    ]) {
      const preflight = await req('OPTIONS', asPath);
      assert.equal(preflight.status, 204);
      assert.equal(preflight.headers.get('access-control-allow-origin'), '*');

      const res = await req('GET', asPath);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('access-control-allow-origin'), '*');
      assert.equal(res.headers.get('cache-control'), 'public, max-age=300');
      assert.deepEqual(res.json, {
        issuer: 'https://app.example.com',
        authorization_endpoint: 'https://app.example.com/oauth/authorize',
        token_endpoint: 'https://app.example.com/api/oauth/token',
        registration_endpoint: 'https://app.example.com/api/oauth/register',
        revocation_endpoint: 'https://app.example.com/api/oauth/revoke',
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
        code_challenge_methods_supported: ['S256'],
        scopes_supported: ['mcp'],
      });
    }

    // OPTIONS /api/mcp CORS preflight succeeds without auth
    const mcpPreflight = await req('OPTIONS', '/api/mcp');
    assert.equal(mcpPreflight.status, 204);
    assert.equal(mcpPreflight.headers.get('access-control-allow-origin'), '*');
    assert.match(mcpPreflight.headers.get('access-control-allow-methods') || '', /POST/);
    assert.match(mcpPreflight.headers.get('access-control-expose-headers') || '', /WWW-Authenticate/);

    // Unauthenticated POST /api/mcp returns 401 with RFC 9728 WWW-Authenticate + CORS
    const unauth = await mcpCall('', 'tools/list');
    assert.equal(unauth.status, 401);
    assert.equal(unauth.headers.get('access-control-allow-origin'), '*');
    assert.equal(
      unauth.headers.get('www-authenticate'),
      'Bearer resource_metadata="https://app.example.com/.well-known/oauth-protected-resource/api/mcp", scope="mcp"',
    );
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('DCR validation, PKCE S256 auth-code flow (form + JSON), refresh rotation, MCP RBAC, and revocation', async () => {
  const env = await makeEnv({ appUrl: 'https://app.example.com' });
  try {
    const { req, mcpCall, seedUsers } = env;
    const { student, student2, teacher } = await seedUsers();

    // 1. DCR rejects non-HTTPS remote URI and fragment URIs
    const badHttp = await req('POST', '/api/oauth/register', {
      body: {
        client_name: 'Evil',
        redirect_uris: ['http://evil.com/callback'],
      },
    });
    assert.equal(badHttp.status, 400);
    assert.equal(badHttp.json.error, 'invalid_redirect_uri');
    assert.equal(badHttp.headers.get('access-control-allow-origin'), '*');

    const badFrag = await req('POST', '/api/oauth/register', {
      body: {
        client_name: 'Fragment',
        redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect#hash'],
      },
    });
    assert.equal(badFrag.status, 400);

    // 2. DCR accepts ChatGPT public client (token_endpoint_auth_method: none)
    const chatgptRedirect = 'https://chatgpt.com/connector_platform_oauth_redirect';
    const dcrPublic = await req('POST', '/api/oauth/register', {
      body: {
        client_name: 'ChatGPT',
        redirect_uris: [chatgptRedirect],
        token_endpoint_auth_method: 'none',
      },
    });
    assert.equal(dcrPublic.status, 201);
    assert.equal(dcrPublic.headers.get('access-control-allow-origin'), '*');
    assert.ok(dcrPublic.json.client_id.startsWith('am_cli_'));
    assert.equal('client_secret' in dcrPublic.json, false);
    assert.equal('client_secret_expires_at' in dcrPublic.json, false);
    assert.equal(dcrPublic.json.client_name, 'ChatGPT');

    // 3. DCR accepts loopback localhost + confidential client_secret_basic
    const localRedirect = 'http://localhost:6274/callback';
    const dcrConf = await req('POST', '/api/oauth/register', {
      body: {
        client_name: 'Claude',
        redirect_uris: [localRedirect, 'https://claude.ai/api/mcp/auth_callback'],
        token_endpoint_auth_method: 'client_secret_basic',
      },
    });
    assert.equal(dcrConf.status, 201);
    assert.ok(dcrConf.json.client_id.startsWith('am_cli_'));
    assert.ok(dcrConf.json.client_secret.startsWith('am_sec_'));
    assert.equal(dcrConf.json.client_secret_expires_at, 0);

    // 4. authorize-info requires login and validates redirect_uri / PKCE / resource
    const pkceStudent = makePkce();
    const unauthInfo = await req(
      'GET',
      `/api/oauth/authorize-info?client_id=${encodeURIComponent(dcrPublic.json.client_id)}&redirect_uri=${encodeURIComponent(chatgptRedirect)}&response_type=code&code_challenge=${pkceStudent.challenge}&code_challenge_method=S256`,
    );
    assert.equal(unauthInfo.status, 401);

    const badResourceInfo = await req(
      'GET',
      `/api/oauth/authorize-info?client_id=${encodeURIComponent(dcrPublic.json.client_id)}&redirect_uri=${encodeURIComponent(chatgptRedirect)}&response_type=code&code_challenge=${pkceStudent.challenge}&code_challenge_method=S256&resource=${encodeURIComponent('https://app.example.com.evil.com/api/mcp')}`,
      { cookie: student.cookie },
    );
    assert.equal(badResourceInfo.status, 400);

    const plainPkceInfo = await req(
      'GET',
      `/api/oauth/authorize-info?client_id=${encodeURIComponent(dcrPublic.json.client_id)}&redirect_uri=${encodeURIComponent(chatgptRedirect)}&response_type=code&code_challenge=${pkceStudent.challenge}&code_challenge_method=plain`,
      { cookie: student.cookie },
    );
    assert.equal(plainPkceInfo.status, 400);

    const validInfo = await req(
      'GET',
      `/api/oauth/authorize-info?client_id=${encodeURIComponent(dcrPublic.json.client_id)}&redirect_uri=${encodeURIComponent(chatgptRedirect)}&response_type=code&code_challenge=${pkceStudent.challenge}&code_challenge_method=S256&scope=mcp&resource=${encodeURIComponent('https://app.example.com/api/mcp/')}`,
      { cookie: student.cookie },
    );
    assert.equal(validInfo.status, 200);
    assert.equal(validInfo.json.client.clientName, 'ChatGPT');
    assert.equal(validInfo.json.client.redirectHost, 'chatgpt.com');
    assert.equal(validInfo.json.user.role, 'student');
    assert.ok(Array.isArray(validInfo.json.permissions) && validInfo.json.permissions.length >= 2);

    // 5. User denies -> redirectUrl has error=access_denied + state
    const denied = await req('POST', '/api/oauth/authorize', {
      cookie: student.cookie,
      body: {
        decision: 'deny',
        client_id: dcrPublic.json.client_id,
        redirect_uri: chatgptRedirect,
        state: 'st-deny-1',
        code_challenge: pkceStudent.challenge,
        code_challenge_method: 'S256',
      },
    });
    assert.equal(denied.status, 200);
    const denyUrl = new URL(denied.json.redirectUrl);
    assert.equal(denyUrl.origin + denyUrl.pathname, chatgptRedirect);
    assert.equal(denyUrl.searchParams.get('error'), 'access_denied');
    assert.equal(denyUrl.searchParams.get('state'), 'st-deny-1');

    // Unregistered redirect_uri is rejected before redirecting
    const evilRedirect = await req('POST', '/api/oauth/authorize', {
      cookie: student.cookie,
      body: {
        decision: 'deny',
        client_id: dcrPublic.json.client_id,
        redirect_uri: 'https://evil.example/steal',
        state: 'st-evil',
      },
    });
    assert.equal(evilRedirect.status, 400);

    // 6. Wrong code_verifier is rejected and consumes code (cannot brute-force)
    const pkceWrong = makePkce();
    const approveWrong = await req('POST', '/api/oauth/authorize', {
      cookie: student.cookie,
      body: {
        decision: 'approve',
        client_id: dcrPublic.json.client_id,
        redirect_uri: chatgptRedirect,
        state: 'st-wrong',
        code_challenge: pkceWrong.challenge,
        code_challenge_method: 'S256',
        scope: 'mcp',
        resource: 'https://app.example.com/api/mcp',
      },
    });
    assert.equal(approveWrong.status, 200);
    const badCode = new URL(approveWrong.json.redirectUrl).searchParams.get('code');
    assert.ok(badCode);
    assert.ok(badCode.startsWith('amc_'));

    const wrongVerifierRes = await req('POST', '/api/oauth/token', {
      form: {
        grant_type: 'authorization_code',
        client_id: dcrPublic.json.client_id,
        redirect_uri: chatgptRedirect,
        code: badCode,
        code_verifier: 'wrong-verifier-0123456789abcdefghijklmnopqrstuvwxyzABC',
      },
    });
    assert.equal(wrongVerifierRes.status, 400);
    assert.equal(wrongVerifierRes.json.error, 'invalid_grant');

    // Even with the right verifier afterward, consumed code cannot be replayed
    const replayAfterFail = await req('POST', '/api/oauth/token', {
      form: {
        grant_type: 'authorization_code',
        client_id: dcrPublic.json.client_id,
        redirect_uri: chatgptRedirect,
        code: badCode,
        code_verifier: pkceWrong.verifier,
      },
    });
    assert.equal(replayAfterFail.status, 400);
    assert.equal(replayAfterFail.json.error, 'invalid_grant');

    // 7. Full student PKCE S256 flow via application/x-www-form-urlencoded
    const approveStudent = await req('POST', '/api/oauth/authorize', {
      cookie: student.cookie,
      body: {
        decision: 'approve',
        client_id: dcrPublic.json.client_id,
        redirect_uri: chatgptRedirect,
        state: 'st-student-1',
        code_challenge: pkceStudent.challenge,
        code_challenge_method: 'S256',
        scope: 'mcp',
        resource: 'https://app.example.com/api/mcp',
      },
    });
    assert.equal(approveStudent.status, 200);
    const studentCbUrl = new URL(approveStudent.json.redirectUrl);
    assert.equal(studentCbUrl.searchParams.get('state'), 'st-student-1');
    const studentCode = studentCbUrl.searchParams.get('code');
    assert.ok(studentCode);
    assert.ok(studentCode.startsWith('amc_'));

    const studentTokenRes = await req('POST', '/api/oauth/token', {
      form: {
        grant_type: 'authorization_code',
        client_id: dcrPublic.json.client_id,
        redirect_uri: chatgptRedirect,
        code: studentCode,
        code_verifier: pkceStudent.verifier,
        resource: 'https://app.example.com/api/mcp',
      },
    });
    assert.equal(studentTokenRes.status, 200);
    assert.equal(studentTokenRes.headers.get('access-control-allow-origin'), '*');
    assert.equal(studentTokenRes.headers.get('cache-control'), 'no-store');
    assert.equal(studentTokenRes.json.token_type, 'Bearer');
    assert.equal(studentTokenRes.json.expires_in, 2592000);
    assert.equal(studentTokenRes.json.scope, 'mcp');
    assert.ok(studentTokenRes.json.access_token.startsWith('amo_'));
    assert.ok(studentTokenRes.json.refresh_token.startsWith('amr_'));

    // Replaying used authorization code must fail
    const replayStudentCode = await req('POST', '/api/oauth/token', {
      form: {
        grant_type: 'authorization_code',
        client_id: dcrPublic.json.client_id,
        redirect_uri: chatgptRedirect,
        code: studentCode,
        code_verifier: pkceStudent.verifier,
      },
    });
    assert.equal(replayStudentCode.status, 400);
    assert.equal(replayStudentCode.json.error, 'invalid_grant');

    // Student OAuth Bearer token calls MCP tools/list -> sees strictly student tools
    const studentTools = await mcpCall(studentTokenRes.json.access_token, 'tools/list');
    assert.equal(studentTools.status, 200);
    assert.equal(studentTools.headers.get('access-control-allow-origin'), '*');
    const studentToolNames = (studentTools.json?.result?.tools || []).map((t: { name: string }) => t.name);
    assert.ok(studentToolNames.includes('get_my_profile_and_plan'));
    assert.ok(studentToolNames.includes('get_my_mastery'));
    assert.equal(studentToolNames.includes('list_students'), false);
    assert.equal(studentToolNames.includes('create_assignment'), false);

    // 8. Refresh token rotation: old access & refresh tokens are revoked, new pair works
    const refreshed = await req('POST', '/api/oauth/token', {
      form: {
        grant_type: 'refresh_token',
        client_id: dcrPublic.json.client_id,
        refresh_token: studentTokenRes.json.refresh_token,
      },
    });
    assert.equal(refreshed.status, 200);
    assert.notEqual(refreshed.json.access_token, studentTokenRes.json.access_token);
    assert.notEqual(refreshed.json.refresh_token, studentTokenRes.json.refresh_token);

    // Old access token no longer works
    const oldAccessCheck = await mcpCall(studentTokenRes.json.access_token, 'tools/list');
    assert.equal(oldAccessCheck.status, 401);

    // Old refresh token cannot be reused
    const oldRefreshReuse = await req('POST', '/api/oauth/token', {
      form: {
        grant_type: 'refresh_token',
        client_id: dcrPublic.json.client_id,
        refresh_token: studentTokenRes.json.refresh_token,
      },
    });
    assert.equal(oldRefreshReuse.status, 400);
    assert.equal(oldRefreshReuse.json.error, 'invalid_grant');

    // New rotated access token works on MCP
    const rotatedTools = await mcpCall(refreshed.json.access_token, 'tools/list');
    assert.equal(rotatedTools.status, 200);

    // 9. Connections listing, cross-user RBAC protection, and disconnect via DELETE /api/me/oauth-connections/:id
    const listConns = await req('GET', '/api/me/oauth-connections', { cookie: student.cookie });
    assert.equal(listConns.status, 200);
    assert.equal(listConns.json.connections.length, 1);
    const conn = listConns.json.connections[0];
    assert.equal(conn.clientName, 'ChatGPT');
    assert.equal(conn.clientId, dcrPublic.json.client_id);
    assert.ok(conn.lastUsedAt);

    // Another student cannot revoke student's connection
    const crossRevoke = await req('DELETE', `/api/me/oauth-connections/${conn.id}`, {
      cookie: student2.cookie,
    });
    assert.equal(crossRevoke.status, 404);

    // Student revokes own connection -> next /api/mcp returns 401
    const ownRevoke = await req('DELETE', `/api/me/oauth-connections/${conn.id}`, {
      cookie: student.cookie,
    });
    assert.equal(ownRevoke.status, 200);
    assert.equal(ownRevoke.json.ok, true);

    const afterDisconnect = await mcpCall(refreshed.json.access_token, 'tools/list');
    assert.equal(afterDisconnect.status, 401);
    assert.match(
      afterDisconnect.headers.get('www-authenticate') || '',
      /resource_metadata="https:\/\/app\.anymath\.ru\/\.well-known\/oauth-protected-resource\/api\/mcp"/,
    );

    const listAfterRevoke = await req('GET', '/api/me/oauth-connections', { cookie: student.cookie });
    assert.equal(listAfterRevoke.status, 200);
    assert.equal(listAfterRevoke.json.connections.length, 0);

    // 10. Teacher flow via JSON body + confidential client Basic auth -> sees teacher MCP tools
    const pkceTeacher = makePkce();
    const teacherInfo = await req(
      'GET',
      `/api/oauth/authorize-info?client_id=${encodeURIComponent(dcrConf.json.client_id)}&redirect_uri=${encodeURIComponent(localRedirect)}&response_type=code&code_challenge=${pkceTeacher.challenge}&code_challenge_method=S256`,
      { cookie: teacher.cookie },
    );
    assert.equal(teacherInfo.status, 200);
    assert.equal(teacherInfo.json.user.role, 'teacher');
    assert.equal(teacherInfo.json.client.redirectHost, 'localhost:6274');

    const approveTeacher = await req('POST', '/api/oauth/authorize', {
      cookie: teacher.cookie,
      body: {
        decision: 'approve',
        client_id: dcrConf.json.client_id,
        redirect_uri: localRedirect,
        state: 'st-teacher-1',
        code_challenge: pkceTeacher.challenge,
        code_challenge_method: 'S256',
      },
    });
    assert.equal(approveTeacher.status, 200);
    const teacherCode = new URL(approveTeacher.json.redirectUrl).searchParams.get('code');

    // Wrong client_secret rejected with 401 invalid_client (before consuming code)
    const badSecretRes = await req('POST', '/api/oauth/token', {
      basic: { clientId: dcrConf.json.client_id, clientSecret: 'wrong-secret' },
      body: {
        grant_type: 'authorization_code',
        redirect_uri: localRedirect,
        code: teacherCode,
        code_verifier: pkceTeacher.verifier,
      },
    });
    assert.equal(badSecretRes.status, 401);
    assert.equal(badSecretRes.json.error, 'invalid_client');

    // Correct client_secret via Basic auth + JSON body succeeds
    const teacherTokenRes = await req('POST', '/api/oauth/token', {
      basic: { clientId: dcrConf.json.client_id, clientSecret: dcrConf.json.client_secret },
      body: {
        grant_type: 'authorization_code',
        redirect_uri: localRedirect,
        code: teacherCode,
        code_verifier: pkceTeacher.verifier,
      },
    });
    assert.equal(teacherTokenRes.status, 200);
    assert.ok(teacherTokenRes.json.access_token.startsWith('amo_'));

    const teacherTools = await mcpCall(teacherTokenRes.json.access_token, 'tools/list');
    assert.equal(teacherTools.status, 200);
    const teacherToolNames = (teacherTools.json?.result?.tools || []).map((t: { name: string }) => t.name);
    assert.ok(teacherToolNames.includes('list_students'));
    assert.ok(teacherToolNames.includes('create_assignment'));
    assert.equal(teacherToolNames.includes('get_my_profile_and_plan'), false);

    // 11. RFC 7009 POST /api/oauth/revoke revokes teacher token and always returns 200 { ok: true }
    const revokeRes = await req('POST', '/api/oauth/revoke', {
      form: { token: teacherTokenRes.json.access_token },
    });
    assert.equal(revokeRes.status, 200);
    assert.equal(revokeRes.headers.get('access-control-allow-origin'), '*');
    assert.deepEqual(revokeRes.json, { ok: true });

    const teacherAfterRevoke = await mcpCall(teacherTokenRes.json.access_token, 'tools/list');
    assert.equal(teacherAfterRevoke.status, 401);

    const revokeUnknown = await req('POST', '/api/oauth/revoke', {
      body: { token: 'nonexistent-token-value' },
    });
    assert.equal(revokeUnknown.status, 200);
    assert.deepEqual(revokeUnknown.json, { ok: true });
  } finally {
    await env.cleanup();
  }
}, 30_000);
