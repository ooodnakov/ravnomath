import {
  computeDeterministicShuffle,
  evaluateReactiveCases,
  getDefaultSliderValues,
  isInteractiveKind,
  parseInteractiveBlock,
  renderReactiveTemplate,
} from '../../../shared/math/interactive.ts';
import type { InteractiveKind } from '../../../shared/math/interactive.ts';

const SENTINEL_START = '\uE000';
const SENTINEL_END = '\uE001';
const LBRACE_TOKEN = '\uE002';
const RBRACE_TOKEN = '\uE003';

const SUPERSCRIPT_MAP: Record<string, string> = {
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
  '+': '⁺',
  '-': '⁻',
  '=': '⁼',
  '(': '⁽',
  ')': '⁾',
  n: 'ⁿ',
  i: 'ⁱ',
};

const SUBSCRIPT_MAP: Record<string, string> = {
  '0': '₀',
  '1': '₁',
  '2': '₂',
  '3': '₃',
  '4': '₄',
  '5': '₅',
  '6': '₆',
  '7': '₇',
  '8': '₈',
  '9': '₉',
  '+': '₊',
  '-': '₋',
  '=': '₌',
  '(': '₍',
  ')': '₎',
  a: 'ₐ',
  e: 'ₑ',
  o: 'ₒ',
  x: 'ₓ',
  i: 'ᵢ',
  n: 'ₙ',
  k: 'ₖ',
  m: 'ₘ',
  p: 'ₚ',
  s: 'ₛ',
  t: 'ₜ',
  j: 'ⱼ',
  r: 'ᵣ',
};

const LATEX_SYMBOL_MAP: Record<string, string> = {
  cdot: '·',
  times: '×',
  div: ':',
  pm: '±',
  mp: '∓',
  le: '≤',
  leq: '≤',
  leqslant: '≤',
  ge: '≥',
  geq: '≥',
  geqslant: '≥',
  neq: '≠',
  ne: '≠',
  approx: '≈',
  equiv: '≡',
  sim: '∼',
  infty: '∞',
  pi: 'π',
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  delta: 'δ',
  Delta: 'Δ',
  epsilon: 'ε',
  varepsilon: 'ε',
  theta: 'θ',
  vartheta: 'θ',
  lambda: 'λ',
  mu: 'μ',
  sigma: 'σ',
  Sigma: 'Σ',
  phi: 'φ',
  varphi: 'φ',
  omega: 'ω',
  Omega: 'Ω',
  angle: '∠',
  triangle: '△',
  perp: '⊥',
  parallel: '∥',
  circ: '°',
  Rightarrow: '⇒',
  implies: '⇒',
  Leftrightarrow: '⇔',
  iff: '⇔',
  Leftarrow: '⇐',
  rightarrow: '→',
  to: '→',
  leftarrow: '←',
  leftrightarrow: '↔',
  in: '∈',
  notin: '∉',
  subset: '⊂',
  subseteq: '⊆',
  supset: '⊃',
  supseteq: '⊇',
  cup: '∪',
  cap: '∩',
  emptyset: '∅',
  varnothing: '∅',
  forall: '∀',
  exists: '∃',
  neg: '¬',
  lnot: '¬',
  land: '∧',
  lor: '∨',
  dots: '…',
  ldots: '…',
  cdots: '…',
  mid: '|',
  lvert: '|',
  rvert: '|',
  lVert: '‖',
  rVert: '‖',
  '|': '‖',
  '%': '%',
  quad: ' ',
  qquad: ' ',
  ',': ' ',
  ';': ' ',
  ':': ' ',
  ' ': ' ',
  '!': '',
  '{': LBRACE_TOKEN,
  '}': RBRACE_TOKEN,
};

const LATEX_FUNCTION_NAMES = new Set([
  'sin',
  'cos',
  'tan',
  'cot',
  'tg',
  'ctg',
  'arcsin',
  'arccos',
  'arctan',
  'arctg',
  'arcctg',
  'sinh',
  'cosh',
  'tanh',
  'log',
  'ln',
  'lg',
  'exp',
  'lim',
  'sup',
  'inf',
  'max',
  'min',
  'det',
  'gcd',
  'mod',
  'bmod',
  'pmod',
  'deg',
  'arg',
]);

const BLACKBOARD_MAP: Record<string, string> = {
  R: 'ℝ',
  Z: 'ℤ',
  N: 'ℕ',
  Q: 'ℚ',
  C: 'ℂ',
};

const TELEGRAM_TAGS = new Set(['b', 'i', 'code', 'pre', 'blockquote', 'a']);
const CALLOUT_TAG_RE = /^\[!(rule|example|important|note|proof|solution)\]([+-])?(?:\s+(.+))?$/i;
const DEFAULT_CALLOUT_LABELS: Record<string, string> = {
  rule: 'Правило.',
  example: 'Пример.',
  important: 'Важно.',
  note: 'Заметка.',
  proof: 'Доказательство.',
  solution: 'Решение.',
};
const EQ_LABEL_SUFFIX_RE = /\s*\{#eq[:\-]([a-zA-Z0-9_-]+)\}\s*$/;
const EQ_REF_RE = /@eq[:\-]([a-zA-Z0-9_-]+)/y;
const WORD_OR_EMAIL_CHAR_RE = /[A-Za-zА-Яа-яЁё0-9._%+-]/;

export interface RenderTelegramMarkdownOptions {
  collapsibleExamples?: boolean;
  diagramLink?: string;
}

/**
 * Escapes `<`, `>`, and `&` for safe Telegram HTML output.
 */
export function escapeTelegramHtml(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeTelegramHtmlAttr(value: string): string {
  return escapeTelegramHtml(value).replace(/"/g, '&quot;');
}

function readBracedGroup(
  src: string,
  startIndex: number,
  skipLeadingWhitespace = true,
): { content: string; endIndex: number } | null {
  let i = startIndex;
  if (skipLeadingWhitespace) {
    while (i < src.length && (src[i] === ' ' || src[i] === '\t')) {
      i += 1;
    }
  }
  if (src[i] !== '{') return null;

  let depth = 1;
  i += 1;
  const contentStart = i;
  while (i < src.length && depth > 0) {
    if (src[i] === '\\' && (src[i + 1] === '{' || src[i + 1] === '}')) {
      i += 2;
      continue;
    }
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') depth -= 1;
    i += 1;
  }
  if (depth !== 0) return null;
  return {
    content: src.slice(contentStart, i - 1),
    endIndex: i,
  };
}

function readBracketGroup(
  src: string,
  startIndex: number,
): { content: string; endIndex: number } | null {
  let i = startIndex;
  while (i < src.length && (src[i] === ' ' || src[i] === '\t')) {
    i += 1;
  }
  if (src[i] !== '[') return null;

  let braceDepth = 0;
  i += 1;
  const contentStart = i;
  while (i < src.length) {
    if (src[i] === '\\' && (src[i + 1] === '[' || src[i + 1] === ']')) {
      i += 2;
      continue;
    }
    if (src[i] === '{') braceDepth += 1;
    else if (src[i] === '}' && braceDepth > 0) braceDepth -= 1;
    else if (src[i] === ']' && braceDepth === 0) {
      return {
        content: src.slice(contentStart, i),
        endIndex: i + 1,
      };
    }
    i += 1;
  }
  return null;
}

function isBalancedParenthesized(text: string): boolean {
  if (!text.startsWith('(') || !text.endsWith(')')) return false;
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1;
    else if (text[i] === ')') depth -= 1;
    if (depth === 0 && i < text.length - 1) return false;
  }
  return depth === 0;
}

function wrapFractionPart(part: string): string {
  const trimmed = part.trim();
  if (!trimmed) return '0';
  if (isBalancedParenthesized(trimmed)) return trimmed;
  if (/[+\-\s±∓·×:/]/.test(trimmed)) {
    return `(${trimmed})`;
  }
  return trimmed;
}

function mapScriptChars(raw: string, map: Record<string, string>): string | null {
  const compact = raw.replace(/\s+/g, '');
  if (!compact) return '';
  let out = '';
  for (const ch of compact) {
    const mapped = map[ch];
    if (!mapped) return null;
    out += mapped;
  }
  return out;
}

function replaceBracedMacro(
  src: string,
  commandPattern: RegExp,
  transform: (inner: string, command: string) => string,
): string {
  let out = '';
  let cursor = 0;
  commandPattern.lastIndex = 0;
  while (cursor < src.length) {
    commandPattern.lastIndex = cursor;
    const match = commandPattern.exec(src);
    if (!match) {
      out += src.slice(cursor);
      break;
    }
    const start = match.index;
    const afterCmd = start + match[0].length;
    const group = readBracedGroup(src, afterCmd, true);
    if (!group) {
      out += src.slice(cursor, afterCmd);
      cursor = afterCmd;
      continue;
    }
    out += src.slice(cursor, start) + transform(group.content, match[1] || '');
    cursor = group.endIndex;
  }
  return out;
}

function replaceFractions(src: string): string {
  const fracRegex = /\\(?:d|t|c)?frac(?![a-zA-Z])/g;
  let out = '';
  let cursor = 0;
  while (cursor < src.length) {
    fracRegex.lastIndex = cursor;
    const match = fracRegex.exec(src);
    if (!match) {
      out += src.slice(cursor);
      break;
    }
    const start = match.index;
    const afterCmd = start + match[0].length;
    const numGroup = readBracedGroup(src, afterCmd, true);
    if (!numGroup) {
      out += src.slice(cursor, afterCmd);
      cursor = afterCmd;
      continue;
    }
    const denGroup = readBracedGroup(src, numGroup.endIndex, true);
    if (!denGroup) {
      out += src.slice(cursor, numGroup.endIndex);
      cursor = numGroup.endIndex;
      continue;
    }
    const num = latexToReadableUnicode(numGroup.content).trim();
    const den = latexToReadableUnicode(denGroup.content).trim();
    out += src.slice(cursor, start) + `${wrapFractionPart(num)}/${wrapFractionPart(den)}`;
    cursor = denGroup.endIndex;
  }
  return out;
}

function replaceSqrts(src: string): string {
  const sqrtRegex = /\\sqrt(?![a-zA-Z])/g;
  let out = '';
  let cursor = 0;
  while (cursor < src.length) {
    sqrtRegex.lastIndex = cursor;
    const match = sqrtRegex.exec(src);
    if (!match) {
      out += src.slice(cursor);
      break;
    }
    const start = match.index;
    let pos = start + match[0].length;
    const degreeGroup = readBracketGroup(src, pos);
    if (degreeGroup) {
      pos = degreeGroup.endIndex;
    }
    const bodyGroup = readBracedGroup(src, pos, true);
    if (!bodyGroup) {
      out += src.slice(cursor, pos);
      cursor = pos;
      continue;
    }
    const inner = latexToReadableUnicode(bodyGroup.content).trim();
    let replacement: string;
    if (degreeGroup) {
      const deg = latexToReadableUnicode(degreeGroup.content).trim();
      const mappedDeg = mapScriptChars(deg, SUPERSCRIPT_MAP);
      const degPrefix = mappedDeg !== null ? mappedDeg : `^(${deg})`;
      replacement = `${degPrefix}√(${inner})`;
    } else if (inner.length <= 1 || isBalancedParenthesized(inner)) {
      replacement = `√${inner}`;
    } else {
      replacement = `√(${inner})`;
    }
    out += src.slice(cursor, start) + replacement;
    cursor = bodyGroup.endIndex;
  }
  return out;
}

function applyScripts(src: string): string {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch !== '^' && ch !== '_') {
      out += ch;
      i += 1;
      continue;
    }
    const isSup = ch === '^';
    const map = isSup ? SUPERSCRIPT_MAP : SUBSCRIPT_MAP;
    const next = src[i + 1];
    if (next === undefined) {
      out += ch;
      i += 1;
      continue;
    }
    if (next === '{') {
      const group = readBracedGroup(src, i + 1, false);
      if (group) {
        const inner = group.content.replace(/[{}]/g, '').trim();
        const mapped = mapScriptChars(inner, map);
        out += mapped !== null ? mapped : `${ch}(${inner})`;
        i = group.endIndex;
        continue;
      }
    }
    if (isSup && next === '-' && /^\d+/.test(src.slice(i + 2))) {
      const digitsMatch = /^\d+/.exec(src.slice(i + 2));
      if (digitsMatch) {
        const raw = `-${digitsMatch[0]}`;
        const mapped = mapScriptChars(raw, map);
        out += mapped !== null ? mapped : `^(${raw})`;
        i += 2 + digitsMatch[0].length;
        continue;
      }
    }
    if (map[next]) {
      out += map[next];
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * Converts common school-math LaTeX expressions into clean Unicode readable in Telegram.
 */
export function latexToReadableUnicode(expr: string): string {
  let text = String(expr ?? '').replace(/\r\n?/g, '\n');
  if (!text.trim()) return '';

  // Environments like aligned and cases become clean multi-line text.
  text = text.replace(
    /\\begin\{(aligned\*?|align\*?|cases|gathered|gather\*?)\}([\s\S]*?)\\end\{\1\}/g,
    (_full, _env, body: string) => {
      return body
        .replace(/\\\\(?:\[[^\]]*\])?/g, '\n')
        .replace(/\s*&=\s*/g, ' = ')
        .replace(/\s*&\s*/g, ' ');
    },
  );

  // Degree sign shorthand before generic superscript handling.
  text = text.replace(/\^\s*\{\s*\\circ\s*\}/g, '°').replace(/\^\s*\\circ(?![a-zA-Z])/g, '°');

  // Remove sizing delimiters cleanly.
  text = text.replace(/\\left\./g, '').replace(/\\right\./g, '');
  text = text.replace(/\\left(?![a-zA-Z])/g, '').replace(/\\right(?![a-zA-Z])/g, '');

  // Russian decimal comma `{,}`.
  text = text.replace(/\{\s*,\s*\}/g, ',');

  // Blackboard bold letters like \mathbb{R}.
  text = replaceBracedMacro(text, /\\mathbb(?![a-zA-Z])/g, (inner) => {
    const key = inner.trim();
    return BLACKBOARD_MAP[key] || key;
  });

  // Text-mode and wrapper macros -> inner text.
  text = replaceBracedMacro(
    text,
    /\\(text|mathrm|textbf|textit|mathbf|mathit|operatorname|overline|bar|vec|hat|tilde)(?![a-zA-Z])/g,
    (inner) => inner,
  );

  // Fractions & roots (recursive with balanced braces).
  text = replaceFractions(text);
  text = replaceSqrts(text);

  // Escaped LaTeX commands & symbols.
  text = text.replace(/\\([a-zA-Z]+|[,;!: %{}|])/g, (_full, cmd: string) => {
    if (cmd in LATEX_SYMBOL_MAP) return LATEX_SYMBOL_MAP[cmd];
    if (LATEX_FUNCTION_NAMES.has(cmd)) return cmd;
    return cmd;
  });

  // Superscripts & subscripts.
  text = applyScripts(text);

  // Collapse stray grouping braces and restore escaped braces.
  text = text
    .replace(/[{}]/g, '')
    .split(LBRACE_TOKEN)
    .join('{')
    .split(RBRACE_TOKEN)
    .join('}');

  return text
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .trim();
}

function isAllowedHref(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  if (/^https:\/\//i.test(trimmed) || /^http:\/\//i.test(trimmed) || /^tg:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return null;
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
      const end = findUnescapedOnLine(raw, token, index + token.length);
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

function collectEquationNumbers(lines: string[]): Map<string, number> {
  const eqMap = new Map<string, number>();
  let seq = 0;
  let inFence = false;
  let inDisplayMath = false;

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].replace(/^(?:\s*>\s?)+/, '').trim();
    if (!inDisplayMath && /^```/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    if (inDisplayMath) {
      const labelMatch = EQ_LABEL_SUFFIX_RE.exec(trimmed);
      const withoutLabel = labelMatch ? trimmed.slice(0, labelMatch.index).trimEnd() : trimmed;
      if (withoutLabel === '$$' || withoutLabel.endsWith('$$')) {
        inDisplayMath = false;
        const label = labelMatch?.[1];
        if (label) {
          seq += 1;
          if (!eqMap.has(label)) eqMap.set(label, seq);
        }
      }
      continue;
    }

    if (trimmed.startsWith('$$')) {
      const rest = trimmed.slice(2);
      const labelMatch = EQ_LABEL_SUFFIX_RE.exec(rest);
      const restWithoutLabel = labelMatch ? rest.slice(0, labelMatch.index).trimEnd() : rest;
      if (restWithoutLabel.endsWith('$$') && restWithoutLabel.length > 2) {
        const label = labelMatch?.[1];
        if (label) {
          seq += 1;
          if (!eqMap.has(label)) eqMap.set(label, seq);
        }
      } else {
        inDisplayMath = true;
      }
    }
  }

  return eqMap;
}

function renderInlineMarkdown(text: string, eqMap?: ReadonlyMap<string, number>): string {
  const placeholders: string[] = [];
  const hold = (html: string): string => {
    const token = `${SENTINEL_START}${placeholders.length}${SENTINEL_END}`;
    placeholders.push(html);
    return token;
  };

  // Strip any raw sentinel chars from untrusted input first.
  let out = String(text ?? '')
    .split(SENTINEL_START)
    .join('')
    .split(SENTINEL_END)
    .join('');

  // Single left-to-right pass for inline code, inline math, escaped characters, and links.
  let scanned = '';
  let i = 0;
  while (i < out.length) {
    const ch = out[i];

    // Escaped markdown characters.
    if (ch === '\\' && i + 1 < out.length && /[`$*_\[\]\\<>]/.test(out[i + 1])) {
      scanned += escapeTelegramHtml(out[i + 1]);
      i += 2;
      continue;
    }

    // Inline code `...`
    if (ch === '`') {
      const closeIdx = out.indexOf('`', i + 1);
      if (closeIdx > i + 1 && !out.slice(i + 1, closeIdx).includes('\n')) {
        const inner = out.slice(i + 1, closeIdx);
        scanned += hold(`<code>${escapeTelegramHtml(inner)}</code>`);
        i = closeIdx + 1;
        continue;
      }
    }

    // Inline math $...$ (avoid matching $$)
    if (ch === '$' && out[i + 1] !== '$') {
      let closeIdx = i + 1;
      let found = -1;
      while (closeIdx < out.length) {
        if (out[closeIdx] === '\n') break;
        if (out[closeIdx] === '\\' && closeIdx + 1 < out.length) {
          closeIdx += 2;
          continue;
        }
        if (out[closeIdx] === '$' && out[closeIdx + 1] !== '$') {
          found = closeIdx;
          break;
        }
        closeIdx += 1;
      }
      if (found > i + 1) {
        const mathRaw = out.slice(i + 1, found);
        if (mathRaw.trim()) {
          const readable = latexToReadableUnicode(mathRaw);
          scanned += hold(`<code>${escapeTelegramHtml(readable)}</code>`);
          i = found + 1;
          continue;
        }
      }
    }

    // Equation cross-reference @eq:label / @eq-label
    if (ch === '@' && (i === 0 || !WORD_OR_EMAIL_CHAR_RE.test(out[i - 1]))) {
      EQ_REF_RE.lastIndex = i;
      const eqMatch = EQ_REF_RE.exec(out);
      if (eqMatch) {
        const label = eqMatch[1];
        const eqNum = eqMap?.get(label);
        scanned += hold(eqNum !== undefined ? `(${eqNum})` : `(${escapeTelegramHtml(label)})`);
        i = EQ_REF_RE.lastIndex;
        continue;
      }
    }

    // Inline blank [[answer]] or inline choice [[opt1 | opt2]]
    if (ch === '[' && out[i + 1] === '[') {
      const closeDouble = findClosingDoubleBracket(out, i + 2);
      if (closeDouble > i + 2) {
        const rawInner = out.slice(i + 2, closeDouble);
        const trimmedInner = rawInner.trim();
        if (trimmedInner) {
          const choiceParts = splitInlineChoiceOptions(rawInner);
          if (choiceParts && choiceParts.length >= 2 && choiceParts.every((part) => Boolean(part))) {
            const order = computeDeterministicShuffle(choiceParts.length, trimmedInner);
            const renderedOptions = order.map((idx) => renderInlineMarkdown(choiceParts[idx], eqMap));
            scanned += hold(`[${renderedOptions.join(' | ')}]`);
          } else {
            scanned += hold('___');
          }
          i = closeDouble + 2;
          continue;
        }
      }
    }

    // Markdown link [label](url)
    if (ch === '[') {
      const closeBracket = out.indexOf(']', i + 1);
      if (closeBracket > i + 1 && out[closeBracket + 1] === '(') {
        let parenDepth = 1;
        let urlCursor = closeBracket + 2;
        while (urlCursor < out.length && parenDepth > 0) {
          if (out[urlCursor] === '(') parenDepth += 1;
          else if (out[urlCursor] === ')') parenDepth -= 1;
          else if (out[urlCursor] === '\n') break;
          urlCursor += 1;
        }
        if (parenDepth === 0) {
          const labelRaw = out.slice(i + 1, closeBracket);
          const urlRaw = out.slice(closeBracket + 2, urlCursor - 1);
          const renderedLabel = renderInlineMarkdown(labelRaw, eqMap);
          const safeUrl = isAllowedHref(urlRaw);
          if (safeUrl) {
            scanned += hold(`<a href="${escapeTelegramHtmlAttr(safeUrl)}">${renderedLabel}</a>`);
          } else {
            scanned += hold(renderedLabel);
          }
          i = urlCursor;
          continue;
        }
      }
    }

    scanned += ch;
    i += 1;
  }

  // Escape any remaining HTML special characters before applying bold/italic tags.
  out = escapeTelegramHtml(scanned);

  // Bold: **text** or __text__
  out = out.replace(/\*\*([^\n]+?)\*\*/g, (_m, inner: string) => `<b>${inner}</b>`);
  out = out.replace(/__([^\n]+?)__/g, (_m, inner: string) => `<b>${inner}</b>`);

  // Italic: *text* or _text_ (without corrupting multiplication spaces or snake_case)
  out = out.replace(/(?<!\*)\*(?!\s)([^\n*]+?)(?<!\s)\*(?!\*)/g, (_m, inner: string) => `<i>${inner}</i>`);
  out = out.replace(
    /(?<![\p{L}\p{N}_])_(?!\s)([^\n_]+?)(?<!\s)_(?![\p{L}\p{N}_])/gu,
    (_m, inner: string) => `<i>${inner}</i>`,
  );

  // Restore protected inline spans.
  for (let idx = 0; idx < placeholders.length; idx += 1) {
    out = out.split(`${SENTINEL_START}${idx}${SENTINEL_END}`).join(placeholders[idx]);
  }
  return out;
}

function splitMarkdownTableRow(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inCode = false;
  let inMath = false;
  let inDoubleBracket = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '\\' && i + 1 < line.length) {
      if (line[i + 1] === '|' && !inCode && !inMath && !inDoubleBracket) {
        current += '|';
        i += 1;
        continue;
      }
      current += ch + line[i + 1];
      i += 1;
      continue;
    }
    if (ch === '`' && !inMath) {
      inCode = !inCode;
      current += ch;
      continue;
    }
    if (ch === '$' && !inCode) {
      if (line[i + 1] === '$') {
        current += '$$';
        i += 1;
        continue;
      }
      inMath = !inMath;
      current += ch;
      continue;
    }
    if (!inCode && !inMath && !inDoubleBracket && ch === '[' && line[i + 1] === '[') {
      inDoubleBracket = true;
      current += '[[';
      i += 1;
      continue;
    }
    if (!inCode && !inMath && inDoubleBracket && ch === ']' && line[i + 1] === ']') {
      inDoubleBracket = false;
      current += ']]';
      i += 1;
      continue;
    }
    if (ch === '|' && !inCode && !inMath && !inDoubleBracket) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());

  if (cells.length > 0 && cells[0] === '') cells.shift();
  if (cells.length > 0 && cells[cells.length - 1] === '') cells.pop();
  return cells;
}

function isMarkdownTableSeparator(line: string): boolean {
  if (!line.includes('|') && !line.includes('-')) return false;
  const cells = splitMarkdownTableRow(line);
  if (cells.length === 0) return false;
  return cells.every((cell) => /^:?-{2,}:?$/.test(cell));
}

function renderDiagramPlaceholder(
  kind: 'plot' | 'geometry' | 'numberline' | 'chart',
  bodyLines: string[],
  diagramLink?: string,
): string {
  const label =
    kind === 'plot'
      ? 'График'
      : kind === 'geometry'
        ? 'Чертёж'
        : kind === 'numberline'
          ? 'Числовая прямая'
          : 'Диаграмма';
  let title = '';
  for (const rawLine of bodyLines) {
    const match = /^\s*title\s*:\s*(.+?)\s*$/i.exec(rawLine);
    if (match) {
      title = match[1].replace(/^["']|["']$/g, '').trim();
      break;
    }
  }
  const heading = title ? `${label}: ${title}` : label;
  const cleanLink = typeof diagramLink === 'string' ? diagramLink.trim() : '';
  const linkSuffix = cleanLink.startsWith('https://')
    ? ` — <a href="${escapeTelegramHtmlAttr(cleanLink)}">открыть на сайте</a>`
    : '';
  return `<blockquote><i>${escapeTelegramHtml(heading)}</i>${linkSuffix}</blockquote>`;
}

const INTERACTIVE_TG_LABELS: Record<InteractiveKind, string> = {
  check: 'Проверь себя',
  steps: 'Пошаговый разбор',
  explore: 'Исследуй модель',
  reactive: 'Модель',
  order: 'Собери по порядку',
  match: 'Сопоставь пары',
  'geometry-interactive': 'Интерактивное построение',
};

const INTERACTIVE_OPTION_LETTERS = ['А', 'Б', 'В', 'Г', 'Д', 'Е', 'Ж', 'З'] as const;

function renderInteractiveTelegramBlock(
  kind: InteractiveKind,
  source: string,
  diagramLink?: string,
  eqMap?: ReadonlyMap<string, number>,
): string {
  const label = INTERACTIVE_TG_LABELS[kind];
  const cleanLink = typeof diagramLink === 'string' ? diagramLink.trim() : '';
  const hasHttpsLink = cleanLink.startsWith('https://');
  const parsed = parseInteractiveBlock(kind, source);

  if (!parsed.ok) {
    const linkSuffix = hasHttpsLink
      ? ` — <a href="${escapeTelegramHtmlAttr(cleanLink)}">открыть на сайте</a>`
      : '';
    return `<blockquote><i>${escapeTelegramHtml(label)}</i>${linkSuffix}</blockquote>`;
  }

  const out: string[] = [];
  const headingSuffix = parsed.title
    ? `: ${parsed.kind === 'geometry-interactive'
      ? escapeTelegramHtml(parsed.title)
      : stripWrappingBold(renderInlineMarkdown(parsed.title))}`
    : '';
  out.push(`<b>${escapeTelegramHtml(label)}${headingSuffix}</b>`);

  if (parsed.kind === 'geometry-interactive') {
    if (parsed.prompt) out.push(escapeTelegramHtml(parsed.prompt));
  } else if (parsed.kind === 'check') {
    out.push(renderInlineMarkdown(parsed.prompt));
    if (parsed.type === 'choice' && parsed.options) {
      parsed.options.forEach((opt, idx) => {
        const key = INTERACTIVE_OPTION_LETTERS[idx] ?? String(idx + 1);
        out.push(`${key}) ${renderInlineMarkdown(opt)}`);
      });
    }
    if (parsed.hint) {
      out.push(`<i>Подсказка:</i> ${renderInlineMarkdown(parsed.hint)}`);
    }
  } else if (parsed.kind === 'steps') {
    if (parsed.prompt) {
      out.push(renderInlineMarkdown(parsed.prompt));
    }
    parsed.steps.forEach((step, idx) => {
      const stepHead = step.title
        ? `<b>Шаг ${idx + 1}. ${stripWrappingBold(renderInlineMarkdown(step.title))}</b>`
        : `<b>Шаг ${idx + 1}.</b>`;
      out.push(`${stepHead} ${renderInlineMarkdown(step.body)}`);
      if (step.check) {
        out.push(`<i>Проверка:</i> ${renderInlineMarkdown(step.check.prompt)}`);
        if (step.check.type === 'choice' && step.check.options) {
          step.check.options.forEach((opt, optIdx) => {
            const key = INTERACTIVE_OPTION_LETTERS[optIdx] ?? String(optIdx + 1);
            out.push(`  ${key}) ${renderInlineMarkdown(opt)}`);
          });
        }
      }
    });
  } else if (parsed.kind === 'explore') {
    if (parsed.prompt) {
      out.push(renderInlineMarkdown(parsed.prompt));
    }
    if (parsed.fns.length > 0) {
      const fnList = parsed.fns
        .map((fn) =>
          fn.label.includes('$')
            ? renderInlineMarkdown(fn.label)
            : `<code>${escapeTelegramHtml(latexToReadableUnicode(fn.label))}</code>`,
        )
        .join(', ');
      out.push(`Функции: ${fnList}`);
    }
    const sliderList = parsed.sliders
      .map((s) => `${escapeTelegramHtml(s.name)} ∈ [${s.min}; ${s.max}]`)
      .join(', ');
    out.push(`Параметры: ${sliderList}`);
    if (parsed.goal) {
      out.push(`<i>Задание:</i> ${renderInlineMarkdown(parsed.goal.prompt)}`);
    }
  } else if (parsed.kind === 'reactive') {
    if (parsed.prompt) {
      out.push(renderInlineMarkdown(parsed.prompt, eqMap));
    }
    const defaultValues = getDefaultSliderValues(parsed.sliders);
    const rendered = renderReactiveTemplate(parsed.parsedTemplate, defaultValues);
    if (rendered) {
      const renderedHtml = renderMarkdownBlocks(rendered.split('\n'), {}, true, eqMap);
      if (renderedHtml) out.push(renderedHtml);
    }
    const matchingCases = evaluateReactiveCases(parsed.cases, defaultValues);
    for (const match of matchingCases) {
      if (match.renderedText) {
        out.push(renderInlineMarkdown(match.renderedText, eqMap));
      }
    }
    const sliderList = parsed.sliders
      .map((s) => `${escapeTelegramHtml(s.name)} ∈ [${s.min}; ${s.max}]`)
      .join(', ');
    out.push(`Параметры: ${sliderList}`);
    if (parsed.goal) {
      out.push(`<i>Задание:</i> ${renderInlineMarkdown(parsed.goal.prompt, eqMap)}`);
    }
  } else if (parsed.kind === 'order') {
    out.push(renderInlineMarkdown(parsed.prompt));
    const order = computeDeterministicShuffle(parsed.items.length, `${parsed.prompt}\n${source}`);
    for (const origIdx of order) {
      out.push(`• ${renderInlineMarkdown(parsed.items[origIdx])}`);
    }
    if (parsed.hint) {
      out.push(`<i>Подсказка:</i> ${renderInlineMarkdown(parsed.hint)}`);
    }
  } else if (parsed.kind === 'match') {
    out.push(renderInlineMarkdown(parsed.prompt));
    parsed.pairs.forEach((pair, idx) => {
      out.push(`${idx + 1}. ${renderInlineMarkdown(pair.left)}`);
    });
    const rightOrder = computeDeterministicShuffle(
      parsed.pairs.length,
      `${parsed.prompt}\n${source}`,
    );
    out.push('<i>Варианты соответствия:</i>');
    rightOrder.forEach((origIdx, idx) => {
      const key = INTERACTIVE_OPTION_LETTERS[idx] ?? String(idx + 1);
      out.push(`${key}) ${renderInlineMarkdown(parsed.pairs[origIdx].right)}`);
    });
    if (parsed.hint) {
      out.push(`<i>Подсказка:</i> ${renderInlineMarkdown(parsed.hint)}`);
    }
  }

  if (hasHttpsLink) {
    out.push(
      `<i>Интерактивная версия: <a href="${escapeTelegramHtmlAttr(cleanLink)}">открыть на сайте</a></i>`,
    );
  }

  return `<blockquote>${out.join('\n')}</blockquote>`;
}

function stripWrappingBold(html: string): string {
  return html.replace(/<\/?b>/g, '');
}

function renderMarkdownBlocks(
  lines: string[],
  options: RenderTelegramMarkdownOptions,
  inBlockquote = false,
  eqMap?: ReadonlyMap<string, number>,
): string {
  const blocks: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code / plot / geometry blocks
    const fenceMatch = /^```\s*([^\s`]*)\s*$/.exec(trimmed);
    if (fenceMatch) {
      const lang = (fenceMatch[1] || '').toLowerCase();
      const bodyLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
        bodyLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;

      if (lang === 'plot' || lang === 'geometry' || lang === 'numberline' || lang === 'chart') {
        const placeholder = renderDiagramPlaceholder(lang, bodyLines, options.diagramLink);
        blocks.push(
          inBlockquote ? placeholder.replace(/^<blockquote[^>]*>|<\/blockquote>$/g, '') : placeholder,
        );
      } else if (isInteractiveKind(lang)) {
        const rendered = renderInteractiveTelegramBlock(
          lang,
          bodyLines.join('\n'),
          options.diagramLink,
          eqMap,
        );
        blocks.push(
          inBlockquote ? rendered.replace(/^<blockquote[^>]*>|<\/blockquote>$/g, '') : rendered,
        );
      } else {
        blocks.push(`<pre>${escapeTelegramHtml(bodyLines.join('\n'))}</pre>`);
      }
      continue;
    }

    // Display math $$...$$ (single-line or multi-line, optional {#eq:label} / {#eq-label})
    if (trimmed.startsWith('$$')) {
      const rest = trimmed.slice(2);
      const singleLabelMatch = EQ_LABEL_SUFFIX_RE.exec(rest);
      const restWithoutLabel = singleLabelMatch
        ? rest.slice(0, singleLabelMatch.index).trimEnd()
        : rest;
      if (restWithoutLabel.length > 2 && restWithoutLabel.endsWith('$$')) {
        const inner = restWithoutLabel.slice(0, -2);
        const readable = latexToReadableUnicode(inner);
        const eqNum = singleLabelMatch?.[1] ? eqMap?.get(singleLabelMatch[1]) : undefined;
        const eqSuffix = eqNum !== undefined ? ` (${eqNum})` : '';
        blocks.push(`<code>${escapeTelegramHtml(readable)}</code>${eqSuffix}`);
        i += 1;
        continue;
      }
      const mathLines: string[] = [];
      const firstRest = rest.trim();
      if (firstRest) mathLines.push(firstRest);
      let multiLabel: string | undefined;
      i += 1;
      while (i < lines.length) {
        const curTrimmed = lines[i].trim();
        const closeLabelMatch = EQ_LABEL_SUFFIX_RE.exec(curTrimmed);
        const curWithoutLabel = closeLabelMatch
          ? curTrimmed.slice(0, closeLabelMatch.index).trimEnd()
          : curTrimmed;
        if (curWithoutLabel.endsWith('$$')) {
          const beforeClose = curWithoutLabel.slice(0, -2).trim();
          if (beforeClose) mathLines.push(beforeClose);
          multiLabel = closeLabelMatch?.[1];
          i += 1;
          break;
        }
        mathLines.push(lines[i]);
        i += 1;
      }
      const readable = latexToReadableUnicode(mathLines.join('\n'));
      const eqNum = multiLabel ? eqMap?.get(multiLabel) : undefined;
      const eqSuffix = eqNum !== undefined ? ` (${eqNum})` : '';
      blocks.push(`<code>${escapeTelegramHtml(readable)}</code>${eqSuffix}`);
      continue;
    }

    // Headings (# / ## / ###)
    const headingMatch = /^#{1,6}\s+(.+?)\s*#*$/.exec(trimmed);
    if (headingMatch) {
      const titleHtml = stripWrappingBold(renderInlineMarkdown(headingMatch[1], eqMap));
      blocks.push(`\n<b>${titleHtml}</b>\n`);
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push('———');
      i += 1;
      continue;
    }

    // Blockquotes (> ...) including Obsidian-style callouts [!proof]- / [!solution]+ etc.
    if (!inBlockquote && /^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(lines[i].trimStart().replace(/^>\s?/, ''));
        i += 1;
      }
      const tagMatch = quoteLines.length > 0 ? CALLOUT_TAG_RE.exec(quoteLines[0].trim()) : null;
      if (tagMatch) {
        const tag = tagMatch[1].toLowerCase();
        const foldMarker = tagMatch[2];
        const customTitle = tagMatch[3]?.trim();
        quoteLines.shift();
        const headerHtml = customTitle
          ? `<b>${stripWrappingBold(renderInlineMarkdown(customTitle, eqMap))}</b>`
          : `<b>${escapeTelegramHtml(DEFAULT_CALLOUT_LABELS[tag] ?? 'Заметка.')}</b>`;
        const bodyHtml = renderMarkdownBlocks(quoteLines, options, true, eqMap);
        const innerHtml = bodyHtml ? `${headerHtml}\n${bodyHtml}` : headerHtml;
        const rawBody = quoteLines.join('\n').trim();
        const isCollapsible =
          foldMarker === '-' ||
          (foldMarker !== '+' &&
            Boolean(options.collapsibleExamples) &&
            tag === 'example' &&
            rawBody.length > 280);
        const openTag = isCollapsible ? '<blockquote expandable>' : '<blockquote>';
        blocks.push(`${openTag}${innerHtml}</blockquote>`);
        continue;
      }
      const rawQuote = quoteLines.join('\n').trim();
      const innerHtml = renderMarkdownBlocks(quoteLines, options, true, eqMap);
      const isCollapsible =
        Boolean(options.collapsibleExamples) &&
        rawQuote.startsWith('**Пример.**') &&
        rawQuote.length > 280;
      const openTag = isCollapsible ? '<blockquote expandable>' : '<blockquote>';
      blocks.push(`${openTag}${innerHtml}</blockquote>`);
      continue;
    }

    // Markdown table (header + separator + body rows)
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      isMarkdownTableSeparator(lines[i + 1].trim())
    ) {
      const headers = splitMarkdownTableRow(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes('|')) {
        const rowLine = lines[i].trim();
        if (!rowLine || isMarkdownTableSeparator(rowLine)) break;
        rows.push(splitMarkdownTableRow(rowLine));
        i += 1;
      }
      const outLines: string[] = [];
      if (headers.length > 0) {
        outLines.push(
          `<b>${headers.map((h) => stripWrappingBold(renderInlineMarkdown(h, eqMap))).join(' — ')}</b>`,
        );
      }
      for (const row of rows) {
        const renderedCells = row.map((cell) => renderInlineMarkdown(cell, eqMap));
        outLines.push(`• ${renderedCells.join(' — ')}`);
      }
      blocks.push(outLines.join('\n'));
      continue;
    }

    // Lists (unordered & ordered)
    if (/^(\s*)[-*]\s+/.test(line) || /^(\s*)\d+\.\s+/.test(line)) {
      const listLines: string[] = [];
      while (i < lines.length) {
        const cur = lines[i];
        const ulMatch = /^(\s*)[-*]\s+(.+)$/.exec(cur);
        if (ulMatch) {
          const indent = ulMatch[1].length >= 2 ? '  ' : '';
          listLines.push(`${indent}• ${renderInlineMarkdown(ulMatch[2], eqMap)}`);
          i += 1;
          continue;
        }
        const olMatch = /^(\s*)(\d+)\.\s+(.+)$/.exec(cur);
        if (olMatch) {
          const indent = olMatch[1].length >= 2 ? '  ' : '';
          listLines.push(`${indent}${olMatch[2]}. ${renderInlineMarkdown(olMatch[3], eqMap)}`);
          i += 1;
          continue;
        }
        break;
      }
      blocks.push(listLines.join('\n'));
      continue;
    }

    // Standard paragraph lines until next blank line or special block starter
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i];
      const curTrim = cur.trim();
      if (!curTrim) break;
      if (
        /^```/.test(curTrim) ||
        curTrim.startsWith('$$') ||
        /^#{1,6}\s+/.test(curTrim) ||
        (!inBlockquote && /^>\s?/.test(curTrim)) ||
        /^(?:-{3,}|\*{3,}|_{3,})$/.test(curTrim) ||
        /^(\s*)[-*]\s+/.test(cur) ||
        /^(\s*)\d+\.\s+/.test(cur) ||
        (curTrim.includes('|') &&
          i + 1 < lines.length &&
          isMarkdownTableSeparator(lines[i + 1].trim()))
      ) {
        break;
      }
      paraLines.push(renderInlineMarkdown(cur, eqMap));
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push(paraLines.join('\n'));
    }
  }

  return blocks
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Converts AnyMath Markdown + LaTeX into safe Telegram Bot API HTML.
 */
export function renderMarkdownToTelegramHtml(
  markdown: string,
  options: RenderTelegramMarkdownOptions = {},
): string {
  const normalized = String(markdown ?? '').replace(/\r\n?/g, '\n');
  if (!normalized.trim()) return '';
  const lines = normalized.split('\n');
  const eqMap = collectEquationNumbers(lines);
  return renderMarkdownBlocks(lines, options, false, eqMap);
}

interface OpenTagInfo {
  name: string;
  openTag: string;
}

function parseTagToken(rawTag: string): { isClose: boolean; name: string } | null {
  const match = /^<\s*(\/?)\s*([a-zA-Z]+)(?:\s[^>]*)?>$/.exec(rawTag);
  if (!match) return null;
  const name = match[2].toLowerCase();
  if (!TELEGRAM_TAGS.has(name)) return null;
  return {
    isClose: match[1] === '/',
    name,
  };
}

function closingSuffixForStack(stack: OpenTagInfo[]): string {
  let suffix = '';
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    suffix += `</${stack[i].name}>`;
  }
  return suffix;
}

function openingPrefixForStack(stack: OpenTagInfo[]): string {
  return stack.map((item) => item.openTag).join('');
}

function cloneStack(stack: OpenTagInfo[]): OpenTagInfo[] {
  return stack.map((item) => ({ ...item }));
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * Splits Telegram HTML into pages <= `maxChars` without breaking tags, entities, or surrogate pairs,
 * automatically closing and reopening any open formatting tags across page boundaries.
 */
export function paginateTelegramHtml(html: string, maxChars = 3500): string[] {
  const input = String(html ?? '');
  if (!input.trim()) return [];
  const limit = Math.max(32, Math.trunc(maxChars));
  if (input.length <= limit) return [input];

  const pages: string[] = [];
  let remaining = input;
  let minPrefixGuard = 0;

  while (remaining.length > 0) {
    if (remaining.length <= limit) {
      pages.push(remaining);
      break;
    }

    const stack: OpenTagInfo[] = [];
    let lastDoubleNewline: { pos: number; stack: OpenTagInfo[] } | null = null;
    let lastSingleNewline: { pos: number; stack: OpenTagInfo[] } | null = null;
    let lastSpace: { pos: number; stack: OpenTagInfo[] } | null = null;
    let lastSafeChar: { pos: number; stack: OpenTagInfo[] } | null = null;

    let i = 0;
    const scanMax = Math.min(remaining.length, limit);
    while (i < scanMax) {
      const ch = remaining[i];

      // Handle HTML tag <...> atomically so we never split inside a tag.
      if (ch === '<') {
        const closeGt = remaining.indexOf('>', i + 1);
        if (closeGt !== -1) {
          const rawTag = remaining.slice(i, closeGt + 1);
          const parsed = parseTagToken(rawTag);
          if (parsed) {
            if (parsed.isClose) {
              for (let s = stack.length - 1; s >= 0; s -= 1) {
                if (stack[s].name === parsed.name) {
                  stack.splice(s, 1);
                  break;
                }
              }
            } else {
              stack.push({ name: parsed.name, openTag: rawTag });
            }
          }
          const nextIdx = closeGt + 1;
          const closingLen = closingSuffixForStack(stack).length;
          if (nextIdx <= limit && nextIdx + closingLen <= limit && nextIdx > minPrefixGuard) {
            lastSafeChar = { pos: nextIdx, stack: cloneStack(stack) };
          }
          i = nextIdx;
          continue;
        }
      }

      // Handle HTML entity &...; atomically so we never split inside an entity.
      if (ch === '&') {
        const entityMatch = /^&(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]{1,10});/.exec(
          remaining.slice(i, i + 16),
        );
        if (entityMatch) {
          const nextIdx = i + entityMatch[0].length;
          const closingLen = closingSuffixForStack(stack).length;
          if (nextIdx <= limit && nextIdx + closingLen <= limit && nextIdx > minPrefixGuard) {
            lastSafeChar = { pos: nextIdx, stack: cloneStack(stack) };
          }
          i = nextIdx;
          continue;
        }
      }

      // Advance past one character (or full surrogate pair).
      const charCode = remaining.charCodeAt(i);
      const step =
        isHighSurrogate(charCode) &&
        i + 1 < remaining.length &&
        isLowSurrogate(remaining.charCodeAt(i + 1))
          ? 2
          : 1;
      const nextIdx = i + step;
      const closingLen = closingSuffixForStack(stack).length;

      if (nextIdx + closingLen <= limit && i >= minPrefixGuard) {
        if (ch === '\n' && remaining[i + 1] === '\n') {
          lastDoubleNewline = { pos: i, stack: cloneStack(stack) };
        }
        if (ch === '\n') {
          lastSingleNewline = { pos: i, stack: cloneStack(stack) };
        }
        if (ch === ' ') {
          lastSpace = { pos: i, stack: cloneStack(stack) };
        }
        if (nextIdx > minPrefixGuard) {
          lastSafeChar = { pos: nextIdx, stack: cloneStack(stack) };
        }
      }

      i = nextIdx;
    }

    const chosen =
      (lastDoubleNewline && lastDoubleNewline.pos > minPrefixGuard ? lastDoubleNewline : null) ||
      (lastSingleNewline && lastSingleNewline.pos > minPrefixGuard ? lastSingleNewline : null) ||
      (lastSpace && lastSpace.pos > minPrefixGuard ? lastSpace : null) ||
      lastSafeChar;

    let cutPos: number;
    let cutStack: OpenTagInfo[];
    if (chosen && chosen.pos > 0) {
      cutPos = chosen.pos;
      cutStack = chosen.stack;
    } else {
      // Defensive fallback if opening tags leave almost no room inside a tiny limit.
      cutPos = Math.min(remaining.length, Math.max(1, limit - closingSuffixForStack(stack).length));
      cutStack = cloneStack(stack);
    }

    let skipAfter = cutPos;
    if (remaining[cutPos] === '\n') {
      while (skipAfter < remaining.length && remaining[skipAfter] === '\n') {
        skipAfter += 1;
      }
    } else if (remaining[cutPos] === ' ') {
      while (skipAfter < remaining.length && remaining[skipAfter] === ' ') {
        skipAfter += 1;
      }
    }

    const bodySlice = remaining.slice(0, cutPos).replace(/[ \n]+$/g, '');
    const pageText = `${bodySlice}${closingSuffixForStack(cutStack)}`;
    if (pageText.trim()) {
      pages.push(pageText);
    }

    const rest = remaining.slice(skipAfter);
    if (!rest.trim()) break;

    const reopenPrefix = openingPrefixForStack(cutStack);
    minPrefixGuard = reopenPrefix.length < limit - 8 ? reopenPrefix.length : 0;
    const nextRemaining = `${reopenPrefix}${rest}`;
    if (nextRemaining.length >= remaining.length && skipAfter === 0) {
      // Prevent infinite loop under pathological maxChars values.
      break;
    }
    remaining = nextRemaining;
  }

  return pages;
}

/**
 * Safely truncates Telegram HTML to `<= maxChars` while preserving valid balanced tags.
 */
export function truncateTelegramHtml(html: string, maxChars = 4000): string {
  const input = String(html ?? '');
  if (!input || input.length <= maxChars) return input;
  const limit = Math.max(32, Math.trunc(maxChars));
  const pages = paginateTelegramHtml(input, Math.max(32, limit - 1));
  if (pages.length === 0) return '';
  const first = pages[0];
  if (first.length < limit) {
    const closeMatch = /((?:<\/[a-zA-Z]+>)+)$/.exec(first);
    if (closeMatch) {
      const idx = closeMatch.index;
      return `${first.slice(0, idx).trimEnd()}…${closeMatch[1]}`;
    }
    return `${first.trimEnd()}…`;
  }
  return first.slice(0, limit);
}
