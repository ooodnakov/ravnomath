import { evaluateExpression, parseExpression } from './expression.js';
import type { ExpressionAst } from './expression.js';

export type DiagramKind = 'plot' | 'geometry';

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
}

export interface GeometryPolygon {
  vertices: string[];
}

export interface GeometryCircle {
  centerName?: string;
  cx: number;
  cy: number;
  r: number;
  label?: string;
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
  points: GeometryPoint[];
  pointMap: Record<string, GeometryPoint>;
  segments: GeometrySegment[];
  polygons: GeometryPolygon[];
  circles: GeometryCircle[];
  rightAngles: GeometryRightAngle[];
  angles: GeometryAngle[];
}

export interface DiagramParseError {
  ok: false;
  kind: DiagramKind;
  error: string;
}

export type ParsedDiagram = ParsedPlotDiagram | ParsedGeometryDiagram | DiagramParseError;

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
 * Safely samples an expression AST across `xRange`, breaking polylines on `NaN`,
 * domain holes, vertical asymptotes, and out-of-frame jumps.
 */
export function samplePlotFunction(
  ast: ExpressionAst,
  xRange: [number, number],
  yRange: [number, number],
  steps = DEFAULT_SAMPLE_STEPS,
): Array<Array<[number, number]>> {
  const [xMin, xMax] = xRange;
  const [yMin, yMax] = yRange;
  const ySpan = yMax - yMin;
  const clipLow = yMin - ySpan * 0.4;
  const clipHigh = yMax + ySpan * 0.4;
  const jumpThreshold = ySpan * 1.45;
  const count = Math.max(32, Math.min(600, Math.trunc(steps)));

  const polylines: Array<Array<[number, number]>> = [];
  let current: Array<[number, number]> = [];
  let prevX: number | null = null;
  let prevY: number | null = null;

  const flush = () => {
    if (current.length >= 2) {
      polylines.push(current);
    }
    current = [];
  };

  for (let i = 0; i <= count; i += 1) {
    const x = xMin + ((xMax - xMin) * i) / count;
    const y = evaluateExpression(ast, { x });

    if (!Number.isFinite(y)) {
      flush();
      prevX = null;
      prevY = null;
      continue;
    }

    const inExtendedFrame = y >= clipLow && y <= clipHigh;
    const prevInFrame = prevY !== null && prevY >= clipLow && prevY <= clipHigh;

    if (prevY !== null && prevX !== null && Math.abs(y - prevY) > jumpThreshold) {
      // Discontinuity / vertical asymptote (e.g., 1/x or tan(x))
      flush();
    }

    if (inExtendedFrame) {
      if (current.length === 0 && prevX !== null && prevY !== null && !prevInFrame) {
        // Re-entering frame smoothly from outside without a huge asymptote jump
        if (Math.abs(y - prevY) <= jumpThreshold) {
          const boundY = prevY < clipLow ? clipLow : clipHigh;
          const denom = y - prevY;
          if (Math.abs(denom) > 1e-12) {
            const t = Math.max(0, Math.min(1, (boundY - prevY) / denom));
            current.push([prevX + (x - prevX) * t, boundY]);
          }
        }
      }
      current.push([x, y]);
    } else {
      if (current.length > 0 && prevX !== null && prevY !== null && prevInFrame) {
        // Leaving frame smoothly
        if (Math.abs(y - prevY) <= jumpThreshold) {
          const boundY = y < clipLow ? clipLow : clipHigh;
          const denom = y - prevY;
          if (Math.abs(denom) > 1e-12) {
            const t = Math.max(0, Math.min(1, (boundY - prevY) / denom));
            current.push([prevX + (x - prevX) * t, boundY]);
          }
        }
      }
      flush();
    }

    prevX = x;
    prevY = y;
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

function parsePlotFromJson(obj: Record<string, unknown>): ParsedPlotDiagram | DiagramParseError {
  let xRange: [number, number] = [-5, 5];
  let yRange: [number, number] = [-5, 5];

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
  };
}

function autoFitGeometryViewBox(
  points: GeometryPoint[],
  circles: GeometryCircle[],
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

  const rawW = Math.max(40, maxX - minX);
  const rawH = Math.max(40, maxY - minY);
  const pad = Math.max(28, Math.round(Math.max(rawW, rawH) * 0.16));
  return [
    Math.floor(minX - pad),
    Math.floor(minY - pad),
    Math.ceil(rawW + pad * 2),
    Math.ceil(rawH + pad * 2),
  ];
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
    segments.push({ from, to, ...(label ? { label } : {}), dashed: Boolean(rec.dashed) });
  }

  const polygons: GeometryPolygon[] = [];
  const rawPolygons = Array.isArray(obj.polygons) ? obj.polygons : [];
  for (const item of rawPolygons.slice(0, MAX_PRIMITIVES)) {
    const verts = Array.isArray(item)
      ? item.filter((v): v is string => typeof v === 'string' && Boolean(pointMap[v.trim()])).map((v) => v.trim())
      : [];
    if (verts.length >= 3) polygons.push({ vertices: verts });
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
    circles.push({ centerName, cx, cy, r, ...(label ? { label } : {}) });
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
    viewBox: explicitView ?? autoFitGeometryViewBox(points, circles),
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
  const points: GeometryPoint[] = [];
  const pointMap: Record<string, GeometryPoint> = {};
  const segments: GeometrySegment[] = [];
  const polygons: GeometryPolygon[] = [];
  const circles: GeometryCircle[] = [];
  const pendingCircles: Array<{ centerName: string; r: number; label?: string }> = [];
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
    } else if (key === 'segment' || key === 'seg' || key === 'dashed') {
      if (segments.length >= MAX_PRIMITIVES) continue;
      const { rest, quote } = stripQuoted(val);
      const parts = rest.split(/\s+/).filter(Boolean);
      if (parts.length < 2) {
        return { ok: false, kind: 'geometry', error: `Укажите две вершины отрезка: «${val}»` };
      }
      const [from, to] = parts;
      const dashed = key === 'dashed' || parts.slice(2).some((t) => t.toLowerCase() === 'dashed');
      segments.push({ from, to, ...(quote ? { label: quote } : {}), ...(dashed ? { dashed: true } : {}) });
    } else if (key === 'polygon' || key === 'poly') {
      if (polygons.length >= MAX_PRIMITIVES) continue;
      const verts = val.split(/[\s,]+/).filter(Boolean);
      if (verts.length < 3) {
        return { ok: false, kind: 'geometry', error: `Для многоугольника нужно минимум 3 точки` };
      }
      polygons.push({ vertices: verts });
    } else if (key === 'circle') {
      if (circles.length + pendingCircles.length >= MAX_PRIMITIVES) continue;
      const { rest, quote } = stripQuoted(val);
      const parts = rest.replace(/[(),]/g, ' ').split(/\s+/).filter(Boolean);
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
        });
      } else if (parts.length >= 3) {
        const cx = parseFiniteNumber(parts[0]);
        const cy = parseFiniteNumber(parts[1]);
        const r = parseFiniteNumber(parts[2]);
        if (cx === null || cy === null || r === null || r <= 0) {
          return { ok: false, kind: 'geometry', error: `Некорректная окружность: «${val}»` };
        }
        circles.push({ cx, cy, r, ...(quote ? { label: quote } : {}) });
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
    });
  }

  // Filter references to ensure all referenced vertices exist
  const validSegments = segments.filter((s) => pointMap[s.from] && pointMap[s.to]);
  const validPolygons = polygons
    .map((poly) => ({ vertices: poly.vertices.filter((v) => Boolean(pointMap[v])) }))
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
    viewBox: explicitView ?? autoFitGeometryViewBox(points, circles),
    points,
    pointMap,
    segments: validSegments,
    polygons: validPolygons,
    circles,
    rightAngles: validRightAngles,
    angles: validAngles,
  };
}

export function parseDiagram(kind: DiagramKind, source: string): ParsedDiagram {
  return kind === 'plot' ? parsePlotDiagram(source) : parseGeometryDiagram(source);
}
