import { afterEach, describe, expect, test } from 'bun:test';
import { ApiError as ApiModuleError, submitHomework } from '../src/api.ts';
import { formatFileSize } from '../src/format.ts';
import {
  ApiError,
  NETWORK_ERROR,
  SERVER_ERROR,
  UNEXPECTED_RESPONSE_ERROR,
  asArray,
  asBoolean,
  asNullableNumber,
  asNullableString,
  asNumber,
  asRecord,
  asString,
  fetchAuthMe,
  httpFormData,
  httpJson,
  normalizePlatformUser,
  parseRetryAfter,
} from '../src/http.ts';
import { ApiError as AnalyticsApiError } from '../src/platform/analyticsApi.ts';
import { ApiError as ChatApiError } from '../src/platform/chatApi.ts';
import { ApiError as MediaApiError, normalizeAnnotation, normalizeAttachment } from '../src/platform/mediaApi.ts';
import { ApiError as PracticeApiError } from '../src/platform/practiceApi.ts';
import { submitAssignment } from '../src/platform/studentApi.ts';
import { ApiError as RpcApiError, unwrapRpc } from '../src/rpc.ts';
import { ApiError as TeacherApiError, fetchAuthMe as teacherFetchAuthMe } from '../src/teacher/teacherApi.ts';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function mockFetch(fn: (input: string | URL | Request, init?: RequestInit) => Promise<Response>): void {
  globalThis.fetch = fn as unknown as typeof fetch;
}

describe('src/http.ts: unified ApiError and fetchAuthMe identity', () => {
  test('every frontend API module shares the exact same ApiError class', async () => {
    const [studentApi, oauthApi, pushApi] = await Promise.all([
      import('../src/platform/studentApi.ts'),
      import('../src/platform/oauthApi.ts'),
      import('../src/platform/pushApi.ts'),
    ]);

    const classes = [
      ApiError,
      RpcApiError,
      ApiModuleError,
      studentApi.ApiError,
      TeacherApiError,
      ChatApiError,
      MediaApiError,
      oauthApi.ApiError,
      pushApi.ApiError,
      AnalyticsApiError,
      PracticeApiError,
    ];
    for (const Cls of classes) {
      expect(Cls).toBe(ApiError);
    }

    const err = new TeacherApiError('Ошибка', 403, { code: 'FORBIDDEN' });
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toBeInstanceOf(ApiModuleError);
    expect(err).toBeInstanceOf(studentApi.ApiError);
    expect(err.status).toBe(403);
    expect(err.code).toBe('FORBIDDEN');
  });

  test('studentApi and teacherApi re-export the unified fetchAuthMe helper', async () => {
    const studentApi = await import('../src/platform/studentApi.ts');
    expect(studentApi.fetchAuthMe).toBe(fetchAuthMe);
    expect(teacherFetchAuthMe).toBe(fetchAuthMe);
  });
});

test('submission keys travel in headers without changing public or assignment answers', async () => {
  const sent: { url: string; key: string | null; body: unknown }[] = [];
  mockFetch(async (input, init) => {
    sent.push({
      url: String(input),
      key: new Headers(init?.headers).get('idempotency-key'),
      body: JSON.parse(String(init?.body)),
    });
    return new Response(JSON.stringify({ ok: true, submission: { id: 's1' } }), { status: 201 });
  });

  const answers = { answers: { q1: '7' }, skipped: [], hintsOpened: ['q1'], selfChecks: {} };
  const homework = { homeworkId: 'hw', ...answers };
  const assignment = { ...answers, attachmentIds: ['pdf'] };
  const publicKey = crypto.randomUUID();
  const assignmentKey = crypto.randomUUID();
  await submitHomework(homework, publicKey);
  await submitAssignment('a/b', assignment, assignmentKey);
  expect(sent).toEqual([
    { url: '/api/submit', key: publicKey, body: homework },
    { url: '/api/assignments/a%2Fb/submit', key: assignmentKey, body: assignment },
  ]);
});

describe('src/http.ts: httpJson', () => {
  test('sends JSON payload, credentials same-origin, and bearer secret header', async () => {
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;

    mockFetch(async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response(JSON.stringify({ ok: true, value: 42 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const res = await httpJson<{ ok: boolean; value: number }>('/api/example', {
      method: 'POST',
      body: { hello: 'world' },
      secret: 'secret-token-123',
    });

    expect(res).toEqual({ ok: true, value: 42 });
    expect(capturedUrl).toBe('/api/example');
    expect(capturedInit?.method).toBe('POST');
    expect(capturedInit?.credentials).toBe('same-origin');
    expect(capturedInit?.body).toBe(JSON.stringify({ hello: 'world' }));
    const headers = capturedInit?.headers as Record<string, string>;
    expect(headers['Content-Type']).toBe('application/json');
    expect(headers.Authorization).toBe('Bearer secret-token-123');
  });

  test('applies Russian status fallbacks, custom statusMessages, server error text, and Retry-After', async () => {
    // Server JSON error takes priority
    mockFetch(
      async () => new Response(JSON.stringify({ error: 'Собственная ошибка', code: 'E_CUSTOM' }), { status: 400 }),
    );
    try {
      await httpJson('/api/test');
      throw new Error('Expected ApiError');
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError);
      const apiErr = err as ApiError;
      expect(apiErr.status).toBe(400);
      expect(apiErr.message).toBe('Собственная ошибка');
      expect(apiErr.code).toBe('E_CUSTOM');
      expect(apiErr.payload).toEqual({ error: 'Собственная ошибка', code: 'E_CUSTOM' });
    }

    // OAuth error_description fallback
    mockFetch(async () => new Response(JSON.stringify({ error_description: 'Доступ отклонён' }), { status: 400 }));
    await expect(httpJson('/api/oauth')).rejects.toMatchObject({
      name: 'ApiError',
      status: 400,
      message: 'Доступ отклонён',
    });

    // 429 parses Retry-After header in seconds
    mockFetch(
      async () =>
        new Response('{}', {
          status: 429,
          headers: { 'Retry-After': '45' },
        }),
    );
    try {
      await httpJson('/api/rate-limited');
      throw new Error('Expected ApiError');
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError);
      const apiErr = err as ApiError;
      expect(apiErr.status).toBe(429);
      expect(apiErr.retryAfter).toBe(45);
      expect(apiErr.message).not.toContain('!');
    }

    // Custom statusMessages override defaults
    mockFetch(async () => new Response('', { status: 404 }));
    await expect(httpJson('/api/missing', { statusMessages: { 404: 'Диалог не найден.' } })).rejects.toMatchObject({
      status: 404,
      message: 'Диалог не найден.',
    });

    // 500 with non-JSON body returns SERVER_ERROR
    mockFetch(async () => new Response('<html>502 Bad Gateway</html>', { status: 502 }));
    await expect(httpJson('/api/down')).rejects.toMatchObject({
      status: 502,
      message: SERVER_ERROR,
    });

    // 200 with empty body throws UNEXPECTED_RESPONSE_ERROR
    mockFetch(async () => new Response('', { status: 200 }));
    await expect(httpJson('/api/empty')).rejects.toMatchObject({
      status: 200,
      message: UNEXPECTED_RESPONSE_ERROR,
    });
  });

  test('passes through DOMException and Error AbortError without wrapping, wraps network errors', async () => {
    const domAbort = new DOMException('Aborted', 'AbortError');
    mockFetch(async () => {
      throw domAbort;
    });
    await expect(httpJson('/api/abort-dom')).rejects.toBe(domAbort);

    const errAbort = new Error('Aborted');
    errAbort.name = 'AbortError';
    mockFetch(async () => {
      throw errAbort;
    });
    await expect(httpJson('/api/abort-err')).rejects.toBe(errAbort);

    // Also verified on unwrapRpc
    await expect(unwrapRpc(Promise.reject(errAbort))).rejects.toBe(errAbort);

    // Network error becomes ApiError with status 0
    mockFetch(async () => {
      throw new TypeError('Failed to fetch');
    });
    try {
      await httpJson('/api/offline');
      throw new Error('Expected ApiError');
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).status).toBe(0);
      expect((err as ApiError).message).toBe(NETWORK_ERROR);
    }
  });
});

describe('src/http.ts: httpFormData', () => {
  test('posts FormData without overriding Content-Type and passes AbortError through', async () => {
    let capturedInit: RequestInit | undefined;

    mockFetch(async (_input, init) => {
      capturedInit = init;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const fd = new FormData();
    fd.set('questionId', 'q1');
    const result = await httpFormData<{ ok: true }>('/api/media/upload', fd);

    expect(result).toEqual({ ok: true });
    expect(capturedInit?.method).toBe('POST');
    expect(capturedInit?.credentials).toBe('same-origin');
    expect(capturedInit?.body).toBe(fd);
    const headers = capturedInit?.headers as Record<string, string>;
    expect(headers['Content-Type']).toBeUndefined();

    // 413 fallback
    mockFetch(async () => new Response('', { status: 413 }));
    await expect(httpFormData('/api/media/upload', fd)).rejects.toMatchObject({
      status: 413,
      message: 'Файл слишком большой. Максимальный размер — 15 МБ.',
    });

    // AbortError passthrough
    const abort = new DOMException('Cancelled', 'AbortError');
    mockFetch(async () => {
      throw abort;
    });
    await expect(httpFormData('/api/media/upload', fd)).rejects.toBe(abort);
  });
});

describe('src/http.ts: fetchAuthMe and normalizers', () => {
  test('fetchAuthMe normalizes user profile and flags', async () => {
    mockFetch(
      async () =>
        new Response(
          JSON.stringify({
            user: {
              id: 'u1',
              email: 'student@math.local',
              full_name: 'Софья Орлова',
              role: 'student',
              grammatical_gender: 'female',
              grade: '9 класс',
              telegram_id: '12345',
              timezone: 'Europe/Moscow',
              active: true,
              created_at: '2026-01-10T00:00:00Z',
            },
            unreadNotifications: '3',
            hasUsers: true,
            emailVerificationEnabled: true,
            publicSignupEnabled: false,
          }),
          { status: 200 },
        ),
    );

    const me = await fetchAuthMe();
    expect(me.hasUsers).toBe(true);
    expect(me.unreadNotifications).toBe(3);
    expect(me.emailVerificationEnabled).toBe(true);
    expect(me.publicSignupEnabled).toBe(false);
    expect(me.user).toMatchObject({
      id: 'u1',
      email: 'student@math.local',
      fullName: 'Софья Орлова',
      role: 'student',
      grammaticalGender: 'female',
      grade: '9 класс',
      telegramId: '12345',
      timezone: 'Europe/Moscow',
      active: true,
      createdAt: '2026-01-10T00:00:00Z',
    });
  });

  test('runtime JSON normalizers handle valid and invalid values safely', () => {
    expect(asRecord({ a: 1 })).toEqual({ a: 1 });
    expect(asRecord(null)).toEqual({});
    expect(asRecord([1, 2])).toEqual({});
    expect(asRecord('str')).toEqual({});

    expect(asString('abc', 'fallback')).toBe('abc');
    expect(asString(123, 'fallback')).toBe('fallback');

    expect(asNullableString('ok')).toBe('ok');
    expect(asNullableString('   ')).toBeNull();
    expect(asNullableString(null)).toBeNull();

    expect(asNumber(12, 5)).toBe(12);
    expect(asNumber('3.5', 5)).toBe(3.5);
    expect(asNumber(0, 5)).toBe(0);
    expect(asNumber(null, 5)).toBe(5);
    expect(asNumber('', 5)).toBe(5);
    expect(asNumber(false, 5)).toBe(5);
    expect(asNumber(Number.NaN, 5)).toBe(5);

    expect(asNullableNumber(0)).toBe(0);
    expect(asNullableNumber('7')).toBe(7);
    expect(asNullableNumber('')).toBeNull();
    expect(asNullableNumber(null)).toBeNull();
    expect(asNullableNumber(true)).toBeNull();

    expect(asBoolean(true, false)).toBe(true);
    expect(asBoolean('true', false)).toBe(false);

    expect(asArray([1, 2])).toEqual([1, 2]);
    expect(asArray('not-array')).toEqual([]);

    expect(parseRetryAfter('12')).toBe(12);
    expect(parseRetryAfter('')).toBeUndefined();
    expect(parseRetryAfter(null)).toBeUndefined();

    const user = normalizePlatformUser({ id: 'u2', role: 'unknown' });
    expect(user.role).toBe('student');
    expect(user.grammaticalGender).toBe('neutral');
    expect(user.active).toBe(true);
    expect(user.timezone).toBe('Europe/Moscow');

    const ann = normalizeAnnotation({
      id: 'a1',
      kind: 'rect',
      geometry: { x: '0.1', y: 0.2, w: 0.3, h: 0.4 },
      comment_md: 'Ошибка знака',
    });
    expect(ann).toMatchObject({
      id: 'a1',
      kind: 'rect',
      geometry: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 },
      commentMd: 'Ошибка знака',
    });

    const att = normalizeAttachment({
      id: 'f1',
      question_id: 'q1',
      original_name: 'photo.jpg',
      mime_type: 'image/jpeg',
      size_bytes: '2048',
      url: '/api/media/f1',
      annotations: [{ id: 'a1', kind: 'pin', geometry: { x: 0.5, y: 0.5 }, commentMd: 'Ок' }],
    });
    expect(att).toMatchObject({
      id: 'f1',
      questionId: 'q1',
      originalName: 'photo.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 2048,
      url: '/api/media/f1',
    });
    expect(att.annotations).toHaveLength(1);
  });
});

describe('src/format.ts: formatFileSize', () => {
  test('formats bytes, kilobytes, megabytes, and invalid values in Russian', () => {
    expect(formatFileSize(0)).toBe('0 Б');
    expect(formatFileSize(-10)).toBe('0 Б');
    expect(formatFileSize(Number.NaN)).toBe('0 Б');
    expect(formatFileSize(Number.POSITIVE_INFINITY)).toBe('0 Б');
    expect(formatFileSize(512)).toBe('512 Б');
    expect(formatFileSize(1024)).toBe('1 КБ');
    expect(formatFileSize(1536)).toBe('2 КБ');
    expect(formatFileSize(1024 * 1024)).toBe('1,0 МБ');
    expect(formatFileSize(Math.round(2.5 * 1024 * 1024))).toBe('2,5 МБ');
  });
});
