import { parseExpression } from '../expression.ts';
import {
  MAX_FUNCTIONS,
  MAX_POINTS,
  PLOT_COLORS,
  computeNiceTicks,
  parseBooleanFlag,
  parseFiniteNumber,
  parseRange,
  samplePlotFunction,
  stripLeadingFunctionAssignment,
  stripQuoted,
} from './shared.ts';
import type {
  DiagramParseError,
  ParsedPlotDiagram,
  PlotFunctionSpec,
  PlotPointSpec,
} from './shared.ts';

function parsePlotPointLine(raw: string): PlotPointSpec | null {
  const { rest, quote } = stripQuoted(raw);
  // Supports `(1, -4)`, `A(1, -4)`, `1, -4`, or `1 -4`
  const parenMatch = rest.match(
    /^(?:([A-Za-zА-Яа-яЁё]\w*)\s*)?\(\s*([+\-−–—]?\d+(?:[.,]\d+)?)\s*[,;]\s*([+\-−–—]?\d+(?:[.,]\d+)?)\s*\)$/,
  );
  if (parenMatch) {
    const x = parseFiniteNumber(parenMatch[2]);
    const y = parseFiniteNumber(parenMatch[3]);
    if (x === null || y === null) return null;
    const label = quote || parenMatch[1] || undefined;
    return { x, y, ...(label ? { label } : {}) };
  }

  const plainMatch = rest.match(
    /^([+\-−–—]?\d+(?:[.,]\d+)?)\s*[,;\s]\s*([+\-−–—]?\d+(?:[.,]\d+)?)$/,
  );
  if (plainMatch) {
    const x = parseFiniteNumber(plainMatch[1]);
    const y = parseFiniteNumber(plainMatch[2]);
    if (x === null || y === null) return null;
    return { x, y, ...(quote ? { label: quote } : {}) };
  }

  return null;
}

const CIRCLE_TITLE_RE =
  /(?:^|[^а-яёa-z])(?:полу)?окружност|(?:^|[^а-яёa-z])круг(?:$|[^а-яёa-z]|[ауеи](?:$|[^а-яёa-z])|ом(?:$|[^а-яёa-z]))/i;

function extractCircleSemicircleKey(expr: string): { sign: 1 | -1; key: string } | null {
  const compact = expr.replace(/\s+/g, '').replace(/[−–—]/g, '-').toLowerCase();
  const idx = compact.indexOf('sqrt(');
  if (idx === -1) return null;

  let sign: 1 | -1 = 1;
  let beforeEnd = idx;
  if (idx > 0 && compact[idx - 1] === '-') {
    sign = -1;
    beforeEnd = idx - 1;
  } else if (idx > 0 && compact[idx - 1] === '+') {
    beforeEnd = idx - 1;
  } else if (idx > 1 && compact[idx - 1] === '(' && compact[idx - 2] === '-') {
    sign = -1;
    beforeEnd = idx - 2;
  }

  let depth = 0;
  let end = -1;
  for (let i = idx + 4; i < compact.length; i += 1) {
    const ch = compact[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end === -1) return null;

  const inner = compact.slice(idx + 5, end);
  const hasSubtractedXSquare =
    /-x\^2(?:\b|[^0-9])/.test(inner) ||
    /-x\*x(?:\b|[^a-z0-9])/.test(inner) ||
    /-\([^)]*x[^)]*\)\^2/.test(inner);
  if (!hasSubtractedXSquare) return null;

  const before = compact.slice(0, beforeEnd);
  let after = compact.slice(end + 1);
  if (idx > 1 && compact[idx - 1] === '(' && compact[idx - 2] === '-' && after.startsWith(')')) {
    after = after.slice(1);
  }
  return { sign, key: `${before}|${inner}|${after}` };
}

function detectCirclePlot(title: string, functions: readonly PlotFunctionSpec[]): boolean {
  if (title && CIRCLE_TITLE_RE.test(title)) {
    return true;
  }
  const posKeys = new Set<string>();
  const negKeys = new Set<string>();
  for (const fn of functions) {
    const match = extractCircleSemicircleKey(fn.expression);
    if (!match) continue;
    if (match.sign === 1) posKeys.add(match.key);
    else negKeys.add(match.key);
  }
  for (const key of posKeys) {
    if (negKeys.has(key)) return true;
  }
  return false;
}

function parsePlotAspectValue(raw: string): boolean | null {
  const lower = raw.trim().toLowerCase();
  if (
    lower === 'equal' ||
    lower === '1' ||
    lower === '1:1' ||
    lower === 'isotropic' ||
    lower === 'square' ||
    lower === 'true'
  ) {
    return true;
  }
  if (lower === 'auto' || lower === 'stretch' || lower === 'free' || lower === 'false') {
    return false;
  }
  return null;
}

function parsePlotFromJson(obj: Record<string, unknown>): ParsedPlotDiagram | DiagramParseError {
  let xRange: [number, number] = [-5, 5];
  let yRange: [number, number] = [-5, 5];
  let explicitEqualAspect: boolean | undefined;

  const rawEqualAspect = obj.equalAspect ?? obj['equal-aspect'];
  if (typeof rawEqualAspect === 'boolean') {
    explicitEqualAspect = rawEqualAspect;
  } else if (typeof rawEqualAspect === 'string') {
    const parsedFlag = parseBooleanFlag(rawEqualAspect);
    if (parsedFlag === null) {
      return { ok: false, kind: 'plot', error: `Некорректное значение equal-aspect: «${rawEqualAspect}»` };
    }
    explicitEqualAspect = parsedFlag;
  }
  if (explicitEqualAspect === undefined && obj.aspect !== undefined) {
    if (typeof obj.aspect === 'number' && obj.aspect === 1) {
      explicitEqualAspect = true;
    } else if (typeof obj.aspect === 'string') {
      const parsedAspect = parsePlotAspectValue(obj.aspect);
      if (parsedAspect === null) {
        return { ok: false, kind: 'plot', error: `Некорректное значение aspect: «${obj.aspect}»` };
      }
      explicitEqualAspect = parsedAspect;
    } else {
      return { ok: false, kind: 'plot', error: 'Некорректное значение aspect' };
    }
  }

  const readJsonRange = (val: unknown): [number, number] | null => {
    if (typeof val === 'string') return parseRange(val);
    if (Array.isArray(val) && val.length === 2) {
      const a = Number(val[0]);
      const b = Number(val[1]);
      if (Number.isFinite(a) && Number.isFinite(b) && a < b) return [a, b];
    }
    return null;
  };

  if (obj.x !== undefined) {
    const r = readJsonRange(obj.x);
    if (!r) return { ok: false, kind: 'plot', error: 'Некорректный диапазон оси x' };
    xRange = r;
  }
  if (obj.y !== undefined) {
    const r = readJsonRange(obj.y);
    if (!r) return { ok: false, kind: 'plot', error: 'Некорректный диапазон оси y' };
    yRange = r;
  }

  const title = typeof obj.title === 'string' ? obj.title.trim() : '';
  const rawFns = Array.isArray(obj.fns)
    ? obj.fns
    : Array.isArray(obj.functions)
      ? obj.functions
      : typeof obj.fn === 'string'
        ? [obj.fn]
        : [];

  const functions: PlotFunctionSpec[] = [];
  for (const item of rawFns.slice(0, MAX_FUNCTIONS)) {
    const exprRaw =
      typeof item === 'string'
        ? item
        : item && typeof item === 'object' && typeof (item as Record<string, unknown>).fn === 'string'
          ? ((item as Record<string, unknown>).fn as string)
          : '';
    const customLabel =
      item && typeof item === 'object' && typeof (item as Record<string, unknown>).label === 'string'
        ? ((item as Record<string, unknown>).label as string).trim()
        : '';
    const expr = stripLeadingFunctionAssignment(exprRaw);
    const parsed = parseExpression(expr);
    if (!parsed.ok) {
      return { ok: false, kind: 'plot', error: `Ошибка в функции «${exprRaw}»: ${parsed.error}` };
    }
    if (parsed.variables.some((v) => v !== 'x')) {
      return { ok: false, kind: 'plot', error: 'График поддерживает только переменную x' };
    }
    const color = PLOT_COLORS[functions.length % PLOT_COLORS.length];
    functions.push({
      expression: expr,
      label: customLabel || `y = ${expr}`,
      color,
      ast: parsed.ast,
      polylines: samplePlotFunction(parsed.ast, xRange, yRange),
    });
  }

  const rawPoints = Array.isArray(obj.points) ? obj.points : [];
  const points: PlotPointSpec[] = [];
  for (const item of rawPoints.slice(0, MAX_POINTS)) {
    if (typeof item === 'string') {
      const p = parsePlotPointLine(item);
      if (p) points.push(p);
    } else if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      const x = Number(rec.x);
      const y = Number(rec.y);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : undefined;
        points.push({ x, y, ...(label ? { label } : {}) });
      }
    }
  }

  if (functions.length === 0 && points.length === 0) {
    return { ok: false, kind: 'plot', error: 'Добавьте хотя бы одну функцию (fn:) или точку' };
  }

  const equalAspect = explicitEqualAspect ?? detectCirclePlot(title, functions);

  return {
    ok: true,
    kind: 'plot',
    title,
    xRange,
    yRange,
    xTicks: computeNiceTicks(xRange[0], xRange[1]),
    yTicks: computeNiceTicks(yRange[0], yRange[1]),
    functions,
    points,
    ...(equalAspect ? { equalAspect: true } : {}),
  };
}

export function parsePlotDiagram(source: string): ParsedPlotDiagram | DiagramParseError {
  if (typeof source !== 'string' || !source.trim()) {
    return { ok: false, kind: 'plot', error: 'Пустое описание графика' };
  }

  const trimmed = source.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsePlotFromJson(parsed as Record<string, unknown>);
      }
      return { ok: false, kind: 'plot', error: 'Некорректный JSON графика' };
    } catch {
      return { ok: false, kind: 'plot', error: 'Некорректный JSON графика' };
    }
  }

  let xRange: [number, number] = [-5, 5];
  let yRange: [number, number] = [-5, 5];
  let title = '';
  let explicitEqualAspect: boolean | undefined;
  const fnEntries: Array<{ expr: string; label?: string }> = [];
  const points: PlotPointSpec[] = [];

  const lines = trimmed.replace(/\r\n?/g, '\n').split('\n');
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;

    const colon = line.indexOf(':');
    if (colon === -1) {
      return { ok: false, kind: 'plot', error: `Непонятная строка в графике: «${line.slice(0, 40)}»` };
    }

    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();

    if (key === 'x' || key === 'xrange' || key === 'x-range') {
      const r = parseRange(val);
      if (!r) return { ok: false, kind: 'plot', error: `Некорректный диапазон x: «${val}»` };
      xRange = r;
    } else if (key === 'y' || key === 'yrange' || key === 'y-range') {
      const r = parseRange(val);
      if (!r) return { ok: false, kind: 'plot', error: `Некорректный диапазон y: «${val}»` };
      yRange = r;
    } else if (key === 'title' || key === 'caption') {
      const unquoted = val.replace(/^["']|["']$/g, '').trim();
      title = unquoted;
    } else if (key === 'aspect') {
      const parsedAspect = parsePlotAspectValue(val);
      if (parsedAspect === null) {
        return { ok: false, kind: 'plot', error: `Некорректное значение aspect: «${val}»` };
      }
      explicitEqualAspect = parsedAspect;
    } else if (key === 'equal-aspect' || key === 'equalaspect') {
      const parsedBool = parseBooleanFlag(val);
      if (parsedBool === null) {
        return { ok: false, kind: 'plot', error: `Некорректное значение equal-aspect: «${val}»` };
      }
      explicitEqualAspect = parsedBool;
    } else if (key === 'fn' || key === 'func' || key === 'f') {
      if (fnEntries.length >= MAX_FUNCTIONS) continue;
      const { rest, quote } = stripQuoted(val);
      const expr = stripLeadingFunctionAssignment(rest);
      if (!expr) return { ok: false, kind: 'plot', error: 'Укажите формулу после fn:' };
      fnEntries.push({ expr, label: quote });
    } else if (key === 'point' || key === 'pt') {
      if (points.length >= MAX_POINTS) continue;
      const p = parsePlotPointLine(val);
      if (!p) return { ok: false, kind: 'plot', error: `Некорректная точка: «${val}»` };
      points.push(p);
    } else {
      return {
        ok: false,
        kind: 'plot',
        error: `Неизвестный параметр графика: «${key}» (для отрезков и векторов используйте geometry)`,
      };
    }
  }

  const functions: PlotFunctionSpec[] = [];
  for (const entry of fnEntries) {
    const parsed = parseExpression(entry.expr);
    if (!parsed.ok) {
      return {
        ok: false,
        kind: 'plot',
        error: `Ошибка в функции «${entry.expr}»: ${parsed.error}`,
      };
    }
    if (parsed.variables.some((v) => v !== 'x')) {
      return {
        ok: false,
        kind: 'plot',
        error: `Функция «${entry.expr}» должна зависеть только от x`,
      };
    }
    const color = PLOT_COLORS[functions.length % PLOT_COLORS.length];
    functions.push({
      expression: entry.expr,
      label: entry.label || `y = ${entry.expr}`,
      color,
      ast: parsed.ast,
      polylines: samplePlotFunction(parsed.ast, xRange, yRange),
    });
  }

  if (functions.length === 0 && points.length === 0) {
    return { ok: false, kind: 'plot', error: 'Добавьте хотя бы одну функцию (fn:) или точку' };
  }

  const equalAspect = explicitEqualAspect ?? detectCirclePlot(title, functions);

  return {
    ok: true,
    kind: 'plot',
    title,
    xRange,
    yRange,
    xTicks: computeNiceTicks(xRange[0], xRange[1]),
    yTicks: computeNiceTicks(yRange[0], yRange[1]),
    functions,
    points,
    ...(equalAspect ? { equalAspect: true } : {}),
  };
}
