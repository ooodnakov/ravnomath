import { useId, useMemo } from 'react';
import {
  computeGeometryMetrics,
  formatTickNumber,
  parseDiagram,
} from './diagram';
import type {
  DiagramKind,
  GeometryPoint,
  ParsedGeometryDiagram,
  ParsedPlotDiagram,
} from './diagram';
import { MathText } from './MathText';

const PLOT_WIDTH = 480;
const PLOT_HEIGHT = 320;
const PLOT_PAD_LEFT = 44;
const PLOT_PAD_RIGHT = 24;
const PLOT_PAD_TOP = 20;
const PLOT_PAD_BOTTOM = 34;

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
              <path d="M 0 1 L 7 4 L 0 7 z" fill="rgba(21, 27, 32, 0.56)" />
            </marker>
          </defs>

          {/* Subtle notebook frame */}
          <rect
            x={PLOT_PAD_LEFT}
            y={PLOT_PAD_TOP}
            width={innerW}
            height={innerH}
            fill="#ffffff"
            stroke="rgba(21, 27, 32, 0.1)"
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
                stroke="rgba(21, 27, 32, 0.08)"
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
                stroke="rgba(21, 27, 32, 0.08)"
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
            stroke="rgba(21, 27, 32, 0.56)"
            strokeWidth={1.3}
            markerEnd={`url(#${arrowId})`}
          />
          <line
            x1={axisX}
            y1={PLOT_PAD_TOP + innerH}
            x2={axisX}
            y2={PLOT_PAD_TOP - 8}
            stroke="rgba(21, 27, 32, 0.56)"
            strokeWidth={1.3}
            markerEnd={`url(#${arrowId})`}
          />

          {/* Axis labels */}
          <text
            x={PLOT_PAD_LEFT + innerW + 12}
            y={axisY + 4}
            fontSize={12}
            fontStyle="italic"
            fill="#46535c"
          >
            x
          </text>
          <text
            x={axisX + 7}
            y={PLOT_PAD_TOP - 4}
            fontSize={12}
            fontStyle="italic"
            fill="#46535c"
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
                  stroke="rgba(21, 27, 32, 0.48)"
                  strokeWidth={1}
                />
                <text
                  x={sx}
                  y={Math.min(PLOT_HEIGHT - 8, labelY)}
                  textAnchor="middle"
                  fontSize={11}
                  fill="#5d6a73"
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
                  stroke="rgba(21, 27, 32, 0.48)"
                  strokeWidth={1}
                />
                <text
                  x={labelX}
                  y={sy + 3.5}
                  textAnchor="end"
                  fontSize={11}
                  fill="#5d6a73"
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
              fill="#5d6a73"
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
                      stroke={fn.color}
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
                  fill="#1f4fd8"
                  stroke="#ffffff"
                  strokeWidth={1.8}
                />
                {pt.label ? (
                  <text
                    x={labelX}
                    y={labelY}
                    textAnchor={alignRight ? 'end' : 'start'}
                    fontSize={12}
                    fontWeight={500}
                    fill="#151b20"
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
                    style={{ backgroundColor: fn.color }}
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
                fill="rgba(31, 79, 216, 0.06)"
                stroke="#151b20"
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
                fill="rgba(31, 79, 216, 0.04)"
                stroke="#151b20"
                strokeWidth={m.strokeWidth}
              />
              {circle.label ? (
                <text
                  x={circle.cx + circle.r * 0.72 + m.circleLabelOffset}
                  y={circle.cy - circle.r * 0.72}
                  fontSize={m.labelSize}
                  fill="#46535c"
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
                stroke="#1f4fd8"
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
                  stroke="#2d6a4f"
                  strokeWidth={m.angleStrokeWidth}
                />
                {ang.label ? (
                  <text
                    x={lx}
                    y={ly + m.labelSize * 0.34}
                    textAnchor="middle"
                    fontSize={m.labelSize * 0.92}
                    fontWeight={500}
                    fill="#2d6a4f"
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
            const norm = unitVec(-dy, dx);
            let lx = mx;
            let ly = my;
            if (norm) {
              // Push segment label outward away from diagram centroid
              const dot = (mx - cx) * norm[0] + (my - cy) * norm[1];
              const dir = dot >= 0 ? 1 : -1;
              lx = mx + norm[0] * m.segmentLabelOffset * dir;
              ly = my + norm[1] * m.segmentLabelOffset * dir;
            }
            return (
              <g key={`seg-${idx}`}>
                <line
                  x1={p1.x}
                  y1={p1.y}
                  x2={p2.x}
                  y2={p2.y}
                  stroke={seg.dashed ? '#46535c' : '#151b20'}
                  strokeWidth={m.strokeWidth}
                  strokeDasharray={seg.dashed ? `${fmtSvg(m.dashLength)} ${fmtSvg(m.dashGap)}` : undefined}
                  strokeLinecap="round"
                />
                {seg.label ? (
                  <text
                    x={lx}
                    y={ly + m.labelSize * 0.34}
                    textAnchor="middle"
                    fontSize={m.labelSize * 0.94}
                    fontWeight={500}
                    fill="#1f4fd8"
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
                  fill="#151b20"
                  stroke="#ffffff"
                  strokeWidth={m.pointOutlineWidth}
                />
                <text
                  x={lx}
                  y={ly}
                  textAnchor="middle"
                  fontSize={m.labelSize}
                  fontWeight={600}
                  fill="#151b20"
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

export interface MathDiagramProps {
  kind: DiagramKind;
  source: string;
}

export function MathDiagram({ kind, source }: MathDiagramProps) {
  const rawUid = useId();
  const uid = rawUid.replace(/[^a-zA-Z0-9_-]/g, '');
  const parsed = useMemo(() => parseDiagram(kind, source), [kind, source]);

  if (!parsed.ok) {
    return (
      <figure
        className="md-diagram md-diagram--error"
        role="img"
        aria-label={kind === 'plot' ? 'График не построен' : 'Чертёж не построен'}
      >
        <p className="md-diagram__fallback">
          Не удалось построить {kind === 'plot' ? 'график' : 'чертёж'}: {parsed.error}
        </p>
      </figure>
    );
  }

  if (parsed.kind === 'plot') {
    return <PlotSvg data={parsed} uid={uid} />;
  }

  return <GeometrySvg data={parsed} />;
}
