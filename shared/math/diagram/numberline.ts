import {
  MAX_POINTS,
  MAX_PRIMITIVES,
  computeNiceTicks,
  parseFiniteNumber,
  parseRange,
  stripQuoted,
} from './shared.ts';
import type {
  DiagramParseError,
  NumberLineInterval,
  NumberLinePoint,
  ParsedNumberLineDiagram,
} from './shared.ts';

type ParsedIntervalBound =
  | { kind: 'neg_inf' }
  | { kind: 'pos_inf' }
  | { kind: 'num'; value: number };

function parseNumberLineBound(raw: string): ParsedIntervalBound | null {
  const cleaned = raw.trim().replace(/[−–—]/g, '-').replace(/\s+/g, '');
  if (!cleaned) return null;
  const lower = cleaned.toLowerCase();
  if (lower === '-inf' || lower === '-∞' || lower === '-infinity' || lower === '-\\infty') {
    return { kind: 'neg_inf' };
  }
  if (
    lower === '+inf' ||
    lower === 'inf' ||
    lower === '+∞' ||
    lower === '∞' ||
    lower === '+infinity' ||
    lower === 'infinity' ||
    lower === '+\\infty' ||
    lower === '\\infty'
  ) {
    return { kind: 'pos_inf' };
  }
  const n = parseFiniteNumber(cleaned);
  if (n === null || Math.abs(n) > 1e6) return null;
  return { kind: 'num', value: n };
}

function parseNumberLineIntervalLine(
  raw: string,
): { ok: true; interval: NumberLineInterval } | { ok: false; error: string } {
  const { rest, quote } = stripQuoted(raw);
  const trimmed = rest.trim();
  const bracketMatch = /^([(\[])\s*(.+?)\s*([)\]])$/.exec(trimmed);
  if (!bracketMatch) {
    return {
      ok: false,
      error: `Некорректный промежуток: «${raw}» (ожидается формат (-inf..2], [1..4) или (-2..3])`,
    };
  }

  const fromOpen = bracketMatch[1] === '(';
  const toOpen = bracketMatch[3] === ')';
  const inner = bracketMatch[2].trim();

  let leftRaw = '';
  let rightRaw = '';
  const rangeSep = /^(.+?)\s*(?:\.\.\.?|;)\s*(.+)$/.exec(inner);
  if (rangeSep) {
    leftRaw = rangeSep[1];
    rightRaw = rangeSep[2];
  } else {
    // Allow comma separator (e.g. `(-inf, 2]` or `[-2, 5)`) when unambiguous
    const commaSpaced = /^(.+?)\s*,\s+(.+)$/.exec(inner);
    if (commaSpaced) {
      leftRaw = commaSpaced[1];
      rightRaw = commaSpaced[2];
    } else {
      const parts = inner.split(',');
      if (parts.length === 2) {
        leftRaw = parts[0];
        rightRaw = parts[1];
      } else {
        return {
          ok: false,
          error: `Укажите границы промежутка через «..» или «;»: «${raw}»`,
        };
      }
    }
  }

  const left = parseNumberLineBound(leftRaw);
  const right = parseNumberLineBound(rightRaw);
  if (!left || !right) {
    return { ok: false, error: `Некорректные границы промежутка: «${raw}»` };
  }
  if (left.kind === 'pos_inf') {
    return { ok: false, error: `Левая граница промежутка не может быть +inf: «${raw}»` };
  }
  if (right.kind === 'neg_inf') {
    return { ok: false, error: `Правая граница промежутка не может быть -inf: «${raw}»` };
  }
  if (left.kind === 'neg_inf' && !fromOpen) {
    return { ok: false, error: `Бесконечность -inf должна быть с круглой скобкой: «${raw}»` };
  }
  if (right.kind === 'pos_inf' && !toOpen) {
    return { ok: false, error: `Бесконечность +inf должна быть с круглой скобкой: «${raw}»` };
  }
  if (left.kind === 'num' && right.kind === 'num' && left.value >= right.value) {
    return {
      ok: false,
      error: `Левая граница промежутка должна быть меньше правой: «${raw}»`,
    };
  }

  return {
    ok: true,
    interval: {
      from: left.kind === 'num' ? left.value : null,
      to: right.kind === 'num' ? right.value : null,
      fromOpen,
      toOpen,
      ...(quote ? { label: quote } : {}),
    },
  };
}

function parseNumberLinePointLine(
  raw: string,
): { ok: true; point: NumberLinePoint } | { ok: false; error: string } {
  const { rest, quote } = stripQuoted(raw);
  const parts = rest.split(/\s+/).filter(Boolean);
  if (parts.length === 0 || parts.length > 2) {
    return { ok: false, error: `Некорректная точка на числовой прямой: «${raw}»` };
  }
  const x = parseFiniteNumber(parts[0]);
  if (x === null || Math.abs(x) > 1e6) {
    return { ok: false, error: `Некорректная координата точки: «${raw}»` };
  }
  let open = false;
  if (parts.length === 2) {
    const style = parts[1].toLowerCase();
    if (style === 'open' || style === 'hollow') {
      open = true;
    } else if (style === 'closed' || style === 'filled' || style === 'solid') {
      open = false;
    } else {
      return {
        ok: false,
        error: `Неизвестный тип точки «${parts[1]}» (используйте open или closed)`,
      };
    }
  }
  return {
    ok: true,
    point: {
      x,
      open,
      ...(quote ? { label: quote } : {}),
    },
  };
}

function parseExplicitTicks(raw: string): number[] | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let tokens: string[];
  if (trimmed.includes(';')) {
    tokens = trimmed.split(';').map((t) => t.trim()).filter(Boolean);
  } else if (trimmed.includes(',')) {
    tokens = trimmed.split(',').map((t) => t.trim()).filter(Boolean);
  } else {
    tokens = trimmed.split(/\s+/).filter(Boolean);
  }
  if (tokens.length === 0 || tokens.length > 32) return null;

  const nums: number[] = [];
  for (const tok of tokens) {
    const n = parseFiniteNumber(tok);
    if (n === null || Math.abs(n) > 1e6) return null;
    nums.push(n);
  }
  nums.sort((a, b) => a - b);
  const unique: number[] = [];
  for (const n of nums) {
    if (unique.length === 0 || Math.abs(n - unique[unique.length - 1]) > 1e-9) {
      unique.push(n);
    }
  }
  return unique;
}

function resolveNumberLineRange(
  explicitRange: [number, number] | null,
  explicitTicks: number[] | null,
  points: NumberLinePoint[],
  intervals: NumberLineInterval[],
): [number, number] | null {
  if (explicitRange) return explicitRange;

  const coords: number[] = [];
  for (const pt of points) coords.push(pt.x);
  for (const iv of intervals) {
    if (iv.from !== null) coords.push(iv.from);
    if (iv.to !== null) coords.push(iv.to);
  }
  if (explicitTicks) {
    for (const t of explicitTicks) coords.push(t);
  }

  if (coords.length === 0) {
    return intervals.length > 0 ? [-5, 5] : null;
  }

  let lo = Math.min(...coords);
  let hi = Math.max(...coords);
  if (Math.abs(hi - lo) < 1e-9) {
    return [lo - 4, hi + 4];
  }
  const pad = Math.max(1, (hi - lo) * 0.25);
  lo = Math.floor(lo - pad);
  hi = Math.ceil(hi + pad);
  if (lo >= hi) return [lo - 1, hi + 1];
  return [lo, hi];
}

function parseNumberLineFromJson(
  obj: Record<string, unknown>,
): ParsedNumberLineDiagram | DiagramParseError {
  const title = typeof obj.title === 'string' ? obj.title.trim() : '';
  let explicitRange: [number, number] | null = null;
  if (obj.range !== undefined) {
    if (typeof obj.range === 'string') {
      const r = parseRange(obj.range);
      if (!r) return { ok: false, kind: 'numberline', error: 'Некорректный диапазон range' };
      explicitRange = r;
    } else if (Array.isArray(obj.range) && obj.range.length === 2) {
      const a = Number(obj.range[0]);
      const b = Number(obj.range[1]);
      if (!Number.isFinite(a) || !Number.isFinite(b) || a >= b) {
        return { ok: false, kind: 'numberline', error: 'Некорректный диапазон range' };
      }
      explicitRange = [a, b];
    } else {
      return { ok: false, kind: 'numberline', error: 'Некорректный диапазон range' };
    }
  }

  let explicitTicks: number[] | null = null;
  if (obj.ticks !== undefined) {
    if (typeof obj.ticks === 'string') {
      const parsed = parseExplicitTicks(obj.ticks);
      if (!parsed) return { ok: false, kind: 'numberline', error: 'Некорректный список делений ticks' };
      explicitTicks = parsed;
    } else if (Array.isArray(obj.ticks)) {
      const nums = obj.ticks.map(Number);
      if (nums.length === 0 || nums.length > 32 || nums.some((n) => !Number.isFinite(n))) {
        return { ok: false, kind: 'numberline', error: 'Некорректный список делений ticks' };
      }
      explicitTicks = [...nums].sort((a, b) => a - b);
    } else {
      return { ok: false, kind: 'numberline', error: 'Некорректный список делений ticks' };
    }
  }

  const points: NumberLinePoint[] = [];
  if (Array.isArray(obj.points)) {
    for (const item of obj.points.slice(0, MAX_POINTS)) {
      if (typeof item === 'string') {
        const res = parseNumberLinePointLine(item);
        if (!res.ok) return { ok: false, kind: 'numberline', error: res.error };
        points.push(res.point);
      } else if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        const x = Number(rec.x);
        if (!Number.isFinite(x) || Math.abs(x) > 1e6) {
          return { ok: false, kind: 'numberline', error: 'Некорректная точка в JSON числовой прямой' };
        }
        const open = Boolean(rec.open);
        const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : undefined;
        points.push({ x, open, ...(label ? { label } : {}) });
      }
    }
  }

  const intervals: NumberLineInterval[] = [];
  if (Array.isArray(obj.intervals)) {
    for (const item of obj.intervals.slice(0, MAX_PRIMITIVES)) {
      if (typeof item === 'string') {
        const res = parseNumberLineIntervalLine(item);
        if (!res.ok) return { ok: false, kind: 'numberline', error: res.error };
        intervals.push(res.interval);
      } else if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        const from = rec.from === null || rec.from === undefined ? null : Number(rec.from);
        const to = rec.to === null || rec.to === undefined ? null : Number(rec.to);
        if (from !== null && !Number.isFinite(from)) {
          return { ok: false, kind: 'numberline', error: 'Некорректная левая граница промежутка' };
        }
        if (to !== null && !Number.isFinite(to)) {
          return { ok: false, kind: 'numberline', error: 'Некорректная правая граница промежутка' };
        }
        if (from !== null && to !== null && from >= to) {
          return { ok: false, kind: 'numberline', error: 'Левая граница промежутка должна быть меньше правой' };
        }
        const fromOpen = from === null ? true : Boolean(rec.fromOpen);
        const toOpen = to === null ? true : Boolean(rec.toOpen);
        const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : undefined;
        intervals.push({ from, to, fromOpen, toOpen, ...(label ? { label } : {}) });
      }
    }
  }

  const range = resolveNumberLineRange(explicitRange, explicitTicks, points, intervals);
  if (!range) {
    return {
      ok: false,
      kind: 'numberline',
      error: 'Добавьте диапазон (range:), точку (point:) или промежуток (interval:)',
    };
  }

  const ticks = explicitTicks
    ? explicitTicks.filter((t) => t >= range[0] - 1e-9 && t <= range[1] + 1e-9)
    : computeNiceTicks(range[0], range[1], 10);

  return {
    ok: true,
    kind: 'numberline',
    title,
    range,
    ticks,
    points,
    intervals,
  };
}

export function parseNumberLineDiagram(
  source: string,
): ParsedNumberLineDiagram | DiagramParseError {
  if (typeof source !== 'string' || !source.trim()) {
    return { ok: false, kind: 'numberline', error: 'Пустое описание числовой прямой' };
  }

  const trimmed = source.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parseNumberLineFromJson(parsed as Record<string, unknown>);
      }
      return { ok: false, kind: 'numberline', error: 'Некорректный JSON числовой прямой' };
    } catch {
      return { ok: false, kind: 'numberline', error: 'Некорректный JSON числовой прямой' };
    }
  }

  let title = '';
  let explicitRange: [number, number] | null = null;
  let explicitTicks: number[] | null = null;
  const points: NumberLinePoint[] = [];
  const intervals: NumberLineInterval[] = [];

  const lines = trimmed.replace(/\r\n?/g, '\n').split('\n');
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;

    const colon = line.indexOf(':');
    if (colon === -1) {
      return {
        ok: false,
        kind: 'numberline',
        error: `Непонятная строка в числовой прямой: «${line.slice(0, 40)}»`,
      };
    }

    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();

    if (key === 'title' || key === 'caption') {
      title = val.replace(/^["']|["']$/g, '').trim();
    } else if (key === 'range' || key === 'x' || key === 'x-range' || key === 'xrange') {
      const r = parseRange(val);
      if (!r) {
        return { ok: false, kind: 'numberline', error: `Некорректный диапазон range: «${val}»` };
      }
      explicitRange = r;
    } else if (key === 'ticks') {
      const parsedTicks = parseExplicitTicks(val);
      if (!parsedTicks) {
        return { ok: false, kind: 'numberline', error: `Некорректные деления ticks: «${val}»` };
      }
      explicitTicks = parsedTicks;
    } else if (key === 'point' || key === 'pt') {
      if (points.length >= MAX_POINTS) continue;
      const res = parseNumberLinePointLine(val);
      if (!res.ok) return { ok: false, kind: 'numberline', error: res.error };
      points.push(res.point);
    } else if (key === 'interval' || key === 'ray') {
      if (intervals.length >= MAX_PRIMITIVES) continue;
      const res = parseNumberLineIntervalLine(val);
      if (!res.ok) return { ok: false, kind: 'numberline', error: res.error };
      intervals.push(res.interval);
    } else {
      return {
        ok: false,
        kind: 'numberline',
        error: `Неизвестный параметр числовой прямой: «${key}»`,
      };
    }
  }

  const range = resolveNumberLineRange(explicitRange, explicitTicks, points, intervals);
  if (!range) {
    return {
      ok: false,
      kind: 'numberline',
      error: 'Добавьте диапазон (range:), точку (point:) или промежуток (interval:)',
    };
  }

  const ticks = explicitTicks
    ? explicitTicks.filter((t) => t >= range[0] - 1e-9 && t <= range[1] + 1e-9)
    : computeNiceTicks(range[0], range[1], 10);

  return {
    ok: true,
    kind: 'numberline',
    title,
    range,
    ticks,
    points,
    intervals,
  };
}
