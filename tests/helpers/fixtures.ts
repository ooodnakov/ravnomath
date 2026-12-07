import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { HomeworkData } from '../../lib.ts';
import type { StarterBankItem } from '../../server/modules/bank-seed.ts';
import type { TextbookCatalogEntry } from '../../server/modules/textbooks.ts';

export interface TestContentFixtures {
  rootDir: string;
  notesDir: string;
  starterBankPath: string;
  initialHomeworkPath: string;
  textbooksPath: string;
  cleanup: () => void;
}

export const SYNTHETIC_TEXTBOOKS: TextbookCatalogEntry[] = [
  {
    id: 'math-6-sample',
    title: 'Математика. 6 класс',
    authors: 'Иванов И. И., Петров П. П.',
    grade: '6 класс',
    year: 2023,
    subject: 'Математика',
    publisher: 'Учебное издательство',
    url: 'https://example.org/textbooks/math-6',
    sortOrder: 10,
  },
  {
    id: 'algebra-7-sample',
    title: 'Алгебра. 7 класс',
    authors: 'Сидоров С. С.',
    grade: '7 класс',
    year: 2024,
    subject: 'Алгебра',
    publisher: 'Учебное издательство',
    url: '',
    sortOrder: 20,
  },
];

export const SYNTHETIC_INITIAL_HOMEWORK: HomeworkData = {
  title: 'Стартовая проверочная работа',
  description: 'Синтетический набор заданий для тестов.',
  questions: [
    {
      id: 'q1',
      type: 'choice',
      topic: 'Дроби',
      prompt: 'Какая дробь больше?',
      options: ['$\\frac{3}{4}$', '$\\frac{2}{3}$'],
      answer: '$\\frac{3}{4}$',
      hint: 'Приведите дроби к общему знаменателю.',
    },
    {
      id: 'q2',
      type: 'number',
      topic: 'Уравнения',
      prompt: 'Решите уравнение $2x + 4 = 10$.',
      answer: 3,
      hint: 'Вычтите $4$ из обеих частей.',
    },
    {
      id: 'q3',
      type: 'fraction',
      topic: 'Дроби',
      prompt: 'Сократите дробь $\\frac{4}{6}$.',
      answer: '2/3',
    },
  ],
};

export const SYNTHETIC_NOTES: Array<{ relPath: string; content: string }> = [
  {
    relPath: '01-drobi/01-drobi-i-procenty.md',
    content: [
      '---',
      'id: initial-note-01',
      'title: Дроби и проценты',
      'topic: Дроби',
      'order: 10',
      'summary: Базовые действия с дробями.',
      'textbooks:',
      '  - id: math-6-sample',
      '    section: § 7 «Основное свойство дроби»',
      '    pages: 34–39',
      '---',
      '',
      '## Основное свойство',
      '',
      'Дробь не меняется при умножении числителя и знаменателя на одно ненулевое число: $\\frac{a}{b} = \\frac{ak}{bk}$.',
      '',
      '> **Правило.** Знаменатель дроби не равен нулю.',
      '',
      '## Проценты',
      '',
      'Один процент равен $\\frac{1}{100}$.',
    ].join('\n'),
  },
  {
    relPath: '01-drobi/02-slozhenie-drobei.md',
    content: [
      '---',
      'id: initial-note-03',
      'title: Сложение дробей',
      'topic: Дроби',
      'order: 20',
      'summary: Общий знаменатель и сложение.',
      'textbooks:',
      '  - id: math-6-sample',
      '    section: § 10 «Сложение и вычитание дробей»',
      '    pages: 48–54',
      '---',
      '',
      '## Общий знаменатель',
      '',
      'Приведите дроби к общему знаменателю и сложите числители: $\\frac{1}{2} + \\frac{1}{3} = \\frac{5}{6}$.',
    ].join('\n'),
  },
  {
    relPath: '02-uravneniya/01-proporcii-i-uravneniya.md',
    content: [
      '---',
      'id: initial-note-02',
      'title: Пропорции и линейные уравнения',
      'topic: Уравнения',
      'order: 30',
      'summary: Решение простейших уравнений.',
      '---',
      '',
      '## Линейное уравнение',
      '',
      'Перенесите слагаемые с $x$ в одну сторону, а числа в другую.',
    ].join('\n'),
  },
  {
    relPath: '03-algebra/01-stepeni-i-fsu.md',
    content: [
      '---',
      'id: initial-note-04',
      'title: Степени и ФСУ',
      'topic: Алгебра',
      'order: 40',
      'summary: Основные тождества.',
      '---',
      '',
      '## Квадрат суммы',
      '',
      '$$(a + b)^2 = a^2 + 2ab + b^2$$',
    ].join('\n'),
  },
  {
    relPath: '04-funkcii/01-grafiki.md',
    content: [
      '---',
      'id: fixture-note-plot',
      'title: Функции и графики',
      'topic: Функции',
      'order: 50',
      'summary: Пример графика функции.',
      '---',
      '',
      '## Парабола',
      '',
      'График функции $y = x^2 - 1$ симметричен относительно оси ординат.',
      '',
      '```plot',
      'title: Парабола y = x^2 - 1',
      'x: -3..3',
      'y: -2..6',
      'fn: x^2 - 1 "y = x^2 - 1"',
      'point: (0, -1) "Вершина"',
      '```',
    ].join('\n'),
  },
  {
    relPath: '05-geometriya/01-treugolniki.md',
    content: [
      '---',
      'id: fixture-note-geometry',
      'title: Треугольники и чертёж',
      'topic: Геометрия',
      'order: 60',
      'summary: Пример геометрического чертежа.',
      '---',
      '',
      '## Прямоугольный треугольник',
      '',
      'Сумма квадратов катетов равна квадрату гипотенузы: $a^2 + b^2 = c^2$.',
      '',
      '```geometry',
      'title: Треугольник ABC',
      'point: A 40 60',
      'point: C 40 160',
      'point: B 180 160',
      'polygon: A B C',
      'segment: A C "3"',
      'segment: C B "4"',
      'segment: A B "5"',
      'right-angle: A C B',
      '```',
    ].join('\n'),
  },
];

export const SYNTHETIC_STARTER_BANK: StarterBankItem[] = [
  {
    id: 'qb-fixture-001',
    topic: 'Дроби и проценты',
    difficulty: 1,
    question: {
      id: 'qb-fixture-001',
      type: 'fraction',
      topic: 'Дроби и проценты',
      prompt: 'Вычислите $\\frac{1}{4} + \\frac{1}{2}$.',
      answer: '3/4',
    },
  },
  {
    id: 'qb-fixture-002',
    topic: 'Дроби и проценты',
    difficulty: 2,
    question: {
      id: 'qb-fixture-002',
      type: 'number',
      topic: 'Дроби и проценты',
      prompt: 'Найдите $20\\%$ от $150$.',
      answer: 30,
    },
  },
  {
    id: 'qb-fixture-003',
    topic: 'Дроби и проценты',
    difficulty: 2,
    question: {
      id: 'qb-fixture-003',
      type: 'choice',
      topic: 'Дроби и проценты',
      prompt: 'Какая дробь равна $0{,}5$?',
      options: ['1/2', '1/3', '2/3'],
      answer: '1/2',
    },
  },
  {
    id: 'qb-fixture-004',
    topic: 'Степени и корни',
    difficulty: 1,
    question: {
      id: 'qb-fixture-004',
      type: 'number',
      topic: 'Степени и корни',
      prompt: 'Вычислите $\\sqrt{49}$.',
      answer: 7,
    },
  },
  {
    id: 'qb-fixture-005',
    topic: 'Степени и корни',
    difficulty: 2,
    question: {
      id: 'qb-fixture-005',
      type: 'expression',
      topic: 'Степени и корни',
      prompt: 'Упростите выражение $x^2 \\cdot x^3$.',
      answer: 'x^5',
      variables: ['x'],
    },
  },
  {
    id: 'qb-fixture-006',
    topic: 'Степени и корни',
    difficulty: 2,
    question: {
      id: 'qb-fixture-006',
      type: 'number',
      topic: 'Степени и корни',
      prompt: 'Вычислите $2^4$.',
      answer: 16,
    },
  },
  {
    id: 'qb-fixture-007',
    topic: 'Квадратные уравнения',
    difficulty: 1,
    question: {
      id: 'qb-fixture-007',
      type: 'number',
      topic: 'Квадратные уравнения',
      prompt: 'Найдите больший корень уравнения $x^2 - 9 = 0$.',
      answer: 3,
    },
  },
  {
    id: 'qb-fixture-008',
    topic: 'Квадратные уравнения',
    difficulty: 2,
    question: {
      id: 'qb-fixture-008',
      type: 'number',
      topic: 'Квадратные уравнения',
      prompt: 'Найдите дискриминант уравнения $x^2 - 4x + 3 = 0$.',
      answer: 4,
    },
  },
  {
    id: 'qb-fixture-009',
    topic: 'Квадратные уравнения',
    difficulty: 2,
    question: {
      id: 'qb-fixture-009',
      type: 'choice',
      topic: 'Квадратные уравнения',
      prompt: 'Сколько действительных корней имеет $x^2 + 1 = 0$?',
      options: ['0', '1', '2'],
      answer: '0',
    },
  },
  {
    id: 'qb-fixture-010',
    topic: 'Квадратные уравнения',
    difficulty: 2,
    question: {
      id: 'qb-fixture-010',
      type: 'number',
      topic: 'Квадратные уравнения',
      prompt: 'Найдите сумму корней уравнения $x^2 - 5x + 6 = 0$.',
      answer: 5,
    },
  },
  {
    id: 'qb-fixture-011',
    topic: 'Квадратные уравнения',
    difficulty: 3,
    question: {
      id: 'qb-fixture-011',
      type: 'number',
      topic: 'Квадратные уравнения',
      prompt: 'Найдите произведение корней уравнения $x^2 - 5x + 6 = 0$.',
      answer: 6,
    },
  },
  {
    id: 'qb-fixture-012',
    topic: 'Квадратные уравнения',
    difficulty: 4,
    question: {
      id: 'qb-fixture-012',
      type: 'open',
      topic: 'Квадратные уравнения',
      prompt: 'Решите уравнение $x^2 - 6x + 8 = 0$ с подробным ходом решения.',
      answer: '$x_1 = 2, x_2 = 4$',
      rubric: '1 балл за дискриминант, 1 балл за оба корня.',
      maxPoints: 2,
    },
  },
  {
    id: 'qb-fixture-013',
    topic: 'Неравенства',
    difficulty: 1,
    question: {
      id: 'qb-fixture-013',
      type: 'choice',
      topic: 'Неравенства',
      prompt: 'Решите неравенство $2x > 6$.',
      options: ['x > 3', 'x < 3', 'x > 4'],
      answer: 'x > 3',
    },
  },
  {
    id: 'qb-fixture-014',
    topic: 'Неравенства',
    difficulty: 2,
    question: {
      id: 'qb-fixture-014',
      type: 'number',
      topic: 'Неравенства',
      prompt: 'Найдите наименьшее целое решение неравенства $x > 4$.',
      answer: 5,
    },
  },
  {
    id: 'qb-fixture-015',
    topic: 'Неравенства',
    difficulty: 2,
    question: {
      id: 'qb-fixture-015',
      type: 'number',
      topic: 'Неравенства',
      prompt: 'Найдите наибольшее целое решение неравенства $x < 3$.',
      answer: 2,
    },
  },
];

export function createTestContentFixtures(prefix = 'anymath-fixtures-'): TestContentFixtures {
  const rootDir = mkdtempSync(path.join(tmpdir(), prefix));
  const notesDir = path.join(rootDir, 'notes');
  const bankDir = path.join(rootDir, 'bank');
  const homeworksDir = path.join(rootDir, 'homeworks');
  mkdirSync(notesDir, { recursive: true });
  mkdirSync(bankDir, { recursive: true });
  mkdirSync(homeworksDir, { recursive: true });

  for (const note of SYNTHETIC_NOTES) {
    const target = path.join(notesDir, note.relPath);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, `${note.content}\n`, 'utf8');
  }

  const starterBankPath = path.join(bankDir, 'starter-bank.json');
  writeFileSync(starterBankPath, `${JSON.stringify(SYNTHETIC_STARTER_BANK, null, 2)}\n`, 'utf8');

  const initialHomeworkPath = path.join(homeworksDir, 'homework-01.json');
  writeFileSync(initialHomeworkPath, `${JSON.stringify(SYNTHETIC_INITIAL_HOMEWORK, null, 2)}\n`, 'utf8');

  const textbooksPath = path.join(rootDir, 'textbooks.json');
  writeFileSync(textbooksPath, `${JSON.stringify(SYNTHETIC_TEXTBOOKS, null, 2)}\n`, 'utf8');

  return {
    rootDir,
    notesDir,
    starterBankPath,
    initialHomeworkPath,
    textbooksPath,
    cleanup() {
      rmSync(rootDir, { recursive: true, force: true });
    },
  };
}
