import { evaluateExpression, parseExpression } from './expression.ts';
import type { ExpressionAst } from './expression.ts';

export type DiagramKind = 'plot' | 'geometry' | 'numberline' | 'chart';

export const DIAGRAM_KINDS: readonly DiagramKind[] = [
  'plot',
  'geometry',
  'numberline',
  'chart',
] as const;

const DIAGRAM_KIND_SET: ReadonlySet<string> = new Set<string>(DIAGRAM_KINDS);

export function isDiagramKind(value: unknown): value is DiagramKind {
  return typeof value === 'string' && DIAGRAM_KIND_SET.has(value);
}

export interface PlotPointSpec {
  x: number;
  y: number;
  label?: string;
}

export interface PlotFunctionSpec {
  expression: string;
  label: string;
  color: string;
  ast: ExpressionAst;
  /** Polylines of data-space `[x, y]` points, broken cleanly at NaN/asymptotes */
  polylines: Array<Array<[number, number]>>;
}

export interface ParsedPlotDiagram {
  ok: true;
  kind: 'plot';
  title: string;
  xRange: [number, number];
  yRange: [number, number];
  xTicks: number[];
  yTicks: number[];
  functions: PlotFunctionSpec[];
  points: PlotPointSpec[];
  equalAspect?: boolean;
}

export interface GeometryPoint {
  name: string;
  x: number;
  y: number;
  label?: string;
}

export interface GeometrySegment {
  from: string;
  to: string;
  label?: string;
  dashed?: boolean;
  ticks?: 1 | 2 | 3;
  arrow?: boolean;
}

export interface GeometryPolygon {
  vertices: string[];
  fill?: boolean;
}

export interface GeometryCircle {
  centerName?: string;
  cx: number;
  cy: number;
  r: number;
  label?: string;
  dashed?: boolean;
}

export interface GeometryRightAngle {
  a: string;
  b: string;
  c: string;
}

export interface GeometryAngle {
  a: string;
  b: string;
  c: string;
  label?: string;
}

export interface ParsedGeometryDiagram {
  ok: true;
  kind: 'geometry';
  title: string;
  viewBox: [number, number, number, number];
  grid?: number;
  points: GeometryPoint[];
  pointMap: Record<string, GeometryPoint>;
  segments: GeometrySegment[];
  polygons: GeometryPolygon[];
  circles: GeometryCircle[];
  rightAngles: GeometryRightAngle[];
  angles: GeometryAngle[];
}

export interface NumberLinePoint {
  x: number;
  open: boolean;
  label?: string;
}

export interface NumberLineInterval {
  /** `null` represents $-\infty$. */
  from: number | null;
  /** `null` represents $+\infty$. */
  to: number | null;
  fromOpen: boolean;
  toOpen: boolean;
  label?: string;
}

export interface ParsedNumberLineDiagram {
  ok: true;
  kind: 'numberline';
  title: string;
  range: [number, number];
  ticks: number[];
  points: NumberLinePoint[];
  intervals: NumberLineInterval[];
}

export type ChartSubtype = 'bar' | 'line';

export interface ChartDatum {
  label: string;
  value: number;
}

export interface ParsedChartDiagram {
  ok: true;
  kind: 'chart';
  chartType: ChartSubtype;
  title: string;
  xLabel?: string;
  yLabel?: string;
  yRange: [number, number];
  yTicks: number[];
  showValues: boolean;
  items: ChartDatum[];
}

export interface DiagramParseError {
  ok: false;
  kind: DiagramKind;
  error: string;
}

export type ParsedDiagram =
  | ParsedPlotDiagram
  | ParsedGeometryDiagram
  | ParsedNumberLineDiagram
  | ParsedChartDiagram
  | DiagramParseError;

export const PLOT_COLORS = ['#1f4fd8', '#2d6a4f', '#8a5300', '#46535c'] as const;

const MAX_FUNCTIONS = 6;
const MAX_POINTS = 32;
const MAX_PRIMITIVES = 48;
const DEFAULT_SAMPLE_STEPS = 240;

function parseFiniteNumber(raw: string): number | null {
  const cleaned = raw.trim().replace(',', '.').replace(/[−–—]/g, '-');
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function parseRange(raw: string): [number, number] | null {
  const m = raw
    .trim()
    .match(/^\s*([+\-−–—]?\d+(?:[.,]\d+)?)\s*(?:\.\.\.?|to|,|\s+)\s*([+\-−–—]?\d+(?:[.,]\d+)?)\s*$/i);
  if (!m) return null;
  const min = parseFiniteNumber(m[1]);
  const max = parseFiniteNumber(m[2]);
  if (min === null || max === null || min >= max) return null;
  if (max - min > 1e6 || Math.abs(min) > 1e6 || Math.abs(max) > 1e6) return null;
  return [min, max];
}

function stripQuoted(raw: string): { rest: string; quote?: string } {
  const m = raw.match(/^(.*?)(?:\s+"([^"]*)"|\s+'([^']*)')\s*$/);
  if (!m) return { rest: raw.trim() };
  return { rest: m[1].trim(), quote: (m[2] ?? m[3] ?? '').trim() };
}

function stripLeadingFunctionAssignment(raw: string): string {
  const trimmed = raw.trim();
  const m = trimmed.match(/^(?:y|f\s*\(\s*x\s*\)|g\s*\(\s*x\s*\)|h\s*\(\s*x\s*\))\s*=\s*(.+)$/i);
  return m ? m[1].trim() : trimmed;
}

export function formatTickNumber(n: number): string {
  if (Math.abs(n) < 1e-10) return '0';
  const rounded = Math.round(n * 1e6) / 1e6;
  return String(rounded);
}

export function computeNiceTicks(min: number, max: number, maxTicks = 10): number[] {
  const span = max - min;
  if (!Number.isFinite(span) || span <= 0) return [];

  const roughStep = span / Math.max(4, Math.min(maxTicks, 8));
  const magnitude = Math.pow(10, Math.floor(Math.log10(roughStep)));
  const normalized = roughStep / magnitude;

  let niceNormalized = 1;
  if (normalized <= 1.2) niceNormalized = 1;
  else if (normalized <= 2.4) niceNormalized = 2;
  else if (normalized <= 5.5) niceNormalized = 5;
  else niceNormalized = 10;

  const step = niceNormalized * magnitude;
  const first = Math.ceil(min / step - 1e-9) * step;
  const ticks: number[] = [];

  for (let v = first; v <= max + step * 1e-6 && ticks.length < 32; v += step) {
    const clean = Math.abs(v) < step * 1e-6 ? 0 : Math.round(v * 1e9) / 1e9;
    if (clean >= min - 1e-9 && clean <= max + 1e-9) {
      ticks.push(clean);
    }
  }
  return ticks;
}

/**
 * Safely samples an expression AST across `xRange`, adaptively refining around
 * domain edges, viewport exits/entries, and vertical asymptotes/poles so curves
 * clip cleanly to `[yMin, yMax]` without spurious cross-asymptote lines.
 */
export function samplePlotFunction(
  ast: ExpressionAst,
  xRange: [number, number],
  yRange: [number, number],
  steps = DEFAULT_SAMPLE_STEPS,
): Array<Array<[number, number]>> {
  const [xMin, xMax] = xRange;
  const [yMin, yMax] = yRange;
  const xSpan = xMax - xMin;
  const ySpan = yMax - yMin;
  if (!Number.isFinite(xSpan) || xSpan <= 0 || !Number.isFinite(ySpan) || ySpan <= 0) {
    return [];
  }

  const count = Math.max(32, Math.min(600, Math.trunc(steps)));
  const maxDepth = 12;
  const minStep = xSpan / (count * 2048);
  let extraEvalBudget = 3200;

  const evalAt = (x: number): number => evaluateExpression(ast, { x });
  const inView = (y: number): boolean => Number.isFinite(y) && y >= yMin && y <= yMax;

  const xs = new Array<number>(count + 1);
  const ys = new Array<number>(count + 1);
  for (let i = 0; i <= count; i += 1) {
    const x = xMin + (xSpan * i) / count;
    xs[i] = x;
    ys[i] = evalAt(x);
  }

  const polylines: Array<Array<[number, number]>> = [];
  let current: Array<[number, number]> = [];

  const flush = () => {
    if (current.length >= 2) {
      polylines.push(current);
    }
    current = [];
  };

  const pushPoint = (x: number, y: number) => {
    const last = current[current.length - 1];
    if (last && Math.abs(last[0] - x) <= 1e-12 && Math.abs(last[1] - y) <= 1e-12) {
      return;
    }
    current.push([x, y]);
  };

  const clampBound = (yOutside: number): number => (yOutside < yMin ? yMin : yMax);

  const emitCrossing = (
    xIn: number,
    yIn: number,
    xOut: number,
    yOut: number,
    exiting: boolean,
  ) => {
    const boundY = clampBound(yOut);
    // Only interpolate to the viewport edge if the in-view endpoint is near that edge.
    // Otherwise an ultra-thin pole sits inside [xIn, xOut]; break cleanly instead of spanning.
    const nearEdge = Math.abs(boundY - yIn) <= ySpan * 0.35;
    if (exiting) {
      pushPoint(xIn, yIn);
      if (nearEdge) {
        const denom = yOut - yIn;
        if (Math.abs(denom) > 1e-12) {
          const t = Math.max(0, Math.min(1, (boundY - yIn) / denom));
          pushPoint(xIn + (xOut - xIn) * t, boundY);
        }
      }
      flush();
    } else {
      flush();
      if (nearEdge) {
        const denom = yIn - yOut;
        if (Math.abs(denom) > 1e-12) {
          const t = Math.max(0, Math.min(1, (boundY - yOut) / denom));
          pushPoint(xOut + (xIn - xOut) * t, boundY);
        }
      }
      pushPoint(xIn, yIn);
    }
  };

  const processInterval = (
    a: number,
    ya: number,
    b: number,
    yb: number,
    depth: number,
    suspicious: boolean,
  ): void => {
    const aFin = Number.isFinite(ya);
    const bFin = Number.isFinite(yb);
    const aIn = inView(ya);
    const bIn = inView(yb);

    // 1. Both NaN -> outside domain; close any open branch
    if (!aFin && !bFin) {
      flush();
      return;
    }

    // 2. Both finite and outside on the same side of the viewport
    if (aFin && bFin && !aIn && !bIn && ((ya < yMin && yb < yMin) || (ya > yMax && yb > yMax))) {
      flush();
      return;
    }

    const canSubdivide = depth < maxDepth && b - a > minStep && extraEvalBudget > 0;

    // 3. Both finite and outside on opposite sides (steep line vs vertical asymptote)
    if (aFin && bFin && !aIn && !bIn) {
      flush();
      if (!canSubdivide || depth >= 7) return;
      extraEvalBudget -= 1;
      const m = (a + b) / 2;
      const ym = evalAt(m);
      if (!Number.isFinite(ym)) return;
      if (!inView(ym) && Math.abs(ym) > Math.max(Math.abs(ya), Math.abs(yb)) * 1.05) {
        return;
      }
      processInterval(a, ya, m, ym, depth + 1, true);
      processInterval(m, ym, b, yb, depth + 1, true);
      return;
    }

    // 4. One finite-outside and one NaN (e.g. ln(x) when yMax < 0)
    if ((aFin && !aIn && !bFin) || (!aFin && bFin && !bIn)) {
      flush();
      if (!canSubdivide || depth >= 6) return;
      extraEvalBudget -= 1;
      const m = (a + b) / 2;
      const ym = evalAt(m);
      if (inView(ym)) {
        processInterval(a, ya, m, ym, depth + 1, true);
        processInterval(m, ym, b, yb, depth + 1, true);
      } else if (Number.isFinite(ym)) {
        const finY = aFin ? ya : yb;
        const distOld = finY < yMin ? yMin - finY : finY - yMax;
        const distMid = ym < yMin ? yMin - ym : ym - yMax;
        if (distMid < distOld) {
          processInterval(a, ya, m, ym, depth + 1, true);
          processInterval(m, ym, b, yb, depth + 1, true);
        }
      } else if (aFin) {
        processInterval(a, ya, m, ym, depth + 1, true);
      } else {
        processInterval(m, ym, b, yb, depth + 1, true);
      }
      return;
    }

    // 5. One endpoint is NaN and the other is inside the viewport (domain boundary or asymptote)
    if (aFin !== bFin) {
      if (canSubdivide) {
        extraEvalBudget -= 1;
        const m = (a + b) / 2;
        const ym = evalAt(m);
        processInterval(a, ya, m, ym, depth + 1, true);
        processInterval(m, ym, b, yb, depth + 1, true);
        return;
      }
      if (aIn) {
        pushPoint(a, ya);
        flush();
      } else if (bIn) {
        flush();
        pushPoint(b, yb);
      }
      return;
    }

    // 6. Both finite, one in-view and one out-of-view (viewport crossing or asymptote)
    if (aIn !== bIn) {
      if (canSubdivide) {
        extraEvalBudget -= 1;
        const m = (a + b) / 2;
        const ym = evalAt(m);
        processInterval(a, ya, m, ym, depth + 1, true);
        processInterval(m, ym, b, yb, depth + 1, true);
        return;
      }
      if (aIn) {
        emitCrossing(a, ya, b, yb, true);
      } else {
        emitCrossing(b, yb, a, ya, false);
      }
      return;
    }

    // 7. Both endpoints are inside [yMin, yMax]
    const dy = Math.abs(yb - ya);
    if (dy > ySpan * 0.25 && canSubdivide) {
      extraEvalBudget -= 1;
      const m = (a + b) / 2;
      const ym = evalAt(m);
      processInterval(a, ya, m, ym, depth + 1, true);
      processInterval(m, ym, b, yb, depth + 1, true);
      return;
    }

    // Inside an already-flagged suspicious interval, probe midpoint once to catch thin poles
    if (suspicious && canSubdivide && depth < 8) {
      extraEvalBudget -= 1;
      const m = (a + b) / 2;
      const ym = evalAt(m);
      const midDeviation = Number.isFinite(ym)
        ? Math.abs(ym - (ya + yb) / 2)
        : Number.POSITIVE_INFINITY;
      const nonMonotone = Number.isFinite(ym) && (ym < Math.min(ya, yb) || ym > Math.max(ya, yb));
      if (
        !inView(ym) ||
        midDeviation > ySpan * 0.08 ||
        (nonMonotone && midDeviation > ySpan * 0.005)
      ) {
        processInterval(a, ya, m, ym, depth + 1, true);
        processInterval(m, ym, b, yb, depth + 1, true);
        return;
      }
      pushPoint(a, ya);
      pushPoint(m, ym);
      pushPoint(b, yb);
      return;
    }

    // Leaf discontinuity check: a large jump across a microscopic interval is a discontinuity
    if (dy > ySpan * 0.3) {
      pushPoint(a, ya);
      flush();
      pushPoint(b, yb);
      return;
    }

    pushPoint(a, ya);
    pushPoint(b, yb);
  };

  for (let i = 0; i < count; i += 1) {
    const a = xs[i];
    const ya = ys[i];
    const b = xs[i + 1];
    const yb = ys[i + 1];

    let suspicious = false;
    if (inView(ya) && inView(yb)) {
      const dyCurr = yb - ya;
      const prevY = i > 0 ? ys[i - 1] : Number.NaN;
      const nextY = i + 2 <= count ? ys[i + 2] : Number.NaN;
      const dyPrev = Number.isFinite(prevY) ? ya - prevY : Number.NaN;
      const dyNext = Number.isFinite(nextY) ? nextY - yb : Number.NaN;

      if (Number.isFinite(dyPrev) && Number.isFinite(dyNext)) {
        // Odd pole signature: neighbors move in the same direction, current step jumps opposite
        if (dyPrev * dyNext > 0 && dyCurr * dyPrev < 0 && Math.abs(dyCurr) > ySpan * 1e-4) {
          suspicious = true;
        }
        // Even pole / sharp peak signature: turning point with non-trivial slope
        const maxSide = Math.max(Math.abs(dyPrev), Math.abs(dyNext));
        if (dyPrev * dyNext < 0 && maxSide > ySpan * 1e-3) {
          suspicious = true;
        }
      } else if (Number.isFinite(dyPrev)) {
        if (dyCurr * dyPrev < 0 && Math.abs(dyCurr) > Math.abs(dyPrev) * 2 && Math.abs(dyCurr) > ySpan * 0.05) {
          suspicious = true;
        }
      } else if (Number.isFinite(dyNext)) {
        if (dyCurr * dyNext < 0 && Math.abs(dyCurr) > Math.abs(dyNext) * 2 && Math.abs(dyCurr) > ySpan * 0.05) {
          suspicious = true;
        }
      }
    }

    processInterval(a, ya, b, yb, 0, suspicious);
  }

  flush();
  return polylines;
}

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

function autoFitGeometryViewBox(
  points: GeometryPoint[],
  circles: GeometryCircle[],
  gridStep?: number,
): [number, number, number, number] {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }

  for (const c of circles) {
    if (c.cx - c.r < minX) minX = c.cx - c.r;
    if (c.cy - c.r < minY) minY = c.cy - c.r;
    if (c.cx + c.r > maxX) maxX = c.cx + c.r;
    if (c.cy + c.r > maxY) maxY = c.cy + c.r;
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
    return [0, 0, 260, 180];
  }

  const rawW = maxX - minX;
  const rawH = maxY - minY;
  const maxSpan = Math.max(rawW, rawH);

  // Snap outward to whole grid cells when grid paper is enabled at a reasonable density
  if (
    gridStep !== undefined &&
    gridStep > 0 &&
    maxSpan / gridStep <= 60 &&
    gridStep <= Math.max(maxSpan * 2, 1)
  ) {
    const cleanGrid = (n: number): number => {
      const rounded = Math.round(n * 1e9) / 1e9;
      return Math.abs(rounded) < 1e-9 ? 0 : rounded;
    };
    const gx0 = cleanGrid((Math.floor(minX / gridStep + 1e-9) - 1) * gridStep);
    const gy0 = cleanGrid((Math.floor(minY / gridStep + 1e-9) - 1) * gridStep);
    const gx1 = cleanGrid((Math.ceil(maxX / gridStep - 1e-9) + 1) * gridStep);
    const gy1 = cleanGrid((Math.ceil(maxY / gridStep - 1e-9) + 1) * gridStep);
    return [gx0, gy0, cleanGrid(gx1 - gx0), cleanGrid(gy1 - gy0)];
  }

  // Degenerate single point (or coincident points with no circles)
  if (maxSpan < 1e-6) {
    return [minX - 1, minY - 1, 2, 2];
  }

  const pad = maxSpan * 0.18;
  const step = Math.pow(10, Math.floor(Math.log10(maxSpan)) - 4);
  const clean = (n: number): number => {
    const rounded = Math.round(n / step) * step;
    return Math.abs(rounded) < step * 0.5 ? 0 : Number(rounded.toPrecision(12));
  };

  return [
    clean(minX - pad),
    clean(minY - pad),
    clean(rawW + pad * 2),
    clean(rawH + pad * 2),
  ];
}

function parseGridValue(raw: string): { ok: true; grid: number | undefined } | { ok: false } {
  const lower = raw.trim().toLowerCase();
  if (lower === 'true' || lower === 'on' || lower === 'yes') {
    return { ok: true, grid: 1 };
  }
  if (lower === 'false' || lower === 'off' || lower === 'no' || lower === 'none') {
    return { ok: true, grid: undefined };
  }
  const n = parseFiniteNumber(raw);
  if (n === null || n <= 0 || n > 1e6) {
    return { ok: false };
  }
  return { ok: true, grid: n };
}

function parseSegmentTicks(raw: unknown): 1 | 2 | 3 | null {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim()) : Number.NaN;
  if (n === 1 || n === 2 || n === 3) return n;
  return null;
}

function parseGeometryFromJson(
  obj: Record<string, unknown>,
): ParsedGeometryDiagram | DiagramParseError {
  const title = typeof obj.title === 'string' ? obj.title.trim() : '';
  let explicitView: [number, number, number, number] | null = null;
  if (Array.isArray(obj.view) && obj.view.length === 4) {
    const nums = obj.view.map(Number);
    if (nums.every(Number.isFinite) && nums[2] > 0 && nums[3] > 0) {
      explicitView = [nums[0], nums[1], nums[2], nums[3]];
    }
  }

  let grid: number | undefined;
  if (obj.grid !== undefined && obj.grid !== null && obj.grid !== false) {
    if (obj.grid === true) {
      grid = 1;
    } else if (typeof obj.grid === 'number' && Number.isFinite(obj.grid) && obj.grid > 0 && obj.grid <= 1e6) {
      grid = obj.grid;
    } else if (typeof obj.grid === 'string') {
      const parsedGrid = parseGridValue(obj.grid);
      if (!parsedGrid.ok) {
        return { ok: false, kind: 'geometry', error: `Некорректный шаг сетки grid: «${obj.grid}»` };
      }
      grid = parsedGrid.grid;
    } else {
      return { ok: false, kind: 'geometry', error: 'Некорректный параметр сетки grid' };
    }
  }

  const points: GeometryPoint[] = [];
  const pointMap: Record<string, GeometryPoint> = {};
  const rawPoints = Array.isArray(obj.points) ? obj.points : [];
  for (const item of rawPoints.slice(0, MAX_POINTS)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const name = typeof rec.name === 'string' ? rec.name.trim() : '';
    const x = Number(rec.x);
    const y = Number(rec.y);
    if (!name || !Number.isFinite(x) || !Number.isFinite(y)) continue;
    const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : undefined;
    const pt: GeometryPoint = { name, x, y, ...(label ? { label } : {}) };
    points.push(pt);
    pointMap[name] = pt;
  }

  const segments: GeometrySegment[] = [];
  const rawSegments = Array.isArray(obj.segments) ? obj.segments : [];
  for (const item of rawSegments.slice(0, MAX_PRIMITIVES)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const from = typeof rec.from === 'string' ? rec.from.trim() : '';
    const to = typeof rec.to === 'string' ? rec.to.trim() : '';
    if (!pointMap[from] || !pointMap[to]) continue;
    const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : undefined;
    let ticks: 1 | 2 | 3 | undefined;
    if (rec.ticks !== undefined && rec.ticks !== null) {
      const t = parseSegmentTicks(rec.ticks);
      if (t === null) {
        return { ok: false, kind: 'geometry', error: `Некорректное число штрихов ticks: «${String(rec.ticks)}»` };
      }
      ticks = t;
    }
    const dashed = Boolean(rec.dashed);
    const arrow = Boolean(rec.arrow);
    segments.push({
      from,
      to,
      ...(label ? { label } : {}),
      ...(dashed ? { dashed: true } : {}),
      ...(ticks ? { ticks } : {}),
      ...(arrow ? { arrow: true } : {}),
    });
  }

  const polygons: GeometryPolygon[] = [];
  const rawPolygons = Array.isArray(obj.polygons) ? obj.polygons : [];
  for (const item of rawPolygons.slice(0, MAX_PRIMITIVES)) {
    if (Array.isArray(item)) {
      const verts = item
        .filter((v): v is string => typeof v === 'string' && Boolean(pointMap[v.trim()]))
        .map((v) => v.trim());
      if (verts.length >= 3) polygons.push({ vertices: verts });
    } else if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      const verts = Array.isArray(rec.vertices)
        ? rec.vertices
            .filter((v): v is string => typeof v === 'string' && Boolean(pointMap[v.trim()]))
            .map((v) => v.trim())
        : [];
      if (verts.length >= 3) {
        polygons.push({ vertices: verts, ...(rec.fill ? { fill: true } : {}) });
      }
    }
  }

  const circles: GeometryCircle[] = [];
  const rawCircles = Array.isArray(obj.circles) ? obj.circles : [];
  for (const item of rawCircles.slice(0, MAX_PRIMITIVES)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const r = Number(rec.r);
    if (!Number.isFinite(r) || r <= 0) continue;
    const centerName = typeof rec.center === 'string' ? rec.center.trim() : undefined;
    const cx = centerName && pointMap[centerName] ? pointMap[centerName].x : Number(rec.cx);
    const cy = centerName && pointMap[centerName] ? pointMap[centerName].y : Number(rec.cy);
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) continue;
    const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : undefined;
    const dashed = Boolean(rec.dashed);
    circles.push({
      centerName,
      cx,
      cy,
      r,
      ...(label ? { label } : {}),
      ...(dashed ? { dashed: true } : {}),
    });
  }

  const rightAngles: GeometryRightAngle[] = [];
  const rawRights = Array.isArray(obj.rightAngles) ? obj.rightAngles : [];
  for (const item of rawRights.slice(0, MAX_PRIMITIVES)) {
    if (Array.isArray(item) && item.length === 3) {
      const [a, b, c] = item.map((v) => String(v).trim());
      if (pointMap[a] && pointMap[b] && pointMap[c]) rightAngles.push({ a, b, c });
    }
  }

  const angles: GeometryAngle[] = [];
  const rawAngles = Array.isArray(obj.angles) ? obj.angles : [];
  for (const item of rawAngles.slice(0, MAX_PRIMITIVES)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const a = typeof rec.a === 'string' ? rec.a.trim() : '';
    const b = typeof rec.b === 'string' ? rec.b.trim() : '';
    const c = typeof rec.c === 'string' ? rec.c.trim() : '';
    if (!pointMap[a] || !pointMap[b] || !pointMap[c]) continue;
    const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : undefined;
    angles.push({ a, b, c, ...(label ? { label } : {}) });
  }

  if (points.length === 0 && circles.length === 0) {
    return { ok: false, kind: 'geometry', error: 'Добавьте точки или окружность для чертежа' };
  }

  return {
    ok: true,
    kind: 'geometry',
    title,
    viewBox: explicitView ?? autoFitGeometryViewBox(points, circles, grid),
    ...(grid !== undefined ? { grid } : {}),
    points,
    pointMap,
    segments,
    polygons,
    circles,
    rightAngles,
    angles,
  };
}

export function parseGeometryDiagram(source: string): ParsedGeometryDiagram | DiagramParseError {
  if (typeof source !== 'string' || !source.trim()) {
    return { ok: false, kind: 'geometry', error: 'Пустое описание чертежа' };
  }

  const trimmed = source.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parseGeometryFromJson(parsed as Record<string, unknown>);
      }
      return { ok: false, kind: 'geometry', error: 'Некорректный JSON чертежа' };
    } catch {
      return { ok: false, kind: 'geometry', error: 'Некорректный JSON чертежа' };
    }
  }

  let title = '';
  let explicitView: [number, number, number, number] | null = null;
  let grid: number | undefined;
  const points: GeometryPoint[] = [];
  const pointMap: Record<string, GeometryPoint> = {};
  const segments: GeometrySegment[] = [];
  const polygons: GeometryPolygon[] = [];
  const circles: GeometryCircle[] = [];
  const pendingCircles: Array<{ centerName: string; r: number; label?: string; dashed?: boolean }> = [];
  const rightAngles: GeometryRightAngle[] = [];
  const angles: GeometryAngle[] = [];

  const lines = trimmed.replace(/\r\n?/g, '\n').split('\n');
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;

    const colon = line.indexOf(':');
    if (colon === -1) {
      return {
        ok: false,
        kind: 'geometry',
        error: `Непонятная строка в чертеже: «${line.slice(0, 40)}»`,
      };
    }

    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();

    if (key === 'title' || key === 'caption') {
      title = val.replace(/^["']|["']$/g, '').trim();
    } else if (key === 'grid') {
      const parsedGrid = parseGridValue(val);
      if (!parsedGrid.ok) {
        return { ok: false, kind: 'geometry', error: `Некорректный шаг сетки grid: «${val}»` };
      }
      grid = parsedGrid.grid;
    } else if (key === 'view' || key === 'viewbox') {
      const parts = val.split(/[\s,]+/).filter(Boolean);
      if (parts.length !== 4) {
        return { ok: false, kind: 'geometry', error: `Некорректная область view: «${val}»` };
      }
      const nums = parts.map(parseFiniteNumber);
      if (nums.some((n) => n === null) || (nums[2] as number) <= 0 || (nums[3] as number) <= 0) {
        return { ok: false, kind: 'geometry', error: `Некорректная область view: «${val}»` };
      }
      explicitView = [
        nums[0] as number,
        nums[1] as number,
        nums[2] as number,
        nums[3] as number,
      ];
    } else if (key === 'point' || key === 'pt') {
      if (points.length >= MAX_POINTS) continue;
      const { rest, quote } = stripQuoted(val);
      const cleaned = rest.replace(/[(),]/g, ' ');
      const parts = cleaned.split(/\s+/).filter(Boolean);
      if (parts.length < 3) {
        return { ok: false, kind: 'geometry', error: `Укажите имя и координаты точки: «${val}»` };
      }
      const name = parts[0];
      const x = parseFiniteNumber(parts[1]);
      const y = parseFiniteNumber(parts[2]);
      if (x === null || y === null) {
        return { ok: false, kind: 'geometry', error: `Некорректные координаты точки ${name}` };
      }
      const pt: GeometryPoint = { name, x, y, ...(quote ? { label: quote } : {}) };
      if (!pointMap[name]) points.push(pt);
      else {
        const idx = points.findIndex((p) => p.name === name);
        if (idx >= 0) points[idx] = pt;
      }
      pointMap[name] = pt;
    } else if (key === 'segment' || key === 'seg' || key === 'dashed' || key === 'vector') {
      if (segments.length >= MAX_PRIMITIVES) continue;
      const { rest, quote } = stripQuoted(val);
      const parts = rest.split(/\s+/).filter(Boolean);
      if (parts.length < 2) {
        return { ok: false, kind: 'geometry', error: `Укажите две вершины отрезка: «${val}»` };
      }
      const [from, to] = parts;
      let dashed = key === 'dashed';
      let arrow = key === 'vector';
      let ticks: 1 | 2 | 3 | undefined;

      for (const rawMod of parts.slice(2)) {
        const mod = rawMod.toLowerCase();
        if (mod === 'dashed') {
          dashed = true;
        } else if (mod === 'arrow') {
          arrow = true;
        } else if (mod.startsWith('ticks=') || mod.startsWith('tick=')) {
          const valPart = mod.slice(mod.indexOf('=') + 1);
          const parsedTicks = parseSegmentTicks(valPart);
          if (parsedTicks === null) {
            return {
              ok: false,
              kind: 'geometry',
              error: `Некорректный модификатор отрезка «${rawMod}» (допустимо ticks=1, ticks=2 или ticks=3)`,
            };
          }
          ticks = parsedTicks;
        } else {
          return {
            ok: false,
            kind: 'geometry',
            error: `Неизвестный модификатор отрезка: «${rawMod}»`,
          };
        }
      }

      segments.push({
        from,
        to,
        ...(quote ? { label: quote } : {}),
        ...(dashed ? { dashed: true } : {}),
        ...(ticks ? { ticks } : {}),
        ...(arrow ? { arrow: true } : {}),
      });
    } else if (key === 'polygon' || key === 'poly') {
      if (polygons.length >= MAX_PRIMITIVES) continue;
      const rawTokens = val.split(/[\s,]+/).filter(Boolean);
      let fill = false;
      const verts: string[] = [];
      for (const tok of rawTokens) {
        if (tok.toLowerCase() === 'fill') {
          fill = true;
        } else {
          verts.push(tok);
        }
      }
      if (verts.length < 3) {
        return { ok: false, kind: 'geometry', error: `Для многоугольника нужно минимум 3 точки` };
      }
      polygons.push({ vertices: verts, ...(fill ? { fill: true } : {}) });
    } else if (key === 'circle') {
      if (circles.length + pendingCircles.length >= MAX_PRIMITIVES) continue;
      const { rest, quote } = stripQuoted(val);
      const rawParts = rest.replace(/[(),]/g, ' ').split(/\s+/).filter(Boolean);
      let dashed = false;
      const parts: string[] = [];
      for (const tok of rawParts) {
        if (tok.toLowerCase() === 'dashed') {
          dashed = true;
        } else {
          parts.push(tok);
        }
      }
      if (parts.length === 2) {
        const centerName = parts[0];
        const r = parseFiniteNumber(parts[1]);
        if (!centerName || r === null || r <= 0) {
          return { ok: false, kind: 'geometry', error: `Некорректная окружность: «${val}»` };
        }
        pendingCircles.push({
          centerName,
          r,
          ...(quote ? { label: quote } : {}),
          ...(dashed ? { dashed: true } : {}),
        });
      } else if (parts.length === 3) {
        const cx = parseFiniteNumber(parts[0]);
        const cy = parseFiniteNumber(parts[1]);
        const r = parseFiniteNumber(parts[2]);
        if (cx === null || cy === null || r === null || r <= 0) {
          return { ok: false, kind: 'geometry', error: `Некорректная окружность: «${val}»` };
        }
        circles.push({
          cx,
          cy,
          r,
          ...(quote ? { label: quote } : {}),
          ...(dashed ? { dashed: true } : {}),
        });
      } else {
        return { ok: false, kind: 'geometry', error: `Некорректная окружность: «${val}»` };
      }
    } else if (key === 'right-angle' || key === 'right_angle' || key === 'rightangle') {
      if (rightAngles.length >= MAX_PRIMITIVES) continue;
      const parts = val.split(/[\s,]+/).filter(Boolean);
      if (parts.length !== 3) {
        return { ok: false, kind: 'geometry', error: `Укажите 3 точки для прямого угла: «${val}»` };
      }
      rightAngles.push({ a: parts[0], b: parts[1], c: parts[2] });
    } else if (key === 'angle') {
      if (angles.length >= MAX_PRIMITIVES) continue;
      const { rest, quote } = stripQuoted(val);
      const parts = rest.split(/[\s,]+/).filter(Boolean);
      if (parts.length !== 3) {
        return { ok: false, kind: 'geometry', error: `Укажите 3 точки для угла: «${val}»` };
      }
      angles.push({ a: parts[0], b: parts[1], c: parts[2], ...(quote ? { label: quote } : {}) });
    } else {
      return {
        ok: false,
        kind: 'geometry',
        error: `Неизвестный параметр чертежа: «${key}»`,
      };
    }
  }

  // Resolve named-center circles after all points have been read
  for (const pending of pendingCircles) {
    const center = pointMap[pending.centerName];
    if (!center) {
      return {
        ok: false,
        kind: 'geometry',
        error: `Не найдена точка центра окружности «${pending.centerName}»`,
      };
    }
    circles.push({
      centerName: pending.centerName,
      cx: center.x,
      cy: center.y,
      r: pending.r,
      ...(pending.label ? { label: pending.label } : {}),
      ...(pending.dashed ? { dashed: true } : {}),
    });
  }

  // Filter references to ensure all referenced vertices exist
  const validSegments = segments.filter((s) => pointMap[s.from] && pointMap[s.to]);
  const validPolygons = polygons
    .map((poly) => ({
      vertices: poly.vertices.filter((v) => Boolean(pointMap[v])),
      ...(poly.fill ? { fill: true } : {}),
    }))
    .filter((poly) => poly.vertices.length >= 3);
  const validRightAngles = rightAngles.filter(
    (ra) => pointMap[ra.a] && pointMap[ra.b] && pointMap[ra.c],
  );
  const validAngles = angles.filter(
    (ang) => pointMap[ang.a] && pointMap[ang.b] && pointMap[ang.c],
  );

  if (points.length === 0 && circles.length === 0) {
    return { ok: false, kind: 'geometry', error: 'Добавьте точки или окружность для чертежа' };
  }

  return {
    ok: true,
    kind: 'geometry',
    title,
    viewBox: explicitView ?? autoFitGeometryViewBox(points, circles, grid),
    ...(grid !== undefined ? { grid } : {}),
    points,
    pointMap,
    segments: validSegments,
    polygons: validPolygons,
    circles,
    rightAngles: validRightAngles,
    angles: validAngles,
  };
}

// ---------------------------------------------------------------------------
// Number line parser (`kind: 'numberline'`)
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Bar & line chart parser (`kind: 'chart'`)
// ---------------------------------------------------------------------------

function parseBooleanFlag(raw: string): boolean | null {
  const lower = raw.trim().toLowerCase();
  if (lower === 'true' || lower === 'yes' || lower === 'on' || lower === '1') return true;
  if (lower === 'false' || lower === 'no' || lower === 'off' || lower === '0') return false;
  return null;
}

function parseChartDatum(raw: string): ChartDatum | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let label = '';
  let valStr = '';

  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    const quoteChar = trimmed[0];
    const closeIdx = trimmed.indexOf(quoteChar, 1);
    if (closeIdx === -1) return null;
    label = trimmed.slice(1, closeIdx).trim();
    valStr = trimmed.slice(closeIdx + 1).trim();
    if (valStr.startsWith(',') || valStr.startsWith(';')) {
      valStr = valStr.slice(1).trim();
    }
  } else if (trimmed.includes(';')) {
    const idx = trimmed.lastIndexOf(';');
    label = trimmed.slice(0, idx).trim();
    valStr = trimmed.slice(idx + 1).trim();
  } else if (trimmed.includes(',')) {
    const firstComma = trimmed.indexOf(',');
    const rightFirst = trimmed.slice(firstComma + 1).trim();
    const lastComma = trimmed.lastIndexOf(',');
    // Handle `Янв, 12,5` (label + Russian decimal comma) before falling back to last comma
    if (parseFiniteNumber(rightFirst) !== null) {
      label = trimmed.slice(0, firstComma).trim();
      valStr = rightFirst;
    } else {
      label = trimmed.slice(0, lastComma).trim();
      valStr = trimmed.slice(lastComma + 1).trim();
    }
  } else {
    const ws = /^(.+?)\s+([+\-−–—]?\d+(?:[.,]\d+)?)$/.exec(trimmed);
    if (!ws) return null;
    label = ws[1].trim();
    valStr = ws[2].trim();
  }

  label = label.replace(/^["']|["']$/g, '').trim();
  if (!label || label.length > 60) return null;
  const value = parseFiniteNumber(valStr);
  if (value === null || Math.abs(value) > 1e9) return null;
  return { label, value };
}

function parseChartDataTuples(raw: string): ChartDatum[] | null {
  const items: ChartDatum[] = [];
  let i = 0;
  const n = raw.length;

  while (i < n) {
    while (i < n && /[\s,;]/.test(raw[i])) i += 1;
    if (i >= n) break;
    if (raw[i] !== '(') return null;
    i += 1;

    let inner = '';
    let inQuote: '"' | "'" | null = null;
    let closed = false;
    while (i < n) {
      const ch = raw[i];
      if (inQuote) {
        inner += ch;
        if (ch === inQuote) inQuote = null;
        i += 1;
        continue;
      }
      if (ch === '"' || ch === "'") {
        inQuote = ch;
        inner += ch;
        i += 1;
        continue;
      }
      if (ch === ')') {
        closed = true;
        i += 1;
        break;
      }
      inner += ch;
      i += 1;
    }

    if (!closed || inQuote) return null;
    const datum = parseChartDatum(inner);
    if (!datum) return null;
    items.push(datum);
    if (items.length >= MAX_POINTS) break;
  }

  return items.length > 0 ? items : null;
}

function niceChartStep(span: number): number {
  const rough = span / 5;
  if (!Number.isFinite(rough) || rough <= 0) return 1;
  const mag = Math.pow(10, Math.floor(Math.log10(rough)));
  const norm = rough / mag;
  if (norm <= 1.2) return 1 * mag;
  if (norm <= 2.4) return 2 * mag;
  if (norm <= 5.5) return 5 * mag;
  return 10 * mag;
}

function computeAutoChartYRange(items: ChartDatum[], chartType: ChartSubtype): [number, number] {
  const values = items.map((d) => d.value);
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);

  const clean = (v: number): number => {
    const rounded = Math.round(v * 1e9) / 1e9;
    return Math.abs(rounded) < 1e-9 ? 0 : rounded;
  };

  if (chartType === 'bar') {
    const lo = Math.min(0, minVal);
    const hi = Math.max(0, maxVal);
    if (Math.abs(hi - lo) < 1e-9) return [0, 1];
    const span = hi - lo;
    const step = niceChartStep(span);
    const yMin = lo < 0 ? clean(Math.floor((lo - span * 0.12) / step) * step) : 0;
    const yMax = hi > 0 ? clean(Math.ceil((hi + span * 0.12) / step) * step) : 0;
    return yMin < yMax ? [yMin, yMax] : [yMin, yMin + 1];
  }

  // Line chart
  if (Math.abs(maxVal - minVal) < 1e-9) {
    if (Math.abs(maxVal) < 1e-9) return [0, 1];
    if (maxVal > 0) return [0, clean(Math.ceil(maxVal * 1.25))];
    return [clean(Math.floor(minVal * 1.25)), 0];
  }
  const span = maxVal - minVal;
  const rawLo = minVal >= 0 && minVal <= maxVal * 0.35 ? 0 : minVal - span * 0.12;
  const rawHi = maxVal + span * 0.12;
  const step = niceChartStep(rawHi - rawLo);
  const yMin = rawLo === 0 ? 0 : clean(Math.floor(rawLo / step) * step);
  const yMax = clean(Math.ceil(rawHi / step) * step);
  return yMin < yMax ? [yMin, yMax] : [yMin, yMin + 1];
}

function parseChartFromJson(
  obj: Record<string, unknown>,
): ParsedChartDiagram | DiagramParseError {
  const title = typeof obj.title === 'string' ? obj.title.trim() : '';
  const rawSubtype =
    typeof obj.chart === 'string'
      ? obj.chart.trim().toLowerCase()
      : typeof obj.type === 'string'
        ? obj.type.trim().toLowerCase()
        : 'bar';
  if (rawSubtype !== 'bar' && rawSubtype !== 'line') {
    return { ok: false, kind: 'chart', error: `Некорректный тип диаграммы: «${rawSubtype}» (ожидается bar или line)` };
  }
  const chartType: ChartSubtype = rawSubtype;

  const xLabel =
    typeof obj.xLabel === 'string' && obj.xLabel.trim()
      ? obj.xLabel.trim()
      : typeof obj['x-label'] === 'string' && (obj['x-label'] as string).trim()
        ? (obj['x-label'] as string).trim()
        : undefined;
  const yLabel =
    typeof obj.yLabel === 'string' && obj.yLabel.trim()
      ? obj.yLabel.trim()
      : typeof obj['y-label'] === 'string' && (obj['y-label'] as string).trim()
        ? (obj['y-label'] as string).trim()
        : undefined;

  let explicitYRange: [number, number] | null = null;
  const rawYRange = obj.yRange ?? obj['y-range'] ?? obj.y;
  if (rawYRange !== undefined) {
    if (typeof rawYRange === 'string') {
      const r = parseRange(rawYRange);
      if (!r) return { ok: false, kind: 'chart', error: 'Некорректный диапазон y-range' };
      explicitYRange = r;
    } else if (Array.isArray(rawYRange) && rawYRange.length === 2) {
      const a = Number(rawYRange[0]);
      const b = Number(rawYRange[1]);
      if (!Number.isFinite(a) || !Number.isFinite(b) || a >= b) {
        return { ok: false, kind: 'chart', error: 'Некорректный диапазон y-range' };
      }
      explicitYRange = [a, b];
    } else {
      return { ok: false, kind: 'chart', error: 'Некорректный диапазон y-range' };
    }
  }

  const showValues = Boolean(obj.values ?? obj.showValues);
  const rawItems = Array.isArray(obj.items) ? obj.items : Array.isArray(obj.data) ? obj.data : [];
  const items: ChartDatum[] = [];
  for (const entry of rawItems.slice(0, MAX_POINTS)) {
    if (typeof entry === 'string') {
      const d = parseChartDatum(entry);
      if (!d) return { ok: false, kind: 'chart', error: `Некорректная точка диаграммы: «${entry}»` };
      items.push(d);
    } else if (Array.isArray(entry) && entry.length === 2) {
      const label = String(entry[0] ?? '').trim();
      const value = Number(entry[1]);
      if (!label || !Number.isFinite(value)) {
        return { ok: false, kind: 'chart', error: 'Некорректный элемент данных диаграммы' };
      }
      items.push({ label, value });
    } else if (entry && typeof entry === 'object') {
      const rec = entry as Record<string, unknown>;
      const label = typeof rec.label === 'string' ? rec.label.trim() : '';
      const value = Number(rec.value);
      if (!label || !Number.isFinite(value)) {
        return { ok: false, kind: 'chart', error: 'Некорректный элемент данных диаграммы' };
      }
      items.push({ label, value });
    }
  }

  if (items.length === 0) {
    return { ok: false, kind: 'chart', error: 'Добавьте хотя бы одно значение для диаграммы' };
  }

  const yRange = explicitYRange ?? computeAutoChartYRange(items, chartType);
  return {
    ok: true,
    kind: 'chart',
    chartType,
    title,
    ...(xLabel ? { xLabel } : {}),
    ...(yLabel ? { yLabel } : {}),
    yRange,
    yTicks: computeNiceTicks(yRange[0], yRange[1], 6),
    showValues,
    items,
  };
}

export function parseChartDiagram(source: string): ParsedChartDiagram | DiagramParseError {
  if (typeof source !== 'string' || !source.trim()) {
    return { ok: false, kind: 'chart', error: 'Пустое описание диаграммы' };
  }

  const trimmed = source.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parseChartFromJson(parsed as Record<string, unknown>);
      }
      return { ok: false, kind: 'chart', error: 'Некорректный JSON диаграммы' };
    } catch {
      return { ok: false, kind: 'chart', error: 'Некорректный JSON диаграммы' };
    }
  }

  let title = '';
  let chartType: ChartSubtype = 'bar';
  let xLabel: string | undefined;
  let yLabel: string | undefined;
  let explicitYRange: [number, number] | null = null;
  let showValues = false;
  const items: ChartDatum[] = [];

  const lines = trimmed.replace(/\r\n?/g, '\n').split('\n');
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;

    const colon = line.indexOf(':');
    if (colon === -1) {
      return {
        ok: false,
        kind: 'chart',
        error: `Непонятная строка в диаграмме: «${line.slice(0, 40)}»`,
      };
    }

    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();

    if (key === 'title' || key === 'caption') {
      title = val.replace(/^["']|["']$/g, '').trim();
    } else if (key === 'chart' || key === 'type') {
      const lower = val.toLowerCase();
      if (lower !== 'bar' && lower !== 'line') {
        return {
          ok: false,
          kind: 'chart',
          error: `Некорректный тип диаграммы «${val}» (укажите bar или line)`,
        };
      }
      chartType = lower;
    } else if (key === 'x-label' || key === 'xlabel') {
      xLabel = val.replace(/^["']|["']$/g, '').trim() || undefined;
    } else if (key === 'y-label' || key === 'ylabel') {
      yLabel = val.replace(/^["']|["']$/g, '').trim() || undefined;
    } else if (key === 'y-range' || key === 'yrange' || key === 'y') {
      const r = parseRange(val);
      if (!r) {
        return { ok: false, kind: 'chart', error: `Некорректный диапазон y-range: «${val}»` };
      }
      explicitYRange = r;
    } else if (key === 'values' || key === 'show-values' || key === 'showvalues') {
      const parsedBool = parseBooleanFlag(val);
      if (parsedBool === null) {
        return { ok: false, kind: 'chart', error: `Некорректное значение values: «${val}»` };
      }
      showValues = parsedBool;
    } else if (key === 'bar' || key === 'point' || key === 'pt' || key === 'item') {
      if (items.length >= MAX_POINTS) continue;
      const d = parseChartDatum(val);
      if (!d) {
        return { ok: false, kind: 'chart', error: `Некорректное значение диаграммы: «${val}»` };
      }
      items.push(d);
    } else if (key === 'data') {
      const parsedTuples = parseChartDataTuples(val);
      if (!parsedTuples) {
        return { ok: false, kind: 'chart', error: `Некорректный список data: «${val}»` };
      }
      for (const d of parsedTuples) {
        if (items.length < MAX_POINTS) items.push(d);
      }
    } else {
      return {
        ok: false,
        kind: 'chart',
        error: `Неизвестный параметр диаграммы: «${key}»`,
      };
    }
  }

  if (items.length === 0) {
    return {
      ok: false,
      kind: 'chart',
      error: 'Добавьте хотя бы один столбец (bar:), точку (point:) или список data:',
    };
  }

  const yRange = explicitYRange ?? computeAutoChartYRange(items, chartType);
  return {
    ok: true,
    kind: 'chart',
    chartType,
    title,
    ...(xLabel ? { xLabel } : {}),
    ...(yLabel ? { yLabel } : {}),
    yRange,
    yTicks: computeNiceTicks(yRange[0], yRange[1], 6),
    showValues,
    items,
  };
}

export interface GeometryScaleMetrics {
  scale: number;
  strokeWidth: number;
  rightAngleStrokeWidth: number;
  angleStrokeWidth: number;
  pointRadius: number;
  pointOutlineWidth: number;
  labelSize: number;
  labelHaloWidth: number;
  vertexLabelOffset: number;
  segmentLabelOffset: number;
  circleLabelOffset: number;
  rightAngleSize: number;
  angleArcRadius: number;
  angleLabelOffset: number;
  dashLength: number;
  dashGap: number;
}

/**
 * Computes proportional SVG geometry styling metrics from the diagram `viewBox`
 * span so natural-unit figures (e.g. `[0..5]`) and large figures (e.g. `[0..400]`)
 * render with visually identical stroke weights, dots, markers, and label sizes.
 */
export function computeGeometryMetrics(
  viewBox: [number, number, number, number],
): GeometryScaleMetrics {
  const span = Math.max(viewBox[2], viewBox[3], 1e-6);
  const scale = span / 360;
  const strokeWidth = 1.8 * scale;
  return {
    scale,
    strokeWidth,
    rightAngleStrokeWidth: strokeWidth * 0.85,
    angleStrokeWidth: strokeWidth * 0.9,
    pointRadius: 3.4 * scale,
    pointOutlineWidth: 1.5 * scale,
    labelSize: 12.5 * scale,
    labelHaloWidth: 3.2 * scale,
    vertexLabelOffset: 16 * scale,
    segmentLabelOffset: 15 * scale,
    circleLabelOffset: 8 * scale,
    rightAngleSize: 16 * scale,
    angleArcRadius: 28 * scale,
    angleLabelOffset: 15 * scale,
    dashLength: 5 * scale,
    dashGap: 4 * scale,
  };
}

export function parseDiagram(kind: DiagramKind, source: string): ParsedDiagram {
  switch (kind) {
    case 'plot':
      return parsePlotDiagram(source);
    case 'geometry':
      return parseGeometryDiagram(source);
    case 'numberline':
      return parseNumberLineDiagram(source);
    case 'chart':
      return parseChartDiagram(source);
    default: {
      const unknown: string = kind;
      return { ok: false, kind: 'plot', error: `Неизвестный тип схемы: «${unknown}»` };
    }
  }
}
