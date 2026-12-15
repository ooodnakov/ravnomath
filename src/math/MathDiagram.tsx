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

function PlotSvg({ data, uid }: { data: ParsedPlotDiagram; uid: string }) {
  const [xMin, xMax] = data.xRange;
  const [yMin, yMax] = data.yRange;

  const innerW = PLOT_WIDTH - PLOT_PAD_LEFT - PLOT_PAD_RIGHT;
  const innerH = PLOT_HEIGHT - PLOT_PAD_TOP - PLOT_PAD_BOTTOM;

  const toSvgX = (x: number) => PLOT_PAD_LEFT + ((x - xMin) / (xMax - xMin)) * innerW;
  const toSvgY = (y: number) => PLOT_PAD_TOP + ((yMax - y) / (yMax - yMin)) * innerH;

  const xAxisVisible = yMin <= 0 && yMax >= 0;
  const yAxisVisible = xMin <= 0 && xMax >= 0;
  const axisY = xAxisVisible ? toSvgY(0) : PLOT_PAD_TOP + innerH;
  const axisX = yAxisVisible ? toSvgX(0) : PLOT_PAD_LEFT;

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
                x={PLOT_PAD_LEFT}
                y={PLOT_PAD_TOP}
                width={innerW}
                height={innerH}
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
            x={PLOT_PAD_LEFT}
            y={PLOT_PAD_TOP}
            width={innerW}
            height={innerH}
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
                y1={PLOT_PAD_TOP}
                x2={sx}
                y2={PLOT_PAD_TOP + innerH}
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
                x1={PLOT_PAD_LEFT}
                y1={sy}
                x2={PLOT_PAD_LEFT + innerW}
                y2={sy}
                stroke="rgba(var(--ink-rgb), 0.08)"
                strokeWidth={1}
              />
            );
          })}

          {/* Coordinate axes */}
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

          {/* Axis labels */}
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

          {/* Numeric ticks */}
          {data.xTicks.map((tx) => {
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
                  {formatTickNumber(tx)}
                </text>
              </g>
            );
          })}
          {data.yTicks.map((ty) => {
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

          {/* Highlighted points */}
          {data.points.map((pt, idx) => {
            const sx = toSvgX(pt.x);
            const sy = toSvgY(pt.y);
            const inFrame =
              sx >= PLOT_PAD_LEFT - 2 &&
              sx <= PLOT_PAD_LEFT + innerW + 2 &&
              sy >= PLOT_PAD_TOP - 2 &&
              sy <= PLOT_PAD_TOP + innerH + 2;
            if (!inFrame) return null;
            const alignRight = sx > PLOT_PAD_LEFT + innerW - 84;
            const labelX = alignRight ? sx - 8 : sx + 8;
            const labelY = sy < PLOT_PAD_TOP + 22 ? sy + 16 : sy - 8;
            return (
              <g key={`pt-${idx}`}>
                <circle
                  cx={sx}
                  cy={sy}
                  r={4.2}
                  fill="var(--accent)"
                  stroke="var(--surface)"
                  strokeWidth={1.8}
                />
                {pt.label ? (
                  <text
                    x={labelX}
                    y={labelY}
                    textAnchor={alignRight ? 'end' : 'start'}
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
            <g key={`circle-${idx}`}>
              <circle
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
              {circle.label ? (
                <text
                  x={circle.cx + circle.r * 0.72 + m.circleLabelOffset}
                  y={circle.cy - circle.r * 0.72}
                  fontSize={m.labelSize}
                  fill="var(--ink-2)"
                  className="md-diagram__label"
                  style={labelStyle}
                >
                  {circle.label}
                </text>
              ) : null}
            </g>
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
            const midAngle = a1 + diff / 2;
            const labelDist = radius + m.angleLabelOffset;
            const lx = pB.x + Math.cos(midAngle) * labelDist;
            const ly = pB.y + Math.sin(midAngle) * labelDist;

            return (
              <g key={`ang-${idx}`}>
                <path
                  d={`M ${fmtSvg(startX)} ${fmtSvg(startY)} A ${fmtSvg(radius)} ${fmtSvg(radius)} 0 0 ${sweepFlag} ${fmtSvg(endX)} ${fmtSvg(endY)}`}
                  fill="none"
                  stroke="var(--success)"
                  strokeWidth={m.angleStrokeWidth}
                />
                {ang.label ? (
                  <text
                    x={lx}
                    y={ly + m.labelSize * 0.34}
                    textAnchor="middle"
                    fontSize={m.labelSize * 0.92}
                    fontWeight={500}
                    fill="var(--success)"
                    className="md-diagram__label"
                    style={labelStyle}
                  >
                    {ang.label}
                  </text>
                ) : null}
              </g>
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

            let lx = mx;
            let ly = my;
            if (norm) {
              // Push segment label outward away from diagram centroid
              const dot = (mx - cx) * norm[0] + (my - cy) * norm[1];
              const dir = dot >= 0 ? 1 : -1;
              const extraTickPad = seg.ticks ? 4.5 * m.scale : 0;
              lx = mx + norm[0] * (m.segmentLabelOffset + extraTickPad) * dir;
              ly = my + norm[1] * (m.segmentLabelOffset + extraTickPad) * dir;
            }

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
                {seg.label ? (
                  <text
                    x={lx}
                    y={ly + m.labelSize * 0.34}
                    textAnchor="middle"
                    fontSize={m.labelSize * 0.94}
                    fontWeight={500}
                    fill="var(--accent-ink)"
                    className="md-diagram__label"
                    style={labelStyle}
                  >
                    {seg.label}
                  </text>
                ) : null}
              </g>
            );
          })}

          {/* Vertices & labels */}
          {data.points.map((pt) => {
            const out = unitVec(pt.x - cx, pt.y - cy) ?? [0, -1];
            const lx = pt.x + out[0] * m.vertexLabelOffset;
            const ly = pt.y + out[1] * m.vertexLabelOffset + m.labelSize * 0.34;
            return (
              <g key={`pt-${pt.name}`}>
                <circle
                  cx={pt.x}
                  cy={pt.y}
                  r={m.pointRadius}
                  fill="var(--ink)"
                  stroke="var(--surface)"
                  strokeWidth={m.pointOutlineWidth}
                />
                <text
                  x={lx}
                  y={ly}
                  textAnchor="middle"
                  fontSize={m.labelSize}
                  fontWeight={600}
                  fill="var(--ink)"
                  className="md-diagram__label"
                  style={labelStyle}
                >
                  {pt.label || pt.name}
                </text>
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
