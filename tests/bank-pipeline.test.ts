import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runBankCli } from '../scripts/bank/cli.ts';
import {
  LLM_PROVIDER_PRESETS,
  normalizeCandidates,
  normalizeCopyAndMath,
  parseLlmBatchJson,
  resolveLlmConfig,
  type FetchLike,
} from '../scripts/bank/normalize.ts';
import {
  buildDeterministicBankId,
  computePromptFingerprint,
  type BankOutputItem,
  type EnrichedBankRecord,
  type StagedCandidate,
} from '../scripts/bank/schema.ts';
import { listCanonicalTopics, mapToCanonicalTopic } from '../scripts/bank/topics.ts';
import {
  detectOcrGarbage,
  detectOrphanFigureRef,
  extractMathSegments,
  hasEmoji,
  hasProseExclamation,
  validateBankBatch,
  validateBankItem,
} from '../scripts/bank/validate.ts';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'anymath-bank-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function makeCandidate(overrides: Partial<StagedCandidate> = {}): StagedCandidate {
  const prompt = overrides.prompt ?? 'Решите уравнение $2x + 6 = 14$.';
  return {
    candidate_id: overrides.candidate_id ?? 'tb-makarychev-7-101-a',
    fingerprint: overrides.fingerprint ?? computePromptFingerprint(prompt),
    source: overrides.source ?? 'textbook_ocr',
    source_id: overrides.source_id ?? 'makarychev-7-gpu-ocr',
    source_ref: overrides.source_ref ?? '№ 101 а) (стр. 24 / отв. стр. 248)',
    url: overrides.url ?? null,
    grade: overrides.grade === undefined ? 7 : overrides.grade,
    grades: overrides.grades ?? [7],
    subject: overrides.subject ?? 'Алгебра',
    exam: overrides.exam ?? null,
    topic_hint: overrides.topic_hint ?? 'Линейные уравнения с одной переменной',
    difficulty_hint: overrides.difficulty_hint ?? 2,
    exercise_number: overrides.exercise_number ?? '101',
    sub_label: overrides.sub_label ?? 'а',
    parent_prompt: overrides.parent_prompt ?? null,
    prompt,
    raw_answer: overrides.raw_answer ?? '4',
    options: overrides.options ?? null,
    hint: overrides.hint ?? null,
    solution: overrides.solution ?? null,
    has_figure: overrides.has_figure ?? false,
    has_dirty_ocr: overrides.has_dirty_ocr ?? false,
    needs_llm_math_cleanup: overrides.needs_llm_math_cleanup ?? false,
    inferred_type: overrides.inferred_type === undefined ? 'number' : overrides.inferred_type,
    normalized_answer: overrides.normalized_answer === undefined ? 4 : overrides.normalized_answer,
    variables: overrides.variables ?? [],
    sympy_status: overrides.sympy_status ?? 'verified',
    sympy_note: overrides.sympy_note ?? null,
    sympy_computed: overrides.sympy_computed ?? '4',
  };
}

function makeBankItem(overrides: Partial<BankOutputItem> = {}): BankOutputItem {
  const id = overrides.id ?? 'qb-test-001';
  const topic = overrides.topic ?? 'Выражения и линейные уравнения';
  return {
    id,
    topic,
    difficulty: overrides.difficulty ?? 2,
    question: overrides.question ?? {
      id,
      type: 'number',
      topic,
      prompt: 'Вычислите значение выражения $3 \\cdot 7 - 5$.',
      answer: 16,
      hint: 'Сначала выполните умножение, затем вычитание.',
    },
  };
}

describe('validateBankItem and validateBankBatch', () => {
  test('accepts all 5 valid AnyMath leaf question types', () => {
    const items: BankOutputItem[] = [
      makeBankItem({
        id: 'qb-type-choice',
        topic: 'Рациональные числа',
        difficulty: 1,
        question: {
          id: 'qb-type-choice',
          type: 'choice',
          topic: 'Рациональные числа',
          prompt: 'Какое из чисел является наибольшим?',
          options: ['$-2{,}4$', '$-2{,}04$', '$-2{,}45$', '$-3{,}1$'],
          answer: '$-2{,}04$',
          hint: 'Сравните модули отрицательных чисел.',
        },
      }),
      makeBankItem({
        id: 'qb-type-number',
        topic: 'Квадратные уравнения',
        difficulty: 2,
        question: {
          id: 'qb-type-number',
          type: 'number',
          topic: 'Квадратные уравнения',
          prompt: 'Найдите сумму корней уравнения $x^2 - 7x + 10 = 0$.',
          answer: 7,
          hint: 'Примените теорему Виета.',
        },
      }),
      makeBankItem({
        id: 'qb-type-fraction',
        topic: 'Обыкновенные дроби',
        difficulty: 1,
        question: {
          id: 'qb-type-fraction',
          type: 'fraction',
          topic: 'Обыкновенные дроби',
          prompt: 'Вычислите сумму $\\frac{1}{4} + \\frac{2}{3}$.',
          answer: '11/12',
          hint: 'Приведите дроби к общему знаменателю $12$.',
        },
      }),
      makeBankItem({
        id: 'qb-type-expression',
        topic: 'Формулы сокращённого умножения',
        difficulty: 2,
        question: {
          id: 'qb-type-expression',
          type: 'expression',
          topic: 'Формулы сокращённого умножения',
          prompt: 'Раскройте скобки в выражении $(2x + 3)^2$.',
          answer: '4x^2 + 12x + 9',
          variables: ['x'],
          placeholder: 'Введите многочлен от x',
          hint: 'Используйте формулу $(a + b)^2 = a^2 + 2ab + b^2$.',
        },
      }),
      makeBankItem({
        id: 'qb-type-open',
        topic: 'Треугольники',
        difficulty: 4,
        question: {
          id: 'qb-type-open',
          type: 'open',
          topic: 'Треугольники',
          prompt: 'Докажите, что в равнобедренном треугольнике медиана, проведённая к основанию, является высотой.',
          answer: 'Рассмотрим два треугольника, образованные медианой: они равны по трём сторонам, следовательно углы при основании медианы равны и в сумме дают $180^\\circ$.',
          rubric: '1 балл — доказано равенство треугольников; 1 балл — сделан вывод о прямом угле.',
          maxPoints: 2,
          hint: 'Воспользуйтесь третьим признаком равенства треугольников.',
        },
      }),
    ];

    const res = validateBankBatch(items);
    expect(res.rejected).toEqual([]);
    expect(res.valid).toHaveLength(5);
    expect(res.summary.byType).toEqual({
      choice: 1,
      number: 1,
      fraction: 1,
      expression: 1,
      open: 1,
    });
  });

  test('rejects QuestionGroup items for flat bank compatibility', () => {
    const groupItem = {
      id: 'qb-group-1',
      topic: 'Дроби',
      difficulty: 2,
      question: {
        id: 'qb-group-1',
        type: 'group',
        prompt: 'Выполните действия:',
        subquestions: [
          {
            id: 'qb-group-1a',
            type: 'number',
            prompt: '$2 + 2$',
            answer: 4,
          },
        ],
      },
    };
    const res = validateBankItem(groupItem);
    expect(res.ok).toBe(false);
    expect(res.issues.some((i) => i.code === 'question_group_forbidden')).toBe(true);
  });

  test('rejects validateHomework schema failures across question types and metadata bounds', () => {
    const badNumber = makeBankItem({
      question: { id: 'qb-test-001', type: 'number', prompt: 'Найдите $x$.', answer: '4' as unknown as number },
    });
    expect(validateBankItem(badNumber).issues.some((i) => i.code === 'lib_validate_homework')).toBe(true);

    const badFraction = makeBankItem({
      question: { id: 'qb-test-001', type: 'fraction', prompt: 'Сократите дробь.', answer: '3/0' },
    });
    expect(validateBankItem(badFraction).issues.some((i) => i.code === 'lib_validate_homework')).toBe(true);

    const badChoice = makeBankItem({
      question: {
        id: 'qb-test-001',
        type: 'choice',
        prompt: 'Выберите верное число.',
        options: ['1', '2'],
        answer: '3',
      },
    });
    expect(validateBankItem(badChoice).issues.some((i) => i.code === 'lib_validate_homework')).toBe(true);

    const badTopicLen = makeBankItem({ topic: 'А'.repeat(61) });
    expect(validateBankItem(badTopicLen).issues.some((i) => i.code === 'invalid_topic')).toBe(true);

    const badDiff = makeBankItem({ difficulty: 6 });
    expect(validateBankItem(badDiff).issues.some((i) => i.code === 'invalid_difficulty')).toBe(true);

    const badId = makeBankItem({ id: 'x'.repeat(81) });
    expect(validateBankItem(badId).issues.some((i) => i.code === 'invalid_id')).toBe(true);
  });

  test('validates KaTeX strictly and catches unbalanced or unsupported delimiters', () => {
    const badLatex = makeBankItem({
      question: {
        id: 'qb-katex-bad',
        type: 'number',
        prompt: 'Вычислите $\\frac{1}{$.',
        answer: 1,
      },
    });
    const r1 = validateBankItem(badLatex);
    expect(r1.ok).toBe(false);
    expect(r1.issues.some((i) => i.code === 'katex_error')).toBe(true);

    const unknownCmd = makeBankItem({
      question: {
        id: 'qb-katex-cmd',
        type: 'number',
        prompt: 'Вычислите $\\nonexistentcommand{2}$.',
        answer: 2,
      },
    });
    expect(validateBankItem(unknownCmd).issues.some((i) => i.code === 'katex_error')).toBe(true);

    const unbalanced = makeBankItem({
      question: {
        id: 'qb-unbal',
        type: 'number',
        prompt: 'Найдите значение $x^2 + 1 при $x = 2$.',
        answer: 5,
      },
    });
    expect(validateBankItem(unbalanced).issues.some((i) => i.code === 'unbalanced_math_delimiter')).toBe(true);

    const legacyDelim = makeBankItem({
      question: {
        id: 'qb-paren-delim',
        type: 'number',
        prompt: 'Вычислите \\(2 + 3\\).',
        answer: 5,
      },
    });
    expect(validateBankItem(legacyDelim).issues.some((i) => i.code === 'unsupported_latex_delimiter')).toBe(true);

    const validDisplay = makeBankItem({
      question: {
        id: 'qb-display-ok',
        type: 'number',
        prompt: 'Найдите значение выражения $$\\frac{12}{3} + 5\\text{ см} - 5\\text{ см}$$ в числах.',
        answer: 4,
      },
    });
    expect(validateBankItem(validDisplay).ok).toBe(true);
  });

  test('allows mathematical factorials like $5!$ inside math while rejecting prose exclamation marks and emoji', () => {
    const factorialItem = makeBankItem({
      id: 'qb-fact-ok',
      topic: 'Комбинаторика',
      question: {
        id: 'qb-fact-ok',
        type: 'number',
        topic: 'Комбинаторика',
        prompt: 'Вычислите $5! + \\frac{6!}{4!}$.',
        answer: 150,
        hint: 'Вспомните определение факториала $n! = 1 \\cdot 2 \\cdots n$.',
      },
    });
    expect(hasProseExclamation(factorialItem.question.prompt)).toBe(false);
    expect(validateBankItem(factorialItem).ok).toBe(true);

    const proseExcl = makeBankItem({
      id: 'qb-excl-bad',
      question: {
        id: 'qb-excl-bad',
        type: 'number',
        prompt: 'Найдите ответ!',
        answer: 5,
      },
    });
    expect(hasProseExclamation(proseExcl.question.prompt)).toBe(true);
    expect(validateBankItem(proseExcl).issues.some((i) => i.code === 'exclamation_forbidden')).toBe(true);

    const mathTextExcl = makeBankItem({
      id: 'qb-math-text-excl',
      question: {
        id: 'qb-math-text-excl',
        type: 'number',
        prompt: 'Вычислите $5! + \\text{важно!}$.',
        answer: 120,
      },
    });
    expect(validateBankItem(mathTextExcl).issues.some((i) => i.code === 'exclamation_forbidden')).toBe(true);

    const emojiItem = makeBankItem({
      id: 'qb-emoji-bad',
      question: {
        id: 'qb-emoji-bad',
        type: 'number',
        prompt: 'Решите задачу 🎯: вычислите $2 + 3$.',
        answer: 5,
      },
    });
    expect(hasEmoji(emojiItem.question.prompt)).toBe(true);
    expect(validateBankItem(emojiItem).issues.some((i) => i.code === 'emoji_forbidden')).toBe(true);
  });

  test('enforces expression.ts compatibility: accepts valid algebraic answers, rejects intervals, multi-roots, and empty domains', () => {
    const validExpr = makeBankItem({
      id: 'qb-expr-ok',
      topic: 'Многочлены и разложение на множители',
      question: {
        id: 'qb-expr-ok',
        type: 'expression',
        prompt: 'Упростите выражение $2x^2 + 3x - x^2$.',
        answer: 'x^2 + 3x',
        variables: ['x'],
      },
    });
    expect(validateBankItem(validExpr).ok).toBe(true);

    for (const badExpr of ['(-\\infty; 2]', '-3; 5', '±2', 'x > 2', '\\log_2(x)', '30^\\circ']) {
      const item = makeBankItem({
        id: 'qb-expr-bad',
        question: {
          id: 'qb-expr-bad',
          type: 'expression',
          prompt: 'Запишите ответ.',
          answer: badExpr,
        },
      });
      const res = validateBankItem(item);
      expect(res.ok).toBe(false);
      expect(
        res.issues.some((i) => i.code === 'expression_parse_error' || i.code === 'lib_validate_homework'),
      ).toBe(true);
    }

    // Empty real domain fails expressionsEquivalent(expected, expected)
    const emptyDomain = makeBankItem({
      id: 'qb-expr-empty-domain',
      question: {
        id: 'qb-expr-empty-domain',
        type: 'expression',
        prompt: 'Запишите выражение.',
        answer: 'sqrt(-x^2 - 1)',
        variables: ['x'],
      },
    });
    const emptyRes = validateBankItem(emptyDomain);
    expect(emptyRes.ok).toBe(false);
    expect(emptyRes.issues.some((i) => i.code === 'expression_not_self_equivalent')).toBe(true);
  });

  test('rejects OCR garbage and orphan figure references while allowing pure function graph algebra', () => {
    for (const junk of [
      'Вычислите \uE005 + 2.',
      'Найдите значение /g128 выражения.',
      'Решите задачу /mat04 из учебника.',
      'Вычислите repeat $2 + 2$.',
      'Найдите число число число число в таблице.',
      'Вычислите [[tex: дробь 1 на 2]].',
      'Найдите угол ![рис](images/fig1.svg).',
    ]) {
      expect(detectOcrGarbage(junk)).not.toBeNull();
      const res = validateBankItem(
        makeBankItem({
          question: { id: 'qb-junk', type: 'number', prompt: junk, answer: 1 },
        }),
      );
      expect(res.ok).toBe(false);
      expect(res.issues.some((i) => i.code === 'ocr_garbage')).toBe(true);
    }

    for (const figPrompt of [
      'Найдите угол $ABC$, изображённый на рисунке.',
      'Определите длину отрезка $AB$ (см. рис. 14).',
      'По данным на чертеже вычислите площадь фигуры.',
      'На рисунке изображено сечение призмы.',
    ]) {
      expect(detectOrphanFigureRef(figPrompt)).not.toBeNull();
      const res = validateBankItem(
        makeBankItem({
          question: { id: 'qb-fig', type: 'number', prompt: figPrompt, answer: 10 },
        }),
      );
      expect(res.ok).toBe(false);
      expect(res.issues.some((i) => i.code === 'orphan_figure_ref')).toBe(true);
    }

    // Legitimate algebra mentioning a function's graph is NOT an orphan figure
    const graphAlgebra = makeBankItem({
      id: 'qb-graph-ok',
      topic: 'Функции и графики',
      question: {
        id: 'qb-graph-ok',
        type: 'number',
        prompt: 'Точка $A(3; y)$ лежит на графике функции $y = 2x + 1$. Найдите $y$.',
        answer: 7,
      },
    });
    expect(detectOrphanFigureRef(graphAlgebra.question.prompt)).toBeNull();
    expect(validateBankItem(graphAlgebra).ok).toBe(true);
  });

  test('deduplicates batch by unique id and normalized prompt fingerprint without collapsing distinct formulas', () => {
    const items: BankOutputItem[] = [
      makeBankItem({
        id: 'qb-dup-1',
        question: { id: 'qb-dup-1', type: 'number', prompt: 'Вычислите сумму $2x + 3$ при $x = 1$.', answer: 5 },
      }),
      makeBankItem({
        id: 'qb-dup-1',
        question: { id: 'qb-dup-1', type: 'number', prompt: 'Найдите $10 - 3$.', answer: 7 },
      }),
      makeBankItem({
        id: 'qb-dup-2',
        question: { id: 'qb-dup-2', type: 'number', prompt: 'вычислите   сумму $2x + 3$ при $x = 1$', answer: 5 },
      }),
      makeBankItem({
        id: 'qb-distinct-sign',
        question: { id: 'qb-distinct-sign', type: 'number', prompt: 'Вычислите сумму $2x - 3$ при $x = 1$.', answer: -1 },
      }),
    ];

    const res = validateBankBatch(items);
    expect(res.valid.map((v) => v.id)).toEqual(['qb-dup-1', 'qb-distinct-sign']);
    expect(res.rejected).toHaveLength(2);
    expect(res.rejected[0].reasons.some((r) => r.code === 'duplicate_id')).toBe(true);
    expect(res.rejected[1].reasons.some((r) => r.code === 'duplicate_prompt_fingerprint')).toBe(true);
  });

  test('extractMathSegments handles escaped dollar signs cleanly', () => {
    const extracted = extractMathSegments('Цена товара $100$ или 50\\$ за штуку, итого $$100 + 50$$.');
    expect(extracted.unbalanced).toBe(false);
    expect(extracted.segments).toEqual([
      { value: '100', display: false },
      { value: '100 + 50', display: true },
    ]);
  });
});

describe('mapToCanonicalTopic against curriculum-5-11.json', () => {
  test('lists clean canonical topics obeying length and copy invariants', () => {
    const topics = listCanonicalTopics({ starterBankPath: null });
    expect(topics.length).toBeGreaterThanOrEqual(75);
    for (const topic of topics) {
      expect(topic.length).toBeGreaterThan(0);
      expect(topic.length).toBeLessThanOrEqual(60);
      expect(topic.includes('!')).toBe(false);
      expect(hasEmoji(topic)).toBe(false);
    }
  });

  test('maps textbook and exam hints across grades 5-11 accurately', () => {
    const opts = { starterBankPath: null };

    expect(
      mapToCanonicalTopic(
        {
          grade: 5,
          subject: 'Математика',
          topic_hint: 'Сложение и вычитание обыкновенных дробей',
          prompt: 'Вычислите $\\frac{2}{5} + \\frac{1}{5}$.',
        },
        opts,
      ),
    ).toBe('Обыкновенные дроби');

    expect(
      mapToCanonicalTopic(
        {
          grade: 7,
          subject: 'Алгебра',
          topic_hint: 'Разность квадратов и квадрат суммы',
          prompt: 'Разложите на множители $4x^2 - 9$.',
        },
        opts,
      ),
    ).toBe('Формулы сокращённого умножения');

    expect(
      mapToCanonicalTopic(
        {
          grade: 8,
          subject: 'Алгебра',
          topic_hint: 'Решение квадратных уравнений через дискриминант',
          prompt: 'Решите уравнение $x^2 - 5x + 6 = 0$.',
        },
        opts,
      ),
    ).toBe('Квадратные уравнения');

    expect(
      mapToCanonicalTopic(
        {
          grade: 9,
          subject: 'Алгебра',
          topic_hint: 'Арифметическая прогрессия',
          prompt: 'Найдите десятый член арифметической прогрессии.',
        },
        opts,
      ),
    ).toBe('Числовые последовательности и прогрессии');

    expect(
      mapToCanonicalTopic(
        {
          grade: 10,
          subject: 'Алгебра и начала математического анализа',
          topic_hint: 'Логарифмические уравнения',
          prompt: 'Решите уравнение $\\log_2(x - 1) = 3$.',
        },
        opts,
      ),
    ).toBe('Логарифмы');

    expect(
      mapToCanonicalTopic(
        {
          grade: 11,
          subject: 'Алгебра и начала математического анализа',
          topic_hint: 'Производная и точки экстремума функции',
          prompt: 'Найдите точку максимума функции $f(x) = x^3 - 3x$.',
        },
        opts,
      ),
    ).toBe('Производная и исследование функций');

    expect(
      mapToCanonicalTopic(
        {
          grade: 8,
          subject: 'Геометрия',
          topic_hint: 'Подобные треугольники',
          prompt: 'Найдите коэффициент подобия треугольников.',
        },
        opts,
      ),
    ).toBe('Подобие треугольников');

    expect(
      mapToCanonicalTopic(
        {
          grade: 10,
          subject: 'Вероятность и статистика',
          topic_hint: 'Условная вероятность и формула Байеса',
          prompt: 'Найдите условную вероятность события $A$ при условии $B$.',
        },
        opts,
      ),
    ).toBe('Условная вероятность и формула Байеса');
  });
});

describe('normalizeCandidates deterministic and LLM modes', () => {
  test('deterministic-only filters invalid candidates and builds gate-passing BankOutputItems', async () => {
    const candidates: StagedCandidate[] = [
      makeCandidate({
        candidate_id: 'cand-num-1',
        parent_prompt: 'Решите уравнение:',
        prompt: '\\(2x + 6 = 14\\)!',
        inferred_type: 'number',
        normalized_answer: 4,
        raw_answer: '4',
      }),
      makeCandidate({
        candidate_id: 'cand-frac-1',
        grade: 5,
        grades: [5],
        subject: 'Математика',
        topic_hint: 'Обыкновенные дроби',
        prompt: 'Сократите дробь $\\frac{18}{24}$.',
        inferred_type: 'fraction',
        normalized_answer: '3/4',
        raw_answer: '3/4',
      }),
      makeCandidate({
        candidate_id: 'cand-expr-1',
        grade: 7,
        grades: [7],
        subject: 'Алгебра',
        topic_hint: 'Одночлены и многочлены',
        prompt: 'Упростите выражение $2x^2 + 3x - x^2$.',
        inferred_type: 'expression',
        normalized_answer: 'x^2 + 3x',
        raw_answer: '$x^2 + 3x$',
        variables: ['x'],
      }),
      makeCandidate({
        candidate_id: 'cand-open-1',
        grade: 8,
        grades: [8],
        subject: 'Геометрия',
        topic_hint: 'Четырёхугольники',
        prompt: 'Докажите, что диагонали прямоугольника равны.',
        inferred_type: 'open',
        normalized_answer: null,
        raw_answer: 'Прямоугольные треугольники равны по двум катетам.',
        sympy_status: 'skipped',
      }),
      makeCandidate({
        candidate_id: 'cand-drop-fig',
        has_figure: true,
        prompt: 'Найдите угол на рисунке.',
      }),
      makeCandidate({
        candidate_id: 'cand-drop-dirty',
        has_dirty_ocr: true,
        prompt: 'Вычислите repeat 2 + 2.',
      }),
      makeCandidate({
        candidate_id: 'cand-drop-mismatch',
        sympy_status: 'mismatch',
        prompt: 'Вычислите $2 + 2$.',
        normalized_answer: 5,
      }),
      makeCandidate({
        candidate_id: 'cand-drop-cleanup',
        needs_llm_math_cleanup: true,
        prompt: 'Вычислите $5! + 1$.',
        normalized_answer: 121,
      }),
    ];

    const res = await normalizeCandidates(candidates, {
      deterministicOnly: true,
      starterBankPath: null,
    });

    expect(res.mode).toBe('deterministic');
    expect(res.records).toHaveLength(4);
    expect(res.filtered.map((f) => `${f.candidate_id}:${f.reason}`)).toEqual([
      'cand-drop-fig:has_figure',
      'cand-drop-dirty:has_dirty_ocr',
      'cand-drop-mismatch:sympy_mismatch',
      'cand-drop-cleanup:needs_llm_math_cleanup',
    ]);

    // Prompt normalization check: \(...\) -> $...$, prose ! cleaned, parent_prompt prepended
    const numRec = res.records[0];
    expect(numRec.item.id).toBe(buildDeterministicBankId(candidates[0]));
    expect(numRec.item.id.length).toBeLessThanOrEqual(80);
    expect(numRec.item.question.prompt).toBe('Решите уравнение: $2x + 6 = 14$.');
    expect(numRec.item.question.hint).toBeTruthy();
    expect(numRec.meta.rephrased).toBe(false);

    // Open item gets rubric and maxPoints: 2
    const openRec = res.records[3];
    expect(openRec.item.question.type).toBe('open');
    expect(openRec.item.question.maxPoints).toBe(2);
    expect(openRec.item.question.rubric).toBeTruthy();

    // Every deterministically normalized record passes the authoritative validation gate
    const gate = validateBankBatch(res.records);
    expect(gate.rejected).toEqual([]);
    expect(gate.valid).toHaveLength(4);

    // With includeNeedsCleanup: true, cand-drop-cleanup is included too
    const withCleanup = await normalizeCandidates(candidates, {
      deterministicOnly: true,
      includeNeedsCleanup: true,
      starterBankPath: null,
    });
    expect(withCleanup.records).toHaveLength(5);
    expect(validateBankBatch(withCleanup.records).rejected).toEqual([]);
  });

  test('normalizeCopyAndMath preserves $5!$, escaped \\$, and ellipses while cleaning prose !, emoji, and empty delimiters', () => {
    expect(normalizeCopyAndMath('Вычислите $5!$! Срочно 🎯...')).toBe('Вычислите $5!$. Срочно ...');
    expect(normalizeCopyAndMath('Решите \\(x + 1 = 2\\) и \\[y = 3\\].')).toBe('Решите $x + 1 = 2$ и $$y = 3$$.');
    expect(normalizeCopyAndMath('Цена 5\\$ и $x = 1$!')).toBe('Цена 5\\$ и $x = 1$.');
    expect(normalizeCopyAndMath('\\$10! И ещё $2 + 2 = 4$!')).toBe('\\$10. И ещё $2 + 2 = 4$.');
    expect(normalizeCopyAndMath('Текст \\(\\) и $x=1$.')).toBe('Текст и $x=1$.');
    expect(normalizeCopyAndMath('Текст \\[   \\] и $y=2$.')).toBe('Текст и $y=2$.');
    expect(normalizeCopyAndMath('Текст $  $ и $$$$ и $z=3$.')).toBe('Текст и и $z=3$.');
  });

  test('resolveLlmConfig supports all presets and LLM_* env overrides', () => {
    expect(LLM_PROVIDER_PRESETS.polza.baseUrl).toBe('https://api.polza.ai/api/v1');
    expect(LLM_PROVIDER_PRESETS.polza.defaultModel).toBe('deepseek/deepseek-v4.1-flash-1017');
    expect(LLM_PROVIDER_PRESETS.routerai.baseUrl).toBe('https://routerai.ru/api/v1');
    expect(LLM_PROVIDER_PRESETS.routerai.defaultModel).toBe('anthropic/claude-haiku-5.5');
    expect(LLM_PROVIDER_PRESETS.deepseek.baseUrl).toBe('https://api.deepseek.com/v1');
    expect(LLM_PROVIDER_PRESETS.zai.baseUrl).toBe('https://api.z.ai/api/paas/v4');
    expect(LLM_PROVIDER_PRESETS.openrouter.baseUrl).toBe('https://openrouter.ai/api/v1');
    expect(LLM_PROVIDER_PRESETS.local.baseUrl).toBe('http://127.0.0.1:8080/v1');

    const cfg = resolveLlmConfig({
      provider: 'polza',
      env: {
        POLZA_API_KEY: 'polza-key',
        LLM_BASE_URL: 'https://custom.example/v1/',
        LLM_MODEL: 'custom/model',
      },
    });
    expect(cfg.baseUrl).toBe('https://custom.example/v1');
    expect(cfg.apiKey).toBe('polza-key');
    expect(cfg.model).toBe('custom/model');
  });

  test('parseLlmBatchJson handles markdown code fences and unescaped LaTeX backslashes', () => {
    const fenced = [
      'Вот результат:',
      '```json',
      '{"items":[{"candidate_id":"c1","prompt":"Вычислите $\\frac{1}{2} \\cdot 4$","topic":"Обыкновенные дроби","difficulty":1,"hint":"Сократите $4$ и $2$."}]}',
      '```',
    ].join('\n');
    const parsed1 = parseLlmBatchJson(fenced);
    expect(parsed1).toHaveLength(1);
    expect(parsed1[0].prompt).toBe('Вычислите $\\frac{1}{2} \\cdot 4$');

    // Single unescaped backslashes in LaTeX commands (both invalid JSON escapes like \sqrt and valid JSON escapes like \frac/\times)
    const sloppy = String.raw`{"items":[{"candidate_id":"c2","prompt":"Вычислите $\sqrt{9} + \frac{1}{2} \times 4$","topic":"Квадратные корни","difficulty":2,"hint":"Найдите корень."}]}`;
    const parsed2 = parseLlmBatchJson(sloppy);
    expect(parsed2).toHaveLength(1);
    expect(parsed2[0].prompt).toBe('Вычислите $\\sqrt{9} + \\frac{1}{2} \\times 4$');

    // Valid JSON where \frac and \times were parsed as form-feed/tab by JSON.parse
    const controlSloppy = String.raw`{"items":[{"candidate_id":"c3","prompt":"Вычислите $\frac{1}{2} \times 4$","topic":"Обыкновенные дроби","difficulty":1,"hint":"Умножьте дробь на $4$."}]}`;
    const parsed3 = parseLlmBatchJson(controlSloppy);
    expect(parsed3).toHaveLength(1);
    expect(parsed3[0].prompt).toBe('Вычислите $\\frac{1}{2} \\times 4$');
  });

  test('LLM batch mode supports fence parsing, retry with backoff, authoritative answer lock, dry-run, and resume', async () => {
    const tmp = makeTempDir();
    const checkpointPath = path.join(tmp, 'checkpoint.jsonl');

    const cands: StagedCandidate[] = [
      makeCandidate({
        candidate_id: 'llm-c1',
        prompt: 'Решите уравнение $3x - 9 = 0$.',
        inferred_type: 'number',
        normalized_answer: 3,
        raw_answer: '3',
      }),
      makeCandidate({
        candidate_id: 'llm-c2',
        grade: 5,
        grades: [5],
        subject: 'Математика',
        topic_hint: 'Дроби',
        prompt: 'Вычислите сумму [[tex: дробь 1 на 2]] и [[tex: дробь 1 на 4]].',
        inferred_type: 'fraction',
        normalized_answer: '3/4',
        raw_answer: '3/4',
        needs_llm_math_cleanup: true,
      }),
    ];

    // 1. Dry-run makes zero fetch calls and estimates tokens + USD/RUB cost
    let dryFetchCalls = 0;
    const dryFetch: FetchLike = async () => {
      dryFetchCalls += 1;
      throw new Error('fetch should not be called in dry-run');
    };
    const dryRes = await normalizeCandidates(cands, {
      provider: 'polza',
      dryRun: true,
      batchSize: 1,
      fetchImpl: dryFetch,
      env: {},
      starterBankPath: null,
    });
    expect(dryFetchCalls).toBe(0);
    expect(dryRes.dryRunEstimate).toBeDefined();
    expect(dryRes.dryRunEstimate?.pendingCount).toBe(2);
    expect(dryRes.dryRunEstimate?.batchCount).toBe(2);
    expect(dryRes.dryRunEstimate?.estimatedPromptTokens).toBeGreaterThan(100);
    expect(dryRes.dryRunEstimate?.estimatedCompletionTokens).toBe(440);
    expect(dryRes.dryRunEstimate?.estimatedRub).toBeGreaterThan(0);

    // 2. Live mocked LLM run with HTTP 429 retry on first attempt, fenced JSON response, and checkpoint write
    let callCount = 0;
    const mockFetch: FetchLike = async (_url, init) => {
      callCount += 1;
      if (callCount === 1) {
        return new Response('rate limited', { status: 429, headers: { 'retry-after': '0' } });
      }
      const body = JSON.parse(String(init?.body || '{}')) as {
        messages: Array<{ role: string; content: string }>;
      };
      const userPayload = JSON.parse(body.messages[1].content) as {
        tasks: Array<{ candidate_id: string }>;
      };
      const responseItems = userPayload.tasks.map((t) =>
        t.candidate_id === 'llm-c1'
          ? {
              candidate_id: 'llm-c1',
              prompt: 'Найдите корень линейного уравнения $3x - 9 = 0$.',
              topic: 'Выражения и линейные уравнения',
              difficulty: 1,
              hint: 'Перенесите $-9$ в правую часть и разделите на $3$.',
              answer: 999, // Deliberate hallucination: must be ignored in favor of SymPy verified 3
            }
          : {
              candidate_id: 'llm-c2',
              prompt: 'Найдите сумму дробей $\\frac{1}{2} + \\frac{1}{4}$.',
              topic: 'Несуществующая тема', // Must snap to canonical curriculum topic
              difficulty: 2,
              hint: 'Приведите дроби к знаменателю $4$.',
            },
      );
      const content = `\`\`\`json\n${JSON.stringify({ items: responseItems })}\n\`\`\``;
      return new Response(
        JSON.stringify({
          choices: [{ message: { content } }],
          usage: { prompt_tokens: 320, completion_tokens: 140 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const run1 = await normalizeCandidates([cands[0]], {
      provider: 'polza',
      apiKey: 'test-key',
      batchSize: 4,
      maxRetries: 2,
      baseDelayMs: 1,
      checkpointPath,
      resume: true,
      fetchImpl: mockFetch,
      env: {},
      starterBankPath: null,
    });

    expect(callCount).toBe(2); // 1 retry after 429 + 1 success
    expect(run1.records).toHaveLength(1);
    expect(run1.records[0].item.question.answer).toBe(3); // SymPy verified answer preserved
    expect(run1.records[0].meta.rephrased).toBe(true);
    expect(run1.promptTokens).toBe(320);
    expect(existsSync(checkpointPath)).toBe(true);

    // 3. Resume with both candidates: llm-c1 loaded from checkpoint, only llm-c2 sent to API
    const callsBeforeResume = callCount;
    const run2 = await normalizeCandidates(cands, {
      provider: 'polza',
      apiKey: 'test-key',
      batchSize: 4,
      maxRetries: 1,
      baseDelayMs: 1,
      checkpointPath,
      resume: true,
      fetchImpl: mockFetch,
      env: {},
      starterBankPath: null,
    });

    expect(callCount).toBe(callsBeforeResume + 1);
    expect(run2.resumedCount).toBe(1);
    expect(run2.processedCount).toBe(1);
    expect(run2.records).toHaveLength(2);
    const second = run2.records.find((r) => r.meta.candidate_id === 'llm-c2') as EnrichedBankRecord;
    expect(second.item.question.prompt).toBe('Найдите сумму дробей $\\frac{1}{2} + \\frac{1}{4}$.');
    expect(listCanonicalTopics({ starterBankPath: null })).toContain(second.item.topic);
    expect(validateBankBatch(run2.records).rejected).toEqual([]);
  });
});

describe('bank CLI end-to-end smoke flow', () => {
  test('normalize (--deterministic-only), validate, and stats produce valid outputs', async () => {
    const tmp = makeTempDir();
    const inputPath = path.join(tmp, 'verified.jsonl');
    const outDir = path.join(tmp, 'out');

    const lines = [
      makeCandidate({
        candidate_id: 'cli-1',
        prompt: 'Вычислите $5! - 20$.',
        inferred_type: 'number',
        normalized_answer: 100,
        raw_answer: '100',
      }),
      makeCandidate({
        candidate_id: 'cli-2',
        grade: 6,
        grades: [6],
        subject: 'Математика',
        topic_hint: 'Обыкновенные дроби',
        prompt: 'Вычислите $\\frac{2}{3} + \\frac{1}{6}$.',
        inferred_type: 'fraction',
        normalized_answer: '5/6',
        raw_answer: '5/6',
      }),
      makeCandidate({
        candidate_id: 'cli-drop-fig',
        has_figure: true,
        prompt: 'Найдите площадь фигуры на рисунке.',
      }),
    ];
    writeFileSync(inputPath, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`, 'utf8');

    const normCode = await runBankCli([
      'normalize',
      '--deterministic-only',
      '--in',
      inputPath,
      '--out-dir',
      outDir,
    ]);
    expect(normCode).toBe(0);

    const validBankPath = path.join(outDir, 'valid-bank.json');
    const validEnrichedPath = path.join(outDir, 'valid-enriched.jsonl');
    const rejectedPath = path.join(outDir, 'rejected.jsonl');
    const statsPath = path.join(outDir, 'bank-stats.json');

    expect(existsSync(validBankPath)).toBe(true);
    expect(existsSync(validEnrichedPath)).toBe(true);
    expect(existsSync(rejectedPath)).toBe(true);
    expect(existsSync(statsPath)).toBe(true);

    const validBank = JSON.parse(readFileSync(validBankPath, 'utf8')) as BankOutputItem[];
    expect(validBank).toHaveLength(2);

    const valCode = await runBankCli(['validate', validBankPath]);
    expect(valCode).toBe(0);

    const statsCode = await runBankCli(['stats', validEnrichedPath, '--json']);
    expect(statsCode).toBe(0);
  });
});
