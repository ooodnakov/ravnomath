import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import './editorial-charts.css';

export type ChartTone = 'accent' | 'success' | 'warn' | 'danger' | 'muted';

const TONE_FILL: Record<ChartTone, string> = {
  accent: 'var(--accent, #1f4fd8)',
  success: 'var(--success, #146b45)',
  warn: 'var(--warn, #8a5300)',
  danger: 'var(--danger, #b3261e)',
  muted: 'var(--ink-3, #5d6a73)',
};

const SECONDARY_BAR_FILL = 'var(--chart-secondary, #7ea1f0)';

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

function dedupeConsecutiveTicks(ticks: AxisTickSpec[]): AxisTickSpec[] {
  const out: AxisTickSpec[] = [];
  for (const tick of ticks) {
    if (out.length > 0 && out[out.length - 1].label === tick.label) continue;
    out.push(tick);
  }
  return out;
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
  if (candidates.length === 0) return [];

  // Collapse consecutive identical labels (e.g. multiple submissions on the same day)
  // before spacing ticks so adjacent labels never repeat.
  const collapsed: { index: number; x: number; label: string }[] = [];
  let runStart = 0;
  while (runStart < candidates.length) {
    let runEnd = runStart;
    while (
      runEnd + 1 < candidates.length &&
      candidates[runEnd + 1].label === candidates[runStart].label
    ) {
      runEnd += 1;
    }
    const isOnlyRun = runStart === 0 && runEnd === candidates.length - 1;
    const isLastRun = runEnd === candidates.length - 1;
    if (isOnlyRun) {
      collapsed.push({
        index: candidates[runStart].index,
        x: (candidates[runStart].x + candidates[runEnd].x) / 2,
        label: candidates[runStart].label,
      });
    } else if (runStart === 0) {
      collapsed.push(candidates[runStart]);
    } else if (isLastRun) {
      collapsed.push(candidates[runEnd]);
    } else {
      const midIdx = Math.floor((runStart + runEnd) / 2);
      collapsed.push({
        index: candidates[midIdx].index,
        x: (candidates[runStart].x + candidates[runEnd].x) / 2,
        label: candidates[runStart].label,
      });
    }
    runStart = runEnd + 1;
  }

  const n = collapsed.length;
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
    const c = collapsed[0];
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
      const c = collapsed[i];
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
    if (allFit) return dedupeConsecutiveTicks(allSpecs);
  }

  const first = collapsed[0];
  const last = collapsed[n - 1];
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
    const c = collapsed[i];
    const w = estimateLabelWidth(c.label, options.fontSize);
    const [left, right] = tickSpan(c.x, 'middle', w);
    if (left >= prevRight + minGap && right + minGap <= lastLeft) {
      chosen.push({ index: c.index, label: c.label, x: c.x, anchor: 'middle' });
      prevRight = right;
      lastAddedIdx = i;
    }
  }

  chosen.push({ index: last.index, label: last.label, x: lastEdge.x, anchor: lastEdge.anchor });
  return dedupeConsecutiveTicks(chosen);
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
  const readoutId = useId();
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const scrubbingRef = useRef(false);
  const pointerDownRef = useRef(false);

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

  const defaultFocusIndex = useMemo(() => {
    for (let i = items.length - 1; i >= 0; i -= 1) {
      if (items[i].primary + (items[i].secondary ?? 0) > 0) return i;
    }
    return items.length > 0 ? items.length - 1 : -1;
  }, [items]);

  const hasAny = maxTotal > 0;
  const activeIndex =
    hoveredIdx !== null && hoveredIdx < items.length
      ? hoveredIdx
      : selectedIdx !== null && selectedIdx < items.length
        ? selectedIdx
        : null;
  const activeDatum = activeIndex !== null ? items[activeIndex] : null;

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

  const resolveIndexFromClientX = (clientX: number): number | null => {
    const svg = svgRef.current;
    if (!svg || items.length === 0) return null;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0) return null;
    const svgX = ((clientX - rect.left) / rect.width) * width;
    const rel = svgX - padLeft;
    if (rel < -step * 0.5 || rel > chartW + step * 0.5) return null;
    const idx = Math.floor(rel / step);
    return Math.max(0, Math.min(items.length - 1, idx));
  };

  const handleSurfaceFocus = () => {
    if (pointerDownRef.current) {
      pointerDownRef.current = false;
      return;
    }
    if (selectedIdx === null && defaultFocusIndex >= 0) {
      setSelectedIdx(defaultFocusIndex);
    }
  };

  const handleSurfaceKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (items.length === 0) return;
    let nextIdx: number | null = null;
    if (event.key === 'ArrowRight') {
      nextIdx = activeIndex === null ? 0 : (activeIndex + 1) % items.length;
    } else if (event.key === 'ArrowLeft') {
      nextIdx = activeIndex === null ? items.length - 1 : (activeIndex - 1 + items.length) % items.length;
    } else if (event.key === 'Home') {
      nextIdx = 0;
    } else if (event.key === 'End') {
      nextIdx = items.length - 1;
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
    }
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    pointerDownRef.current = true;
    const idx = resolveIndexFromClientX(event.clientX);
    if (idx === null) return;
    if (event.pointerType === 'mouse') {
      setHoveredIdx(idx);
      setSelectedIdx((prev) => (prev === idx ? null : idx));
    } else {
      scrubbingRef.current = true;
      setHoveredIdx(null);
      setSelectedIdx(idx);
    }
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse') {
      const idx = resolveIndexFromClientX(event.clientX);
      setHoveredIdx(idx);
      return;
    }
    if (!scrubbingRef.current) return;
    const idx = resolveIndexFromClientX(event.clientX);
    if (idx !== null) {
      setSelectedIdx(idx);
    }
  };

  const handlePointerEnd = () => {
    scrubbingRef.current = false;
    pointerDownRef.current = false;
  };

  const handlePointerLeave = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse') {
      setHoveredIdx(null);
    }
    scrubbingRef.current = false;
    pointerDownRef.current = false;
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
        <div id={readoutId} className="ed-chart__readout num" aria-live="polite">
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
        <div
          className="ed-chart__surface"
          role="group"
          tabIndex={0}
          aria-label={ariaLabel}
          aria-roledescription="интерактивный график"
          aria-describedby={readoutId}
          onFocus={handleSurfaceFocus}
          onKeyDown={handleSurfaceKeyDown}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerEnd}
          onPointerCancel={handlePointerEnd}
          onPointerLeave={handlePointerLeave}
        >
          <svg
            ref={svgRef}
            className="ed-chart__svg"
            viewBox={`0 0 ${width} ${svgHeight}`}
            aria-hidden="true"
          >
            <g>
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

              return (
                <g key={item.key} className="ed-chart__bar-group">
                  <rect
                    x={padLeft + idx * step}
                    y={padTop}
                    width={step}
                    height={chartH}
                    rx={3}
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
                </g>
              );
            })}

            <g>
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
        </div>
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
  const readoutId = useId();
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragStateRef = useRef<{ active: boolean; startX: number; moved: boolean }>({
    active: false,
    startX: 0,
    moved: false,
  });

  const firstId = points[0]?.id ?? '';
  const lastId = points[points.length - 1]?.id ?? '';
  useEffect(() => {
    setHoveredIdx(null);
    setSelectedIdx(null);
  }, [points.length, firstId, lastId]);

  const width = isCompact ? 340 : 520;
  const height = isCompact ? 196 : 184;
  const axisFontSize = 12;
  const padLeft = isCompact ? 42 : 44;
  const padRight = 16;
  const padTop = 18;
  const padBottom = 34;
  const chartW = width - padLeft - padRight;
  const chartH = height - padTop - padBottom;
  const innerPadX = 14;
  const plotLeft = padLeft + innerPadX;
  const plotW = Math.max(1, chartW - innerPadX * 2);

  const coords = useMemo(() => {
    if (points.length === 0) return [];
    const denom = Math.max(1, points.length - 1);
    return points.map((pt, idx) => {
      const x = points.length === 1 ? plotLeft + plotW / 2 : plotLeft + (idx / denom) * plotW;
      const y = padTop + chartH - (Math.max(0, Math.min(100, pt.pct)) / 100) * chartH;
      return { x, y, pt };
    });
  }, [points, plotLeft, plotW, padTop, chartH]);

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
  const activeCoord = activeIdx >= 0 && activeIdx < coords.length ? coords[activeIdx] : null;

  const resolveNearestIndex = (clientX: number): number | null => {
    const svg = svgRef.current;
    if (!svg || coords.length === 0) return null;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0) return null;
    const svgX = ((clientX - rect.left) / rect.width) * width;
    if (svgX < padLeft - 12 || svgX > width - padRight + 12) return null;
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < coords.length; i += 1) {
      const dist = Math.abs(coords[i].x - svgX);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    return bestIdx;
  };

  const handleSurfaceKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (points.length === 0) return;
    let nextIdx: number | null = null;
    if (event.key === 'ArrowRight') {
      nextIdx = (activeIdx + 1) % points.length;
    } else if (event.key === 'ArrowLeft') {
      nextIdx = (activeIdx - 1 + points.length) % points.length;
    } else if (event.key === 'Home') {
      nextIdx = 0;
    } else if (event.key === 'End') {
      nextIdx = points.length - 1;
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (activePoint) {
        setSelectedIdx(activeIdx);
        onSelectPoint?.(activePoint.id);
      }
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
    }
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const idx = resolveNearestIndex(event.clientX);
    dragStateRef.current = { active: true, startX: event.clientX, moved: false };
    if (idx !== null) {
      setSelectedIdx(idx);
      if (event.pointerType === 'mouse') {
        setHoveredIdx(idx);
      } else {
        setHoveredIdx(null);
      }
    }
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse') {
      const idx = resolveNearestIndex(event.clientX);
      setHoveredIdx(idx);
      if (dragStateRef.current.active && Math.abs(event.clientX - dragStateRef.current.startX) > 8) {
        dragStateRef.current.moved = true;
      }
      return;
    }
    if (!dragStateRef.current.active) return;
    if (Math.abs(event.clientX - dragStateRef.current.startX) > 8) {
      dragStateRef.current.moved = true;
    }
    const idx = resolveNearestIndex(event.clientX);
    if (idx !== null) {
      setSelectedIdx(idx);
    }
  };

  const handlePointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragStateRef.current.active) return;
    const wasMoved = dragStateRef.current.moved;
    dragStateRef.current.active = false;
    dragStateRef.current.moved = false;
    if (wasMoved || !onSelectPoint) return;
    const idx = resolveNearestIndex(event.clientX);
    if (idx !== null && points[idx]) {
      setSelectedIdx(idx);
      onSelectPoint(points[idx].id);
    }
  };

  const handlePointerCancel = () => {
    dragStateRef.current.active = false;
    dragStateRef.current.moved = false;
  };

  const handlePointerLeave = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse') {
      setHoveredIdx(null);
    }
    dragStateRef.current.active = false;
    dragStateRef.current.moved = false;
  };

  const surfaceAriaLabel = onSelectPoint
    ? `${ariaLabel}. Стрелки выбирают работу, Enter открывает её`
    : ariaLabel;

  return (
    <div className="ed-chart">
      <div className="ed-chart__meta-row">
        <span className="meta">Шкала 0–100%</span>
        <div id={readoutId} className="ed-chart__readout num" aria-live="polite">
          {activePoint ? (
            <>
              <strong>{activePoint.pct}%</strong> · {activePoint.label} ({activePoint.detail})
            </>
          ) : null}
        </div>
      </div>

      <div
        className={`ed-chart__surface${onSelectPoint ? ' ed-chart__surface--clickable' : ''}`}
        role="group"
        tabIndex={0}
        aria-label={surfaceAriaLabel}
        aria-roledescription="интерактивный график"
        aria-describedby={readoutId}
        onKeyDown={handleSurfaceKeyDown}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onPointerLeave={handlePointerLeave}
      >
        <svg
          ref={svgRef}
          className="ed-chart__svg"
          viewBox={`0 0 ${width} ${height}`}
          aria-hidden="true"
        >
          <g>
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
                  <text x={padLeft - 8} y={y + 4} textAnchor="end" className="ed-chart__axis-text">
                    {pct}%
                  </text>
                </g>
              );
            })}
          </g>

          {activeCoord ? (
            <line
              x1={activeCoord.x}
              y1={padTop}
              x2={activeCoord.x}
              y2={padTop + chartH}
              className="ed-chart__guide-line"
            />
          ) : null}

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
            return (
              <g key={pt.id} className="ed-chart__node">
                {isActive ? (
                  <circle cx={x} cy={y} r={9} fill="none" className="ed-chart__node-focus" />
                ) : null}
                <circle
                  cx={x}
                  cy={y}
                  r={isActive ? 5.5 : 4}
                  fill={isActive ? TONE_FILL.accent : 'var(--surface, #ffffff)'}
                  stroke={TONE_FILL.accent}
                  strokeWidth={2.2}
                />
              </g>
            );
          })}

          <g>
            {xAxisTicks.map((tick) => (
              <text
                key={`${tick.index}-${tick.label}`}
                x={tick.x}
                y={height - 8}
                textAnchor={tick.anchor}
                className="ed-chart__axis-text"
              >
                {tick.label}
              </text>
            ))}
          </g>
        </svg>
      </div>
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
            stroke="var(--canvas, #e4e8ec)"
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
