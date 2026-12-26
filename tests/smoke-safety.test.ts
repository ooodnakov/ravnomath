import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createStorage } from '../server/shared/storage.ts';
import { handleMcpWebRequest } from '../server/mcp.ts';
import {
  buildMcpSmokeConfig,
  parseMcpSmokeArgs,
  runMcpSmoke,
} from '../scripts/mcp-smoke.ts';
import { redactSecrets } from '../scripts/smoke-output.ts';
import { parseS3SmokeArgs, runS3Smoke } from '../scripts/s3-smoke.ts';
import { createMigratedTestDb } from './helpers/db.ts';

process.env.NODE_ENV = 'test';

const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';
const VALID_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

const STUDENT_EMAIL = 'pii.student@example.test';
const STUDENT_NAME = 'Ученик Секретный';
const SECRET_ANSWER = 'СЕКРЕТНЫЙ_ОТВЕТ_УЧЕНИКА';
const SECRET_PHOTO_NAME = 'СЕКРЕТНЫЙ_СНИМОК_УЧЕНИКА.png';

interface FakeS3Request {
  method: string;
  pathname: string;
  search: string;
  contentType: string;
}

interface FakeS3State {
  failList: boolean;
  failObjectGet: boolean;
  failDeleteOnce: boolean;
}

function startFakeS3() {
  const objects = new Map<string, { body: Buffer; contentType: string }>();
  const requests: FakeS3Request[] = [];
  const state: FakeS3State = { failList: false, failObjectGet: false, failDeleteOnce: false };

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const contentType = req.headers.get('content-type') || '';
      requests.push({ method: req.method, pathname: url.pathname, search: url.search, contentType });

      if (req.method === 'GET' && url.searchParams.get('list-type') === '2') {
        if (state.failList) return new Response('AccessDenied', { status: 403 });
        return new Response('<ListBucketResult></ListBucketResult>', {
          status: 200,
          headers: { 'Content-Type': 'application/xml' },
        });
      }

      const objectKey = url.pathname;
      if (req.method === 'PUT') {
        const body = Buffer.from(await req.arrayBuffer());
        objects.set(objectKey, { body, contentType });
        return new Response(null, { status: 200 });
      }
      if (req.method === 'HEAD') {
        return new Response(null, { status: objects.has(objectKey) ? 200 : 404 });
      }
      if (req.method === 'GET') {
        if (state.failObjectGet) return new Response('InternalError', { status: 500 });
        const found = objects.get(objectKey);
        if (!found) return new Response(null, { status: 404 });
        const copy = new ArrayBuffer(found.body.byteLength);
        new Uint8Array(copy).set(found.body);
        return new Response(copy, {
          status: 200,
          headers: { 'Content-Type': found.contentType || 'application/octet-stream' },
        });
      }
      if (req.method === 'DELETE') {
        if (state.failDeleteOnce) {
          state.failDeleteOnce = false;
          return new Response('InternalError', { status: 500 });
        }
        objects.delete(objectKey);
        return new Response(null, { status: 204 });
      }
      return new Response('MethodNotAllowed', { status: 405 });
    },
  });

  return {
    state,
    requests,
    objects,
    endpoint: `http://127.0.0.1:${server.port}`,
    stop: () => server.stop(true),
  };
}

const S3_ACCESS_KEY = 's3-access-key-0123456789';
const S3_SECRET = 's3-secret-access-key-0123456789abcdef';

function s3Env(endpoint: string) {
  return {
    NODE_ENV: 'test',
    S3_ENDPOINT: endpoint,
    S3_BUCKET: 'anymath-smoke',
    S3_ACCESS_KEY_ID: S3_ACCESS_KEY,
    S3_SECRET_ACCESS_KEY: S3_SECRET,
    S3_REGION: 'us-east-1',
    S3_PREFIX: '_smoke-prefix',
    MEDIA_SIGNING_SECRET: 'test-signing-secret-0123456789abcdef',
  };
}

test('smoke CLI arguments gate writes and reviews explicitly and redact secrets', () => {
  const defaults = parseMcpSmokeArgs([]);
  assert.equal(defaults.write, false);
  assert.equal(defaults.review, false);
  assert.equal(defaults.help, false);

  const flags = parseMcpSmokeArgs([
    '--write',
    '--review',
    '--submission-id',
    'sub-1',
    '--review-status=needs_revision',
    '--review-comment',
    'Комментарий',
  ]);
  assert.equal(flags.write, true);
  assert.equal(flags.review, true);
  assert.equal(flags.submissionId, 'sub-1');
  assert.equal(flags.reviewStatus, 'needs_revision');
  assert.equal(flags.reviewComment, 'Комментарий');

  assert.throws(() => parseMcpSmokeArgs(['--write=1']), /Неизвестный аргумент/);
  assert.throws(() => parseMcpSmokeArgs(['--submission-id']), /требуется значение/);

  // Environment REVIEW is not an opt-in: only an explicit --review flag enables review.
  const env = { KEY: TUTOR_SECRET, SUBMISSION_ID: 'sub-env', REVIEW: '1' };
  const readOnly = buildMcpSmokeConfig(env, parseMcpSmokeArgs([]));
  assert.equal(readOnly.review, false);
  assert.equal(readOnly.write, false);
  assert.equal(readOnly.submissionId, 'sub-env');

  const envReviewWithoutFlag = buildMcpSmokeConfig(
    { KEY: TUTOR_SECRET, SUBMISSION_ID: 'sub-env', REVIEW: '1' },
    parseMcpSmokeArgs(['--write']),
  );
  assert.equal(envReviewWithoutFlag.review, false);

  assert.throws(
    () => buildMcpSmokeConfig({ KEY: TUTOR_SECRET }, parseMcpSmokeArgs(['--review'])),
    /SUBMISSION_ID/,
  );

  const review = buildMcpSmokeConfig(env, parseMcpSmokeArgs(['--review']));
  assert.equal(review.review, true);
  assert.equal(review.reviewStatus, 'in_review');

  assert.throws(() => buildMcpSmokeConfig({}, parseMcpSmokeArgs([])), /KEY не задан/);
  assert.throws(
    () => buildMcpSmokeConfig({ KEY: TUTOR_SECRET, BASE: 'ftp://example.test/api/mcp' }, parseMcpSmokeArgs([])),
    /http или https/,
  );
  assert.throws(
    () => buildMcpSmokeConfig(
      { KEY: TUTOR_SECRET },
      parseMcpSmokeArgs(['--review', '--submission-id', 's', '--review-status', 'bad']),
    ),
    /--review-status/,
  );

  assert.equal(parseS3SmokeArgs([]).write, false);
  assert.equal(parseS3SmokeArgs(['--write']).write, true);
  assert.throws(() => parseS3SmokeArgs(['--write=1']), /Неизвестный аргумент/);

  const key = 'secret-mcp-key-0123456789abcdef';
  const redacted = redactSecrets(
    `Authorization: Bearer ${key} https://x.test/api/mcp?key=${key}&token=abc user ${STUDENT_EMAIL} https://user:pass@x.test`,
    [key],
  );
  assert.equal(redacted.includes(key), false);
  assert.equal(redacted.includes(encodeURIComponent(key)), false);
  assert.equal(redacted.includes('Bearer secret'), false);
  assert.equal(redacted.includes('token=abc'), false);
  assert.equal(redacted.includes(STUDENT_EMAIL), false);
  assert.equal(redacted.includes('user:pass@'), false);
});

test('s3 smoke default check is non-mutating for S3 and reports health', async () => {
  const fake = startFakeS3();
  try {
    const logs: string[] = [];
    const result = await runS3Smoke({
      env: s3Env(fake.endpoint),
      forceFetchClient: true,
      log: (line) => logs.push(line),
    });
    assert.equal(result.driver, 's3');
    assert.equal(result.engine, 'sigv4-fetch');
    assert.equal(result.healthOk, true);
    assert.equal(result.wrote, false);
    assert.equal(fake.objects.size, 0);
    assert.ok(fake.requests.length >= 1);
    assert.deepEqual([...new Set(fake.requests.map((entry) => entry.method))], ['GET']);
    const listRequest = fake.requests[0];
    const query = new URLSearchParams(listRequest.search);
    assert.equal(query.get('list-type'), '2');
    assert.equal(query.get('max-keys'), '1');
    assert.equal(query.get('prefix'), '_smoke-prefix/');
    const joined = logs.join('\n');
    assert.equal(joined.includes(S3_SECRET), false);
    assert.equal(joined.includes(S3_ACCESS_KEY), false);
    assert.ok(joined.includes('Storage driver: s3'));

    // Health failure must fail fast and still never issue PUT/DELETE.
    fake.state.failList = true;
    const beforeFailCount = fake.requests.length;
    await assert.rejects(
      () => runS3Smoke({ env: s3Env(fake.endpoint), forceFetchClient: true, log: () => undefined }),
      /Storage health check failed/,
    );
    const failedRequests = fake.requests.slice(beforeFailCount);
    assert.ok(failedRequests.length >= 1);
    assert.deepEqual([...new Set(failedRequests.map((entry) => entry.method))], ['GET']);
    assert.equal(fake.objects.size, 0);
  } finally {
    await fake.stop();
  }
});

test('s3 smoke --write exercises disposable key and cleans up on success and errors', async () => {
  const fake = startFakeS3();
  try {
    const logs: string[] = [];
    const result = await runS3Smoke({
      env: s3Env(fake.endpoint),
      forceFetchClient: true,
      write: true,
      log: (line) => logs.push(line),
    });
    assert.equal(result.wrote, true);
    assert.equal(fake.objects.size, 0);
    const methods = fake.requests.map((entry) => entry.method);
    assert.ok(methods.includes('PUT'));
    assert.ok(methods.includes('HEAD'));
    assert.ok(methods.includes('GET'));
    assert.ok(methods.includes('DELETE'));
    const put = fake.requests.find((entry) => entry.method === 'PUT');
    assert.ok(put);
    assert.match(put.pathname, /^\/anymath-smoke\/_smoke-prefix\/_smoke\/[0-9a-f-]+\.txt$/);
    assert.equal(put.contentType, 'text/plain; charset=utf-8');
    const joined = logs.join('\n');
    assert.equal(joined.includes(S3_SECRET), false);
    assert.equal(joined.includes(S3_ACCESS_KEY), false);

    // Error after PUT: finally must delete the disposable object.
    fake.state.failObjectGet = true;
    const beforeGetError = fake.requests.length;
    await assert.rejects(
      () => runS3Smoke({
        env: s3Env(fake.endpoint),
        forceFetchClient: true,
        write: true,
        log: () => undefined,
      }),
      /S3 GET failed/,
    );
    assert.equal(fake.objects.size, 0);
    const errorRequests = fake.requests.slice(beforeGetError).map((entry) => entry.method);
    assert.ok(errorRequests.includes('PUT'));
    assert.ok(errorRequests.includes('DELETE'));

    // Error on DELETE: finally retries cleanup and leaves no object behind.
    fake.state.failObjectGet = false;
    fake.state.failDeleteOnce = true;
    const beforeDeleteError = fake.requests.length;
    await assert.rejects(
      () => runS3Smoke({
        env: s3Env(fake.endpoint),
        forceFetchClient: true,
        write: true,
        log: () => undefined,
      }),
      /S3 DELETE failed/,
    );
    assert.equal(fake.objects.size, 0);
    const deleteErrorRequests = fake.requests.slice(beforeDeleteError).map((entry) => entry.method);
    assert.equal(deleteErrorRequests.filter((method) => method === 'DELETE').length >= 2, true);
  } finally {
    await fake.stop();
  }
});

test('s3 smoke falls back to local storage without writes by default', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'anymath-smoke-s3-local-'));
  try {
    const logs: string[] = [];
    const result = await runS3Smoke({
      env: { NODE_ENV: 'test', UPLOAD_DIR: dir },
      log: (line) => logs.push(line),
    });
    assert.equal(result.driver, 'local');
    assert.equal(result.healthOk, true);
    assert.equal(result.wrote, false);
    assert.deepEqual(readdirSync(dir), []);
    assert.ok(logs.some((line) => line.includes('Storage driver: local')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

async function createMcpSmokeEnv() {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-smoke-mcp-'));
  const storage = createStorage({ uploadDir, signingSecret: TUTOR_SECRET, isDev: true });
  const studentId = randomUUID();
  const homeworkId = 'hw-smoke-safety';
  const submissionId = randomUUID();
  const attachmentId = randomUUID();

  await storage.put('smoke/solution.png', VALID_PNG, { contentType: 'image/png' });
  await sql`
    INSERT INTO users (id, email, password_hash, full_name, role, active)
    VALUES (${studentId}, ${STUDENT_EMAIL}, 'hash', ${STUDENT_NAME}, 'student', true)
  `;
  await sql`
    INSERT INTO homework (id, title, data)
    VALUES (${homeworkId}, 'Smoke работа', ${JSON.stringify({
      title: 'Smoke работа',
      description: 'Работа для проверки дымового скрипта',
      questions: [
        {
          id: 'q1',
          type: 'open',
          topic: 'Алгебра',
          prompt: 'Объясните решение',
          maxPoints: 2,
          rubric: '2 балла за объяснение',
        },
      ],
    })}::jsonb)
  `;
  await sql`
    INSERT INTO submissions (id, homework_id, student_id, answers, results, status, comments)
    VALUES (
      ${submissionId},
      ${homeworkId},
      ${studentId},
      ${JSON.stringify({ q1: SECRET_ANSWER })}::jsonb,
      '{"q1":false}'::jsonb,
      'submitted',
      '{"q1":"СЕКРЕТНЫЙ_КОММЕНТАРИЙ"}'::jsonb
    )
  `;
  await sql`
    INSERT INTO submission_attachments
      (id, submission_id, homework_id, uploader_id, storage_key, original_name, mime_type, size_bytes)
    VALUES (
      ${attachmentId},
      ${submissionId},
      ${homeworkId},
      ${studentId},
      'smoke/solution.png',
      ${SECRET_PHOTO_NAME},
      'image/png',
      ${VALID_PNG.length}
    )
  `;

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request) => handleMcpWebRequest({ request, sql, key: TUTOR_SECRET, storage }),
  });

  return {
    db,
    sql,
    endpoint: `http://127.0.0.1:${server.port}/api/mcp`,
    submissionId,
    attachmentId,
    async cleanup() {
      await server.stop(true);
      await db.close();
      rmSync(uploadDir, { recursive: true, force: true });
    },
  };
}

test('mcp smoke reads work, notes, and submission photos without mutation or PII output', async () => {
  const env = await createMcpSmokeEnv();
  try {
    // The SDK validates nested structured output against the advertised JSON schema.
    await env.sql`INSERT INTO notes (id, title, content) VALUES ('n1', 'Дроби', 'Пример')`;
    await env.sql`INSERT INTO textbooks (id, title) VALUES ('t1', 'Математика')`;
    await env.sql`INSERT INTO note_textbooks (note_id, textbook_id) VALUES ('n1', 't1')`;
    const logs: string[] = [];
    const config = buildMcpSmokeConfig(
      {
        BASE: env.endpoint,
        KEY: TUTOR_SECRET,
        SUBMISSION_ID: env.submissionId,
        REVIEW: '1',
      },
      parseMcpSmokeArgs([]),
    );
    const result = await runMcpSmoke({ ...config, log: (line) => logs.push(line) });
    assert.equal(result.toolCount > 0, true);
    assert.equal(result.homeworks, 1);
    assert.equal(result.submissions, 1);
    assert.equal(result.notes, 1);
    assert.equal(result.submissionChecked, true);
    assert.equal(result.photosChecked, true);
    assert.equal(result.wroteHomework, false);
    assert.equal(result.wroteNote, false);
    assert.equal(result.reviewStatus, undefined);

    const joined = logs.join('\n');
    assert.ok(joined.includes('Инструменты:'));
    assert.ok(joined.includes('list_homeworks'));
    assert.ok(joined.includes('get_submission: ok'));
    assert.ok(joined.includes('get_submission_photos {limit: 2}: снимков 1, image-блоков 1'));
    assert.equal(joined.includes(TUTOR_SECRET), false);
    assert.equal(joined.includes(STUDENT_EMAIL), false);
    assert.equal(joined.includes(STUDENT_NAME), false);
    assert.equal(joined.includes(SECRET_ANSWER), false);
    assert.equal(joined.includes(SECRET_PHOTO_NAME), false);
    assert.equal(joined.includes('/api/media/'), false);

    const [submission] = await env.sql<{ status: string }>`
      SELECT status FROM submissions WHERE id = ${env.submissionId}
    `;
    assert.equal(submission.status, 'submitted');
    const reviewRows = await env.sql`SELECT id FROM submission_reviews WHERE submission_id = ${env.submissionId}`;
    assert.equal(reviewRows.length, 0);
    const hwRows = await env.sql`SELECT id FROM homework`;
    assert.equal(hwRows.length, 1);
    const noteRows = await env.sql`SELECT id FROM notes`;
    assert.deepEqual(noteRows.map((row) => row.id), ['n1']);
  } finally {
    await env.cleanup();
  }
}, 60_000);

test('mcp smoke --write cleans disposable data, recovers from failures, and gates review', async () => {
  const env = await createMcpSmokeEnv();
  try {
    const baseConfig = buildMcpSmokeConfig(
      { BASE: env.endpoint, KEY: TUTOR_SECRET, SUBMISSION_ID: env.submissionId },
      parseMcpSmokeArgs([]),
    );

    // 1. Explicit --write lifecycle leaves no homework or note behind.
    const writeLogs: string[] = [];
    const writeResult = await runMcpSmoke({
      ...baseConfig,
      write: true,
      log: (line) => writeLogs.push(line),
    });
    assert.equal(writeResult.wroteHomework, true);
    assert.equal(writeResult.wroteNote, true);
    assert.equal(writeResult.reviewStatus, undefined);
    const [hwAfterWrite] = await env.sql<{ cnt: number }>`SELECT COUNT(*)::int AS cnt FROM homework`;
    assert.equal(Number(hwAfterWrite.cnt), 1);
    const [noteAfterWrite] = await env.sql<{ cnt: number }>`SELECT COUNT(*)::int AS cnt FROM notes`;
    assert.equal(Number(noteAfterWrite.cnt), 0);
    const writeJoined = writeLogs.join('\n');
    assert.equal(writeJoined.includes(TUTOR_SECRET), false);
    assert.equal(writeJoined.includes(STUDENT_EMAIL), false);
    assert.equal(writeJoined.includes(STUDENT_NAME), false);

    // 2. Failure after publish_homework: finally deletes the created homework.
    let threwOnPublish = false;
    const failureLogs: string[] = [];
    await assert.rejects(
      () => runMcpSmoke({
        ...baseConfig,
        write: true,
        log: (line) => {
          failureLogs.push(line);
          if (!threwOnPublish && line.includes('publish_homework')) {
            threwOnPublish = true;
            throw new Error('simulated log failure');
          }
        },
      }),
      /simulated log failure/,
    );
    assert.equal(threwOnPublish, true);
    const [hwAfterFailure] = await env.sql<{ cnt: number }>`SELECT COUNT(*)::int AS cnt FROM homework`;
    assert.equal(Number(hwAfterFailure.cnt), 1);
    assert.ok(failureLogs.some((line) => line.includes('cleanup_homework: удалено')));

    // 3. Failure after publish_note: finally deletes the created note.
    let threwOnNote = false;
    const noteFailureLogs: string[] = [];
    await assert.rejects(
      () => runMcpSmoke({
        ...baseConfig,
        write: true,
        log: (line) => {
          noteFailureLogs.push(line);
          if (!threwOnNote && line.includes('publish_note')) {
            threwOnNote = true;
            throw new Error('simulated note failure');
          }
        },
      }),
      /simulated note failure/,
    );
    assert.equal(threwOnNote, true);
    const [noteAfterFailure] = await env.sql<{ cnt: number }>`SELECT COUNT(*)::int AS cnt FROM notes`;
    assert.equal(Number(noteAfterFailure.cnt), 0);
    assert.ok(noteFailureLogs.some((line) => line.includes('cleanup_note: удалено')));

    // 4. Reading without --review never changes submission status.
    const [beforeReview] = await env.sql<{ status: string }>`
      SELECT status FROM submissions WHERE id = ${env.submissionId}
    `;
    assert.equal(beforeReview.status, 'submitted');

    // 5. --review is the explicit gate; output must not leak the summary comment or email.
    const reviewComment = `Ответ ученику ${STUDENT_EMAIL}`;
    const reviewLogs: string[] = [];
    const reviewConfig = buildMcpSmokeConfig(
      { BASE: env.endpoint, KEY: TUTOR_SECRET },
      parseMcpSmokeArgs([
        '--review',
        '--submission-id',
        env.submissionId,
        '--review-status',
        'needs_revision',
        '--review-comment',
        reviewComment,
      ]),
    );
    const reviewResult = await runMcpSmoke({
      ...reviewConfig,
      log: (line) => reviewLogs.push(line),
    });
    assert.equal(reviewResult.reviewStatus, 'needs_revision');
    assert.equal(reviewResult.submissionChecked, true);
    const [afterReview] = await env.sql<{ status: string; summary_comment: string }>`
      SELECT status, summary_comment FROM submissions WHERE id = ${env.submissionId}
    `;
    assert.equal(afterReview.status, 'needs_revision');
    assert.equal(afterReview.summary_comment, reviewComment);
    const reviewJoined = reviewLogs.join('\n');
    assert.equal(reviewJoined.includes(TUTOR_SECRET), false);
    assert.equal(reviewJoined.includes(STUDENT_EMAIL), false);
    assert.equal(reviewJoined.includes(reviewComment), false);
  } finally {
    await env.cleanup();
  }
}, 90_000);
