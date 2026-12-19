import {
  PLOT_CANDIDATE_OFFSETS,
  buildClampedCandidate,
  estimateTextWidth,
  pointInBox,
  rectOverlapArea,
  segmentIntersectsBox,
  unitVec,
} from './labelPlacement.ts';
import type { Box2D, LabelCandidate, PlacedLabel, SvgTextAnchor } from './labelPlacement.ts';

export interface ExploreSvgPoint {
  idx: number;
  sx: number;
  sy: number;
  label?: string;
}

export interface ExploreSvgSegment {
  idx: number;
  sx1: number;
  sy1: number;
  sx2: number;
  sy2: number;
  label?: string;
}

export interface ExploreSvgVector {
  idx: number;
  sx1: number;
  sy1: number;
  sx2: number;
  sy2: number;
  label?: string;
}

export interface ExploreSvgCircle {
  idx: number;
  sx: number;
  sy: number;
  rx: number;
  ry: number;
  label?: string;
}

export interface ExploreSvgPolygon {
  idx: number;
  vertices: Array<{ sx: number; sy: number }>;
  label?: string;
}

export interface ExploreLabelPlacementInput {
  plotWidth: number;
  plotHeight: number;
  padLeft: number;
  padRight: number;
  padTop: number;
  padBottom: number;
  axisX: number;
  axisY: number;
  xAxisVisible: boolean;
  yAxisVisible: boolean;
  xTickLabels: Array<{ sx: number; y: number; text: string }>;
  yTickLabels: Array<{ x: number; sy: number; text: string }>;
  curveSamples: Array<[number, number]>;
  points: ExploreSvgPoint[];
  segments: ExploreSvgSegment[];
  vectors: ExploreSvgVector[];
  circles: ExploreSvgCircle[];
  polygons: ExploreSvgPolygon[];
  fontSize?: number;
}

export interface ExplorePlacedLabels {
  points: Map<number, PlacedLabel>;
  segments: Map<number, PlacedLabel>;
  vectors: Map<number, PlacedLabel>;
  circles: Map<number, PlacedLabel>;
  polygons: Map<number, PlacedLabel>;
}

interface ObstacleSeg {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  kind: 'seg' | 'vec' | 'poly';
  idx: number;
}

const CIRCLE_ANGLES_DEG = [-45, -135, 45, 135, -90, 90, 0, 180] as const;
const SHORT_RADIAL_ANGLES_DEG = [90, -90, 0, 180, 45, -45, 135, -135] as const;
const POLY_OFFSETS: ReadonlyArray<{ dx: number; dy: number; cost: number }> = [
  { dx: 0, dy: 0, cost: 0 },
  { dx: 0, dy: -16, cost: 16 },
  { dx: 0, dy: 18, cost: 18 },
  { dx: 18, dy: 0, cost: 20 },
  { dx: -18, dy: 0, cost: 20 },
  { dx: 16, dy: -16, cost: 28 },
  { dx: -16, dy: -16, cost: 28 },
  { dx: 16, dy: 18, cost: 30 },
  { dx: -16, dy: 18, cost: 30 },
  { dx: 0, dy: -32, cost: 52 },
  { dx: 0, dy: 34, cost: 54 },
  { dx: 34, dy: 0, cost: 56 },
  { dx: -34, dy: 0, cost: 56 },
  { dx: 0, dy: -48, cost: 84 },
  { dx: 0, dy: 50, cost: 86 },
  { dx: 48, dy: -24, cost: 92 },
  { dx: -48, dy: -24, cost: 92 },
  { dx: 48, dy: 26, cost: 94 },
  { dx: -48, dy: 26, cost: 94 },
  { dx: 0, dy: -66, cost: 120 },
  { dx: 0, dy: 68, cost: 122 },
];

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function segmentVisibleInFrame(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  frame: Box2D,
): boolean {
  return (
    pointInBox(x1, y1, frame, 4) ||
    pointInBox(x2, y2, frame, 4) ||
    segmentIntersectsBox(x1, y1, x2, y2, frame, 4)
  );
}

/**
 * Clips a segment to `frame` (Liang-Barsky) so midpoints of long/partially-clipped
 * segments/vectors sit inside the visible frame instead of off-screen.
 */
function clipSegmentToFrame(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  frame: Box2D,
): [number, number, number, number] | null {
  const dx = x2 - x1;
  const dy = y2 - y1;
  let t0 = 0;
  let t1 = 1;
  const p = [-dx, dx, -dy, dy];
  const q = [x1 - frame.x1, frame.x2 - x1, y1 - frame.y1, frame.y2 - y1];
  for (let i = 0; i < 4; i += 1) {
    if (Math.abs(p[i]) < 1e-12) {
      if (q[i] < 0) return null;
    } else {
      const t = q[i] / p[i];
      if (p[i] < 0) {
        if (t > t1) return null;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return null;
        if (t < t1) t1 = t;
      }
    }
  }
  if (t0 > t1) return null;
  return [x1 + dx * t0, y1 + dy * t0, x1 + dx * t1, y1 + dy * t1];
}

function trimSeg(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  trim: number,
): [number, number, number, number] | null {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len <= trim * 2 + 1e-6) return null;
  const t = trim / len;
  return [x1 + dx * t, y1 + dy * t, x2 - dx * t, y2 - dy * t];
}

export function placeExploreLabels(input: ExploreLabelPlacementInput): ExplorePlacedLabels {
  const fontSize = input.fontSize ?? 12;
  const labelHeight = fontSize * 1.22;
  const labelDescent = fontSize * 0.32;

  const innerW = input.plotWidth - input.padLeft - input.padRight;
  const innerH = input.plotHeight - input.padTop - input.padBottom;

  const frame: Box2D = {
    x1: input.padLeft,
    y1: input.padTop,
    x2: input.padLeft + innerW,
    y2: input.padTop + innerH,
  };

  const bounds: Box2D = {
    x1: input.padLeft + 4,
    y1: input.padTop + 4,
    x2: input.plotWidth - 6,
    y2: input.plotHeight - 12,
  };

  // 1. Pre-seed tick & axis glyph obstacles
  const tickObstacles: Box2D[] = [];
  for (const t of input.xTickLabels) {
    const w = Math.max(12, t.text.length * 6.5 + 4);
    tickObstacles.push({
      x1: t.sx - w / 2,
      y1: t.y - 10.5,
      x2: t.sx + w / 2,
      y2: t.y + 3,
    });
  }
  for (const t of input.yTickLabels) {
    const w = Math.max(12, t.text.length * 6.5 + 4);
    tickObstacles.push({
      x1: t.x - w,
      y1: t.sy - 7,
      x2: t.x,
      y2: t.sy + 6.5,
    });
  }
  if (input.xAxisVisible && input.yAxisVisible) {
    tickObstacles.push({
      x1: input.axisX - 18,
      y1: input.axisY + 3,
      x2: input.axisX - 4,
      y2: input.axisY + 17,
    });
  }
  // Axis 'x' and 'y' letters
  tickObstacles.push({
    x1: frame.x2 + 10,
    y1: input.axisY - 8,
    x2: frame.x2 + 22,
    y2: input.axisY + 6,
  });
  tickObstacles.push({
    x1: input.axisX + 5,
    y1: frame.y1 - 15,
    x2: input.axisX + 17,
    y2: frame.y1 - 1,
  });

  // 2. Point dot obstacles
  const dotObstacles: Box2D[] = input.points.map((pt) => ({
    x1: pt.sx - 7.5,
    y1: pt.sy - 7.5,
    x2: pt.sx + 7.5,
    y2: pt.sy + 7.5,
  }));

  // 3. Axis line boxes
  const xAxisLineBox: Box2D = {
    x1: frame.x1,
    y1: input.axisY - 2,
    x2: frame.x2 + 8,
    y2: input.axisY + 2,
  };
  const yAxisLineBox: Box2D = {
    x1: input.axisX - 2,
    y1: frame.y1 - 8,
    x2: input.axisX + 2,
    y2: frame.y2,
  };

  // 4. Segment/vector/polygon edge obstacles
  const segObstacles: ObstacleSeg[] = [];
  for (const seg of input.segments) {
    segObstacles.push({
      x1: seg.sx1,
      y1: seg.sy1,
      x2: seg.sx2,
      y2: seg.sy2,
      kind: 'seg',
      idx: seg.idx,
    });
  }
  for (const vec of input.vectors) {
    segObstacles.push({
      x1: vec.sx1,
      y1: vec.sy1,
      x2: vec.sx2,
      y2: vec.sy2,
      kind: 'vec',
      idx: vec.idx,
    });
  }
  for (const poly of input.polygons) {
    for (let i = 0; i < poly.vertices.length; i += 1) {
      const a = poly.vertices[i];
      const b = poly.vertices[(i + 1) % poly.vertices.length];
      segObstacles.push({
        x1: a.sx,
        y1: a.sy,
        x2: b.sx,
        y2: b.sy,
        kind: 'poly',
        idx: poly.idx,
      });
    }
  }

  const placedBoxes: Box2D[] = [];
  const pointsMap = new Map<number, PlacedLabel>();
  const segmentsMap = new Map<number, PlacedLabel>();
  const vectorsMap = new Map<number, PlacedLabel>();
  const circlesMap = new Map<number, PlacedLabel>();
  const polygonsMap = new Map<number, PlacedLabel>();

  const scoreCandidate = (
    cand: LabelCandidate,
    opts: { trimSegs?: boolean; ownKind?: 'seg' | 'vec'; ownIdx?: number },
  ): number => {
    let score = cand.baseCost + cand.clampedDist * 14;

    // 1. Strongest penalty: overlap with any already-placed label
    for (const placed of placedBoxes) {
      const area = rectOverlapArea(cand.box, placed, 3);
      if (area > 0) {
        score += 80_000 + area * 80;
      }
    }

    // 2. Overlap with point dots
    for (const dot of dotObstacles) {
      const area = rectOverlapArea(cand.box, dot, 2);
      if (area > 0) {
        score += 8_000 + area * 20;
      }
    }

    // 3. Overlap with axis ticks or axis names
    for (const tick of tickObstacles) {
      const area = rectOverlapArea(cand.box, tick, 2);
      if (area > 0) {
        score += 6_000 + area * 18;
      }
    }

    // 4. Crossing segments / vectors / polygon edges
    for (const seg of segObstacles) {
      if (opts.trimSegs) {
        const trimmed = trimSeg(seg.x1, seg.y1, seg.x2, seg.y2, 8);
        if (trimmed && segmentIntersectsBox(trimmed[0], trimmed[1], trimmed[2], trimmed[3], cand.box, 2)) {
          score += 1_200;
        }
      } else if (segmentIntersectsBox(seg.x1, seg.y1, seg.x2, seg.y2, cand.box, 2)) {
        const isOwn = opts.ownKind === seg.kind && opts.ownIdx === seg.idx;
        score += isOwn ? 2_400 : 1_200;
      }
    }

    // 5. Straddling coordinate axes
    const xAxisArea = rectOverlapArea(cand.box, xAxisLineBox, 1);
    if (xAxisArea > 0) score += 500 + xAxisArea * 4;
    const yAxisArea = rectOverlapArea(cand.box, yAxisLineBox, 1);
    if (yAxisArea > 0) score += 500 + yAxisArea * 4;

    // 6. Curve hits
    let curveHits = 0;
    for (let i = 0; i < input.curveSamples.length; i += 1) {
      if (pointInBox(input.curveSamples[i][0], input.curveSamples[i][1], cand.box, 2.5)) {
        curveHits += 1;
      }
    }
    if (curveHits > 0) {
      score += curveHits * 90;
    }

    // 7. Prefer keeping labels inside the plot frame
    if (
      cand.box.x1 < frame.x1 + 2 ||
      cand.box.x2 > frame.x2 - 2 ||
      cand.box.y1 < frame.y1 + 2 ||
      cand.box.y2 > frame.y2 - 2
    ) {
      score += 400;
    }

    return score;
  };

  const pickBest = (
    cands: LabelCandidate[],
    opts: { trimSegs?: boolean; ownKind?: 'seg' | 'vec'; ownIdx?: number },
  ): PlacedLabel | null => {
    let best: LabelCandidate | null = null;
    let bestScore = Number.POSITIVE_INFINITY;
    for (const c of cands) {
      const s = scoreCandidate(c, opts);
      if (s < bestScore) {
        bestScore = s;
        best = c;
      }
    }
    if (!best) return null;
    placedBoxes.push(best.box);
    return { x: best.x, y: best.y, textAnchor: best.textAnchor, box: best.box };
  };

  // Priority 1: Point labels (longer labels first for deterministic tight packing)
  const labeledPoints = input.points
    .filter((pt) => Boolean(pt.label))
    .sort((a, b) => {
      const lenDiff = estimateTextWidth(b.label as string, fontSize) - estimateTextWidth(a.label as string, fontSize);
      return Math.abs(lenDiff) > 1e-6 ? lenDiff : a.idx - b.idx;
    });

  for (const pt of labeledPoints) {
    const label = pt.label as string;
    const width = estimateTextWidth(label, fontSize);
    const cands: LabelCandidate[] = [];
    for (const opt of PLOT_CANDIDATE_OFFSETS) {
      cands.push(
        buildClampedCandidate(
          pt.sx + opt.dx,
          pt.sy + opt.dy,
          opt.anchor,
          width,
          labelHeight,
          labelDescent,
          bounds,
          opt.cost,
        ),
      );
    }
    const chosen = pickBest(cands, { trimSegs: true });
    if (chosen) pointsMap.set(pt.idx, chosen);
  }

  // Helper to build candidates for a segment or vector
  const buildLinearCandidates = (
    sx1: number,
    sy1: number,
    sx2: number,
    sy2: number,
    width: number,
    isVector: boolean,
  ): LabelCandidate[] => {
    const clipped = clipSegmentToFrame(sx1, sy1, sx2, sy2, frame);
    const [cx1, cy1, cx2, cy2] = clipped ?? [
      clamp(sx1, frame.x1 + 8, frame.x2 - 8),
      clamp(sy1, frame.y1 + 8, frame.y2 - 8),
      clamp(sx2, frame.x1 + 8, frame.x2 - 8),
      clamp(sy2, frame.y1 + 8, frame.y2 - 8),
    ];
    const dx = cx2 - cx1;
    const dy = cy2 - cy1;
    const len = Math.hypot(dx, dy);
    const norm = unitVec(-dy, dx) ?? [0, -1];
    const dir = unitVec(dx, dy) ?? [1, 0];

    const cands: LabelCandidate[] = [];
    const tPositions = isVector
      ? [0.58, 0.42, 0.76, 0.25]
      : len > 90
        ? [0.5, 0.35, 0.65, 0.2, 0.8]
        : [0.5, 0.35, 0.65];
    const dists = isVector ? [13, 21, 32, 44] : [12, 20, 30, 42];
    const sides = [1, -1];

    for (let ti = 0; ti < tPositions.length; ti += 1) {
      const t = tPositions[ti];
      const px = cx1 + dx * t;
      const py = cy1 + dy * t;
      const tCost = ti * 10;

      for (let si = 0; si < sides.length; si += 1) {
        const side = sides[si];
        const nx = norm[0] * side;
        const ny = norm[1] * side;
        const sideCost = si === 0 ? 0 : 8;

        for (let di = 0; di < dists.length; di += 1) {
          const d = dists[di];
          const distCost = di === 0 ? 0 : di === 1 ? 24 : di === 2 ? 58 : 96;

          if (Math.abs(nx) >= 0.35) {
            const anchor: SvgTextAnchor = nx > 0 ? 'start' : 'end';
            const ax = px + nx * (d * 0.8);
            const ay = py + ny * (d * 0.8) + fontSize * 0.34;
            cands.push(
              buildClampedCandidate(
                ax,
                ay,
                anchor,
                width,
                labelHeight,
                labelDescent,
                bounds,
                tCost + sideCost + distCost,
              ),
            );
            const supportDist = (width / 2) * Math.abs(nx) + (labelHeight / 2) * Math.abs(ny) + 5 + di * 8;
            cands.push(
              buildClampedCandidate(
                px + nx * supportDist,
                py + ny * supportDist + fontSize * 0.34,
                'middle',
                width,
                labelHeight,
                labelDescent,
                bounds,
                tCost + sideCost + distCost + 6,
              ),
            );
          } else {
            const ax = px + nx * d;
            const ay = py + ny * d + fontSize * 0.34;
            cands.push(
              buildClampedCandidate(
                ax,
                ay,
                'middle',
                width,
                labelHeight,
                labelDescent,
                bounds,
                tCost + sideCost + distCost,
              ),
            );
          }
        }
      }
    }

    // For short segments/vectors (< 24px), also offer outward radial positions from midpoint & tip
    if (len < 24) {
      const mx = (cx1 + cx2) / 2;
      const my = (cy1 + cy2) / 2;
      const radii = [16, 26, 38];
      for (let ri = 0; ri < radii.length; ri += 1) {
        const r = radii[ri];
        for (let ai = 0; ai < SHORT_RADIAL_ANGLES_DEG.length; ai += 1) {
          const rad = (SHORT_RADIAL_ANGLES_DEG[ai] * Math.PI) / 180;
          const cos = Math.cos(rad);
          const sin = Math.sin(rad);
          const anchor: SvgTextAnchor =
            Math.abs(cos) > 0.35 ? (cos > 0 ? 'start' : 'end') : 'middle';
          cands.push(
            buildClampedCandidate(
              mx + cos * r,
              my + sin * r + fontSize * 0.34,
              anchor,
              width,
              labelHeight,
              labelDescent,
              bounds,
              18 + ri * 28 + ai * 2,
            ),
          );
        }
      }
    }

    // For vectors, also offer a crisp beyond-the-arrowhead tip candidate
    if (isVector && len >= 6) {
      const tipX = cx2 + dir[0] * 12;
      const tipY = cy2 + dir[1] * 12 + fontSize * 0.34;
      const anchor: SvgTextAnchor =
        Math.abs(dir[0]) > 0.35 ? (dir[0] > 0 ? 'start' : 'end') : 'middle';
      cands.push(
        buildClampedCandidate(
          tipX,
          tipY,
          anchor,
          width,
          labelHeight,
          labelDescent,
          bounds,
          14,
        ),
      );
      cands.push(
        buildClampedCandidate(
          cx2 + dir[0] * 22,
          cy2 + dir[1] * 22 + fontSize * 0.34,
          anchor,
          width,
          labelHeight,
          labelDescent,
          bounds,
          36,
        ),
      );
    }

    return cands;
  };

  // Priority 2: Vector labels
  for (const vec of input.vectors) {
    if (!vec.label) continue;
    if (!segmentVisibleInFrame(vec.sx1, vec.sy1, vec.sx2, vec.sy2, frame)) continue;
    const width = estimateTextWidth(vec.label, fontSize);
    const cands = buildLinearCandidates(vec.sx1, vec.sy1, vec.sx2, vec.sy2, width, true);
    const chosen = pickBest(cands, { ownKind: 'vec', ownIdx: vec.idx });
    if (chosen) vectorsMap.set(vec.idx, chosen);
  }

  // Priority 3: Segment labels
  for (const seg of input.segments) {
    if (!seg.label) continue;
    if (!segmentVisibleInFrame(seg.sx1, seg.sy1, seg.sx2, seg.sy2, frame)) continue;
    const width = estimateTextWidth(seg.label, fontSize);
    const cands = buildLinearCandidates(seg.sx1, seg.sy1, seg.sx2, seg.sy2, width, false);
    const chosen = pickBest(cands, { ownKind: 'seg', ownIdx: seg.idx });
    if (chosen) segmentsMap.set(seg.idx, chosen);
  }

  // Priority 4: Circle labels
  for (const circle of input.circles) {
    if (!circle.label) continue;
    const intersectsFrame =
      circle.sx + circle.rx >= frame.x1 &&
      circle.sx - circle.rx <= frame.x2 &&
      circle.sy + circle.ry >= frame.y1 &&
      circle.sy - circle.ry <= frame.y2;
    if (!intersectsFrame) continue;

    const width = estimateTextWidth(circle.label, fontSize);
    const cands: LabelCandidate[] = [];
    const padMults = [1.0, 1.35];

    for (let mi = 0; mi < padMults.length; mi += 1) {
      const mult = padMults[mi];
      for (let ai = 0; ai < CIRCLE_ANGLES_DEG.length; ai += 1) {
        const rad = (CIRCLE_ANGLES_DEG[ai] * Math.PI) / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        const anchor: SvgTextAnchor =
          Math.abs(cos) > 0.35 ? (cos > 0 ? 'start' : 'end') : 'middle';
        const ax = circle.sx + cos * (circle.rx + 8 * mult);
        const ay = circle.sy + sin * (circle.ry + 8 * mult) + fontSize * 0.34;
        cands.push(
          buildClampedCandidate(
            ax,
            ay,
            anchor,
            width,
            labelHeight,
            labelDescent,
            bounds,
            mi * 28 + ai * 4,
          ),
        );
      }
    }

    const chosen = pickBest(cands, {});
    if (chosen) circlesMap.set(circle.idx, chosen);
  }

  // Priority 5: Polygon labels
  for (const poly of input.polygons) {
    if (!poly.label || poly.vertices.length < 3) continue;
    const anyVisible = poly.vertices.some((v) => pointInBox(v.sx, v.sy, frame, 4));
    if (!anyVisible) continue;

    const cx = poly.vertices.reduce((acc, v) => acc + v.sx, 0) / poly.vertices.length;
    const cy = poly.vertices.reduce((acc, v) => acc + v.sy, 0) / poly.vertices.length;
    const width = estimateTextWidth(poly.label, fontSize);
    const cands: LabelCandidate[] = [];

    for (const opt of POLY_OFFSETS) {
      cands.push(
        buildClampedCandidate(
          cx + opt.dx,
          cy + opt.dy + fontSize * 0.34,
          'middle',
          width,
          labelHeight,
          labelDescent,
          bounds,
          opt.cost,
        ),
      );
    }

    const chosen = pickBest(cands, {});
    if (chosen) polygonsMap.set(poly.idx, chosen);
  }

  return {
    points: pointsMap,
    segments: segmentsMap,
    vectors: vectorsMap,
    circles: circlesMap,
    polygons: polygonsMap,
  };
}
