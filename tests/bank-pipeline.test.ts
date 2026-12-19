import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isQuestionGroup } from '../lib.ts';
import { runBankCli } from '../scripts/bank/cli.ts';
import { importBankItems } from '../scripts/bank/import.ts';
import {
  calibrateDifficulty,
  LLM_PROVIDER_PRESETS,
  loadCleanupOverrides,
  normalizeCandidates,
  normalizeCopyAndMath,
  parseLlmBatchJson,
  resolveLlmConfig,
  sanitizeKatexMath,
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
import { createMigratedTestDb } from './helpers/db.ts';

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
    textbook_id: overrides.textbook_id ?? null,
    section_ref: overrides.section_ref ?? null,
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
    ...overrides,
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
  test('accepts all 9 leaf question types plus QuestionGroup, visual, solution, and rich metadata', () => {
    const items: BankOutputItem[] = [
      makeBankItem({
        id: 'qb-type-choice',
        topic: 'Рациональные числа',
        difficulty: 1,
        grade: 6,
        subject: 'Математика',
        tags: ['ВПР 6'],
        source: 'sdamgia',
        verified: false,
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
        id: 'qb-type-multi-choice',
        topic: 'Делимость чисел',
        difficulty: 2,
        grade: 5,
        subject: 'Математика',
        question: {
          id: 'qb-type-multi-choice',
          type: 'multi_choice',
          topic: 'Делимость чисел',
          prompt: 'Выберите все простые числа из списка.',
          options: ['$2$', '$9$', '$11$', '$15$'],
          answer: ['$2$', '$11$'],
          hint: 'Простое число имеет ровно два делителя.',
        },
      }),
      makeBankItem({
        id: 'qb-type-number',
        topic: 'Квадратные уравнения',
        difficulty: 2,
        grade: 8,
        subject: 'Алгебра',
        verified: true,
        question: {
          id: 'qb-type-number',
          type: 'number',
          topic: 'Квадратные уравнения',
          prompt: 'Найдите сумму корней уравнения $x^2 - 7x + 10 = 0$.',
          answer: 7,
          solution: 'По теореме Виета $x_1 + x_2 = 7$.',
          hint: 'Примените теорему Виета.',
        },
      }),
      makeBankItem({
        id: 'qb-type-number-set',
        topic: 'Квадратные уравнения',
        difficulty: 2,
        grade: 8,
        subject: 'Алгебра',
        verified: true,
        question: {
          id: 'qb-type-number-set',
          type: 'number_set',
          topic: 'Квадратные уравнения',
          prompt: 'Решите уравнение $x^2 - 3x - 10 = 0$.',
          answer: [-2, 5],
          solution: 'Корни уравнения равны $-2$ и $5$.',
          hint: 'Найдите дискриминант $D = 49$.',
        },
      }),
      makeBankItem({
        id: 'qb-type-fraction',
        topic: 'Обыкновенные дроби',
        difficulty: 1,
        grade: 5,
        subject: 'Математика',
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
        id: 'qb-type-interval',
        topic: 'Неравенства и метод интервалов',
        difficulty: 3,
        grade: 9,
        subject: 'Алгебра',
        tags: ['ОГЭ'],
        verified: true,
        question: {
          id: 'qb-type-interval',
          type: 'interval',
          topic: 'Неравенства и метод интервалов',
          prompt: 'Решите неравенство $(x - 2)(x - 5) > 0$.',
          answer: '(-\\infty; 2) \\cup (5; +\\infty)',
          hint: 'Отметьте нули $2$ и $5$ на числовой прямой.',
        },
      }),
      makeBankItem({
        id: 'qb-type-expression',
        topic: 'Логарифмы',
        difficulty: 3,
        grade: 10,
        subject: 'Алгебра и начала математического анализа',
        tags: ['ЕГЭ Профиль'],
        question: {
          id: 'qb-type-expression',
          type: 'expression',
          topic: 'Логарифмы',
          prompt: 'Запишите значение выражения $\\log_2(x) + \\sin(30^\\circ)$.',
          answer: '\\log_2(x) + sin(30^\\circ)',
          variables: ['x'],
          placeholder: 'Введите выражение через x',
          hint: 'Учтите, что $\\sin(30^\\circ) = \\frac{1}{2}$.',
        },
      }),
      makeBankItem({
        id: 'qb-type-matching',
        topic: 'Функции и графики',
        difficulty: 2,
        grade: 9,
        subject: 'Алгебра',
        question: {
          id: 'qb-type-matching',
          type: 'matching',
          topic: 'Функции и графики',
          prompt: 'Установите соответствие между функциями и их графиками.',
          left: ['$y = 2x$', '$y = x^2$'],
          right: ['Прямая', 'Парабола'],
          answer: {
            '$y = 2x$': 'Прямая',
            '$y = x^2$': 'Парабола',
          },
          visual: {
            kind: 'plot',
            spec: 'x: -3..3\ny: -3..5\nfn: x^2 "Парабола"',
            caption: 'График квадратичной функции $y = x^2$.',
          },
          hint: 'Линейная функция задаёт прямую.',
        },
      }),
      makeBankItem({
        id: 'qb-type-open',
        topic: 'Треугольники',
        difficulty: 4,
        grade: 7,
        subject: 'Геометрия',
        question: {
          id: 'qb-type-open',
          type: 'open',
          topic: 'Треугольники',
          prompt: 'Докажите, что в равнобедренном треугольнике на рисунке медиана к основанию является высотой.',
          visual: {
            kind: 'geometry',
            spec: 'point: A 0 0\npoint: B 4 0\npoint: C 2 3\npolygon: A B C',
            alt: 'Равнобедренный треугольник ABC',
          },
          answer: 'Треугольники равны по трём сторонам, следовательно углы при основании медианы равны и в сумме дают $180^\\circ$.',
          rubric: '1 балл — доказано равенство треугольников; 1 балл — сделан вывод о прямом угле.',
          maxPoints: 2,
          hint: 'Воспользуйтесь третьим признаком равенства треугольников.',
        },
      }),
      makeBankItem({
        id: 'qb-type-group',
        topic: 'Действия с натуральными числами',
        difficulty: 1,
        grade: 5,
        subject: 'Математика',
        question: {
          id: 'qb-type-group',
          type: 'group',
          topic: 'Действия с натуральными числами',
          prompt: 'Вычислите значения выражений:',
          solution: 'Выполните сложение и умножение отдельно в каждом пункте.',
          subquestions: [
            {
              id: 'qb-type-group-a',
              type: 'number',
              prompt: '$2 + 3$',
              answer: 5,
            },
            {
              id: 'qb-type-group-b',
              type: 'interval',
              prompt: 'Запишите отрезок от $1$ до $4$.',
              answer: '[1; 4]',
            },
          ],
        },
      }),
    ];

    const res = validateBankBatch(items);
    expect(res.rejected).toEqual([]);
    expect(res.valid).toHaveLength(10);
    expect(res.summary.verified).toBe(3);
    expect(res.summary.byType).toEqual({
      choice: 1,
      multi_choice: 1,
      number: 1,
      number_set: 1,
      fraction: 1,
      interval: 1,
      expression: 1,
      matching: 1,
      open: 1,
      group: 1,
    });
    expect(res.summary.byTag).toEqual({
      'ВПР 6': 1,
      'ОГЭ': 1,
      'ЕГЭ Профиль': 1,
    });
  });

  test('validates QuestionGroup subquestions, interval, matching, solution, visual, and rich metadata strictly', () => {
    // Bad KaTeX inside group subquestion
    const badGroupSub = makeBankItem({
      id: 'qb-group-bad-sub',
      question: {
        id: 'qb-group-bad-sub',
        type: 'group',
        prompt: 'Решите подзадания:',
        subquestions: [
          { id: 'qb-group-bad-sub-a', type: 'number', prompt: 'Вычислите $\\frac{1}{$.', answer: 1 },
        ],
      },
    });
    expect(validateBankItem(badGroupSub).issues.some((i) => i.code === 'katex_error')).toBe(true);

    // Inverted interval & closed infinity rejected
    for (const badIv of ['[5; 2]', '[-\\infty; 1]', '(2; 2)', 'не промежуток']) {
      const ivItem = makeBankItem({
        id: 'qb-iv-bad',
        question: { id: 'qb-iv-bad', type: 'interval', prompt: 'Решите неравенство.', answer: badIv },
      });
      const res = validateBankItem(ivItem);
      expect(res.ok).toBe(false);
      expect(
        res.issues.some((i) => i.code === 'interval_parse_error' || i.code === 'lib_validate_homework'),
      ).toBe(true);
    }

    // Bad KaTeX in matching left/right
    const badMatching = makeBankItem({
      id: 'qb-match-bad',
      question: {
        id: 'qb-match-bad',
        type: 'matching',
        prompt: 'Сопоставьте.',
        left: ['$\\frac{1}{$', '$x^2$'],
        right: ['A', 'B'],
        answer: { '$\\frac{1}{$': 'A', '$x^2$': 'B' },
      },
    });
    expect(validateBankItem(badMatching).issues.some((i) => i.code === 'katex_error')).toBe(true);

    // Bad KaTeX & prose exclamation in solution
    const badSol = makeBankItem({
      id: 'qb-sol-bad',
      question: {
        id: 'qb-sol-bad',
        type: 'number',
        prompt: 'Вычислите $2 + 2$.',
        answer: 4,
        solution: 'Ответ готов! И формула $\\unknowncmd{x}$.',
      },
    });
    const solRes = validateBankItem(badSol);
    expect(solRes.ok).toBe(false);
    expect(solRes.issues.some((i) => i.code === 'exclamation_forbidden')).toBe(true);
    expect(solRes.issues.some((i) => i.code === 'katex_error')).toBe(true);

    // Invalid visual diagram spec and unsafe image URL
    const badVisualPlot = makeBankItem({
      id: 'qb-vis-plot-bad',
      question: {
        id: 'qb-vis-plot-bad',
        type: 'number',
        prompt: 'Найдите значение.',
        answer: 1,
        visual: { kind: 'plot', spec: 'x: 5..1' },
      },
    });
    expect(validateBankItem(badVisualPlot).issues.some((i) => i.code === 'invalid_visual_diagram')).toBe(true);

    const badVisualImg = makeBankItem({
      id: 'qb-vis-img-bad',
      question: {
        id: 'qb-vis-img-bad',
        type: 'number',
        prompt: 'Найдите значение.',
        answer: 1,
        visual: { kind: 'image', url: 'javascript:alert(1)' },
      },
    });
    expect(validateBankItem(badVisualImg).issues.some((i) => i.code === 'lib_validate_homework')).toBe(true);

    // Invalid rich metadata bounds (grade 4, tag with !, source > 60)
    expect(validateBankItem(makeBankItem({ grade: 4 })).issues.some((i) => i.code === 'invalid_grade')).toBe(true);
    expect(validateBankItem(makeBankItem({ tags: ['ОГЭ!'] })).issues.some((i) => i.code === 'exclamation_forbidden')).toBe(true);
    expect(validateBankItem(makeBankItem({ source: 's'.repeat(61) })).issues.some((i) => i.code === 'invalid_source')).toBe(true);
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

  test('enforces expression.ts compatibility: accepts valid algebraic answers (incl. \\log_a and degrees), rejects intervals, multi-roots, unsupported syntax, and empty domains', () => {
    for (const okExpr of [
      { answer: 'x^2 + 3x', variables: ['x'] },
      { answer: '\\log_2(x)', variables: ['x'] },
      { answer: 'sin(30^\\circ) + cos(60°)', variables: [] },
    ]) {
      const validExpr = makeBankItem({
        id: 'qb-expr-ok',
        topic: 'Многочлены и разложение на множители',
        question: {
          id: 'qb-expr-ok',
          type: 'expression',
          prompt: 'Упростите выражение.',
          answer: okExpr.answer,
          ...(okExpr.variables.length > 0 ? { variables: okExpr.variables } : {}),
        },
      });
      expect(validateBankItem(validExpr).ok).toBe(true);
    }

    for (const badExpr of ['(-\\infty; 2]', '-3; 5', '±2', 'x > 2', '\\int x dx', 'x_1']) {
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
        exam: 'vpr7',
        solution: 'Перенесём $6$ в правую часть: $2x = 8$, откуда $x = 4$!',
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
        grade: 10,
        grades: [10],
        subject: 'Алгебра и начала математического анализа',
        exam: 'ege',
        topic_hint: 'Логарифмы',
        prompt: 'Упростите выражение $\\log_2(x) + 30^\\circ$.',
        inferred_type: 'expression',
        normalized_answer: '\\log_2(x) + 30^\\circ',
        raw_answer: '$\\log_2(x) + 30^\\circ$',
        variables: ['x'],
      }),
      makeCandidate({
        candidate_id: 'cand-interval-1',
        grade: 9,
        grades: [9],
        subject: 'Алгебра',
        exam: 'oge',
        topic_hint: 'Неравенства и метод интервалов',
        prompt: 'Решите неравенство $x \\le 2$.',
        inferred_type: 'interval',
        normalized_answer: '(-\\infty; 2]',
        raw_answer: '(-\\infty; 2]',
        sympy_status: 'verified',
      }),
      makeCandidate({
        candidate_id: 'cand-numset-1',
        grade: 8,
        grades: [8],
        subject: 'Алгебра',
        topic_hint: 'Квадратные уравнения',
        prompt: 'Найдите корни уравнения $x^2 - 9 = 0$.',
        inferred_type: 'number_set',
        normalized_answer: [3, -3],
        raw_answer: '-3; 3',
        sympy_status: 'verified',
      }),
      makeCandidate({
        candidate_id: 'cand-open-1',
        grade: 4,
        grades: [4],
        subject: 'Геометрия',
        topic_hint: 'Четырёхугольники',
        prompt: 'Докажите, что диагонали прямоугольника равны.',
        inferred_type: 'open',
        normalized_answer: null,
        raw_answer: 'Прямоугольные треугольники равны по двум катетам.',
        solution: 'Сломанный LaTeX $\\frac{1}{$ должен быть безопасно пропущен.',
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
    expect(res.records).toHaveLength(6);
    expect(res.filtered.map((f) => `${f.candidate_id}:${f.reason}`)).toEqual([
      'cand-drop-fig:has_figure',
      'cand-drop-dirty:has_dirty_ocr',
      'cand-drop-mismatch:sympy_mismatch',
      'cand-drop-cleanup:needs_llm_math_cleanup',
    ]);

    // Prompt normalization + rich metadata + cleaned solution check
    const numRec = res.records[0];
    expect(numRec.item.id).toBe(buildDeterministicBankId(candidates[0]));
    expect(numRec.item.id.length).toBeLessThanOrEqual(80);
    expect(numRec.item.question.prompt).toBe('Решите уравнение: $2x + 6 = 14$.');
    expect(numRec.item.question.hint).toBeTruthy();
    expect(numRec.item.question.solution).toBe('Перенесём $6$ в правую часть: $2x = 8$, откуда $x = 4$.');
    expect(numRec.item.grade).toBe(7);
    expect(numRec.item.subject).toBe('Алгебра');
    expect(numRec.item.tags).toEqual(['ВПР 7']);
    expect(numRec.item.source).toBe('textbook_ocr');
    expect(numRec.item.fingerprint).toBeTruthy();
    expect(numRec.item.verified).toBe(true);
    expect(numRec.meta.rephrased).toBe(false);

    // Interval & number_set preserved as auto-graded leaf types with exam tags
    const ivRec = res.records[3];
    expect(!isQuestionGroup(ivRec.item.question) && ivRec.item.question.type).toBe('interval');
    expect(ivRec.item.tags).toEqual(['ОГЭ']);
    const nsRec = res.records[4];
    expect(!isQuestionGroup(nsRec.item.question) && nsRec.item.question.type).toBe('number_set');
    expect(!isQuestionGroup(nsRec.item.question) && nsRec.item.question.answer).toEqual([-3, 3]);

    // Open item gets rubric, maxPoints: 2, out-of-range grade 4 omitted cleanly, broken solution omitted cleanly
    const openRec = res.records[5];
    expect(isQuestionGroup(openRec.item.question)).toBe(false);
    if (!isQuestionGroup(openRec.item.question)) {
      expect(openRec.item.question.type).toBe('open');
      expect(openRec.item.question.maxPoints).toBe(2);
      expect(openRec.item.question.rubric).toBeTruthy();
      expect(openRec.item.question.solution).toBeUndefined();
    }
    expect(openRec.item.grade).toBeUndefined();
    expect(openRec.item.verified).toBe(false);

    // Every deterministically normalized record passes the authoritative validation gate
    const gate = validateBankBatch(res.records);
    expect(gate.rejected).toEqual([]);
    expect(gate.valid).toHaveLength(6);

    // With includeNeedsCleanup: true, cand-drop-cleanup is included too
    const withCleanup = await normalizeCandidates(candidates, {
      deterministicOnly: true,
      includeNeedsCleanup: true,
      starterBankPath: null,
    });
    expect(withCleanup.records).toHaveLength(7);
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
    expect(!isQuestionGroup(run1.records[0].item.question) && run1.records[0].item.question.answer).toBe(3); // SymPy verified answer preserved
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

    const validBankPath = path.join(outDir, 'custom-bank.json');
    const normCode = await runBankCli([
      'normalize',
      '--deterministic-only',
      '--in',
      inputPath,
      '--out',
      validBankPath,
    ]);
    expect(normCode).toBe(0);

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

describe('sanitizeKatexMath and aligned topic routing regressions', () => {
  test('repairs unambiguous stereometry subscripts, glued commands, cases typo, and unbalanced \\left|', () => {
    expect(sanitizeKatexMath('ABCDA_{1B}_{1C}_{1D}_1')).toBe('ABCDA_1B_1C_1D_1');
    expect(sanitizeKatexMath('\\angleABC + \\angleACB = 90^\\circ')).toBe('\\angle ABC + \\angle ACB = 90^\\circ');
    expect(sanitizeKatexMath('\\begin{cases} x > 0 \\\\ y < 1 \\end{case}')).toBe(
      '\\begin{cases} x > 0 \\\\ y < 1 \\end{cases}',
    );
    expect(sanitizeKatexMath('\\overlineabcd + \\mathcalE')).toBe('\\overline{abcd} + \\mathcal{E}');
    expect(sanitizeKatexMath('111\\hm+1/9')).toBe('111+1/9');
    expect(sanitizeKatexMath('\\left| \\log_{x} \\frac{x}{4} | \\le 1')).toBe('| \\log_{x} \\frac{x}{4} | \\le 1');
    expect(sanitizeKatexMath('\\sqrt[4]\\frac{ax}{b^2} + x_\\sqrt{2}')).toBe('\\sqrt[4]{\\frac{ax}{b^2}} + x_{\\sqrt{2}}');

    // Validated through the full KaTeX gate inside validateBankItem
    const res = validateBankItem({
      id: 'qb-katex-fix-1',
      topic: 'Многогранники и сечения',
      difficulty: 3,
      question: {
        id: 'qb-katex-fix-1',
        type: 'number',
        topic: 'Многогранники и сечения',
        prompt: normalizeCopyAndMath('В кубе $ABCDA_{1B}_{1C}_{1D}_1$ найдите $\\angleABC$.'),
        answer: 90,
        hint: 'Используйте свойства граней куба.',
      },
    });
    expect(res.ok).toBe(true);
  });

  test('routes probability, graphs, Bernoulli trials, and isolates umbrella OGE/EGE tracks', () => {
    const opts = { starterBankPath: null };

    expect(
      mapToCanonicalTopic(
        {
          grade: 7,
          subject: 'Вероятность и статистика',
          topic_hint: 'Графы',
          prompt: 'Сколько рёбер в графе с 6 вершинами, если степень каждой вершины равна 3?',
        },
        opts,
      ),
    ).toBe('Графы');

    expect(
      mapToCanonicalTopic(
        {
          grade: 7,
          subject: 'Вероятность и статистика',
          topic_hint: 'Случайные события и вероятность',
          prompt: 'Определите относительную частоту выпадения орла в серии из 100 бросков.',
        },
        opts,
      ),
    ).toBe('Случайные события и вероятность');

    expect(
      mapToCanonicalTopic(
        {
          grade: 11,
          subject: 'Подготовка к ЕГЭ',
          exam: 'ege',
          topic_hint: 'Теоремы о вероятностях событий',
          prompt: 'Стрелок стреляет по пяти одинаковым мишеням. Вероятность поразить мишень каждым выстрелом равна 0,6.',
        },
        opts,
      ),
    ).toBe('Геометрическая вероятность и испытания Бернулли');

    // Non-OGE grade 6 word problem containing "первый" and "часть" must NOT leak into OGE Part 1
    const grade6Topic = mapToCanonicalTopic(
      {
        grade: 6,
        subject: 'Математика',
        exam: 'vpr6',
        topic_hint: 'Разные задачи',
        prompt: 'В первый день продали третью часть яблок, а во второй день — остальные 40 кг.',
      },
      opts,
    );
    expect(grade6Topic).not.toBe('Подготовка к ОГЭ: первая часть');
  });

  test('routes ЕГЭ База, ОГЭ №23–25, ЕГЭ Профиль ч.1, Избранные теоремы планиметрии, and thin ViS topics without legacy ghosts', () => {
    const opts = { starterBankPath: null };

    // 1. ЕГЭ Базовый уровень (`exam: 'egeb'`) and strict isolation from EGE Profile
    expect(
      mapToCanonicalTopic(
        {
          grade: 11,
          subject: 'Подготовка к ЕГЭ',
          exam: 'egeb',
          source_ref: 'Тип 18 № 506001',
          topic_hint: 'Анализ утверждений',
          prompt: 'Выберите верные утверждения о свойствах чисел.',
        },
        opts,
      ),
    ).toBe('ЕГЭ Базовый уровень');

    expect(
      mapToCanonicalTopic(
        {
          grade: 11,
          subject: 'Подготовка к ЕГЭ',
          exam: 'ege',
          source_ref: 'Тип 19 № 548569',
          topic_hint: 'Новые задания банка MathЕГЭ',
          prompt: 'На доске написано 70 чисел. Какое наибольшее количество чисел можно стереть?',
        },
        opts,
      ),
    ).not.toBe('ЕГЭ Профиль: первая часть и №13');

    // 2. ЕГЭ Профиль Part 1 (#1, #3, #6, #9)
    expect(
      mapToCanonicalTopic(
        {
          grade: 11,
          subject: 'Подготовка к ЕГЭ',
          exam: 'ege',
          source_ref: 'Тип 9 № 27955',
          topic_hint: 'Задачи с прикладным содержанием',
          prompt: 'Для обогрева помещения используется формула $Q = cm\\Delta t$. Найдите $t$.',
        },
        opts,
      ),
    ).toBe('ЕГЭ Профиль: первая часть и №13');

    // 3. ОГЭ №23–25 geometry routing & isolation of non-23-25 (`Тип Д5`)
    expect(
      mapToCanonicalTopic(
        {
          grade: 9,
          subject: 'Подготовка к ОГЭ',
          exam: 'oge',
          source_ref: 'Тип 25 № 353456',
          topic_hint: 'Четырёхугольники',
          prompt: 'В трапеции ABCD основания равны 12 и 18. Найдите отрезок, соединяющий середины диагоналей.',
        },
        opts,
      ),
    ).toBe('Геометрия второй части ОГЭ (№23–25)');

    expect(
      mapToCanonicalTopic(
        {
          grade: 9,
          subject: 'Подготовка к ОГЭ',
          exam: 'oge',
          source_ref: 'Тип Д5 № 132757',
          topic_hint: 'Окружность',
          prompt: 'Сколько спиц в колесе, в котором угол между соседними спицами равен 18°?',
        },
        opts,
      ),
    ).not.toBe('Геометрия второй части ОГЭ (№23–25)');

    // 4. Избранные теоремы планиметрии & thin ViS topics
    expect(
      mapToCanonicalTopic(
        {
          grade: 9,
          subject: 'Геометрия',
          topic_hint: 'Задачи на треугольник',
          prompt: 'Примените теорему Менелая и найдите отношение отрезков на стороне $BC$.',
        },
        opts,
      ),
    ).toBe('Избранные теоремы планиметрии');

    expect(
      mapToCanonicalTopic(
        {
          grade: 11,
          subject: 'Вероятность и статистика',
          topic_hint: 'Выборочные данные',
          prompt: 'Постройте прямую линейной регрессии и найдите коэффициент корреляции выборки.',
        },
        opts,
      ),
    ).toBe('Статистика, корреляция и регрессия');

    expect(
      mapToCanonicalTopic(
        {
          grade: 10,
          subject: 'Вероятность и статистика',
          topic_hint: 'Дискретная величина',
          prompt: 'Задана таблица распределения случайной величины $X$. Найдите математическое ожидание и дисперсию.',
        },
        opts,
      ),
    ).toBe('Случайные величины');

    // 5. No non-curriculum ghost topics even when a legacy starter-bank file exists
    const tmp = makeTempDir();
    const legacySb = path.join(tmp, 'legacy-starter.json');
    writeFileSync(
      legacySb,
      JSON.stringify([
        { id: 'sb-1', topic: 'Пропорции и отношения', difficulty: 1, question: { id: 'sb-1', type: 'number', prompt: 'x', answer: 1 } },
        { id: 'sb-2', topic: 'Геометрия: треугольники и площади', difficulty: 2, question: { id: 'sb-2', type: 'number', prompt: 'y', answer: 2 } },
      ]),
      'utf8',
    );
    const topicsWithLegacy = listCanonicalTopics({ starterBankPath: legacySb });
    expect(topicsWithLegacy).not.toContain('Пропорции и отношения');
    expect(topicsWithLegacy).not.toContain('Геометрия: треугольники и площади');
  });

  test('repairs extended unambiguous KaTeX slips while keeping genuinely broken formulas rejected', () => {
    expect(sanitizeKatexMath('S = \\frac{1}{2} d_{1d}_2 \\sin \\alpha')).toBe(
      'S = \\frac{1}{2} d_1d_2 \\sin \\alpha',
    );
    expect(sanitizeKatexMath('p_{1V}_1^{1,4} = p_{2V}_2^{1,4}')).toBe('p_1V_1^{1,4} = p_2V_2^{1,4}');
    expect(sanitizeKatexMath('a_{2024a}_{2025}')).toBe('a_{2024}a_{2025}');
    expect(sanitizeKatexMath('\\log _ \\sqrt[6]{13} 13 + \\log _ \\frac{1}{4} x')).toBe(
      '\\log _{\\sqrt[6]{13}} 13 + \\log _{\\frac{1}{4}} x',
    );
    expect(sanitizeKatexMath('\\sqrt[\\frac{5}{3}]\\sqrt[3]{x^{10}}')).toBe(
      '\\sqrt[\\frac{5}{3}]{\\sqrt[3]{x^{10}}}',
    );
    expect(sanitizeKatexMath('\\frac{5!\\+6!}{8!\\-7!} + 306\\·54')).toBe(
      '\\frac{5!+6!}{8!-7!} + 306 \\cdot 54',
    );
    expect(sanitizeKatexMath('(-\\∞; 1) \\rigth')).toBe('(-\\infty; 1) \\right');
    expect(sanitizeKatexMath('\\sin x (2 \\sin x - 3\\ctgx) = 3')).toBe(
      '\\sin x (2 \\sin x - 3\\ctg x) = 3',
    );
    expect(sanitizeKatexMath('t = \\frac{L}{u} \\mathop\\rm ctg\\nolimits \\alpha')).toBe(
      't = \\frac{L}{u} \\operatorname{ctg} \\alpha',
    );
    expect(sanitizeKatexMath('\\overlinexy9z + \\boldsymbola')).toBe('\\overline{xy9z} + \\boldsymbol{a}');
    expect(sanitizeKatexMath('\\left | 2x^2 - 1 | \\ge 3')).toBe('| 2x^2 - 1 | \\ge 3');

    // Genuinely truncated/ambiguous formula must still fail the strict KaTeX gate
    const broken = validateBankItem(
      makeBankItem({
        id: 'qb-katex-still-broken',
        question: {
          id: 'qb-katex-still-broken',
          type: 'open',
          prompt: normalizeCopyAndMath('Решите уравнение $b^{\\tfrac9} 10 = 1$.'),
          rubric: '1 балл за решение.',
          maxPoints: 1,
        },
      }),
    );
    expect(broken.ok).toBe(false);
    expect(broken.issues.some((i) => i.code === 'katex_error')).toBe(true);
  });

  test('calibrates difficulty 1..5 accurately for EGE #18/#19/#14/#17, OGE #25, starred textbook exercises, and Prasolov', () => {
    expect(
      calibrateDifficulty(
        makeCandidate({ source: 'sdamgia', exam: 'ege', source_ref: 'Тип 18 № 508001', difficulty_hint: 4 }),
        'Задачи с параметром',
      ),
    ).toBe(5);
    expect(
      calibrateDifficulty(
        makeCandidate({ source: 'sdamgia', exam: 'ege', source_ref: 'Тип 19 № 508002', difficulty_hint: 4 }),
        'Теория чисел (№19)',
      ),
    ).toBe(5);
    const longProofComputePrompt =
      'В правильной четырёхугольной пирамиде SABCD с вершиной S сторона основания равна 6, а боковое ребро равно 9. ' +
      'На рёбрах AB и SC отмечены точки M и K соответственно так, что AM : MB = 1 : 2 и SK : KC = 2 : 1. ' +
      'Через точки M, K и центр основания проведена плоскость сечения. ' +
      'а) Докажите, что плоскость сечения перпендикулярна плоскости основания. ' +
      'б) Найдите площадь полученного сечения пирамиды SABCD.';
    expect(longProofComputePrompt.length).toBeGreaterThanOrEqual(380);
    expect(
      calibrateDifficulty(
        makeCandidate({
          source: 'sdamgia',
          exam: 'ege',
          source_ref: 'Тип 14 № 508014',
          difficulty_hint: 4,
          prompt: longProofComputePrompt,
        }),
        'Многогранники и сечения',
      ),
    ).toBe(5);
    expect(
      calibrateDifficulty(
        makeCandidate({
          source: 'sdamgia',
          exam: 'ege',
          source_ref: 'Тип 17 № 508017',
          difficulty_hint: 4,
          prompt: 'а) Докажите, что треугольники подобны. б) Найдите радиус описанной окружности.',
        }),
        'Окружность',
      ),
    ).toBe(4);
    expect(
      calibrateDifficulty(
        makeCandidate({ source: 'sdamgia', exam: 'oge', source_ref: 'Тип 25 № 353001', difficulty_hint: 4 }),
        'Геометрия второй части ОГЭ (№23–25)',
      ),
    ).toBe(5);
    expect(
      calibrateDifficulty(
        makeCandidate({
          source: 'textbook_ocr',
          source_id: 'nikolsky-10',
          grade: 10,
          exercise_number: '5.12*',
          difficulty_hint: 3,
        }),
        'Логарифмы',
      ),
    ).toBe(5);
    expect(
      calibrateDifficulty(
        makeCandidate({
          source: 'textbook_ocr',
          source_id: 'prasolov-planimetry',
          grade: 9,
          exercise_number: '1.4',
          difficulty_hint: 4,
        }),
        'Подобие треугольников',
      ),
    ).toBe(4);
  });

  test('propagates textbookId, sectionRef, exerciseNumber through normalize -> validate -> importBankItems (11-col fallback & 14-col schema) and supports cleanup overrides', async () => {
    const tmp = makeTempDir();
    const overridesPath = path.join(tmp, 'llm-cleanup-overrides.jsonl');
    writeFileSync(
      overridesPath,
      [
        JSON.stringify({
          candidate_id: 'tb-atanasyan-7-9-245-a',
          reason: 'needs_llm_math_cleanup',
          prompt: 'В треугольнике $ABC$ сторона $AB = 6$, найдите периметр.',
          katex_valid: true,
          model: 'qwen4-35b-a3b',
        }),
        JSON.stringify({
          candidate_id: 'cand-invalid-override',
          prompt: 'Ignored because katex_valid=false',
          katex_valid: false,
        }),
      ].join('\n') + '\n',
      'utf8',
    );

    const loadedOverrides = loadCleanupOverrides(overridesPath);
    expect(loadedOverrides.size).toBe(1);

    const tbCand = makeCandidate({
      candidate_id: 'tb-atanasyan-7-9-245-a',
      source: 'textbook_ocr',
      source_id: 'atanasyan-7-9',
      textbook_id: 'atanasyan-7-9',
      section_ref: 'Глава III, § 2',
      exercise_number: '245',
      sub_label: 'а',
      grade: 7,
      grades: [7],
      subject: 'Геометрия',
      topic_hint: 'Параллельные прямые',
      prompt: 'В треугольнике [[tex: ABC]] сторона AB = 6.',
      needs_llm_math_cleanup: true,
      inferred_type: 'number',
      normalized_answer: 18,
      raw_answer: '18',
    });
    const nonTbCand = makeCandidate({
      candidate_id: 'sdamgia-egeb-506001',
      source: 'sdamgia',
      source_id: 'sdamgia-egeb',
      source_ref: 'Тип 18 № 506001',
      textbook_id: null,
      section_ref: null,
      exercise_number: '506001',
      sub_label: null,
      grade: 11,
      grades: [11],
      subject: 'Подготовка к ЕГЭ',
      exam: 'egeb',
      topic_hint: 'Анализ утверждений',
      prompt: 'Выберите номер верного утверждения о делимости на $3$.',
      inferred_type: 'number',
      normalized_answer: 2,
      raw_answer: '2',
    });

    const norm = await normalizeCandidates([tbCand, nonTbCand], {
      deterministicOnly: true,
      cleanupOverridesPath: overridesPath,
      starterBankPath: null,
    });
    expect(norm.records).toHaveLength(2);

    const tbItem = norm.records[0].item;
    expect(tbItem.textbookId).toBe('atanasyan-7-9');
    expect(tbItem.sectionRef).toBe('Глава III, § 2');
    expect(tbItem.exerciseNumber).toBe('245 а)');
    expect(tbItem.question.prompt).toBe('В треугольнике $ABC$ сторона $AB = 6$, найдите периметр.');

    const nonTbItem = norm.records[1].item;
    expect(nonTbItem.textbookId).toBeUndefined();
    expect(nonTbItem.sectionRef).toBeUndefined();
    expect(nonTbItem.exerciseNumber).toBeUndefined();

    // Gate accepts valid attribution and rejects invalid textbookId format
    const gate = validateBankBatch(norm.records);
    expect(gate.rejected).toEqual([]);
    expect(gate.valid).toHaveLength(2);
    expect(validateBankItem(makeBankItem({ textbookId: 'BAD ID!' })).issues.some((i) => i.code === 'invalid_textbook_id')).toBe(true);

    // DB import works cleanly on both 11-column pre-0031 schema and 14-column post-0031 schema
    const db = await createMigratedTestDb();
    try {
      const preRes = await importBankItems(db.sql, gate.valid, { upsert: true });
      expect(preRes.inserted).toBe(2);

      // Simulate migration 0031 columns and re-upsert
      await db.sql`ALTER TABLE question_bank ADD COLUMN IF NOT EXISTS textbook_id text`;
      await db.sql`ALTER TABLE question_bank ADD COLUMN IF NOT EXISTS section_ref text`;
      await db.sql`ALTER TABLE question_bank ADD COLUMN IF NOT EXISTS exercise_number text`;

      const postRes = await importBankItems(db.sql, gate.valid, { upsert: true });
      expect(postRes.updated).toBe(2);

      const rows = await db.sql<{
        id: string;
        textbook_id: string | null;
        section_ref: string | null;
        exercise_number: string | null;
      }>`SELECT id, textbook_id, section_ref, exercise_number FROM question_bank ORDER BY id`;
      const tbRow = rows.find((r) => r.id === tbItem.id);
      const nonTbRow = rows.find((r) => r.id === nonTbItem.id);
      expect(tbRow?.textbook_id).toBe('atanasyan-7-9');
      expect(tbRow?.section_ref).toBe('Глава III, § 2');
      expect(tbRow?.exercise_number).toBe('245 а)');
      expect(nonTbRow?.textbook_id).toBeNull();
      expect(nonTbRow?.section_ref).toBeNull();
      expect(nonTbRow?.exercise_number).toBeNull();
    } finally {
      await db.sql.end();
    }
  });
});
