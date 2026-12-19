import katex from 'katex';
import { normalizeNote, validateNote, type NormalizedNote } from '../../lib.ts';
import { parseDiagram } from '../../src/math/diagram.ts';
import { parseExpression } from '../../src/math/expression.ts';
import { parseNoteMarkdown, type ParsedNoteMarkdown } from '../../src/math/frontmatter.ts';
import { parseFractionInput, parseNumberInput } from '../../src/math/interactive.ts';
import { parseMarkdown, parseInline, type BlockNode, type InlineNode } from '../../src/math/markdown.ts';
import {
  isInteractiveKind,
  validateInteractiveBlock,
  type InteractiveKind,
} from './interactive-schema.ts';

export interface ValidationIssue {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  detail?: string;
}

export interface ValidateLessonOptions {
  minWords?: number;
  minHeadings?: number;
  requireCallout?: boolean;
  requireFrontmatter?: boolean;
  expectedVisual?: 'none' | 'plot' | 'geometry';
  requireExpectedVisual?: boolean;
  minInteractive?: number;
}

export interface LessonValidationStats {
  wordCount: number;
  headingCount: number;
  h1Count: number;
  mathCount: number;
  diagramCount: number;
  plotCount: number;
  geometryCount: number;
  calloutCount: number;
  interactiveCount: number;
  inlineInteractiveCount: number;
  interactiveByKind: Record<InteractiveKind, number>;
}

export interface LessonValidationResult {
  ok: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  parsed: ParsedNoteMarkdown | null;
  normalized: NormalizedNote | null;
  frontmatterGrade: number | null;
  frontmatterSubject: string;
  stats: LessonValidationStats;
}

const FRONTMATTER_BLOCK_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const EMOJI_RE = /[\p{Extended_Pictographic}\u2600-\u27BF\uFE0F\u200D]/u;
const MIXED_SCRIPT_WORD_RE = /[A-Za-zА-Яа-яЁё]+/g;
const HAS_LATIN_RE = /[A-Za-z]/;
const HAS_CYRILLIC_RE = /[А-Яа-яЁё]/;
const LEAKED_LATEX_RE =
  /\\(?:frac|dfrac|tfrac|sqrt|cdot|times|div|pm|mp|leq?|geq?|neq|approx|equiv|angle|triangle|perp|parallel|circ|sin|cos|tan|cot|tg|ctg|log|ln|lim|sum|prod|int|infty|alpha|beta|gamma|delta|pi|phi|omega|theta|lambda|sigma|left|right|text|operatorname|implies|iff|Rightarrow|Leftrightarrow|in|notin|subset|cup|cap|emptyset|vec|overline|underline|boxed)\b/;
const RAW_HTML_TAG_RE =
  /<\/?(?:div|span|p|br|hr|table|tr|td|th|thead|tbody|ul|ol|li|h[1-6]|strong|em|b|i|u|sup|sub|img|a|script|style|iframe|svg)\b[^>]*>/i;
const MARKDOWN_IMAGE_RE = /!\[[^\]]*\]\([^)]+\)/;
const UNSUPPORTED_LATEX_DELIM_RE = /\\(?:\(|\)|\[|\])/;
const MATH_TEXT_EXCLAMATION_RE = /\\text\s*\{[^}]*![^}]*\}/;
const NON_FACTORIAL_EXCLAMATION_RE = /(?:^|[^0-9A-Za-z)\]}])!/;
const EQ_LABEL_SUFFIX_RE = /\s*\{#eq[:\-]([a-zA-Z0-9_-]+)\}\s*$/;

/**
 * Cleans common LLM wrapper artifacts (outer ```markdown ... ``` fence, BOM, CRLF).
 */
export function sanitizeGeneratedMarkdown(raw: string): string {
  let text = String(raw || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();

  // Strip a single outer markdown/md fence if the model wrapped the entire file
  const outerFence = /^```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/i.exec(text);
  if (outerFence) {
    text = outerFence[1].trim();
  }

  return text ? `${text}\n` : '';
}

function stripFencedBlocks(body: string): {
  nonFenceLines: string[];
  unclosedFence: boolean;
} {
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

function checkRawMathDelimiters(nonFenceLines: string[], errors: ValidationIssue[]): void {
  let inDisplayMath = false;

  for (let i = 0; i < nonFenceLines.length; i += 1) {
    const rawLine = nonFenceLines[i];
    const line = rawLine.replace(/^(?:\s*>\s?)+/, '').trim();
    const lineWithoutEqLabel = line.replace(EQ_LABEL_SUFFIX_RE, '').trimEnd();
    const lineNo = i + 1;

    if (MARKDOWN_IMAGE_RE.test(line)) {
      errors.push({
        severity: 'error',
        code: 'markdown_image',
        message: `Строка ${lineNo}: запрещены Markdown-изображения; используйте текст, таблицы или блоки plot/geometry.`,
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
      if (lineWithoutEqLabel === '$$' || lineWithoutEqLabel.endsWith('$$')) {
        inDisplayMath = false;
      }
      continue;
    }

    if (line.startsWith('$$')) {
      const rest = lineWithoutEqLabel.slice(2);
      if (rest.endsWith('$$') && rest.length >= 2) {
        continue;
      }
      inDisplayMath = true;
      continue;
    }

    // Check inline `$` balance on this line (outside inline code ticks)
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

      if (line[j + 1] === '$') {
        if (!inlineOpen) {
          doubleOpen = !doubleOpen;
          j += 1;
          continue;
        }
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

function checkGeometryVertexRefs(source: string): string[] {
  const trimmed = source.trim();
  if (trimmed.startsWith('{')) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      const pointNames = new Set<string>();
      if (Array.isArray(obj.points)) {
        for (const pt of obj.points) {
          if (pt && typeof pt === 'object' && typeof (pt as Record<string, unknown>).name === 'string') {
            pointNames.add(((pt as Record<string, unknown>).name as string).trim());
          }
        }
      }
      const missing: string[] = [];
      if (Array.isArray(obj.segments)) {
        for (const seg of obj.segments) {
          if (!seg || typeof seg !== 'object') continue;
          const rec = seg as Record<string, unknown>;
          for (const key of ['from', 'to']) {
            const v = typeof rec[key] === 'string' ? rec[key].trim() : '';
            if (v && !pointNames.has(v)) missing.push(v);
          }
        }
      }
      if (Array.isArray(obj.polygons)) {
        for (const poly of obj.polygons) {
          if (!Array.isArray(poly)) continue;
          for (const v of poly) {
            if (typeof v === 'string' && v.trim() && !pointNames.has(v.trim())) {
              missing.push(v.trim());
            }
          }
        }
      }
      if (Array.isArray(obj.rightAngles)) {
        for (const ra of obj.rightAngles) {
          if (!Array.isArray(ra)) continue;
          for (const v of ra) {
            const name = String(v).trim();
            if (name && !pointNames.has(name)) missing.push(name);
          }
        }
      }
      if (Array.isArray(obj.angles)) {
        for (const ang of obj.angles) {
          if (!ang || typeof ang !== 'object') continue;
          const rec = ang as Record<string, unknown>;
          for (const key of ['a', 'b', 'c']) {
            const v = typeof rec[key] === 'string' ? rec[key].trim() : '';
            if (v && !pointNames.has(v)) missing.push(v);
          }
        }
      }
      return [...new Set(missing)];
    } catch {
      return [];
    }
  }

  const defined = new Set<string>();
  const referenced: string[] = [];
  const lines = trimmed.replace(/\r\n?/g, '\n').split('\n');

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    const withoutQuotes = val.replace(/\s+"[^"]*"\s*$|\s+'[^']*'\s*$/, '').trim();

    if (key === 'point' || key === 'pt') {
      const name = withoutQuotes.replace(/[(),]/g, ' ').split(/\s+/).filter(Boolean)[0];
      if (name) defined.add(name);
    } else if (key === 'segment' || key === 'seg' || key === 'dashed' || key === 'vector') {
      const parts = withoutQuotes.split(/\s+/).filter(Boolean);
      if (parts[0]) referenced.push(parts[0]);
      if (parts[1]) referenced.push(parts[1]);
    } else if (key === 'polygon' || key === 'poly') {
      for (const v of withoutQuotes.split(/[\s,]+/).filter(Boolean)) {
        if (v.toLowerCase() !== 'fill') referenced.push(v);
      }
    } else if (key === 'right-angle' || key === 'right_angle' || key === 'rightangle' || key === 'angle') {
      for (const v of withoutQuotes.split(/[\s,]+/).filter(Boolean)) referenced.push(v);
    }
  }

  return [...new Set(referenced.filter((v) => !defined.has(v)))];
}

function collectMixedScriptTokens(text: string): string[] {
  const bad: string[] = [];
  for (const match of text.matchAll(MIXED_SCRIPT_WORD_RE)) {
    const token = match[0];
    if (HAS_LATIN_RE.test(token) && HAS_CYRILLIC_RE.test(token)) {
      bad.push(token);
    }
  }
  return bad;
}

function countWords(text: string): number {
  const matches = text.match(/[A-Za-zА-Яа-яЁё0-9]+/g);
  return matches ? matches.length : 0;
}

/**
 * Validates a generated Markdown study note against all AnyMath platform invariants:
 * frontmatter & `lib.ts` schema, real KaTeX compilation, `plot`/`geometry` diagram syntax,
 * and strict editorial copy rules (zero `!`, zero emoji, zero mixed-script OCR leaks).
 */
export function validateLessonMarkdown(
  raw: string,
  options: ValidateLessonOptions = {},
): LessonValidationResult {
  const minWords = options.minWords ?? 70;
  const minHeadings = options.minHeadings ?? 2;
  const requireCallout = options.requireCallout ?? true;
  const requireFrontmatter = options.requireFrontmatter ?? true;
  const minInteractive = options.minInteractive ?? 0;

  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const stats: LessonValidationStats = {
    wordCount: 0,
    headingCount: 0,
    h1Count: 0,
    mathCount: 0,
    diagramCount: 0,
    plotCount: 0,
    geometryCount: 0,
    calloutCount: 0,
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

  const text = String(raw || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (!text.trim()) {
    errors.push({
      severity: 'error',
      code: 'empty_document',
      message: 'Пустой документ урока.',
    });
    return {
      ok: false,
      errors,
      warnings,
      parsed: null,
      normalized: null,
      frontmatterGrade: null,
      frontmatterSubject: '',
      stats,
    };
  }

  const fmMatch = FRONTMATTER_BLOCK_RE.exec(text);
  if (requireFrontmatter && !fmMatch) {
    errors.push({
      severity: 'error',
      code: 'missing_frontmatter',
      message: 'Отсутствует YAML frontmatter (блок `--- ... ---` в начале файла).',
    });
  }

  let frontmatterGrade: number | null = null;
  let frontmatterSubject = '';
  if (fmMatch) {
    for (const line of fmMatch[1].split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const gradeMatch = /^grade\s*:\s*(.+)$/i.exec(trimmed);
      if (gradeMatch) {
        const rawGrade = gradeMatch[1].trim().replace(/^["']|["']$/g, '');
        const num = Number(rawGrade);
        if (!Number.isInteger(num) || num < 5 || num > 11) {
          errors.push({
            severity: 'error',
            code: 'invalid_grade',
            message: `Поле frontmatter \`grade\` должно быть целым числом от 5 до 11 (получено: ${rawGrade}).`,
          });
        } else {
          frontmatterGrade = num;
        }
      }
      const subjectMatch = /^subject\s*:\s*(.+)$/i.exec(trimmed);
      if (subjectMatch) {
        frontmatterSubject = subjectMatch[1].trim().replace(/^["']|["']$/g, '');
        if (frontmatterSubject.length > 80) {
          errors.push({
            severity: 'error',
            code: 'invalid_subject',
            message: 'Поле frontmatter `subject` не должно превышать 80 символов.',
          });
        }
      }
    }
  }

  const parsed = parseNoteMarkdown(text);

  if (!parsed.topic.trim()) {
    errors.push({
      severity: 'error',
      code: 'missing_topic',
      message: 'В frontmatter должно быть заполнено поле `topic`.',
    });
  }
  if (!parsed.summary.trim()) {
    errors.push({
      severity: 'error',
      code: 'missing_summary',
      message: 'В frontmatter должно быть заполнено поле `summary`.',
    });
  }
  if (parsed.order === null) {
    errors.push({
      severity: 'error',
      code: 'missing_order',
      message: 'В frontmatter должно быть заполнено числовое поле `order`.',
    });
  }

  const libError = validateNote(parsed);
  if (libError) {
    errors.push({
      severity: 'error',
      code: 'lib_validate_note',
      message: `Ошибка схемы урока (validateNote): ${libError}`,
    });
  }

  // Whole-document emoji check
  const emojiMatch = EMOJI_RE.exec(text);
  if (emojiMatch) {
    errors.push({
      severity: 'error',
      code: 'emoji_forbidden',
      message: 'В уроках запрещены эмодзи и пиктограммы.',
      detail: emojiMatch[0],
    });
  }

  // Frontmatter editorial checks (zero `!`, zero mixed-script OCR leaks)
  for (const [field, value] of [
    ['title', parsed.title],
    ['topic', parsed.topic],
    ['summary', parsed.summary],
    ['subject', frontmatterSubject],
  ] as const) {
    if (value.includes('!')) {
      errors.push({
        severity: 'error',
        code: 'exclamation_forbidden',
        message: `В поле frontmatter \`${field}\` запрещён восклицательный знак (!).`,
        detail: value.slice(0, 100),
      });
    }
    const mixed = collectMixedScriptTokens(value);
    if (mixed.length > 0) {
      errors.push({
        severity: 'error',
        code: 'mixed_script_leak',
        message: `В поле frontmatter \`${field}\` обнаружено смешение латиницы и кириллицы: ${mixed.join(', ')}.`,
      });
    }
  }

  // Raw fence & delimiter checks on body
  const { nonFenceLines, unclosedFence } = stripFencedBlocks(parsed.content);
  if (unclosedFence) {
    errors.push({
      severity: 'error',
      code: 'unclosed_fence',
      message: 'Обнаружен незакрытый кодовый/диаграммный блок (```).',
    });
  }
  checkRawMathDelimiters(nonFenceLines, errors);

  // Parse Markdown AST
  const blocks = parseMarkdown(parsed.content);
  const definedEqLabels = new Set<string>();
  const collectEqLabels = (list: BlockNode[]): void => {
    for (const block of list) {
      if (block.type === 'math_block' && block.label) {
        definedEqLabels.add(block.label);
      } else if (block.type === 'blockquote') {
        collectEqLabels(block.blocks);
      } else if (block.type === 'list') {
        for (const item of block.items) {
          if (item.blocks.length > 0) collectEqLabels(item.blocks);
        }
      }
    }
  };
  collectEqLabels(blocks);

  const proseChunks: string[] = [];
  const mixedTokens = new Set<string>();
  let exclamationReported = false;

  const validateMathFormula = (formula: string, display: boolean): void => {
    stats.mathCount += 1;
    if (MATH_TEXT_EXCLAMATION_RE.test(formula) || NON_FACTORIAL_EXCLAMATION_RE.test(formula)) {
      errors.push({
        severity: 'error',
        code: 'exclamation_in_math',
        message: 'В формуле обнаружен недопустимый символ `!` (допустим только факториал, например $n!$).',
        detail: formula.slice(0, 120),
      });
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
      errors.push({
        severity: 'error',
        code: 'exclamation_forbidden',
        message: 'В тексте урока запрещены восклицательные знаки (!). Замените их точками.',
        detail: value.trim().slice(0, 120),
      });
    }

    const htmlMatch = RAW_HTML_TAG_RE.exec(value);
    if (htmlMatch) {
      errors.push({
        severity: 'error',
        code: 'raw_html_forbidden',
        message: `Запрещены сырые HTML-теги (${htmlMatch[0]}). Используйте Markdown и KaTeX.`,
      });
    }

    const latexLeak = LEAKED_LATEX_RE.exec(value);
    if (latexLeak) {
      errors.push({
        severity: 'error',
        code: 'unwrapped_latex',
        message: `LaTeX-команда «${latexLeak[0]}» оказалась вне формулы $...$.`,
        detail: value.trim().slice(0, 120),
      });
    }

    for (const token of collectMixedScriptTokens(value)) {
      mixedTokens.add(token);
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
            errors.push({
              severity: 'error',
              code: 'exclamation_forbidden',
              message: 'Восклицательный знак (!) запрещён в тексте урока.',
              detail: node.value.slice(0, 100),
            });
          }
          proseChunks.push(node.value);
          break;
        case 'strong':
        case 'em':
        case 'del':
        case 'link':
          walkInline(node.children);
          break;
        case 'eq_ref':
          if (node.eqNumber === null && !definedEqLabels.has(node.label)) {
            errors.push({
              severity: 'error',
              code: 'unresolved_eq_ref',
              message: `Ссылка @eq:${node.label} указывает на несуществующую формулу.`,
              detail: `@eq:${node.label}`,
            });
          }
          break;
        case 'inline_choice': {
          stats.inlineInteractiveCount += 1;
          const uniqueOptions = new Set(node.options.map((opt) => opt.trim()).filter(Boolean));
          if (node.options.length < 2 || uniqueOptions.size < 2 || uniqueOptions.size !== node.options.length) {
            errors.push({
              severity: 'error',
              code: 'invalid_inline_choice',
              message: 'Инлайн-выбор [[... | ...]] должен содержать не менее 2 уникальных непустых вариантов.',
              detail: `[[${node.raw}]]`.slice(0, 120),
            });
          }
          for (const opt of node.options) {
            if (UNSUPPORTED_LATEX_DELIM_RE.test(opt)) {
              errors.push({
                severity: 'error',
                code: 'unsupported_latex_delimiter',
                message: 'В варианте инлайн-выбора используйте $...$ вместо \\(...\\) и \\[...\\].',
                detail: opt.slice(0, 120),
              });
            }
            walkInline(parseInline(opt));
          }
          break;
        }
        case 'inline_blank': {
          stats.inlineInteractiveCount += 1;
          const ans = node.answer.trim();
          if (!ans) {
            errors.push({
              severity: 'error',
              code: 'invalid_inline_blank',
              message: 'Инлайн-пропуск [[...]] не должен быть пустым.',
              detail: `[[${node.raw}]]`.slice(0, 120),
            });
            break;
          }
          if (node.answerType === 'number') {
            if (parseNumberInput(ans) === null) {
              errors.push({
                severity: 'error',
                code: 'invalid_inline_blank',
                message: `Инлайн-пропуск [[${node.raw}]] ожидает корректное число.`,
                detail: `[[${node.raw}]]`.slice(0, 120),
              });
            }
          } else if (node.answerType === 'fraction') {
            if (parseFractionInput(ans) === null) {
              errors.push({
                severity: 'error',
                code: 'invalid_inline_blank',
                message: `Инлайн-пропуск [[${node.raw}]] ожидает корректную дробь вида a/b (b != 0) или смешанное число.`,
                detail: `[[${node.raw}]]`.slice(0, 120),
              });
            }
          } else {
            const exprParsed = parseExpression(ans);
            if (!exprParsed.ok) {
              errors.push({
                severity: 'error',
                code: 'invalid_inline_blank',
                message: `Инлайн-пропуск [[${node.raw}]] содержит некорректное выражение: ${exprParsed.error}`,
                detail: `[[${node.raw}]]`.slice(0, 120),
              });
            }
          }
          break;
        }
        case 'break':
          break;
      }
    }
  };

  const walkBlocks = (list: BlockNode[]): void => {
    for (const block of list) {
      switch (block.type) {
        case 'heading':
          if (block.level === 1) {
            stats.h1Count += 1;
            errors.push({
              severity: 'error',
              code: 'h1_in_body',
              message: `Заголовок первого уровня (# ${block.text}) не нужен в теле урока: используйте ## и ###.`,
            });
          } else if (block.level <= 3) {
            stats.headingCount += 1;
          }
          walkInline(block.children);
          break;
        case 'paragraph': {
          // Catch pipe tables accidentally emitted without the required `| --- |` separator row
          const rawPara = block.children
            .map((n) => (n.type === 'text' ? n.value : n.type === 'math' ? `$${n.value}$` : ''))
            .join('');
          if (/^\s*\|[^|\n]+(?:\|[^|\n]+)+\|\s+\|[^|\n]+\|/.test(rawPara)) {
            errors.push({
              severity: 'error',
              code: 'malformed_table',
              message: 'Обнаружена Markdown-таблица без строки-разделителя (`| :--- | :---: |`). Добавьте строку-разделитель и пустые строки вокруг таблицы.',
              detail: rawPara.slice(0, 120),
            });
          }
          walkInline(block.children);
          break;
        }
        case 'math_block':
          validateMathFormula(block.value, true);
          break;
        case 'blockquote':
          if (
            block.variant === 'rule' ||
            block.variant === 'example' ||
            block.variant === 'important' ||
            block.variant === 'proof' ||
            block.variant === 'solution'
          ) {
            stats.calloutCount += 1;
          }
          if (block.titleChildren && block.titleChildren.length > 0) {
            walkInline(block.titleChildren);
          }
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
        case 'code_block': {
          const lowerLang = block.lang.trim().toLowerCase();
          if (isInteractiveKind(lowerLang)) {
            stats.interactiveCount += 1;
            stats.interactiveByKind[lowerLang] += 1;
            const res = validateInteractiveBlock(lowerLang, block.value);
            for (const msg of res.errors) {
              errors.push({
                severity: 'error',
                code: `invalid_${lowerLang}_block`,
                message: `Ошибка в интерактивном блоке \`${lowerLang}\`: ${msg}`,
                detail: block.value.trim().slice(0, 140),
              });
            }
            for (const proseStr of res.proseStrings) {
              if (UNSUPPORTED_LATEX_DELIM_RE.test(proseStr)) {
                errors.push({
                  severity: 'error',
                  code: 'unsupported_latex_delimiter',
                  message: `В блоке \`${lowerLang}\` используйте $...$ вместо \\(...\\) и \\[...\\].`,
                  detail: proseStr.slice(0, 120),
                });
              }
              walkInline(parseInline(proseStr));
            }
            break;
          }
          if (block.value.includes('!') && !exclamationReported) {
            exclamationReported = true;
            errors.push({
              severity: 'error',
              code: 'exclamation_forbidden',
              message: 'Восклицательный знак (!) запрещён в блоке кода урока.',
            });
          }
          break;
        }
        case 'diagram': {
          stats.diagramCount += 1;
          if (block.kind === 'plot') stats.plotCount += 1;
          if (block.kind === 'geometry') stats.geometryCount += 1;

          if (block.source.includes('!')) {
            errors.push({
              severity: 'error',
              code: 'exclamation_forbidden',
              message: `Восклицательный знак (!) запрещён в блоке \`${block.kind}\`.`,
            });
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
          } else if (diag.kind === 'geometry') {
            const missingRefs = checkGeometryVertexRefs(block.source);
            if (missingRefs.length > 0) {
              errors.push({
                severity: 'error',
                code: 'geometry_undefined_vertex',
                message: `В блоке \`geometry\` используются неописанные точки: ${missingRefs.join(', ')}.`,
              });
            }
          }
          break;
        }
        case 'interactive': {
          const kind = block.kind;
          stats.interactiveCount += 1;
          stats.interactiveByKind[kind] += 1;
          const res = validateInteractiveBlock(kind, block.source);
          for (const msg of res.errors) {
            errors.push({
              severity: 'error',
              code: `invalid_${kind}_block`,
              message: `Ошибка в интерактивном блоке \`${kind}\`: ${msg}`,
              detail: block.source.trim().slice(0, 140),
            });
          }
          for (const proseStr of res.proseStrings) {
            if (UNSUPPORTED_LATEX_DELIM_RE.test(proseStr)) {
              errors.push({
                severity: 'error',
                code: 'unsupported_latex_delimiter',
                message: `В блоке \`${kind}\` используйте $...$ вместо \\(...\\) и \\[...\\].`,
                detail: proseStr.slice(0, 120),
              });
            }
            walkInline(parseInline(proseStr));
          }
          break;
        }
        case 'hr':
          break;
      }
    }
  };

  walkBlocks(blocks);

  if (mixedTokens.size > 0) {
    errors.push({
      severity: 'error',
      code: 'mixed_script_leak',
      message: `Обнаружено смешение латиницы и кириллицы (вероятно, артефакт OCR): ${[...mixedTokens].slice(0, 8).join(', ')}.`,
    });
  }

  stats.wordCount = countWords(proseChunks.join(' '));
  if (stats.wordCount < minWords) {
    errors.push({
      severity: 'error',
      code: 'too_short',
      message: `Текст урока слишком короткий: ${stats.wordCount} слов при минимуме ${minWords}.`,
    });
  }

  if (stats.headingCount < minHeadings) {
    errors.push({
      severity: 'error',
      code: 'too_few_headings',
      message: `Недостаточно разделов ##/###: найдено ${stats.headingCount}, требуется минимум ${minHeadings}.`,
    });
  }

  if (requireCallout && stats.calloutCount < 1) {
    errors.push({
      severity: 'error',
      code: 'missing_callouts',
      message: 'Добавьте хотя бы одну выноску (> **Правило.**, > **Пример.** или > **Важно.**).',
    });
  }

  if (minInteractive > 0 && stats.interactiveCount < minInteractive) {
    errors.push({
      severity: 'error',
      code: 'too_few_interactive',
      message: `Недостаточно интерактивных блоков (check/steps/explore/reactive/order/match/geometry-interactive): найдено ${stats.interactiveCount}, требуется минимум ${minInteractive}.`,
    });
  }

  if (options.expectedVisual === 'plot' && stats.plotCount === 0) {
    const issue: ValidationIssue = {
      severity: options.requireExpectedVisual ? 'error' : 'warning',
      code: 'missing_expected_plot',
      message: 'Для этой темы рекомендован наглядный блок ```plot.',
    };
    if (options.requireExpectedVisual) errors.push(issue);
    else warnings.push(issue);
  } else if (options.expectedVisual === 'geometry' && stats.geometryCount === 0) {
    const issue: ValidationIssue = {
      severity: options.requireExpectedVisual ? 'error' : 'warning',
      code: 'missing_expected_geometry',
      message: 'Для этой темы рекомендован чертёж ```geometry.',
    };
    if (options.requireExpectedVisual) errors.push(issue);
    else warnings.push(issue);
  }

  const normalized = libError ? null : normalizeNote(parsed);
  return {
    ok: errors.length === 0,
    errors,
    warnings,
    parsed,
    normalized,
    frontmatterGrade,
    frontmatterSubject,
    stats,
  };
}

/**
 * Formats validation errors into a concise Russian repair prompt for the LLM.
 */
export function formatValidationFeedback(result: LessonValidationResult): string {
  if (result.errors.length === 0) return '';
  return result.errors
    .map((err, idx) => {
      const detail = err.detail ? ` (фрагмент: ${err.detail})` : '';
      return `${idx + 1}. [${err.code}] ${err.message}${detail}`;
    })
    .join('\n');
}
