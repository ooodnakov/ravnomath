import { useMemo } from 'react';
import { computeGeometryMetrics } from '../../../shared/math/diagram/geometry.ts';
import type { ParsedGeometryDiagram } from '../../../shared/math/diagram/shared.ts';
import { MathText } from '../MathText';
import {
  buildClampedCandidate,
  computeCentroid,
  estimateTextWidth,
  fmtSvg,
  rectOverlapArea,
  segmentIntersectsBox,
  unitVec,
} from './labelPlacement.ts';
import type { Box2D, LabelCandidate, PlacedLabel, SvgTextAnchor } from './labelPlacement.ts';
import { SvgMathLabel } from './SvgMathLabel';
import { formatMathLabelForKaTeX } from './svgMathFormat.ts';

interface GeomSegmentLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  segIdx?: number;
}

function trimSegmentEndpoints(
  seg: GeomSegmentLine,
  trim: number,
): [number, number, number, number] | null {
  const dx = seg.x2 - seg.x1;
  const dy = seg.y2 - seg.y1;
  const len = Math.hypot(dx, dy);
  if (len <= trim * 2 + 1e-6) return null;
  const t = trim / len;
  return [seg.x1 + dx * t, seg.y1 + dy * t, seg.x2 - dx * t, seg.y2 - dy * t];
}

const VERTEX_ANGLE_OFFSETS_DEG = [0, 30, -30, 60, -60, 90, -90, 120, -120, 150, -150, 180] as const;
const ANGLE_LABEL_OFFSETS_DEG = [0, 15, -15, 28, -28] as const;
const CIRCLE_LABEL_ANGLES_DEG = [-45, -135, 45, 135, -90, 90, 0, 180] as const;

export function GeometrySvg({ data }: { data: ParsedGeometryDiagram }) {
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

  const placedLabels = useMemo(() => {
    const s = m.scale;
    const invS2 = 1 / Math.max(s * s, 1e-12);
    const bounds: Box2D = {
      x1: vx + 6 * s,
      y1: vy + 4 * s,
      x2: vx + vw - 6 * s,
      y2: vy + vh - 6 * s,
    };

    const dotPad = m.pointRadius + m.pointOutlineWidth + 2.5 * s;
    const dotObstacles: Box2D[] = data.points.map((pt) => ({
      x1: pt.x - dotPad,
      y1: pt.y - dotPad,
      x2: pt.x + dotPad,
      y2: pt.y + dotPad,
    }));

    const allSegments: GeomSegmentLine[] = [];
    for (let idx = 0; idx < data.segments.length; idx += 1) {
      const seg = data.segments[idx];
      const p1 = data.pointMap[seg.from];
      const p2 = data.pointMap[seg.to];
      if (p1 && p2) {
        allSegments.push({ x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, segIdx: idx });
      }
    }
    for (const poly of data.polygons) {
      const pts = poly.vertices.map((v) => data.pointMap[v]).filter(Boolean);
      for (let i = 0; i < pts.length; i += 1) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        allSegments.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y });
      }
    }

    const placedBoxes: Box2D[] = [];
    const vertices = new Map<string, PlacedLabel>();
    const angles = new Map<number, PlacedLabel>();
    const segments = new Map<number, PlacedLabel>();
    const circles = new Map<number, PlacedLabel>();

    const scoreCandidate = (
      cand: LabelCandidate,
      opts: { trimEndpoints: boolean; ownSegIdx?: number },
    ): number => {
      let score = cand.baseCost + (cand.clampedDist / s) * 12;

      for (const placed of placedBoxes) {
        const area = rectOverlapArea(cand.box, placed, 2.5 * s);
        if (area > 0) {
          score += 50_000 + area * invS2 * 50;
        }
      }

      for (const dot of dotObstacles) {
        const area = rectOverlapArea(cand.box, dot, 1.8 * s);
        if (area > 0) {
          score += 8_000 + area * invS2 * 20;
        }
      }

      const segPad = 1.8 * s;
      const trimDist = m.pointRadius * 2.4;
      for (const seg of allSegments) {
        if (opts.trimEndpoints) {
          const trimmed = trimSegmentEndpoints(seg, trimDist);
          if (trimmed && segmentIntersectsBox(trimmed[0], trimmed[1], trimmed[2], trimmed[3], cand.box, segPad)) {
            score += 1_500;
          }
        } else if (segmentIntersectsBox(seg.x1, seg.y1, seg.x2, seg.y2, cand.box, segPad)) {
          score += seg.segIdx !== undefined && seg.segIdx === opts.ownSegIdx ? 2_400 : 1_500;
        }
      }

      return score;
    };

    const pickBest = (
      candidates: LabelCandidate[],
      opts: { trimEndpoints: boolean; ownSegIdx?: number },
    ): PlacedLabel | null => {
      let best: LabelCandidate | null = null;
      let bestScore = Number.POSITIVE_INFINITY;
      for (const cand of candidates) {
        const score = scoreCandidate(cand, opts);
        if (score < bestScore) {
          bestScore = score;
          best = cand;
        }
      }
      if (!best) return null;
      placedBoxes.push(best.box);
      return { x: best.x, y: best.y, textAnchor: best.textAnchor, box: best.box };
    };

    // Priority 1: Vertex labels (keep closest to vertex dots)
    for (const pt of data.points) {
      const text = pt.label || pt.name;
      const fontSize = m.labelSize;
      const width = estimateTextWidth(text, fontSize);
      const height = fontSize * 1.18;
      const descent = fontSize * 0.32;
      const out = unitVec(pt.x - cx, pt.y - cy) ?? [0, -1];
      const baseAngle = Math.atan2(out[1], out[0]);
      const radii = [m.vertexLabelOffset, m.vertexLabelOffset * 1.5, m.vertexLabelOffset * 2.1];
      const cands: LabelCandidate[] = [];

      for (let ri = 0; ri < radii.length; ri += 1) {
        const r = radii[ri];
        const tierCost = ri === 0 ? 0 : ri === 1 ? 30 : 75;
        for (let ai = 0; ai < VERTEX_ANGLE_OFFSETS_DEG.length; ai += 1) {
          const deg = VERTEX_ANGLE_OFFSETS_DEG[ai];
          const rad = baseAngle + (deg * Math.PI) / 180;
          const cos = Math.cos(rad);
          const sin = Math.sin(rad);
          const anchor: SvgTextAnchor =
            text.length > 2 && Math.abs(cos) > 0.35 ? (cos > 0 ? 'start' : 'end') : 'middle';
          const effR = anchor === 'middle' ? r : r * 0.72;
          const ax = pt.x + cos * effR;
          const ay = pt.y + sin * effR + fontSize * 0.34;
          const angleCost = Math.abs(deg) * 0.08;
          cands.push(
            buildClampedCandidate(ax, ay, anchor, width, height, descent, bounds, tierCost + angleCost),
          );
        }
      }

      const chosen = pickBest(cands, { trimEndpoints: true });
      if (chosen) vertices.set(pt.name, chosen);
    }

    // Priority 2: Angle labels
    for (let idx = 0; idx < data.angles.length; idx += 1) {
      const ang = data.angles[idx];
      if (!ang.label) continue;
      const pA = data.pointMap[ang.a];
      const pB = data.pointMap[ang.b];
      const pC = data.pointMap[ang.c];
      if (!pA || !pB || !pC) continue;

      const a1 = Math.atan2(pA.y - pB.y, pA.x - pB.x);
      const a2 = Math.atan2(pC.y - pB.y, pC.x - pB.x);
      let diff = a2 - a1;
      while (diff <= -Math.PI) diff += Math.PI * 2;
      while (diff > Math.PI) diff -= Math.PI * 2;

      const len1 = Math.hypot(pA.x - pB.x, pA.y - pB.y);
      const len2 = Math.hypot(pC.x - pB.x, pC.y - pB.y);
      const radius = Math.min(m.angleArcRadius, len1 * 0.34, len2 * 0.34);
      const midAngle = a1 + diff / 2;

      const fontSize = m.labelSize * 0.92;
      const width = estimateTextWidth(ang.label, fontSize);
      const height = fontSize * 1.18;
      const descent = fontSize * 0.32;
      const mults = [1.0, 1.45, 1.95];
      const cands: LabelCandidate[] = [];

      for (let mi = 0; mi < mults.length; mi += 1) {
        const dist = radius + m.angleLabelOffset * mults[mi];
        const tierCost = mi === 0 ? 0 : mi === 1 ? 26 : 64;
        for (const deg of ANGLE_LABEL_OFFSETS_DEG) {
          const rad = midAngle + (deg * Math.PI) / 180;
          const ax = pB.x + Math.cos(rad) * dist;
          const ay = pB.y + Math.sin(rad) * dist + fontSize * 0.34;
          cands.push(
            buildClampedCandidate(ax, ay, 'middle', width, height, descent, bounds, tierCost + Math.abs(deg) * 0.25),
          );
        }
      }
      // Exterior fallback behind vertex if acute angle interior is packed
      const extRad = midAngle + Math.PI;
      cands.push(
        buildClampedCandidate(
          pB.x + Math.cos(extRad) * (m.angleLabelOffset * 1.35),
          pB.y + Math.sin(extRad) * (m.angleLabelOffset * 1.35) + fontSize * 0.34,
          'middle',
          width,
          height,
          descent,
          bounds,
          95,
        ),
      );

      const chosen = pickBest(cands, { trimEndpoints: false });
      if (chosen) angles.set(idx, chosen);
    }

    // Priority 3: Segment labels (perpendicular normal offset away from centroid)
    for (let idx = 0; idx < data.segments.length; idx += 1) {
      const seg = data.segments[idx];
      if (!seg.label) continue;
      const p1 = data.pointMap[seg.from];
      const p2 = data.pointMap[seg.to];
      if (!p1 || !p2) continue;

      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const norm = unitVec(-dy, dx);
      if (!norm) continue;

      const mx = (p1.x + p2.x) / 2;
      const my = (p1.y + p2.y) / 2;
      const dot = (mx - cx) * norm[0] + (my - cy) * norm[1];
      const prefSide =
        Math.abs(dot) > 1e-4 * s
          ? dot > 0
            ? 1
            : -1
          : norm[1] < -0.1 || (Math.abs(norm[1]) <= 0.1 && norm[0] > 0)
            ? 1
            : -1;

      const fontSize = m.labelSize * 0.94;
      const width = estimateTextWidth(seg.label, fontSize);
      const height = fontSize * 1.18;
      const descent = fontSize * 0.32;
      const extraTickPad = seg.ticks ? 4.5 * s : 0;
      const basePerp = 13 * s + extraTickPad;

      const sides = [prefSide, -prefSide];
      const tPositions = [0.5, 0.36, 0.64];
      const mults = [1.0, 1.5, 2.15];
      const cands: LabelCandidate[] = [];

      for (let si = 0; si < sides.length; si += 1) {
        const side = sides[si];
        const nx = norm[0] * side;
        const ny = norm[1] * side;
        const sideCost = si === 0 ? 0 : 18;

        for (let ti = 0; ti < tPositions.length; ti += 1) {
          const t = tPositions[ti];
          const px = p1.x + dx * t;
          const py = p1.y + dy * t;
          const tCost = ti === 0 ? 0 : 12;

          for (let mi = 0; mi < mults.length; mi += 1) {
            const mult = mults[mi];
            const distCost = mi === 0 ? 0 : mi === 1 ? 28 : 66;
            const d = basePerp * mult;

            if (Math.abs(nx) >= 0.35) {
              const anchor: SvgTextAnchor = nx > 0 ? 'start' : 'end';
              const ax = px + nx * (d * 0.85);
              const ay = py + ny * (d * 0.85 + height * 0.28) + fontSize * 0.34;
              cands.push(
                buildClampedCandidate(
                  ax,
                  ay,
                  anchor,
                  width,
                  height,
                  descent,
                  bounds,
                  sideCost + tCost + distCost,
                ),
              );
              // Also offer centered perpendicular candidate cleared by rectangle support distance
              const supportDist = (width / 2) * Math.abs(nx) + (height / 2) * Math.abs(ny) + 6 * s * mult;
              cands.push(
                buildClampedCandidate(
                  px + nx * supportDist,
                  py + ny * supportDist + fontSize * 0.34,
                  'middle',
                  width,
                  height,
                  descent,
                  bounds,
                  sideCost + tCost + distCost + 8,
                ),
              );
            } else {
              const ax = px + nx * d;
              const ay = py + ny * d + fontSize * 0.34;
              cands.push(
                buildClampedCandidate(
                  ax,
                  ay,
                  'middle',
                  width,
                  height,
                  descent,
                  bounds,
                  sideCost + tCost + distCost,
                ),
              );
            }
          }
        }
      }

      const chosen = pickBest(cands, { trimEndpoints: false, ownSegIdx: idx });
      if (chosen) segments.set(idx, chosen);
    }

    // Priority 4: Circle labels
    for (let idx = 0; idx < data.circles.length; idx += 1) {
      const circle = data.circles[idx];
      if (!circle.label) continue;
      const fontSize = m.labelSize;
      const width = estimateTextWidth(circle.label, fontSize);
      const height = fontSize * 1.18;
      const descent = fontSize * 0.32;
      const radii = [circle.r + m.circleLabelOffset, circle.r + m.circleLabelOffset * 2.2];
      const cands: LabelCandidate[] = [];

      for (let ri = 0; ri < radii.length; ri += 1) {
        const r = radii[ri];
        const tierCost = ri === 0 ? 0 : 28;
        for (let ai = 0; ai < CIRCLE_LABEL_ANGLES_DEG.length; ai += 1) {
          const rad = (CIRCLE_LABEL_ANGLES_DEG[ai] * Math.PI) / 180;
          const cos = Math.cos(rad);
          const sin = Math.sin(rad);
          const anchor: SvgTextAnchor =
            Math.abs(cos) > 0.35 ? (cos > 0 ? 'start' : 'end') : 'middle';
          const ax = circle.cx + cos * r;
          const ay = circle.cy + sin * r + fontSize * 0.34;
          cands.push(
            buildClampedCandidate(ax, ay, anchor, width, height, descent, bounds, tierCost + ai * 3),
          );
        }
      }

      const chosen = pickBest(cands, { trimEndpoints: false });
      if (chosen) circles.set(idx, chosen);
    }

    return { vertices, angles, segments, circles };
  }, [data, vx, vy, vw, vh, cx, cy, m]);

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
            <circle
              key={`circle-${idx}`}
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

            return (
              <path
                key={`ang-${idx}`}
                d={`M ${fmtSvg(startX)} ${fmtSvg(startY)} A ${fmtSvg(radius)} ${fmtSvg(radius)} 0 0 ${sweepFlag} ${fmtSvg(endX)} ${fmtSvg(endY)}`}
                fill="none"
                stroke="var(--success)"
                strokeWidth={m.angleStrokeWidth}
              />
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
              </g>
            );
          })}

          {/* Vertex dots */}
          {data.points.map((pt) => (
            <circle
              key={`pt-dot-${pt.name}`}
              cx={pt.x}
              cy={pt.y}
              r={m.pointRadius}
              fill="var(--ink)"
              stroke="var(--surface)"
              strokeWidth={m.pointOutlineWidth}
            />
          ))}

          {/* De-overlapped, viewBox-clamped labels (rendered above all primitives) */}
          <g className="md-diagram__labels">
            {data.circles.map((circle, idx) => {
              if (!circle.label) return null;
              const placed = placedLabels.circles.get(idx);
              if (!placed) return null;
              return (
                <SvgMathLabel
                  key={`circle-lbl-${idx}`}
                  text={circle.label}
                  x={fmtSvg(placed.x)}
                  y={fmtSvg(placed.y)}
                  textAnchor={placed.textAnchor}
                  fontSize={m.labelSize}
                  fill="var(--ink-2)"
                  className="md-diagram__label"
                  style={labelStyle}
                  haloWidth={m.labelHaloWidth}
                />
              );
            })}

            {data.angles.map((ang, idx) => {
              if (!ang.label) return null;
              const placed = placedLabels.angles.get(idx);
              if (!placed) return null;
              return (
                <SvgMathLabel
                  key={`ang-lbl-${idx}`}
                  text={ang.label}
                  x={fmtSvg(placed.x)}
                  y={fmtSvg(placed.y)}
                  textAnchor={placed.textAnchor}
                  fontSize={m.labelSize * 0.92}
                  fontWeight={500}
                  fill="var(--success)"
                  className="md-diagram__label"
                  style={labelStyle}
                  haloWidth={m.labelHaloWidth}
                />
              );
            })}

            {data.segments.map((seg, idx) => {
              if (!seg.label) return null;
              const placed = placedLabels.segments.get(idx);
              if (!placed) return null;
              return (
                <SvgMathLabel
                  key={`seg-lbl-${idx}`}
                  text={seg.label}
                  x={fmtSvg(placed.x)}
                  y={fmtSvg(placed.y)}
                  textAnchor={placed.textAnchor}
                  fontSize={m.labelSize * 0.94}
                  fontWeight={500}
                  fill="var(--accent-ink)"
                  className="md-diagram__label"
                  style={labelStyle}
                  haloWidth={m.labelHaloWidth}
                />
              );
            })}

            {data.points.map((pt) => {
              const placed = placedLabels.vertices.get(pt.name);
              if (!placed) return null;
              return (
                <SvgMathLabel
                  key={`pt-lbl-${pt.name}`}
                  text={pt.label || pt.name}
                  x={fmtSvg(placed.x)}
                  y={fmtSvg(placed.y)}
                  textAnchor={placed.textAnchor}
                  fontSize={m.labelSize}
                  fontWeight={600}
                  fill="var(--ink)"
                  className="md-diagram__label"
                  style={labelStyle}
                  haloWidth={m.labelHaloWidth}
                />
              );
            })}
          </g>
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
