import { evaluateExpression } from '../expression.ts';
import type { ExpressionAst } from '../expression.ts';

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

export const PLOT_COLORS = ['#1f4fd8', '#2d6a4f', '#8a5300', '#46535c'] as const;

export const MAX_FUNCTIONS = 6;
export const MAX_POINTS = 32;
export const MAX_PRIMITIVES = 48;
export const DEFAULT_SAMPLE_STEPS = 240;

export function parseFiniteNumber(raw: string): number | null {
  const cleaned = raw.trim().replace(',', '.').replace(/[−–—]/g, '-');
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

export function parseRange(raw: string): [number, number] | null {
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

export function stripQuoted(raw: string): { rest: string; quote?: string } {
  const m = raw.match(/^(.*?)(?:\s+"([^"]*)"|\s+'([^']*)')\s*$/);
  if (!m) return { rest: raw.trim() };
  return { rest: m[1].trim(), quote: (m[2] ?? m[3] ?? '').trim() };
}

export function stripLeadingFunctionAssignment(raw: string): string {
  const trimmed = raw.trim();
  const m = trimmed.match(/^(?:y|f\s*\(\s*x\s*\)|g\s*\(\s*x\s*\)|h\s*\(\s*x\s*\))\s*=\s*(.+)$/i);
  return m ? m[1].trim() : trimmed;
}

export function parseBooleanFlag(raw: string): boolean | null {
  const lower = raw.trim().toLowerCase();
  if (lower === 'true' || lower === 'yes' || lower === 'on' || lower === '1') return true;
  if (lower === 'false' || lower === 'no' || lower === 'off' || lower === '0') return false;
  return null;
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
 * Optional `scope` binds extra slider/parameter values alongside `x`.
 */
export function samplePlotFunction(
  ast: ExpressionAst,
  xRange: [number, number],
  yRange: [number, number],
  steps = DEFAULT_SAMPLE_STEPS,
  scope?: Record<string, number>,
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

  const evalScope: Record<string, number> = scope ? { ...scope, x: 0 } : { x: 0 };
  const evalAt = (x: number): number => {
    evalScope.x = x;
    return evaluateExpression(ast, evalScope);
  };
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
