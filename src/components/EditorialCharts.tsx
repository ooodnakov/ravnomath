import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import './editorial-charts.css';

export type ChartTone = 'accent' | 'success' | 'warn' | 'danger' | 'muted';

const TONE_FILL: Record<ChartTone, string> = {
  accent: 'var(--accent, #1f4fd8)',
  success: 'var(--success, #146b45)',
  warn: 'var(--warn, #8a5300)',
  danger: 'var(--danger, #b3261e)',
  muted: 'var(--ink-3, #5d6a73)',
};

const SECONDARY_BAR_FILL = '#7ea1f0';

function useCompactChart(query = '(max-width: 600px)'): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(query).matches
      : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(query);
    setMatches(mql.matches);
    const onChange = (event: MediaQueryListEvent) => setMatches(event.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [query]);

  return matches;
}

interface AxisTickSpec {
  index: number;
  x: number;
  anchor: 'start' | 'middle' | 'end';
  label: string;
}

function estimateLabelWidth(label: string, fontSize: number): number {
  return Math.max(fontSize * 1.8, label.length * fontSize * 0.64);
}

function tickSpan(x: number, anchor: 'start' | 'middle' | 'end', width: number): [number, number] {
  if (anchor === 'start') return [x, x + width];
  if (anchor === 'end') return [x - width, x];
  return [x - width / 2, x + width / 2];
}

function selectAxisTicks(
  candidates: { index: number; x: number; label: string }[],
  options: {
    chartLeft: number;
    chartRight: number;
    fontSize: number;
    maxTicks: number;
    minGap?: number;
  },
): AxisTickSpec[] {
  const n = candidates.length;
  if (n === 0) return [];

  const minGap = options.minGap ?? 10;
  const resolveEdge = (
    idx: number,
    rawX: number,
    w: number,
  ): { x: number; anchor: 'start' | 'middle' | 'end' } => {
    if (idx === 0 && rawX - w / 2 < options.chartLeft - 2) {
      return { x: options.chartLeft, anchor: 'start' };
    }
    if (idx === n - 1 && rawX + w / 2 > options.chartRight + 2) {
      return { x: options.chartRight, anchor: 'end' };
    }
    return { x: rawX, anchor: 'middle' };
  };

  if (n === 1) {
    const c = candidates[0];
    const w = estimateLabelWidth(c.label, options.fontSize);
    const edge = resolveEdge(0, c.x, w);
    return [{ index: c.index, label: c.label, x: edge.x, anchor: edge.anchor }];
  }

  // Fast path: show every tick when all labels fit without collision (e.g., 7 grades or 7 days).
  if (n <= options.maxTicks + 1) {
    let allFit = true;
    let prevRight = -Infinity;
    const allSpecs: AxisTickSpec[] = [];
    for (let i = 0; i < n; i += 1) {
      const c = candidates[i];
      const w = estimateLabelWidth(c.label, options.fontSize);
      const edge = resolveEdge(i, c.x, w);
      const [left, right] = tickSpan(edge.x, edge.anchor, w);
      if (i > 0 && left < prevRight + minGap) {
        allFit = false;
        break;
      }
      prevRight = right;
      allSpecs.push({ index: c.index, label: c.label, x: edge.x, anchor: edge.anchor });
    }
    if (allFit) return allSpecs;
  }

  const first = candidates[0];
  const last = candidates[n - 1];
  const firstW = estimateLabelWidth(first.label, options.fontSize);
  const lastW = estimateLabelWidth(last.label, options.fontSize);
  const firstEdge = resolveEdge(0, first.x, firstW);
  const lastEdge = resolveEdge(n - 1, last.x, lastW);
  const [, firstRight] = tickSpan(firstEdge.x, firstEdge.anchor, firstW);
  const [lastLeft] = tickSpan(lastEdge.x, lastEdge.anchor, lastW);

  const chosen: AxisTickSpec[] = [
    { index: first.index, label: first.label, x: firstEdge.x, anchor: firstEdge.anchor },
  ];
  if (firstRight + minGap > lastLeft) {
    return chosen;
  }

  const targetCount = Math.max(2, Math.min(options.maxTicks, n));
  let prevRight = firstRight;
  let lastAddedIdx = 0;

  for (let slot = 1; slot < targetCount - 1; slot += 1) {
    const i = Math.round((slot * (n - 1)) / (targetCount - 1));
    if (i <= lastAddedIdx || i >= n - 1) continue;
    const c = candidates[i];
    const w = estimateLabelWidth(c.label, options.fontSize);
    const [left, right] = tickSpan(c.x, 'middle', w);
    if (left >= prevRight + minGap && right + minGap <= lastLeft) {
      chosen.push({ index: c.index, label: c.label, x: c.x, anchor: 'middle' });
      prevRight = right;
      lastAddedIdx = i;
    }
  }

  chosen.push({ index: last.index, label: last.label, x: lastEdge.x, anchor: lastEdge.anchor });
  return chosen;
}

export interface ActivityBarDatum {
  key: string;
  label: string;
  primary: number;
  secondary?: number;
}

export interface ActivityBarChartProps {
  items: ActivityBarDatum[];
  primaryLabel: string;
  secondaryLabel?: string;
  emptyText?: string;
  height?: number;
  ariaLabel: string;
}

export function ActivityBarChart({
  items,
  primaryLabel,
  secondaryLabel,
  emptyText = 'За выбранный период пока нет данных.',
  height = 180,
  ariaLabel,
}: ActivityBarChartProps) {
  const isCompact = useCompactChart();
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const barRefs = useRef<(SVGGElement | null)[]>([]);

  const firstKey = items[0]?.key ?? '';
  const lastKey = items[items.length - 1]?.key ?? '';
  useEffect(() => {
    setHoveredIdx(null);
    setSelectedIdx(null);
  }, [items.length, firstKey, lastKey, primaryLabel]);

  const maxTotal = useMemo(() => {
    let max = 0;
    for (const item of items) {
      const total = item.primary + (item.secondary ?? 0);
      if (total > max) max = total;
    }
    return max;
  }, [items]);

  const hasAny = maxTotal > 0;
  const activeIndex =
    hoveredIdx !== null && hoveredIdx < items.length
      ? hoveredIdx
      : selectedIdx !== null && selectedIdx < items.length
        ? selectedIdx
        : null;
  const activeDatum = activeIndex !== null ? items[activeIndex] : null;
  const focusableIndex =
    selectedIdx !== null && selectedIdx < items.length ? selectedIdx : items.length > 0 ? 0 : -1;

  const width = isCompact ? 340 : 520;
  const svgHeight = isCompact ? Math.max(height, 192) : height;
  const axisFontSize = 12;
  const padLeft = isCompact ? 30 : 34;
  const padRight = 10;
  const padTop = 14;
  const padBottom = 30;
  const chartW = width - padLeft - padRight;
  const chartH = svgHeight - padTop - padBottom;
  const baselineY = padTop + chartH;
  const yMax = Math.max(4, Math.ceil(maxTotal / 2) * 2);
  const ticks = [0, Math.round(yMax / 2), yMax];

  const step = items.length > 0 ? chartW / items.length : chartW;
  const barW = Math.max(3, Math.min(24, step * 0.62));

  const xAxisTicks = useMemo(
    () =>
      selectAxisTicks(
        items.map((item, idx) => ({
          index: idx,
          x: padLeft + idx * step + step / 2,
          label: item.label,
        })),
        {
          chartLeft: padLeft,
          chartRight: width - padRight,
          fontSize: axisFontSize,
          maxTicks: isCompact ? 4 : 6,
          minGap: isCompact ? 8 : 10,
        },
      ),
    [items, padLeft, step, width, padRight, axisFontSize, isCompact],
  );

  const handleBarKeyDown = (idx: number) => (event: KeyboardEvent<SVGGElement>) => {
    if (items.length === 0) return;
    let nextIdx: number | null = null;
    if (event.key === 'ArrowRight') {
      nextIdx = (idx + 1) % items.length;
    } else if (event.key === 'ArrowLeft') {
      nextIdx = (idx - 1 + items.length) % items.length;
    } else if (event.key === 'Home') {
      nextIdx = 0;
    } else if (event.key === 'End') {
      nextIdx = items.length - 1;
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      setSelectedIdx((prev) => (prev === idx ? null : idx));
      setHoveredIdx(null);
      return;
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setSelectedIdx(null);
      setHoveredIdx(null);
      return;
    }

    if (nextIdx !== null) {
      event.preventDefault();
      setHoveredIdx(null);
      setSelectedIdx(nextIdx);
      barRefs.current[nextIdx]?.focus();
    }
  };

  return (
    <div className="ed-chart">
      <div className="ed-chart__meta-row">
        <div className="ed-chart__legend">
          <span className="ed-chart__legend-item">
            <span className="ed-chart__swatch ed-chart__swatch--accent" aria-hidden="true" />
            <span>{primaryLabel}</span>
          </span>
          {secondaryLabel ? (
            <span className="ed-chart__legend-item">
              <span className="ed-chart__swatch ed-chart__swatch--secondary" aria-hidden="true" />
              <span>{secondaryLabel}</span>
            </span>
          ) : null}
        </div>
        <div className="ed-chart__readout num" aria-live="polite">
          {activeDatum ? (
            <>
              <strong>{activeDatum.label}:</strong> {primaryLabel.toLowerCase()} {activeDatum.primary}
              {secondaryLabel ? ` · ${secondaryLabel.toLowerCase()} ${activeDatum.secondary ?? 0}` : ''}
            </>
          ) : (
            <span className="meta">Выберите столбец</span>
          )}
        </div>
      </div>

      {!hasAny ? (
        <div className="ed-chart__empty">
          <p className="meta">{emptyText}</p>
        </div>
      ) : (
        <svg
          className="ed-chart__svg"
          viewBox={`0 0 ${width} ${svgHeight}`}
          role="group"
          aria-label={ariaLabel}
          onMouseLeave={() => setHoveredIdx(null)}
        >
          <g aria-hidden="true">
            {ticks.map((tick) => {
              const y = baselineY - (tick / yMax) * chartH;
              return (
                <g key={tick}>
                  <line
                    x1={padLeft}
                    y1={y}
                    x2={width - padRight}
                    y2={y}
                    className="ed-chart__gridline"
                  />
                  <text x={padLeft - 6} y={y + 4} textAnchor="end" className="ed-chart__axis-text">
                    {tick}
                  </text>
                </g>
              );
            })}
          </g>

          {items.map((item, idx) => {
            const cx = padLeft + idx * step + step / 2;
            const x = cx - barW / 2;
            const secVal = item.secondary ?? 0;
            const rawPrimH = item.primary > 0 ? (item.primary / yMax) * chartH : 0;
            const rawSecH = secVal > 0 ? (secVal / yMax) * chartH : 0;
            const primH = item.primary > 0 ? Math.min(chartH, Math.max(2, rawPrimH)) : 0;
            const maxSecH = Math.max(0, chartH - primH);
            const secH = secVal > 0 ? Math.min(maxSecH, Math.max(2, rawSecH)) : 0;
            const primY = baselineY - primH;
            const secY = primY - secH;
            const isActive = activeIndex === idx;
            const itemDescription = `${item.label}: ${primaryLabel} — ${item.primary}${
              secondaryLabel ? `, ${secondaryLabel} — ${secVal}` : ''
            }`;

            return (
              <g
                key={item.key}
                ref={(el) => {
                  barRefs.current[idx] = el;
                }}
                className="ed-chart__bar-group"
                role="button"
                tabIndex={idx === focusableIndex ? 0 : -1}
                aria-pressed={selectedIdx === idx}
                aria-label={itemDescription}
                onMouseEnter={() => setHoveredIdx(idx)}
                onFocus={() => setSelectedIdx(idx)}
                onClick={() => {
                  setHoveredIdx(null);
                  setSelectedIdx((prev) => (prev === idx ? null : idx));
                }}
                onKeyDown={handleBarKeyDown(idx)}
              >
                <rect
                  x={padLeft + idx * step}
                  y={padTop}
                  width={step}
                  height={chartH}
                  className={
                    isActive
                      ? 'ed-chart__hover-band ed-chart__hover-band--active'
                      : 'ed-chart__hover-band'
                  }
                />
                {secH > 0 ? (
                  <rect
                    x={x}
                    y={secY}
                    width={barW}
                    height={secH}
                    rx={2}
                    fill={SECONDARY_BAR_FILL}
                  />
                ) : null}
                {primH > 0 ? (
                  <rect
                    x={x}
                    y={primY}
                    width={barW}
                    height={primH}
                    rx={2}
                    fill={TONE_FILL.accent}
                  />
                ) : null}
                <title>{itemDescription}</title>
              </g>
            );
          })}

          <g aria-hidden="true">
            {xAxisTicks.map((tick) => (
              <text
                key={`${tick.index}-${tick.label}`}
                x={tick.x}
                y={svgHeight - 6}
                textAnchor={tick.anchor}
                className="ed-chart__axis-text"
              >
                {tick.label}
              </text>
            ))}
          </g>
        </svg>
      )}
    </div>
  );
}

export interface ScoreTrendPoint {
  id: string;
  label: string;
  dateLabel: string;
  pct: number;
  detail: string;
}

export interface ScoreTrendChartProps {
  points: ScoreTrendPoint[];
  onSelectPoint?: (id: string) => void;
  ariaLabel: string;
}

export function ScoreTrendChart({ points, onSelectPoint, ariaLabel }: ScoreTrendChartProps) {
  const isCompact = useCompactChart();
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const nodeRefs = useRef<(SVGGElement | null)[]>([]);

  const firstId = points[0]?.id ?? '';
  const lastId = points[points.length - 1]?.id ?? '';
  useEffect(() => {
    setHoveredIdx(null);
    setSelectedIdx(null);
  }, [points.length, firstId, lastId]);

  const width = isCompact ? 340 : 520;
  const height = isCompact ? 192 : 180;
  const axisFontSize = 12;
  const padLeft = isCompact ? 38 : 40;
  const padRight = 16;
  const padTop = 16;
  const padBottom = 30;
  const chartW = width - padLeft - padRight;
  const chartH = height - padTop - padBottom;
  const hitRadius = isCompact ? 24 : 26;

  const coords = useMemo(() => {
    if (points.length === 0) return [];
    const denom = Math.max(1, points.length - 1);
    return points.map((pt, idx) => {
      const x = points.length === 1 ? padLeft + chartW / 2 : padLeft + (idx / denom) * chartW;
      const y = padTop + chartH - (Math.max(0, Math.min(100, pt.pct)) / 100) * chartH;
      return { x, y, pt };
    });
  }, [points, padLeft, chartW, padTop, chartH]);

  const xAxisTicks = useMemo(
    () =>
      selectAxisTicks(
        coords.map(({ x, pt }, idx) => ({
          index: idx,
          x,
          label: pt.dateLabel,
        })),
        {
          chartLeft: padLeft,
          chartRight: width - padRight,
          fontSize: axisFontSize,
          maxTicks: isCompact ? 4 : 6,
          minGap: isCompact ? 8 : 10,
        },
      ),
    [coords, padLeft, width, padRight, axisFontSize, isCompact],
  );

  const polyline = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
  const activeIdx =
    hoveredIdx !== null && hoveredIdx < points.length
      ? hoveredIdx
      : selectedIdx !== null && selectedIdx < points.length
        ? selectedIdx
        : points.length - 1;
  const activePoint = activeIdx >= 0 && activeIdx < points.length ? points[activeIdx] : null;
  const focusableIdx =
    selectedIdx !== null && selectedIdx < points.length
      ? selectedIdx
      : points.length > 0
        ? points.length - 1
        : -1;

  const handleNodeKeyDown = (idx: number, ptId: string) => (event: KeyboardEvent<SVGGElement>) => {
    if (points.length === 0) return;
    let nextIdx: number | null = null;
    if (event.key === 'ArrowRight') {
      nextIdx = (idx + 1) % points.length;
    } else if (event.key === 'ArrowLeft') {
      nextIdx = (idx - 1 + points.length) % points.length;
    } else if (event.key === 'Home') {
      nextIdx = 0;
    } else if (event.key === 'End') {
      nextIdx = points.length - 1;
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      setSelectedIdx(idx);
      onSelectPoint?.(ptId);
      return;
    }

    if (nextIdx !== null) {
      event.preventDefault();
      setHoveredIdx(null);
      setSelectedIdx(nextIdx);
      nodeRefs.current[nextIdx]?.focus();
    }
  };

  return (
    <div className="ed-chart">
      <div className="ed-chart__meta-row">
        <span className="meta">Шкала 0–100%</span>
        <div className="ed-chart__readout num" aria-live="polite">
          {activePoint ? (
            <>
              <strong>{activePoint.pct}%</strong> · {activePoint.label} ({activePoint.detail})
            </>
          ) : null}
        </div>
      </div>

      <svg
        className="ed-chart__svg"
        viewBox={`0 0 ${width} ${height}`}
        role="group"
        aria-label={ariaLabel}
        onMouseLeave={() => setHoveredIdx(null)}
      >
        <g aria-hidden="true">
          {[0, 50, 75, 100].map((pct) => {
            const y = padTop + chartH - (pct / 100) * chartH;
            return (
              <g key={pct}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={width - padRight}
                  y2={y}
                  className={
                    pct === 75 || pct === 50
                      ? 'ed-chart__gridline ed-chart__gridline--dashed'
                      : 'ed-chart__gridline'
                  }
                />
                <text x={padLeft - 6} y={y + 4} textAnchor="end" className="ed-chart__axis-text">
                  {pct}%
                </text>
              </g>
            );
          })}
        </g>

        {coords.length > 1 ? (
          <polyline
            fill="none"
            stroke={TONE_FILL.accent}
            strokeWidth={2.2}
            strokeLinejoin="round"
            strokeLinecap="round"
            points={polyline}
          />
        ) : null}

        {coords.map(({ x, y, pt }, idx) => {
          const isActive = activeIdx === idx;
          const nodeLabel = `${pt.label}, ${pt.dateLabel}: ${pt.pct}% (${pt.detail})`;
          return (
            <g
              key={pt.id}
              ref={(el) => {
                nodeRefs.current[idx] = el;
              }}
              className={
                onSelectPoint ? 'ed-chart__node ed-chart__node--clickable' : 'ed-chart__node'
              }
              role={onSelectPoint ? 'button' : 'graphics-symbol'}
              tabIndex={idx === focusableIdx ? 0 : -1}
              aria-label={onSelectPoint ? `${nodeLabel} — открыть работу` : nodeLabel}
              onMouseEnter={() => setHoveredIdx(idx)}
              onFocus={() => setSelectedIdx(idx)}
              onClick={() => {
                setSelectedIdx(idx);
                onSelectPoint?.(pt.id);
              }}
              onKeyDown={handleNodeKeyDown(idx, pt.id)}
            >
              <circle cx={x} cy={y} r={hitRadius} fill="transparent" />
              <circle cx={x} cy={y} r={9} fill="none" className="ed-chart__node-focus" />
              <circle
                cx={x}
                cy={y}
                r={isActive ? 5.5 : 4}
                fill={isActive ? TONE_FILL.accent : 'var(--surface, #ffffff)'}
                stroke={TONE_FILL.accent}
                strokeWidth={2.2}
              />
              <title>{nodeLabel}</title>
            </g>
          );
        })}

        <g aria-hidden="true">
          {xAxisTicks.map((tick) => (
            <text
              key={`${tick.index}-${tick.label}`}
              x={tick.x}
              y={height - 6}
              textAnchor={tick.anchor}
              className="ed-chart__axis-text"
            >
              {tick.label}
            </text>
          ))}
        </g>
      </svg>
    </div>
  );
}

export interface DonutSegment {
  label: string;
  value: number;
  tone: ChartTone;
}

export interface DonutMetricChartProps {
  centerValue: string;
  centerCaption: string;
  segments: DonutSegment[];
  ariaLabel: string;
}

export function DonutMetricChart({
  centerValue,
  centerCaption,
  segments,
  ariaLabel,
}: DonutMetricChartProps) {
  const total = segments.reduce((sum, s) => sum + Math.max(0, s.value), 0);
  const size = 132;
  const stroke = 14;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;

  let offsetAcc = 0;
  const arcs =
    total > 0
      ? segments
          .filter((s) => s.value > 0)
          .map((s) => {
            const frac = s.value / total;
            const len = frac * circumference;
            const arc = { ...s, len, dashOffset: -offsetAcc };
            offsetAcc += len;
            return arc;
          })
      : [];

  return (
    <div className="ed-donut">
      <div className="ed-donut__ring-wrap">
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          role="img"
          aria-label={ariaLabel}
        >
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="#e4e8ec"
            strokeWidth={stroke}
          />
          {arcs.map((arc) => (
            <circle
              key={arc.label}
              cx={size / 2}
              cy={size / 2}
              r={radius}
              fill="none"
              stroke={TONE_FILL[arc.tone]}
              strokeWidth={stroke}
              strokeDasharray={`${arc.len} ${circumference}`}
              strokeDashoffset={arc.dashOffset}
              transform={`rotate(-90 ${size / 2} ${size / 2})`}
            />
          ))}
        </svg>
        <div className="ed-donut__center">
          <span className="ed-donut__val num">{centerValue}</span>
          <span className="ed-donut__cap">{centerCaption}</span>
        </div>
      </div>

      <ul className="ed-donut__legend">
        {segments.map((s) => (
          <li key={s.label} className="ed-donut__legend-row">
            <span
              className="ed-chart__swatch"
              style={{ backgroundColor: TONE_FILL[s.tone] }}
              aria-hidden="true"
            />
            <span className="ed-donut__legend-label">{s.label}</span>
            <span className="ed-donut__legend-val num">{s.value}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export interface HorizontalBarRow {
  id: string;
  label: string;
  value: number;
  maxValue: number;
  rightText: string;
  subText?: string;
  tone?: ChartTone;
}

export interface HorizontalBarChartProps {
  rows: HorizontalBarRow[];
  emptyText?: string;
}

export function HorizontalBarChart({
  rows,
  emptyText = 'Пока недостаточно данных.',
}: HorizontalBarChartProps) {
  if (rows.length === 0) {
    return (
      <div className="ed-chart__empty">
        <p className="meta">{emptyText}</p>
      </div>
    );
  }

  return (
    <ul className="ed-hbar-list">
      {rows.map((row) => {
        const pct = row.maxValue > 0 ? Math.max(0, Math.min(100, (row.value / row.maxValue) * 100)) : 0;
        const fill = TONE_FILL[row.tone ?? 'accent'];
        return (
          <li key={row.id} className="ed-hbar-row">
            <div className="ed-hbar-row__top">
              <span className="ed-hbar-row__label">{row.label}</span>
              <span className="ed-hbar-row__right num">{row.rightText}</span>
            </div>
            <div className="ed-hbar-track" aria-hidden="true">
              <div
                className="ed-hbar-fill"
                style={{ width: `${pct}%`, backgroundColor: fill }}
              />
            </div>
            {row.subText ? <span className="ed-hbar-row__sub meta">{row.subText}</span> : null}
          </li>
        );
      })}
    </ul>
  );
}
