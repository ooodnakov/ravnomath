import { useMemo } from 'react';
import { formatTickNumber } from '../../../shared/math/diagram/shared.ts';
import type { ParsedNumberLineDiagram } from '../../../shared/math/diagram/shared.ts';
import { MathText } from '../MathText';
import { estimateTextWidth, fmtSvg } from './labelPlacement.ts';
import { SvgMathLabel } from './SvgMathLabel';
import { formatMathLabelForKaTeX } from './svgMathFormat.ts';

const NL_WIDTH = 520;
const NL_PAD_LEFT = 32;
const NL_PAD_RIGHT = 36;

export function NumberLineSvg({ data, uid }: { data: ParsedNumberLineDiagram; uid: string }) {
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
                  <SvgMathLabel
                    text={iv.label}
                    x={Math.max(
                      8 + estimateTextWidth(iv.label, 12) / 2,
                      Math.min(NL_WIDTH - 8 - estimateTextWidth(iv.label, 12) / 2, (leftX + rightX) / 2),
                    )}
                    y={bandTop - 6}
                    textAnchor="middle"
                    fontSize={12}
                    fontWeight={500}
                    fill="var(--accent-ink)"
                    className="md-diagram__label"
                  />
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
                  <SvgMathLabel
                    text={pt.label}
                    x={Math.max(
                      8 + estimateTextWidth(pt.label, 12.5) / 2,
                      Math.min(NL_WIDTH - 8 - estimateTextWidth(pt.label, 12.5) / 2, sx),
                    )}
                    y={labelY}
                    textAnchor="middle"
                    fontSize={12.5}
                    fontWeight={600}
                    fill="var(--ink)"
                    className="md-diagram__label"
                  />
                ) : null}
              </g>
            );
          })}
        </svg>
      </div>

      {data.title ? (
        <figcaption className="md-diagram__caption">
          <MathText className="md-diagram__title" text={formatMathLabelForKaTeX(data.title)} />
        </figcaption>
      ) : null}
    </figure>
  );
}
