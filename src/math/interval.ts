/**
 * Zero-dependency real interval & finite-union parser, canonicalizer,
 * equivalence checker, and LaTeX formatter.
 * NEVER uses `eval` or `new Function`.
 */

import { evaluateExpression, parseExpression } from './expression.ts';

export interface IntervalSegment {
  left: number;
  leftClosed: boolean;
  right: number;
  rightClosed: boolean;
}

export interface IntervalSet {
  intervals: IntervalSegment[];
}

export type ParseIntervalResult =
  | { ok: true; intervals: IntervalSegment[]; error: null }
  | { ok: false; intervals: []; error: string };

const MAX_INTERVAL_INPUT_LEN = 500;
const MAX_SEGMENTS = 32;
const MERGE_EPS = 1e-9;
const EQUIVALENCE_TOLERANCE = 1e-7;

function fail(error: string): ParseIntervalResult {
  return { ok: false, intervals: [], error };
}

function normalizeZero(n: number): number {
  return Object.is(n, -0) || Math.abs(n) <= 1e-15 ? 0 : n;
}

function endpointsClose(a: number, b: number, tol = EQUIVALENCE_TOLERANCE): boolean {
  if (a === b) return true; // handles -Infinity === -Infinity and +Infinity === +Infinity
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  const scale = Math.max(1, Math.abs(a), Math.abs(b));
  return Math.abs(a - b) <= tol * scale;
}

function preprocessIntervalInput(raw: string): string {
  let s = raw.trim();
  if (s.startsWith('$$') && s.endsWith('$$') && s.length > 4) {
    s = s.slice(2, -2).trim();
  } else if (s.startsWith('$') && s.endsWith('$') && s.length > 2) {
    s = s.slice(1, -1).trim();
  }

  // Normalize Unicode dashes/minuses and LaTeX sizing / spacing commands
  s = s
    .replace(/[−–—]/g, '-')
    .replace(/\\(?:left|right)\s*([()[\]])/g, '$1')
    .replace(/\\(?:left|right)\s*(\\[{}])/g, '$1')
    .replace(/\\(?:left|right)\s*\./g, '')
    .replace(/\\(?:quad|qquad|displaystyle)\b/g, ' ')
    .replace(/\\[,;:! ]/g, ' ');

  return s.trim();
}

function parseInfinity(raw: string): number | null {
  const s = raw.trim().replace(/\s+/g, '');
  if (/^-(?:\\infty|inf|∞)$/i.test(s)) return -Infinity;
  if (/^\+?(?:\\infty|inf|∞)$/i.test(s)) return Infinity;
  return null;
}

function parseFiniteEndpoint(raw: string): { ok: true; value: number } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'Укажите границу числового промежутка' };
  }
  const parsed = parseExpression(trimmed);
  if (!parsed.ok) {
    return { ok: false, error: `Некорректная граница промежутка: ${parsed.error}` };
  }
  if (parsed.variables.length > 0) {
    return { ok: false, error: 'Границы промежутка должны быть числами без переменных' };
  }
  const val = evaluateExpression(parsed.ast);
  if (!Number.isFinite(val)) {
    return { ok: false, error: 'Граница промежутка не вычисляется в конечное число' };
  }
  return { ok: true, value: normalizeZero(val) };
}

function splitTopLevel(content: string, delimiter: ';' | ','): string[] {
  const parts: string[] = [];
  let start = 0;
  let parenDepth = 0;
  let braceDepth = 0;
  let bracketDepth = 0;

  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i];
    if (ch === '\\' && i + 1 < content.length) {
      i += 1;
      continue;
    }
    if (ch === '(') parenDepth += 1;
    else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
    else if (ch === '{') braceDepth += 1;
    else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
    else if (ch === '[') bracketDepth += 1;
    else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
    else if (ch === delimiter && parenDepth === 0 && braceDepth === 0 && bracketDepth === 0) {
      parts.push(content.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(content.slice(start));
  return parts;
}

function parseIntervalBody(
  body: string,
  leftClosed: boolean,
  rightClosed: boolean,
): { ok: true; segment: IntervalSegment } | { ok: false; error: string } {
  const bySemi = splitTopLevel(body, ';');
  let parts: string[];
  if (bySemi.length === 2) {
    parts = bySemi;
  } else if (bySemi.length > 2) {
    return { ok: false, error: 'В интервале должно быть ровно две границы' };
  } else {
    const byComma = splitTopLevel(body, ',');
    if (byComma.length !== 2) {
      return { ok: false, error: 'Разделите границы интервала точкой с запятой или запятой' };
    }
    parts = byComma;
  }

  const leftRaw = parts[0].trim();
  const rightRaw = parts[1].trim();
  if (!leftRaw || !rightRaw) {
    return { ok: false, error: 'Укажите обе границы интервала' };
  }

  const leftInf = parseInfinity(leftRaw);
  let left: number;
  if (leftInf !== null) {
    if (leftInf !== -Infinity) {
      return { ok: false, error: 'Левая граница интервала не может быть равна плюс бесконечности' };
    }
    if (leftClosed) {
      return { ok: false, error: 'Бесконечная граница должна записываться с круглой скобкой' };
    }
    left = -Infinity;
  } else {
    const parsedLeft = parseFiniteEndpoint(leftRaw);
    if (!parsedLeft.ok) return parsedLeft;
    left = parsedLeft.value;
  }

  const rightInf = parseInfinity(rightRaw);
  let right: number;
  if (rightInf !== null) {
    if (rightInf !== Infinity) {
      return { ok: false, error: 'Правая граница интервала не может быть равна минус бесконечности' };
    }
    if (rightClosed) {
      return { ok: false, error: 'Бесконечная граница должна записываться с круглой скобкой' };
    }
    right = Infinity;
  } else {
    const parsedRight = parseFiniteEndpoint(rightRaw);
    if (!parsedRight.ok) return parsedRight;
    right = parsedRight.value;
  }

  if (Number.isFinite(left) && Number.isFinite(right)) {
    if (left > right + MERGE_EPS) {
      return { ok: false, error: 'Левая граница интервала не может быть больше правой' };
    }
    if (Math.abs(left - right) <= MERGE_EPS) {
      if (!leftClosed || !rightClosed) {
        return { ok: false, error: 'Интервал с совпадающими границами должен быть замкнут с обеих сторон' };
      }
      return {
        ok: true,
        segment: { left, leftClosed: true, right: left, rightClosed: true },
      };
    }
  }

  return {
    ok: true,
    segment: { left, leftClosed, right, rightClosed },
  };
}

function parseBraceSetBody(
  body: string,
): { ok: true; segments: IntervalSegment[] } | { ok: false; error: string } {
  const trimmed = body.trim();
  if (!trimmed) {
    return { ok: true, segments: [] };
  }

  let items: string[];
  const bySemi = splitTopLevel(trimmed, ';');
  if (bySemi.length > 1) {
    items = bySemi;
  } else if (/^[+-]?\d+,\d+$/.test(trimmed)) {
    // Single Russian decimal like {0,5} or {-1,25}
    items = [trimmed];
  } else {
    const byComma = splitTopLevel(trimmed, ',');
    items = byComma.length > 1 ? byComma : [trimmed];
  }

  const segments: IntervalSegment[] = [];
  for (const rawItem of items) {
    const parsed = parseFiniteEndpoint(rawItem);
    if (!parsed.ok) return parsed;
    segments.push({
      left: parsed.value,
      leftClosed: true,
      right: parsed.value,
      rightClosed: true,
    });
  }
  return { ok: true, segments };
}

function canonicalizeSegments(rawSegments: readonly IntervalSegment[]): IntervalSegment[] {
  if (rawSegments.length === 0) return [];

  const sorted = [...rawSegments].sort((a, b) => {
    if (a.left !== b.left) {
      if (!endpointsClose(a.left, b.left, MERGE_EPS)) {
        return a.left < b.left ? -1 : 1;
      }
    }
    if (a.leftClosed !== b.leftClosed) {
      return a.leftClosed ? -1 : 1;
    }
    if (a.right !== b.right) {
      if (!endpointsClose(a.right, b.right, MERGE_EPS)) {
        return a.right < b.right ? -1 : 1;
      }
    }
    if (a.rightClosed !== b.rightClosed) {
      return a.rightClosed ? 1 : -1;
    }
    return 0;
  });

  const merged: IntervalSegment[] = [{ ...sorted[0] }];
  for (let i = 1; i < sorted.length; i += 1) {
    const cur = merged[merged.length - 1];
    const next = sorted[i];

    const touching =
      Number.isFinite(cur.right) &&
      Number.isFinite(next.left) &&
      endpointsClose(next.left, cur.right, MERGE_EPS);
    const overlapping =
      cur.right === Infinity ||
      (Number.isFinite(cur.right) && Number.isFinite(next.left) && next.left < cur.right && !touching);

    if (overlapping || (touching && (cur.rightClosed || next.leftClosed))) {
      if (next.right === Infinity) {
        cur.right = Infinity;
        cur.rightClosed = false;
      } else if (cur.right !== Infinity) {
        if (endpointsClose(next.right, cur.right, MERGE_EPS)) {
          cur.rightClosed = cur.rightClosed || next.rightClosed;
        } else if (next.right > cur.right) {
          cur.right = next.right;
          cur.rightClosed = next.rightClosed;
        }
      }
    } else {
      merged.push({ ...next });
    }
  }

  return merged;
}

/**
 * Parses a real interval, singleton/finite set, empty set, R, or finite union of intervals.
 * Canonicalizes by sorting and merging overlapping or touching intervals.
 */
export function parseIntervalSet(input: string): ParseIntervalResult {
  if (typeof input !== 'string') {
    return fail('Введите числовой промежуток');
  }
  if (input.length > MAX_INTERVAL_INPUT_LEN) {
    return fail('Запись промежутка слишком длинная');
  }

  const s = preprocessIntervalInput(input);
  if (!s) {
    return fail('Введите числовой промежуток');
  }

  const segments: IntervalSegment[] = [];
  let i = 0;
  const len = s.length;

  const skipSpaces = () => {
    while (i < len && /\s/.test(s[i])) i += 1;
  };

  let expectSegment = true;
  let segmentParts = 0;

  while (i < len) {
    skipSpaces();
    if (i >= len) break;

    if (!expectSegment) {
      // Must consume a union operator between segments
      const rest = s.slice(i);
      const unionLatex = /^\\(?:cup|bigcup)\b/.exec(rest);
      if (unionLatex) {
        i += unionLatex[0].length;
        expectSegment = true;
        continue;
      }
      if (s[i] === '∪' || s[i] === '⋃') {
        i += 1;
        expectSegment = true;
        continue;
      }
      if ((s[i] === 'U' || s[i] === 'u') && (i + 1 >= len || !/[A-Za-z0-9]/.test(s[i + 1]))) {
        i += 1;
        expectSegment = true;
        continue;
      }
      return fail('Между промежутками укажите знак объединения');
    }

    segmentParts += 1;
    if (segmentParts > MAX_SEGMENTS) {
      return fail('Слишком много промежутков в объединении');
    }

    const rest = s.slice(i);

    // 1. Empty set forms: \emptyset, \varnothing, ∅, нет решений, пустое множество, \text{нет решений}
    const emptyTextLatex = /^\\text\s*\{\s*(?:нет\s+решений|пустое\s+множество)\s*\}/i.exec(rest);
    if (emptyTextLatex) {
      i += emptyTextLatex[0].length;
      expectSegment = false;
      continue;
    }
    const emptyLatex = /^\\(?:emptyset|varnothing)\b/.exec(rest);
    if (emptyLatex) {
      i += emptyLatex[0].length;
      expectSegment = false;
      continue;
    }
    if (s[i] === '∅') {
      i += 1;
      expectSegment = false;
      continue;
    }
    const emptyRu = /^(?:нет\s+решений|пустое\s+множество)(?=$|[\s∪⋃\\]|U\b|u\b)/i.exec(rest);
    if (emptyRu) {
      i += emptyRu[0].length;
      expectSegment = false;
      continue;
    }

    // 2. All reals forms: \mathbb{R}, \mathbb R, \R, ℝ, standalone R
    const realsLatex = /^\\mathbb\s*\{\s*R\s*\}|^\\mathbb\s+R(?![A-Za-z0-9])|^\\R(?![A-Za-z0-9])/.exec(rest);
    if (realsLatex) {
      segments.push({ left: -Infinity, leftClosed: false, right: Infinity, rightClosed: false });
      i += realsLatex[0].length;
      expectSegment = false;
      continue;
    }
    if (s[i] === 'ℝ' || (s[i] === 'R' && (i + 1 >= len || !/[A-Za-z0-9]/.test(s[i + 1])))) {
      segments.push({ left: -Infinity, leftClosed: false, right: Infinity, rightClosed: false });
      i += 1;
      expectSegment = false;
      continue;
    }

    // 3. Escaped brace set: \{ ... \}
    if (s[i] === '\\' && s[i + 1] === '{') {
      let j = i + 2;
      let innerBraceDepth = 0;
      let foundClose = false;
      while (j < len) {
        if (s[j] === '\\' && s[j + 1] === '}' && innerBraceDepth === 0) {
          foundClose = true;
          break;
        }
        if (s[j] === '\\' && j + 1 < len) {
          j += 2;
          continue;
        }
        if (s[j] === '{') innerBraceDepth += 1;
        else if (s[j] === '}') innerBraceDepth = Math.max(0, innerBraceDepth - 1);
        j += 1;
      }
      if (!foundClose) {
        return fail('Не закрыта фигурная скобка множества');
      }
      const parsedSet = parseBraceSetBody(s.slice(i + 2, j));
      if (!parsedSet.ok) return fail(parsedSet.error);
      segments.push(...parsedSet.segments);
      i = j + 2;
      expectSegment = false;
      continue;
    }

    // 4. Plain brace set: { ... }
    if (s[i] === '{') {
      let j = i + 1;
      let depth = 1;
      while (j < len && depth > 0) {
        if (s[j] === '\\' && j + 1 < len) {
          j += 2;
          continue;
        }
        if (s[j] === '{') depth += 1;
        else if (s[j] === '}') depth -= 1;
        j += 1;
      }
      if (depth !== 0) {
        return fail('Не закрыта фигурная скобка множества');
      }
      const parsedSet = parseBraceSetBody(s.slice(i + 1, j - 1));
      if (!parsedSet.ok) return fail(parsedSet.error);
      segments.push(...parsedSet.segments);
      i = j;
      expectSegment = false;
      continue;
    }

    // 5. Interval: (a; b), [a; b], (a; b], [a; b)
    if (s[i] === '(' || s[i] === '[') {
      const leftClosed = s[i] === '[';
      let j = i + 1;
      let parenDepth = 0;
      let braceDepth = 0;
      let bracketDepth = 0;
      let rightClosed: boolean | null = null;

      while (j < len) {
        const ch = s[j];
        if (ch === '\\' && j + 1 < len) {
          // Track optional `[n]` argument on `\sqrt[n]{...}` so `]` does not close the interval
          if (s.startsWith('\\sqrt', j)) {
            let k = j + 5;
            while (k < len && /\s/.test(s[k])) k += 1;
            if (s[k] === '[') {
              bracketDepth += 1;
              j = k + 1;
              continue;
            }
          }
          j += 2;
          continue;
        }
        if (ch === '{') {
          braceDepth += 1;
          j += 1;
          continue;
        }
        if (ch === '}') {
          if (braceDepth === 0) return fail('Несогласованные скобки в записи промежутка');
          braceDepth -= 1;
          j += 1;
          continue;
        }
        if (ch === '(') {
          parenDepth += 1;
          j += 1;
          continue;
        }
        if (ch === ')') {
          if (parenDepth === 0 && braceDepth === 0 && bracketDepth === 0) {
            rightClosed = false;
            break;
          }
          if (parenDepth === 0) return fail('Несогласованные скобки в записи промежутка');
          parenDepth -= 1;
          j += 1;
          continue;
        }
        if (ch === '[') {
          bracketDepth += 1;
          j += 1;
          continue;
        }
        if (ch === ']') {
          if (parenDepth === 0 && braceDepth === 0 && bracketDepth === 0) {
            rightClosed = true;
            break;
          }
          if (bracketDepth === 0) return fail('Несогласованные скобки в записи промежутка');
          bracketDepth -= 1;
          j += 1;
          continue;
        }
        j += 1;
      }

      if (rightClosed === null) {
        return fail('Не закрыта скобка промежутка');
      }

      const parsedSeg = parseIntervalBody(s.slice(i + 1, j), leftClosed, rightClosed);
      if (!parsedSeg.ok) return fail(parsedSeg.error);
      segments.push(parsedSeg.segment);
      i = j + 1;
      expectSegment = false;
      continue;
    }

    return fail('Проверьте запись числового промежутка');
  }

  if (expectSegment) {
    return fail('Укажите промежуток после знака объединения');
  }

  if (segments.length > MAX_SEGMENTS) {
    return fail('Слишком много промежутков в объединении');
  }

  return { ok: true, intervals: canonicalizeSegments(segments), error: null };
}

/**
 * Checks whether two interval-set strings represent the exact same subset of R.
 * Never throws; returns `false` on syntax error.
 */
export function intervalsEquivalent(a: string, b: string): boolean {
  const pa = parseIntervalSet(a);
  if (!pa.ok) return false;
  const pb = parseIntervalSet(b);
  if (!pb.ok) return false;

  if (pa.intervals.length !== pb.intervals.length) return false;
  for (let i = 0; i < pa.intervals.length; i += 1) {
    const sa = pa.intervals[i];
    const sb = pb.intervals[i];
    if (sa.leftClosed !== sb.leftClosed || sa.rightClosed !== sb.rightClosed) {
      return false;
    }
    if (!endpointsClose(sa.left, sb.left) || !endpointsClose(sa.right, sb.right)) {
      return false;
    }
  }
  return true;
}

function formatEndpointLatex(value: number): string {
  if (value === -Infinity) return '-\\infty';
  if (value === Infinity) return '+\\infty';
  const clean = normalizeZero(value);
  if (Math.abs(clean - Math.round(clean)) <= 1e-9) {
    return String(Math.round(clean));
  }
  return String(Number(clean.toFixed(6)));
}

function isIntervalSegmentArray(
  value: IntervalSet | ParseIntervalResult | readonly IntervalSegment[],
): value is readonly IntervalSegment[] {
  return Array.isArray(value);
}

/**
 * Formats a parsed interval set into canonical LaTeX suitable for KaTeX.
 */
export function formatIntervalLatex(
  parsed: IntervalSet | ParseIntervalResult | readonly IntervalSegment[],
): string {
  const intervals: readonly IntervalSegment[] = isIntervalSegmentArray(parsed)
    ? parsed
    : 'ok' in parsed
      ? parsed.ok
        ? parsed.intervals
        : []
      : parsed.intervals;

  if (intervals.length === 0) {
    return '\\emptyset';
  }

  return intervals
    .map((seg) => {
      if (
        Number.isFinite(seg.left) &&
        Number.isFinite(seg.right) &&
        seg.leftClosed &&
        seg.rightClosed &&
        endpointsClose(seg.left, seg.right, MERGE_EPS)
      ) {
        return `\\{${formatEndpointLatex(seg.left)}\\}`;
      }
      const lb = seg.leftClosed ? '[' : '(';
      const rb = seg.rightClosed ? ']' : ')';
      return `${lb}${formatEndpointLatex(seg.left)}; ${formatEndpointLatex(seg.right)}${rb}`;
    })
    .join(' \\cup ');
}
