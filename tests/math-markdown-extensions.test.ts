import { describe, test } from 'bun:test';
import assert from 'node:assert/strict';
import {
  collectInteractiveIds,
  computeInlineInteractiveId,
  parseInline,
  parseMarkdown,
  verifyInlineBlankAnswer,
} from '../shared/math/markdown.ts';
import type { BlockNode, InlineNode } from '../shared/math/markdown.ts';
import { computeDeterministicShuffle } from '../shared/math/interactive/yamlMini.ts';

function collectAllInlineNodes(blocks: BlockNode[]): InlineNode[] {
  const out: InlineNode[] = [];
  const walkInline = (nodes: InlineNode[]) => {
    for (const n of nodes) {
      out.push(n);
      if (n.type === 'strong' || n.type === 'em' || n.type === 'del' || n.type === 'link') {
        walkInline(n.children);
      }
    }
  };
  const walkBlocks = (list: BlockNode[]) => {
    for (const b of list) {
      if (b.type === 'heading' || b.type === 'paragraph') {
        walkInline(b.children);
      } else if (b.type === 'blockquote') {
        if (b.titleChildren) walkInline(b.titleChildren);
        walkBlocks(b.blocks);
      } else if (b.type === 'list') {
        for (const item of b.items) {
          walkInline(item.children);
          walkBlocks(item.blocks);
        }
      } else if (b.type === 'table') {
        for (const cell of b.header) walkInline(cell);
        for (const row of b.rows) {
          for (const cell of row) walkInline(cell);
        }
      }
    }
  };
  walkBlocks(blocks);
  return out;
}

describe('1. Collapsible proof, solution, and callout blockquotes', () => {
  test('parses [!proof]-, [!proof]+, [!solution]-, and custom titles with inline math', () => {
    const md = [
      '> [!proof]-',
      '> Пусть $n$ — чётное число.',
      '',
      '> [!proof]+ Доказательство для $a^2 + b^2 = c^2$',
      '> Рассмотрим прямоугольный треугольник.',
      '',
      '> [!solution]- Разбор уравнения',
      '> Перенесём слагаемые в правую часть.',
      '',
      '> [!solution]+',
      '> Ответ: $x = 5$.',
    ].join('\n');

    const blocks = parseMarkdown(md);
    assert.equal(blocks.length, 4);

    const b0 = blocks[0];
    assert.equal(b0.type, 'blockquote');
    assert.equal(b0.variant, 'proof');
    assert.equal(b0.collapsible, true);
    assert.equal(b0.defaultOpen, false);
    assert.equal(b0.title, undefined);
    assert.equal(b0.titleChildren, undefined);

    const b1 = blocks[1];
    assert.equal(b1.type, 'blockquote');
    assert.equal(b1.variant, 'proof');
    assert.equal(b1.collapsible, true);
    assert.equal(b1.defaultOpen, true);
    assert.equal(b1.title, 'Доказательство для $a^2 + b^2 = c^2$');
    assert.ok(b1.titleChildren?.some((n) => n.type === 'math' && n.value === 'a^2 + b^2 = c^2'));

    const b2 = blocks[2];
    assert.equal(b2.type, 'blockquote');
    assert.equal(b2.variant, 'solution');
    assert.equal(b2.collapsible, true);
    assert.equal(b2.defaultOpen, false);
    assert.equal(b2.title, 'Разбор уравнения');

    const b3 = blocks[3];
    assert.equal(b3.type, 'blockquote');
    assert.equal(b3.variant, 'solution');
    assert.equal(b3.collapsible, true);
    assert.equal(b3.defaultOpen, true);
    assert.equal(b3.title, undefined);
  });

  test('supports +/- fold markers on rule, example, important, note and is case-insensitive', () => {
    const md = [
      '> [!RULE]- Свойство степеней',
      '> $a^m \\cdot a^n = a^{m+n}$',
      '',
      '> [!ExAmPlE]+',
      '> Пример вычисления.',
      '',
      '> [!important]- Особый случай',
      '> Деление на ноль не определено.',
      '',
      '> [!note]- Дополнительная заметка',
      '> Историческая справка.',
      '',
      '> [!proof]',
      '> Несворачиваемое доказательство.',
    ].join('\n');

    const blocks = parseMarkdown(md);
    assert.equal(blocks.length, 5);

    assert.equal(blocks[0].type, 'blockquote');
    assert.equal(blocks[0].variant, 'rule');
    assert.equal(blocks[0].collapsible, true);
    assert.equal(blocks[0].defaultOpen, false);
    assert.equal(blocks[0].title, 'Свойство степеней');

    assert.equal(blocks[1].type, 'blockquote');
    assert.equal(blocks[1].variant, 'example');
    assert.equal(blocks[1].collapsible, true);
    assert.equal(blocks[1].defaultOpen, true);

    assert.equal(blocks[2].type, 'blockquote');
    assert.equal(blocks[2].variant, 'important');
    assert.equal(blocks[2].collapsible, true);
    assert.equal(blocks[2].defaultOpen, false);

    assert.equal(blocks[3].type, 'blockquote');
    assert.equal(blocks[3].variant, 'default');
    assert.equal(blocks[3].collapsible, true);
    assert.equal(blocks[3].defaultOpen, false);
    assert.equal(blocks[3].title, 'Дополнительная заметка');

    assert.equal(blocks[4].type, 'blockquote');
    assert.equal(blocks[4].variant, 'proof');
    assert.equal(blocks[4].collapsible, undefined);
    assert.equal(blocks[4].defaultOpen, undefined);
  });

  test('auto-detects Russian Доказательство prefix while keeping existing prefix detection intact', () => {
    const md = [
      '> **Доказательство.** Рассмотрим сумму углов.',
      '',
      '> Доказательство: от противного.',
      '',
      '> **Правило.** Знаменатель не равен нулю.',
      '',
      '> **Пример.** Вычислим $2 + 2$.',
      '',
      '> **Решение.** Разделим обе части на $2$.',
      '',
      '> **Важно.** Проверьте ОДЗ.',
    ].join('\n');

    const blocks = parseMarkdown(md);
    assert.equal(blocks.length, 6);
    const variants = blocks.map((b) => (b.type === 'blockquote' ? b.variant : null));
    assert.deepEqual(variants, ['proof', 'proof', 'rule', 'example', 'example', 'important']);
  });
});

describe('2. Equation labels and cross-references', () => {
  test('extracts labels from single-line and multi-line math blocks and numbers them sequentially', () => {
    const md = [
      'Формула без номера:',
      '',
      '$$x + y = z$$',
      '',
      '$$a^2 + b^2 = c^2$$ {#eq:pythagoras}',
      '',
      '$$',
      'D = b^2 - 4ac',
      '$$ {#eq-discriminant}',
      '',
      '> [!rule]',
      '> $$',
      '> x_{1,2} = \\frac{-b \\pm \\sqrt{D}}{2a}$$ {#eq:roots}',
      '',
      '- Пункт списка:',
      '  $$S = \\pi r^2$$ {#eq-area}',
    ].join('\n');

    const blocks = parseMarkdown(md);

    const mathBlocks: Array<Extract<BlockNode, { type: 'math_block' }>> = [];
    const walk = (list: BlockNode[]) => {
      for (const b of list) {
        if (b.type === 'math_block') mathBlocks.push(b);
        else if (b.type === 'blockquote') walk(b.blocks);
        else if (b.type === 'list') {
          for (const item of b.items) walk(item.blocks);
        }
      }
    };
    walk(blocks);

    assert.equal(mathBlocks.length, 5);
    assert.equal(mathBlocks[0].label, undefined);
    assert.equal(mathBlocks[0].eqNumber, undefined);

    assert.equal(mathBlocks[1].label, 'pythagoras');
    assert.equal(mathBlocks[1].eqNumber, 1);
    assert.equal(mathBlocks[1].value, 'a^2 + b^2 = c^2');

    assert.equal(mathBlocks[2].label, 'discriminant');
    assert.equal(mathBlocks[2].eqNumber, 2);
    assert.equal(mathBlocks[2].value, 'D = b^2 - 4ac');

    assert.equal(mathBlocks[3].label, 'roots');
    assert.equal(mathBlocks[3].eqNumber, 3);

    assert.equal(mathBlocks[4].label, 'area');
    assert.equal(mathBlocks[4].eqNumber, 4);
  });

  test('resolves forward, backward, nested, and callout-title @eq references', () => {
    const md = [
      'Сначала сошлёмся на формулу @eq:second и (@eq-first).',
      '',
      '$$E = mc^2$$ {#eq:first}',
      '',
      '$$F = ma$$ {#eq-second}',
      '',
      '> [!proof]- Вывод из @eq:first',
      '> Из **@eq-first** и @eq:second следует результат.',
    ].join('\n');

    const blocks = parseMarkdown(md);
    const refs = collectAllInlineNodes(blocks).filter((n) => n.type === 'eq_ref');

    assert.deepEqual(
      refs.map((r) => ({ label: r.label, eqNumber: r.eqNumber })),
      [
        { label: 'second', eqNumber: 2 },
        { label: 'first', eqNumber: 1 },
        { label: 'first', eqNumber: 1 },
        { label: 'first', eqNumber: 1 },
        { label: 'second', eqNumber: 2 },
      ],
    );
  });

  test('leaves @eq untouched inside math, code, and emails; handles missing and duplicate labels', () => {
    const md = [
      'Почта user@eq-test.ru и код `@eq:dup`, формула $@eq:dup$.',
      '',
      '$$x = 1$$ {#eq:dup}',
      '',
      '$$x = 2$$ {#eq-dup}',
      '',
      'Ссылки: @eq:dup, @eq:missing.',
    ].join('\n');

    const blocks = parseMarkdown(md);
    const mathBlocks = blocks.filter(
      (b): b is Extract<BlockNode, { type: 'math_block' }> => b.type === 'math_block',
    );
    assert.equal(mathBlocks.length, 2);
    assert.equal(mathBlocks[0].eqNumber, 1);
    assert.equal(mathBlocks[1].eqNumber, 2);

    const refs = collectAllInlineNodes(blocks).filter((n) => n.type === 'eq_ref');
    assert.deepEqual(
      refs.map((r) => ({ label: r.label, eqNumber: r.eqNumber })),
      [
        { label: 'dup', eqNumber: 1 },
        { label: 'missing', eqNumber: null },
      ],
    );

    const p0 = blocks[0];
    assert.equal(p0.type, 'paragraph');
    assert.ok(p0.children.some((n) => n.type === 'text' && n.value.includes('user@eq-test.ru')));
    assert.ok(p0.children.some((n) => n.type === 'code' && n.value === '@eq:dup'));
    assert.ok(p0.children.some((n) => n.type === 'math' && n.value === '@eq:dup'));
  });
});

describe('3. Inline blanks and inline choices ([[...]])', () => {
  test('infers number, fraction, expression and honors explicit num:/frac:/expr: prefixes', () => {
    const nodes = parseInline(
      'Целое [[42]], десятичное [[-3.5]], русское [[0,5]], дробь [[3/4]], смешанное [[1 1/2]], выражение [[2x + 1]], явные [[num:7]], [[frac:3]], [[expr:42]].',
    );

    const blanks = nodes.filter((n) => n.type === 'inline_blank');
    assert.deepEqual(
      blanks.map((b) => ({ answer: b.answer, answerType: b.answerType })),
      [
        { answer: '42', answerType: 'number' },
        { answer: '-3.5', answerType: 'number' },
        { answer: '0,5', answerType: 'number' },
        { answer: '3/4', answerType: 'fraction' },
        { answer: '1 1/2', answerType: 'fraction' },
        { answer: '2x + 1', answerType: 'expression' },
        { answer: '7', answerType: 'number' },
        { answer: '3', answerType: 'fraction' },
        { answer: '42', answerType: 'expression' },
      ],
    );
  });

  test('parses inline choices with nested math, pipes inside $...$, and escaped pipes', () => {
    const nodes = parseInline(
      'Функция [[возрастает|убывает|постоянна]], модуль [[$|x|$|$-x$]], формула [[$x^2$|$2x$|$x+2$]], экранирование [[a\\|b|c]].',
    );

    const choices = nodes.filter((n) => n.type === 'inline_choice');
    assert.equal(choices.length, 4);

    assert.deepEqual(choices[0].options, ['возрастает', 'убывает', 'постоянна']);
    assert.equal(choices[0].answer, 'возрастает');

    assert.deepEqual(choices[1].options, ['$|x|$', '$-x$']);
    assert.equal(choices[1].answer, '$|x|$');

    assert.deepEqual(choices[2].options, ['$x^2$', '$2x$', '$x+2$']);
    assert.equal(choices[2].answer, '$x^2$');

    assert.deepEqual(choices[3].options, ['a|b', 'c']);
    assert.equal(choices[3].answer, 'a|b');
  });

  test('leaves $a[0]$, math/code spans, empty [[]], and multi-line [[...]] untouched', () => {
    const nodes = parseInline(
      'Индекс $a[0]$ и матрица $[[1, 2]]$ и код `[[42]]`, пустое [[]] и [[   ]], перенос [[42\n43]], сломанный [[a|]].',
    );

    assert.equal(
      nodes.filter((n) => n.type === 'inline_blank' || n.type === 'inline_choice').length,
      0,
    );
    assert.ok(nodes.some((n) => n.type === 'math' && n.value === 'a[0]'));
    assert.ok(nodes.some((n) => n.type === 'math' && n.value === '[[1, 2]]'));
    assert.ok(nodes.some((n) => n.type === 'code' && n.value === '[[42]]'));
  });

  test('handles inline blanks/choices inside emphasis, nested brackets, and Markdown tables', () => {
    const md = [
      'Выделение: **произведение [[2*x]]** и скобки [[a[0]]].',
      '',
      '| Выражение | Ответ |',
      '| --- | --- |',
      '| $2 + 2$ | [[4|5|6]] |',
    ].join('\n');

    const blocks = parseMarkdown(md);
    assert.equal(blocks.length, 2);

    const p = blocks[0];
    assert.equal(p.type, 'paragraph');
    const strong = p.children.find((n) => n.type === 'strong');
    assert.ok(strong && strong.type === 'strong');
    assert.ok(
      strong.children.some((n) => n.type === 'inline_blank' && n.answer === '2*x'),
    );
    assert.ok(
      p.children.some((n) => n.type === 'inline_blank' && n.answer === 'a[0]'),
    );

    const table = blocks[1];
    assert.equal(table.type, 'table');
    assert.equal(table.rows.length, 1);
    assert.equal(table.rows[0].length, 2);
    const cellNodes = table.rows[0][1];
    assert.ok(
      cellNodes.some(
        (n) =>
          n.type === 'inline_choice' &&
          n.options.length === 3 &&
          n.answer === '4',
      ),
    );
  });

  test('verifies inline blanks and choices via safe verifyCheckAnswer and shuffles deterministically', () => {
    const [numNode] = parseInline('[[0,5]]');
    assert.equal(numNode.type, 'inline_blank');
    assert.equal(verifyInlineBlankAnswer(numNode, '0.5').correct, true);
    assert.equal(verifyInlineBlankAnswer(numNode, '0,50').correct, true);
    assert.equal(verifyInlineBlankAnswer(numNode, '0.6').correct, false);

    const [fracNode] = parseInline('[[1/2]]');
    assert.equal(fracNode.type, 'inline_blank');
    assert.equal(verifyInlineBlankAnswer(fracNode, '2/4').correct, true);
    assert.equal(verifyInlineBlankAnswer(fracNode, '\\frac{3}{6}').correct, true);
    assert.equal(verifyInlineBlankAnswer(fracNode, '2/3').correct, false);

    const [exprNode] = parseInline('[[x^2 - 1]]');
    assert.equal(exprNode.type, 'inline_blank');
    assert.equal(verifyInlineBlankAnswer(exprNode, '(x - 1)(x + 1)').correct, true);
    assert.equal(verifyInlineBlankAnswer(exprNode, 'x^2 + 1').correct, false);

    const [choiceNode] = parseInline('[[верно|ложно|неизвестно]]');
    assert.equal(choiceNode.type, 'inline_choice');
    assert.equal(verifyInlineBlankAnswer(choiceNode, 'верно').correct, true);
    assert.equal(verifyInlineBlankAnswer(choiceNode, 'ложно').correct, false);

    const permA = computeDeterministicShuffle(choiceNode.options.length, 'seed-1');
    const permB = computeDeterministicShuffle(choiceNode.options.length, 'seed-1');
    assert.deepEqual(permA, permB);
    assert.notDeepEqual(permA, [0, 1, 2]);
  });

  test('collectInteractiveIds tracks both fenced interactive blocks and inline blanks/choices', () => {
    const md = [
      'Пропуск один: [[42]] и повторный [[42]].',
      '',
      '> [!solution]- Выбор [[да|нет]]',
      '> Внутри решения: [[3/4]].',
      '',
      '```check',
      'prompt: Сколько будет 2 + 2?',
      'type: number',
      'answer: 4',
      '```',
      '',
      '- В списке: [[x + 1]]',
    ].join('\n');

    const blocks = parseMarkdown(md);
    const ids = collectInteractiveIds(blocks);

    // 5 inline (42, 42, да|нет, 3/4, x + 1) + 1 check block = 6
    assert.equal(ids.length, 6);
    assert.equal(new Set(ids).size, 6);

    assert.equal(ids[0], computeInlineInteractiveId('inline_blank', '42', 0));
    assert.equal(ids[1], computeInlineInteractiveId('inline_blank', '42', 1));
    assert.equal(ids[2], computeInlineInteractiveId('inline_choice', 'да|нет', 2));
    assert.equal(ids[3], computeInlineInteractiveId('inline_blank', '3/4', 3));
    assert.ok(ids[4].startsWith('check-0-'));
    assert.equal(ids[5], computeInlineInteractiveId('inline_blank', 'x + 1', 4));
  });
});

describe('4. SSR rendering for all 3 extensions in MathMarkdown', () => {
  test('renders collapsible details/summary, scoped equation ids/refs, inline blanks/choices, and progress bar', async () => {
    const React = await import('react');
    const { prerender } = await import('react-dom/static');
    const markdownComponentPath = ['..', 'src', 'math', 'MathMarkdown.tsx'].join('/');
    const { MathMarkdown } = (await import(markdownComponentPath)) as {
      MathMarkdown: React.ComponentType<{
        content: string;
        headingIdPrefix?: string;
        noteKey?: string;
      }>;
    };

    const md = [
      'Из формулы @eq:pyth и отсутствующей @eq:unknown находим $c =$ [[5]].',
      '',
      '$$a^2 + b^2 = c^2$$ {#eq:pyth}',
      '',
      '> [!proof]-',
      '> Доказательство использует [[подобие|равенство]] треугольников.',
      '',
      '> [!solution]+ Подробный разбор для $c = 5$',
      '> Подставим значения в @eq-pyth.',
    ].join('\n');

    const { prelude } = await prerender(
      React.createElement(MathMarkdown, {
        content: md,
        headingIdPrefix: 'lesson',
        noteKey: 'ssr-extensions-test',
      }),
    );
    const html = (await new Response(prelude).text()).replace(/<!--\s*-->/g, '');

    // Progress bar includes both inline_blank and inline_choice
    assert.ok(html.includes('Интерактивные задания: 0 из 2'));

    // Numbered equation + scoped id + resolved & missing refs
    assert.ok(html.includes('id="lesson-eq-pyth"'));
    assert.ok(html.includes('md-formula--numbered'));
    assert.ok(html.includes('href="#lesson-eq-pyth"'));
    assert.ok(html.includes('class="md-eq-ref">(1)</a>'));
    assert.ok(html.includes('md-eq-ref--missing'));
    assert.ok(html.includes('(?)'));

    // Collapsible proof (closed by default, default Russian title) & solution (open by default, custom title)
    assert.ok(html.includes('md-quote--proof md-quote--collapsible'));
    assert.ok(html.includes('md-quote__summary'));
    assert.ok(html.includes('Доказательство'));
    assert.ok(html.includes('md-quote--solution md-quote--collapsible" open=""'));
    assert.ok(html.includes('Подробный разбор для'));

    // Inline blank & inline choice widgets
    assert.ok(html.includes('md-inline-blank__input'));
    assert.ok(html.includes('md-inline-blank__btn'));
    assert.ok(html.includes('md-inline-choice__opt'));
    assert.ok(html.includes('подобие'));
    assert.ok(html.includes('равенство'));
  });
});
