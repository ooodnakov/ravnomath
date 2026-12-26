import katex from 'katex';
import { parseDiagram } from '../../shared/math/diagram.ts';
import { parseExpression } from '../../shared/math/expression.ts';
import {
  getDefaultSliderValues,
  parseFractionInput,
  parseInteractiveBlock,
  parseNumberInput,
  renderReactiveTemplate,
  type InteractiveKind,
} from '../../shared/math/interactive.ts';
import { parseInline, parseMarkdownDocument, type BlockNode, type InlineNode } from '../../shared/math/markdown.ts';

export interface NoteMarkupIssue {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  detail?: string;
}

export interface NoteMarkupStats {
  wordCount: number;
  headingCount: number;
  mathCount: number;
  diagramCount: number;
  calloutCount: number;
  collapsibleCalloutCount: number;
  labeledEquationCount: number;
  interactiveCount: number;
  inlineInteractiveCount: number;
  interactiveByKind: Record<InteractiveKind, number>;
}

export interface NoteMarkupValidationResult {
  ok: boolean;
  errors: NoteMarkupIssue[];
  warnings: NoteMarkupIssue[];
  stats: NoteMarkupStats;
}

export interface ValidateNoteMarkupInput {
  title?: string;
  topic?: string;
  summary?: string;
  content: string;
  /** When true (default), editorial violations (!, emoji, H1 in body) are errors; otherwise warnings. */
  strictEditorial?: boolean;
}

const EMOJI_RE = /[\p{Extended_Pictographic}\u2600-\u27BF\uFE0F\u200D]/u;
const RAW_HTML_TAG_RE =
  /<\/?(?:div|span|p|br|hr|table|tr|td|th|thead|tbody|ul|ol|li|h[1-6]|strong|em|b|i|u|sup|sub|img|a|script|style|iframe|svg)\b[^>]*>/i;
const MARKDOWN_IMAGE_RE = /!\[[^\]]*\]\([^)]+\)/;
const UNSUPPORTED_LATEX_DELIM_RE = /\\(?:\(|\)|\[|\])/;
const MATH_TEXT_EXCLAMATION_RE = /\\text\s*\{[^}]*![^}]*\}/;
const NON_FACTORIAL_EXCLAMATION_RE = /(?:^|[^0-9A-Za-z)\]}])!/;
const DISPLAY_MATH_CLOSING_EQ_RE = /^\$\$(?:\s*\{#eq[:-][a-zA-Z0-9_-]+\})?\s*$/;
const DISPLAY_MATH_SINGLE_LINE_EQ_RE = /^\$\$(.+?)\$\$(?:\s*\{#eq[:-][a-zA-Z0-9_-]+\})?\s*$/;

function stripFencedBlocks(body: string): { nonFenceLines: string[]; unclosedFence: boolean } {
  const lines = body.replace(/\r\n?/g, '\n').split('\n');
  const nonFenceLines: string[] = [];
  let inFence = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!inFence && /^```[a-zA-Z0-9_-]*\s*$/.test(trimmed)) {
      inFence = true;
      continue;
    }
    if (inFence) {
      if (trimmed.startsWith('```')) {
        inFence = false;
      }
      continue;
    }
    nonFenceLines.push(line);
  }

  return { nonFenceLines, unclosedFence: inFence };
}

function checkRawMathDelimiters(nonFenceLines: string[], errors: NoteMarkupIssue[]): void {
  let inDisplayMath = false;

  for (let i = 0; i < nonFenceLines.length; i += 1) {
    const line = nonFenceLines[i].replace(/^\s*>\s?/, '').trim();
    const lineNo = i + 1;

    if (MARKDOWN_IMAGE_RE.test(line)) {
      errors.push({
        severity: 'error',
        code: 'markdown_image',
        message: `Строка ${lineNo}: запрещены Markdown-изображения; используйте блоки plot, geometry, numberline, chart или explore.`,
        detail: line.slice(0, 100),
      });
    }

    if (UNSUPPORTED_LATEX_DELIM_RE.test(line)) {
      errors.push({
        severity: 'error',
        code: 'unsupported_latex_delimiter',
        message: `Строка ${lineNo}: используйте $...$ и $$...$$ вместо \\(...\\) и \\[...\\].`,
        detail: line.slice(0, 100),
      });
    }

    if (inDisplayMath) {
      if (DISPLAY_MATH_CLOSING_EQ_RE.test(line) || /\$\$(?:\s*\{#eq[:-][a-zA-Z0-9_-]+\})?\s*$/.test(line)) {
        inDisplayMath = false;
      }
      continue;
    }

    if (line.startsWith('$$')) {
      if (DISPLAY_MATH_SINGLE_LINE_EQ_RE.test(line)) {
        continue;
      }
      inDisplayMath = true;
      continue;
    }

    let inCode = false;
    let inlineOpen = false;
    let doubleOpen = false;
    for (let j = 0; j < line.length; j += 1) {
      const ch = line[j];
      if (ch === '\\' && !inCode) {
        j += 1;
        continue;
      }
      if (ch === '`' && !inlineOpen && !doubleOpen) {
        inCode = !inCode;
        continue;
      }
      if (inCode || ch !== '$') continue;

      if (line[j + 1] === '$' && !inlineOpen) {
        doubleOpen = !doubleOpen;
        j += 1;
        continue;
      }
      if (!doubleOpen) {
        inlineOpen = !inlineOpen;
      }
    }

    if (inlineOpen || doubleOpen) {
      errors.push({
        severity: 'error',
        code: 'unclosed_math_delimiter',
        message: `Строка ${lineNo}: незакрытый разделитель формулы ($ или $$).`,
        detail: line.slice(0, 120),
      });
    }
  }

  if (inDisplayMath) {
    errors.push({
      severity: 'error',
      code: 'unclosed_math_block',
      message: 'Незакрытый выключной блок формул $$...$$.',
    });
  }
}

function countWords(text: string): number {
  const matches = text.match(/[A-Za-zА-Яа-яЁё0-9]+/g);
  return matches ? matches.length : 0;
}

/**
 * Validates lesson Markdown, KaTeX formulas, diagrams, interactive blocks,
 * equation cross-references, inline blanks/choices, and editorial rules.
 * Safe for production Docker runtime (zero dependency on `scripts/`).
 */
export function validateNoteMarkup(input: ValidateNoteMarkupInput): NoteMarkupValidationResult {
  const strictEditorial = input.strictEditorial ?? true;
  const errors: NoteMarkupIssue[] = [];
  const warnings: NoteMarkupIssue[] = [];
  const stats: NoteMarkupStats = {
    wordCount: 0,
    headingCount: 0,
    mathCount: 0,
    diagramCount: 0,
    calloutCount: 0,
    collapsibleCalloutCount: 0,
    labeledEquationCount: 0,
    interactiveCount: 0,
    inlineInteractiveCount: 0,
    interactiveByKind: {
      check: 0,
      steps: 0,
      explore: 0,
      reactive: 0,
      order: 0,
      match: 0,
      'geometry-interactive': 0,
    },
  };

  const pushEditorial = (code: string, message: string, detail?: string) => {
    const issue: NoteMarkupIssue = {
      severity: strictEditorial ? 'error' : 'warning',
      code,
      message,
      ...(detail ? { detail } : {}),
    };
    if (strictEditorial) {
      errors.push(issue);
    } else {
      warnings.push(issue);
    }
  };

  const content = String(input.content || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const fullText = [input.title ?? '', input.topic ?? '', input.summary ?? '', content].join('\n');

  const emojiMatch = EMOJI_RE.exec(fullText);
  if (emojiMatch) {
    pushEditorial('emoji_forbidden', 'В уроках запрещены эмодзи и пиктограммы.', emojiMatch[0]);
  }

  for (const [field, value] of [
    ['title', input.title ?? ''],
    ['topic', input.topic ?? ''],
    ['summary', input.summary ?? ''],
  ] as const) {
    if (value.includes('!')) {
      pushEditorial(
        'exclamation_forbidden',
        `В поле \`${field}\` запрещён восклицательный знак.`,
        value.slice(0, 100),
      );
    }
  }

  const { nonFenceLines, unclosedFence } = stripFencedBlocks(content);
  if (unclosedFence) {
    errors.push({
      severity: 'error',
      code: 'unclosed_fence',
      message: 'Обнаружен незакрытый блок с тройными обратными кавычками (```).',
    });
  }
  checkRawMathDelimiters(nonFenceLines, errors);

  const { blocks, equations } = parseMarkdownDocument(content);
  const proseChunks: string[] = [];
  let exclamationReported = false;

  const validateMathFormula = (formula: string, display: boolean): void => {
    stats.mathCount += 1;
    if (MATH_TEXT_EXCLAMATION_RE.test(formula) || NON_FACTORIAL_EXCLAMATION_RE.test(formula)) {
      pushEditorial(
        'exclamation_in_math',
        'В формуле обнаружен недопустимый восклицательный знак (допустим только факториал вида $n!$).',
        formula.slice(0, 120),
      );
    }
    try {
      katex.renderToString(formula, {
        displayMode: display,
        throwOnError: true,
        strict: 'ignore',
        trust: false,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push({
        severity: 'error',
        code: 'katex_error',
        message: `Ошибка KaTeX: ${msg}`,
        detail: formula.slice(0, 160),
      });
    }
  };

  const inspectPlainText = (value: string): void => {
    proseChunks.push(value);
    if (value.includes('!') && !exclamationReported) {
      exclamationReported = true;
      pushEditorial(
        'exclamation_forbidden',
        'В тексте урока запрещены восклицательные знаки. Замените их точками.',
        value.trim().slice(0, 120),
      );
    }
    const htmlMatch = RAW_HTML_TAG_RE.exec(value);
    if (htmlMatch) {
      errors.push({
        severity: 'error',
        code: 'raw_html_forbidden',
        message: `Запрещены сырые HTML-теги (${htmlMatch[0]}). Используйте Markdown и KaTeX.`,
      });
    }
  };

  const walkInline = (nodes: InlineNode[]): void => {
    for (const node of nodes) {
      switch (node.type) {
        case 'text':
          inspectPlainText(node.value);
          break;
        case 'math':
          validateMathFormula(node.value, node.display);
          break;
        case 'code':
          if (node.value.includes('!') && !exclamationReported) {
            exclamationReported = true;
            pushEditorial('exclamation_forbidden', 'В тексте урока запрещены восклицательные знаки.', node.value.slice(0, 100));
          }
          proseChunks.push(node.value);
          break;
        case 'eq_ref':
          if (node.eqNumber === null && !equations.has(node.label)) {
            errors.push({
              severity: 'error',
              code: 'unresolved_eq_ref',
              message: `Ссылка @eq:${node.label} указывает на несуществующую формулу {#eq:${node.label}}.`,
            });
          }
          break;
        case 'inline_blank': {
          stats.inlineInteractiveCount += 1;
          const answer = node.answer.trim();
          if (!answer) {
            errors.push({
              severity: 'error',
              code: 'invalid_inline_blank',
              message: 'Инлайн-пропуск [[...]] не может быть пустым.',
            });
            break;
          }
          if (node.answerType === 'number' && parseNumberInput(answer) === null) {
            errors.push({
              severity: 'error',
              code: 'invalid_inline_blank',
              message: `Инлайн-пропуск [[${node.raw}]]: ожидается корректное число.`,
            });
          } else if (node.answerType === 'fraction' && parseFractionInput(answer) === null) {
            errors.push({
              severity: 'error',
              code: 'invalid_inline_blank',
              message: `Инлайн-пропуск [[${node.raw}]]: ожидается корректная дробь вида a/b.`,
            });
          } else if (node.answerType === 'expression') {
            const parsedExpr = parseExpression(answer);
            if (!parsedExpr.ok) {
              errors.push({
                severity: 'error',
                code: 'invalid_inline_blank',
                message: `Инлайн-пропуск [[${node.raw}]]: некорректное алгебраическое выражение (${parsedExpr.error}).`,
              });
            }
          }
          break;
        }
        case 'inline_choice': {
          stats.inlineInteractiveCount += 1;
          const unique = new Set(node.options.map((opt) => opt.trim()).filter(Boolean));
          if (unique.size < 2) {
            errors.push({
              severity: 'error',
              code: 'invalid_inline_choice',
              message: `Инлайн-выбор [[${node.raw}]] должен содержать минимум 2 различных варианта.`,
            });
          }
          for (const opt of node.options) {
            walkInline(parseInline(opt));
          }
          break;
        }
        case 'strong':
        case 'em':
        case 'del':
        case 'link':
          walkInline(node.children);
          break;
        case 'break':
          break;
      }
    }
  };

  const inspectProseString = (text: string | undefined, kind: InteractiveKind): void => {
    if (!text) return;
    if (UNSUPPORTED_LATEX_DELIM_RE.test(text)) {
      errors.push({
        severity: 'error',
        code: 'unsupported_latex_delimiter',
        message: `В блоке \`${kind}\` используйте $...$ вместо \\(...\\) и \\[...\\].`,
        detail: text.slice(0, 120),
      });
    }
    walkInline(parseInline(text));
  };

  const validateInteractive = (kind: InteractiveKind, source: string): void => {
    stats.interactiveCount += 1;
    stats.interactiveByKind[kind] += 1;
    const parsed = parseInteractiveBlock(kind, source);
    if (!parsed.ok) {
      errors.push({
        severity: 'error',
        code: `invalid_${kind}_block`,
        message: `Ошибка в интерактивном блоке \`${kind}\`: ${parsed.error}`,
        detail: source.trim().slice(0, 160),
      });
      return;
    }

    switch (parsed.kind) {
      case 'check':
        inspectProseString(parsed.title, kind);
        inspectProseString(parsed.prompt, kind);
        inspectProseString(parsed.hint, kind);
        inspectProseString(parsed.explain, kind);
        for (const opt of parsed.options ?? []) inspectProseString(opt, kind);
        break;
      case 'steps':
        inspectProseString(parsed.title, kind);
        inspectProseString(parsed.prompt, kind);
        for (const step of parsed.steps) {
          inspectProseString(step.title, kind);
          inspectProseString(step.body, kind);
          if (step.check) {
            inspectProseString(step.check.prompt, kind);
            inspectProseString(step.check.hint, kind);
            inspectProseString(step.check.explain, kind);
            for (const opt of step.check.options ?? []) inspectProseString(opt, kind);
          }
        }
        break;
      case 'explore':
        inspectProseString(parsed.title, kind);
        inspectProseString(parsed.prompt, kind);
        for (const slider of parsed.sliders) inspectProseString(slider.label, kind);
        for (const fn of parsed.fns) inspectProseString(fn.label, kind);
        for (const pt of parsed.points) inspectProseString(pt.label, kind);
        for (const seg of parsed.segments ?? []) inspectProseString(seg.label, kind);
        for (const vec of parsed.vectors ?? []) inspectProseString(vec.label, kind);
        for (const circle of parsed.circles ?? []) inspectProseString(circle.label, kind);
        for (const poly of parsed.polygons ?? []) inspectProseString(poly.label, kind);
        for (const ro of parsed.readouts) inspectProseString(ro.label, kind);
        if (parsed.goal) {
          inspectProseString(parsed.goal.prompt, kind);
          inspectProseString(parsed.goal.explain, kind);
        }
        break;
      case 'reactive': {
        inspectProseString(parsed.title, kind);
        inspectProseString(parsed.prompt, kind);
        for (const slider of parsed.sliders) inspectProseString(slider.label, kind);
        const defaultScope = getDefaultSliderValues(parsed.sliders);
        const renderedTemplate = renderReactiveTemplate(parsed.parsedTemplate, defaultScope);
        inspectProseString(renderedTemplate, kind);
        for (const item of parsed.cases) {
          const renderedCase = renderReactiveTemplate(item.textTemplate, defaultScope);
          inspectProseString(renderedCase, kind);
        }
        for (const ro of parsed.readouts) inspectProseString(ro.label, kind);
        if (parsed.goal) {
          inspectProseString(parsed.goal.prompt, kind);
          inspectProseString(parsed.goal.explain, kind);
        }
        break;
      }
      case 'order':
        inspectProseString(parsed.title, kind);
        inspectProseString(parsed.prompt, kind);
        for (const item of parsed.items) inspectProseString(item, kind);
        inspectProseString(parsed.hint, kind);
        inspectProseString(parsed.explain, kind);
        break;
      case 'match':
        inspectProseString(parsed.title, kind);
        inspectProseString(parsed.prompt, kind);
        for (const pair of parsed.pairs) {
          inspectProseString(pair.left, kind);
          inspectProseString(pair.right, kind);
        }
        inspectProseString(parsed.hint, kind);
        inspectProseString(parsed.explain, kind);
        break;
      case 'geometry-interactive':
        inspectProseString(parsed.title, kind);
        inspectProseString(parsed.prompt, kind);
        break;
    }
  };

  const walkBlocks = (list: BlockNode[]): void => {
    for (const block of list) {
      switch (block.type) {
        case 'heading':
          if (block.level === 1) {
            pushEditorial(
              'h1_in_body',
              `Заголовок первого уровня (# ${block.text}) не нужен в теле урока: используйте ## и ###.`,
            );
          } else if (block.level <= 3) {
            stats.headingCount += 1;
          }
          walkInline(block.children);
          break;
        case 'paragraph':
          walkInline(block.children);
          break;
        case 'math_block':
          if (block.label) stats.labeledEquationCount += 1;
          validateMathFormula(block.value, true);
          break;
        case 'blockquote':
          if (block.variant !== 'default') stats.calloutCount += 1;
          if (block.collapsible) stats.collapsibleCalloutCount += 1;
          if (block.titleChildren) walkInline(block.titleChildren);
          walkBlocks(block.blocks);
          break;
        case 'list':
          for (const item of block.items) {
            walkInline(item.children);
            if (item.blocks.length > 0) walkBlocks(item.blocks);
          }
          break;
        case 'table':
          for (const cell of block.header) walkInline(cell);
          for (const row of block.rows) {
            for (const cell of row) walkInline(cell);
          }
          break;
        case 'diagram': {
          stats.diagramCount += 1;
          if (block.source.includes('!')) {
            pushEditorial('exclamation_forbidden', `Восклицательный знак запрещён в блоке \`${block.kind}\`.`);
          }
          const diag = parseDiagram(block.kind, block.source);
          if (!diag.ok) {
            errors.push({
              severity: 'error',
              code: `invalid_${block.kind}_diagram`,
              message: `Ошибка в блоке \`${block.kind}\`: ${diag.error}`,
              detail: block.source.slice(0, 160),
            });
          } else if (diag.kind === 'plot') {
            for (const fn of diag.functions) {
              if (fn.polylines.length === 0) {
                errors.push({
                  severity: 'error',
                  code: 'empty_plot_curve',
                  message: `Функция «${fn.expression}» не попадает в заданные диапазоны x/y графика.`,
                });
              }
            }
          }
          break;
        }
        case 'interactive':
          validateInteractive(block.kind, block.source);
          break;
        case 'code_block':
          if (block.value.includes('!') && !exclamationReported) {
            exclamationReported = true;
            pushEditorial('exclamation_forbidden', 'В блоке кода урока запрещены восклицательные знаки.');
          }
          break;
        case 'hr':
          break;
      }
    }
  };

  walkBlocks(blocks);
  stats.wordCount = countWords(proseChunks.join(' '));

  if (stats.headingCount < 2) {
    warnings.push({
      severity: 'warning',
      code: 'few_headings',
      message: 'Рекомендуется минимум 2 раздела ## / ###, чтобы у урока строилось оглавление.',
    });
  }
  if (stats.calloutCount < 1) {
    warnings.push({
      severity: 'warning',
      code: 'no_callouts',
      message: 'Рекомендуется добавить выноску (> **Правило.**, > [!proof]- или > [!solution]-).',
    });
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    stats,
  };
}
