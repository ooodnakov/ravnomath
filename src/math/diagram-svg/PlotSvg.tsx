import { useMemo } from 'react';
import { formatTickNumber } from '../diagram/shared.ts';
import type { ParsedPlotDiagram } from '../diagram/shared.ts';
import { diagramColor } from '../diagramColors';
import { MathText } from '../MathText';
import {
  buildClampedCandidate,
  estimateTextWidth,
  pointInBox,
  rectOverlapArea,
} from './labelPlacement.ts';
import type { Box2D, LabelCandidate, PlacedLabel, SvgTextAnchor } from './labelPlacement.ts';

const PLOT_WIDTH = 480;
const PLOT_HEIGHT = 320;
const PLOT_PAD_LEFT = 44;
const PLOT_PAD_RIGHT = 24;
const PLOT_PAD_TOP = 20;
const PLOT_PAD_BOTTOM = 34;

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

export function PlotSvg({ data, uid }: { data: ParsedPlotDiagram; uid: string }) {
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
