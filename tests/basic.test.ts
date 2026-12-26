import { test } from 'bun:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  validateHomework,
  grade,
  sanitizeHomework,
  flattenQuestions,
  formatFullQuestionNumber,
  knownQuestionIds,
  knownHintIds,
  validateNote,
  normalizeNote,
  isQuestionGroup,
  type HomeworkData,
} from '../lib.ts';
import { splitMath, hasMath } from '../shared/math/parse.ts';
import { loadMarkdownNotes } from '../server/notes-sync.ts';
import { loadInitialHomework } from '../server/modules/content-seed.ts';
import { createTestContentFixtures, SYNTHETIC_NOTES } from './helpers/fixtures.ts';
import {
  formatNoteMarkdown,
  humanizeSlug,
  numericPrefixOf,
  parseNoteMarkdown,
  slugifyFilename,
  stripNumericPrefix,
} from '../shared/math/frontmatter.ts';
import {
  parseMarkdown,
  parseInline,
  extractHeadings,
  stripDuplicateTextbooksSection,
} from '../shared/math/markdown.ts';

const h: HomeworkData = {
  title: 'Проверка',
  questions: [
    { id: 'a', type: 'number', prompt: '2+2', answer: 4 },
    { id: 'b', type: 'choice', prompt: 'Дробь', options: ['1/2', '1/3'], answer: '1/2' },
  ],
};
const f: HomeworkData = {
  title: 'Дроби',
  questions: [{ id: 'f', type: 'fraction', prompt: 'Сократи 2/4', answer: '1/2' }],
};

test('validates homework and hides correct answers', () => {
  assert.equal(validateHomework(h), null);
  assert.equal(JSON.stringify(sanitizeHomework(h)).includes('"answer"'), false);
  assert.ok(validateHomework({ ...h, questions: [h.questions[0], h.questions[0]] }));
});

test('grades typed answers without accepting malformed submissions', () => {
  assert.deepEqual(grade(h, { a: 4, b: '1/3' }).results, { a: true, b: false });
  assert.ok(grade(h, { a: 4 }).error);
  assert.ok(grade(h, { a: '4', b: '1/2' }).error);
  assert.ok(grade(h, { a: 4, b: 'bad' }).error);
});

test('external initial homework loader validates JSON and tolerates missing file', () => {
  const fixtures = createTestContentFixtures('anymath-basic-hw-');
  try {
    const loaded = loadInitialHomework(fixtures.initialHomeworkPath);
    assert.ok(loaded);
    assert.equal(validateHomework(loaded), null);
    assert.equal(loadInitialHomework(path.join(fixtures.rootDir, 'missing-homework.json')), null);
  } finally {
    fixtures.cleanup();
  }
});

test('fraction answers accept equivalent fractions and objects', () => {
  assert.equal(validateHomework(f), null);
  assert.deepEqual(grade(f, { f: { numerator: 2, denominator: 4 } }).results, { f: true });
  assert.deepEqual(grade(f, { f: { numerator: 1, denominator: 2 } }).results, { f: true });
  assert.deepEqual(grade(f, { f: { numerator: 3, denominator: 4 } }).results, { f: false });
  assert.deepEqual(grade(f, { f: { numerator: -1, denominator: -2 } }).results, { f: true });
});

test('rejects zero denominators in validation and grading', () => {
  assert.ok(validateHomework({ ...f, questions: [{ ...f.questions[0], answer: '1/0' }] }));
  assert.ok(validateHomework({ ...f, questions: [{ ...f.questions[0], answer: '1' }] }));
  assert.ok(grade(f, { f: { numerator: 1, denominator: 0 } }).error);
  assert.ok(grade(f, { f: { numerator: 1.5, denominator: 2 } }).error);
});

test('skipped questions yield null and need no answer', () => {
  const r = grade(h, { a: 4, b: '1/3' });
  assert.deepEqual(r.results, { a: true, b: false });
  assert.deepEqual(r.skipped, []);
  const s = grade(h, { a: 4 }, ['b']);
  assert.deepEqual(s.results, { a: true, b: null });
  assert.deepEqual(s.answers, { a: 4 });
  assert.deepEqual(s.skipped, ['b']);
  assert.deepEqual(grade(h, {}, ['a', 'b']).results, { a: null, b: null });
  assert.deepEqual(grade(h, {}, ['a', 'b', 'unknown', 'a']).skipped, ['a', 'b']);
});

test('unskipped missing answers still error', () => {
  assert.ok(grade(h, { a: 4 }, ['unknown']).error);
  assert.ok(grade(h, { a: 4 }, []).error);
  assert.ok(grade(h, { a: 4 }, 'b').error);
});

test('topic survives sanitization', () => {
  const withTopic: HomeworkData = {
    ...h,
    questions: [{ ...h.questions[0], topic: '  Числа  ' }, h.questions[1]],
  };
  const clean = sanitizeHomework(withTopic);
  assert.equal(clean.questions[0].topic, 'Числа');
  assert.equal(JSON.stringify(clean).includes('"answer"'), false);
});

test('splits inline and display math', () => {
  assert.deepEqual(
    splitMath('Найди $x^2$ и $$\\frac12$$'),
    [
      { type: 'text', value: 'Найди ', display: false },
      { type: 'math', value: 'x^2', display: false },
      { type: 'text', value: ' и ', display: false },
      { type: 'math', value: '\\frac12', display: true },
      { type: 'text', value: '', display: false },
    ].filter((p, i, a) => !(p.type === 'text' && p.value === '' && i === a.length - 1)),
  );
  assert.equal(hasMath('обычный текст'), false);
  assert.equal(hasMath('$a$'), true);
});

test('keeps escapes, unclosed and empty delimiters as text', () => {
  assert.deepEqual(splitMath('цена \\$5 и \\$10'), [{ type: 'text', value: 'цена $5 и $10', display: false }]);
  assert.deepEqual(splitMath('незакрытая $x'), [{ type: 'text', value: 'незакрытая $x', display: false }]);
  assert.deepEqual(splitMath('пустые $$ и $'), [{ type: 'text', value: 'пустые $$ и $', display: false }]);
  assert.deepEqual(splitMath(''), [{ type: 'text', value: '', display: false }]);
});

test('loads, validates, and sorts markdown notes from an external notes directory and tolerates missing dir', () => {
  const fixtures = createTestContentFixtures('anymath-basic-notes-');
  try {
    assert.deepEqual(loadMarkdownNotes(path.join(fixtures.rootDir, 'missing-notes')), []);

    const loaded = loadMarkdownNotes(fixtures.notesDir);
    assert.equal(loaded.length, SYNTHETIC_NOTES.length);
    const seenIds = new Set<string>();
    for (const note of loaded) {
      assert.equal(validateNote(note), null);
      assert.ok(note.id.length > 0);
      assert.equal(seenIds.has(note.id), false, `duplicate note id: ${note.id}`);
      seenIds.add(note.id);
      assert.ok(note.title.length > 0);
      assert.ok(note.topic.length > 0);
      assert.match(note.hash, /^[0-9a-f]{64}$/);
    }
    const sorted = [...loaded].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    for (let i = 1; i < sorted.length; i += 1) {
      assert.ok((sorted[i - 1].order ?? 0) <= (sorted[i].order ?? 0));
    }
    const initialIds = ['initial-note-01', 'initial-note-03', 'initial-note-02', 'initial-note-04'];
    const initialSubset = sorted.filter((n) => initialIds.includes(n.id));
    assert.deepEqual(
      initialSubset.map((n) => n.order),
      [10, 20, 30, 40],
    );
    assert.deepEqual(
      initialSubset.map((n) => n.id),
      initialIds,
    );
  } finally {
    fixtures.cleanup();
  }
});

test('validates and normalizes notes including order bounds', () => {
  assert.equal(validateNote({ title: 'Дроби', content: 'Текст' }), null);
  assert.equal(validateNote({ title: 'Дроби', content: 'Текст', order: null }), null);
  assert.equal(validateNote({ title: 'Дроби', content: 'Текст', order: 0 }), null);
  assert.equal(validateNote({ title: 'Дроби', content: 'Текст', order: -100000 }), null);
  assert.equal(validateNote({ title: 'Дроби', content: 'Текст', order: 100000 }), null);

  assert.ok(validateNote(null));
  assert.ok(validateNote({ title: '  ', content: 'Текст' }));
  assert.ok(validateNote({ title: 'Тема', content: '   ' }));
  assert.ok(validateNote({ title: 'Тема', topic: 'а'.repeat(61), content: 'Текст' }));
  assert.ok(validateNote({ title: 'Тема', summary: 'а'.repeat(301), content: 'Текст' }));
  assert.ok(validateNote({ title: 'Тема', content: 'а'.repeat(40001) }));
  assert.ok(validateNote({ title: 'Тема', content: 'Текст', order: 100001 }));
  assert.ok(validateNote({ title: 'Тема', content: 'Текст', order: -100001 }));
  assert.ok(validateNote({ title: 'Тема', content: 'Текст', order: Number.NaN }));
  assert.ok(validateNote({ title: 'Тема', content: 'Текст', order: Number.POSITIVE_INFINITY }));
  assert.ok(validateNote({ title: 'Тема', content: 'Текст', order: Number.NEGATIVE_INFINITY }));
  assert.ok(validateNote({ title: 'Тема', content: 'Текст', order: '10' }));

  const clean = normalizeNote({
    title: '  Дроби  ',
    topic: '  Числа ',
    summary: '  Кратко  ',
    content: 'Строка 1\r\nСтрока 2\n',
  });
  assert.deepEqual(clean, {
    title: 'Дроби',
    topic: 'Числа',
    summary: 'Кратко',
    order: null,
    content: 'Строка 1\nСтрока 2',
  });
  assert.equal(normalizeNote({ title: 'А', content: 'Б', order: 12.9 }).order, 12);
  assert.equal(normalizeNote({ title: 'А', content: 'Б', order: -7.8 }).order, -7);
});

test('parseNoteMarkdown handles frontmatter, quotes, BOM, CRLF, and fallbacks', () => {
  const raw = [
    '\uFEFF---',
    '# комментарий в frontmatter',
    'id: custom-note-1',
    'title: "Дроби: \\"основное свойство\\""',
    "topic: 'Дроби и ''проценты'''",
    'order: -15',
    'summary: Краткое описание с $a:b$',
    '---',
    '',
    '## Раздел',
    '',
    'Текст конспекта.',
  ].join('\r\n');

  const parsed = parseNoteMarkdown(raw, {
    fallbackTitle: 'Запасное название',
    fallbackTopic: 'Запасная тема',
    fallbackOrder: 99,
  });
  assert.deepEqual(parsed, {
    id: 'custom-note-1',
    title: 'Дроби: "основное свойство"',
    topic: "Дроби и 'проценты'",
    summary: 'Краткое описание с $a:b$',
    order: -15,
    content: '## Раздел\n\nТекст конспекта.',
  });

  const withFallback = parseNoteMarkdown('---\norder: not-a-number\n---\n\nТолько текст.', {
    fallbackTitle: 'Из имени файла',
    fallbackTopic: 'Алгебра',
    fallbackOrder: 42,
  });
  assert.equal(withFallback.title, 'Из имени файла');
  assert.equal(withFallback.topic, 'Алгебра');
  assert.equal(withFallback.order, 42);
  assert.equal(withFallback.content, 'Только текст.');
});

test('parseNoteMarkdown extracts leading H1 title only when frontmatter title is absent', () => {
  const plainH1 = '# Линейные уравнения ###\n\n## Шаг 1\nПеренос слагаемых.';
  const parsedPlain = parseNoteMarkdown(plainH1, { fallbackTitle: 'Fallback' });
  assert.equal(parsedPlain.title, 'Линейные уравнения');
  assert.equal(parsedPlain.content, '## Шаг 1\nПеренос слагаемых.');

  const fmWithoutTitle = '---\ntopic: Уравнения\norder: 5\n---\n\n# Пропорции\n\nТекст про пропорции.';
  const parsedFm = parseNoteMarkdown(fmWithoutTitle);
  assert.equal(parsedFm.title, 'Пропорции');
  assert.equal(parsedFm.topic, 'Уравнения');
  assert.equal(parsedFm.order, 5);
  assert.equal(parsedFm.content, 'Текст про пропорции.');

  const fmWithTitle = '---\ntitle: Название из YAML\n---\n\n# Внутренний заголовок\n\nТекст.';
  const parsedKeep = parseNoteMarkdown(fmWithTitle);
  assert.equal(parsedKeep.title, 'Название из YAML');
  assert.equal(parsedKeep.content, '# Внутренний заголовок\n\nТекст.');
});

test('formatNoteMarkdown roundtrips full and minimal notes safely', () => {
  const full = {
    id: 'note-roundtrip-1',
    title: 'Формулы: "квадрат суммы" #1',
    topic: 'Алгебра: 7 класс',
    order: 0,
    summary: 'Тождество $(a + b)^2 = a^2 + 2ab + b^2$ и примеры: разбор',
    content: '## Тождество\n\n$$\n(a + b)^2 = a^2 + 2ab + b^2\n$$\n\n> **Правило.** Не теряй $2ab$.',
  };
  const formattedFull = formatNoteMarkdown(full);
  assert.deepEqual(parseNoteMarkdown(formattedFull), full);

  const negativeOrder = { ...full, id: '', order: -25 };
  const formattedNeg = formatNoteMarkdown(negativeOrder);
  assert.equal(formattedNeg.includes('id:'), false);
  assert.deepEqual(parseNoteMarkdown(formattedNeg), negativeOrder);

  const minimal = {
    title: 'Простой конспект',
    content: 'Абзац с формулой $x + 1 = 2$.',
  };
  const formattedMinimal = formatNoteMarkdown(minimal);
  assert.equal(formattedMinimal.includes('topic:'), false);
  assert.equal(formattedMinimal.includes('order:'), false);
  assert.equal(formattedMinimal.includes('summary:'), false);
  assert.deepEqual(parseNoteMarkdown(formattedMinimal), {
    id: '',
    title: 'Простой конспект',
    topic: '',
    summary: '',
    order: null,
    content: 'Абзац с формулой $x + 1 = 2$.',
  });
});

test('parseNoteMarkdown and formatNoteMarkdown roundtrip textbooks YAML variants and validate refs', () => {
  const md = [
    '---',
    'id: note-with-textbooks',
    'title: Умножение дробей',
    'topic: Дроби',
    'order: 15',
    'textbooks:',
    '  - id: vilenkin-6',
    '    section: § 13 «Умножение дробей»',
    '    pages: 68–74',
    '  - textbookId: merzlyak-6',
    '    section: "§ 11: Умножение дробей"',
    "    pages: '60–65'",
    '  - nikolsky-6 | § 4.9 «Умножение» | 189–192',
    '  - dorofeev-6',
    'summary: Правило умножения обыкновенных дробей.',
    '---',
    '',
    '## Правило',
    '',
    '$\\frac{a}{b} \\cdot \\frac{c}{d} = \\frac{ac}{bd}$.',
  ].join('\n');

  const parsed = parseNoteMarkdown(md);
  assert.equal(parsed.id, 'note-with-textbooks');
  assert.equal(parsed.summary, 'Правило умножения обыкновенных дробей.');
  assert.deepEqual(parsed.textbooks, [
    { textbookId: 'vilenkin-6', section: '§ 13 «Умножение дробей»', pages: '68–74' },
    { textbookId: 'merzlyak-6', section: '§ 11: Умножение дробей', pages: '60–65' },
    { textbookId: 'nikolsky-6', section: '§ 4.9 «Умножение»', pages: '189–192' },
    { textbookId: 'dorofeev-6', section: '', pages: '' },
  ]);

  const formatted = formatNoteMarkdown(parsed);
  assert.ok(formatted.includes('textbooks:'));
  assert.deepEqual(parseNoteMarkdown(formatted), parsed);

  const emptyListMd = '---\ntitle: Без источников\ntextbooks: []\n---\n\nТекст.';
  const parsedEmpty = parseNoteMarkdown(emptyListMd);
  assert.equal('textbooks' in parsedEmpty, false);

  // Validation and normalization
  assert.equal(validateNote(parsed), null);
  assert.ok(
    validateNote({
      title: 'Тест',
      content: 'Текст',
      textbooks: [{ textbookId: 'BAD ID!' }],
    }),
  );
  assert.ok(
    validateNote({
      title: 'Тест',
      content: 'Текст',
      textbooks: [{ textbookId: 'vilenkin-6', section: 'а'.repeat(201) }],
    }),
  );
  assert.ok(
    validateNote({
      title: 'Тест',
      content: 'Текст',
      textbooks: [{ textbookId: 'vilenkin-6', pages: '1'.repeat(81) }],
    }),
  );
  assert.ok(
    validateNote({
      title: 'Тест',
      content: 'Текст',
      textbooks: Array.from({ length: 21 }, (_, idx) => ({ textbookId: `tb-${idx}` })),
    }),
  );

  const normalized = normalizeNote({
    title: 'Тест',
    content: 'Текст',
    textbooks: [
      { textbookId: ' vilenkin-6 ', section: ' § 13 ', pages: ' 68–74 ' },
      { textbookId: 'vilenkin-6', section: '§ 13', pages: 'дубликат' },
    ],
  });
  assert.deepEqual(normalized.textbooks, [
    { textbookId: 'vilenkin-6', section: '§ 13', pages: '68–74' },
  ]);

  const cleared = normalizeNote({ title: 'Тест', content: 'Текст', textbooks: [] });
  assert.deepEqual(cleared.textbooks, []);
});

test('slugifyFilename and filename helpers handle Cyrillic, punctuation, length, and fallbacks', () => {
  assert.equal(slugifyFilename('Дроби и проценты'), 'drobi-i-protsenty');
  assert.equal(slugifyFilename('Степени и ФСУ: 7 класс!'), 'stepeni-i-fsu-7-klass');
  assert.equal(slugifyFilename('Щука, ёжик и подъезд'), 'schuka-ezhik-i-podezd');
  assert.equal(slugifyFilename('  ---Привет / Мир___2026---  '), 'privet-mir-2026');
  assert.equal(slugifyFilename('???'), 'note');
  assert.equal(slugifyFilename('', 'custom'), 'custom');
  assert.equal(slugifyFilename('а'.repeat(100)).length, 64);

  assert.equal(stripNumericPrefix('01-drobi-i-procenty'), 'drobi-i-procenty');
  assert.equal(numericPrefixOf('02-slozhenie-drobei.md'), 2);
  assert.equal(numericPrefixOf('intro.md'), null);
  assert.equal(humanizeSlug('01-drobi-i-procenty.md'), 'Drobi i procenty');
});

test('markdown parser preserves inline and multi-line KaTeX math without emphasis corruption', () => {
  const md = [
    '## Формулы с $a_1 + a_2$',
    '',
    'Проверим **жирный $x_1 * y_2$** и *курсив* и переменную foo_bar_baz.',
    '',
    '$$',
    '\\begin{aligned}',
    'a_1 + b_1 &= c_1 \\\\',
    'a_2 + b_2 &= c_2',
    '\\end{aligned}',
    '$$',
  ].join('\n');
  const blocks = parseMarkdown(md);
  assert.equal(blocks.length, 3);
  const b0 = blocks[0];
  assert.ok(b0.type === 'heading');
  assert.equal(b0.level, 2);
  assert.deepEqual(
    extractHeadings(blocks).map((heading) => heading.id),
    ['sec-1'],
  );

  const b1 = blocks[1];
  assert.ok(b1.type === 'paragraph');
  const strong = b1.children.find((n) => n.type === 'strong');
  assert.ok(strong && strong.type === 'strong');
  assert.ok(strong.children.some((n) => n.type === 'math' && n.value === 'x_1 * y_2'));
  assert.ok(b1.children.some((n) => n.type === 'text' && n.value.includes('foo_bar_baz')));

  const b2 = blocks[2];
  assert.ok(b2.type === 'math_block');
  assert.ok(b2.value.includes('a_1 + b_1 &= c_1 \\\\'));
});

test('markdown tables keep pipes inside KaTeX and blockquotes detect callout variants', () => {
  const md = [
    '| Выражение | Значение |',
    '| :--- | ---: |',
    '| $|x|$ | $5$ |',
    '',
    '> **Правило.** Знаменатель не равен нулю.',
    '',
    '> **Пример.** Вычислим $\\frac{4}{2}$.',
    '> $$\\frac{4}{2} = 2$$',
    '',
    '> **Важно.** Проверяй знак при переносе.',
  ].join('\n');
  const blocks = parseMarkdown(md);
  const b0 = blocks[0];
  assert.ok(b0.type === 'table');
  assert.deepEqual(b0.alignments, ['left', 'right']);
  assert.equal(b0.rows[0].length, 2);
  assert.deepEqual(b0.rows[0][0], [{ type: 'math', value: '|x|', display: false }]);
  const b1 = blocks[1];
  assert.ok(b1.type === 'blockquote');
  assert.equal(b1.variant, 'rule');
  const b2 = blocks[2];
  assert.ok(b2.type === 'blockquote');
  assert.equal(b2.variant, 'example');
  assert.equal(
    b2.blocks.some((b) => b.type === 'math_block'),
    true,
  );
  const b3 = blocks[3];
  assert.ok(b3.type === 'blockquote');
  assert.equal(b3.variant, 'important');
});

test('markdown inline links reject unsafe schemes and keep raw HTML as plain text', () => {
  const safe = parseInline('Смотри [раздел](/notes) и [сайт](https://legacy.example.com)');
  assert.equal(safe.filter((n) => n.type === 'link').length, 2);

  const unsafe = parseInline('[клик](javascript:alert(1)) и <script>alert(1)</script>');
  assert.equal(
    unsafe.some((n) => n.type === 'link'),
    false,
  );
  assert.ok(unsafe.some((n) => n.type === 'text' && n.value.includes('<script>alert(1)</script>')));
});

test('subquestions and custom numbering validate, flatten, sanitize, and grade cleanly', () => {
  const hw: HomeworkData = {
    title: 'Работа с подзаданиями',
    description: 'Проверка групп и номеров',
    questions: [
      {
        id: 'q1',
        number: '1.1',
        type: 'choice',
        topic: 'Дроби',
        prompt: 'Сравни дроби.',
        options: ['<', '>'],
        answer: '<',
      },
      {
        id: 'g2',
        number: '1.3',
        topic: 'Дроби и проценты',
        prompt: 'Представь дробь $\\frac{7}{20}$ в двух формах:',
        hint: 'Домножь числитель и знаменатель на 5.',
        subquestions: [
          {
            id: 'g2a',
            type: 'number',
            prompt: 'Десятичной дробью',
            answer: 0.35,
          },
          {
            id: 'g2b',
            number: 'б',
            type: 'number',
            prompt: 'В процентах',
            answer: 35,
          },
        ],
      },
      {
        id: 'g3',
        number: '2.1',
        type: 'group',
        topic: 'Алгебра',
        prompt: 'Упрости и реши:',
        subquestions: [
          {
            id: 'g3_1',
            number: '1',
            type: 'expression',
            prompt: '$3x + 5x$',
            answer: '8x',
            variables: ['x'],
          },
          {
            id: 'g3_2',
            number: '2.1.2*',
            type: 'open',
            topic: 'Особая тема',
            prompt: 'Обоснуй ответ.',
            answer: 'Эталон',
            rubric: 'Секретные критерии',
            maxPoints: 2,
          },
        ],
      },
    ],
  };

  assert.equal(validateHomework(hw), null);

  // Flattening inherits parent topic, applies default Russian letters and custom displayNumber
  const flat = flattenQuestions(hw);
  assert.equal(flat.length, 5);
  assert.deepEqual(
    flat.map((q) => ({ id: q.id, number: q.number, displayNumber: q.displayNumber, topic: q.topic })),
    [
      { id: 'q1', number: '1.1', displayNumber: '1.1', topic: 'Дроби' },
      { id: 'g2a', number: 'а', displayNumber: '1.3а', topic: 'Дроби и проценты' },
      { id: 'g2b', number: 'б', displayNumber: '1.3б', topic: 'Дроби и проценты' },
      { id: 'g3_1', number: '1', displayNumber: '2.1.1', topic: 'Алгебра' },
      { id: 'g3_2', number: '2.1.2*', displayNumber: '2.1.2*', topic: 'Особая тема' },
    ],
  );
  // Idempotent on already-flattened output
  assert.deepEqual(
    flattenQuestions(flat).map((q) => q.displayNumber),
    ['1.1', '1.3а', '1.3б', '2.1.1', '2.1.2*'],
  );
  assert.equal(formatFullQuestionNumber('4', '2'), '4.2');
  assert.equal(formatFullQuestionNumber('4', 'б)'), '4б)');
  assert.equal(formatFullQuestionNumber('4.1', '4.1а'), '4.1а');

  assert.deepEqual([...knownQuestionIds(hw)], ['q1', 'g2a', 'g2b', 'g3_1', 'g3_2']);
  assert.equal(knownHintIds(hw).has('g2'), true);
  assert.equal(knownHintIds(hw).has('g2a'), true);

  // Sanitization strips answers and rubrics inside subquestions, preserves number & structure
  const clean = sanitizeHomework(hw);
  assert.equal(JSON.stringify(clean).includes('"answer"'), false);
  assert.equal(JSON.stringify(clean).includes('"rubric"'), false);
  assert.equal(clean.questions[0].number, '1.1');
  const cleanGroup = clean.questions[1];
  assert.ok(isQuestionGroup(cleanGroup));
  assert.equal(cleanGroup.type, 'group');
  assert.equal(cleanGroup.number, '1.3');
  assert.equal(cleanGroup.subquestions.length, 2);
  assert.equal(cleanGroup.subquestions[1].number, 'б');

  const withAnswers = sanitizeHomework(hw, { includeAnswers: true });
  const ansGroup1 = withAnswers.questions[1];
  const ansGroup2 = withAnswers.questions[2];
  assert.ok(isQuestionGroup(ansGroup1));
  assert.ok(isQuestionGroup(ansGroup2));
  assert.equal(ansGroup1.subquestions[0].answer, 0.35);
  assert.equal(ansGroup2.subquestions[1].answer, 'Эталон');
  assert.equal(JSON.stringify(withAnswers).includes('"rubric"'), false);

  // Grading handles mixed standalone + subquestions and skipped subquestions
  const graded = grade(
    hw,
    { q1: '<', g2a: 0.35, g3_1: '8х', g3_2: 'Решение' },
    ['g2b'],
  );
  assert.equal(graded.error, undefined);
  assert.deepEqual(graded.results, {
    q1: true,
    g2a: true,
    g2b: null,
    g3_1: true,
    g3_2: null,
  });
  assert.deepEqual(graded.skipped, ['g2b']);

  // Missing unskipped subquestion fails grading
  assert.ok(grade(hw, { q1: '<', g2a: 0.35, g3_1: '8x' }, []).error);
});

test('validateHomework rejects malformed groups, nested groups, duplicate IDs, and oversized numbers', () => {
  const leaf = { id: 'a1', type: 'number', prompt: '2+2', answer: 4 };
  assert.ok(validateHomework({ title: 'T', questions: [{ ...leaf, number: 'x'.repeat(25) }] }));
  assert.ok(validateHomework({ title: 'T', questions: [{ id: 'g1', type: 'group', prompt: 'Группа', subquestions: [] }] }));
  assert.ok(validateHomework({ title: 'T', questions: [{ id: 'g1', type: 'number', prompt: 'Группа', subquestions: [leaf] }] }));
  assert.ok(
    validateHomework({
      title: 'T',
      questions: [
        {
          id: 'g1',
          type: 'group',
          prompt: 'Группа',
          subquestions: [{ id: 'g1', type: 'number', prompt: 'Дубль id родителя', answer: 1 }],
        },
      ],
    }),
  );
  assert.ok(
    validateHomework({
      title: 'T',
      questions: [
        {
          id: 'g1',
          type: 'group',
          prompt: 'Группа',
          subquestions: [{ id: 'g2', type: 'group', prompt: 'Вложенная', subquestions: [leaf] }],
        },
      ],
    }),
  );
});

test('stripDuplicateTextbooksSection removes redundant textbook section while preserving other headings', () => {
  const md = [
    '## Правило',
    '',
    'Текст правила.',
    '',
    '## По учебникам',
    '',
    '- Виленкин 6 класс: п. 2.',
    '- Макарычев 7 класс: п. 7.',
    '',
    '### Детали',
    '',
    'Подпункт внутри учебников.',
    '',
    '## Итоги',
    '',
    'Краткое резюме.',
  ].join('\n');
  const stripped = stripDuplicateTextbooksSection(parseMarkdown(md));
  const headingTexts = extractHeadings(stripped).map((h) => h.text);
  assert.deepEqual(headingTexts, ['Правило', 'Итоги']);
  assert.equal(stripped.some((b) => b.type === 'list'), false);
});
