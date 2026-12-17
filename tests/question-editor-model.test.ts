import { describe, expect, test } from 'bun:test';
import {
  MAX_MATCH_ITEMS,
  MAX_OPTIONS,
  addLeafMatchLeft,
  addLeafMatchRight,
  addLeafOption,
  buildHomeworkPayload,
  createLeafDraft,
  draftToVisual,
  emptyVisualDraft,
  homeworkToDrafts,
  leafToDraft,
  patchLeafMatchLeft,
  patchLeafMatchRightText,
  patchLeafOptionText,
  previewVisualFromDraft,
  removeLeafMatchLeft,
  removeLeafMatchRight,
  removeLeafOption,
  toggleLeafMultiAnswer,
  validateAndBuildLeaf,
  validateAndBuildLeafResult,
  visualToDraft,
} from '../src/components/question-editor/questionDraftModel.ts';
import {
  bankFormFromItem,
  buildBankQuestionPayload,
} from '../src/components/question-editor/bankFormModel.ts';
import type { LeafQuestionLike } from '../src/components/question-editor/questionDraftModel.ts';
import type { QuestionBankItem } from '../src/teacher/teacherTypes.ts';
import type { AdminHomeworkRow, QuestionVisual } from '../src/types.ts';

describe('questionDraftModel: round-trip leafToDraft -> validateAndBuildLeaf for all 9 types', () => {
  test('1. choice round-trip preserves options, answer, and metadata', () => {
    const input: LeafQuestionLike = {
      id: 'q-choice',
      number: '1.1',
      type: 'choice',
      topic: 'Дроби',
      prompt: 'Какая дробь больше?',
      options: ['$\\frac{3}{4}$', '$\\frac{2}{3}$', '$\\frac{1}{2}$'],
      answer: '$\\frac{3}{4}$',
      hint: 'Приведите к общему знаменателю.',
      solution: '3/4 = 9/12 > 8/12 = 2/3.',
    };

    const draft = leafToDraft(input);
    const res = validateAndBuildLeafResult(draft, 'q-choice');

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.question).toEqual({
      id: 'q-choice',
      number: '1.1',
      type: 'choice',
      topic: 'Дроби',
      prompt: 'Какая дробь больше?',
      options: ['$\\frac{3}{4}$', '$\\frac{2}{3}$', '$\\frac{1}{2}$'],
      answer: '$\\frac{3}{4}$',
      hint: 'Приведите к общему знаменателю.',
      solution: '3/4 = 9/12 > 8/12 = 2/3.',
    });
  });

  test('2. multi_choice round-trip preserves all selected answers', () => {
    const input: LeafQuestionLike = {
      id: 'q-mc',
      type: 'multi_choice',
      prompt: 'Выберите все простые числа.',
      options: ['2', '4', '5', '9'],
      answer: ['2', '5'],
    };

    const draft = leafToDraft(input);
    const res = validateAndBuildLeafResult(draft, 'q-mc');

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.question.options).toEqual(['2', '4', '5', '9']);
    expect(res.question.answer).toEqual(['2', '5']);
  });

  test('3. number round-trip handles decimals and comma normalization', () => {
    const input: LeafQuestionLike = {
      id: 'q-num',
      type: 'number',
      prompt: 'Вычислите 7 / 20.',
      answer: 0.35,
    };

    const draft = leafToDraft(input);
    expect(draft.numberAnswer).toBe('0.35');
    draft.numberAnswer = '0,35';
    const res = validateAndBuildLeafResult(draft, 'q-num');

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.question.answer).toBe(0.35);
  });

  test('4. number_set round-trip preserves parsed numeric values', () => {
    const input: LeafQuestionLike = {
      id: 'q-numset',
      type: 'number_set',
      prompt: 'Найдите корни уравнения $x^2 - 9 = 0$.',
      answer: [-3, 3],
    };

    const draft = leafToDraft(input);
    const res = validateAndBuildLeafResult(draft, 'q-numset');

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.question.answer).toEqual([-3, 3]);
  });

  test('5. fraction round-trip handles string and object answers', () => {
    const fromString = leafToDraft({
      id: 'q-frac-1',
      type: 'fraction',
      prompt: 'Сократите дробь 6/8.',
      answer: '3/4',
    });
    const res1 = validateAndBuildLeafResult(fromString, 'q-frac-1');
    expect(res1.ok).toBe(true);
    if (res1.ok) {
      expect(res1.question.answer).toBe('3/4');
    }

    const fromObj = leafToDraft({
      id: 'q-frac-2',
      type: 'fraction',
      prompt: 'Запишите ответ в виде дроби.',
      answer: { numerator: -5, denominator: 8 },
    });
    const res2 = validateAndBuildLeafResult(fromObj, 'q-frac-2');
    expect(res2.ok).toBe(true);
    if (res2.ok) {
      expect(res2.question.answer).toBe('-5/8');
    }
  });

  test('6. interval round-trip preserves interval string and placeholder', () => {
    const input: LeafQuestionLike = {
      id: 'q-iv',
      type: 'interval',
      prompt: 'Решите неравенство $x^2 - 4 > 0$.',
      answer: '(-∞; -2) ∪ (2; +∞)',
      placeholder: '(-∞; a) ∪ (b; +∞)',
    };

    const draft = leafToDraft(input);
    const res = validateAndBuildLeafResult(draft, 'q-iv');

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.question.answer).toBe('(-∞; -2) ∪ (2; +∞)');
    expect(res.question.placeholder).toBe('(-∞; a) ∪ (b; +∞)');
  });

  test('7. expression round-trip preserves variables in homework and bank modes', () => {
    const input: LeafQuestionLike = {
      id: 'q-expr',
      type: 'expression',
      prompt: 'Упростите выражение $2(x + y) + x$.',
      answer: '3x + 2y',
      variables: ['x', 'y'],
      placeholder: 'ax + by',
    };

    const draft = leafToDraft(input);
    const hwRes = validateAndBuildLeafResult(draft, 'q-expr', { mode: 'homework' });
    expect(hwRes.ok).toBe(true);
    if (hwRes.ok) {
      expect(hwRes.question.answer).toBe('3x + 2y');
      expect(hwRes.question.variables).toEqual(['x', 'y']);
      expect(hwRes.question.placeholder).toBe('ax + by');
    }

    draft.maxPoints = '2';
    draft.variablesText = '';
    const bankRes = validateAndBuildLeafResult(draft, 'q-expr', { mode: 'bank' });
    expect(bankRes.ok).toBe(true);
    if (bankRes.ok) {
      expect(bankRes.question.variables).toEqual(['x', 'y']);
      expect(bankRes.question.maxPoints).toBe(2);
    }
  });

  test('8. matching round-trip preserves left, right, and mapping', () => {
    const input: LeafQuestionLike = {
      id: 'q-match',
      type: 'matching',
      prompt: 'Установите соответствие между функциями и их производными.',
      left: ['$x^2$', '$x^3$', '$\\sin x$'],
      right: ['$2x$', '$3x^2$', '$\\cos x$', '$1$'],
      answer: {
        '$x^2$': '$2x$',
        '$x^3$': '$3x^2$',
        '$\\sin x$': '$\\cos x$',
      },
    };

    const draft = leafToDraft(input);
    const res = validateAndBuildLeafResult(draft, 'q-match');

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.question.left).toEqual(['$x^2$', '$x^3$', '$\\sin x$']);
    expect(res.question.right).toEqual(['$2x$', '$3x^2$', '$\\cos x$', '$1$']);
    expect(res.question.answer).toEqual({
      '$x^2$': '$2x$',
      '$x^3$': '$3x^2$',
      '$\\sin x$': '$\\cos x$',
    });
  });

  test('9. open round-trip preserves answer/modelAnswer, rubric, and maxPoints', () => {
    const input: LeafQuestionLike = {
      id: 'q-open',
      type: 'open',
      prompt: 'Докажите теорему Пифагора.',
      modelAnswer: '$a^2 + b^2 = c^2$',
      rubric: '1 балл за чертёж, 2 балла за полное доказательство.',
      maxPoints: 3,
    };

    const draft = leafToDraft(input);
    const res = validateAndBuildLeafResult(draft, 'q-open');

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.question).toEqual({
      id: 'q-open',
      type: 'open',
      prompt: 'Докажите теорему Пифагора.',
      answer: '$a^2 + b^2 = c^2$',
      rubric: '1 балл за чертёж, 2 балла за полное доказательство.',
      maxPoints: 3,
    });
  });
});

describe('questionDraftModel: visual drafts serialization and validation', () => {
  test('round-trips diagram visuals (plot, geometry, numberline, chart) and image visuals', () => {
    const visuals: QuestionVisual[] = [
      { kind: 'plot', spec: 'x: -5..5\ny: -5..5\nfn: x^2 - 1', caption: 'Рис. 1' },
      {
        kind: 'geometry',
        spec: 'point: A 0 0\npoint: B 4 0\npoint: C 0 3\npolygon: A B C',
        caption: 'Треугольник ABC',
      },
      { kind: 'numberline', spec: 'range: -5..5\ninterval: (-inf..2]' },
      { kind: 'chart', spec: 'chart: bar\nbar: "А", 10\nbar: "Б", 20' },
      {
        kind: 'image',
        url: '/uploads/tri.png',
        alt: 'Чертёж',
        caption: 'Рис. 2',
      },
      {
        kind: 'image',
        url: 'https://example.com/diagram.png',
        alt: 'График',
      },
    ];

    for (const visual of visuals) {
      const draft = visualToDraft(visual);
      const preview = previewVisualFromDraft(draft);
      expect(preview).toEqual(visual);

      const built = draftToVisual(draft);
      expect(built.ok).toBe(true);
      if (built.ok) {
        expect(built.visual).toEqual(visual);
      }
    }

    expect(draftToVisual(emptyVisualDraft())).toEqual({ ok: true, visual: undefined });
  });

  test('rejects invalid diagram specs, unsafe image URLs, and oversized captions', () => {
    const emptySpec = draftToVisual({
      ...emptyVisualDraft(),
      kind: 'plot',
      spec: '   ',
    });
    expect(emptySpec.ok).toBe(false);

    const badImageUrls = ['http://insecure.example/a.png', 'javascript:alert(1)', '//evil.com/a.png'];
    for (const url of badImageUrls) {
      const res = draftToVisual({ ...emptyVisualDraft(), kind: 'image', url });
      expect(res.ok).toBe(false);
    }

    const longCaption = draftToVisual({
      ...emptyVisualDraft(),
      kind: 'image',
      url: '/uploads/ok.png',
      caption: 'а'.repeat(301),
    });
    expect(longCaption.ok).toBe(false);
  });

  test('leaf visual round-trips through leafToDraft -> validateAndBuildLeaf', () => {
    const draft = leafToDraft({
      id: 'q-vis',
      type: 'number',
      prompt: 'Найдите значение функции в точке $x = 2$.',
      answer: 3,
      visual: {
        kind: 'plot',
        spec: 'x: -5..5\ny: -5..5\nfn: x^2 - 1',
        caption: 'График $y = x^2 - 1$',
      },
    });
    const res = validateAndBuildLeafResult(draft, 'q-vis');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.question.visual).toEqual({
      kind: 'plot',
      spec: 'x: -5..5\ny: -5..5\nfn: x^2 - 1',
      caption: 'График $y = x^2 - 1$',
    });
  });
});

describe('questionDraftModel: validation errors and edge cases', () => {
  test('reports errors for invalid inputs across leaf types', () => {
    const emptyPrompt = createLeafDraft('number');
    emptyPrompt.numberAnswer = '5';
    const e1 = validateAndBuildLeafResult(emptyPrompt, 'q1');
    expect(e1.ok).toBe(false);
    if (!e1.ok) expect(e1.errors[`${emptyPrompt.key}.prompt`]).toBeDefined();

    const dupChoice = createLeafDraft('choice');
    dupChoice.prompt = 'Вопрос';
    dupChoice.options[0].text = 'А';
    dupChoice.options[1].text = 'А';
    const e2 = validateAndBuildLeafResult(dupChoice, 'q2');
    expect(e2.ok).toBe(false);
    if (!e2.ok) expect(e2.errors[`${dupChoice.key}.options`]).toBeDefined();

    const emptyMulti = createLeafDraft('multi_choice');
    emptyMulti.prompt = 'Вопрос';
    emptyMulti.options[0].text = 'А';
    emptyMulti.options[1].text = 'Б';
    emptyMulti.multiAnswerIds = [];
    const e3 = validateAndBuildLeafResult(emptyMulti, 'q3');
    expect(e3.ok).toBe(false);
    if (!e3.ok) expect(e3.errors[`${emptyMulti.key}.answer`]).toBeDefined();

    const badNumber = createLeafDraft('number');
    badNumber.prompt = 'Вопрос';
    badNumber.numberAnswer = 'abc';
    const e4 = validateAndBuildLeafResult(badNumber, 'q4');
    expect(e4.ok).toBe(false);
    if (!e4.ok) expect(e4.errors[`${badNumber.key}.number`]).toBeDefined();

    const badNumSet = createLeafDraft('number_set');
    badNumSet.prompt = 'Вопрос';
    badNumSet.numberSetAnswer = 'не число';
    const e5 = validateAndBuildLeafResult(badNumSet, 'q5');
    expect(e5.ok).toBe(false);
    if (!e5.ok) expect(e5.errors[`${badNumSet.key}.numberSet`]).toBeDefined();

    const zeroDenFrac = createLeafDraft('fraction');
    zeroDenFrac.prompt = 'Вопрос';
    zeroDenFrac.numerator = '3';
    zeroDenFrac.denominator = '0';
    const e6 = validateAndBuildLeafResult(zeroDenFrac, 'q6');
    expect(e6.ok).toBe(false);
    if (!e6.ok) expect(e6.errors[`${zeroDenFrac.key}.denominator`]).toBeDefined();

    const badInterval = createLeafDraft('interval');
    badInterval.prompt = 'Вопрос';
    badInterval.intervalAnswer = '[5; 1]';
    const e7 = validateAndBuildLeafResult(badInterval, 'q7');
    expect(e7.ok).toBe(false);
    if (!e7.ok) expect(e7.errors[`${badInterval.key}.interval`]).toBeDefined();

    const badExpr = createLeafDraft('expression');
    badExpr.prompt = 'Вопрос';
    badExpr.expressionAnswer = '2 + * 3';
    const e8 = validateAndBuildLeafResult(badExpr, 'q8');
    expect(e8.ok).toBe(false);
    if (!e8.ok) expect(e8.errors[`${badExpr.key}.expression`]).toBeDefined();

    const badMatching = createLeafDraft('matching');
    badMatching.prompt = 'Вопрос';
    badMatching.matchLeft[0].text = 'A';
    badMatching.matchLeft[1].text = 'A';
    badMatching.matchRight[0].text = '1';
    badMatching.matchRight[1].text = '2';
    const e9 = validateAndBuildLeafResult(badMatching, 'q9');
    expect(e9.ok).toBe(false);
    if (!e9.ok) expect(e9.errors[`${badMatching.key}.matching`]).toBeDefined();

    const badOpenPts = createLeafDraft('open');
    badOpenPts.prompt = 'Вопрос';
    badOpenPts.maxPoints = '150';
    const e10 = validateAndBuildLeafResult(badOpenPts, 'q10');
    expect(e10.ok).toBe(false);
    if (!e10.ok) expect(e10.errors[`${badOpenPts.key}.maxPoints`]).toBeDefined();
  });

  test('enforces bank-mode constraints (maxPoints required, prompt length, fraction message)', () => {
    const draft = createLeafDraft('number');
    draft.prompt = 'Решите уравнение';
    draft.numberAnswer = '7';
    draft.maxPoints = '';

    const errors: Record<string, string> = {};
    validateAndBuildLeaf(draft, 'q1', errors, { mode: 'bank' });
    expect(errors[`${draft.key}.maxPoints`]).toBeDefined();

    const longPrompt = createLeafDraft('number');
    longPrompt.prompt = 'а'.repeat(2001);
    longPrompt.numberAnswer = '1';
    longPrompt.maxPoints = '1';
    const resLong = validateAndBuildLeafResult(longPrompt, 'q2', { mode: 'bank' });
    expect(resLong.ok).toBe(false);
    if (!resLong.ok) expect(resLong.errors[`${longPrompt.key}.prompt`]).toBeDefined();

    const badBankFrac = createLeafDraft('fraction');
    badBankFrac.prompt = 'Дробь';
    badBankFrac.numerator = '1';
    badBankFrac.denominator = '0';
    badBankFrac.maxPoints = '1';
    const resFrac = validateAndBuildLeafResult(badBankFrac, 'q3', { mode: 'bank' });
    expect(resFrac.ok).toBe(false);
    if (!resFrac.ok) {
      expect(resFrac.firstError).toContain('знаменатель не равен нулю');
    }
  });
});

describe('questionDraftModel: option, matching, and homeworkToDrafts helpers', () => {
  test('option helpers add, edit, toggle, and remove while preserving valid answerId', () => {
    let draft = createLeafDraft('choice');
    draft = addLeafOption(draft);
    expect(draft.options).toHaveLength(3);

    const firstKey = draft.options[0].key;
    const secondKey = draft.options[1].key;
    draft = patchLeafOptionText(draft, firstKey, 'Первый');
    draft = patchLeafOptionText(draft, secondKey, 'Второй');
    draft = toggleLeafMultiAnswer(draft, secondKey, true);
    expect(draft.multiAnswerIds).toContain(secondKey);

    // Removing currently selected answerId reassigns answerId to the new first option
    draft = { ...draft, answerId: firstKey };
    draft = removeLeafOption(draft, firstKey);
    expect(draft.options).toHaveLength(2);
    expect(draft.answerId).toBe(secondKey);
    expect(draft.multiAnswerIds).not.toContain(firstKey);

    // Cannot remove below MIN_OPTIONS (2)
    const blocked = removeLeafOption(draft, secondKey);
    expect(blocked.options).toHaveLength(2);

    // Cannot exceed MAX_OPTIONS
    let full = draft;
    for (let i = 0; i < MAX_OPTIONS + 5; i += 1) {
      full = addLeafOption(full);
    }
    expect(full.options).toHaveLength(MAX_OPTIONS);
  });

  test('matching helpers update items and rewire fallback rightKey on removal', () => {
    let draft = createLeafDraft('matching');
    draft = addLeafMatchRight(draft);
    draft = addLeafMatchLeft(draft);
    expect(draft.matchRight).toHaveLength(3);
    expect(draft.matchLeft).toHaveLength(3);

    const r2Key = draft.matchRight[2].key;
    const l0Key = draft.matchLeft[0].key;
    draft = patchLeafMatchRightText(draft, r2Key, 'Ответ 3');
    draft = patchLeafMatchLeft(draft, l0Key, { text: 'Вопрос 1', rightKey: r2Key });
    expect(draft.matchLeft[0].rightKey).toBe(r2Key);

    // Removing r2Key should rewire l0 to fallback (matchRight[0].key)
    const expectedFallback = draft.matchRight[0].key;
    draft = removeLeafMatchRight(draft, r2Key);
    expect(draft.matchRight).toHaveLength(2);
    expect(draft.matchLeft[0].rightKey).toBe(expectedFallback);

    draft = removeLeafMatchLeft(draft, draft.matchLeft[2].key);
    expect(draft.matchLeft).toHaveLength(2);

    let full = draft;
    for (let i = 0; i < MAX_MATCH_ITEMS + 3; i += 1) {
      full = addLeafMatchRight(full);
    }
    expect(full.matchRight).toHaveLength(MAX_MATCH_ITEMS);
  });

  test('homeworkToDrafts converts mixed leaf and group questions cleanly', () => {
    const hwData: AdminHomeworkRow['data'] = {
      title: 'Тест',
      questions: [
        {
          id: 'q1',
          type: 'number',
          prompt: '2 + 2',
          answer: 4,
        },
        {
          id: 'q2',
          type: 'group',
          number: '2',
          prompt: 'Общее условие',
          subquestions: [
            { id: 'q2a', number: 'а', type: 'number', prompt: 'Пункт а', answer: 1 },
            { id: 'q2b', number: 'б', type: 'fraction', prompt: 'Пункт б', answer: '1/2' },
          ],
        },
      ],
    };

    const drafts = homeworkToDrafts(hwData);
    expect(drafts).toHaveLength(2);
    expect(drafts[0].type).toBe('number');
    expect(drafts[0].originalId).toBe('q1');
    expect(drafts[0].numberAnswer).toBe('4');

    expect(drafts[1].type).toBe('group');
    expect(drafts[1].subquestions).toHaveLength(2);
    expect(drafts[1].subquestions[0].originalId).toBe('q2a');
    expect(drafts[1].subquestions[1].numerator).toBe('1');
    expect(drafts[1].subquestions[1].denominator).toBe('2');

    const built = buildHomeworkPayload({
      title: 'Тест',
      description: 'Описание',
      drafts,
      effectiveFormat: 'test',
      alwaysManualReview: false,
    });
    expect(built.ok).toBe(true);
    if (built.ok) {
      expect(built.payload.gradingMode).toBe('auto');
      expect(built.payload.allowAttachments).toBe(false);
      expect(built.payload.questions[0].id).toBe('q1');
      expect(built.payload.questions[1].id).toBe('q2');
    }
  });

  test('bankFormFromItem -> buildBankQuestionPayload round-trips matching question', () => {
    const item = {
      id: 'bank-1',
      topic: 'Функции',
      difficulty: 3,
      grade: 9,
      subject: 'Алгебра',
      tags: ['ОГЭ', 'графики'],
      verified: true,
      question: {
        id: 'q1',
        type: 'matching' as const,
        prompt: 'Сопоставьте графики и формулы.',
        left: ['А', 'Б'],
        right: ['$y = x$', '$y = x^2$'],
        answer: { А: '$y = x$', Б: '$y = x^2$' },
        maxPoints: 2,
      },
    } as unknown as QuestionBankItem;

    const form = bankFormFromItem(item);
    const built = buildBankQuestionPayload(form);
    expect(built.ok).toBe(true);
    if (built.ok) {
      expect(built.payload.grade).toBe(9);
      expect(built.payload.tags).toEqual(['ОГЭ', 'графики']);
      expect(built.payload.question.type).toBe('matching');
      expect(built.payload.question.answer).toEqual({ А: '$y = x$', Б: '$y = x^2$' });
    }
  });
});
