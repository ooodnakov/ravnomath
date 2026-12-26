import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { createTestEnvironment } from './helpers/app-env.ts';
import { createMcpCall } from './helpers/http.ts';
import { TEST_TUTOR_SECRET as TUTOR_SECRET } from './helpers/env.ts';

function get(value: unknown, ...path: Array<string | number>): unknown {
  let current = value;
  for (const key of path) {
    if (Array.isArray(current) && typeof key === 'number') {
      current = current[key];
    } else if (current && typeof current === 'object') {
      current = (current as Record<string, unknown>)[String(key)];
    } else {
      return undefined;
    }
  }
  return current;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : String(value ?? '');
}

async function makeEnv() {
  const { req, sql, cleanup } = await createTestEnvironment({ withContentFixtures: true });
  const mcpCall = createMcpCall(req);

  async function bootstrapUsers() {
    const adminReg = await req('POST', '/api/auth/register', {
      body: { email: 'admin@write-services.local', password: 'password123', fullName: 'Администратор' },
    });
    assert.equal(adminReg.status, 201);

    const invite = await req('POST', '/api/teacher/invites', {
      cookie: adminReg.cookie,
      body: { role: 'teacher', maxUses: 2 },
    });
    assert.equal(invite.status, 201);

    const teacher1Reg = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacher1@write-services.local',
        password: 'password123',
        fullName: 'Преподаватель 1',
        inviteCode: text(get(invite.json, 'code')),
      },
    });
    assert.equal(teacher1Reg.status, 201);

    const teacher2Reg = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacher2@write-services.local',
        password: 'password123',
        fullName: 'Преподаватель 2',
        inviteCode: text(get(invite.json, 'code')),
      },
    });
    assert.equal(teacher2Reg.status, 201);

    return {
      admin: { id: text(get(adminReg.json, 'user', 'id')), cookie: adminReg.cookie },
      teacher1: { id: text(get(teacher1Reg.json, 'user', 'id')), cookie: teacher1Reg.cookie },
      teacher2: { id: text(get(teacher2Reg.json, 'user', 'id')), cookie: teacher2Reg.cookie },
    };
  }

  async function createModule(adminCookie: string, title: string): Promise<string> {
    const courseRes = await req('POST', '/api/courses', {
      cookie: adminCookie,
      body: { title: `${title} course` },
    });
    assert.equal(courseRes.status, 201);
    const moduleRes = await req('POST', `/api/courses/${text(get(courseRes.json, 'course', 'id'))}/modules`, {
      cookie: adminCookie,
      body: { title },
    });
    assert.equal(moduleRes.status, 201);
    return text(get(moduleRes.json, 'module', 'id'));
  }

  return { sql, req, mcpCall, bootstrapUsers, createModule, cleanup };
}

test('homework write service aligns API and MCP visibility, module, attachments, and open grading mode', async () => {
  const env = await makeEnv();
  try {
    const { admin, teacher1, teacher2 } = await env.bootstrapUsers();
    const moduleId = await env.createModule(admin.cookie, 'Модуль работ');

    const token1 = await env.req('POST', '/api/teacher/mcp-tokens', {
      cookie: teacher1.cookie,
      body: { label: 't1' },
    });
    assert.equal(token1.status, 201);
    const token2 = await env.req('POST', '/api/teacher/mcp-tokens', {
      cookie: teacher2.cookie,
      body: { label: 't2' },
    });
    assert.equal(token2.status, 201);

    const mcpPublish = await env.mcpCall(text(get(token1.json, 'token')), 'tools/call', {
      name: 'publish_homework',
      arguments: {
        homework: {
          title: 'MCP выравнивание',
          gradingMode: 'auto',
          moduleId,
          allowAttachments: false,
          visibility: 'public',
          questions: [
            { id: 'q1', type: 'number', prompt: '2+2', answer: 4 },
            { id: 'q2', type: 'open', prompt: 'Объясните решение' },
          ],
        },
      },
    });
    assert.equal(get(mcpPublish.json, 'result', 'isError'), undefined);
    const hwId = text(get(mcpPublish.json, 'result', 'structuredContent', 'id'));
    const created = (
      await env.sql`
        SELECT title, data, module_id, grading_mode, allow_attachments, is_public, created_by
        FROM homework WHERE id = ${hwId}
      `
    )[0];
    assert.equal(created.module_id, moduleId);
    assert.equal(created.allow_attachments, false);
    assert.equal(created.is_public, true);
    assert.equal(created.grading_mode, 'mixed');
    assert.equal(created.created_by, teacher1.id);
    assert.equal(created.data.id, undefined);
    assert.equal(created.data.visibility, undefined);
    assert.equal(created.data.isPublic, undefined);
    assert.equal(created.data.moduleId, moduleId);
    assert.equal(created.data.allowAttachments, false);

    // Explicit gradingMode 'auto' with only open questions becomes manual.
    const openOnly = await env.mcpCall(TUTOR_SECRET, 'tools/call', {
      name: 'publish_homework',
      arguments: {
        homework: {
          title: 'Только открытые задания',
          gradingMode: 'auto',
          questions: [{ id: 'q1', type: 'open', prompt: 'Докажите утверждение' }],
        },
      },
    });
    assert.equal(get(openOnly.json, 'result', 'isError'), undefined);
    const openOnlyId = text(get(openOnly.json, 'result', 'structuredContent', 'id'));
    const openOnlyRow = (
      await env.sql`SELECT module_id, grading_mode, allow_attachments, is_public FROM homework WHERE id = ${openOnlyId}`
    )[0];
    assert.equal(openOnlyRow.module_id, null);
    assert.equal(openOnlyRow.grading_mode, 'manual');
    assert.equal(openOnlyRow.allow_attachments, true);
    assert.equal(openOnlyRow.is_public, false);

    // MCP update: explicit visibility/module, preserved allowAttachments, and auto+open recalculated.
    const mcpUpdate = await env.mcpCall(text(get(token1.json, 'token')), 'tools/call', {
      name: 'update_homework',
      arguments: {
        id: hwId,
        homework: {
          title: 'MCP обновление',
          gradingMode: 'auto',
          moduleId: null,
          visibility: 'private',
          questions: [{ id: 'q1', type: 'open', prompt: 'Новое открытое задание' }],
        },
      },
    });
    assert.equal(get(mcpUpdate.json, 'result', 'isError'), undefined);
    const updated = (
      await env.sql`
        SELECT title, data, module_id, grading_mode, allow_attachments, is_public, created_by
        FROM homework WHERE id = ${hwId}
      `
    )[0];
    assert.equal(updated.title, 'MCP обновление');
    assert.equal(updated.module_id, null);
    assert.equal(updated.allow_attachments, false);
    assert.equal(updated.is_public, false);
    assert.equal(updated.grading_mode, 'manual');
    assert.equal(updated.created_by, teacher1.id);
    assert.equal(updated.data.visibility, undefined);
    assert.equal(updated.data.moduleId, null);

    // Omitted visibility/module are preserved when updating explicit attachments and mixed questions.
    const mcpSecondUpdate = await env.mcpCall(text(get(token1.json, 'token')), 'tools/call', {
      name: 'update_homework',
      arguments: {
        id: hwId,
        homework: {
          title: 'MCP финал',
          allowAttachments: true,
          questions: [
            { id: 'q1', type: 'number', prompt: '3+3', answer: 6 },
            { id: 'q2', type: 'open', prompt: 'Поясните' },
          ],
        },
      },
    });
    assert.equal(get(mcpSecondUpdate.json, 'result', 'isError'), undefined);
    const finalRow = (
      await env.sql`SELECT module_id, grading_mode, allow_attachments, is_public FROM homework WHERE id = ${hwId}`
    )[0];
    assert.equal(finalRow.module_id, null);
    assert.equal(finalRow.grading_mode, 'mixed');
    assert.equal(finalRow.allow_attachments, true);
    assert.equal(finalRow.is_public, false);

    // Non-admin MCP/API scope remains intact.
    const deniedMcp = await env.mcpCall(text(get(token2.json, 'token')), 'tools/call', {
      name: 'update_homework',
      arguments: { id: hwId, homework: { title: 'Чужая правка', questions: [{ id: 'q1', type: 'open', prompt: 'x' }] } },
    });
    assert.equal(get(deniedMcp.json, 'result', 'isError'), true);
    const deniedApi = await env.req('PUT', `/api/teacher/homework/${hwId}`, {
      cookie: teacher2.cookie,
      body: { title: 'Чужая правка', questions: [{ id: 'q1', type: 'open', prompt: 'x' }] },
    });
    assert.equal(deniedApi.status, 403);

    // API path shares the same service semantics.
    const apiUpdate = await env.req('PUT', `/api/teacher/homework/${hwId}`, {
      cookie: teacher1.cookie,
      body: {
        title: 'API финал',
        isPublic: true,
        moduleId,
        allowAttachments: false,
        gradingMode: 'auto',
        questions: [
          { id: 'q1', type: 'open', prompt: 'Открытый вопрос' },
          { id: 'q2', type: 'number', prompt: '1+1', answer: 2 },
        ],
      },
    });
    assert.equal(apiUpdate.status, 200);
    assert.equal(get(apiUpdate.json, 'homework', 'module_id'), moduleId);
    assert.equal(get(apiUpdate.json, 'homework', 'allow_attachments'), false);
    assert.equal(get(apiUpdate.json, 'homework', 'is_public'), true);
    assert.equal(get(apiUpdate.json, 'homework', 'grading_mode'), 'mixed');
    assert.equal(get(apiUpdate.json, 'homework', 'data', 'isPublic'), undefined);
    assert.equal(get(apiUpdate.json, 'homework', 'data', 'moduleId'), moduleId);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('note write service aligns API and MCP markup validation, module, visibility, provenance, and scope', async () => {
  const env = await makeEnv();
  try {
    const { admin, teacher1, teacher2 } = await env.bootstrapUsers();
    const moduleId = await env.createModule(admin.cookie, 'Модуль уроков');

    const adminToken = await env.req('POST', '/api/me/mcp-tokens', {
      cookie: admin.cookie,
      body: { label: 'admin-mcp' },
    });
    assert.equal(adminToken.status, 201);
    const t1Token = await env.req('POST', '/api/teacher/mcp-tokens', {
      cookie: teacher1.cookie,
      body: { label: 't1' },
    });
    assert.equal(t1Token.status, 201);

    // API now rejects broken lesson markup exactly like MCP.
    const badApiCreate = await env.req('POST', '/api/teacher/notes', {
      cookie: teacher1.cookie,
      body: { title: 'Битый урок API', content: 'Несуществующая ссылка @eq:missing.' },
    });
    assert.equal(badApiCreate.status, 400);
    assert.ok(text(get(badApiCreate.json, 'error')).includes('разметке'));
    assert.equal((await env.sql`SELECT id FROM notes WHERE title = 'Битый урок API'`).length, 0);

    const teacherCreate = await env.req('POST', '/api/teacher/notes', {
      cookie: teacher1.cookie,
      body: {
        title: 'Урок сервиса',
        topic: 'Алгебра',
        content: '## Раздел\n\n$y = 2x + 1$',
        moduleId,
      },
    });
    assert.equal(teacherCreate.status, 201);
    assert.equal(get(teacherCreate.json, 'note', 'moduleId'), moduleId);
    assert.equal(get(teacherCreate.json, 'note', 'isPublic'), false);
    assert.equal(get(teacherCreate.json, 'note', 'source'), 'db');
    assert.equal(get(teacherCreate.json, 'note', 'createdBy'), teacher1.id);
    const teacherNoteId = text(get(teacherCreate.json, 'note', 'id'));

    const badApiUpdate = await env.req('PUT', `/api/teacher/notes/${teacherNoteId}`, {
      cookie: teacher1.cookie,
      body: { title: 'Битое обновление', content: 'Ссылка @eq:nope.' },
    });
    assert.equal(badApiUpdate.status, 400);
    assert.equal(
      (await env.sql`SELECT title, content FROM notes WHERE id = ${teacherNoteId}`)[0].title,
      'Урок сервиса',
    );

    // Omitted module/visibility preserve existing placement; explicit values update it.
    const teacherPreserve = await env.req('PUT', `/api/teacher/notes/${teacherNoteId}`, {
      cookie: teacher1.cookie,
      body: { title: 'Урок сервиса v2', topic: 'Алгебра', content: '## Раздел\n\n$y = 2x + 2$' },
    });
    assert.equal(teacherPreserve.status, 200);
    assert.equal(get(teacherPreserve.json, 'note', 'moduleId'), moduleId);
    assert.equal(get(teacherPreserve.json, 'note', 'isPublic'), false);
    assert.equal(get(teacherPreserve.json, 'note', 'createdBy'), teacher1.id);

    const teacherClear = await env.req('PUT', `/api/teacher/notes/${teacherNoteId}`, {
      cookie: teacher1.cookie,
      body: {
        title: 'Урок сервиса v3',
        topic: 'Алгебра',
        content: '## Раздел\n\n$y = 2x + 3$',
        moduleId: null,
        visibility: 'public',
      },
    });
    assert.equal(teacherClear.status, 200);
    assert.equal(get(teacherClear.json, 'note', 'moduleId'), null);
    assert.equal(get(teacherClear.json, 'note', 'isPublic'), true);
    assert.equal(get(teacherClear.json, 'note', 'source'), 'db');

    const teacherDenied = await env.req('PUT', `/api/teacher/notes/${teacherNoteId}`, {
      cookie: teacher2.cookie,
      body: { title: 'Чужой урок', content: '## Раздел\n\n$x$' },
    });
    assert.equal(teacherDenied.status, 403);

    // MCP publish_note aligns placement, visibility, source provenance, created_by, and note output.
    const mcpPublish = await env.mcpCall(text(get(adminToken.json, 'token')), 'tools/call', {
      name: 'publish_note',
      arguments: {
        title: 'MCP урок',
        topic: 'Геометрия',
        content: '## Раздел\n\n$z = 3$',
        moduleId,
        visibility: 'public',
        source: 'repo',
      },
    });
    assert.equal(get(mcpPublish.json, 'result', 'isError'), undefined);
    assert.equal(get(mcpPublish.json, 'result', 'structuredContent', 'note', 'moduleId'), moduleId);
    assert.equal(get(mcpPublish.json, 'result', 'structuredContent', 'note', 'isPublic'), true);
    assert.equal(get(mcpPublish.json, 'result', 'structuredContent', 'note', 'source'), 'repo');
    assert.equal(get(mcpPublish.json, 'result', 'structuredContent', 'note', 'createdBy'), admin.id);
    const mcpNoteId = text(get(mcpPublish.json, 'result', 'structuredContent', 'note', 'id'));
    const mcpRow = (
      await env.sql`SELECT module_id, is_public, source, created_by FROM notes WHERE id = ${mcpNoteId}`
    )[0];
    assert.equal(mcpRow.module_id, moduleId);
    assert.equal(mcpRow.is_public, true);
    assert.equal(mcpRow.source, 'repo');
    assert.equal(mcpRow.created_by, admin.id);

    // MCP rejects broken markup and does not touch the stored note.
    const badMcpUpdate = await env.mcpCall(text(get(adminToken.json, 'token')), 'tools/call', {
      name: 'update_note',
      arguments: { id: mcpNoteId, title: 'Битый MCP', content: 'Ссылка @eq:nope.' },
    });
    assert.equal(get(badMcpUpdate.json, 'result', 'isError'), true);
    assert.equal((await env.sql`SELECT title FROM notes WHERE id = ${mcpNoteId}`)[0].title, 'MCP урок');

    const mcpPreserve = await env.mcpCall(text(get(adminToken.json, 'token')), 'tools/call', {
      name: 'update_note',
      arguments: {
        id: mcpNoteId,
        title: 'MCP урок v2',
        topic: 'Геометрия',
        content: '## Раздел\n\n$z = 4$',
        source: 'repo',
      },
    });
    assert.equal(get(mcpPreserve.json, 'result', 'isError'), undefined);
    assert.equal(get(mcpPreserve.json, 'result', 'structuredContent', 'note', 'moduleId'), moduleId);
    assert.equal(get(mcpPreserve.json, 'result', 'structuredContent', 'note', 'isPublic'), true);
    assert.equal(get(mcpPreserve.json, 'result', 'structuredContent', 'note', 'source'), 'repo');
    assert.equal(get(mcpPreserve.json, 'result', 'structuredContent', 'note', 'createdBy'), admin.id);

    const mcpClear = await env.mcpCall(text(get(adminToken.json, 'token')), 'tools/call', {
      name: 'update_note',
      arguments: {
        id: mcpNoteId,
        title: 'MCP урок v3',
        topic: 'Геометрия',
        content: '## Раздел\n\n$z = 5$',
        moduleId: null,
        visibility: 'private',
      },
    });
    assert.equal(get(mcpClear.json, 'result', 'isError'), undefined);
    assert.equal(get(mcpClear.json, 'result', 'structuredContent', 'note', 'moduleId'), null);
    assert.equal(get(mcpClear.json, 'result', 'structuredContent', 'note', 'isPublic'), false);
    assert.equal(get(mcpClear.json, 'result', 'structuredContent', 'note', 'source'), 'db');
    assert.equal(get(mcpClear.json, 'result', 'structuredContent', 'note', 'createdBy'), admin.id);

    const mcpGet = await env.mcpCall(text(get(adminToken.json, 'token')), 'tools/call', {
      name: 'get_note',
      arguments: { id: mcpNoteId },
    });
    assert.equal(get(mcpGet.json, 'result', 'structuredContent', 'note', 'moduleId'), null);
    assert.equal(get(mcpGet.json, 'result', 'structuredContent', 'note', 'isPublic'), false);
    assert.equal(get(mcpGet.json, 'result', 'structuredContent', 'note', 'createdBy'), admin.id);

    // MCP update restores repo provenance, and shared delete writes the repo tombstone.
    const mcpRepo = await env.mcpCall(text(get(adminToken.json, 'token')), 'tools/call', {
      name: 'update_note',
      arguments: {
        id: mcpNoteId,
        title: 'MCP урок repo',
        topic: 'Геометрия',
        content: '## Раздел\n\n$z = 6$',
        source: 'repo',
      },
    });
    assert.equal(get(mcpRepo.json, 'result', 'isError'), undefined);
    const repoHash = (await env.sql`SELECT content_hash FROM notes WHERE id = ${mcpNoteId}`)[0].content_hash as string;
    const mcpDelete = await env.mcpCall(text(get(adminToken.json, 'token')), 'tools/call', {
      name: 'delete_note',
      arguments: { id: mcpNoteId },
    });
    assert.equal(get(mcpDelete.json, 'result', 'isError'), undefined);
    assert.equal(get(mcpDelete.json, 'result', 'structuredContent', 'deleted'), 1);
    assert.equal((await env.sql`SELECT id FROM notes WHERE id = ${mcpNoteId}`).length, 0);
    const tombstone = (
      await env.sql`SELECT value FROM app_meta WHERE key = ${`deleted_repo_note:${mcpNoteId}`}`
    )[0];
    assert.equal(tombstone.value, repoHash);

    // Legacy admin create/upsert provenance contract remains intact.
    const adminCreate = await env.req('POST', '/api/admin/notes', {
      cookie: admin.cookie,
      body: {
        id: 'svc-admin-note',
        upsert: true,
        source: 'repo',
        title: 'Админский repo урок',
        topic: 'Алгебра',
        content: '## Раздел\n\n$a = 1$',
        moduleId,
        isPublic: true,
      },
    });
    assert.equal(adminCreate.status, 201);
    assert.equal(get(adminCreate.json, 'note', 'id'), 'svc-admin-note');
    assert.equal(get(adminCreate.json, 'note', 'source'), 'repo');
    assert.equal(get(adminCreate.json, 'note', 'moduleId'), moduleId);
    assert.equal(get(adminCreate.json, 'note', 'isPublic'), true);
    assert.equal(get(adminCreate.json, 'note', 'createdBy'), admin.id);

    const adminUpsert = await env.req('POST', '/api/admin/notes', {
      cookie: admin.cookie,
      body: {
        id: 'svc-admin-note',
        upsert: true,
        source: 'repo',
        title: 'Админский repo урок v2',
        topic: 'Алгебра',
        content: '## Раздел\n\n$a = 2$',
      },
    });
    assert.equal(adminUpsert.status, 201);
    assert.equal(get(adminUpsert.json, 'note', 'title'), 'Админский repo урок v2');
    assert.equal(get(adminUpsert.json, 'note', 'moduleId'), moduleId);
    assert.equal(get(adminUpsert.json, 'note', 'isPublic'), true);
    assert.equal(get(adminUpsert.json, 'note', 'source'), 'repo');
    assert.equal(get(adminUpsert.json, 'note', 'createdBy'), admin.id);
  } finally {
    await env.cleanup();
  }
}, 30_000);
