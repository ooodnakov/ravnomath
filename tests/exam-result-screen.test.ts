import { describe, expect, test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  sanitizeExamMeta,
  sanitizeHomework,
  type HomeworkData,
  type HomeworkExamMeta,
} from '../lib.ts';
import { createApp } from '../server/app-hono.ts';
import {
  computeElapsedSeconds,
  computeExamResultSummary,
  formatExamDurationHuman,
  formatExamTimer,
} from '../src/student/examResultSummary.ts';
import { createMigratedTestDb } from './helpers/db.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';

function makeOgeMeta(): HomeworkExamMeta {
  const slots: HomeworkExamMeta['slots'] = {};
  for (let i = 1; i <= 19; i += 1) {
    slots[`q${i}`] = {
      slotNumber: i,
      label: `№${i}`,
      isGeometry: i >= 15 && i <= 19,
      maxPoints: 1,
    };
  }
  return {
    exam: 'oge',
    mode: 'part1',
    seed: 'oge-test-1',
    durationMinutes: 235,
    totalSlots: 19,
    slotsMatched: 19,
    maxPrimaryScore: 19,
    slots,
  };
}

describe('sanitizeExamMeta & sanitizeHomework', () => {
  test('preserves valid examMeta while stripping answer keys and rubrics', () => {
    const hw: HomeworkData = {
      title: 'ОГЭ · Первая часть',
      description: 'Тренировочный вариант',
      questions: [
        {
          id: 'q1',
          type: 'number',
          prompt: 'Вычислите $2 + 2$.',
          answer: 4,
          solution: 'Сложим два и два.',
        },
        {
          id: 'q2',
          type: 'open',
          prompt: 'Докажите равенство треугольников.',
          rubric: 'Полное доказательство — 2 балла.',
          modelAnswer: 'По первому признаку.',
          maxPoints: 2,
        },
      ],
      examMeta: {
        exam: 'oge',
        mode: 'full',
        seed: 's-42',
        durationMinutes: 235,
        totalSlots: 2,
        slotsMatched: 2,
        maxPrimaryScore: 3,
        slots: {
          q1: { slotNumber: 6, label: '№6 Вычисления', isGeometry: false, maxPoints: 1 },
          q2: { slotNumber: 24, label: '№24 Доказательство', isGeometry: true, maxPoints: 2 },
        },
      },
    };

    const sanitized = sanitizeHomework(hw, { includeAnswers: false });
    expect(sanitized.examMeta).toBeDefined();
    expect(sanitized.examMeta?.exam).toBe('oge');
    expect(sanitized.examMeta?.durationMinutes).toBe(235);
    expect(sanitized.examMeta?.slots.q2?.isGeometry).toBe(true);
    expect(sanitized.examMeta?.slots.q2?.maxPoints).toBe(2);

    const q1 = sanitized.questions[0] as unknown as Record<string, unknown>;
    const q2 = sanitized.questions[1] as unknown as Record<string, unknown>;
    expect(q1.answer).toBeUndefined();
    expect(q1.solution).toBeUndefined();
    expect(q2.rubric).toBeUndefined();
    expect(q2.modelAnswer).toBeUndefined();
  });

  test('rejects malformed examMeta safely', () => {
    expect(sanitizeExamMeta(null)).toBeUndefined();
    expect(sanitizeExamMeta({ exam: 'unknown', mode: 'part1', durationMinutes: 60 })).toBeUndefined();
    expect(
      sanitizeExamMeta({
        exam: 'oge',
        mode: 'part1',
        durationMinutes: 0,
        totalSlots: 19,
        slotsMatched: 19,
        maxPrimaryScore: 19,
        slots: {},
      }),
    ).toBeUndefined();
  });
});

describe('computeExamResultSummary', () => {
  test('OGE: passes grade 4 with >= 2 geometry points', () => {
    const meta = makeOgeMeta();
    const questions = Array.from({ length: 19 }, (_, idx) => ({
      id: `q${idx + 1}`,
      type: 'number',
    }));
    const results: Record<string, boolean> = {};
    for (let i = 1; i <= 19; i += 1) {
      // 12 algebra + 3 geometry = 15 primary -> grade 4
      results[`q${i}`] = i <= 12 || (i >= 15 && i <= 17);
    }

    const summary = computeExamResultSummary({ examMeta: meta, questions, results });
    expect(summary.primaryScore).toBe(15);
    expect(summary.geometryPrimaryScore).toBe(3);
    expect(summary.geometryMaxPrimaryScore).toBe(5);
    expect(summary.hasGeometryShortfall).toBe(false);
    expect(summary.conversion.grade).toBe(4);
    expect(summary.conversion.passed).toBe(true);
    expect(summary.nextThresholdHint).toContain('До оценки 5');
  });

  test('OGE: enforces geometry >= 2 rule even when total primary score is high', () => {
    const meta = makeOgeMeta();
    const questions = Array.from({ length: 19 }, (_, idx) => ({
      id: `q${idx + 1}`,
      type: 'number',
    }));
    const results: Record<string, boolean> = {};
    for (let i = 1; i <= 19; i += 1) {
      // All 14 algebra + only 1 geometry = 15 total, but geometry = 1 (< 2) -> grade 2
      results[`q${i}`] = i <= 15;
    }

    const summary = computeExamResultSummary({ examMeta: meta, questions, results });
    expect(summary.primaryScore).toBe(15);
    expect(summary.geometryPrimaryScore).toBe(1);
    expect(summary.hasGeometryShortfall).toBe(true);
    expect(summary.conversion.grade).toBe(2);
    expect(summary.conversion.passed).toBe(false);
    expect(summary.nextThresholdHint).toContain('минимум 2 балла по геометрии');
  });

  test('EGE Profile: preliminary Part 1 then finalized with teacher Part 2 reviews', () => {
    const slots: HomeworkExamMeta['slots'] = {};
    const questions = [];
    for (let i = 1; i <= 12; i += 1) {
      slots[`q${i}`] = { slotNumber: i, label: `№${i}`, isGeometry: i === 1 || i === 3, maxPoints: 1 };
      questions.push({ id: `q${i}`, type: 'number' });
    }
    slots.q13 = { slotNumber: 13, label: '№13 Уравнения', isGeometry: false, maxPoints: 2 };
    slots.q15 = { slotNumber: 15, label: '№15 Неравенства', isGeometry: false, maxPoints: 2 };
    questions.push({ id: 'q13', type: 'open' }, { id: 'q15', type: 'open' });

    const meta: HomeworkExamMeta = {
      exam: 'ege_profile',
      mode: 'full',
      durationMinutes: 235,
      totalSlots: 14,
      slotsMatched: 14,
      maxPrimaryScore: 16,
      slots,
    };

    const results: Record<string, boolean | null> = {};
    for (let i = 1; i <= 12; i += 1) results[`q${i}`] = i <= 10;
    results.q13 = null;
    results.q15 = null;

    const prelim = computeExamResultSummary({ examMeta: meta, questions, results });
    expect(prelim.primaryScore).toBe(10);
    expect(prelim.conversion.testScore).toBe(58);
    expect(prelim.passedUniversity).toBe(true);
    expect(prelim.isPreliminary).toBe(true);
    expect(prelim.pendingManualCount).toBe(2);

    const finalized = computeExamResultSummary({
      examMeta: meta,
      questions,
      results,
      reviews: [
        {
          questionId: 'q13',
          reviewerId: 't1',
          verdict: 'correct',
          points: 2,
          maxPoints: 2,
          commentMd: '',
        },
        {
          questionId: 'q15',
          reviewerId: 't1',
          verdict: 'partial',
          points: 1,
          maxPoints: 2,
          commentMd: '',
        },
      ],
    });
    expect(finalized.primaryScore).toBe(13);
    expect(finalized.conversion.testScore).toBe(72);
    expect(finalized.isPreliminary).toBe(false);
    expect(finalized.pendingManualCount).toBe(0);
    expect(finalized.slotBreakdown.find((s) => s.id === 'q15')?.state).toBe('partial');
  });

  test('respects hidden answers without false geometry shortfall or slot map leak', () => {
    const meta = makeOgeMeta();
    const questions = Array.from({ length: 19 }, (_, idx) => ({
      id: `q${idx + 1}`,
      type: 'number',
    }));
    const summary = computeExamResultSummary({
      examMeta: meta,
      questions,
      results: null,
      fallbackPrimaryScore: 12,
      answersVisible: false,
    });
    expect(summary.primaryScore).toBe(12);
    expect(summary.hasGeometryBreakdown).toBe(false);
    expect(summary.hasGeometryShortfall).toBe(false);
    expect(summary.conversion.grade).toBe(3);
    expect(summary.slotBreakdown).toEqual([]);
  });
});

describe('exam timer helpers', () => {
  test('formats countdown clocks and human durations cleanly', () => {
    expect(formatExamTimer(0)).toBe('00:00');
    expect(formatExamTimer(65)).toBe('01:05');
    expect(formatExamTimer(3 * 3600 + 55 * 60)).toBe('3:55:00');
    expect(formatExamDurationHuman(45)).toBe('45 с');
    expect(formatExamDurationHuman(42 * 60 + 15)).toBe('42 мин 15 с');
    expect(formatExamDurationHuman(235 * 60)).toBe('3 ч 55 мин');

    const elapsed = computeElapsedSeconds(
      { elapsedBeforePauseSec: 120, runningSinceMs: 100_000, paused: false },
      135_000,
    );
    expect(elapsed).toBe(155);
  });
});

describe('HTTP end-to-end: examMeta flows through assignment detail and submission detail', () => {
  test('generates exam variant, exposes sanitized examMeta on assignment and submission', async () => {
    const { db, sql } = await createMigratedTestDb();
    const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-exam-result-e2e-'));
    const app = createApp({
      sql,
      adminSecret: ADMIN_SECRET,
      tutorSecret: TUTOR_SECRET,
      uploadDir,
      isDev: false,
    });

    async function req(method: string, urlPath: string, body?: unknown, cookie = '') {
      const headers = new Headers();
      if (body !== undefined) headers.set('Content-Type', 'application/json');
      if (cookie) headers.set('Cookie', cookie);
      const response = await app.fetch(
        new Request(`http://localhost${urlPath}`, {
          method,
          headers,
          body: body !== undefined ? JSON.stringify(body) : undefined,
        }),
      );
      const setCookie = response.headers.get('set-cookie') || '';
      const match = /(math_session=[^;]+)/.exec(setCookie);
      const nextCookie = match ? match[1] : cookie;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const json: any = await response.json().catch(() => null);
      return { status: response.status, json, cookie: nextCookie };
    }

    try {
      const adminReg = await req('POST', '/api/auth/register', {
        email: 'admin@result.local',
        password: 'password123',
        fullName: 'Админ',
      });
      assert.equal(adminReg.status, 201);

      const tInv = await req(
        'POST',
        '/api/teacher/invites',
        { role: 'teacher', maxUses: 2 },
        adminReg.cookie,
      );
      const teacherReg = await req('POST', '/api/auth/register', {
        email: 'teacher@result.local',
        password: 'password123',
        fullName: 'Учитель',
        inviteCode: tInv.json.code,
      });
      const sInv = await req(
        'POST',
        '/api/teacher/invites',
        { role: 'student', maxUses: 2 },
        teacherReg.cookie,
      );
      const studentReg = await req('POST', '/api/auth/register', {
        email: 'student@result.local',
        password: 'password123',
        fullName: 'Ученик',
        inviteCode: sInv.json.code,
      });
      assert.equal(studentReg.status, 201);

      // Seed 6 auto-gradable OGE questions (including geometry slots 15 and 16)
      const seedItems = [
        { id: 'bank-oge-6', topic: 'Подготовка к ОГЭ: первая часть', num: 6, ans: 10 },
        { id: 'bank-oge-7', topic: 'Подготовка к ОГЭ: первая часть', num: 7, ans: 2 },
        { id: 'bank-oge-8', topic: 'Подготовка к ОГЭ: первая часть', num: 8, ans: 5 },
        { id: 'bank-oge-9', topic: 'Подготовка к ОГЭ: первая часть', num: 9, ans: -3 },
        { id: 'bank-oge-15', topic: 'Треугольники', num: 15, ans: 45 },
        { id: 'bank-oge-16', topic: 'Окружность и правильные многоугольники', num: 16, ans: 60 },
      ];
      for (const item of seedItems) {
        const qData = {
          id: item.id,
          type: 'number',
          topic: item.topic,
          prompt: `ОГЭ №${item.num}: найдите значение выражения.`,
          answer: item.ans,
        };
        await sql`
          INSERT INTO question_bank (id, topic, difficulty, grade, subject, tags, source, verified, question)
          VALUES (
            ${item.id},
            ${item.topic},
            2,
            9,
            'Подготовка к ОГЭ',
            ${['ОГЭ', `Тип ${item.num}`]},
            'test',
            true,
            ${JSON.stringify(qData)}::jsonb
          )
        `;
      }

      const gen = await req(
        'POST',
        '/api/me/exams/generate',
        { exam: 'oge', mode: 'part1', seed: 'e2e-oge-1' },
        studentReg.cookie,
      );
      assert.equal(gen.status, 201);
      const assignmentId = gen.json.assignmentId as string;

      // 1. GET /api/assignments/:id exposes examMeta and strips answers
      const detail = await req('GET', `/api/assignments/${assignmentId}`, undefined, studentReg.cookie);
      assert.equal(detail.status, 200);
      expect(detail.json.homework.examMeta).toBeDefined();
      expect(detail.json.homework.examMeta.exam).toBe('oge');
      expect(detail.json.homework.examMeta.mode).toBe('part1');
      expect(detail.json.homework.examMeta.durationMinutes).toBe(90);
      for (const q of detail.json.homework.questions) {
        expect(q.answer).toBeUndefined();
      }

      // 2. Submit all questions (get exact answers by slot number from our seed)
      const answerBySlot = new Map(seedItems.map((it) => [it.num, it.ans]));
      const answers: Record<string, number> = {};
      const slotsMeta = detail.json.homework.examMeta.slots as Record<
        string,
        { slotNumber: number }
      >;
      for (const q of detail.json.homework.questions) {
        const slotNum = slotsMeta[q.id]?.slotNumber;
        answers[q.id] = answerBySlot.get(slotNum) ?? 0;
      }

      const subRes = await req(
        'POST',
        `/api/assignments/${assignmentId}/submit`,
        {
          answers,
          skipped: [],
          selfChecks: {},
          hintsOpened: [],
          attachmentIds: [],
        },
        studentReg.cookie,
      );
      assert.equal(subRes.status, 201);
      expect(subRes.json.submission.autoGraded).toBe(true);
      expect(subRes.json.submission.results).toBeDefined();

      // 3. GET /api/submissions/:id preserves examMeta alongside results
      const subDetail = await req(
        'GET',
        `/api/submissions/${subRes.json.submission.id}`,
        undefined,
        studentReg.cookie,
      );
      assert.equal(subDetail.status, 200);
      expect(subDetail.json.homework.examMeta).toBeDefined();
      expect(subDetail.json.homework.examMeta.exam).toBe('oge');
      expect(Object.keys(subDetail.json.homework.examMeta.slots).length).toBeGreaterThan(0);
    } finally {
      await db.close();
      rmSync(uploadDir, { recursive: true, force: true });
    }
  });
});
