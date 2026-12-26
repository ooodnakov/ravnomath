import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, Minus, Plus, RotateCcw } from 'lucide-react';
import { diagramColor } from '../diagramColors';
import { placeExploreLabels } from '../diagram-svg/exploreLabelPlacement.ts';
import { SvgMathLabel } from '../diagram-svg/SvgMathLabel';
import { formatMathLabelForKaTeX, formatSvgMathPlainText } from '../diagram-svg/svgMathFormat.ts';
import {
  clampSliderValue,
  computeExploreTicks,
  evaluateExploreCircle,
  evaluateExploreGoal,
  evaluateExplorePoint,
  evaluateExplorePolygon,
  evaluateExploreReadout,
  evaluateExploreSegment,
  evaluateExploreVector,
  formatExploreNumber,
  formatExploreTick,
  getDefaultSliderValues,
  sampleExploreFunction,
} from '../../../shared/math/interactive/exploreEngine.ts';
import type { ParsedExploreBlock } from '../../../shared/math/interactive/types.ts';
import { MathText } from '../MathText';
import { KIND_LABELS, RichMathText } from './shared';

const PLOT_WIDTH = 480;
const PLOT_HEIGHT = 320;
const PLOT_PAD_LEFT = 44;
const PLOT_PAD_RIGHT = 24;
const PLOT_PAD_TOP = 20;
const PLOT_PAD_BOTTOM = 34;

export function ExploreBlockView({
  spec,
  solved,
  onSolved,
}: {
  spec: ParsedExploreBlock;
  solved: boolean;
  onSolved?: () => void;
}) {
  const uid = useId();
  const defaultValues = useMemo(() => getDefaultSliderValues(spec.sliders), [spec.sliders]);
  const [values, setValues] = useState<Record<string, number>>(defaultValues);
  const [goalReached, setGoalReached] = useState<boolean>(solved);
  const [interacted, setInteracted] = useState<boolean>(solved);

  const prevSpecRef = useRef(spec);
  useEffect(() => {
    if (prevSpecRef.current !== spec) {
      prevSpecRef.current = spec;
      setValues(defaultValues);
      setGoalReached(solved);
      setInteracted(solved);
    } else if (solved) {
      setGoalReached(true);
      setInteracted(true);
    }
  }, [spec, defaultValues, solved]);

  const currentGoalMatches = useMemo(
    () => (spec.goal ? evaluateExploreGoal(spec.goal, values) : false),
    [spec.goal, values],
  );

  const isAtDefaults = useMemo(
    () => spec.sliders.every((s) => Math.abs((values[s.name] ?? s.default) - s.default) < 1e-9),
    [spec.sliders, values],
  );

  const updateSlider = (name: string, nextRaw: number) => {
    const slider = spec.sliders.find((s) => s.name === name);
    if (!slider) return;
    const snapped = clampSliderValue(slider, nextRaw);
    const nextValues = { ...values, [name]: snapped };
    setValues(nextValues);

    if (!interacted) {
      setInteracted(true);
      if (!spec.goal) {
        onSolved?.();
      }
    }
    if (spec.goal && evaluateExploreGoal(spec.goal, nextValues)) {
      setGoalReached(true);
      onSolved?.();
    }
  };

  const handleReset = () => {
    setValues(defaultValues);
  };

  const innerW = PLOT_WIDTH - PLOT_PAD_LEFT - PLOT_PAD_RIGHT;
  const innerH = PLOT_HEIGHT - PLOT_PAD_TOP - PLOT_PAD_BOTTOM;

  const [viewXRange, viewYRange] = useMemo((): [[number, number], [number, number]] => {
    const [rxMin, rxMax] = spec.xRange;
    const [ryMin, ryMax] = spec.yRange;
    if (!spec.equalAxis) return [spec.xRange, spec.yRange];
    const xSpan = rxMax - rxMin;
    const ySpan = ryMax - ryMin;
    const scale = Math.min(innerW / xSpan, innerH / ySpan);
    const effXSpan = innerW / scale;
    const effYSpan = innerH / scale;
    const xMid = (rxMin + rxMax) / 2;
    const yMid = (ryMin + ryMax) / 2;
    return [
      [xMid - effXSpan / 2, xMid + effXSpan / 2],
      [yMid - effYSpan / 2, yMid + effYSpan / 2],
    ];
  }, [spec.xRange, spec.yRange, spec.equalAxis, innerW, innerH]);

  const xTicks = useMemo(
    () => (spec.hasPlot ? computeExploreTicks(viewXRange[0], viewXRange[1]) : []),
    [spec.hasPlot, viewXRange],
  );
  const yTicks = useMemo(
    () => (spec.hasPlot ? computeExploreTicks(viewYRange[0], viewYRange[1]) : []),
    [spec.hasPlot, viewYRange],
  );

  const sampledFns = useMemo(() => {
    if (!spec.hasPlot) return [];
    return spec.fns.map((fn) => ({
      ...fn,
      polylines: sampleExploreFunction(fn.ast, viewXRange, viewYRange, values),
    }));
  }, [spec.hasPlot, spec.fns, viewXRange, viewYRange, values]);

  const evaluatedPolygons = useMemo(() => {
    if (!spec.hasPlot) return [];
    return spec.polygons
      .map((poly) => {
        const vertices = evaluateExplorePolygon(poly, values);
        return vertices
          ? {
              vertices,
              label: poly.label,
              color: poly.color,
              fill: poly.fill,
              dashed: poly.dashed,
            }
          : null;
      })
      .filter(
        (
          item,
        ): item is {
          vertices: Array<{ x: number; y: number }>;
          label: string | undefined;
          color: string;
          fill: boolean;
          dashed: boolean;
        } => item !== null,
      );
  }, [spec.hasPlot, spec.polygons, values]);

  const evaluatedCircles = useMemo(() => {
    if (!spec.hasPlot) return [];
    return spec.circles
      .map((circle) => {
        const coords = evaluateExploreCircle(circle, values);
        return coords
          ? {
              ...coords,
              label: circle.label,
              color: circle.color,
              dashed: circle.dashed,
              fill: circle.fill,
            }
          : null;
      })
      .filter(
        (
          item,
        ): item is {
          cx: number;
          cy: number;
          r: number;
          label: string | undefined;
          color: string;
          dashed: boolean;
          fill: boolean;
        } => item !== null,
      );
  }, [spec.hasPlot, spec.circles, values]);

  const evaluatedSegments = useMemo(() => {
    if (!spec.hasPlot) return [];
    return spec.segments
      .map((seg) => {
        const coords = evaluateExploreSegment(seg, values);
        return coords
          ? {
              ...coords,
              label: seg.label,
              color: seg.color,
              dashed: seg.dashed,
            }
          : null;
      })
      .filter(
        (
          item,
        ): item is {
          x1: number;
          y1: number;
          x2: number;
          y2: number;
          label: string | undefined;
          color: string;
          dashed: boolean;
        } => item !== null,
      );
  }, [spec.hasPlot, spec.segments, values]);

  const evaluatedVectors = useMemo(() => {
    if (!spec.hasPlot) return [];
    return spec.vectors
      .map((vec) => {
        const coords = evaluateExploreVector(vec, values);
        return coords
          ? {
              ...coords,
              label: vec.label,
              color: vec.color,
            }
          : null;
      })
      .filter(
        (
          item,
        ): item is {
          x1: number;
          y1: number;
          x2: number;
          y2: number;
          label: string | undefined;
          color: string;
        } => item !== null,
      );
  }, [spec.hasPlot, spec.vectors, values]);

  const evaluatedPoints = useMemo(() => {
    if (!spec.hasPlot) return [];
    return spec.points
      .map((pt) => {
        const coords = evaluateExplorePoint(pt, values);
        return coords ? { ...coords, label: pt.label } : null;
      })
      .filter((pt): pt is { x: number; y: number; label: string | undefined } => pt !== null);
  }, [spec.hasPlot, spec.points, values]);

  const evaluatedReadouts = useMemo(
    () =>
      spec.readouts.map((r) => ({
        ...r,
        formatted: formatExploreNumber(evaluateExploreReadout(r, values), r.precision),
      })),
    [spec.readouts, values],
  );

  const [xMin, xMax] = viewXRange;
  const [yMin, yMax] = viewYRange;
  const scaleX = innerW / (xMax - xMin);
  const scaleY = innerH / (yMax - yMin);
  const toSvgX = (x: number) => PLOT_PAD_LEFT + (x - xMin) * scaleX;
  const toSvgY = (y: number) => PLOT_PAD_TOP + (yMax - y) * scaleY;
  const xAxisVisible = yMin <= 0 && yMax >= 0;
  const yAxisVisible = xMin <= 0 && xMax >= 0;
  const axisY = xAxisVisible ? toSvgY(0) : PLOT_PAD_TOP + innerH;
  const axisX = yAxisVisible ? toSvgX(0) : PLOT_PAD_LEFT;
  const clipId = `${uid}-ix-clip`;
  const arrowId = `${uid}-ix-arrow`;

  const placedLabels = useMemo(() => {
    if (!spec.hasPlot) return null;

    const xTickLabels = xTicks
      .filter((tx) => !(Math.abs(tx) < 1e-9 && xAxisVisible && yAxisVisible))
      .map((tx) => {
        const labelY = axisY > PLOT_PAD_TOP + innerH - 18 ? axisY + 15 : axisY + 16;
        return {
          sx: toSvgX(tx),
          y: Math.min(PLOT_HEIGHT - 8, labelY),
          text: formatExploreTick(tx),
        };
      });

    const yTickLabels = yTicks
      .filter((ty) => !(Math.abs(ty) < 1e-9 && xAxisVisible && yAxisVisible))
      .map((ty) => ({
        x: axisX < PLOT_PAD_LEFT + 28 ? PLOT_PAD_LEFT - 7 : axisX - 7,
        sy: toSvgY(ty),
        text: formatExploreTick(ty),
      }));

    const curveSamples: Array<[number, number]> = [];
    for (const fn of sampledFns) {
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

    const visiblePoints = evaluatedPoints
      .map((pt, idx) =>
        pt.x >= xMin && pt.x <= xMax && pt.y >= yMin && pt.y <= yMax
          ? { idx, sx: toSvgX(pt.x), sy: toSvgY(pt.y), label: pt.label }
          : null,
      )
      .filter((pt): pt is { idx: number; sx: number; sy: number; label: string | undefined } => pt !== null);

    return placeExploreLabels({
      plotWidth: PLOT_WIDTH,
      plotHeight: PLOT_HEIGHT,
      padLeft: PLOT_PAD_LEFT,
      padRight: PLOT_PAD_RIGHT,
      padTop: PLOT_PAD_TOP,
      padBottom: PLOT_PAD_BOTTOM,
      axisX,
      axisY,
      xAxisVisible,
      yAxisVisible,
      xTickLabels,
      yTickLabels,
      curveSamples,
      points: visiblePoints,
      segments: evaluatedSegments.map((seg, idx) => ({
        idx,
        sx1: toSvgX(seg.x1),
        sy1: toSvgY(seg.y1),
        sx2: toSvgX(seg.x2),
        sy2: toSvgY(seg.y2),
        label: seg.label,
      })),
      vectors: evaluatedVectors.map((vec, idx) => ({
        idx,
        sx1: toSvgX(vec.x1),
        sy1: toSvgY(vec.y1),
        sx2: toSvgX(vec.x2),
        sy2: toSvgY(vec.y2),
        label: vec.label,
      })),
      circles: evaluatedCircles.map((circle, idx) => ({
        idx,
        sx: toSvgX(circle.cx),
        sy: toSvgY(circle.cy),
        rx: circle.r * scaleX,
        ry: circle.r * scaleY,
        label: circle.label,
      })),
      polygons: evaluatedPolygons.map((poly, idx) => ({
        idx,
        vertices: poly.vertices.map((v) => ({ sx: toSvgX(v.x), sy: toSvgY(v.y) })),
        label: poly.label,
      })),
      fontSize: 12,
    });
  }, [
    spec.hasPlot,
    xTicks,
    yTicks,
    xAxisVisible,
    yAxisVisible,
    axisX,
    axisY,
    sampledFns,
    evaluatedPoints,
    evaluatedSegments,
    evaluatedVectors,
    evaluatedCircles,
    evaluatedPolygons,
    xMin,
    xMax,
    yMin,
    yMax,
    scaleX,
    scaleY,
    innerH,
  ]);

  const isComplete = solved || (spec.goal ? goalReached : interacted);
  const plainTitle = spec.title ? formatSvgMathPlainText(spec.title) : '';

  return (
    <section
      className={isComplete ? 'ix-card ix-card--solved' : 'ix-card'}
      aria-label={plainTitle || KIND_LABELS.explore}
    >
      <div className="ix-card__head">
        <div className="ix-card__title-group">
          <span className={isComplete ? 'ix-badge ix-badge--solved' : 'ix-badge'}>
            {isComplete ? <Check size={14} aria-hidden="true" /> : null}
            <span>{KIND_LABELS.explore}</span>
          </span>
          {spec.title ? (
            <h3 className="ix-card__title">
              <MathText text={formatMathLabelForKaTeX(spec.title)} />
            </h3>
          ) : null}
        </div>
        {isComplete ? (
          <span className="ix-badge ix-badge--solved">
            {spec.goal ? 'Цель достигнута' : 'Изучено'}
          </span>
        ) : null}
      </div>

      {spec.prompt ? (
        <div className="ix-prompt">
          <RichMathText text={spec.prompt} />
        </div>
      ) : null}

      {spec.hasPlot ? (
        <div className="ix-explore-plot">
          <div className="ix-explore-svg-wrap">
            <svg
              className="ix-explore-svg"
              viewBox={`0 0 ${PLOT_WIDTH} ${PLOT_HEIGHT}`}
              role="img"
              aria-label={plainTitle || 'Интерактивный график'}
            >
              <title>{plainTitle || 'Интерактивный график'}</title>
              <defs>
                <clipPath id={clipId}>
                  <rect x={PLOT_PAD_LEFT} y={PLOT_PAD_TOP} width={innerW} height={innerH} />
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
                {evaluatedVectors.map((vec, idx) => (
                  <marker
                    key={`vec-m-${idx}`}
                    id={`${uid}-vec-arrow-${idx}`}
                    viewBox="0 0 10 10"
                    refX="8.5"
                    refY="5"
                    markerWidth="6.5"
                    markerHeight="6.5"
                    orient="auto"
                  >
                    <path d="M 0 1.2 L 9 5 L 0 8.8 z" fill={diagramColor(vec.color)} />
                  </marker>
                ))}
              </defs>

              <rect
                x={PLOT_PAD_LEFT}
                y={PLOT_PAD_TOP}
                width={innerW}
                height={innerH}
                fill="var(--surface)"
                stroke="rgba(var(--ink-rgb), 0.1)"
                strokeWidth={1}
              />

              {xTicks.map((tx) => {
                const sx = toSvgX(tx);
                return (
                  <line
                    key={`gx-${tx}`}
                    x1={sx}
                    y1={PLOT_PAD_TOP}
                    x2={sx}
                    y2={PLOT_PAD_TOP + innerH}
                    stroke="rgba(var(--ink-rgb), 0.08)"
                    strokeWidth={1}
                  />
                );
              })}
              {yTicks.map((ty) => {
                const sy = toSvgY(ty);
                return (
                  <line
                    key={`gy-${ty}`}
                    x1={PLOT_PAD_LEFT}
                    y1={sy}
                    x2={PLOT_PAD_LEFT + innerW}
                    y2={sy}
                    stroke="rgba(var(--ink-rgb), 0.08)"
                    strokeWidth={1}
                  />
                );
              })}

              <line
                x1={PLOT_PAD_LEFT}
                y1={axisY}
                x2={PLOT_PAD_LEFT + innerW + 8}
                y2={axisY}
                stroke="rgba(var(--ink-rgb), 0.56)"
                strokeWidth={1.3}
                markerEnd={`url(#${arrowId})`}
              />
              <line
                x1={axisX}
                y1={PLOT_PAD_TOP + innerH}
                x2={axisX}
                y2={PLOT_PAD_TOP - 8}
                stroke="rgba(var(--ink-rgb), 0.56)"
                strokeWidth={1.3}
                markerEnd={`url(#${arrowId})`}
              />

              <text
                x={PLOT_PAD_LEFT + innerW + 12}
                y={axisY + 4}
                fontSize={12}
                fontStyle="italic"
                fill="var(--ink-2)"
              >
                x
              </text>
              <text
                x={axisX + 7}
                y={PLOT_PAD_TOP - 4}
                fontSize={12}
                fontStyle="italic"
                fill="var(--ink-2)"
              >
                y
              </text>

              {xTicks.map((tx) => {
                if (Math.abs(tx) < 1e-9 && xAxisVisible && yAxisVisible) return null;
                const sx = toSvgX(tx);
                const labelY = axisY > PLOT_PAD_TOP + innerH - 18 ? axisY + 15 : axisY + 16;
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
                      y={Math.min(PLOT_HEIGHT - 8, labelY)}
                      textAnchor="middle"
                      fontSize={11}
                      fill="var(--ink-3)"
                      className="md-diagram__tick"
                    >
                      {formatExploreTick(tx)}
                    </text>
                  </g>
                );
              })}

              {yTicks.map((ty) => {
                if (Math.abs(ty) < 1e-9 && xAxisVisible && yAxisVisible) return null;
                const sy = toSvgY(ty);
                const labelX = axisX < PLOT_PAD_LEFT + 28 ? PLOT_PAD_LEFT - 7 : axisX - 7;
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
                      x={labelX}
                      y={sy + 3.5}
                      textAnchor="end"
                      fontSize={11}
                      fill="var(--ink-3)"
                      className="md-diagram__tick"
                    >
                      {formatExploreTick(ty)}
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

              <g clipPath={`url(#${clipId})`}>
                {evaluatedPolygons.map((poly, idx) => {
                  const strokeColor = diagramColor(poly.color);
                  const ptsStr = poly.vertices
                    .map((v) => `${toSvgX(v.x).toFixed(2)},${toSvgY(v.y).toFixed(2)}`)
                    .join(' ');
                  return (
                    <polygon
                      key={`poly-${idx}`}
                      points={ptsStr}
                      fill={poly.fill ? strokeColor : 'none'}
                      fillOpacity={poly.fill ? 0.14 : undefined}
                      stroke={strokeColor}
                      strokeWidth={2}
                      strokeDasharray={poly.dashed ? '6 4' : undefined}
                      strokeLinejoin="round"
                    />
                  );
                })}

                {evaluatedCircles.map((circle, idx) => {
                  const strokeColor = diagramColor(circle.color);
                  const sx = toSvgX(circle.cx);
                  const sy = toSvgY(circle.cy);
                  const rx = circle.r * scaleX;
                  const ry = circle.r * scaleY;
                  return (
                    <ellipse
                      key={`circ-${idx}`}
                      cx={sx}
                      cy={sy}
                      rx={rx}
                      ry={ry}
                      fill={circle.fill ? strokeColor : 'none'}
                      fillOpacity={circle.fill ? 0.12 : undefined}
                      stroke={strokeColor}
                      strokeWidth={2}
                      strokeDasharray={circle.dashed ? '6 4' : undefined}
                    />
                  );
                })}

                {evaluatedSegments.map((seg, idx) => {
                  const strokeColor = diagramColor(seg.color);
                  const sx1 = toSvgX(seg.x1);
                  const sy1 = toSvgY(seg.y1);
                  const sx2 = toSvgX(seg.x2);
                  const sy2 = toSvgY(seg.y2);
                  return (
                    <line
                      key={`segm-${idx}`}
                      x1={sx1}
                      y1={sy1}
                      x2={sx2}
                      y2={sy2}
                      stroke={strokeColor}
                      strokeWidth={2.2}
                      strokeDasharray={seg.dashed ? '6 4' : undefined}
                      strokeLinecap="round"
                    />
                  );
                })}

                {evaluatedVectors.map((vec, idx) => {
                  const strokeColor = diagramColor(vec.color);
                  const sx1 = toSvgX(vec.x1);
                  const sy1 = toSvgY(vec.y1);
                  const sx2 = toSvgX(vec.x2);
                  const sy2 = toSvgY(vec.y2);
                  const len = Math.hypot(sx2 - sx1, sy2 - sy1);
                  return len < 0.5 ? (
                    <circle key={`vec-${idx}`} cx={sx1} cy={sy1} r={3} fill={strokeColor} />
                  ) : (
                    <line
                      key={`vec-${idx}`}
                      x1={sx1}
                      y1={sy1}
                      x2={sx2}
                      y2={sy2}
                      stroke={strokeColor}
                      strokeWidth={2.4}
                      strokeLinecap="round"
                      markerEnd={`url(#${uid}-vec-arrow-${idx})`}
                    />
                  );
                })}

                {sampledFns.map((fn, idx) => (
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
                          strokeWidth={2.3}
                          strokeDasharray={fn.dashed ? '6 4' : undefined}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      );
                    })}
                  </g>
                ))}
              </g>

              {evaluatedPoints.map((pt, idx) => {
                if (pt.x < xMin || pt.x > xMax || pt.y < yMin || pt.y > yMax) return null;
                return (
                  <circle
                    key={`pt-dot-${idx}`}
                    cx={toSvgX(pt.x)}
                    cy={toSvgY(pt.y)}
                    r={4.5}
                    fill="var(--surface)"
                    stroke="var(--accent)"
                    strokeWidth={2.2}
                  />
                );
              })}

              {/* De-overlapped, viewBox-clamped labels rendered above all curves and dots */}
              {placedLabels ? (
                <g className="md-diagram__labels">
                  {evaluatedPolygons.map((poly, idx) => {
                    if (!poly.label) return null;
                    const placed = placedLabels.polygons.get(idx);
                    if (!placed) return null;
                    return (
                      <SvgMathLabel
                        key={`poly-lbl-${idx}`}
                        text={poly.label}
                        x={Number(placed.x.toFixed(2))}
                        y={Number(placed.y.toFixed(2))}
                        textAnchor={placed.textAnchor}
                        fontSize={12}
                        fontWeight={500}
                        fill={diagramColor(poly.color)}
                      />
                    );
                  })}

                  {evaluatedCircles.map((circle, idx) => {
                    if (!circle.label) return null;
                    const placed = placedLabels.circles.get(idx);
                    if (!placed) return null;
                    return (
                      <SvgMathLabel
                        key={`circ-lbl-${idx}`}
                        text={circle.label}
                        x={Number(placed.x.toFixed(2))}
                        y={Number(placed.y.toFixed(2))}
                        textAnchor={placed.textAnchor}
                        fontSize={12}
                        fontWeight={500}
                        fill={diagramColor(circle.color)}
                      />
                    );
                  })}

                  {evaluatedSegments.map((seg, idx) => {
                    if (!seg.label) return null;
                    const placed = placedLabels.segments.get(idx);
                    if (!placed) return null;
                    return (
                      <SvgMathLabel
                        key={`seg-lbl-${idx}`}
                        text={seg.label}
                        x={Number(placed.x.toFixed(2))}
                        y={Number(placed.y.toFixed(2))}
                        textAnchor={placed.textAnchor}
                        fontSize={12}
                        fontWeight={500}
                        fill={diagramColor(seg.color)}
                      />
                    );
                  })}

                  {evaluatedVectors.map((vec, idx) => {
                    if (!vec.label) return null;
                    const placed = placedLabels.vectors.get(idx);
                    if (!placed) return null;
                    return (
                      <SvgMathLabel
                        key={`vec-lbl-${idx}`}
                        text={vec.label}
                        x={Number(placed.x.toFixed(2))}
                        y={Number(placed.y.toFixed(2))}
                        textAnchor={placed.textAnchor}
                        fontSize={12}
                        fontWeight={500}
                        fill={diagramColor(vec.color)}
                      />
                    );
                  })}

                  {evaluatedPoints.map((pt, idx) => {
                    if (!pt.label) return null;
                    const placed = placedLabels.points.get(idx);
                    if (!placed) return null;
                    return (
                      <SvgMathLabel
                        key={`pt-lbl-${idx}`}
                        text={pt.label}
                        x={Number(placed.x.toFixed(2))}
                        y={Number(placed.y.toFixed(2))}
                        textAnchor={placed.textAnchor}
                        fontSize={12}
                        fontWeight={500}
                        fill="var(--ink)"
                      />
                    );
                  })}
                </g>
              ) : null}
            </svg>
          </div>

          {spec.fns.length > 0 ? (
            <div className="ix-explore-legend">
              {spec.fns.map((fn, idx) => (
                <span key={`leg-${idx}`} className="ix-explore-legend__item">
                  <span
                    className={
                      fn.dashed
                        ? 'ix-explore-swatch ix-explore-swatch--dashed'
                        : 'ix-explore-swatch'
                    }
                    style={{ borderTopColor: diagramColor(fn.color) }}
                  />
                  <MathText text={formatMathLabelForKaTeX(fn.label)} />
                </span>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {evaluatedReadouts.length > 0 ? (
        <div className="ix-readouts">
          {evaluatedReadouts.map((r, idx) => (
            <div key={`ro-${idx}`} className="ix-readout">
              <span className="ix-readout__label">
                <MathText text={r.label} />
              </span>
              <span className="ix-readout__val">
                {r.formatted}
                {r.unit ? ` ${r.unit}` : ''}
              </span>
            </div>
          ))}
        </div>
      ) : null}

      <div className="ix-sliders">
        {spec.sliders.map((slider) => {
          const val = values[slider.name] ?? slider.default;
          const sliderId = `${uid}-slider-${slider.name}`;
          const canDec = val > slider.min + 1e-12;
          const canInc = val < slider.max - 1e-12;

          return (
            <div key={slider.name} className="ix-slider-row">
              <div className="ix-slider-head">
                <label htmlFor={sliderId} className="ix-slider-label">
                  <MathText text={slider.label} />
                </label>
                <span className="ix-slider-value">
                  {formatExploreNumber(val)}
                  {slider.unit ? ` ${slider.unit}` : ''}
                </span>
              </div>
              <div className="ix-slider-controls">
                <button
                  type="button"
                  className="ix-btn ix-btn--icon"
                  aria-label={`Уменьшить параметр ${slider.name}`}
                  disabled={!canDec}
                  onClick={() => updateSlider(slider.name, val - slider.step)}
                >
                  <Minus size={16} aria-hidden="true" />
                </button>
                <input
                  id={sliderId}
                  type="range"
                  className="ix-range"
                  min={slider.min}
                  max={slider.max}
                  step={slider.step}
                  value={val}
                  onChange={(e) => updateSlider(slider.name, Number(e.target.value))}
                />
                <button
                  type="button"
                  className="ix-btn ix-btn--icon"
                  aria-label={`Увеличить параметр ${slider.name}`}
                  disabled={!canInc}
                  onClick={() => updateSlider(slider.name, val + slider.step)}
                >
                  <Plus size={16} aria-hidden="true" />
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {spec.goal ? (
        <div
          className={currentGoalMatches || goalReached ? 'ix-goal ix-goal--solved' : 'ix-goal'}
          role="status"
          aria-live="polite"
        >
          <div className="ix-goal__head">
            <span>
              {currentGoalMatches
                ? 'Цель достигнута'
                : goalReached
                  ? 'Цель выполнена'
                  : 'Мини-задание'}
            </span>
          </div>
          <div>
            <RichMathText text={spec.goal.prompt} />
          </div>
          {(currentGoalMatches || goalReached) && spec.goal.explain ? (
            <div>
              <RichMathText text={spec.goal.explain} />
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="ix-actions">
        <button
          type="button"
          className="ix-btn ix-btn--ghost"
          disabled={isAtDefaults}
          onClick={handleReset}
        >
          <RotateCcw size={15} aria-hidden="true" />
          <span>Сбросить</span>
        </button>
      </div>
    </section>
  );
}
