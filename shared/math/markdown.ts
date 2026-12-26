/**
 * Math-first Markdown AST parser for study notes.
 * Produces a structured AST (never raw HTML); inline and display LaTeX are
 * parsed before emphasis/tables so `_`, `*`, `\\`, and `|` inside formulas
 * are never corrupted.
 */

import { isDiagramKind } from './diagram.ts';
import type { DiagramKind } from './diagram.ts';
import {
  computeInteractiveBlockId,
  hashStringFnv1a,
  isInteractiveKind,
  parseInteractiveBlock,
} from './interactive.ts';
import type { CheckCoreSpec, CheckVerificationResult, InteractiveKind } from './interactive.ts';
import { DEFAULT_NUMBER_TOLERANCE } from './interactive/types.ts';
import { verifyCheckAnswer } from './interactive/checkVerifier.ts';

export type { DiagramKind, InteractiveKind };

export type InlineBlankAnswerType = 'number' | 'fraction' | 'expression';

export interface EqRefNode {
  type: 'eq_ref';
  label: string;
  eqNumber: number | null;
}

export interface InlineBlankNode {
  type: 'inline_blank';
  answer: string;
  answerType: InlineBlankAnswerType;
  raw: string;
}

export interface InlineChoiceNode {
  type: 'inline_choice';
  options: string[];
  answer: string;
  raw: string;
}

export type InlineNode =
  | { type: 'text'; value: string }
  | { type: 'break' }
  | { type: 'math'; value: string; display: boolean }
  | { type: 'code'; value: string }
  | { type: 'strong'; children: InlineNode[] }
  | { type: 'em'; children: InlineNode[] }
  | { type: 'del'; children: InlineNode[] }
  | { type: 'link'; href: string; children: InlineNode[] }
  | EqRefNode
  | InlineBlankNode
  | InlineChoiceNode;

export interface ListItemNode {
  children: InlineNode[];
  blocks: BlockNode[];
}

export type TableAlign = 'left' | 'center' | 'right' | null;
export type QuoteVariant = 'default' | 'rule' | 'example' | 'important' | 'proof' | 'solution';
export type HeadingLevel = 1 | 2 | 3 | 4;

export type BlockNode =
  | { type: 'heading'; level: HeadingLevel; id: string; text: string; children: InlineNode[] }
  | { type: 'paragraph'; children: InlineNode[] }
  | { type: 'math_block'; value: string; label?: string; eqNumber?: number }
  | {
      type: 'blockquote';
      variant: QuoteVariant;
      blocks: BlockNode[];
      collapsible?: boolean;
      defaultOpen?: boolean;
      title?: string;
      titleChildren?: InlineNode[];
    }
  | { type: 'list'; ordered: boolean; start: number; items: ListItemNode[] }
  | { type: 'table'; alignments: TableAlign[]; header: InlineNode[][]; rows: InlineNode[][][] }
  | { type: 'code_block'; lang: string; value: string }
  | { type: 'diagram'; kind: DiagramKind; source: string }
  | { type: 'interactive'; kind: InteractiveKind; source: string }
  | { type: 'hr' };

export interface HeadingSummary {
  id: string;
  level: HeadingLevel;
  text: string;
  children: InlineNode[];
}

interface ParseState {
  headingCount: number;
}

const HEADING_RE = /^(#{1,4})\s+(.+?)\s*#*\s*$/;
const HR_RE = /^(?:[-*_]\s*){3,}$/;
const FENCE_RE = /^```([a-zA-Z0-9_-]*)\s*$/;
const UNORDERED_RE = /^(\s*)[-*+]\s+(.*)$/;
const ORDERED_RE = /^(\s*)(\d+)\.\s+(.*)$/;
const CALLOUT_TAG_RE = /^\[!(rule|example|important|note|proof|solution)\]([+-])?(?:\s+(.+))?$/i;
const EQ_LABEL_SUFFIX_RE = /\s*\{#eq[:\-]([a-zA-Z0-9_-]+)\}\s*$/;
const EQ_REF_RE = /@eq[:\-]([a-zA-Z0-9_-]+)/y;
const WORD_OR_EMAIL_CHAR_RE = /[A-Za-zА-Яа-яЁё0-9._%+-]/;
const BLANK_PREFIX_RE = /^(num|frac|expr)\s*:(.*)$/i;
const BLANK_NUMBER_RE = /^[+-−]?(?:\d+(?:[.,]\d+)?|[.,]\d+)$/;
const BLANK_SIMPLE_FRAC_RE = /^[+-−]?\d+\s*\/\s*([+-−]?\d+)$/;
const BLANK_MIXED_FRAC_RE = /^[+-−]?\d+\s+\d+\s*\/\s*(\d+)$/;
const BLANK_LATEX_FRAC_RE = /^[+-−]?(?:\d+\s*)?\\(?:d|t)?frac\s*\{\s*[+-]?\d+\s*\}\s*\{\s*([+-]?\d+)\s*\}$/;
const TABLE_ALIGN_RE = /^:?-{3,}:?$/;
const ESCAPABLE = new Set(['\\', '$', '*', '_', '`', '[', ']', '~', '|']);

const RULE_PREFIX_RE = /^(?:правило|определение|теорема|формула|свойство)(?=$|[\s.:,—–-])/i;
const EXAMPLE_PREFIX_RE = /^(?:пример|разбор|решение)(?=$|[\s.:,—–-])/i;
const IMPORTANT_PREFIX_RE = /^(?:важно|внимание|запомни|осторожно)(?=$|[\s.:,—–-])/i;
const PROOF_PREFIX_RE = /^доказательство(?=$|[\s.:,—–-])/i;

function isSafeHref(raw: string): boolean {
  const href = raw.trim();
  if (!href) return false;
  if (href.startsWith('/') && !href.startsWith('//')) return true;
  if (href.startsWith('#')) return true;
  try {
    const parsed = new URL(href);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:';
  } catch {
    return false;
  }
}

function findUnescaped(input: string, needle: string, from: number): number {
  let index = from;
  while (index < input.length) {
    if (input[index] === '\\') {
      index += 2;
      continue;
    }
    if (input.startsWith(needle, index)) return index;
    index += 1;
  }
  return -1;
}

function findUnescapedOnLine(input: string, needle: string, from: number): number {
  let index = from;
  while (index < input.length) {
    if (input[index] === '\n') return -1;
    if (input[index] === '\\') {
      index += 2;
      continue;
    }
    if (input.startsWith(needle, index)) return index;
    index += 1;
  }
  return -1;
}

/**
 * Finds the closing `]]` for an inline blank/choice starting at `contentStart`
 * (right after `[[`). Never crosses newlines; skips `$...$`, `$$...$$`,
 * `` `...` ``, escaped characters, and balanced single `[...]`.
 */
function findClosingDoubleBracket(input: string, contentStart: number): number {
  let index = contentStart;
  let bracketDepth = 0;

  while (index < input.length) {
    const ch = input[index];
    if (ch === '\n') return -1;
    if (ch === '\\' && index + 1 < input.length) {
      index += 2;
      continue;
    }
    if (ch === '`') {
      let ticks = 1;
      while (input[index + ticks] === '`') ticks += 1;
      const fence = '`'.repeat(ticks);
      const end = input.indexOf(fence, index + ticks);
      if (end !== -1 && !input.slice(index + ticks, end).includes('\n')) {
        index = end + ticks;
        continue;
      }
    }
    if (ch === '$') {
      const display = input[index + 1] === '$';
      const token = display ? '$$' : '$';
      const end = findUnescapedOnLine(input, token, index + token.length);
      if (end > index + token.length) {
        index = end + token.length;
        continue;
      }
    }
    if (ch === '[') {
      bracketDepth += 1;
      index += 1;
      continue;
    }
    if (ch === ']') {
      if (bracketDepth > 0) {
        bracketDepth -= 1;
        index += 1;
        continue;
      }
      if (input[index + 1] === ']') {
        return index;
      }
    }
    index += 1;
  }

  return -1;
}

/**
 * Splits `[[...]]` content on unescaped `|` outside `$...$`, `$$...$$`, and
 * `` `...` ``. Returns `null` when no top-level `|` is present.
 */
function splitInlineChoiceOptions(raw: string): string[] | null {
  const parts: string[] = [];
  let current = '';
  let hasPipe = false;
  let index = 0;

  while (index < raw.length) {
    const ch = raw[index];
    if (ch === '\\' && index + 1 < raw.length) {
      if (raw[index + 1] === '|') {
        current += '|';
      } else {
        current += ch + raw[index + 1];
      }
      index += 2;
      continue;
    }
    if (ch === '`') {
      let ticks = 1;
      while (raw[index + ticks] === '`') ticks += 1;
      const fence = '`'.repeat(ticks);
      const end = raw.indexOf(fence, index + ticks);
      if (end !== -1) {
        current += raw.slice(index, end + ticks);
        index = end + ticks;
        continue;
      }
    }
    if (ch === '$') {
      const display = raw[index + 1] === '$';
      const token = display ? '$$' : '$';
      const end = findUnescaped(raw, token, index + token.length);
      if (end > index + token.length) {
        current += raw.slice(index, end + token.length);
        index = end + token.length;
        continue;
      }
    }
    if (ch === '|') {
      hasPipe = true;
      parts.push(current.trim());
      current = '';
      index += 1;
      continue;
    }
    current += ch;
    index += 1;
  }

  if (!hasPipe) return null;
  parts.push(current.trim());
  return parts;
}

function inferInlineBlankType(answer: string): InlineBlankAnswerType {
  let bare = answer.trim();
  if (bare.startsWith('$$') && bare.endsWith('$$') && bare.length > 4) {
    bare = bare.slice(2, -2).trim();
  } else if (bare.startsWith('$') && bare.endsWith('$') && bare.length > 2) {
    bare = bare.slice(1, -1).trim();
  }
  if (BLANK_NUMBER_RE.test(bare)) return 'number';
  const simpleFrac = BLANK_SIMPLE_FRAC_RE.exec(bare);
  if (simpleFrac && Number(simpleFrac[1].replace('−', '-')) !== 0) return 'fraction';
  const mixedFrac = BLANK_MIXED_FRAC_RE.exec(bare);
  if (mixedFrac && Number(mixedFrac[1]) !== 0) return 'fraction';
  const latexFrac = BLANK_LATEX_FRAC_RE.exec(bare);
  if (latexFrac && Number(latexFrac[1]) !== 0) return 'fraction';
  return 'expression';
}

function parseDoubleBracketNode(rawInner: string): InlineBlankNode | InlineChoiceNode | null {
  const trimmed = rawInner.trim();
  if (!trimmed) return null;

  const choiceParts = splitInlineChoiceOptions(rawInner);
  if (choiceParts !== null) {
    if (choiceParts.length < 2 || choiceParts.some((part) => !part)) {
      return null;
    }
    return {
      type: 'inline_choice',
      options: choiceParts,
      answer: choiceParts[0],
      raw: trimmed,
    };
  }

  const prefixMatch = BLANK_PREFIX_RE.exec(trimmed);
  if (prefixMatch) {
    const kind = prefixMatch[1].toLowerCase();
    const answer = prefixMatch[2].trim();
    if (!answer) return null;
    const answerType: InlineBlankAnswerType =
      kind === 'num' ? 'number' : kind === 'frac' ? 'fraction' : 'expression';
    return {
      type: 'inline_blank',
      answer,
      answerType,
      raw: trimmed,
    };
  }

  return {
    type: 'inline_blank',
    answer: trimmed,
    answerType: inferInlineBlankType(trimmed),
    raw: trimmed,
  };
}

function findClosingInlineDelimiter(input: string, delimiter: string, from: number): number {
  let index = from;
  while (index < input.length) {
    const ch = input[index];
    if (ch === '\\') {
      index += 2;
      continue;
    }
    if (ch === '`') {
      const end = input.indexOf('`', index + 1);
      if (end !== -1) {
        index = end + 1;
        continue;
      }
    }
    if (ch === '$') {
      const display = input[index + 1] === '$';
      const token = display ? '$$' : '$';
      const end = findUnescaped(input, token, index + token.length);
      if (end > index + token.length) {
        index = end + token.length;
        continue;
      }
    }
    if (ch === '[' && input[index + 1] === '[') {
      const end = findClosingDoubleBracket(input, index + 2);
      if (end > index + 2) {
        index = end + 2;
        continue;
      }
    }
    if (input.startsWith(delimiter, index)) {
      if (delimiter === '_' && /[A-Za-zА-Яа-яЁё0-9]/.test(input[index + 1] || '')) {
        index += 1;
        continue;
      }
      if (delimiter === '*' && input[index + 1] === '*' && index === from) {
        index += 1;
        continue;
      }
      return index;
    }
    index += 1;
  }
  return -1;
}

export function parseInline(input: string): InlineNode[] {
  const nodes: InlineNode[] = [];
  let buffer = '';
  let index = 0;

  const flush = (): void => {
    if (buffer) {
      nodes.push({ type: 'text', value: buffer });
      buffer = '';
    }
  };

  while (index < input.length) {
    const ch = input[index];

    if (ch === '\n') {
      flush();
      nodes.push({ type: 'break' });
      index += 1;
      continue;
    }

    if (ch === '\\' && index + 1 < input.length && ESCAPABLE.has(input[index + 1])) {
      buffer += input[index + 1];
      index += 2;
      continue;
    }

    if (ch === '`') {
      let ticks = 1;
      while (input[index + ticks] === '`') ticks += 1;
      const fence = '`'.repeat(ticks);
      const end = input.indexOf(fence, index + ticks);
      if (end !== -1) {
        flush();
        nodes.push({ type: 'code', value: input.slice(index + ticks, end).trim() });
        index = end + ticks;
        continue;
      }
    }

    if (ch === '$') {
      const display = input[index + 1] === '$';
      const token = display ? '$$' : '$';
      const start = index + token.length;
      const end = findUnescaped(input, token, start);
      if (end > start) {
        const value = input.slice(start, end);
        if (value.trim()) {
          flush();
          nodes.push({ type: 'math', value: value.trim(), display });
          index = end + token.length;
          continue;
        }
      }
      buffer += token;
      index = start;
      continue;
    }

    if (ch === '@' && (index === 0 || !WORD_OR_EMAIL_CHAR_RE.test(input[index - 1]))) {
      EQ_REF_RE.lastIndex = index;
      const eqMatch = EQ_REF_RE.exec(input);
      if (eqMatch) {
        flush();
        nodes.push({ type: 'eq_ref', label: eqMatch[1], eqNumber: null });
        index = EQ_REF_RE.lastIndex;
        continue;
      }
    }

    if (ch === '[' && input[index + 1] === '[') {
      const closeDouble = findClosingDoubleBracket(input, index + 2);
      if (closeDouble > index + 2) {
        const inner = input.slice(index + 2, closeDouble);
        const parsed = parseDoubleBracketNode(inner);
        if (parsed) {
          flush();
          nodes.push(parsed);
          index = closeDouble + 2;
          continue;
        }
      }
    }

    if (ch === '[') {
      const closeBracket = findClosingInlineDelimiter(input, ']', index + 1);
      if (closeBracket > index + 1 && input[closeBracket + 1] === '(') {
        const closeParen = findUnescaped(input, ')', closeBracket + 2);
        if (closeParen > closeBracket + 2) {
          const href = input.slice(closeBracket + 2, closeParen).trim();
          if (isSafeHref(href)) {
            flush();
            nodes.push({
              type: 'link',
              href,
              children: parseInline(input.slice(index + 1, closeBracket)),
            });
            index = closeParen + 1;
            continue;
          }
        }
      }
    }

    if (input.startsWith('**', index)) {
      const end = findClosingInlineDelimiter(input, '**', index + 2);
      if (end > index + 2) {
        flush();
        nodes.push({ type: 'strong', children: parseInline(input.slice(index + 2, end)) });
        index = end + 2;
        continue;
      }
    }

    if (input.startsWith('~~', index)) {
      const end = findClosingInlineDelimiter(input, '~~', index + 2);
      if (end > index + 2) {
        flush();
        nodes.push({ type: 'del', children: parseInline(input.slice(index + 2, end)) });
        index = end + 2;
        continue;
      }
    }

    if (ch === '*' && input[index + 1] !== ' ' && input[index + 1] !== '*') {
      const end = findClosingInlineDelimiter(input, '*', index + 1);
      if (end > index + 1 && input[end - 1] !== ' ') {
        flush();
        nodes.push({ type: 'em', children: parseInline(input.slice(index + 1, end)) });
        index = end + 1;
        continue;
      }
    }

    if (
      ch === '_' &&
      !/[A-Za-zА-Яа-яЁё0-9]/.test(input[index - 1] || '') &&
      input[index + 1] !== ' ' &&
      input[index + 1] !== '_'
    ) {
      const end = findClosingInlineDelimiter(input, '_', index + 1);
      if (end > index + 1 && input[end - 1] !== ' ') {
        flush();
        nodes.push({ type: 'em', children: parseInline(input.slice(index + 1, end)) });
        index = end + 1;
        continue;
      }
    }

    buffer += ch;
    index += 1;
  }

  flush();
  return nodes;
}

function splitTableCells(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);

  const cells: string[] = [];
  let current = '';
  let inCode = false;
  let inDoubleBracket = false;
  let mathDelimiter: '$' | '$$' | null = null;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === '\\' && i + 1 < trimmed.length) {
      if (!inCode && !mathDelimiter && !inDoubleBracket && trimmed[i + 1] === '|') {
        current += '|';
      } else {
        current += ch + trimmed[i + 1];
      }
      i += 1;
      continue;
    }
    if (!mathDelimiter && ch === '`') {
      inCode = !inCode;
      current += ch;
      continue;
    }
    if (!inCode && ch === '$') {
      const isDouble = trimmed[i + 1] === '$';
      const token: '$' | '$$' = isDouble ? '$$' : '$';
      if (!mathDelimiter) {
        mathDelimiter = token;
      } else if (mathDelimiter === token) {
        mathDelimiter = null;
      }
      current += token;
      if (isDouble) i += 1;
      continue;
    }
    if (!inCode && !mathDelimiter && !inDoubleBracket && ch === '[' && trimmed[i + 1] === '[') {
      inDoubleBracket = true;
      current += '[[';
      i += 1;
      continue;
    }
    if (!inCode && !mathDelimiter && inDoubleBracket && ch === ']' && trimmed[i + 1] === ']') {
      inDoubleBracket = false;
      current += ']]';
      i += 1;
      continue;
    }
    if (!inCode && !mathDelimiter && !inDoubleBracket && ch === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }

  cells.push(current.trim());
  return cells;
}

function parseTableAlignments(line: string): TableAlign[] | null {
  if (!line || !line.includes('-')) return null;
  const cells = splitTableCells(line);
  if (!cells.length) return null;
  const alignments: TableAlign[] = [];
  for (const cell of cells) {
    const cleaned = cell.replace(/\s+/g, '');
    if (!TABLE_ALIGN_RE.test(cleaned)) return null;
    const left = cleaned.startsWith(':');
    const right = cleaned.endsWith(':');
    if (left && right) alignments.push('center');
    else if (right) alignments.push('right');
    else if (left) alignments.push('left');
    else alignments.push(null);
  }
  return alignments;
}

function isTableStart(lines: string[], index: number): boolean {
  if (index + 1 >= lines.length) return false;
  const header = lines[index];
  if (!header.includes('|')) return false;
  const alignments = parseTableAlignments(lines[index + 1]);
  if (!alignments) return false;
  const headerCells = splitTableCells(header);
  return headerCells.length >= 1 && headerCells.length === alignments.length;
}

function plainTextOfInline(nodes: InlineNode[]): string {
  let out = '';
  for (const node of nodes) {
    if (node.type === 'text' || node.type === 'code' || node.type === 'math') {
      out += node.value;
    } else if (node.type === 'break') {
      out += ' ';
    } else if (node.type === 'eq_ref') {
      out += node.eqNumber !== null ? `(${node.eqNumber})` : `@eq:${node.label}`;
    } else if (node.type === 'inline_blank' || node.type === 'inline_choice') {
      out += '___';
    } else {
      out += plainTextOfInline(node.children);
    }
  }
  return out.trim();
}

function detectQuoteVariant(blocks: BlockNode[], explicitTag: string | null): QuoteVariant {
  if (explicitTag) {
    const tag = explicitTag.toLowerCase();
    if (
      tag === 'rule' ||
      tag === 'example' ||
      tag === 'important' ||
      tag === 'proof' ||
      tag === 'solution'
    ) {
      return tag;
    }
    return 'default';
  }
  const first = blocks[0];
  if (!first || first.type !== 'paragraph') return 'default';
  const text = plainTextOfInline(first.children);
  if (PROOF_PREFIX_RE.test(text)) return 'proof';
  if (RULE_PREFIX_RE.test(text)) return 'rule';
  if (EXAMPLE_PREFIX_RE.test(text)) return 'example';
  if (IMPORTANT_PREFIX_RE.test(text)) return 'important';
  return 'default';
}

function isBlockStarter(lines: string[], index: number): boolean {
  const line = lines[index];
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (HEADING_RE.test(trimmed)) return true;
  if (FENCE_RE.test(trimmed)) return true;
  if (HR_RE.test(trimmed)) return true;
  if (trimmed.startsWith('$$')) return true;
  if (trimmed.startsWith('>')) return true;
  if (UNORDERED_RE.test(line) || ORDERED_RE.test(line)) return true;
  if (isTableStart(lines, index)) return true;
  return false;
}

function joinParagraphLines(rawLines: string[]): string {
  let result = '';
  for (let i = 0; i < rawLines.length; i += 1) {
    const clean = rawLines[i].trim();
    if (i === 0) {
      result = clean;
    } else {
      const prevHardBreak = / {2,}$/.test(rawLines[i - 1]);
      result += (prevHardBreak ? '\n' : ' ') + clean;
    }
  }
  return result;
}

function parseList(
  lines: string[],
  startIndex: number,
  baseIndent: number,
  ordered: boolean,
  state: ParseState,
): { block: Extract<BlockNode, { type: 'list' }>; nextIndex: number } {
  const items: ListItemNode[] = [];
  let index = startIndex;
  let startNumber = 1;

  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      let lookahead = index + 1;
      while (lookahead < lines.length && !lines[lookahead].trim()) lookahead += 1;
      if (lookahead >= lines.length) {
        index = lookahead;
        break;
      }
      const nextLine = lines[lookahead];
      const nextMatch = ordered ? ORDERED_RE.exec(nextLine) : UNORDERED_RE.exec(nextLine);
      if (nextMatch && nextMatch[1].length === baseIndent) {
        index = lookahead;
        continue;
      }
      break;
    }

    const match = ordered ? ORDERED_RE.exec(line) : UNORDERED_RE.exec(line);
    if (!match || match[1].length !== baseIndent) break;

    if (items.length === 0 && ordered) {
      startNumber = Number(match[2]) || 1;
    }

    const textLines: string[] = [ordered ? match[3] : match[2]];
    const nestedLines: string[] = [];
    index += 1;

    while (index < lines.length) {
      const sub = lines[index];
      if (!sub.trim()) {
        if (nestedLines.length) nestedLines.push('');
        index += 1;
        continue;
      }

      const subU = UNORDERED_RE.exec(sub);
      const subO = ORDERED_RE.exec(sub);
      const subIndent = (sub.match(/^(\s*)/)?.[1] ?? '').length;

      if ((subU && subU[1].length <= baseIndent) || (subO && subO[1].length <= baseIndent)) {
        break;
      }

      if ((subU && subU[1].length > baseIndent) || (subO && subO[1].length > baseIndent)) {
        nestedLines.push(sub);
        index += 1;
        continue;
      }

      if (subIndent > baseIndent) {
        const subTrim = sub.trim();
        if (
          nestedLines.length ||
          subTrim.startsWith('$$') ||
          subTrim.startsWith('>') ||
          FENCE_RE.test(subTrim)
        ) {
          nestedLines.push(sub);
        } else {
          textLines.push(subTrim);
        }
        index += 1;
        continue;
      }

      break;
    }

    const childBlocks = nestedLines.length
      ? parseBlocks(nestedLines, state)
      : [];

    items.push({
      children: parseInline(joinParagraphLines(textLines)),
      blocks: childBlocks,
    });
  }

  return {
    block: { type: 'list', ordered, start: startNumber, items },
    nextIndex: index,
  };
}

function parseBlocks(lines: string[], state: ParseState): BlockNode[] {
  const blocks: BlockNode[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    const trimmed = line.trim();

    if (!trimmed) {
      index += 1;
      continue;
    }

    // Fenced code block (or declarative SVG math diagram)
    const fence = FENCE_RE.exec(trimmed);
    if (fence) {
      const lang = fence[1] || '';
      const lowerLang = lang.toLowerCase();
      const body: string[] = [];
      index += 1;
      while (index < lines.length && !lines[index].trim().startsWith('```')) {
        body.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) index += 1;
      const source = body.join('\n');
      if (isDiagramKind(lowerLang)) {
        blocks.push({ type: 'diagram', kind: lowerLang, source });
      } else if (isInteractiveKind(lowerLang)) {
        blocks.push({ type: 'interactive', kind: lowerLang, source });
      } else {
        blocks.push({ type: 'code_block', lang, value: source });
      }
      continue;
    }

    // Display math block (single-line or multi-line $$...$$, optional {#eq:label} / {#eq-label})
    if (trimmed.startsWith('$$')) {
      const rest = trimmed.slice(2);
      const singleLabelMatch = EQ_LABEL_SUFFIX_RE.exec(rest);
      const restWithoutLabel = singleLabelMatch
        ? rest.slice(0, singleLabelMatch.index).trimEnd()
        : rest;
      if (restWithoutLabel.endsWith('$$') && restWithoutLabel.length > 2) {
        const value = restWithoutLabel.slice(0, -2).trim();
        if (value) {
          const label = singleLabelMatch?.[1];
          blocks.push(label ? { type: 'math_block', value, label } : { type: 'math_block', value });
          index += 1;
          continue;
        }
      }
      let end = index + 1;
      let foundClose = false;
      let multiLabel: string | undefined;
      const body: string[] = rest.trim() ? [rest] : [];
      while (end < lines.length) {
        const candidate = lines[end].trim();
        const closeLabelMatch = EQ_LABEL_SUFFIX_RE.exec(candidate);
        const candidateWithoutLabel = closeLabelMatch
          ? candidate.slice(0, closeLabelMatch.index).trimEnd()
          : candidate;
        if (candidateWithoutLabel === '$$') {
          foundClose = true;
          multiLabel = closeLabelMatch?.[1];
          break;
        }
        if (candidateWithoutLabel.endsWith('$$')) {
          body.push(candidateWithoutLabel.slice(0, -2));
          foundClose = true;
          multiLabel = closeLabelMatch?.[1];
          break;
        }
        body.push(lines[end]);
        end += 1;
      }
      if (foundClose) {
        const value = body.join('\n').trim();
        if (value) {
          blocks.push(
            multiLabel ? { type: 'math_block', value, label: multiLabel } : { type: 'math_block', value },
          );
        }
        index = end + 1;
        continue;
      }
    }

    // Heading
    const heading = HEADING_RE.exec(trimmed);
    if (heading) {
      state.headingCount += 1;
      const level = heading[1].length as HeadingLevel;
      const rawText = heading[2].trim();
      const children = parseInline(rawText);
      blocks.push({
        type: 'heading',
        level,
        id: `sec-${state.headingCount}`,
        text: plainTextOfInline(children),
        children,
      });
      index += 1;
      continue;
    }

    // Horizontal rule
    if (HR_RE.test(trimmed)) {
      blocks.push({ type: 'hr' });
      index += 1;
      continue;
    }

    // Blockquote / callout (supports optional +/- fold marker and custom title)
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (index < lines.length) {
        const qTrim = lines[index].trim();
        if (!qTrim.startsWith('>')) break;
        const stripped = qTrim.slice(1);
        quoteLines.push(stripped.startsWith(' ') ? stripped.slice(1) : stripped);
        index += 1;
      }
      let explicitTag: string | null = null;
      let collapsible = false;
      let defaultOpen: boolean | undefined;
      let title: string | undefined;
      let titleChildren: InlineNode[] | undefined;

      const tagMatch = quoteLines.length ? CALLOUT_TAG_RE.exec(quoteLines[0].trim()) : null;
      if (tagMatch) {
        explicitTag = tagMatch[1];
        const foldMarker = tagMatch[2];
        if (foldMarker === '-') {
          collapsible = true;
          defaultOpen = false;
        } else if (foldMarker === '+') {
          collapsible = true;
          defaultOpen = true;
        }
        const rawTitle = tagMatch[3]?.trim();
        if (rawTitle) {
          title = rawTitle;
          titleChildren = parseInline(rawTitle);
        }
        quoteLines.shift();
      }
      const inner = parseBlocks(quoteLines, state);
      if (inner.length) {
        blocks.push({
          type: 'blockquote',
          variant: detectQuoteVariant(inner, explicitTag),
          blocks: inner,
          ...(collapsible ? { collapsible: true, defaultOpen: Boolean(defaultOpen) } : {}),
          ...(title !== undefined && titleChildren ? { title, titleChildren } : {}),
        });
      }
      continue;
    }

    // Table
    if (isTableStart(lines, index)) {
      const headerCells = splitTableCells(lines[index]);
      const alignments = parseTableAlignments(lines[index + 1])!;
      const rows: InlineNode[][][] = [];
      index += 2;
      while (index < lines.length) {
        const rowLine = lines[index];
        if (!rowLine.trim() || !rowLine.includes('|')) break;
        const cells = splitTableCells(rowLine);
        const normalized = alignments.map((_, col) => parseInline(cells[col] ?? ''));
        rows.push(normalized);
        index += 1;
      }
      blocks.push({
        type: 'table',
        alignments,
        header: headerCells.map((cell) => parseInline(cell)),
        rows,
      });
      continue;
    }

    // List
    const unordered = UNORDERED_RE.exec(line);
    if (unordered) {
      const parsed = parseList(lines, index, unordered[1].length, false, state);
      blocks.push(parsed.block);
      index = parsed.nextIndex;
      continue;
    }
    const ordered = ORDERED_RE.exec(line);
    if (ordered) {
      const parsed = parseList(lines, index, ordered[1].length, true, state);
      blocks.push(parsed.block);
      index = parsed.nextIndex;
      continue;
    }

    // Paragraph
    const paragraphLines: string[] = [line];
    index += 1;
    while (index < lines.length && !isBlockStarter(lines, index)) {
      paragraphLines.push(lines[index]);
      index += 1;
    }
    blocks.push({
      type: 'paragraph',
      children: parseInline(joinParagraphLines(paragraphLines)),
    });
  }

  return blocks;
}

function indexEquations(blocks: BlockNode[], assignNumbers: boolean): Map<string, number> {
  const eqMap = new Map<string, number>();
  let seq = 0;

  const walk = (list: BlockNode[]): void => {
    for (const block of list) {
      if (block.type === 'math_block' && block.label) {
        seq += 1;
        if (assignNumbers) block.eqNumber = seq;
        if (!eqMap.has(block.label)) {
          eqMap.set(block.label, block.eqNumber ?? seq);
        }
      } else if (block.type === 'blockquote') {
        walk(block.blocks);
      } else if (block.type === 'list') {
        for (const item of block.items) {
          walk(item.blocks);
        }
      }
    }
  };

  walk(blocks);
  return eqMap;
}

/** Preserve the original numbers when the reader hides sections of a parsed lesson. */
export function collectEquationNumbers(blocks: BlockNode[]): ReadonlyMap<string, number> {
  return indexEquations(blocks, false);
}

export function resolveInlineEqRefs(nodes: InlineNode[], eqMap: ReadonlyMap<string, number>): void {
  for (const node of nodes) {
    if (node.type === 'eq_ref') {
      node.eqNumber = eqMap.get(node.label) ?? null;
    } else if (
      node.type === 'strong' ||
      node.type === 'em' ||
      node.type === 'del' ||
      node.type === 'link'
    ) {
      resolveInlineEqRefs(node.children, eqMap);
    }
  }
}

function resolveBlockEqRefs(blocks: BlockNode[], eqMap: ReadonlyMap<string, number>): void {
  for (const block of blocks) {
    switch (block.type) {
      case 'heading':
        resolveInlineEqRefs(block.children, eqMap);
        block.text = plainTextOfInline(block.children);
        break;
      case 'paragraph':
        resolveInlineEqRefs(block.children, eqMap);
        break;
      case 'blockquote':
        if (block.titleChildren) resolveInlineEqRefs(block.titleChildren, eqMap);
        resolveBlockEqRefs(block.blocks, eqMap);
        break;
      case 'list':
        for (const item of block.items) {
          resolveInlineEqRefs(item.children, eqMap);
          if (item.blocks.length) resolveBlockEqRefs(item.blocks, eqMap);
        }
        break;
      case 'table':
        for (const cell of block.header) resolveInlineEqRefs(cell, eqMap);
        for (const row of block.rows) {
          for (const cell of row) resolveInlineEqRefs(cell, eqMap);
        }
        break;
      default:
        break;
    }
  }
}

export function computeInlineInteractiveId(
  type: 'inline_blank' | 'inline_choice',
  raw: string,
  index: number,
): string {
  return `${type}-${index}-${hashStringFnv1a(raw)}`;
}

/**
 * Collects all trackable interactive IDs in document order: both fenced
 * interactive blocks (excluding exploratory `geometry-interactive`) and inline
 * `[[...]]` blanks/choices.
 */
export function collectInteractiveIds(blocks: BlockNode[]): string[] {
  const ids: string[] = [];
  let blockSeq = 0;
  let inlineSeq = 0;

  const walkInline = (nodes: InlineNode[]): void => {
    for (const node of nodes) {
      if (node.type === 'inline_blank' || node.type === 'inline_choice') {
        ids.push(computeInlineInteractiveId(node.type, node.raw, inlineSeq));
        inlineSeq += 1;
      } else if (
        node.type === 'strong' ||
        node.type === 'em' ||
        node.type === 'del' ||
        node.type === 'link'
      ) {
        walkInline(node.children);
      }
    }
  };

  const walkBlocks = (list: BlockNode[]): void => {
    for (const block of list) {
      if (block.type === 'heading') {
        walkInline(block.children);
      } else if (block.type === 'paragraph') {
        walkInline(block.children);
      } else if (block.type === 'interactive') {
        if (block.kind === 'geometry-interactive') continue;
        const blockId = computeInteractiveBlockId(block.kind, block.source, blockSeq);
        blockSeq += 1;
        if (parseInteractiveBlock(block.kind, block.source).ok) {
          ids.push(blockId);
        }
      } else if (block.type === 'blockquote') {
        if (block.titleChildren) walkInline(block.titleChildren);
        walkBlocks(block.blocks);
      } else if (block.type === 'list') {
        for (const item of block.items) {
          walkInline(item.children);
          walkBlocks(item.blocks);
        }
      } else if (block.type === 'table') {
        for (const cell of block.header) walkInline(cell);
        for (const row of block.rows) {
          for (const cell of row) walkInline(cell);
        }
      }
    }
  };

  walkBlocks(blocks);
  return ids;
}

/**
 * Verifies a user submission for an `inline_blank` or `inline_choice` node via
 * the shared safe `verifyCheckAnswer` verifier (zero `eval` / `new Function`).
 */
export function verifyInlineBlankAnswer(
  node: InlineBlankNode | InlineChoiceNode,
  userInput: string,
): CheckVerificationResult {
  const spec: CheckCoreSpec =
    node.type === 'inline_choice'
      ? {
          prompt: '',
          type: 'choice',
          options: node.options,
          answer: node.answer,
          displayAnswer: node.answer,
          tolerance: DEFAULT_NUMBER_TOLERANCE,
        }
      : {
          prompt: '',
          type: node.answerType,
          answer: node.answer,
          displayAnswer: node.answer,
          tolerance: DEFAULT_NUMBER_TOLERANCE,
        };
  return verifyCheckAnswer(spec, userInput);
}

export function parseMarkdownDocument(input: string) {
  if (typeof input !== 'string' || !input.trim()) return { blocks: [], equations: new Map<string, number>() };
  const lines = input.replace(/\r\n?/g, '\n').split('\n');
  const blocks = parseBlocks(lines, { headingCount: 0 });
  const equations = indexEquations(blocks, true);
  resolveBlockEqRefs(blocks, equations);
  return { blocks, equations };
}

export function parseMarkdown(input: string): BlockNode[] {
  return parseMarkdownDocument(input).blocks;
}

const TEXTBOOKS_HEADING_RE = /^(?:по\s+учебникам|учебники\s+и\s+источники)\s*\.?$/i;

/**
 * Removes a redundant trailing/embedded `## По учебникам` (or `## Учебники и источники`)
 * Markdown section when the lesson already renders structured `textbooks` metadata.
 */
export function stripDuplicateTextbooksSection(blocks: BlockNode[]): BlockNode[] {
  const result: BlockNode[] = [];
  let skipUntilLevel: number | null = null;
  for (const block of blocks) {
    if (block.type === 'heading') {
      if (skipUntilLevel !== null && block.level <= skipUntilLevel) {
        skipUntilLevel = null;
      }
      if (skipUntilLevel === null && TEXTBOOKS_HEADING_RE.test(block.text.trim())) {
        skipUntilLevel = block.level;
        continue;
      }
    }
    if (skipUntilLevel !== null) continue;
    result.push(block);
  }
  return result;
}

export function extractHeadings(blocks: BlockNode[]): HeadingSummary[] {
  const headings: HeadingSummary[] = [];
  for (const block of blocks) {
    if (block.type === 'heading' && block.level <= 3) {
      headings.push({
        id: block.id,
        level: block.level,
        text: block.text,
        children: block.children,
      });
    }
  }
  return headings;
}
