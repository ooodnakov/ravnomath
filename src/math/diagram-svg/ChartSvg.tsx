import { formatTickNumber } from '../../../shared/math/diagram/shared.ts';
import type { ParsedChartDiagram } from '../../../shared/math/diagram/shared.ts';
import { MathText } from '../MathText';
import { SvgMathLabel } from './SvgMathLabel';
import { formatMathLabelForKaTeX } from './svgMathFormat.ts';

const CHART_WIDTH = 520;
const CHART_HEIGHT = 320;

export function ChartSvg({ data, uid }: { data: ParsedChartDiagram; uid: string }) {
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
                <SvgMathLabel
                  text={item.label}
                  x={sx}
                  y={padTop + innerH + 17}
                  textAnchor="middle"
                  fontSize={xTickFontSize}
                  fill="var(--ink-2)"
                  className=""
                  haloWidth={0}
                />
              </g>
            );
          })}

          {/* Optional axis labels */}
          {data.xLabel ? (
            <SvgMathLabel
              text={data.xLabel}
              x={padLeft + innerW / 2}
              y={CHART_HEIGHT - 10}
              textAnchor="middle"
              fontSize={12}
              fontWeight={500}
              fill="var(--ink-2)"
              className=""
              haloWidth={0}
            />
          ) : null}
          {data.yLabel ? (
            <SvgMathLabel
              text={data.yLabel}
              x={15}
              y={padTop + innerH / 2}
              textAnchor="middle"
              fontSize={12}
              fontWeight={500}
              fill="var(--ink-2)"
              className=""
              haloWidth={0}
              transform={`rotate(-90 15 ${padTop + innerH / 2})`}
            />
          ) : null}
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
