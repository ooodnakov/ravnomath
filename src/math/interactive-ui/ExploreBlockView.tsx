import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, Minus, Plus, RotateCcw } from 'lucide-react';
import { diagramColor } from '../diagramColors';
import {
  clampSliderValue,
  computeExploreTicks,
  evaluateExploreGoal,
  evaluateExplorePoint,
  evaluateExploreReadout,
  formatExploreNumber,
  formatExploreTick,
  getDefaultSliderValues,
  sampleExploreFunction,
} from '../interactive/exploreEngine.ts';
import type { ParsedExploreBlock } from '../interactive/types.ts';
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

  const xTicks = useMemo(
    () => (spec.hasPlot ? computeExploreTicks(spec.xRange[0], spec.xRange[1]) : []),
    [spec.hasPlot, spec.xRange],
  );
  const yTicks = useMemo(
    () => (spec.hasPlot ? computeExploreTicks(spec.yRange[0], spec.yRange[1]) : []),
    [spec.hasPlot, spec.yRange],
  );

  const sampledFns = useMemo(() => {
    if (!spec.hasPlot) return [];
    return spec.fns.map((fn) => ({
      ...fn,
      polylines: sampleExploreFunction(fn.ast, spec.xRange, spec.yRange, values),
    }));
  }, [spec.hasPlot, spec.fns, spec.xRange, spec.yRange, values]);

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

  const [xMin, xMax] = spec.xRange;
  const [yMin, yMax] = spec.yRange;
  const innerW = PLOT_WIDTH - PLOT_PAD_LEFT - PLOT_PAD_RIGHT;
  const innerH = PLOT_HEIGHT - PLOT_PAD_TOP - PLOT_PAD_BOTTOM;
  const toSvgX = (x: number) => PLOT_PAD_LEFT + ((x - xMin) / (xMax - xMin)) * innerW;
  const toSvgY = (y: number) => PLOT_PAD_TOP + ((yMax - y) / (yMax - yMin)) * innerH;
  const xAxisVisible = yMin <= 0 && yMax >= 0;
  const yAxisVisible = xMin <= 0 && xMax >= 0;
  const axisY = xAxisVisible ? toSvgY(0) : PLOT_PAD_TOP + innerH;
  const axisX = yAxisVisible ? toSvgX(0) : PLOT_PAD_LEFT;
  const clipId = `${uid}-ix-clip`;
  const arrowId = `${uid}-ix-arrow`;

  const isComplete = solved || (spec.goal ? goalReached : interacted);

  return (
    <section
      className={isComplete ? 'ix-card ix-card--solved' : 'ix-card'}
      aria-label={spec.title || KIND_LABELS.explore}
    >
      <div className="ix-card__head">
        <div className="ix-card__title-group">
          <span className={isComplete ? 'ix-badge ix-badge--solved' : 'ix-badge'}>
            {isComplete ? <Check size={14} aria-hidden="true" /> : null}
            <span>{KIND_LABELS.explore}</span>
          </span>
          {spec.title ? (
            <h3 className="ix-card__title">
              <MathText text={spec.title} />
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
              aria-label={spec.title || 'Интерактивный график'}
            >
              <title>{spec.title || 'Интерактивный график'}</title>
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
                const sx = toSvgX(pt.x);
                const sy = toSvgY(pt.y);
                const labelOnLeft = sx > PLOT_PAD_LEFT + innerW - 76;
                return (
                  <g key={`pt-${idx}`}>
                    <circle
                      cx={sx}
                      cy={sy}
                      r={4.5}
                      fill="var(--surface)"
                      stroke="var(--accent)"
                      strokeWidth={2.2}
                    />
                    {pt.label ? (
                      <text
                        x={labelOnLeft ? sx - 9 : sx + 9}
                        y={sy - 7}
                        textAnchor={labelOnLeft ? 'end' : 'start'}
                        fontSize={12}
                        fontWeight={500}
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
                  <MathText text={fn.label} />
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
