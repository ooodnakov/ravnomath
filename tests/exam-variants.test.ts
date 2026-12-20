import { describe, expect, test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app-hono.ts';
import {
  EGE_PROFILE_PRIMARY_TO_TEST_SCORE,
  EXAM_BLUEPRINTS,
  assembleExamVariant,
  convertExamScore,
  extractExplicitSlotNumber,
  type ExamBankMetaRow,
} from '../server/modules/exam-variants.ts';
import type { ExamKind } from '../shared/contracts/exams.ts';
import { convertExamScore as clientConvertExamScore } from '../src/platform/examApi.ts';
import { createMigratedTestDb } from './helpers/db.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';

interface ReqOptions {
  body?: unknown;
  cookie?: string;
  bearer?: string;
}

async function makeEnv() {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-exams-uploads-'));
  const app = createApp({
    sql,
    adminSecret: ADMIN_SECRET,
    tutorSecret: TUTOR_SECRET,
    uploadDir,
    isDev: false,
  });

  async function req(
    method: string,
    urlPath: string,
    { body = undefined, cookie = '', bearer = '' }: ReqOptions = {},
  ) {
    const headers = new Headers();
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    if (cookie) headers.set('Cookie', cookie);
    if (bearer) headers.set('Authorization', `Bearer ${bearer}`);

    const response = await app.fetch(
      new Request(`http://localhost${urlPath}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      }),
    );

    const setCookieHeader = response.headers.get('set-cookie') || '';
    const sessionMatch = /(math_session=[^;]+)/.exec(setCookieHeader);
    const nextCookie = sessionMatch ? sessionMatch[1] : cookie;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const json: any = await response.json().catch(() => null);
    return { status: response.status, json, cookie: nextCookie };
  }

  async function bootstrapUsers() {
    const adminReg = await req('POST', '/api/auth/register', {
      body: { email: 'admin@exams.local', password: 'password123', fullName: 'Админ Экзамены' },
    });
    assert.equal(adminReg.status, 201);

    const tInv = await req('POST', '/api/teacher/invites', {
      cookie: adminReg.cookie,
      body: { role: 'teacher', maxUses: 2 },
    });
    assert.equal(tInv.status, 201);

    const teacherReg = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacher@exams.local',
        password: 'password123',
        fullName: 'Учитель Экзамены',
        inviteCode: tInv.json.code,
      },
    });
    assert.equal(teacherReg.status, 201);

    const sInv = await req('POST', '/api/teacher/invites', {
      cookie: teacherReg.cookie,
      body: { role: 'student', maxUses: 4 },
    });
    assert.equal(sInv.status, 201);

    const student1Reg = await req('POST', '/api/auth/register', {
      body: {
        email: 'student1@exams.local',
        password: 'password123',
        fullName: 'Ученик Первый',
        inviteCode: sInv.json.code,
      },
    });
    assert.equal(student1Reg.status, 201);

    const student2Reg = await req('POST', '/api/auth/register', {
      body: {
        email: 'student2@exams.local',
        password: 'password123',
        fullName: 'Ученик Второй',
        inviteCode: sInv.json.code,
      },
    });
    assert.equal(student2Reg.status, 201);

    return {
      admin: { user: adminReg.json.user, cookie: adminReg.cookie },
      teacher: { user: teacherReg.json.user, cookie: teacherReg.cookie },
      student1: { user: student1Reg.json.user, cookie: student1Reg.cookie },
      student2: { user: student2Reg.json.user, cookie: student2Reg.cookie },
    };
  }

  async function cleanup() {
    await db.close();
    rmSync(uploadDir, { recursive: true, force: true });
  }

  return { db, sql, app, req, bootstrapUsers, cleanup };
}

async function seedExamBank(
  sql: Awaited<ReturnType<typeof createMigratedTestDb>>['sql'],
  exams: readonly ExamKind[] = ['oge', 'ege_profile', 'ege_base', 'vpr5', 'vpr6', 'vpr7', 'vpr8'],
  variantsPerSlot = 2,
) {
  for (const exam of exams) {
    const bp = EXAM_BLUEPRINTS[exam];
    for (const slot of bp.slots) {
      for (let copy = 1; copy <= variantsPerSlot; copy += 1) {
        const id = `qb-test-${exam}-s${String(slot.slotNumber).padStart(2, '0')}-v${copy}`;
        const topic = slot.preferredTopics[0] ?? 'Математика';
        const isOpen = Boolean(slot.preferOpen);
        const difficulty = isOpen ? Math.max(4, slot.minDifficulty ?? 4) : Math.min(3, slot.maxDifficulty ?? 2);
        const expectedNumericAnswer = slot.slotNumber * 10 + copy;
        const question = isOpen
          ? {
              id,
              type: 'open',
              topic,
              prompt: `[${bp.bankTag} слот ${slot.slotNumber} вариант ${copy}] Докажите и вычислите значение для задачи ${slot.slotNumber}.`,
              rubric: 'Секретный критерий проверки для преподавателя',
              modelAnswer: 'Секретное эталонное решение',
              solution: 'Подробный секретный разбор',
              maxPoints: slot.maxPoints,
            }
          : {
              id,
              type: 'number',
              topic,
              prompt: `[${bp.bankTag} слот ${slot.slotNumber} вариант ${copy}] Найдите значение выражения $10 \\cdot ${slot.slotNumber} + ${copy}$.`,
              answer: expectedNumericAnswer,
              solution: `Секретный разбор: $10 \\cdot ${slot.slotNumber} + ${copy} = ${expectedNumericAnswer}$.`,
            };

        const tags = [bp.bankTag, `Тип ${slot.slotNumber}`];
        const subject =
          exam === 'oge'
            ? 'Подготовка к ОГЭ'
            : exam === 'ege_profile' || exam === 'ege_base'
              ? 'Подготовка к ЕГЭ'
              : bp.grade <= 6
                ? 'Математика'
                : 'Алгебра';

        await sql`
          INSERT INTO question_bank (
            id, topic, difficulty, grade, subject, tags, source, section_ref, verified, question
          )
          VALUES (
            ${id},
            ${topic},
            ${difficulty},
            ${bp.grade},
            ${subject},
            ${JSON.stringify(tags)}::jsonb,
            'sdamgia',
            ${`Тип ${slot.slotNumber} № ${10000 + slot.slotNumber * 100 + copy}`},
            true,
            ${JSON.stringify(question)}::jsonb
          )
        `;
      }
    }
  }
}

describe('convertExamScore (official FIPI/FIOKO scales)', () => {
  test('OGE primary-to-grade bands and mandatory geometry threshold (>= 2)', () => {
    expect(convertExamScore('oge', 0).grade).toBe(2);
    expect(convertExamScore('oge', 7).grade).toBe(2);
    expect(convertExamScore('oge', 7).passed).toBe(false);

    expect(convertExamScore('oge', 8).grade).toBe(3);
    expect(convertExamScore('oge', 14).grade).toBe(3);
    expect(convertExamScore('oge', 15).grade).toBe(4);
    expect(convertExamScore('oge', 21).grade).toBe(4);
    expect(convertExamScore('oge', 22).grade).toBe(5);
    expect(convertExamScore('oge', 31).grade).toBe(5);
    expect(convertExamScore('oge', 31).geometryThresholdMet).toBeNull();

    // High total score but < 2 geometry points MUST fail with grade 2
    const failedGeom = convertExamScore('oge', 26, 1);
    expect(failedGeom.grade).toBe(2);
    expect(failedGeom.passed).toBe(false);
    expect(failedGeom.geometryPrimaryScore).toBe(1);
    expect(failedGeom.geometryThresholdMet).toBe(false);

    const zeroGeom = convertExamScore('oge', 14, 0);
    expect(zeroGeom.grade).toBe(2);
    expect(zeroGeom.passed).toBe(false);
    expect(zeroGeom.geometryThresholdMet).toBe(false);

    // Exactly 2 geometry points satisfies the threshold
    const passedGeom3 = convertExamScore('oge', 8, 2);
    expect(passedGeom3.grade).toBe(3);
    expect(passedGeom3.passed).toBe(true);
    expect(passedGeom3.geometryThresholdMet).toBe(true);

    const passedGeom5 = convertExamScore('oge', 24, 5);
    expect(passedGeom5.grade).toBe(5);
    expect(passedGeom5.passed).toBe(true);
    expect(passedGeom5.geometryThresholdMet).toBe(true);
  });

  test('EGE Profile primary (0..32) to 100-point test score table and edge clamping', () => {
    expect(EGE_PROFILE_PRIMARY_TO_TEST_SCORE.length).toBe(33);

    expect(convertExamScore('ege_profile', 0)).toMatchObject({
      primaryScore: 0,
      testScore: 0,
      grade: null,
      passed: false,
    });
    expect(convertExamScore('ege_profile', 4)).toMatchObject({
      primaryScore: 4,
      testScore: 22,
      passed: false,
    });
    expect(convertExamScore('ege_profile', 5)).toMatchObject({
      primaryScore: 5,
      testScore: 27,
      passed: true,
    });
    expect(convertExamScore('ege_profile', 7)).toMatchObject({
      primaryScore: 7,
      testScore: 40,
      passed: true,
    });
    expect(convertExamScore('ege_profile', 12)).toMatchObject({
      primaryScore: 12,
      testScore: 70,
      passed: true,
    });
    expect(convertExamScore('ege_profile', 29)).toMatchObject({
      primaryScore: 29,
      testScore: 99,
      passed: true,
    });
    expect(convertExamScore('ege_profile', 30)).toMatchObject({
      primaryScore: 30,
      testScore: 100,
      passed: true,
    });
    expect(convertExamScore('ege_profile', 32)).toMatchObject({
      primaryScore: 32,
      testScore: 100,
      passed: true,
    });

    // Edge clamping and NaN safety
    expect(convertExamScore('ege_profile', -10).testScore).toBe(0);
    expect(convertExamScore('ege_profile', 999).testScore).toBe(100);
    expect(convertExamScore('ege_profile', 999).primaryScore).toBe(32);
    expect(convertExamScore('ege_profile', Number.NaN).primaryScore).toBe(0);
    expect(convertExamScore('ege_profile', Number.POSITIVE_INFINITY).testScore).toBe(100);

    // Monotonically non-decreasing across 0..32
    let prev = -1;
    for (let p = 0; p <= 32; p += 1) {
      const score = convertExamScore('ege_profile', p).testScore!;
      expect(score).toBeGreaterThanOrEqual(prev);
      prev = score;
    }
  });

  test('EGE Base and VPR 5-8 primary-to-grade thresholds', () => {
    expect(convertExamScore('ege_base', 6).grade).toBe(2);
    expect(convertExamScore('ege_base', 7).grade).toBe(3);
    expect(convertExamScore('ege_base', 12).grade).toBe(4);
    expect(convertExamScore('ege_base', 17).grade).toBe(5);
    expect(convertExamScore('ege_base', 21).grade).toBe(5);

    expect(convertExamScore('vpr5', 6).grade).toBe(2);
    expect(convertExamScore('vpr5', 7).grade).toBe(3);
    expect(convertExamScore('vpr5', 11).grade).toBe(4);
    expect(convertExamScore('vpr5', 15).grade).toBe(5);

    expect(convertExamScore('vpr6', 5).grade).toBe(2);
    expect(convertExamScore('vpr6', 6).grade).toBe(3);
    expect(convertExamScore('vpr6', 9).grade).toBe(4);
    expect(convertExamScore('vpr6', 13).grade).toBe(5);

    expect(convertExamScore('vpr7', 6).grade).toBe(2);
    expect(convertExamScore('vpr7', 7).grade).toBe(3);
    expect(convertExamScore('vpr7', 11).grade).toBe(4);
    expect(convertExamScore('vpr7', 15).grade).toBe(5);

    expect(convertExamScore('vpr8', 7).grade).toBe(2);
    expect(convertExamScore('vpr8', 8).grade).toBe(3);
    expect(convertExamScore('vpr8', 12).grade).toBe(4);
    expect(convertExamScore('vpr8', 17).grade).toBe(5);

    // Client zero-dep convertExamScore matches shared/server convertExamScore across all exams
    const allExams: ExamKind[] = ['oge', 'ege_profile', 'ege_base', 'vpr5', 'vpr6', 'vpr7', 'vpr8'];
    for (const exam of allExams) {
      for (const score of [-1, 0, 5, 7, 12, 15, 22, 32, 40]) {
        expect(clientConvertExamScore(exam, score)).toEqual(convertExamScore(exam, score));
      }
    }
    expect(clientConvertExamScore('oge', 25, 1)).toEqual(convertExamScore('oge', 25, 1));
    expect(clientConvertExamScore('oge', 25, 2)).toEqual(convertExamScore('oge', 25, 2));
  });
});

describe('extractExplicitSlotNumber & assembleExamVariant', () => {
  test('extracts FIPI task numbers while ignoring VPR grade tags and ranges', () => {
    expect(
      extractExplicitSlotNumber({
        tags: ['ОГЭ', 'Тип 15'],
        sectionRef: null,
        exerciseNumber: null,
        questionNumber: '',
      }),
    ).toBe(15);

    expect(
      extractExplicitSlotNumber({
        tags: ['ВПР 5'],
        sectionRef: 'Тип 11 № 4521',
        exerciseNumber: null,
        questionNumber: '',
      }),
    ).toBe(11);

    // Must not mistake 'ВПР 5' grade number for slot 5
    expect(
      extractExplicitSlotNumber({
        tags: ['ВПР 5'],
        sectionRef: null,
        exerciseNumber: null,
        questionNumber: '',
      }),
    ).toBeNull();

    // Must not mistake topic range '№1–5' for slot 1
    expect(
      extractExplicitSlotNumber({
        tags: ['ОГЭ', '№1–5'],
        sectionRef: 'Практические задачи ОГЭ (№1–5)',
        exerciseNumber: null,
        questionNumber: '',
      }),
    ).toBeNull();
  });

  test('gracefully fills partial bank without crashing or duplicating items', () => {
    const partialRows: ExamBankMetaRow[] = [
      {
        id: 'row-a',
        topic: 'Квадратные уравнения',
        grade: 9,
        subject: 'Подготовка к ОГЭ',
        tags: ['ОГЭ'],
        difficulty: 2,
        sectionRef: null,
        exerciseNumber: null,
        questionType: 'number',
        questionNumber: '',
      },
      {
        id: 'row-b',
        topic: 'Окружность',
        grade: 9,
        subject: 'Подготовка к ОГЭ',
        tags: ['ОГЭ'],
        difficulty: 2,
        sectionRef: null,
        exerciseNumber: null,
        questionType: 'number',
        questionNumber: '',
      },
      {
        id: 'row-c',
        topic: 'Числовые последовательности и прогрессии',
        grade: 9,
        subject: 'Подготовка к ОГЭ',
        tags: ['ОГЭ'],
        difficulty: 2,
        sectionRef: null,
        exerciseNumber: null,
        questionType: 'number',
        questionNumber: '',
      },
    ];

    const plan = assembleExamVariant('oge', 'part1', partialRows, 'partial-seed');
    expect(plan.totalSlots).toBe(19);
    expect(plan.selected.length).toBe(3);
    expect(plan.slotsMatched).toBe(3);

    const ids = plan.selected.map((s) => s.row.id);
    expect(new Set(ids).size).toBe(3);
    // Preserves ascending FIPI slot order (9: equations, 14: progressions, 16: circle)
    expect(plan.selected.map((s) => s.slot.slotNumber)).toEqual([9, 14, 16]);
  });
});

describe('FIPI Exam Variant Generator HTTP API, RBAC, and sanitizeHomework', () => {
  test('catalog requires auth and reports live slot availability for all 7 exams', async () => {
    const env = await makeEnv();
    try {
      const { student1, teacher } = await env.bootstrapUsers();

      // Anonymous denied
      const anonRes = await env.req('GET', '/api/me/exams/catalog');
      expect(anonRes.status).toBe(401);

      // Empty DB returns 0 availability cleanly
      const emptyRes = await env.req('GET', '/api/me/exams/catalog', { cookie: student1.cookie });
      expect(emptyRes.status).toBe(200);
      expect(emptyRes.json.exams.length).toBe(7);
      for (const track of emptyRes.json.exams) {
        expect(track.availableQuestions).toBe(0);
      }

      // Seed full bank across all 7 exams
      await seedExamBank(env.sql);

      const fullRes = await env.req('GET', '/api/me/exams/catalog', { cookie: student1.cookie });
      expect(fullRes.status).toBe(200);
      const byExam = new Map<string, (typeof fullRes.json.exams)[number]>(
        fullRes.json.exams.map((t: { exam: string }) => [t.exam, t]),
      );

      const oge = byExam.get('oge');
      expect(oge.availableQuestions).toBe(50);
      expect(oge.modes.find((m: { mode: string }) => m.mode === 'part1')).toMatchObject({
        slotCount: 19,
        durationMinutes: 90,
        matchedSlots: 19,
        autoGradableOnly: true,
      });
      expect(oge.modes.find((m: { mode: string }) => m.mode === 'full')).toMatchObject({
        slotCount: 25,
        durationMinutes: 235,
        matchedSlots: 25,
      });

      const egeProfile = byExam.get('ege_profile');
      expect(egeProfile.availableQuestions).toBe(38);
      expect(egeProfile.modes.find((m: { mode: string }) => m.mode === 'part1')).toMatchObject({
        slotCount: 12,
        durationMinutes: 60,
        matchedSlots: 12,
      });
      expect(egeProfile.modes.find((m: { mode: string }) => m.mode === 'full')).toMatchObject({
        slotCount: 19,
        durationMinutes: 235,
        matchedSlots: 19,
        maxPrimaryScore: 32,
      });

      const egeBase = byExam.get('ege_base');
      expect(egeBase.modes[0]).toMatchObject({
        mode: 'full',
        slotCount: 21,
        durationMinutes: 180,
        matchedSlots: 21,
      });

      expect(byExam.get('vpr5').modes[0]).toMatchObject({ slotCount: 14, durationMinutes: 45, matchedSlots: 14 });
      expect(byExam.get('vpr6').modes[0]).toMatchObject({ slotCount: 13, durationMinutes: 60, matchedSlots: 13 });
      expect(byExam.get('vpr7').modes[0]).toMatchObject({ slotCount: 16, durationMinutes: 60, matchedSlots: 16 });
      expect(byExam.get('vpr8').modes[0]).toMatchObject({ slotCount: 17, durationMinutes: 60, matchedSlots: 17 });

      // OpenAPI schema exposes both exam endpoints for staff
      const specRes = await env.req('GET', '/api/openapi.json', { cookie: teacher.cookie });
      expect(specRes.status).toBe(200);
      expect(specRes.json.paths['/api/me/exams/catalog']?.get).toBeTruthy();
      expect(specRes.json.paths['/api/me/exams/generate']?.post).toBeTruthy();
    } finally {
      await env.cleanup();
    }
  }, 30_000);

  test('generates deterministic variants for all 7 exams, enforces RBAC and zero answer key leaks', async () => {
    const env = await makeEnv();
    try {
      const { student1, student2 } = await env.bootstrapUsers();

      // Anonymous generate denied
      expect(
        (await env.req('POST', '/api/me/exams/generate', { body: { exam: 'oge' } })).status,
      ).toBe(401);

      // Empty bank returns 404
      expect(
        (
          await env.req('POST', '/api/me/exams/generate', {
            cookie: student1.cookie,
            body: { exam: 'oge', mode: 'part1' },
          })
        ).status,
      ).toBe(404);

      await seedExamBank(env.sql);

      // Unsupported mode for ege_base returns 400
      const badMode = await env.req('POST', '/api/me/exams/generate', {
        cookie: student1.cookie,
        body: { exam: 'ege_base', mode: 'part1' },
      });
      expect(badMode.status).toBe(400);

      // Deterministic generation: identical seed produces identical question order & prompts
      const genA = await env.req('POST', '/api/me/exams/generate', {
        cookie: student1.cookie,
        body: { exam: 'oge', mode: 'full', seed: 'fixed-seed-2026' },
      });
      expect(genA.status).toBe(201);
      expect(genA.json).toMatchObject({
        ok: true,
        exam: 'oge',
        mode: 'full',
        seed: 'fixed-seed-2026',
        durationMinutes: 235,
        questionCount: 25,
        totalSlots: 25,
        slotsMatched: 25,
        maxPrimaryScore: 31,
      });
      expect(String(genA.json.homeworkId).startsWith('prac-exam-')).toBe(true);

      const genB = await env.req('POST', '/api/me/exams/generate', {
        cookie: student1.cookie,
        body: { exam: 'oge', mode: 'full', seed: 'fixed-seed-2026' },
      });
      expect(genB.status).toBe(201);

      // Student1 reads both assignments and confirms identical questions + ZERO leaked keys
      const detailA = await env.req('GET', `/api/assignments/${genA.json.assignmentId}`, {
        cookie: student1.cookie,
      });
      const detailB = await env.req('GET', `/api/assignments/${genB.json.assignmentId}`, {
        cookie: student1.cookie,
      });
      expect(detailA.status).toBe(200);
      expect(detailB.status).toBe(200);

      const qA = detailA.json.homework.questions;
      const qB = detailB.json.homework.questions;
      expect(qA.length).toBe(25);
      expect(qA.map((q: { number: string }) => q.number)).toEqual(
        Array.from({ length: 25 }, (_, i) => String(i + 1)),
      );
      expect(qA.map((q: { prompt: string }) => q.prompt)).toEqual(
        qB.map((q: { prompt: string }) => q.prompt),
      );

      // Strict sanitizeHomework invariant: zero answer, rubric, modelAnswer, solution, correct leaked!
      for (const q of qA) {
        expect('answer' in q).toBe(false);
        expect('rubric' in q).toBe(false);
        expect('modelAnswer' in q).toBe(false);
        expect('solution' in q).toBe(false);
        expect('correct' in q).toBe(false);
      }
      // Part 2 OGE slots (20..25) carry 2 maxPoints
      expect(qA[19].maxPoints).toBe(2);
      expect(qA[24].maxPoints).toBe(2);

      // Strict RBAC: student2 cannot access student1's generated exam assignment
      const forbiddenDetail = await env.req(
        'GET',
        `/api/assignments/${genA.json.assignmentId}`,
        { cookie: student2.cookie },
      );
      expect(forbiddenDetail.status).toBe(403);

      // Personal exam homework is NEVER leaked on public homework endpoints or public submit
      const publicList = await env.req('GET', '/api/homework');
      expect(publicList.status).toBe(200);
      expect(
        (publicList.json.homeworks || []).some((h: { id: string }) => h.id === genA.json.homeworkId),
      ).toBe(false);

      const publicSubmit = await env.req('POST', '/api/submit', {
        body: { homeworkId: genA.json.homeworkId, answers: { q1: 11 } },
      });
      expect(publicSubmit.status).toBe(404);

      // Generate remaining tracks to verify every single blueprint end-to-end
      const matrix: Array<{
        exam: ExamKind;
        mode?: 'part1' | 'full';
        expectedCount: number;
        expectedDuration: number;
      }> = [
        { exam: 'oge', mode: 'part1', expectedCount: 19, expectedDuration: 90 },
        { exam: 'ege_profile', mode: 'part1', expectedCount: 12, expectedDuration: 60 },
        { exam: 'ege_profile', mode: 'full', expectedCount: 19, expectedDuration: 235 },
        { exam: 'ege_base', expectedCount: 21, expectedDuration: 180 },
        { exam: 'vpr5', expectedCount: 14, expectedDuration: 45 },
        { exam: 'vpr6', expectedCount: 13, expectedDuration: 60 },
        { exam: 'vpr7', expectedCount: 16, expectedDuration: 60 },
        { exam: 'vpr8', expectedCount: 17, expectedDuration: 60 },
      ];

      let ogePart1AssignmentId = '';
      for (const item of matrix) {
        const res = await env.req('POST', '/api/me/exams/generate', {
          cookie: student1.cookie,
          body: { exam: item.exam, ...(item.mode ? { mode: item.mode } : {}), seed: `seed-${item.exam}` },
        });
        expect(res.status).toBe(201);
        expect(res.json.questionCount).toBe(item.expectedCount);
        expect(res.json.durationMinutes).toBe(item.expectedDuration);
        expect(res.json.slotsMatched).toBe(item.expectedCount);
        if (item.exam === 'oge' && item.mode === 'part1') {
          ogePart1AssignmentId = res.json.assignmentId;
        }
      }

      // End-to-end submission + server-side auto-grading on OGE Part 1
      const part1Detail = await env.req('GET', `/api/assignments/${ogePart1AssignmentId}`, {
        cookie: student1.cookie,
      });
      expect(part1Detail.status).toBe(200);
      expect(part1Detail.json.assignment.gradingMode).toBe('auto');
      expect(part1Detail.json.assignment.allowAttachments).toBe(false);

      // Submit answers for all 19 OGE Part 1 slots
      const answers: Record<string, number> = {};
      for (const q of part1Detail.json.homework.questions) {
        const variantMatch = /вариант (\d+)/.exec(q.prompt);
        const copy = variantMatch ? Number(variantMatch[1]) : 1;
        answers[q.id] = Number(q.number) * 10 + copy;
      }

      const submitRes = await env.req('POST', `/api/assignments/${ogePart1AssignmentId}/submit`, {
        cookie: student1.cookie,
        body: { answers, skipped: [], selfChecks: {}, hintsOpened: [] },
      });
      expect(submitRes.status).toBe(201);
      expect(submitRes.json.submission.autoGraded).toBe(true);
      expect(submitRes.json.submission.autoScore).toBe(19);
      expect(submitRes.json.submission.maxScore).toBe(19);
    } finally {
      await env.cleanup();
    }
  }, 45_000);
});
