import assert from 'node:assert/strict';
import type { TestHttpResult, TestRequester } from './http-types.ts';

export interface TestAccountUser {
  id: string;
  role: string;
  [key: string]: unknown;
}

export interface TestAccount {
  user: TestAccountUser;
  cookie: string;
}

/** Registers a user directly through the real /api/auth/register route. */
export async function registerUser(
  req: TestRequester,
  email: string,
  password: string,
  fullName: string,
  inviteCode?: string,
): Promise<TestAccount> {
  const res = await req<{ user: TestAccountUser }>('POST', '/api/auth/register', {
    body: { email, password, fullName, ...(inviteCode ? { inviteCode } : {}) },
  });
  assert.equal(res.status, 201, `Register failed for ${email}: ${res.text}`);
  return {
    user: res.json.user,
    cookie: res.cookie || res.setCookieHeader.split(';')[0] || '',
  };
}

export interface CreateInviteOptions {
  cookie?: string;
  bearer?: string;
  role: 'teacher' | 'student';
  maxUses?: number;
}

/** Creates an invite code (teacher invites require admin/teacher auth). */
export async function createInvite(req: TestRequester, opts: CreateInviteOptions): Promise<string> {
  const res = await req<{ code: string }>('POST', '/api/teacher/invites', {
    cookie: opts.cookie,
    bearer: opts.bearer,
    body: { role: opts.role, ...(opts.maxUses !== undefined ? { maxUses: opts.maxUses } : {}) },
  });
  assert.equal(res.status, 201, `Invite creation failed: ${res.text}`);
  return res.json.code;
}

export interface RegisterInvitedUserOptions {
  inviterCookie?: string;
  inviterBearer?: string;
  role: 'teacher' | 'student';
  email: string;
  fullName: string;
  password?: string;
  maxUses?: number;
}

/** Creates an invite and registers the invited account in one step. */
export async function registerInvitedUser(
  req: TestRequester,
  opts: RegisterInvitedUserOptions,
): Promise<TestAccount> {
  const code = await createInvite(req, {
    cookie: opts.inviterCookie,
    bearer: opts.inviterBearer,
    role: opts.role,
    maxUses: opts.maxUses,
  });
  return registerUser(req, opts.email, opts.password ?? 'password123', opts.fullName, code);
}

export interface TestHomeworkDefaults {
  title?: string;
  description?: string;
  [key: string]: unknown;
}

/** Builds a valid teacher homework payload with overridable fields. */
export function makeTestHomework(overrides: TestHomeworkDefaults = {}) {
  return {
    title: 'Тестовая работа',
    description: 'Описание работы',
    questions: [
      {
        id: 'q1',
        type: 'number',
        topic: 'Уравнения',
        prompt: 'Решите $2x = 10$',
        answer: 5,
      },
    ],
    ...overrides,
  };
}

export interface CreateHomeworkOptions extends TestHomeworkDefaults {
  cookie?: string;
  bearer?: string;
  admin?: boolean;
}

/** Creates homework through /api/teacher/homework or /api/admin/homework. */
export async function createHomework(
  req: TestRequester,
  opts: CreateHomeworkOptions = {},
): Promise<TestHttpResult> {
  const { cookie, bearer, admin, ...overrides } = opts;
  const res = await req('POST', admin ? '/api/admin/homework' : '/api/teacher/homework', {
    cookie,
    bearer,
    body: makeTestHomework(overrides),
  });
  assert.equal(res.status, 201, `Homework creation failed: ${res.text}`);
  return res;
}

export interface TestUploadFormOptions {
  bytes?: Uint8Array<ArrayBuffer> | ArrayBuffer;
  file?: Uint8Array<ArrayBuffer> | ArrayBuffer;
  fileName?: string;
  mimeType?: string;
  fieldName?: string;
  assignmentId?: string;
  homeworkId?: string;
  questionId?: string;
  extraFields?: Record<string, string>;
}

/** Builds multipart upload FormData for /api/media/upload and QR upload routes. */
export function buildUploadFormData(opts: TestUploadFormOptions): FormData {
  const form = new FormData();
  const bytes = opts.bytes ?? opts.file;
  if (bytes !== undefined) {
    form.append(
      opts.fieldName ?? 'file',
      new File([bytes], opts.fileName ?? 'upload.png', { type: opts.mimeType ?? 'image/png' }),
    );
  }
  if (opts.assignmentId !== undefined) form.append('assignmentId', opts.assignmentId);
  if (opts.homeworkId !== undefined) form.append('homeworkId', opts.homeworkId);
  if (opts.questionId !== undefined) form.append('questionId', opts.questionId);
  for (const [key, value] of Object.entries(opts.extraFields || {})) {
    form.append(key, value);
  }
  return form;
}

export interface UploadTestFileOptions extends TestUploadFormOptions {
  cookie?: string;
  path?: string;
}

/** Uploads one file to /api/media/upload (or an explicit path such as a QR upload route). */
export async function uploadTestFile(
  req: TestRequester,
  opts: UploadTestFileOptions,
): Promise<TestHttpResult> {
  const { cookie, path: uploadPath, ...formOptions } = opts;
  return req('POST', uploadPath ?? '/api/media/upload', {
    cookie,
    formData: buildUploadFormData(formOptions),
  });
}

export interface TelegramWebhookSender {
  sendWebhook(update: Record<string, unknown>): Promise<TestHttpResult>;
  sendText(
    telegramId: number,
    text: string,
    extra?: Record<string, unknown>,
  ): Promise<TestHttpResult>;
  sendCallback(telegramId: number, data: string, messageId?: number): Promise<TestHttpResult>;
}

/** Builds webhook update helpers with sequential update ids for local Telegram webhook tests. */
export function createTelegramWebhookSender(
  req: TestRequester,
  webhookSecret: string,
  options: { initialUpdateId?: number } = {},
): TelegramWebhookSender {
  let updateCounter = options.initialUpdateId ?? 0;

  async function sendWebhook(update: Record<string, unknown>) {
    updateCounter += 1;
    return req('POST', '/api/telegram/webhook', {
      headers: { 'X-Telegram-Bot-Api-Secret-Token': webhookSecret },
      body: { update_id: updateCounter, ...update },
    });
  }

  async function sendText(telegramId: number, text: string, extra: Record<string, unknown> = {}) {
    return sendWebhook({
      message: {
        message_id: updateCounter + 10,
        chat: { id: telegramId, type: 'private' },
        from: { id: telegramId, username: `user_${telegramId}` },
        text,
        ...extra,
      },
    });
  }

  async function sendCallback(telegramId: number, data: string, messageId = 42) {
    return sendWebhook({
      callback_query: {
        id: `cb-${updateCounter + 1}`,
        from: { id: telegramId, username: `user_${telegramId}` },
        message: {
          message_id: messageId,
          chat: { id: telegramId, type: 'private' },
        },
        data,
      },
    });
  }

  return { sendWebhook, sendText, sendCallback };
}
