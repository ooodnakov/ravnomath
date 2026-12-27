import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createMigratedTestDb } from './helpers/db.ts';
import { createApp } from '../server/app-hono.ts';
import { evaluateExtractedAnswer } from '../server/modules/ocr.ts';
import type { FlattenedQuestion } from '../lib.ts';
import { createRequester } from './helpers/http.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';
const OCR_SECRET = 'test-ocr-worker-secret-0123456789abcdef01';

const VALID_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

async function makeEnv(ocrWorkerSecret: string | undefined = OCR_SECRET) {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-ocr-test-'));
  const app = createApp({
    sql,
    adminSecret: ADMIN_SECRET,
    tutorSecret: TUTOR_SECRET,
    ocrWorkerSecret,
    uploadDir,
    isDev: false,
  });

  const req = createRequester(app);

  async function bootstrap() {
    const adminReg = await req('POST', '/api/auth/register', {
      body: { email: 'admin@ocr.local', password: 'password123', fullName: 'Администратор' },
    });
    assert.equal(adminReg.status, 201);

    const teacherInv = await req('POST', '/api/teacher/invites', {
      cookie: adminReg.cookie,
      body: { role: 'teacher', maxUses: 5 },
    });
    const teacher1 = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacher1@ocr.local',
        password: 'password123',
        fullName: 'Учитель Первый',
        inviteCode: teacherInv.json.code,
      },
    });
    const teacher2 = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacher2@ocr.local',
        password: 'password123',
        fullName: 'Учитель Второй',
        inviteCode: teacherInv.json.code,
      },
    });

    const studentInv = await req('POST', '/api/teacher/invites', {
      cookie: teacher1.cookie,
      body: { role: 'student', maxUses: 5 },
    });
    const student = await req('POST', '/api/auth/register', {
      body: {
        email: 'student@ocr.local',
        password: 'password123',
        fullName: 'Ученик Тестовый',
        inviteCode: studentInv.json.code,
      },
    });

    const hwRes = await req('POST', '/api/teacher/homework', {
      cookie: teacher1.cookie,
      body: {
        title: 'Домашняя по фото',
        description: 'Сдача одним набором фото',
        questions: [
          { id: 'q1', type: 'number', prompt: 'Вычислите $2 + 3$', answer: 5, topic: 'Сложение' },
          { id: 'q2', type: 'fraction', prompt: 'Сократите $\\frac{4}{8}$', answer: '1/2', topic: 'Дроби' },
          { id: 'q3', type: 'expression', prompt: 'Упростите $x + x + 4$', answer: '2(x + 2)', topic: 'Алгебра' },
          {
            id: 'q4',
            type: 'open',
            prompt: 'Докажите неравенство',
            maxPoints: 2,
            rubric: 'Полный балл за строгое доказательство',
            topic: 'Неравенства',
          },
        ],
      },
    });
    assert.equal(hwRes.status, 201);

    const asgnRes = await req('POST', '/api/teacher/assignments', {
      cookie: teacher1.cookie,
      body: {
        studentId: student.json.user.id,
        homeworkId: hwRes.json.id,
      },
    });
    assert.equal(asgnRes.status, 201);

    return {
      teacher1,
      teacher2,
      student,
      homeworkId: hwRes.json.id as string,
      assignmentId: asgnRes.json.assignment.id as string,
    };
  }

  return {
    app,
    sql,
    req,
    bootstrap,
    cleanup: async () => {
      await db.close();
      rmSync(uploadDir, { recursive: true, force: true });
    },
  };
}

test('evaluateExtractedAnswer checks number, fraction, expression, choice, and open accurately', () => {
  const qNum: FlattenedQuestion = {
    id: '1',
    type: 'number',
    prompt: 'p',
    answer: 2.5,
    number: '1',
    displayNumber: '1',
  };
  assert.equal(evaluateExtractedAnswer(qNum, '2,5'), true);
  assert.equal(evaluateExtractedAnswer(qNum, '$\\frac{5}{2}$'), true);
  assert.equal(evaluateExtractedAnswer(qNum, '2 1/2'), true);
  assert.equal(evaluateExtractedAnswer(qNum, '$2\\frac{1}{2}$'), true);
  assert.equal(evaluateExtractedAnswer(qNum, 'x = 2,5'), true);
  assert.equal(evaluateExtractedAnswer(qNum, 'Ответ: $x_1 = 2\\frac{1}{2}$'), true);
  assert.equal(evaluateExtractedAnswer(qNum, '3'), false);
  assert.equal(evaluateExtractedAnswer(qNum, null), null);

  const qBigNum: FlattenedQuestion = {
    id: '1b',
    type: 'number',
    prompt: 'p',
    answer: 1200,
    number: '1б',
    displayNumber: '1б',
  };
  assert.equal(evaluateExtractedAnswer(qBigNum, '1 200'), true);
  assert.equal(evaluateExtractedAnswer(qBigNum, '$1\\,200$'), true);
  assert.equal(evaluateExtractedAnswer(qBigNum, '$1\\ 200$'), true);
  assert.equal(evaluateExtractedAnswer(qBigNum, 'Ответ: 1\u00a0200'), true);

  const qNegNum: FlattenedQuestion = {
    id: '1c',
    type: 'number',
    prompt: 'p',
    answer: -2.75,
    number: '1в',
    displayNumber: '1в',
  };
  assert.equal(evaluateExtractedAnswer(qNegNum, '-2 3/4'), true);
  assert.equal(evaluateExtractedAnswer(qNegNum, '$-2\\dfrac{3}{4}$'), true);
  assert.equal(evaluateExtractedAnswer(qNegNum, 'x = \u22122 3/4'), true);
  assert.equal(evaluateExtractedAnswer(qNegNum, '-1 1/4'), false);

  const qFrac: FlattenedQuestion = {
    id: '2',
    type: 'fraction',
    prompt: 'p',
    answer: '1/2',
    number: '2',
    displayNumber: '2',
  };
  assert.equal(evaluateExtractedAnswer(qFrac, '$\\frac{2}{4}$'), true);
  assert.equal(evaluateExtractedAnswer(qFrac, '3/6'), true);
  assert.equal(evaluateExtractedAnswer(qFrac, 'x = 2/4'), true);
  assert.equal(evaluateExtractedAnswer(qFrac, '1/3'), false);

  const qMixedFrac: FlattenedQuestion = {
    id: '2b',
    type: 'fraction',
    prompt: 'p',
    answer: '7/3',
    number: '2б',
    displayNumber: '2б',
  };
  assert.equal(evaluateExtractedAnswer(qMixedFrac, '2 1/3'), true);
  assert.equal(evaluateExtractedAnswer(qMixedFrac, '$2\\frac{1}{3}$'), true);
  assert.equal(evaluateExtractedAnswer(qMixedFrac, 'Ответ: $x = 2\\dfrac{2}{6}$'), true);
  assert.equal(evaluateExtractedAnswer(qMixedFrac, '-2 1/3'), false);

  const qNegMixedFrac: FlattenedQuestion = {
    id: '2c',
    type: 'fraction',
    prompt: 'p',
    answer: '-7/5',
    number: '2в',
    displayNumber: '2в',
  };
  assert.equal(evaluateExtractedAnswer(qNegMixedFrac, '-1 2/5'), true);
  assert.equal(evaluateExtractedAnswer(qNegMixedFrac, '$-1\\dfrac{2}{5}$'), true);
  assert.equal(evaluateExtractedAnswer(qNegMixedFrac, '1 2/5'), false);

  const qExpr: FlattenedQuestion = {
    id: '3',
    type: 'expression',
    prompt: 'p',
    answer: '2(x + 2)',
    number: '3',
    displayNumber: '3',
  };
  assert.equal(evaluateExtractedAnswer(qExpr, '$2x + 4$'), true);
  assert.equal(evaluateExtractedAnswer(qExpr, '2x + 5'), false);
  // Variable prefix stripping must NOT alter expression grading
  assert.equal(evaluateExtractedAnswer(qExpr, 'y = 2x + 4'), false);

  const qHugeExpr: FlattenedQuestion = {
    id: '3b',
    type: 'expression',
    prompt: 'p',
    answer: '1001^1001 + 999^999',
    number: '3б',
    displayNumber: '3б',
  };
  assert.equal(evaluateExtractedAnswer(qHugeExpr, '$1001^{1001} + 999^{999}$'), true);

  const qChoice: FlattenedQuestion = {
    id: '4',
    type: 'choice',
    prompt: 'p',
    options: ['$\\frac{3}{4}$', '$\\frac{2}{3}$'],
    answer: '$\\frac{3}{4}$',
    number: '4',
    displayNumber: '4',
  };
  assert.equal(evaluateExtractedAnswer(qChoice, '\\frac{3}{4}'), true);
  assert.equal(evaluateExtractedAnswer(qChoice, '\\frac{2}{3}'), false);

  const qOpen: FlattenedQuestion = { id: '5', type: 'open', prompt: 'p', number: '5', displayNumber: '5' };
  assert.equal(evaluateExtractedAnswer(qOpen, 'ч.т.д.'), null);
});

test('whole-work photo-only assignment submission + pull-worker OCR pipeline end-to-end', async () => {
  const env = await makeEnv();
  try {
    const { teacher1, teacher2, student, assignmentId } = await env.bootstrap();

    // Upload 2 whole-work pages (questionId = '')
    const attIds: string[] = [];
    for (let i = 1; i <= 2; i += 1) {
      const fd = new FormData();
      fd.set('assignmentId', assignmentId);
      fd.set('questionId', '');
      fd.set('file', new File([VALID_PNG], `page-${i}.png`, { type: 'image/png' }));
      const up = await env.req('POST', '/api/media/upload', { cookie: student.cookie, formData: fd });
      assert.equal(up.status, 201);
      attIds.push(up.json.attachment.id);
    }

    // Submit assignment purely with whole-work photos and empty answers object!
    const subRes = await env.req('POST', `/api/assignments/${assignmentId}/submit`, {
      cookie: student.cookie,
      body: { answers: {}, skipped: [], attachmentIds: attIds },
    });
    assert.equal(subRes.status, 201);
    const submissionId = subRes.json.submission.id as string;

    // In-process job worker must drain notification jobs without claiming or failing ocr_homework
    let drained: Awaited<ReturnType<typeof env.app.deps.jobs.processNext>>;
    while ((drained = await env.app.deps.jobs.processNext()) !== null) {
      assert.notEqual(drained.queue, 'ocr_homework');
    }
    const pendingOcrJobs = await env.sql<{ status: string }>`
      SELECT status FROM jobs WHERE queue = 'ocr_homework'
    `;
    assert.equal(pendingOcrJobs.length, 1);
    assert.equal(pendingOcrJobs[0].status, 'pending');

    // Worker auth checks
    const noAuth = await env.req('POST', '/api/worker/ocr/claim', { body: {} });
    assert.equal(noAuth.status, 401);
    const badAuth = await env.req('POST', '/api/worker/ocr/claim', {
      bearer: 'wrong-secret-0123456789abcdef0123456789ab',
      body: {},
    });
    assert.equal(badAuth.status, 401);

    // Worker claims OCR job
    const claimRes = await env.req('POST', '/api/worker/ocr/claim', {
      bearer: OCR_SECRET,
      body: { workerId: 'gpu-worker-1', model: 'vision-vlm-test', gpuFreeMb: 14800 },
    });
    assert.equal(claimRes.status, 200);
    assert.ok(claimRes.json.job);
    const claimed = claimRes.json.job;
    assert.equal(claimed.submissionId, submissionId);
    assert.equal(claimed.attachments.length, 2);
    assert.equal(claimed.questions.length, 4);

    // Verify answer keys and rubrics are NEVER leaked to the OCR worker
    for (const q of claimed.questions) {
      assert.equal(q.answer, undefined);
      assert.equal(q.rubric, undefined);
      assert.equal(q.modelAnswer, undefined);
    }

    // Worker downloads the first attachment via signed URL
    const dlUrl = new URL(claimed.attachments[0].downloadUrl);
    const dlRes = await env.req('GET', `${dlUrl.pathname}${dlUrl.search}`);
    assert.equal(dlRes.status, 200);
    assert.equal(dlRes.buffer?.subarray(0, 4).toString('hex'), '89504e47');

    // Teacher OCR status shows worker online and 1 processing run
    const statusRes = await env.req('GET', '/api/teacher/ocr/status', { cookie: teacher1.cookie });
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.json.configured, true);
    assert.equal(statusRes.json.workerOnline, true);
    assert.equal(statusRes.json.workerId, 'gpu-worker-1');
    assert.equal(statusRes.json.processingCount, 1);

    // Heartbeat extends lock
    const hbRes = await env.req('POST', `/api/worker/ocr/${claimed.id}/heartbeat`, {
      bearer: OCR_SECRET,
      body: { workerId: 'gpu-worker-1', model: 'vision-vlm-test', gpuFreeMb: 2100 },
    });
    assert.equal(hbRes.status, 200);

    // Worker submits complete OCR payload (including multi-page split on q4 & [0..1000] bbox_2d & bogus ids)
    const completeRes = await env.req('POST', `/api/worker/ocr/${claimed.id}/complete`, {
      bearer: OCR_SECRET,
      body: {
        workerId: 'gpu-worker-1',
        model: 'vision-vlm-test',
        durationMs: 11200,
        matches: [
          {
            questionId: 'q1',
            writtenLabel: '№1',
            solutionMd: '$2 + 3 = 5$',
            extractedAnswer: '5',
            confidence: 'high',
            regions: [{ attachmentId: attIds[0], pageIndex: 0, bbox_2d: [40, 20, 760, 320] }],
          },
          {
            questionId: 'q2',
            writtenLabel: '№2',
            solutionMd: '$\\frac{4}{8} = \\frac{1}{3}$',
            extractedAnswer: '\\frac{1}{3}',
            confidence: 'medium',
            issues: 'Ученик ошибся при сокращении',
            regions: [{ attachmentId: attIds[0], pageIndex: 0, bbox_2d: [40, 350, 760, 680] }],
          },
          {
            questionId: 'q3',
            writtenLabel: '№3',
            solutionMd: '$x + x + 4 = 2x + 4$',
            extractedAnswer: '$2x + 4$',
            confidence: 'high',
            regions: [{ attachmentId: attIds[1], pageIndex: 0, bbox_2d: [50, 30, 800, 420] }],
          },
          {
            questionId: 'q4',
            writtenLabel: '№4',
            solutionMd: 'Начало доказательства',
            extractedAnswer: null,
            confidence: 'high',
            regions: [{ attachmentId: attIds[0], pageIndex: 0, bbox_2d: [40, 700, 800, 960] }],
          },
          {
            questionId: 'q4',
            writtenLabel: '',
            solutionMd: 'Окончание доказательства, ч.т.д.',
            extractedAnswer: null,
            confidence: 'medium',
            regions: [{ attachmentId: attIds[1], pageIndex: 0, bbox_2d: [50, 450, 800, 920] }],
          },
          {
            questionId: 'unknown-question',
            writtenLabel: '№99',
            solutionMd: 'Ignored',
            regions: [{ attachmentId: 'fake-att', bbox_2d: [0, 0, 100, 100] }],
          },
        ],
        rawPages: [
          { attachmentId: attIds[0], pageIndex: 0, text: 'Page 1 summary', durationMs: 5400 },
          { attachmentId: attIds[1], pageIndex: 0, text: 'Page 2 summary', durationMs: 5800 },
        ],
      },
    });
    assert.equal(completeRes.status, 200);
    assert.equal(completeRes.json.matchedCount, 4);

    // Teacher detail view includes OCR matches, server autoCheck, normalized [0..1] regions, and merged q4
    const detailRes = await env.req('GET', `/api/teacher/submissions/${submissionId}`, {
      cookie: teacher1.cookie,
    });
    assert.equal(detailRes.status, 200);
    const detailSub = detailRes.json.submission;
    assert.equal(detailSub.ocrWorkerOnline, true);
    assert.equal(detailSub.ocr.status, 'done');
    assert.equal(detailSub.ocr.matches.length, 4);

    const byId = new Map<string, any>(detailSub.ocr.matches.map((m: any) => [m.questionId, m]));
    assert.equal(byId.get('q1').autoCheck, true);
    assert.equal(byId.get('q1').regions[0].x, 0.04);
    assert.equal(byId.get('q1').regions[0].w, 0.72);
    assert.equal(byId.get('q2').autoCheck, false);
    assert.equal(byId.get('q3').autoCheck, true);
    assert.equal(byId.get('q4').autoCheck, null);
    assert.equal(byId.get('q4').regions.length, 2);
    assert.ok(byId.get('q4').solutionMd.includes('Начало доказательства'));
    assert.ok(byId.get('q4').solutionMd.includes('Окончание доказательства'));

    // Student original results were NOT mutated by OCR autoCheck
    assert.equal(detailSub.results.q1, null);
    assert.equal(detailSub.autoScore, 0);

    // Review queue reflects ocrStatus = 'done'
    const queueRes = await env.req('GET', '/api/teacher/review-queue', { cookie: teacher1.cookie });
    assert.equal(queueRes.status, 200);
    const qItem = queueRes.json.items.find((it: any) => it.id === submissionId);
    assert.equal(qItem.ocrStatus, 'done');

    // RBAC on teacher rerun endpoint
    const forbiddenRerun = await env.req('POST', `/api/teacher/submissions/${submissionId}/ocr/rerun`, {
      cookie: teacher2.cookie,
    });
    assert.equal(forbiddenRerun.status, 403);

    const rerunRes = await env.req('POST', `/api/teacher/submissions/${submissionId}/ocr/rerun`, {
      cookie: teacher1.cookie,
    });
    assert.equal(rerunRes.status, 202);
    assert.equal(rerunRes.json.ocr.status, 'queued');

    // Claim rerun job and fail it to verify retry/fail path
    const claim2 = await env.req('POST', '/api/worker/ocr/claim', {
      bearer: OCR_SECRET,
      body: { workerId: 'gpu-worker-1' },
    });
    assert.equal(claim2.status, 200);
    assert.ok(claim2.json.job);
    const failRes = await env.req('POST', `/api/worker/ocr/${claim2.json.job.id}/fail`, {
      bearer: OCR_SECRET,
      body: { error: 'CUDA OOM test' },
    });
    assert.equal(failRes.status, 200);
    assert.equal(failRes.json.status, 'queued'); // attempt 1 < maxAttempts 3 -> re-queued
  } finally {
    await env.cleanup();
  }
});

test('whole-work uploader allows more than 10 files (up to 20) in questionId="" slot', async () => {
  const env = await makeEnv();
  try {
    const { student, assignmentId } = await env.bootstrap();
    for (let i = 1; i <= 12; i += 1) {
      const fd = new FormData();
      fd.set('assignmentId', assignmentId);
      fd.set('questionId', '');
      fd.set('file', new File([VALID_PNG], `sheet-${i}.png`, { type: 'image/png' }));
      const up = await env.req('POST', '/api/media/upload', { cookie: student.cookie, formData: fd });
      assert.equal(up.status, 201, `expected upload #${i} to succeed`);
    }
  } finally {
    await env.cleanup();
  }
});

test('worker endpoints return 503 when OCR_WORKER_SECRET is unconfigured', async () => {
  const env = await makeEnv('');
  try {
    const res = await env.req('POST', '/api/worker/ocr/claim', {
      bearer: OCR_SECRET,
      body: {},
    });
    assert.equal(res.status, 503);
  } finally {
    await env.cleanup();
  }
});

test('multi-worker OCR status tracks multiple workers, gpu_busy ping, aggregates, and teacher RBAC', async () => {
  const env = await makeEnv();
  try {
    const { teacher1, teacher2, student, assignmentId } = await env.bootstrap();

    // Upload 1 whole-work image and submit so an OCR job is queued
    const fd = new FormData();
    fd.set('assignmentId', assignmentId);
    fd.set('questionId', '');
    fd.set('file', new File([VALID_PNG], 'sheet-1.png', { type: 'image/png' }));
    const up = await env.req('POST', '/api/media/upload', { cookie: student.cookie, formData: fd });
    assert.equal(up.status, 201);
    const attId = up.json.attachment.id as string;

    const subRes = await env.req('POST', `/api/assignments/${assignmentId}/submit`, {
      cookie: student.cookie,
      body: { answers: {}, skipped: [], attachmentIds: [attId] },
    });
    assert.equal(subRes.status, 201);
    const submissionId = subRes.json.submission.id as string;

    // Worker 1 claims the job (processing)
    const claim1 = await env.req('POST', '/api/worker/ocr/claim', {
      bearer: OCR_SECRET,
      body: {
        workerId: 'gpu-home-4080',
        model: 'Qwen4-35B-A3B-UD-IQ4_XS',
        gpuFreeMb: 14800,
        gpuTotalMb: 16376,
      },
    });
    assert.equal(claim1.status, 200);
    assert.ok(claim1.json.job);
    const jobId = claim1.json.job.id as string;

    // Worker 2 reports gpu_busy via /ping without claiming
    const ping2 = await env.req('POST', '/api/worker/ocr/ping', {
      bearer: OCR_SECRET,
      body: {
        workerId: 'gpu-office-4090',
        model: 'Qwen4-35B-A3B-UD-IQ4_XS',
        gpuFreeMb: 3800,
        gpuTotalMb: 24576,
        state: 'gpu_busy',
      },
    });
    assert.equal(ping2.status, 200);

    // Worker 3 polls /claim when queue is empty (idle)
    const claim3 = await env.req('POST', '/api/worker/ocr/claim', {
      bearer: OCR_SECRET,
      body: {
        workerId: 'gpu-laptop',
        model: 'Qwen4-35B-A3B-IQ3_XXS',
        gpuFreeMb: 7100,
        gpuTotalMb: 8192,
      },
    });
    assert.equal(claim3.status, 200);
    assert.equal(claim3.json.job, null);

    // Teacher 1 sees all 3 workers online with exact states & sorting: processing -> idle -> gpu_busy
    const st1 = await env.req('GET', '/api/teacher/ocr/status', { cookie: teacher1.cookie });
    assert.equal(st1.status, 200);
    assert.equal(st1.json.workerOnline, true);
    assert.equal(st1.json.onlineWorkersCount, 3);
    assert.equal(st1.json.totalWorkersCount, 3);
    assert.equal(st1.json.workers.length, 3);
    assert.equal(st1.json.workers[0].workerId, 'gpu-home-4080');
    assert.equal(st1.json.workers[0].state, 'processing');
    assert.equal(st1.json.workers[0].currentSubmissionId, submissionId);
    assert.equal(st1.json.workers[0].gpuTotalMb, 16376);
    assert.equal(st1.json.workers[1].workerId, 'gpu-laptop');
    assert.equal(st1.json.workers[1].state, 'idle');
    assert.equal(st1.json.workers[2].workerId, 'gpu-office-4090');
    assert.equal(st1.json.workers[2].state, 'gpu_busy');

    // Teacher 2 (unlinked) sees fleet health, but NEVER sees teacher 1's runs or active submission details
    const st2 = await env.req('GET', '/api/teacher/ocr/status', { cookie: teacher2.cookie });
    assert.equal(st2.status, 200);
    assert.equal(st2.json.onlineWorkersCount, 3);
    assert.equal(st2.json.summary.totalRuns, 0);
    assert.equal(st2.json.recentRuns.length, 0);
    assert.equal(st2.json.workers[0].currentSubmissionId, null);
    assert.equal(st2.json.workers[0].currentHomeworkTitle, null);

    // Worker 1 completes the job -> transitions to idle and populates summary + per-worker stats
    const doneRes = await env.req('POST', `/api/worker/ocr/${jobId}/complete`, {
      bearer: OCR_SECRET,
      body: {
        workerId: 'gpu-home-4080',
        model: 'Qwen4-35B-A3B-UD-IQ4_XS',
        gpuFreeMb: 14900,
        gpuTotalMb: 16376,
        durationMs: 9200,
        matches: [
          {
            questionId: 'q1',
            writtenLabel: '№1',
            solutionMd: '$2 + 3 = 5$',
            extractedAnswer: '5',
            confidence: 'high',
            regions: [{ attachmentId: attId, pageIndex: 0, bbox_2d: [50, 50, 500, 400] }],
          },
        ],
        rawPages: [{ attachmentId: attId, pageIndex: 0, text: 'Sheet 1', durationMs: 9000 }],
      },
    });
    assert.equal(doneRes.status, 200);

    const stAfter = await env.req('GET', '/api/teacher/ocr/status', { cookie: teacher1.cookie });
    assert.equal(stAfter.status, 200);
    assert.equal(stAfter.json.processingCount, 0);
    assert.equal(stAfter.json.summary.doneRuns, 1);
    assert.equal(stAfter.json.summary.totalPages, 1);
    assert.equal(stAfter.json.summary.totalMatches, 1);
    assert.equal(stAfter.json.summary.avgDurationMs, 9200);
    assert.equal(stAfter.json.summary.avgPageMs, 9000);
    assert.equal(stAfter.json.summary.successRate, 100);
    assert.equal(stAfter.json.recentRuns.length, 1);
    assert.equal(stAfter.json.recentRuns[0].workerId, 'gpu-home-4080');
    assert.equal(stAfter.json.recentRuns[0].pagesCount, 1);
    const w1 = stAfter.json.workers.find((w: any) => w.workerId === 'gpu-home-4080');
    assert.equal(w1.state, 'idle');
    assert.equal(w1.currentSubmissionId, null);
    assert.equal(w1.stats.doneCount, 1);
    assert.equal(w1.stats.pagesProcessed, 1);
    assert.equal(w1.stats.avgDurationMs, 9200);
  } finally {
    await env.cleanup();
  }
});

test('stale OCR heartbeat and terminal updates are rejected after a re-claim while legacy clients keep working', async () => {
  const env = await makeEnv();
  try {
    const { student, assignmentId } = await env.bootstrap();
    const fd = new FormData();
    fd.set('assignmentId', assignmentId);
    fd.set('questionId', '');
    fd.set('file', new File([VALID_PNG], 'claim-sheet.png', { type: 'image/png' }));
    const up = await env.req('POST', '/api/media/upload', { cookie: student.cookie, formData: fd });
    assert.equal(up.status, 201);
    const subRes = await env.req('POST', `/api/assignments/${assignmentId}/submit`, {
      cookie: student.cookie,
      body: { answers: {}, skipped: [], attachmentIds: [up.json.attachment.id] },
    });
    assert.equal(subRes.status, 201);

    const claim1 = await env.req('POST', '/api/worker/ocr/claim', {
      bearer: OCR_SECRET,
      body: { workerId: 'worker-old', model: 'vision-vlm-test' },
    });
    assert.equal(claim1.status, 200);
    const oldClaim = claim1.json.job;
    assert.ok(oldClaim);
    assert.ok(oldClaim.claimToken);
    assert.equal(oldClaim.attempt, 1);

    // Expire the old lock so the same OCR job is claimed again as a new attempt.
    await env.sql`
      UPDATE jobs SET locked_at = now() - interval '10 minutes' WHERE id = ${oldClaim.id}
    `;
    const claim2 = await env.req('POST', '/api/worker/ocr/claim', {
      bearer: OCR_SECRET,
      body: { workerId: 'worker-new', model: 'vision-vlm-test' },
    });
    assert.equal(claim2.status, 200);
    const newClaim = claim2.json.job;
    assert.ok(newClaim);
    assert.equal(newClaim.id, oldClaim.id);
    assert.equal(newClaim.attempt, 2);
    assert.ok(newClaim.claimToken);
    assert.notEqual(newClaim.claimToken, oldClaim.claimToken);

    const pinnedLockedAtIso = '2020-01-01T00:00:00Z';
    const pinnedLockedAtMs = Date.parse(pinnedLockedAtIso);
    await env.sql`
      UPDATE jobs SET locked_at = '2020-01-01T00:00:00Z'::timestamptz WHERE id = ${oldClaim.id}
    `;
    const lockedAtMs = async (): Promise<number | null> => {
      const [row] = await env.sql<{ locked_at: string | Date | null }>`
        SELECT locked_at FROM jobs WHERE id = ${oldClaim.id}
      `;
      return row?.locked_at ? new Date(row.locked_at).getTime() : null;
    };
    const [baselineRow] = await env.sql<{ last_error: string | null }>`
      SELECT last_error FROM jobs WHERE id = ${oldClaim.id}
    `;
    const baselineLastError = baselineRow?.last_error ?? null;
    const baselineLockedAtMs = await lockedAtMs();

    const staleHeartbeat = await env.req('POST', `/api/worker/ocr/${oldClaim.id}/heartbeat`, {
      bearer: OCR_SECRET,
      body: {
        workerId: 'worker-old',
        model: 'vision-vlm-test',
        claimToken: oldClaim.claimToken,
        attempt: oldClaim.attempt,
      },
    });
    assert.equal(staleHeartbeat.status, 409);
    const staleAttemptHeartbeat = await env.req('POST', `/api/worker/ocr/${oldClaim.id}/heartbeat`, {
      bearer: OCR_SECRET,
      body: {
        workerId: 'worker-new',
        model: 'vision-vlm-test',
        claimToken: newClaim.claimToken,
        attempt: oldClaim.attempt,
      },
    });
    assert.equal(staleAttemptHeartbeat.status, 409);
    assert.equal(await lockedAtMs(), baselineLockedAtMs);

    const staleComplete = await env.req('POST', `/api/worker/ocr/${oldClaim.id}/complete`, {
      bearer: OCR_SECRET,
      body: {
        workerId: 'worker-old',
        model: 'vision-vlm-test',
        claimToken: oldClaim.claimToken,
        attempt: oldClaim.attempt,
        durationMs: 5,
        matches: [],
        rawPages: [],
      },
    });
    assert.equal(staleComplete.status, 409);
    const staleAttemptComplete = await env.req('POST', `/api/worker/ocr/${oldClaim.id}/complete`, {
      bearer: OCR_SECRET,
      body: {
        workerId: 'worker-new',
        model: 'vision-vlm-test',
        claimToken: newClaim.claimToken,
        attempt: oldClaim.attempt,
        durationMs: 5,
        matches: [],
        rawPages: [],
      },
    });
    assert.equal(staleAttemptComplete.status, 409);

    const staleFail = await env.req('POST', `/api/worker/ocr/${oldClaim.id}/fail`, {
      bearer: OCR_SECRET,
      body: {
        error: 'late stale failure',
        workerId: 'worker-old',
        model: 'vision-vlm-test',
        claimToken: oldClaim.claimToken,
        attempt: oldClaim.attempt,
      },
    });
    assert.equal(staleFail.status, 409);
    const staleAttemptFail = await env.req('POST', `/api/worker/ocr/${oldClaim.id}/fail`, {
      bearer: OCR_SECRET,
      body: {
        error: 'late stale attempt failure',
        workerId: 'worker-new',
        model: 'vision-vlm-test',
        claimToken: newClaim.claimToken,
        attempt: oldClaim.attempt,
      },
    });
    assert.equal(staleAttemptFail.status, 409);

    const [jobRow] = await env.sql<{
      status: string;
      attempts: number;
      claim_token: string | null;
      last_error: string | null;
    }>`
      SELECT status, attempts, claim_token, last_error FROM jobs WHERE id = ${oldClaim.id}
    `;
    assert.equal(jobRow.status, 'running');
    assert.equal(Number(jobRow.attempts), 2);
    assert.equal(jobRow.claim_token, newClaim.claimToken);
    assert.equal(jobRow.last_error, baselineLastError);
    assert.equal(await lockedAtMs(), baselineLockedAtMs);
    assert.equal(baselineLockedAtMs, pinnedLockedAtMs);

    const [runRow] = await env.sql<{
      status: string;
      attempt: number;
      claim_token: string | null;
      worker_id: string | null;
      matches: unknown;
      error: string | null;
    }>`
      SELECT status, attempt, claim_token, worker_id, matches, error
      FROM submission_ocr_runs
      WHERE job_id = ${oldClaim.id}
    `;
    assert.equal(runRow.status, 'processing');
    assert.equal(Number(runRow.attempt), 2);
    assert.equal(runRow.claim_token, newClaim.claimToken);
    assert.equal(runRow.worker_id, 'worker-new');
    assert.deepEqual(runRow.matches, []);
    assert.equal(runRow.error, null);

    // Legacy worker payloads without claim fields still update and finish the current claim.
    const legacyHeartbeat = await env.req('POST', `/api/worker/ocr/${oldClaim.id}/heartbeat`, {
      bearer: OCR_SECRET,
      body: { workerId: 'worker-new', model: 'vision-vlm-test', gpuFreeMb: 1000 },
    });
    assert.equal(legacyHeartbeat.status, 200);
    assert.ok((await lockedAtMs())! > pinnedLockedAtMs);

    const legacyFail = await env.req('POST', `/api/worker/ocr/${oldClaim.id}/fail`, {
      bearer: OCR_SECRET,
      body: { error: 'legacy worker failure', workerId: 'worker-new', model: 'vision-vlm-test' },
    });
    assert.equal(legacyFail.status, 200);
    assert.equal(legacyFail.json.status, 'queued');

    const [requeuedJob] = await env.sql<{
      status: string;
      attempts: number;
      claim_token: string | null;
      last_error: string | null;
    }>`
      SELECT status, attempts, claim_token, last_error FROM jobs WHERE id = ${oldClaim.id}
    `;
    assert.equal(requeuedJob.status, 'pending');
    assert.equal(Number(requeuedJob.attempts), 2);
    assert.equal(requeuedJob.claim_token, null);
    assert.equal(requeuedJob.last_error, 'legacy worker failure');

    await env.sql`UPDATE jobs SET run_at = now() WHERE id = ${oldClaim.id}`;
    const claim3 = await env.req('POST', '/api/worker/ocr/claim', {
      bearer: OCR_SECRET,
      body: { workerId: 'worker-new', model: 'vision-vlm-test' },
    });
    assert.equal(claim3.status, 200);
    const finalClaim = claim3.json.job;
    assert.ok(finalClaim);
    assert.equal(finalClaim.id, oldClaim.id);
    assert.equal(finalClaim.attempt, 3);

    const legacyFinalHeartbeat = await env.req('POST', `/api/worker/ocr/${oldClaim.id}/heartbeat`, {
      bearer: OCR_SECRET,
      body: { workerId: 'worker-new', model: 'vision-vlm-test' },
    });
    assert.equal(legacyFinalHeartbeat.status, 200);

    const legacyComplete = await env.req('POST', `/api/worker/ocr/${oldClaim.id}/complete`, {
      bearer: OCR_SECRET,
      body: {
        workerId: 'worker-new',
        model: 'vision-vlm-test',
        durationMs: 10,
        matches: [],
        rawPages: [],
      },
    });
    assert.equal(legacyComplete.status, 200);

    const [doneJob] = await env.sql<{ status: string; attempts: number; claim_token: string | null }>`
      SELECT status, attempts, claim_token FROM jobs WHERE id = ${oldClaim.id}
    `;
    assert.equal(doneJob.status, 'done');
    assert.equal(Number(doneJob.attempts), 3);
    assert.equal(doneJob.claim_token, null);

    const [doneRun] = await env.sql<{
      status: string;
      attempt: number;
      claim_token: string | null;
      error: string | null;
    }>`
      SELECT status, attempt, claim_token, error
      FROM submission_ocr_runs
      WHERE job_id = ${oldClaim.id}
    `;
    assert.equal(doneRun.status, 'done');
    assert.equal(Number(doneRun.attempt), 3);
    assert.equal(doneRun.claim_token, null);
    assert.equal(doneRun.error, null);
  } finally {
    await env.cleanup();
  }
});
