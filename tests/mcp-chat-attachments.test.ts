import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createApp } from '../server/app-hono.ts';
import { createMcpServer } from '../server/mcp.ts';
import { createMigratedTestDb } from './helpers/db.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';
const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n', 'utf8');

interface ChatMessagePayload {
  id: string;
  attachments: {
    id: string;
    messageId: string;
    originalName: string;
    mimeType: string;
    sizeBytes: number;
    url: string;
  }[];
}

interface SendPayload {
  message: ChatMessagePayload;
}

interface MessagesPayload {
  messages: ChatMessagePayload[];
}

interface AttachmentPayload {
  attachmentId: string;
  messageId: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
  imageIncluded: boolean;
}

interface ContentBlock {
  type: string;
  text?: string;
  mimeType?: string;
  data?: string;
}

async function setupEnv() {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-mcp-chat-att-'));
  const app = createApp({
    sql,
    adminSecret: ADMIN_SECRET,
    tutorSecret: TUTOR_SECRET,
    uploadDir,
    isDev: false,
  });

  async function req<T = Record<string, unknown>>(
    method: string,
    urlPath: string,
    opts: { body?: unknown; cookie?: string } = {},
  ) {
    const headers = new Headers();
    if (opts.body !== undefined) headers.set('Content-Type', 'application/json');
    if (opts.cookie) headers.set('Cookie', opts.cookie);
    const res = await app.fetch(
      new Request(`http://localhost${urlPath}`, {
        method,
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      }),
    );
    const sc = res.headers.get('set-cookie') || '';
    const m = /(math_session=[^;]+)/.exec(sc);
    const cookie = m ? m[1] : opts.cookie || '';
    const ct = res.headers.get('content-type') || '';
    const json = ct.includes('application/json') ? ((await res.json()) as T) : (null as unknown as T);
    return { status: res.status, json, cookie };
  }

  async function connectMcp(role: 'teacher' | 'student', userId: string, withStorage = true) {
    const server = createMcpServer({
      sql,
      storage: withStorage ? app.deps.storage : null,
      mcpActor: { isTutorSecret: false, role, userId },
    });
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: `mcp-${role}-chat-test`, version: '1.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    return client;
  }

  return {
    db,
    sql,
    app,
    req,
    connectMcp,
    cleanup: async () => {
      await db.close();
      rmSync(uploadDir, { recursive: true, force: true });
    },
  };
}

test('MCP chat attachments: upload photos, read images, RBAC, invalid magic, and PDF links', async () => {
  const env = await setupEnv();
  const clients: Client[] = [];
  try {
    const { req, sql, app, connectMcp } = env;

    const admin = await req<Record<string, unknown>>('POST', '/api/auth/register', {
      body: { email: 'admin@chat-att.test', password: 'password123', fullName: 'Админ' },
    });
    assert.equal(admin.status, 201);

    const tInv = await req<{ code: string }>('POST', '/api/teacher/invites', {
      cookie: admin.cookie,
      body: { role: 'teacher', maxUses: 2 },
    });
    assert.equal(tInv.status, 201);

    const teacher1 = await req<{ user: { id: string } }>('POST', '/api/auth/register', {
      body: {
        email: 'teacher1@chat-att.test',
        password: 'password123',
        fullName: 'Учитель Первый',
        inviteCode: tInv.json.code,
      },
    });
    assert.equal(teacher1.status, 201);

    const teacher2 = await req<{ user: { id: string } }>('POST', '/api/auth/register', {
      body: {
        email: 'teacher2@chat-att.test',
        password: 'password123',
        fullName: 'Учитель Второй',
        inviteCode: tInv.json.code,
      },
    });
    assert.equal(teacher2.status, 201);

    const s1Inv = await req<{ code: string }>('POST', '/api/teacher/invites', {
      cookie: teacher1.cookie,
      body: { role: 'student', maxUses: 2 },
    });
    assert.equal(s1Inv.status, 201);

    const s2Inv = await req<{ code: string }>('POST', '/api/teacher/invites', {
      cookie: teacher2.cookie,
      body: { role: 'student', maxUses: 2 },
    });
    assert.equal(s2Inv.status, 201);

    const student1 = await req<{ user: { id: string } }>('POST', '/api/auth/register', {
      body: {
        email: 'student1@chat-att.test',
        password: 'password123',
        fullName: 'Ученик Первый',
        inviteCode: s1Inv.json.code,
      },
    });
    assert.equal(student1.status, 201);

    const student2 = await req<{ user: { id: string } }>('POST', '/api/auth/register', {
      body: {
        email: 'student2@chat-att.test',
        password: 'password123',
        fullName: 'Ученик Второй',
        inviteCode: s2Inv.json.code,
      },
    });
    assert.equal(student2.status, 201);

    const teacherClient = await connectMcp('teacher', teacher1.json.user.id);
    const studentClient = await connectMcp('student', student1.json.user.id);
    const otherTeacherClient = await connectMcp('teacher', teacher2.json.user.id);
    const otherStudentClient = await connectMcp('student', student2.json.user.id);
    const noStorageClient = await connectMcp('student', student1.json.user.id, false);
    clients.push(teacherClient, studentClient, otherTeacherClient, otherStudentClient, noStorageClient);

    // Преподаватель отправляет фото через MCP
    const pngBase64 = PNG_BYTES.toString('base64');
    const sent = await teacherClient.callTool({
      name: 'send_chat_message',
      arguments: {
        peer_id: student1.json.user.id,
        body: 'Решение на фото',
        photos: [{ data_base64: pngBase64, name: 'solution.png', mime_type: 'image/png' }],
      },
    });
    assert.equal(sent.isError, undefined);
    const sentMessage = (sent.structuredContent as unknown as SendPayload).message;
    assert.equal(sentMessage.attachments.length, 1);
    const pngAtt = sentMessage.attachments[0];
    assert.equal(pngAtt.mimeType, 'image/png');
    assert.equal(pngAtt.originalName, 'solution.png');
    assert.equal(pngAtt.sizeBytes, PNG_BYTES.length);
    assert.equal(pngAtt.messageId, sentMessage.id);

    // Ученик читает сообщение и получает точный base64 изображения
    const history = await studentClient.callTool({
      name: 'get_chat_messages',
      arguments: { peer_id: teacher1.json.user.id },
    });
    assert.equal(history.isError, undefined);
    const messages = (history.structuredContent as unknown as MessagesPayload).messages;
    assert.equal(messages.length, 1);
    assert.equal(messages[0].attachments.length, 1);
    assert.equal(messages[0].attachments[0].id, pngAtt.id);

    const imageRes = await studentClient.callTool({
      name: 'get_chat_attachment',
      arguments: { attachment_id: pngAtt.id },
    });
    assert.equal(imageRes.isError, undefined);
    const imageMeta = imageRes.structuredContent as unknown as AttachmentPayload;
    assert.equal(imageMeta.attachmentId, pngAtt.id);
    assert.equal(imageMeta.messageId, sentMessage.id);
    assert.equal(imageMeta.mimeType, 'image/png');
    assert.equal(imageMeta.sizeBytes, PNG_BYTES.length);
    assert.equal(imageMeta.imageIncluded, true);
    assert.ok(imageMeta.url.includes('/api/chat/attachments/'));
    const imageBlock = (imageRes.content as unknown as ContentBlock[]).find(
      (block) => block.type === 'image',
    );
    assert.ok(imageBlock);
    assert.equal(imageBlock.mimeType, 'image/png');
    assert.equal(imageBlock.data, pngBase64);

    // Чужие участники другой пары не получают вложение
    const otherStudentRes = await otherStudentClient.callTool({
      name: 'get_chat_attachment',
      arguments: { attachment_id: pngAtt.id },
    });
    assert.equal(otherStudentRes.isError, true);
    const otherTeacherRes = await otherTeacherClient.callTool({
      name: 'get_chat_attachment',
      arguments: { attachment_id: pngAtt.id },
    });
    assert.equal(otherTeacherRes.isError, true);

    // Без хранилища инструмент недоступен
    const noStorageRes = await noStorageClient.callTool({
      name: 'get_chat_attachment',
      arguments: { attachment_id: pngAtt.id },
    });
    assert.equal(noStorageRes.isError, true);
    assert.ok(
      (noStorageRes.content as unknown as ContentBlock[])[0]?.text?.includes('Хранилище файлов недоступно'),
    );

    // Некорректные magic bytes отклоняются без создания строк
    const beforeMessages = await sql<{ cnt: number }>`SELECT COUNT(*)::int AS cnt FROM chat_messages`;
    const beforeAttachments = await sql<{ cnt: number }>`SELECT COUNT(*)::int AS cnt FROM chat_attachments`;
    const badSend = await teacherClient.callTool({
      name: 'send_chat_message',
      arguments: {
        peer_id: student1.json.user.id,
        body: 'Плохое вложение',
        photos: [
          {
            data_base64: Buffer.from('not an image at all', 'utf8').toString('base64'),
            name: 'fake.png',
            mime_type: 'image/png',
          },
        ],
      },
    });
    assert.equal(badSend.isError, true);
    const afterMessages = await sql<{ cnt: number }>`SELECT COUNT(*)::int AS cnt FROM chat_messages`;
    const afterAttachments = await sql<{ cnt: number }>`SELECT COUNT(*)::int AS cnt FROM chat_attachments`;
    assert.equal(Number(afterMessages[0].cnt), Number(beforeMessages[0].cnt));
    assert.equal(Number(afterAttachments[0].cnt), Number(beforeAttachments[0].cnt));

    // PDF возвращается ссылкой без image-блока
    const pdfBase64 = PDF_BYTES.toString('base64');
    const pdfSent = await teacherClient.callTool({
      name: 'send_chat_message',
      arguments: {
        peer_id: student1.json.user.id,
        body: 'Конспект в PDF',
        photos: [{ data_base64: pdfBase64, name: 'notes.pdf', mime_type: 'application/pdf' }],
      },
    });
    assert.equal(pdfSent.isError, undefined);
    const pdfMessage = (pdfSent.structuredContent as unknown as SendPayload).message;
    assert.equal(pdfMessage.attachments.length, 1);
    const pdfAtt = pdfMessage.attachments[0];
    assert.equal(pdfAtt.mimeType, 'application/pdf');
    assert.equal(pdfAtt.originalName, 'notes.pdf');

    const pdfRes = await studentClient.callTool({
      name: 'get_chat_attachment',
      arguments: { attachment_id: pdfAtt.id },
    });
    assert.equal(pdfRes.isError, undefined);
    const pdfMeta = pdfRes.structuredContent as unknown as AttachmentPayload;
    assert.equal(pdfMeta.imageIncluded, false);
    assert.equal(pdfMeta.mimeType, 'application/pdf');
    assert.ok(pdfMeta.url.includes('/api/chat/attachments/'));
    const pdfContent = pdfRes.content as unknown as ContentBlock[];
    assert.equal(pdfContent.some((block) => block.type === 'image'), false);
    assert.ok(pdfContent[0].text?.includes(pdfMeta.url));

    const pdfFetch = await app.fetch(
      new Request(`http://localhost${pdfMeta.url}`, { headers: { Cookie: student1.cookie } }),
    );
    assert.equal(pdfFetch.status, 200);
    assert.equal(pdfFetch.headers.get('content-type'), 'application/pdf');

    // Подписанная ссылка (capability URL) содержит exp и sig и работает без cookie
    const pdfUrl = new URL(pdfMeta.url, 'http://localhost');
    const signedExp = pdfUrl.searchParams.get('exp');
    const signedSig = pdfUrl.searchParams.get('sig');
    assert.ok(signedExp);
    assert.ok(signedSig);

    const signedNoCookie = await app.fetch(new Request(pdfUrl.toString()));
    assert.equal(signedNoCookie.status, 200);
    assert.equal(signedNoCookie.headers.get('content-type'), 'application/pdf');
    assert.equal(signedNoCookie.headers.get('content-security-policy'), "default-src 'none'; sandbox");
    assert.deepEqual(Buffer.from(await signedNoCookie.arrayBuffer()), PDF_BYTES);

    // Невалидная подпись без cookie отклоняется
    const tamperedUrl = new URL(pdfUrl.toString());
    const forgedSig = (signedSig[0] === '0' ? '1' : '0') + signedSig.slice(1);
    tamperedUrl.searchParams.set('sig', forgedSig);
    const tamperedRes = await app.fetch(new Request(tamperedUrl.toString()));
    assert.equal(tamperedRes.status, 401);

    // Несуществующий id без cookie и без/с невалидной подписью — 401, не 404
    const randomId = randomUUID();
    const randomPath = `/api/chat/attachments/${randomId}/file`;
    const randomPlain = await app.fetch(new Request(`http://localhost${randomPath}`));
    assert.equal(randomPlain.status, 401);
    const randomTampered = await app.fetch(
      new Request(`http://localhost${randomPath}?exp=${encodeURIComponent(signedExp)}&sig=${encodeURIComponent(forgedSig)}`),
    );
    assert.equal(randomTampered.status, 401);
    const randomTamperedExp = await app.fetch(
      new Request(
        `http://localhost${randomPath}?exp=${encodeURIComponent(String(Number(signedExp) + 1))}&sig=${encodeURIComponent(signedSig)}`,
      ),
    );
    assert.equal(randomTamperedExp.status, 401);

    // Участник без подписи получает файл по cookie, не-участник — 403
    const unsignedNoCookie = await app.fetch(new Request(`${pdfUrl.origin}${pdfUrl.pathname}`));
    assert.equal(unsignedNoCookie.status, 401);
    const unsignedParticipant = await app.fetch(
      new Request(`${pdfUrl.origin}${pdfUrl.pathname}`, {
        headers: { Cookie: student1.cookie },
      }),
    );
    assert.equal(unsignedParticipant.status, 200);
    assert.deepEqual(Buffer.from(await unsignedParticipant.arrayBuffer()), PDF_BYTES);
    const unsignedOutsider = await app.fetch(
      new Request(`${pdfUrl.origin}${pdfUrl.pathname}`, {
        headers: { Cookie: student2.cookie },
      }),
    );
    assert.equal(unsignedOutsider.status, 403);

    // Изменённый exp без cookie — 401, а с cookie участника работает как неподписанный
    const expiredUrl = new URL(pdfUrl.toString());
    expiredUrl.searchParams.set('exp', String(Number(signedExp) + 1));
    const expiredNoCookie = await app.fetch(new Request(expiredUrl.toString()));
    assert.equal(expiredNoCookie.status, 401);
    const expiredParticipant = await app.fetch(
      new Request(expiredUrl.toString(), {
        headers: { Cookie: student1.cookie },
      }),
    );
    assert.equal(expiredParticipant.status, 200);
    assert.deepEqual(Buffer.from(await expiredParticipant.arrayBuffer()), PDF_BYTES);

    // После мягкого удаления сообщения подписанная ссылка возвращает 404,
    // а без cookie и с невалидной подписью — 401
    await sql`UPDATE chat_messages SET deleted_at = now() WHERE id = ${pdfMessage.id}`;
    const deletedSigned = await app.fetch(new Request(pdfUrl.toString()));
    assert.equal(deletedSigned.status, 404);
    const deletedNoCookieTampered = await app.fetch(new Request(tamperedUrl.toString()));
    assert.equal(deletedNoCookieTampered.status, 401);

    // Общий декодированный размер фото больше 16 МБ отклоняется без создания строк
    const bigPhoto = Buffer.alloc(6 * 1024 * 1024);
    PNG_BYTES.copy(bigPhoto, 0);
    const bigPhotoBase64 = bigPhoto.toString('base64');
    const beforeAggMessages = await sql<{ cnt: number }>`SELECT COUNT(*)::int AS cnt FROM chat_messages`;
    const beforeAggAttachments = await sql<{ cnt: number }>`SELECT COUNT(*)::int AS cnt FROM chat_attachments`;
    const bigSend = await teacherClient.callTool({
      name: 'send_chat_message',
      arguments: {
        peer_id: student1.json.user.id,
        body: 'Три больших фото',
        photos: [
          { data_base64: bigPhotoBase64, name: 'a.png', mime_type: 'image/png' },
          { data_base64: bigPhotoBase64, name: 'b.png', mime_type: 'image/png' },
          { data_base64: bigPhotoBase64, name: 'c.png', mime_type: 'image/png' },
        ],
      },
    });
    assert.equal(bigSend.isError, true);
    assert.ok(
      (bigSend.content as unknown as ContentBlock[])[0]?.text?.includes(
        'Общий размер фото не должен превышать 16 МБ',
      ),
    );
    const afterAggMessages = await sql<{ cnt: number }>`SELECT COUNT(*)::int AS cnt FROM chat_messages`;
    const afterAggAttachments = await sql<{ cnt: number }>`SELECT COUNT(*)::int AS cnt FROM chat_attachments`;
    assert.equal(Number(afterAggMessages[0].cnt), Number(beforeAggMessages[0].cnt));
    assert.equal(Number(afterAggAttachments[0].cnt), Number(beforeAggAttachments[0].cnt));
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await env.cleanup();
  }
});
