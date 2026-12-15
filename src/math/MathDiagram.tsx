import { useId, useMemo } from 'react';
import {
  computeGeometryMetrics,
  formatTickNumber,
  parseDiagram,
} from './diagram';
import type {
  DiagramKind,
  GeometryPoint,
  ParsedChartDiagram,
  ParsedGeometryDiagram,
  ParsedNumberLineDiagram,
  ParsedPlotDiagram,
} from './diagram';
import { MathText } from './MathText';

const PLOT_WIDTH = 480;
const PLOT_HEIGHT = 320;
const PLOT_PAD_LEFT = 44;
const PLOT_PAD_RIGHT = 24;
const PLOT_PAD_TOP = 20;
const PLOT_PAD_BOTTOM = 34;

// Curve colors reach the SVG as fixed hex literals from the diagram parsers, so
// map them onto theme tokens at render time. Keys are the palette hex digits
// without the leading hash sign, so this table never becomes a palette of its own.
const DIAGRAM_COLOR_TOKENS: Record<string, string> = {
  '151b20': 'var(--ink)',
  '46535c': 'var(--ink-2)',
  '5d6a73': 'var(--ink-3)',
  '1f4fd8': 'var(--accent-ink)',
  '2d6a4f': 'var(--success)',
  '8a5300': 'var(--warn)',
};

export function diagramColor(color: string): string {
  return DIAGRAM_COLOR_TOKENS[color.replace('#', '').toLowerCase()] ?? color;
}

type SvgTextAnchor = 'start' | 'middle' | 'end';

interface Box2D {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

interface PlacedLabel {
  x: number;
  y: number;
  textAnchor: SvgTextAnchor;
  box: Box2D;
}

interface LabelCandidate {
  x: number;
  y: number;
  textAnchor: SvgTextAnchor;
  box: Box2D;
  clampedDist: number;
  baseCost: number;
}

const WIDE_GLYPHS = new Set('ЖШЩМЮФЫжшщмюфыWM@%—');
const NARROW_GLYPHS = new Set(' .,:;|!ilI1()[]{}\'"');

function estimateTextWidth(text: string, fontSize: number): number {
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

function rectOverlapArea(a: Box2D, b: Box2D, pad = 0): number {
  const ox = Math.min(a.x2 + pad, b.x2 + pad) - Math.max(a.x1 - pad, b.x1 - pad);
  if (ox <= 0) return 0;
  const oy = Math.min(a.y2 + pad, b.y2 + pad) - Math.max(a.y1 - pad, b.y1 - pad);
  if (oy <= 0) return 0;
  return ox * oy;
}

function pointInBox(px: number, py: number, box: Box2D, pad = 0): boolean {
  return px >= box.x1 - pad && px <= box.x2 + pad && py >= box.y1 - pad && py <= box.y2 + pad;
}

function segmentIntersectsBox(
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

function buildClampedCandidate(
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

const PLOT_POINT_LABEL_FONT = 11;
const PLOT_POINT_LABEL_HEIGHT = 15;
const PLOT_POINT_LABEL_DESCENT = 3.5;

const PLOT_CANDIDATE_OFFSETS: ReadonlyArray<{
  dx: number;
  dy: number;
  anchor: SvgTextAnchor;
  cost: number;
}> = [
  // Tier 1: 8 compass positions at standard radius
  { dx: 8, dy: -7, anchor: 'start', cost: 0 },
  { dx: -8, dy: -7, anchor: 'end', cost: 2 },
  { dx: 8, dy: 16, anchor: 'start', cost: 3 },
  { dx: -8, dy: 16, anchor: 'end', cost: 4 },
  { dx: 0, dy: -10, anchor: 'middle', cost: 5 },
  { dx: 0, dy: 19, anchor: 'middle', cost: 6 },
  { dx: 10, dy: 4, anchor: 'start', cost: 7 },
  { dx: -10, dy: 4, anchor: 'end', cost: 8 },
  // Tier 2: wider offsets when all 8 standard positions collide
  { dx: 0, dy: -24, anchor: 'middle', cost: 34 },
  { dx: 0, dy: 33, anchor: 'middle', cost: 35 },
  { dx: 14, dy: -19, anchor: 'start', cost: 37 },
  { dx: -14, dy: -19, anchor: 'end', cost: 38 },
  { dx: 14, dy: 28, anchor: 'start', cost: 39 },
  { dx: -14, dy: 28, anchor: 'end', cost: 40 },
  { dx: 22, dy: 4, anchor: 'start', cost: 43 },
  { dx: -22, dy: 4, anchor: 'end', cost: 44 },
  // Tier 3: deep vertical/horizontal shifts for dense clusters
  { dx: 0, dy: -38, anchor: 'middle', cost: 78 },
  { dx: 0, dy: 47, anchor: 'middle', cost: 80 },
  { dx: 16, dy: -33, anchor: 'start', cost: 84 },
  { dx: -16, dy: -33, anchor: 'end', cost: 85 },
  { dx: 16, dy: 42, anchor: 'start', cost: 86 },
  { dx: -16, dy: 42, anchor: 'end', cost: 87 },
  { dx: -10, dy: -24, anchor: 'start', cost: 90 },
  { dx: -10, dy: 33, anchor: 'start', cost: 92 },
  { dx: 10, dy: -24, anchor: 'end', cost: 94 },
  { dx: 10, dy: 33, anchor: 'end', cost: 96 },
  { dx: 0, dy: -54, anchor: 'middle', cost: 120 },
  { dx: 0, dy: 63, anchor: 'middle', cost: 122 },
];

function PlotSvg({ data, uid }: { data: ParsedPlotDiagram; uid: string }) {
  const [xMin, xMax] = data.xRange;
  const [yMin, yMax] = data.yRange;

  const innerW = PLOT_WIDTH - PLOT_PAD_LEFT - PLOT_PAD_RIGHT;
  const innerH = PLOT_HEIGHT - PLOT_PAD_TOP - PLOT_PAD_BOTTOM;
  const xSpan = xMax - xMin;
  const ySpan = yMax - yMin;

  let frameLeft = PLOT_PAD_LEFT;
  let frameTop = PLOT_PAD_TOP;
  let frameW = innerW;
  let frameH = innerH;

  if (data.equalAspect && xSpan > 0 && ySpan > 0) {
    const uniformScale = Math.min(innerW / xSpan, innerH / ySpan);
    frameW = xSpan * uniformScale;
    frameH = ySpan * uniformScale;
    frameLeft = PLOT_PAD_LEFT + (innerW - frameW) / 2;
    frameTop = PLOT_PAD_TOP + (innerH - frameH) / 2;
  }

  const toSvgX = (x: number) => frameLeft + ((x - xMin) / xSpan) * frameW;
  const toSvgY = (y: number) => frameTop + ((yMax - y) / ySpan) * frameH;

  const xAxisVisible = yMin <= 0 && yMax >= 0;
  const yAxisVisible = xMin <= 0 && xMax >= 0;
  const axisY = xAxisVisible ? toSvgY(0) : frameTop + frameH;
  const axisX = yAxisVisible ? toSvgX(0) : frameLeft;

  const xAxisLabelX = Math.min(PLOT_WIDTH - 10, frameLeft + frameW + 12);
  const yAxisLabelY = Math.max(12, frameTop - 4);
  const yTickLabelX = axisX < frameLeft + 28 ? frameLeft - 7 : axisX - 7;
  const xTickLabelY = Math.min(
    PLOT_HEIGHT - 8,
    axisY > frameTop + frameH - 18 ? axisY + 15 : axisY + 16,
  );

  const visiblePoints = useMemo(() => {
    const out: Array<{ idx: number; sx: number; sy: number; label?: string }> = [];
    for (let idx = 0; idx < data.points.length; idx += 1) {
      const pt = data.points[idx];
      const sx = toSvgX(pt.x);
      const sy = toSvgY(pt.y);
      const inFrame =
        sx >= frameLeft - 2 &&
        sx <= frameLeft + frameW + 2 &&
        sy >= frameTop - 2 &&
        sy <= frameTop + frameH + 2;
      if (inFrame) {
        out.push({ idx, sx, sy, label: pt.label });
      }
    }
    return out;
  }, [data.points, xMin, xMax, yMin, yMax, frameLeft, frameTop, frameW, frameH]);

  const placedPointLabels = useMemo(() => {
    const result = new Map<number, PlacedLabel>();
    const labeledPoints = visiblePoints.filter((pt) => Boolean(pt.label));
    if (labeledPoints.length === 0) return result;

    // 1. Pre-seed tick & axis label obstacles
    const tickObstacles: Box2D[] = [];
    for (const tx of data.xTicks) {
      if (Math.abs(tx) < 1e-9 && xAxisVisible && yAxisVisible) continue;
      const sx = toSvgX(tx);
      const w = Math.max(12, formatTickNumber(tx).length * 6.5 + 4);
      tickObstacles.push({
        x1: sx - w / 2,
        y1: xTickLabelY - 10.5,
        x2: sx + w / 2,
        y2: xTickLabelY + 3,
      });
    }
    for (const ty of data.yTicks) {
      if (Math.abs(ty) < 1e-9 && xAxisVisible && yAxisVisible) continue;
      const sy = toSvgY(ty);
      const w = Math.max(12, formatTickNumber(ty).length * 6.5 + 4);
      tickObstacles.push({
        x1: yTickLabelX - w,
        y1: sy - 7,
        x2: yTickLabelX,
        y2: sy + 6.5,
      });
    }
    if (xAxisVisible && yAxisVisible) {
      tickObstacles.push({
        x1: axisX - 18,
        y1: axisY + 3,
        x2: axisX - 4,
        y2: axisY + 17,
      });
    }
    // Axis 'x' and 'y' glyph boxes
    tickObstacles.push({
      x1: xAxisLabelX - 2,
      y1: axisY - 8,
      x2: xAxisLabelX + 10,
      y2: axisY + 6,
    });
    tickObstacles.push({
      x1: axisX + 5,
      y1: yAxisLabelY - 11,
      x2: axisX + 17,
      y2: yAxisLabelY + 3,
    });

    // 2. Pre-seed point dot obstacles
    const dotObstacles: Box2D[] = visiblePoints.map((pt) => ({
      x1: pt.sx - 7.5,
      y1: pt.sy - 7.5,
      x2: pt.sx + 7.5,
      y2: pt.sy + 7.5,
    }));

    // 3. Axis line obstacle boxes
    const xAxisLineBox: Box2D = {
      x1: frameLeft,
      y1: axisY - 2,
      x2: frameLeft + frameW + 8,
      y2: axisY + 2,
    };
    const yAxisLineBox: Box2D = {
      x1: axisX - 2,
      y1: frameTop - 8,
      x2: axisX + 2,
      y2: frameTop + frameH,
    };

    // 4. Downsampled curve points in SVG space
    const curveSamples: Array<[number, number]> = [];
    for (const fn of data.functions) {
      let countForFn = 0;
      const maxPerFn = 240;
      for (const poly of fn.polylines) {
        if (poly.length === 0) continue;
        let prevX = toSvgX(poly[0][0]);
        let prevY = toSvgY(poly[0][1]);
        curveSamples.push([prevX, prevY]);
        countForFn += 1;
        for (let i = 1; i < poly.length && countForFn < maxPerFn; i += 1) {
          const cx = toSvgX(poly[i][0]);
          const cy = toSvgY(poly[i][1]);
          const dist = Math.hypot(cx - prevX, cy - prevY);
          if (dist < 6) continue;
          const steps = Math.min(12, Math.floor(dist / 7));
          for (let s = 1; s <= steps && countForFn < maxPerFn; s += 1) {
            const t = s / (steps + 1);
            curveSamples.push([prevX + (cx - prevX) * t, prevY + (cy - prevY) * t]);
            countForFn += 1;
          }
          curveSamples.push([cx, cy]);
          countForFn += 1;
          prevX = cx;
          prevY = cy;
        }
      }
    }

    const bounds: Box2D = {
      x1: PLOT_PAD_LEFT + 4,
      y1: PLOT_PAD_TOP + 4,
      x2: PLOT_WIDTH - 6,
      y2: PLOT_HEIGHT - 12,
    };

    // Place longer labels first (deterministic tie-break by point index) so tight slots stay free for shorter labels
    const ordered = [...labeledPoints].sort((a, b) => {
      const lenDiff = (b.label?.length ?? 0) - (a.label?.length ?? 0);
      return lenDiff !== 0 ? lenDiff : a.idx - b.idx;
    });

    const placedBoxes: Box2D[] = [];

    for (const pt of ordered) {
      const label = pt.label as string;
      const width = estimateTextWidth(label, PLOT_POINT_LABEL_FONT);
      let best: LabelCandidate | null = null;
      let bestScore = Number.POSITIVE_INFINITY;

      for (const opt of PLOT_CANDIDATE_OFFSETS) {
        const cand = buildClampedCandidate(
          pt.sx + opt.dx,
          pt.sy + opt.dy,
          opt.anchor,
          width,
          PLOT_POINT_LABEL_HEIGHT,
          PLOT_POINT_LABEL_DESCENT,
          bounds,
          opt.cost,
        );

        let score = cand.baseCost + cand.clampedDist * 12;

        // Highest penalty: overlap with already-placed point labels
        for (const placed of placedBoxes) {
          const area = rectOverlapArea(cand.box, placed, 3);
          if (area > 0) {
            score += 50_000 + area * 50;
          }
        }

        // High penalty: overlap with axis tick or axis name labels
        for (const tick of tickObstacles) {
          const area = rectOverlapArea(cand.box, tick, 2);
          if (area > 0) {
            score += 8_000 + area * 20;
          }
        }

        // High penalty: overlap with any point dot
        for (const dot of dotObstacles) {
          const area = rectOverlapArea(cand.box, dot, 2);
          if (area > 0) {
            score += 4_000 + area * 15;
          }
        }

        // Medium penalty: straddling x-axis or y-axis line
        const xAxisArea = rectOverlapArea(cand.box, xAxisLineBox, 1);
        if (xAxisArea > 0) score += 600 + xAxisArea * 4;
        const yAxisArea = rectOverlapArea(cand.box, yAxisLineBox, 1);
        if (yAxisArea > 0) score += 600 + yAxisArea * 4;

        // Curve crossings
        let curveHits = 0;
        for (let i = 0; i < curveSamples.length; i += 1) {
          if (pointInBox(curveSamples[i][0], curveSamples[i][1], cand.box, 2.5)) {
            curveHits += 1;
          }
        }
        if (curveHits > 0) {
          score += curveHits * 90;
        }

        if (score < bestScore) {
          bestScore = score;
          best = cand;
        }
      }

      if (best) {
        placedBoxes.push(best.box);
        result.set(pt.idx, {
          x: best.x,
          y: best.y,
          textAnchor: best.textAnchor,
          box: best.box,
        });
      }
    }

    return result;
  }, [
    visiblePoints,
    data.xTicks,
    data.yTicks,
    data.functions,
    xAxisVisible,
    yAxisVisible,
    axisX,
    axisY,
    xAxisLabelX,
    yAxisLabelY,
    yTickLabelX,
    xTickLabelY,
    frameLeft,
    frameTop,
    frameW,
    frameH,
    xMin,
    xMax,
    yMin,
    yMax,
  ]);

  const clipId = `${uid}-plot-clip`;
  const arrowId = `${uid}-plot-arrow`;

  const ariaLabel =
    data.title ||
    (data.functions.length > 0
      ? `График функции: ${data.functions.map((f) => f.label).join(', ')}`
      : 'Координатная плоскость');

  return (
    <figure className="md-diagram">
      <div className="md-diagram__canvas">
        <svg
          className="md-diagram__svg md-diagram__svg--plot"
          viewBox={`0 0 ${PLOT_WIDTH} ${PLOT_HEIGHT}`}
          role="img"
          aria-label={ariaLabel}
        >
          <title>{ariaLabel}</title>
          <defs>
            <clipPath id={clipId}>
              <rect
                x={frameLeft}
                y={frameTop}
                width={frameW}
                height={frameH}
              />
            </clipPath>
            <marker
              id={arrowId}
              viewBox="0 0 8 8"
              refX="6.5"
              refY="4"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 7 4 L 0 7 z" fill="rgba(var(--ink-rgb), 0.56)" />
            </marker>
          </defs>

          {/* Subtle notebook frame */}
          <rect
            x={frameLeft}
            y={frameTop}
            width={frameW}
            height={frameH}
            fill="var(--surface)"
            stroke="rgba(var(--ink-rgb), 0.1)"
            strokeWidth={1}
          />

          {/* Grid lines */}
          {data.xTicks.map((tx) => {
            const sx = toSvgX(tx);
            return (
              <line
                key={`gx-${tx}`}
                x1={sx}
                y1={frameTop}
                x2={sx}
                y2={frameTop + frameH}
                stroke="rgba(var(--ink-rgb), 0.08)"
                strokeWidth={1}
              />
            );
          })}
          {data.yTicks.map((ty) => {
            const sy = toSvgY(ty);
            return (
              <line
                key={`gy-${ty}`}
                x1={frameLeft}
                y1={sy}
                x2={frameLeft + frameW}
                y2={sy}
                stroke="rgba(var(--ink-rgb), 0.08)"
                strokeWidth={1}
              />
            );
          })}

          {/* Coordinate axes */}
          <line
            x1={frameLeft}
            y1={axisY}
            x2={frameLeft + frameW + 8}
            y2={axisY}
            stroke="rgba(var(--ink-rgb), 0.56)"
            strokeWidth={1.3}
            markerEnd={`url(#${arrowId})`}
          />
          <line
            x1={axisX}
            y1={frameTop + frameH}
            x2={axisX}
            y2={frameTop - 8}
            stroke="rgba(var(--ink-rgb), 0.56)"
            strokeWidth={1.3}
            markerEnd={`url(#${arrowId})`}
          />

          {/* Axis labels */}
          <text
            x={xAxisLabelX}
            y={axisY + 4}
            fontSize={12}
            fontStyle="italic"
            fill="var(--ink-2)"
          >
            x
          </text>
          <text
            x={axisX + 7}
            y={yAxisLabelY}
            fontSize={12}
            fontStyle="italic"
            fill="var(--ink-2)"
          >
            y
          </text>

          {/* Numeric ticks */}
          {data.xTicks.map((tx) => {
            if (Math.abs(tx) < 1e-9 && xAxisVisible && yAxisVisible) return null;
            const sx = toSvgX(tx);
            return (
              <g key={`tx-${tx}`}>
                <line
                  x1={sx}
                  y1={axisY - 3}
                  x2={sx}
                  y2={axisY + 3}
                  stroke="rgba(var(--ink-rgb), 0.48)"
                  strokeWidth={1}
                />
                <text
                  x={sx}
                  y={xTickLabelY}
                  textAnchor="middle"
                  fontSize={11}
                  fill="var(--ink-3)"
                  className="md-diagram__tick"
                >
                  {formatTickNumber(tx)}
                </text>
              </g>
            );
          })}
          {data.yTicks.map((ty) => {
            if (Math.abs(ty) < 1e-9 && xAxisVisible && yAxisVisible) return null;
            const sy = toSvgY(ty);
            return (
              <g key={`ty-${ty}`}>
                <line
                  x1={axisX - 3}
                  y1={sy}
                  x2={axisX + 3}
                  y2={sy}
                  stroke="rgba(var(--ink-rgb), 0.48)"
                  strokeWidth={1}
                />
                <text
                  x={yTickLabelX}
                  y={sy + 3.5}
                  textAnchor="end"
                  fontSize={11}
                  fill="var(--ink-3)"
                  className="md-diagram__tick"
                >
                  {formatTickNumber(ty)}
                </text>
              </g>
            );
          })}
          {xAxisVisible && yAxisVisible ? (
            <text
              x={axisX - 6}
              y={axisY + 14}
              textAnchor="end"
              fontSize={11}
              fill="var(--ink-3)"
              className="md-diagram__tick"
            >
              0
            </text>
          ) : null}

          {/* Clipped function curves */}
          <g clipPath={`url(#${clipId})`}>
            {data.functions.map((fn, idx) => (
              <g key={`fn-${idx}`}>
                {fn.polylines.map((poly, segIdx) => {
                  const pts = poly
                    .map(([px, py]) => `${toSvgX(px).toFixed(2)},${toSvgY(py).toFixed(2)}`)
                    .join(' ');
                  return (
                    <polyline
                      key={`seg-${segIdx}`}
                      points={pts}
                      fill="none"
                      stroke={diagramColor(fn.color)}
                      strokeWidth={2.2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  );
                })}
              </g>
            ))}
          </g>

          {/* Highlighted point dots */}
          {visiblePoints.map((pt) => (
            <circle
              key={`pt-dot-${pt.idx}`}
              cx={pt.sx}
              cy={pt.sy}
              r={4.2}
              fill="var(--accent)"
              stroke="var(--surface)"
              strokeWidth={1.8}
            />
          ))}

          {/* Placed point labels (rendered above all dots and curves) */}
          {visiblePoints.map((pt) => {
            if (!pt.label) return null;
            const placed = placedPointLabels.get(pt.idx);
            if (!placed) return null;
            return (
              <text
                key={`pt-lbl-${pt.idx}`}
                x={Number(placed.x.toFixed(2))}
                y={Number(placed.y.toFixed(2))}
                textAnchor={placed.textAnchor}
                fontSize={PLOT_POINT_LABEL_FONT}
                fontWeight={500}
                fill="var(--ink)"
                className="md-diagram__label"
              >
                {pt.label}
              </text>
            );
          })}
        </svg>
      </div>

      {data.title || data.functions.length > 0 ? (
        <figcaption className="md-diagram__caption">
          {data.title ? <MathText className="md-diagram__title" text={data.title} /> : null}
          {data.functions.length > 0 ? (
            <span className="md-diagram__legend">
              {data.functions.map((fn, idx) => (
                <span key={`leg-${idx}`} className="md-diagram__legend-item">
                  <span
                    className="md-diagram__swatch"
                    style={{ backgroundColor: diagramColor(fn.color) }}
                    aria-hidden="true"
                  />
                  <MathText text={fn.label} />
                </span>
              ))}
            </span>
          ) : null}
        </figcaption>
      ) : null}
    </figure>
  );
}

function unitVec(dx: number, dy: number): [number, number] | null {
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return null;
  return [dx / len, dy / len];
}

function computeCentroid(points: GeometryPoint[]): [number, number] {
  if (points.length === 0) return [0, 0];
  let sx = 0;
  let sy = 0;
  for (const p of points) {
    sx += p.x;
    sy += p.y;
  }
  return [sx / points.length, sy / points.length];
}

function fmtSvg(n: number): string {
  return Math.abs(n) < 1e-12 ? '0' : String(Number(n.toPrecision(6)));
}

interface GeomSegmentLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  segIdx?: number;
}

function trimSegmentEndpoints(
  seg: GeomSegmentLine,
  trim: number,
): [number, number, number, number] | null {
  const dx = seg.x2 - seg.x1;
  const dy = seg.y2 - seg.y1;
  const len = Math.hypot(dx, dy);
  if (len <= trim * 2 + 1e-6) return null;
  const t = trim / len;
  return [seg.x1 + dx * t, seg.y1 + dy * t, seg.x2 - dx * t, seg.y2 - dy * t];
}

const VERTEX_ANGLE_OFFSETS_DEG = [0, 30, -30, 60, -60, 90, -90, 120, -120, 150, -150, 180] as const;
const ANGLE_LABEL_OFFSETS_DEG = [0, 15, -15, 28, -28] as const;
const CIRCLE_LABEL_ANGLES_DEG = [-45, -135, 45, 135, -90, 90, 0, 180] as const;

function GeometrySvg({ data }: { data: ParsedGeometryDiagram }) {
  const [vx, vy, vw, vh] = data.viewBox;
  const [cx, cy] = computeCentroid(data.points);
  const m = computeGeometryMetrics(data.viewBox);
  const labelStyle = { strokeWidth: m.labelHaloWidth };

  const ariaLabel = data.title || 'Геометрический чертёж';

  const gridLines = useMemo(() => {
    if (data.grid === undefined || data.grid <= 0) return null;
    const maxLines = 120;
    const baseStep = data.grid;
    const rawCount = Math.max(vw / baseStep, vh / baseStep);
    const step = rawCount > maxLines ? baseStep * Math.ceil(rawCount / maxLines) : baseStep;

    const xs: number[] = [];
    const firstX = Math.ceil(vx / step - 1e-9) * step;
    for (let x = firstX; x <= vx + vw + step * 1e-6 && xs.length <= maxLines + 2; x += step) {
      const clean = Math.abs(x) < step * 1e-7 ? 0 : Math.round(x * 1e9) / 1e9;
      if (clean >= vx - 1e-9 && clean <= vx + vw + 1e-9) xs.push(clean);
    }

    const ys: number[] = [];
    const firstY = Math.ceil(vy / step - 1e-9) * step;
    for (let y = firstY; y <= vy + vh + step * 1e-6 && ys.length <= maxLines + 2; y += step) {
      const clean = Math.abs(y) < step * 1e-7 ? 0 : Math.round(y * 1e9) / 1e9;
      if (clean >= vy - 1e-9 && clean <= vy + vh + 1e-9) ys.push(clean);
    }

    return { xs, ys };
  }, [data.grid, vx, vy, vw, vh]);

  const placedLabels = useMemo(() => {
    const s = m.scale;
    const invS2 = 1 / Math.max(s * s, 1e-12);
    const bounds: Box2D = {
      x1: vx + 6 * s,
      y1: vy + 4 * s,
      x2: vx + vw - 6 * s,
      y2: vy + vh - 6 * s,
    };

    const dotPad = m.pointRadius + m.pointOutlineWidth + 2.5 * s;
    const dotObstacles: Box2D[] = data.points.map((pt) => ({
      x1: pt.x - dotPad,
      y1: pt.y - dotPad,
      x2: pt.x + dotPad,
      y2: pt.y + dotPad,
    }));

    const allSegments: GeomSegmentLine[] = [];
    for (let idx = 0; idx < data.segments.length; idx += 1) {
      const seg = data.segments[idx];
      const p1 = data.pointMap[seg.from];
      const p2 = data.pointMap[seg.to];
      if (p1 && p2) {
        allSegments.push({ x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, segIdx: idx });
      }
    }
    for (const poly of data.polygons) {
      const pts = poly.vertices.map((v) => data.pointMap[v]).filter(Boolean);
      for (let i = 0; i < pts.length; i += 1) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        allSegments.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y });
      }
    }

    const placedBoxes: Box2D[] = [];
    const vertices = new Map<string, PlacedLabel>();
    const angles = new Map<number, PlacedLabel>();
    const segments = new Map<number, PlacedLabel>();
    const circles = new Map<number, PlacedLabel>();

    const scoreCandidate = (
      cand: LabelCandidate,
      opts: { trimEndpoints: boolean; ownSegIdx?: number },
    ): number => {
      let score = cand.baseCost + (cand.clampedDist / s) * 12;

      for (const placed of placedBoxes) {
        const area = rectOverlapArea(cand.box, placed, 2.5 * s);
        if (area > 0) {
          score += 50_000 + area * invS2 * 50;
        }
      }

      for (const dot of dotObstacles) {
        const area = rectOverlapArea(cand.box, dot, 1.8 * s);
        if (area > 0) {
          score += 8_000 + area * invS2 * 20;
        }
      }

      const segPad = 1.8 * s;
      const trimDist = m.pointRadius * 2.4;
      for (const seg of allSegments) {
        if (opts.trimEndpoints) {
          const trimmed = trimSegmentEndpoints(seg, trimDist);
          if (trimmed && segmentIntersectsBox(trimmed[0], trimmed[1], trimmed[2], trimmed[3], cand.box, segPad)) {
            score += 1_500;
          }
        } else if (segmentIntersectsBox(seg.x1, seg.y1, seg.x2, seg.y2, cand.box, segPad)) {
          score += seg.segIdx !== undefined && seg.segIdx === opts.ownSegIdx ? 2_400 : 1_500;
        }
      }

      return score;
    };

    const pickBest = (
      candidates: LabelCandidate[],
      opts: { trimEndpoints: boolean; ownSegIdx?: number },
    ): PlacedLabel | null => {
      let best: LabelCandidate | null = null;
      let bestScore = Number.POSITIVE_INFINITY;
      for (const cand of candidates) {
        const score = scoreCandidate(cand, opts);
        if (score < bestScore) {
          bestScore = score;
          best = cand;
        }
      }
      if (!best) return null;
      placedBoxes.push(best.box);
      return { x: best.x, y: best.y, textAnchor: best.textAnchor, box: best.box };
    };

    // Priority 1: Vertex labels (keep closest to vertex dots)
    for (const pt of data.points) {
      const text = pt.label || pt.name;
      const fontSize = m.labelSize;
      const width = estimateTextWidth(text, fontSize);
      const height = fontSize * 1.18;
      const descent = fontSize * 0.32;
      const out = unitVec(pt.x - cx, pt.y - cy) ?? [0, -1];
      const baseAngle = Math.atan2(out[1], out[0]);
      const radii = [m.vertexLabelOffset, m.vertexLabelOffset * 1.5, m.vertexLabelOffset * 2.1];
      const cands: LabelCandidate[] = [];

      for (let ri = 0; ri < radii.length; ri += 1) {
        const r = radii[ri];
        const tierCost = ri === 0 ? 0 : ri === 1 ? 30 : 75;
        for (let ai = 0; ai < VERTEX_ANGLE_OFFSETS_DEG.length; ai += 1) {
          const deg = VERTEX_ANGLE_OFFSETS_DEG[ai];
          const rad = baseAngle + (deg * Math.PI) / 180;
          const cos = Math.cos(rad);
          const sin = Math.sin(rad);
          const anchor: SvgTextAnchor =
            text.length > 2 && Math.abs(cos) > 0.35 ? (cos > 0 ? 'start' : 'end') : 'middle';
          const effR = anchor === 'middle' ? r : r * 0.72;
          const ax = pt.x + cos * effR;
          const ay = pt.y + sin * effR + fontSize * 0.34;
          const angleCost = Math.abs(deg) * 0.08;
          cands.push(
            buildClampedCandidate(ax, ay, anchor, width, height, descent, bounds, tierCost + angleCost),
          );
        }
      }

      const chosen = pickBest(cands, { trimEndpoints: true });
      if (chosen) vertices.set(pt.name, chosen);
    }

    // Priority 2: Angle labels
    for (let idx = 0; idx < data.angles.length; idx += 1) {
      const ang = data.angles[idx];
      if (!ang.label) continue;
      const pA = data.pointMap[ang.a];
      const pB = data.pointMap[ang.b];
      const pC = data.pointMap[ang.c];
      if (!pA || !pB || !pC) continue;

      const a1 = Math.atan2(pA.y - pB.y, pA.x - pB.x);
      const a2 = Math.atan2(pC.y - pB.y, pC.x - pB.x);
      let diff = a2 - a1;
      while (diff <= -Math.PI) diff += Math.PI * 2;
      while (diff > Math.PI) diff -= Math.PI * 2;

      const len1 = Math.hypot(pA.x - pB.x, pA.y - pB.y);
      const len2 = Math.hypot(pC.x - pB.x, pC.y - pB.y);
      const radius = Math.min(m.angleArcRadius, len1 * 0.34, len2 * 0.34);
      const midAngle = a1 + diff / 2;

      const fontSize = m.labelSize * 0.92;
      const width = estimateTextWidth(ang.label, fontSize);
      const height = fontSize * 1.18;
      const descent = fontSize * 0.32;
      const mults = [1.0, 1.45, 1.95];
      const cands: LabelCandidate[] = [];

      for (let mi = 0; mi < mults.length; mi += 1) {
        const dist = radius + m.angleLabelOffset * mults[mi];
        const tierCost = mi === 0 ? 0 : mi === 1 ? 26 : 64;
        for (const deg of ANGLE_LABEL_OFFSETS_DEG) {
          const rad = midAngle + (deg * Math.PI) / 180;
          const ax = pB.x + Math.cos(rad) * dist;
          const ay = pB.y + Math.sin(rad) * dist + fontSize * 0.34;
          cands.push(
            buildClampedCandidate(ax, ay, 'middle', width, height, descent, bounds, tierCost + Math.abs(deg) * 0.25),
          );
        }
      }
      // Exterior fallback behind vertex if acute angle interior is packed
      const extRad = midAngle + Math.PI;
      cands.push(
        buildClampedCandidate(
          pB.x + Math.cos(extRad) * (m.angleLabelOffset * 1.35),
          pB.y + Math.sin(extRad) * (m.angleLabelOffset * 1.35) + fontSize * 0.34,
          'middle',
          width,
          height,
          descent,
          bounds,
          95,
        ),
      );

      const chosen = pickBest(cands, { trimEndpoints: false });
      if (chosen) angles.set(idx, chosen);
    }

    // Priority 3: Segment labels (perpendicular normal offset away from centroid)
    for (let idx = 0; idx < data.segments.length; idx += 1) {
      const seg = data.segments[idx];
      if (!seg.label) continue;
      const p1 = data.pointMap[seg.from];
      const p2 = data.pointMap[seg.to];
      if (!p1 || !p2) continue;

      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const norm = unitVec(-dy, dx);
      if (!norm) continue;

      const mx = (p1.x + p2.x) / 2;
      const my = (p1.y + p2.y) / 2;
      const dot = (mx - cx) * norm[0] + (my - cy) * norm[1];
      const prefSide =
        Math.abs(dot) > 1e-4 * s
          ? dot > 0
            ? 1
            : -1
          : norm[1] < -0.1 || (Math.abs(norm[1]) <= 0.1 && norm[0] > 0)
            ? 1
            : -1;

      const fontSize = m.labelSize * 0.94;
      const width = estimateTextWidth(seg.label, fontSize);
      const height = fontSize * 1.18;
      const descent = fontSize * 0.32;
      const extraTickPad = seg.ticks ? 4.5 * s : 0;
      const basePerp = 13 * s + extraTickPad;

      const sides = [prefSide, -prefSide];
      const tPositions = [0.5, 0.36, 0.64];
      const mults = [1.0, 1.5, 2.15];
      const cands: LabelCandidate[] = [];

      for (let si = 0; si < sides.length; si += 1) {
        const side = sides[si];
        const nx = norm[0] * side;
        const ny = norm[1] * side;
        const sideCost = si === 0 ? 0 : 18;

        for (let ti = 0; ti < tPositions.length; ti += 1) {
          const t = tPositions[ti];
          const px = p1.x + dx * t;
          const py = p1.y + dy * t;
          const tCost = ti === 0 ? 0 : 12;

          for (let mi = 0; mi < mults.length; mi += 1) {
            const mult = mults[mi];
            const distCost = mi === 0 ? 0 : mi === 1 ? 28 : 66;
            const d = basePerp * mult;

            if (Math.abs(nx) >= 0.35) {
              const anchor: SvgTextAnchor = nx > 0 ? 'start' : 'end';
              const ax = px + nx * (d * 0.85);
              const ay = py + ny * (d * 0.85 + height * 0.28) + fontSize * 0.34;
              cands.push(
                buildClampedCandidate(
                  ax,
                  ay,
                  anchor,
                  width,
                  height,
                  descent,
                  bounds,
                  sideCost + tCost + distCost,
                ),
              );
              // Also offer centered perpendicular candidate cleared by rectangle support distance
              const supportDist = (width / 2) * Math.abs(nx) + (height / 2) * Math.abs(ny) + 6 * s * mult;
              cands.push(
                buildClampedCandidate(
                  px + nx * supportDist,
                  py + ny * supportDist + fontSize * 0.34,
                  'middle',
                  width,
                  height,
                  descent,
                  bounds,
                  sideCost + tCost + distCost + 8,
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
                  height,
                  descent,
                  bounds,
                  sideCost + tCost + distCost,
                ),
              );
            }
          }
        }
      }

      const chosen = pickBest(cands, { trimEndpoints: false, ownSegIdx: idx });
      if (chosen) segments.set(idx, chosen);
    }

    // Priority 4: Circle labels
    for (let idx = 0; idx < data.circles.length; idx += 1) {
      const circle = data.circles[idx];
      if (!circle.label) continue;
      const fontSize = m.labelSize;
      const width = estimateTextWidth(circle.label, fontSize);
      const height = fontSize * 1.18;
      const descent = fontSize * 0.32;
      const radii = [circle.r + m.circleLabelOffset, circle.r + m.circleLabelOffset * 2.2];
      const cands: LabelCandidate[] = [];

      for (let ri = 0; ri < radii.length; ri += 1) {
        const r = radii[ri];
        const tierCost = ri === 0 ? 0 : 28;
        for (let ai = 0; ai < CIRCLE_LABEL_ANGLES_DEG.length; ai += 1) {
          const rad = (CIRCLE_LABEL_ANGLES_DEG[ai] * Math.PI) / 180;
          const cos = Math.cos(rad);
          const sin = Math.sin(rad);
          const anchor: SvgTextAnchor =
            Math.abs(cos) > 0.35 ? (cos > 0 ? 'start' : 'end') : 'middle';
          const ax = circle.cx + cos * r;
          const ay = circle.cy + sin * r + fontSize * 0.34;
          cands.push(
            buildClampedCandidate(ax, ay, anchor, width, height, descent, bounds, tierCost + ai * 3),
          );
        }
      }

      const chosen = pickBest(cands, { trimEndpoints: false });
      if (chosen) circles.set(idx, chosen);
    }

    return { vertices, angles, segments, circles };
  }, [data, vx, vy, vw, vh, cx, cy, m]);

  return (
    <figure className="md-diagram">
      <div className="md-diagram__canvas">
        <svg
          className="md-diagram__svg md-diagram__svg--geometry"
          viewBox={`${vx} ${vy} ${vw} ${vh}`}
          role="img"
          aria-label={ariaLabel}
        >
          <title>{ariaLabel}</title>

          {/* Optional unit square grid (клетчатая бумага) */}
          {gridLines ? (
            <g className="md-diagram__grid">
              <rect
                x={vx}
                y={vy}
                width={vw}
                height={vh}
                fill="var(--surface)"
                stroke="rgba(var(--ink-rgb), 0.12)"
                strokeWidth={m.scale * 0.9}
              />
              {gridLines.xs.map((gx) => (
                <line
                  key={`ggx-${gx}`}
                  x1={gx}
                  y1={vy}
                  x2={gx}
                  y2={vy + vh}
                  stroke="rgba(var(--ink-rgb), 0.1)"
                  strokeWidth={m.scale * 0.85}
                />
              ))}
              {gridLines.ys.map((gy) => (
                <line
                  key={`ggy-${gy}`}
                  x1={vx}
                  y1={gy}
                  x2={vx + vw}
                  y2={gy}
                  stroke="rgba(var(--ink-rgb), 0.1)"
                  strokeWidth={m.scale * 0.85}
                />
              ))}
            </g>
          ) : null}

          {/* Polygons */}
          {data.polygons.map((poly, idx) => {
            const pts = poly.vertices
              .map((v) => data.pointMap[v])
              .filter(Boolean)
              .map((p) => `${p.x},${p.y}`)
              .join(' ');
            return (
              <polygon
                key={`poly-${idx}`}
                points={pts}
                fill={poly.fill ? 'rgba(var(--accent-rgb), 0.08)' : 'rgba(var(--accent-rgb), 0.06)'}
                stroke="var(--ink)"
                strokeWidth={m.strokeWidth}
                strokeLinejoin="round"
              />
            );
          })}

          {/* Circles */}
          {data.circles.map((circle, idx) => (
            <circle
              key={`circle-${idx}`}
              cx={circle.cx}
              cy={circle.cy}
              r={circle.r}
              fill="rgba(var(--accent-rgb), 0.04)"
              stroke={circle.dashed ? 'var(--ink-2)' : 'var(--ink)'}
              strokeWidth={m.strokeWidth}
              strokeDasharray={
                circle.dashed ? `${fmtSvg(m.dashLength)} ${fmtSvg(m.dashGap)}` : undefined
              }
            />
          ))}

          {/* Right-angle markers */}
          {data.rightAngles.map((ra, idx) => {
            const pA = data.pointMap[ra.a];
            const pB = data.pointMap[ra.b];
            const pC = data.pointMap[ra.c];
            if (!pA || !pB || !pC) return null;
            const u1 = unitVec(pA.x - pB.x, pA.y - pB.y);
            const u2 = unitVec(pC.x - pB.x, pC.y - pB.y);
            if (!u1 || !u2) return null;
            const len1 = Math.hypot(pA.x - pB.x, pA.y - pB.y);
            const len2 = Math.hypot(pC.x - pB.x, pC.y - pB.y);
            const size = Math.min(m.rightAngleSize, len1 * 0.28, len2 * 0.28);
            const q1x = pB.x + u1[0] * size;
            const q1y = pB.y + u1[1] * size;
            const q2x = pB.x + (u1[0] + u2[0]) * size;
            const q2y = pB.y + (u1[1] + u2[1]) * size;
            const q3x = pB.x + u2[0] * size;
            const q3y = pB.y + u2[1] * size;
            return (
              <polyline
                key={`ra-${idx}`}
                points={`${fmtSvg(q1x)},${fmtSvg(q1y)} ${fmtSvg(q2x)},${fmtSvg(q2y)} ${fmtSvg(q3x)},${fmtSvg(q3y)}`}
                fill="none"
                stroke="var(--accent-ink)"
                strokeWidth={m.rightAngleStrokeWidth}
                strokeLinejoin="miter"
              />
            );
          })}

          {/* Angle arcs */}
          {data.angles.map((ang, idx) => {
            const pA = data.pointMap[ang.a];
            const pB = data.pointMap[ang.b];
            const pC = data.pointMap[ang.c];
            if (!pA || !pB || !pC) return null;
            const a1 = Math.atan2(pA.y - pB.y, pA.x - pB.x);
            const a2 = Math.atan2(pC.y - pB.y, pC.x - pB.x);
            let diff = a2 - a1;
            while (diff <= -Math.PI) diff += Math.PI * 2;
            while (diff > Math.PI) diff -= Math.PI * 2;

            const len1 = Math.hypot(pA.x - pB.x, pA.y - pB.y);
            const len2 = Math.hypot(pC.x - pB.x, pC.y - pB.y);
            const radius = Math.min(m.angleArcRadius, len1 * 0.34, len2 * 0.34);
            const startX = pB.x + Math.cos(a1) * radius;
            const startY = pB.y + Math.sin(a1) * radius;
            const endX = pB.x + Math.cos(a1 + diff) * radius;
            const endY = pB.y + Math.sin(a1 + diff) * radius;
            const sweepFlag = diff >= 0 ? 1 : 0;

            return (
              <path
                key={`ang-${idx}`}
                d={`M ${fmtSvg(startX)} ${fmtSvg(startY)} A ${fmtSvg(radius)} ${fmtSvg(radius)} 0 0 ${sweepFlag} ${fmtSvg(endX)} ${fmtSvg(endY)}`}
                fill="none"
                stroke="var(--success)"
                strokeWidth={m.angleStrokeWidth}
              />
            );
          })}

          {/* Segments */}
          {data.segments.map((seg, idx) => {
            const p1 = data.pointMap[seg.from];
            const p2 = data.pointMap[seg.to];
            if (!p1 || !p2) return null;
            const mx = (p1.x + p2.x) / 2;
            const my = (p1.y + p2.y) / 2;
            const dx = p2.x - p1.x;
            const dy = p2.y - p1.y;
            const segLen = Math.hypot(dx, dy);
            const dirVec = unitVec(dx, dy);
            const norm = unitVec(-dy, dx);
            const segStroke = seg.dashed ? 'var(--ink-2)' : 'var(--ink)';

            let lineX2 = p2.x;
            let lineY2 = p2.y;
            let arrowPoints: string | null = null;
            if (seg.arrow && dirVec && norm && segLen > 1e-6) {
              const tipBack = Math.min(m.pointRadius * 0.75, segLen * 0.12);
              const headLen = Math.min(11 * m.scale, segLen * 0.35);
              const headHalf = headLen * 0.42;
              const tipX = p2.x - dirVec[0] * tipBack;
              const tipY = p2.y - dirVec[1] * tipBack;
              const baseX = tipX - dirVec[0] * headLen;
              const baseY = tipY - dirVec[1] * headLen;
              lineX2 = baseX + dirVec[0] * headLen * 0.25;
              lineY2 = baseY + dirVec[1] * headLen * 0.25;
              const w1x = baseX + norm[0] * headHalf;
              const w1y = baseY + norm[1] * headHalf;
              const w2x = baseX - norm[0] * headHalf;
              const w2y = baseY - norm[1] * headHalf;
              arrowPoints = `${fmtSvg(tipX)},${fmtSvg(tipY)} ${fmtSvg(w1x)},${fmtSvg(w1y)} ${fmtSvg(w2x)},${fmtSvg(w2y)}`;
            }

            const tickLines: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
            if (seg.ticks && dirVec && norm && segLen > 1e-6) {
              const tickHalf = Math.min(5.5 * m.scale, segLen * 0.18);
              const tickGap = Math.min(4.8 * m.scale, segLen * 0.12);
              const offsets =
                seg.ticks === 1
                  ? [0]
                  : seg.ticks === 2
                    ? [-tickGap / 2, tickGap / 2]
                    : [-tickGap, 0, tickGap];
              for (const off of offsets) {
                const tx = mx + dirVec[0] * off;
                const ty = my + dirVec[1] * off;
                tickLines.push({
                  x1: tx - norm[0] * tickHalf,
                  y1: ty - norm[1] * tickHalf,
                  x2: tx + norm[0] * tickHalf,
                  y2: ty + norm[1] * tickHalf,
                });
              }
            }

            return (
              <g key={`seg-${idx}`}>
                <line
                  x1={p1.x}
                  y1={p1.y}
                  x2={lineX2}
                  y2={lineY2}
                  stroke={segStroke}
                  strokeWidth={m.strokeWidth}
                  strokeDasharray={seg.dashed ? `${fmtSvg(m.dashLength)} ${fmtSvg(m.dashGap)}` : undefined}
                  strokeLinecap="round"
                />
                {arrowPoints ? (
                  <polygon
                    points={arrowPoints}
                    fill={segStroke}
                    className="md-diagram__arrow"
                  />
                ) : null}
                {tickLines.map((tk, tIdx) => (
                  <line
                    key={`tk-${tIdx}`}
                    x1={fmtSvg(tk.x1)}
                    y1={fmtSvg(tk.y1)}
                    x2={fmtSvg(tk.x2)}
                    y2={fmtSvg(tk.y2)}
                    stroke={segStroke}
                    strokeWidth={m.strokeWidth * 0.85}
                    strokeLinecap="round"
                    className="md-diagram__seg-tick"
                  />
                ))}
              </g>
            );
          })}

          {/* Vertex dots */}
          {data.points.map((pt) => (
            <circle
              key={`pt-dot-${pt.name}`}
              cx={pt.x}
              cy={pt.y}
              r={m.pointRadius}
              fill="var(--ink)"
              stroke="var(--surface)"
              strokeWidth={m.pointOutlineWidth}
            />
          ))}

          {/* De-overlapped, viewBox-clamped labels (rendered above all primitives) */}
          <g className="md-diagram__labels">
            {data.circles.map((circle, idx) => {
              if (!circle.label) return null;
              const placed = placedLabels.circles.get(idx);
              if (!placed) return null;
              return (
                <text
                  key={`circle-lbl-${idx}`}
                  x={fmtSvg(placed.x)}
                  y={fmtSvg(placed.y)}
                  textAnchor={placed.textAnchor}
                  fontSize={m.labelSize}
                  fill="var(--ink-2)"
                  className="md-diagram__label"
                  style={labelStyle}
                >
                  {circle.label}
                </text>
              );
            })}

            {data.angles.map((ang, idx) => {
              if (!ang.label) return null;
              const placed = placedLabels.angles.get(idx);
              if (!placed) return null;
              return (
                <text
                  key={`ang-lbl-${idx}`}
                  x={fmtSvg(placed.x)}
                  y={fmtSvg(placed.y)}
                  textAnchor={placed.textAnchor}
                  fontSize={m.labelSize * 0.92}
                  fontWeight={500}
                  fill="var(--success)"
                  className="md-diagram__label"
                  style={labelStyle}
                >
                  {ang.label}
                </text>
              );
            })}

            {data.segments.map((seg, idx) => {
              if (!seg.label) return null;
              const placed = placedLabels.segments.get(idx);
              if (!placed) return null;
              return (
                <text
                  key={`seg-lbl-${idx}`}
                  x={fmtSvg(placed.x)}
                  y={fmtSvg(placed.y)}
                  textAnchor={placed.textAnchor}
                  fontSize={m.labelSize * 0.94}
                  fontWeight={500}
                  fill="var(--accent-ink)"
                  className="md-diagram__label"
                  style={labelStyle}
                >
                  {seg.label}
                </text>
              );
            })}

            {data.points.map((pt) => {
              const placed = placedLabels.vertices.get(pt.name);
              if (!placed) return null;
              return (
                <text
                  key={`pt-lbl-${pt.name}`}
                  x={fmtSvg(placed.x)}
                  y={fmtSvg(placed.y)}
                  textAnchor={placed.textAnchor}
                  fontSize={m.labelSize}
                  fontWeight={600}
                  fill="var(--ink)"
                  className="md-diagram__label"
                  style={labelStyle}
                >
                  {pt.label || pt.name}
                </text>
              );
            })}
          </g>
        </svg>
      </div>

      {data.title ? (
        <figcaption className="md-diagram__caption">
          <MathText className="md-diagram__title" text={data.title} />
        </figcaption>
      ) : null}
    </figure>
  );
}

const NL_WIDTH = 520;
const NL_PAD_LEFT = 32;
const NL_PAD_RIGHT = 36;

function NumberLineSvg({ data, uid }: { data: ParsedNumberLineDiagram; uid: string }) {
  const [xMin, xMax] = data.range;
  const span = xMax - xMin;
  const innerW = NL_WIDTH - NL_PAD_LEFT - NL_PAD_RIGHT;
  const hasIntervals = data.intervals.length > 0;
  const hasIntervalLabels = data.intervals.some((iv) => Boolean(iv.label));
  const height = hasIntervalLabels ? 142 : 124;
  const axisY = hasIntervalLabels ? 86 : 70;

  const toSvgX = (x: number) => NL_PAD_LEFT + ((x - xMin) / span) * innerW;
  const clampX = (sx: number) => Math.max(NL_PAD_LEFT - 8, Math.min(NL_PAD_LEFT + innerW + 8, sx));

  const hatchId = `${uid}-nl-hatch`;
  const arrowId = `${uid}-nl-arrow`;

  // Collect finite endpoint coordinates that are not already close to an explicit/nice tick
  const extraEndpointTicks = useMemo(() => {
    const tickPx = data.ticks.map((t) => toSvgX(t));
    const extras: number[] = [];
    const addCandidate = (v: number | null) => {
      if (v === null || v < xMin - 1e-9 || v > xMax + 1e-9) return;
      const sx = toSvgX(v);
      const nearExisting = tickPx.some((tx) => Math.abs(tx - sx) < 18);
      const nearExtra = extras.some((ev) => Math.abs(toSvgX(ev) - sx) < 18);
      if (!nearExisting && !nearExtra) extras.push(v);
    };
    for (const iv of data.intervals) {
      addCandidate(iv.from);
      addCandidate(iv.to);
    }
    for (const pt of data.points) {
      addCandidate(pt.x);
    }
    return extras;
  }, [data.intervals, data.points, data.ticks, xMin, xMax]);

  const ariaLabel = data.title || 'Числовая прямая';

  return (
    <figure className="md-diagram">
      <div className="md-diagram__canvas">
        <svg
          className="md-diagram__svg md-diagram__svg--numberline"
          viewBox={`0 0 ${NL_WIDTH} ${height}`}
          role="img"
          aria-label={ariaLabel}
        >
          <title>{ariaLabel}</title>
          <defs>
            <marker
              id={arrowId}
              viewBox="0 0 8 8"
              refX="6.5"
              refY="4"
              markerWidth="6"
              markerHeight="6"
              orient="auto"
            >
              <path d="M 0 1 L 7 4 L 0 7 z" fill="rgba(var(--ink-rgb), 0.72)" />
            </marker>
            <pattern
              id={hatchId}
              width={7}
              height={7}
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(45)"
            >
              <line
                x1={0}
                y1={0}
                x2={0}
                y2={7}
                stroke="rgba(var(--accent-rgb), 0.42)"
                strokeWidth={1.6}
              />
            </pattern>
          </defs>

          {/* Shaded intervals (textbook hatch above axis + cobalt bar on axis) */}
          {data.intervals.map((iv, idx) => {
            const leftInf = iv.from === null;
            const rightInf = iv.to === null;
            const leftX = leftInf ? NL_PAD_LEFT - 10 : clampX(toSvgX(iv.from as number));
            const rightX = rightInf
              ? NL_PAD_LEFT + innerW + 6
              : clampX(toSvgX(iv.to as number));
            if (rightX <= leftX) return null;

            const bandH = 18 + (idx % 2) * 5;
            const bandTop = axisY - bandH;
            const fromVisible =
              iv.from !== null && iv.from >= xMin - 1e-9 && iv.from <= xMax + 1e-9;
            const toVisible = iv.to !== null && iv.to >= xMin - 1e-9 && iv.to <= xMax + 1e-9;

            return (
              <g key={`iv-${idx}`} className="md-diagram__interval">
                <rect
                  x={leftX}
                  y={bandTop}
                  width={rightX - leftX}
                  height={bandH}
                  fill="rgba(var(--accent-rgb), 0.08)"
                />
                <rect
                  x={leftX}
                  y={bandTop}
                  width={rightX - leftX}
                  height={bandH}
                  fill={`url(#${hatchId})`}
                />
                <line
                  x1={leftX}
                  y1={bandTop}
                  x2={rightX}
                  y2={bandTop}
                  stroke="rgba(var(--accent-rgb), 0.58)"
                  strokeWidth={1.3}
                />
                {fromVisible ? (
                  <line
                    x1={leftX}
                    y1={bandTop}
                    x2={leftX}
                    y2={axisY}
                    stroke="rgba(var(--accent-rgb), 0.58)"
                    strokeWidth={1.2}
                    strokeDasharray={iv.fromOpen ? '3 2.5' : undefined}
                  />
                ) : null}
                {toVisible ? (
                  <line
                    x1={rightX}
                    y1={bandTop}
                    x2={rightX}
                    y2={axisY}
                    stroke="rgba(var(--accent-rgb), 0.58)"
                    strokeWidth={1.2}
                    strokeDasharray={iv.toOpen ? '3 2.5' : undefined}
                  />
                ) : null}
                {/* Left/right continuation arrows at ±infinity */}
                {leftInf ? (
                  <polygon
                    points={`${fmtSvg(leftX - 6)},${fmtSvg(bandTop + bandH / 2)} ${fmtSvg(leftX + 2)},${fmtSvg(bandTop + bandH / 2 - 4)} ${fmtSvg(leftX + 2)},${fmtSvg(bandTop + bandH / 2 + 4)}`}
                    fill="var(--accent)"
                  />
                ) : null}
                {rightInf ? (
                  <polygon
                    points={`${fmtSvg(rightX + 6)},${fmtSvg(bandTop + bandH / 2)} ${fmtSvg(rightX - 2)},${fmtSvg(bandTop + bandH / 2 - 4)} ${fmtSvg(rightX - 2)},${fmtSvg(bandTop + bandH / 2 + 4)}`}
                    fill="var(--accent)"
                  />
                ) : null}
                {iv.label ? (
                  <text
                    x={(leftX + rightX) / 2}
                    y={bandTop - 6}
                    textAnchor="middle"
                    fontSize={12}
                    fontWeight={500}
                    fill="var(--accent-ink)"
                    className="md-diagram__label"
                  >
                    {iv.label}
                  </text>
                ) : null}
              </g>
            );
          })}

          {/* Main number line axis */}
          <line
            x1={NL_PAD_LEFT - 14}
            y1={axisY}
            x2={NL_PAD_LEFT + innerW + 18}
            y2={axisY}
            stroke="rgba(var(--ink-rgb), 0.72)"
            strokeWidth={1.8}
            markerEnd={`url(#${arrowId})`}
          />

          {/* Cobalt axis highlight bar for intervals */}
          {data.intervals.map((iv, idx) => {
            const leftX = iv.from === null ? NL_PAD_LEFT - 10 : clampX(toSvgX(iv.from));
            const rightX = iv.to === null ? NL_PAD_LEFT + innerW + 6 : clampX(toSvgX(iv.to));
            if (rightX <= leftX) return null;
            return (
              <line
                key={`iv-bar-${idx}`}
                x1={leftX}
                y1={axisY}
                x2={rightX}
                y2={axisY}
                stroke="var(--accent-ink)"
                strokeWidth={3.4}
                strokeLinecap="round"
              />
            );
          })}

          {/* Axis ticks & labels */}
          {data.ticks.map((tx) => {
            const sx = toSvgX(tx);
            return (
              <g key={`nl-t-${tx}`}>
                <line
                  x1={sx}
                  y1={axisY - 4.5}
                  x2={sx}
                  y2={axisY + 4.5}
                  stroke="rgba(var(--ink-rgb), 0.56)"
                  strokeWidth={1.2}
                />
                <text
                  x={sx}
                  y={axisY + 21}
                  textAnchor="middle"
                  fontSize={11.5}
                  fill="var(--ink-2)"
                  className="md-diagram__tick"
                >
                  {formatTickNumber(tx)}
                </text>
              </g>
            );
          })}

          {/* Endpoint labels not overlapping regular ticks */}
          {extraEndpointTicks.map((val) => {
            const sx = toSvgX(val);
            return (
              <text
                key={`nl-et-${val}`}
                x={sx}
                y={axisY + 21}
                textAnchor="middle"
                fontSize={11.5}
                fontWeight={500}
                fill="var(--ink)"
                className="md-diagram__tick"
              >
                {formatTickNumber(val)}
              </text>
            );
          })}

          {/* Interval endpoint circles */}
          {data.intervals.map((iv, idx) => {
            const markers: Array<{ x: number; open: boolean; key: string }> = [];
            if (iv.from !== null && iv.from >= xMin - 1e-9 && iv.from <= xMax + 1e-9) {
              markers.push({ x: iv.from, open: iv.fromOpen, key: `iv-l-${idx}` });
            }
            if (iv.to !== null && iv.to >= xMin - 1e-9 && iv.to <= xMax + 1e-9) {
              markers.push({ x: iv.to, open: iv.toOpen, key: `iv-r-${idx}` });
            }
            return markers.map((mk) => (
              <circle
                key={mk.key}
                cx={toSvgX(mk.x)}
                cy={axisY}
                r={4.8}
                fill={mk.open ? 'var(--surface)' : 'var(--accent)'}
                stroke={mk.open ? 'var(--accent)' : 'var(--surface)'}
                strokeWidth={mk.open ? 2.2 : 1.6}
              />
            ));
          })}

          {/* Explicit points */}
          {data.points.map((pt, idx) => {
            if (pt.x < xMin - 1e-9 || pt.x > xMax + 1e-9) return null;
            const sx = toSvgX(pt.x);
            const labelY = hasIntervals ? axisY - 28 : axisY - 14;
            return (
              <g key={`nl-pt-${idx}`}>
                <circle
                  cx={sx}
                  cy={axisY}
                  r={5.2}
                  fill={pt.open ? 'var(--surface)' : 'var(--accent)'}
                  stroke={pt.open ? 'var(--accent)' : 'var(--surface)'}
                  strokeWidth={pt.open ? 2.2 : 1.8}
                />
                {pt.label ? (
                  <text
                    x={sx}
                    y={labelY}
                    textAnchor="middle"
                    fontSize={12.5}
                    fontWeight={600}
                    fill="var(--ink)"
                    className="md-diagram__label"
                  >
                    {pt.label}
                  </text>
                ) : null}
              </g>
            );
          })}
        </svg>
      </div>

      {data.title ? (
        <figcaption className="md-diagram__caption">
          <MathText className="md-diagram__title" text={data.title} />
        </figcaption>
      ) : null}
    </figure>
  );
}

const CHART_WIDTH = 520;
const CHART_HEIGHT = 320;

function ChartSvg({ data, uid }: { data: ParsedChartDiagram; uid: string }) {
  const [yMin, yMax] = data.yRange;
  const padLeft = data.yLabel ? 58 : 46;
  const padRight = 24;
  const padTop = 26;
  const padBottom = data.xLabel ? 54 : 38;

  const innerW = CHART_WIDTH - padLeft - padRight;
  const innerH = CHART_HEIGHT - padTop - padBottom;
  const ySpan = yMax - yMin;

  const toSvgY = (y: number) => padTop + ((yMax - y) / ySpan) * innerH;
  const count = data.items.length;
  const slotW = innerW / Math.max(1, count);
  const catX = (idx: number) => padLeft + slotW * (idx + 0.5);

  const clipId = `${uid}-chart-clip`;
  const zeroVisible = yMin < 0 && yMax > 0;
  const baseVal = Math.max(yMin, Math.min(yMax, 0));
  const baseY = toSvgY(baseVal);
  const barW = Math.max(8, Math.min(46, slotW * 0.6));
  const xTickFontSize = count > 10 ? 9.5 : count > 7 ? 10.5 : 11;

  const linePoints =
    data.chartType === 'line'
      ? data.items.map((d, i) => `${catX(i).toFixed(2)},${toSvgY(d.value).toFixed(2)}`).join(' ')
      : '';

  const ariaLabel =
    data.title || (data.chartType === 'line' ? 'Линейная диаграмма' : 'Столбчатая диаграмма');

  return (
    <figure className="md-diagram">
      <div className="md-diagram__canvas">
        <svg
          className="md-diagram__svg md-diagram__svg--chart"
          viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
          role="img"
          aria-label={ariaLabel}
        >
          <title>{ariaLabel}</title>
          <defs>
            <clipPath id={clipId}>
              <rect x={padLeft} y={padTop} width={innerW} height={innerH} />
            </clipPath>
          </defs>

          {/* Plot frame */}
          <rect
            x={padLeft}
            y={padTop}
            width={innerW}
            height={innerH}
            fill="var(--surface)"
            stroke="rgba(var(--ink-rgb), 0.1)"
            strokeWidth={1}
          />

          {/* Horizontal gridlines */}
          {data.yTicks.map((ty) => {
            const sy = toSvgY(ty);
            return (
              <line
                key={`cgy-${ty}`}
                x1={padLeft}
                y1={sy}
                x2={padLeft + innerW}
                y2={sy}
                stroke="rgba(var(--ink-rgb), 0.08)"
                strokeWidth={1}
              />
            );
          })}

          {/* Subtle vertical guides for line charts */}
          {data.chartType === 'line'
            ? data.items.map((_, i) => (
                <line
                  key={`cgx-${i}`}
                  x1={catX(i)}
                  y1={padTop}
                  x2={catX(i)}
                  y2={padTop + innerH}
                  stroke="rgba(var(--ink-rgb), 0.05)"
                  strokeWidth={1}
                />
              ))
            : null}

          {/* Zero baseline when range crosses 0 */}
          {zeroVisible ? (
            <line
              x1={padLeft}
              y1={baseY}
              x2={padLeft + innerW}
              y2={baseY}
              stroke="rgba(var(--ink-rgb), 0.42)"
              strokeWidth={1.2}
            />
          ) : null}

          {/* Axes */}
          <line
            x1={padLeft}
            y1={padTop}
            x2={padLeft}
            y2={padTop + innerH}
            stroke="rgba(var(--ink-rgb), 0.56)"
            strokeWidth={1.3}
          />
          <line
            x1={padLeft}
            y1={padTop + innerH}
            x2={padLeft + innerW}
            y2={padTop + innerH}
            stroke="rgba(var(--ink-rgb), 0.56)"
            strokeWidth={1.3}
          />

          {/* Y-axis ticks & numeric labels */}
          {data.yTicks.map((ty) => {
            const sy = toSvgY(ty);
            return (
              <g key={`cty-${ty}`}>
                <line
                  x1={padLeft - 3.5}
                  y1={sy}
                  x2={padLeft}
                  y2={sy}
                  stroke="rgba(var(--ink-rgb), 0.48)"
                  strokeWidth={1}
                />
                <text
                  x={padLeft - 7}
                  y={sy + 3.5}
                  textAnchor="end"
                  fontSize={11}
                  fill="var(--ink-3)"
                  className="md-diagram__tick"
                >
                  {formatTickNumber(ty)}
                </text>
              </g>
            );
          })}

          {/* Bars or Line series */}
          {data.chartType === 'bar' ? (
            <g clipPath={`url(#${clipId})`}>
              {data.items.map((item, i) => {
                const clampedVal = Math.max(yMin, Math.min(yMax, item.value));
                const vy = toSvgY(clampedVal);
                const rectY = Math.min(vy, baseY);
                const rectH = Math.max(1, Math.abs(baseY - vy));
                return (
                  <rect
                    key={`bar-${i}`}
                    x={catX(i) - barW / 2}
                    y={rectY}
                    width={barW}
                    height={rectH}
                    rx={2}
                    fill="var(--accent)"
                  />
                );
              })}
            </g>
          ) : (
            <g clipPath={`url(#${clipId})`}>
              <polyline
                points={linePoints}
                fill="none"
                stroke="var(--accent-ink)"
                strokeWidth={2.2}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </g>
          )}

          {/* Line point dots & optional value labels */}
          {data.items.map((item, i) => {
            const sx = catX(i);
            const clampedVal = Math.max(yMin, Math.min(yMax, item.value));
            const sy = toSvgY(clampedVal);
            const rectY = Math.min(sy, baseY);
            const rectH = Math.abs(baseY - sy);
            const valueY =
              data.chartType === 'bar'
                ? item.value >= baseVal
                  ? Math.max(padTop + 11, rectY - 5)
                  : Math.min(padTop + innerH - 4, rectY + rectH + 13)
                : Math.max(padTop + 12, sy - 9);
            return (
              <g key={`citem-${i}`}>
                {data.chartType === 'line' ? (
                  <circle
                    cx={sx}
                    cy={sy}
                    r={4.2}
                    fill="var(--accent)"
                    stroke="var(--surface)"
                    strokeWidth={1.8}
                  />
                ) : null}
                {data.showValues ? (
                  <text
                    x={sx}
                    y={valueY}
                    textAnchor="middle"
                    fontSize={11}
                    fontWeight={500}
                    fill="var(--ink)"
                    className="md-diagram__label md-diagram__tick"
                  >
                    {formatTickNumber(item.value)}
                  </text>
                ) : null}
                <line
                  x1={sx}
                  y1={padTop + innerH}
                  x2={sx}
                  y2={padTop + innerH + 3.5}
                  stroke="rgba(var(--ink-rgb), 0.42)"
                  strokeWidth={1}
                />
                <text
                  x={sx}
                  y={padTop + innerH + 17}
                  textAnchor="middle"
                  fontSize={xTickFontSize}
                  fill="var(--ink-2)"
                >
                  {item.label}
                </text>
              </g>
            );
          })}

          {/* Optional axis labels */}
          {data.xLabel ? (
            <text
              x={padLeft + innerW / 2}
              y={CHART_HEIGHT - 10}
              textAnchor="middle"
              fontSize={12}
              fontWeight={500}
              fill="var(--ink-2)"
            >
              {data.xLabel}
            </text>
          ) : null}
          {data.yLabel ? (
            <text
              x={15}
              y={padTop + innerH / 2}
              textAnchor="middle"
              fontSize={12}
              fontWeight={500}
              fill="var(--ink-2)"
              transform={`rotate(-90 15 ${padTop + innerH / 2})`}
            >
              {data.yLabel}
            </text>
          ) : null}
        </svg>
      </div>

      {data.title ? (
        <figcaption className="md-diagram__caption">
          <MathText className="md-diagram__title" text={data.title} />
        </figcaption>
      ) : null}
    </figure>
  );
}

const DIAGRAM_ERROR_LABELS: Record<DiagramKind, { aria: string; accusative: string }> = {
  plot: { aria: 'График не построен', accusative: 'график' },
  geometry: { aria: 'Чертёж не построен', accusative: 'чертёж' },
  numberline: { aria: 'Числовая прямая не построена', accusative: 'числовую прямую' },
  chart: { aria: 'Диаграмма не построена', accusative: 'диаграмму' },
};

export interface MathDiagramProps {
  kind: DiagramKind;
  source: string;
}

export function MathDiagram({ kind, source }: MathDiagramProps) {
  const rawUid = useId();
  const uid = rawUid.replace(/[^a-zA-Z0-9_-]/g, '');
  const parsed = useMemo(() => parseDiagram(kind, source), [kind, source]);

  if (!parsed.ok) {
    const labels = DIAGRAM_ERROR_LABELS[kind] ?? DIAGRAM_ERROR_LABELS.geometry;
    return (
      <figure
        className="md-diagram md-diagram--error"
        role="img"
        aria-label={labels.aria}
      >
        <p className="md-diagram__fallback">
          Не удалось построить {labels.accusative}: {parsed.error}
        </p>
      </figure>
    );
  }

  if (parsed.kind === 'plot') {
    return <PlotSvg data={parsed} uid={uid} />;
  }
  if (parsed.kind === 'numberline') {
    return <NumberLineSvg data={parsed} uid={uid} />;
  }
  if (parsed.kind === 'chart') {
    return <ChartSvg data={parsed} uid={uid} />;
  }

  return <GeometrySvg data={parsed} />;
}
