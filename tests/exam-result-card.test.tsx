import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { HomeworkExamMeta } from '../lib.ts';
import { ExamResultCard } from '../src/student/ExamResultCard.tsx';
import { ExamTimerBar } from '../src/student/ExamTimerBar.tsx';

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
    seed: 'oge-ssr-1',
    durationMinutes: 90,
    totalSlots: 19,
    slotsMatched: 19,
    maxPrimaryScore: 19,
    slots,
  };
}

describe('ExamResultCard & ExamTimerBar SSR', () => {
  test('renders OGE grade, geometry threshold, elapsed duration, and timer without exclamation marks', () => {
    const meta = makeOgeMeta();
    const questions = Array.from({ length: 19 }, (_, idx) => ({
      id: `q${idx + 1}`,
      type: 'number',
    }));
    const results: Record<string, boolean> = {};
    for (let i = 1; i <= 19; i += 1) results[`q${i}`] = i <= 17;

    const cardHtml = renderToStaticMarkup(
      createElement(ExamResultCard, {
        examMeta: meta,
        questions,
        results,
        elapsedSeconds: 2100,
      }),
    );
    expect(cardHtml).toContain('Оценка 4');
    expect(cardHtml).toContain('17 из 19');
    expect(cardHtml).toContain('Модуль «Геометрия» (ОГЭ)');
    expect(cardHtml).toContain('35 мин');
    expect(cardHtml).toContain('Карта заданий');
    expect(cardHtml).not.toContain('!');

    const timerHtml = renderToStaticMarkup(
      createElement(ExamTimerBar, {
        scopeId: 'test-scope',
        examMeta: meta,
      }),
    );
    expect(timerHtml).toContain('ОГЭ');
    expect(timerHtml).toContain('Первая часть');
    expect(timerHtml).toContain('1 ч 30 мин');
    expect(timerHtml).not.toContain('!');
  });

  test('renders EGE Profile 0..100 test score and preliminary Part 2 banner cleanly', () => {
    const slots: HomeworkExamMeta['slots'] = {};
    const questions = [];
    for (let i = 1; i <= 12; i += 1) {
      slots[`q${i}`] = { slotNumber: i, label: `№${i}`, isGeometry: i === 1, maxPoints: 1 };
      questions.push({ id: `q${i}`, type: 'number' });
    }
    slots.q13 = { slotNumber: 13, label: '№13', isGeometry: false, maxPoints: 2 };
    questions.push({ id: 'q13', type: 'open' });

    const meta: HomeworkExamMeta = {
      exam: 'ege_profile',
      mode: 'full',
      durationMinutes: 235,
      totalSlots: 13,
      slotsMatched: 13,
      maxPrimaryScore: 14,
      slots,
    };
    const results: Record<string, boolean | null> = {};
    for (let i = 1; i <= 12; i += 1) results[`q${i}`] = i <= 10;
    results.q13 = null;

    const html = renderToStaticMarkup(
      createElement(ExamResultCard, {
        examMeta: meta,
        questions,
        results,
      }),
    );
    expect(html).toContain('58');
    expect(html).toContain('из 100 тестовых баллов');
    expect(html).toContain('Предварительно · часть 1');
    expect(html).toContain('Задания с развёрнутым ответом (1)');
    expect(html).not.toContain('!');
  });
});
