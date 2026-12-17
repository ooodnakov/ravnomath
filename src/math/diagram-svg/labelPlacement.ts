import type { GeometryPoint } from '../diagram/shared.ts';

export type SvgTextAnchor = 'start' | 'middle' | 'end';

export interface Box2D {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface PlacedLabel {
  x: number;
  y: number;
  textAnchor: SvgTextAnchor;
  box: Box2D;
}

export interface LabelCandidate {
  x: number;
  y: number;
  textAnchor: SvgTextAnchor;
  box: Box2D;
  clampedDist: number;
  baseCost: number;
}

const WIDE_GLYPHS = new Set('ЖШЩМЮФЫжшщмюфыWM@%—');
const NARROW_GLYPHS = new Set(' .,:;|!ilI1()[]{}\'"');

export function estimateTextWidth(text: string, fontSize: number): number {
  let units = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (NARROW_GLYPHS.has(ch)) {
      units += 0.42;
    } else if (WIDE_GLYPHS.has(ch)) {
      units += 0.82;
    } else if ((ch >= 'А' && ch <= 'Я') || (ch >= 'A' && ch <= 'Z') || ch === 'Ё') {
      units += 0.72;
    } else {
      units += 0.62;
    }
  }
  const scale = fontSize / 11;
  const weighted = units * fontSize + 7 * scale;
  const linear = text.length * 6.6 * scale + 8 * scale;
  return Math.max(fontSize * 0.9, weighted, linear);
}

export function rectOverlapArea(a: Box2D, b: Box2D, pad = 0): number {
  const ox = Math.min(a.x2 + pad, b.x2 + pad) - Math.max(a.x1 - pad, b.x1 - pad);
  if (ox <= 0) return 0;
  const oy = Math.min(a.y2 + pad, b.y2 + pad) - Math.max(a.y1 - pad, b.y1 - pad);
  if (oy <= 0) return 0;
  return ox * oy;
}

export function pointInBox(px: number, py: number, box: Box2D, pad = 0): boolean {
  return px >= box.x1 - pad && px <= box.x2 + pad && py >= box.y1 - pad && py <= box.y2 + pad;
}

export function segmentIntersectsBox(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  box: Box2D,
  pad = 0,
): boolean {
  const minX = box.x1 - pad;
  const maxX = box.x2 + pad;
  const minY = box.y1 - pad;
  const maxY = box.y2 + pad;
  const dx = x2 - x1;
  const dy = y2 - y1;
  let t0 = 0;
  let t1 = 1;
  const p = [-dx, dx, -dy, dy];
  const q = [x1 - minX, maxX - x1, y1 - minY, maxY - y1];
  for (let i = 0; i < 4; i += 1) {
    if (Math.abs(p[i]) < 1e-12) {
      if (q[i] < 0) return false;
    } else {
      const t = q[i] / p[i];
      if (p[i] < 0) {
        if (t > t1) return false;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return false;
        if (t < t1) t1 = t;
      }
    }
  }
  return t0 <= t1;
}

export function buildClampedCandidate(
  anchorX: number,
  baselineY: number,
  anchor: SvgTextAnchor,
  width: number,
  height: number,
  descent: number,
  bounds: Box2D,
  baseCost: number,
): LabelCandidate {
  const rawX1 =
    anchor === 'start' ? anchorX : anchor === 'end' ? anchorX - width : anchorX - width / 2;
  const rawX2 = rawX1 + width;
  const rawY2 = baselineY + descent;
  const rawY1 = rawY2 - height;

  let x1 = rawX1;
  let x2 = rawX2;
  let outAnchor: SvgTextAnchor = anchor;

  if (x2 > bounds.x2) {
    const shift = x2 - bounds.x2;
    x1 -= shift;
    x2 -= shift;
    outAnchor = 'end';
  }
  if (x1 < bounds.x1) {
    const shift = bounds.x1 - x1;
    x1 += shift;
    x2 += shift;
    outAnchor = 'start';
  }
  if (x2 > bounds.x2) {
    x2 = bounds.x2;
  }

  let y1 = rawY1;
  let y2 = rawY2;
  if (y1 < bounds.y1) {
    const shift = bounds.y1 - y1;
    y1 += shift;
    y2 += shift;
  }
  if (y2 > bounds.y2) {
    const shift = y2 - bounds.y2;
    y1 -= shift;
    y2 -= shift;
  }
  if (y1 < bounds.y1) {
    y1 = bounds.y1;
  }

  const x = outAnchor === 'start' ? x1 : outAnchor === 'end' ? x2 : (x1 + x2) / 2;
  const y = y2 - descent;
  const clampedDist = Math.abs(x1 - rawX1) + Math.abs(y1 - rawY1);

  return {
    x,
    y,
    textAnchor: outAnchor,
    box: { x1, y1, x2, y2 },
    clampedDist,
    baseCost,
  };
}

export function unitVec(dx: number, dy: number): [number, number] | null {
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return null;
  return [dx / len, dy / len];
}

export function computeCentroid(points: GeometryPoint[]): [number, number] {
  if (points.length === 0) return [0, 0];
  let sx = 0;
  let sy = 0;
  for (const p of points) {
    sx += p.x;
    sy += p.y;
  }
  return [sx / points.length, sy / points.length];
}

export function fmtSvg(n: number): string {
  return Math.abs(n) < 1e-12 ? '0' : String(Number(n.toPrecision(6)));
}
