/**
 * Math-first Markdown AST parser for study notes.
 * Produces a structured AST (never raw HTML); inline and display LaTeX are
 * parsed before emphasis/tables so `_`, `*`, `\\`, and `|` inside formulas
 * are never corrupted.
 */

import { isDiagramKind } from './diagram.ts';
import type { DiagramKind } from './diagram.ts';
import { isInteractiveKind } from './interactive.ts';
import type { InteractiveKind } from './interactive.ts';

export type { DiagramKind, InteractiveKind };

export type InlineNode =
  | { type: 'text'; value: string }
  | { type: 'break' }
  | { type: 'math'; value: string; display: boolean }
  | { type: 'code'; value: string }
  | { type: 'strong'; children: InlineNode[] }
  | { type: 'em'; children: InlineNode[] }
  | { type: 'del'; children: InlineNode[] }
  | { type: 'link'; href: string; children: InlineNode[] };

export interface ListItemNode {
  children: InlineNode[];
  blocks: BlockNode[];
}

export type TableAlign = 'left' | 'center' | 'right' | null;
export type QuoteVariant = 'default' | 'rule' | 'example' | 'important';
export type HeadingLevel = 1 | 2 | 3 | 4;

export type BlockNode =
  | { type: 'heading'; level: HeadingLevel; id: string; text: string; children: InlineNode[] }
  | { type: 'paragraph'; children: InlineNode[] }
  | { type: 'math_block'; value: string }
  | { type: 'blockquote'; variant: QuoteVariant; blocks: BlockNode[] }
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
const CALLOUT_TAG_RE = /^\[!(rule|example|important|note)\]\s*$/i;
const TABLE_ALIGN_RE = /^:?-{3,}:?$/;
const ESCAPABLE = new Set(['\\', '$', '*', '_', '`', '[', ']', '~', '|']);

const RULE_PREFIX_RE = /^(?:правило|определение|теорема|формула|свойство)(?=$|[\s.:,—–-])/i;
const EXAMPLE_PREFIX_RE = /^(?:пример|разбор|решение)(?=$|[\s.:,—–-])/i;
const IMPORTANT_PREFIX_RE = /^(?:важно|внимание|запомни|осторожно)(?=$|[\s.:,—–-])/i;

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
  let mathDelimiter: '$' | '$$' | null = null;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === '\\' && i + 1 < trimmed.length) {
      if (!inCode && !mathDelimiter && trimmed[i + 1] === '|') {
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
    if (!inCode && !mathDelimiter && ch === '|') {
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
    } else {
      out += plainTextOfInline(node.children);
    }
  }
  return out.trim();
}

function detectQuoteVariant(blocks: BlockNode[], explicitTag: string | null): QuoteVariant {
  if (explicitTag) {
    const tag = explicitTag.toLowerCase();
    if (tag === 'rule' || tag === 'example' || tag === 'important') return tag;
    return 'default';
  }
  const first = blocks[0];
  if (!first || first.type !== 'paragraph') return 'default';
  const text = plainTextOfInline(first.children);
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
        if (nestedLines.length) nestedLines.push(sub);
        else textLines.push(sub.trim());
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

    // Display math block (single-line or multi-line $$...$$)
    if (trimmed.startsWith('$$')) {
      const rest = trimmed.slice(2);
      if (rest.endsWith('$$') && rest.length > 2) {
        const value = rest.slice(0, -2).trim();
        if (value) {
          blocks.push({ type: 'math_block', value });
          index += 1;
          continue;
        }
      }
      let end = index + 1;
      let foundClose = false;
      const body: string[] = rest.trim() ? [rest] : [];
      while (end < lines.length) {
        const candidate = lines[end].trim();
        if (candidate === '$$') {
          foundClose = true;
          break;
        }
        if (candidate.endsWith('$$')) {
          body.push(candidate.slice(0, -2));
          foundClose = true;
          break;
        }
        body.push(lines[end]);
        end += 1;
      }
      if (foundClose) {
        const value = body.join('\n').trim();
        if (value) blocks.push({ type: 'math_block', value });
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

    // Blockquote / callout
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
      const tagMatch = quoteLines.length ? CALLOUT_TAG_RE.exec(quoteLines[0].trim()) : null;
      if (tagMatch) {
        explicitTag = tagMatch[1];
        quoteLines.shift();
      }
      const inner = parseBlocks(quoteLines, state);
      if (inner.length) {
        blocks.push({
          type: 'blockquote',
          variant: detectQuoteVariant(inner, explicitTag),
          blocks: inner,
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

export function parseMarkdown(input: string): BlockNode[] {
  if (typeof input !== 'string' || !input.trim()) return [];
  const lines = input.replace(/\r\n?/g, '\n').split('\n');
  return parseBlocks(lines, { headingCount: 0 });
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
