import { useMemo, useState } from 'react';
import './editorial-charts.css';

export type ChartTone = 'accent' | 'success' | 'warn' | 'danger' | 'muted';

const TONE_FILL: Record<ChartTone, string> = {
  accent: '#1f4fd8',
  success: '#16794c',
  warn: '#a85d00',
  danger: '#b42318',
  muted: '#94a0ad',
};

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
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const maxTotal = useMemo(() => {
    let max = 0;
    for (const item of items) {
      const total = item.primary + (item.secondary ?? 0);
      if (total > max) max = total;
    }
    return max;
  }, [items]);

  const hasAny = maxTotal > 0;
  const activeIndex = hoveredIdx !== null && hoveredIdx < items.length ? hoveredIdx : null;
  const activeDatum = activeIndex !== null ? items[activeIndex] : null;

  const width = 560;
  const padLeft = 32;
  const padRight = 10;
  const padTop = 12;
  const padBottom = 26;
  const chartW = width - padLeft - padRight;
  const chartH = height - padTop - padBottom;
  const yMax = Math.max(4, Math.ceil(maxTotal / 2) * 2);
  const ticks = [0, Math.round(yMax / 2), yMax];

  const step = items.length > 0 ? chartW / items.length : chartW;
  const barW = Math.max(3, Math.min(24, step * 0.62));
  const labelInterval = items.length > 45 ? 14 : items.length > 20 ? 5 : items.length > 10 ? 2 : 1;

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
            <span className="meta">Наведите на столбец</span>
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
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={ariaLabel}
          onMouseLeave={() => setHoveredIdx(null)}
        >
          {ticks.map((tick) => {
            const y = padTop + chartH - (tick / yMax) * chartH;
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

          {items.map((item, idx) => {
            const cx = padLeft + idx * step + step / 2;
            const x = cx - barW / 2;
            const secVal = item.secondary ?? 0;
            const primH = (item.primary / yMax) * chartH;
            const secH = (secVal / yMax) * chartH;
            const primY = padTop + chartH - primH;
            const secY = primY - secH;
            const isHovered = activeIndex === idx;
            const showTick = idx === 0 || idx === items.length - 1 || idx % labelInterval === 0;

            return (
              <g
                key={item.key}
                className="ed-chart__bar-group"
                onMouseEnter={() => setHoveredIdx(idx)}
              >
                <rect
                  x={padLeft + idx * step}
                  y={padTop}
                  width={step}
                  height={chartH}
                  className={isHovered ? 'ed-chart__hover-band ed-chart__hover-band--active' : 'ed-chart__hover-band'}
                />
                {secH > 0 ? (
                  <rect
                    x={x}
                    y={secY}
                    width={barW}
                    height={Math.max(1.5, secH)}
                    rx={2}
                    fill="#7ea1f0"
                  />
                ) : null}
                {primH > 0 ? (
                  <rect
                    x={x}
                    y={primY}
                    width={barW}
                    height={Math.max(1.5, primH)}
                    rx={2}
                    fill="#1f4fd8"
                  />
                ) : null}
                {showTick ? (
                  <text
                    x={cx}
                    y={height - 6}
                    textAnchor={idx === 0 ? 'start' : idx === items.length - 1 ? 'end' : 'middle'}
                    className="ed-chart__axis-text"
                  >
                    {item.label}
                  </text>
                ) : null}
                <title>
                  {item.label}: {primaryLabel} — {item.primary}
                  {secondaryLabel ? `, ${secondaryLabel} — ${secVal}` : ''}
                </title>
              </g>
            );
          })}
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
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const width = 520;
  const height = 180;
  const padLeft = 36;
  const padRight = 16;
  const padTop = 14;
  const padBottom = 28;
  const chartW = width - padLeft - padRight;
  const chartH = height - padTop - padBottom;

  const coords = useMemo(() => {
    if (points.length === 0) return [];
    const denom = Math.max(1, points.length - 1);
    return points.map((pt, idx) => {
      const x = points.length === 1 ? padLeft + chartW / 2 : padLeft + (idx / denom) * chartW;
      const y = padTop + chartH - (Math.max(0, Math.min(100, pt.pct)) / 100) * chartH;
      return { x, y, pt };
    });
  }, [points, chartW, chartH]);

  const polyline = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
  const activePoint =
    hoveredIdx !== null && hoveredIdx < points.length
      ? points[hoveredIdx]
      : points[points.length - 1] ?? null;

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
        role="img"
        aria-label={ariaLabel}
        onMouseLeave={() => setHoveredIdx(null)}
      >
        {[0, 50, 75, 100].map((pct) => {
          const y = padTop + chartH - (pct / 100) * chartH;
          return (
            <g key={pct}>
              <line
                x1={padLeft}
                y1={y}
                x2={width - padRight}
                y2={y}
                className={pct === 75 || pct === 50 ? 'ed-chart__gridline ed-chart__gridline--dashed' : 'ed-chart__gridline'}
              />
              <text x={padLeft - 6} y={y + 4} textAnchor="end" className="ed-chart__axis-text">
                {pct}%
              </text>
            </g>
          );
        })}

        {coords.length > 1 ? (
          <polyline
            fill="none"
            stroke="#1f4fd8"
            strokeWidth={2.2}
            strokeLinejoin="round"
            strokeLinecap="round"
            points={polyline}
          />
        ) : null}

        {coords.map(({ x, y, pt }, idx) => {
          const isActive = hoveredIdx === idx;
          return (
            <g
              key={pt.id}
              className={onSelectPoint ? 'ed-chart__node ed-chart__node--clickable' : 'ed-chart__node'}
              onMouseEnter={() => setHoveredIdx(idx)}
              onClick={() => onSelectPoint?.(pt.id)}
            >
              <circle cx={x} cy={y} r={12} fill="transparent" />
              <circle
                cx={x}
                cy={y}
                r={isActive ? 5.5 : 4}
                fill={isActive ? '#1f4fd8' : '#ffffff'}
                stroke="#1f4fd8"
                strokeWidth={2.2}
              />
              {idx === 0 || idx === coords.length - 1 || coords.length <= 6 ? (
                <text
                  x={x}
                  y={height - 6}
                  textAnchor={idx === 0 ? 'start' : idx === coords.length - 1 ? 'end' : 'middle'}
                  className="ed-chart__axis-text"
                >
                  {pt.dateLabel}
                </text>
              ) : null}
              <title>
                {pt.label}: {pt.pct}% ({pt.detail})
              </title>
            </g>
          );
        })}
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
