import {
  MAX_POINTS,
  MAX_PRIMITIVES,
  parseFiniteNumber,
  stripQuoted,
} from './shared.ts';
import type {
  DiagramParseError,
  GeometryAngle,
  GeometryCircle,
  GeometryPoint,
  GeometryPolygon,
  GeometryRightAngle,
  GeometryScaleMetrics,
  GeometrySegment,
  ParsedGeometryDiagram,
} from './shared.ts';

function autoFitGeometryViewBox(
  points: GeometryPoint[],
  circles: GeometryCircle[],
  gridStep?: number,
): [number, number, number, number] {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }

  for (const c of circles) {
    if (c.cx - c.r < minX) minX = c.cx - c.r;
    if (c.cy - c.r < minY) minY = c.cy - c.r;
    if (c.cx + c.r > maxX) maxX = c.cx + c.r;
    if (c.cy + c.r > maxY) maxY = c.cy + c.r;
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
    return [0, 0, 260, 180];
  }

  const rawW = maxX - minX;
  const rawH = maxY - minY;
  const maxSpan = Math.max(rawW, rawH);

  // Snap outward to whole grid cells when grid paper is enabled at a reasonable density
  if (
    gridStep !== undefined &&
    gridStep > 0 &&
    maxSpan / gridStep <= 60 &&
    gridStep <= Math.max(maxSpan * 2, 1)
  ) {
    const cleanGrid = (n: number): number => {
      const rounded = Math.round(n * 1e9) / 1e9;
      return Math.abs(rounded) < 1e-9 ? 0 : rounded;
    };
    const gx0 = cleanGrid((Math.floor(minX / gridStep + 1e-9) - 1) * gridStep);
    const gy0 = cleanGrid((Math.floor(minY / gridStep + 1e-9) - 1) * gridStep);
    const gx1 = cleanGrid((Math.ceil(maxX / gridStep - 1e-9) + 1) * gridStep);
    const gy1 = cleanGrid((Math.ceil(maxY / gridStep - 1e-9) + 1) * gridStep);
    return [gx0, gy0, cleanGrid(gx1 - gx0), cleanGrid(gy1 - gy0)];
  }

  // Degenerate single point (or coincident points with no circles)
  if (maxSpan < 1e-6) {
    return [minX - 1, minY - 1, 2, 2];
  }

  const pad = maxSpan * 0.18;
  const step = Math.pow(10, Math.floor(Math.log10(maxSpan)) - 4);
  const clean = (n: number): number => {
    const rounded = Math.round(n / step) * step;
    return Math.abs(rounded) < step * 0.5 ? 0 : Number(rounded.toPrecision(12));
  };

  return [
    clean(minX - pad),
    clean(minY - pad),
    clean(rawW + pad * 2),
    clean(rawH + pad * 2),
  ];
}

function parseGridValue(raw: string): { ok: true; grid: number | undefined } | { ok: false } {
  const lower = raw.trim().toLowerCase();
  if (lower === 'true' || lower === 'on' || lower === 'yes') {
    return { ok: true, grid: 1 };
  }
  if (lower === 'false' || lower === 'off' || lower === 'no' || lower === 'none') {
    return { ok: true, grid: undefined };
  }
  const n = parseFiniteNumber(raw);
  if (n === null || n <= 0 || n > 1e6) {
    return { ok: false };
  }
  return { ok: true, grid: n };
}

function parseSegmentTicks(raw: unknown): 1 | 2 | 3 | null {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim()) : Number.NaN;
  if (n === 1 || n === 2 || n === 3) return n;
  return null;
}

function parseGeometryFromJson(
  obj: Record<string, unknown>,
): ParsedGeometryDiagram | DiagramParseError {
  const title = typeof obj.title === 'string' ? obj.title.trim() : '';
  let explicitView: [number, number, number, number] | null = null;
  if (Array.isArray(obj.view) && obj.view.length === 4) {
    const nums = obj.view.map(Number);
    if (nums.every(Number.isFinite) && nums[2] > 0 && nums[3] > 0) {
      explicitView = [nums[0], nums[1], nums[2], nums[3]];
    }
  }

  let grid: number | undefined;
  if (obj.grid !== undefined && obj.grid !== null && obj.grid !== false) {
    if (obj.grid === true) {
      grid = 1;
    } else if (typeof obj.grid === 'number' && Number.isFinite(obj.grid) && obj.grid > 0 && obj.grid <= 1e6) {
      grid = obj.grid;
    } else if (typeof obj.grid === 'string') {
      const parsedGrid = parseGridValue(obj.grid);
      if (!parsedGrid.ok) {
        return { ok: false, kind: 'geometry', error: `Некорректный шаг сетки grid: «${obj.grid}»` };
      }
      grid = parsedGrid.grid;
    } else {
      return { ok: false, kind: 'geometry', error: 'Некорректный параметр сетки grid' };
    }
  }

  const points: GeometryPoint[] = [];
  const pointMap: Record<string, GeometryPoint> = {};
  const rawPoints = Array.isArray(obj.points) ? obj.points : [];
  for (const item of rawPoints.slice(0, MAX_POINTS)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const name = typeof rec.name === 'string' ? rec.name.trim() : '';
    const x = Number(rec.x);
    const y = Number(rec.y);
    if (!name || !Number.isFinite(x) || !Number.isFinite(y)) continue;
    const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : undefined;
    const pt: GeometryPoint = { name, x, y, ...(label ? { label } : {}) };
    points.push(pt);
    pointMap[name] = pt;
  }

  const segments: GeometrySegment[] = [];
  const rawSegments = Array.isArray(obj.segments) ? obj.segments : [];
  for (const item of rawSegments.slice(0, MAX_PRIMITIVES)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const from = typeof rec.from === 'string' ? rec.from.trim() : '';
    const to = typeof rec.to === 'string' ? rec.to.trim() : '';
    if (!pointMap[from] || !pointMap[to]) continue;
    const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : undefined;
    let ticks: 1 | 2 | 3 | undefined;
    if (rec.ticks !== undefined && rec.ticks !== null) {
      const t = parseSegmentTicks(rec.ticks);
      if (t === null) {
        return { ok: false, kind: 'geometry', error: `Некорректное число штрихов ticks: «${String(rec.ticks)}»` };
      }
      ticks = t;
    }
    const dashed = Boolean(rec.dashed);
    const arrow = Boolean(rec.arrow);
    segments.push({
      from,
      to,
      ...(label ? { label } : {}),
      ...(dashed ? { dashed: true } : {}),
      ...(ticks ? { ticks } : {}),
      ...(arrow ? { arrow: true } : {}),
    });
  }

  const polygons: GeometryPolygon[] = [];
  const rawPolygons = Array.isArray(obj.polygons) ? obj.polygons : [];
  for (const item of rawPolygons.slice(0, MAX_PRIMITIVES)) {
    if (Array.isArray(item)) {
      const verts = item
        .filter((v): v is string => typeof v === 'string' && Boolean(pointMap[v.trim()]))
        .map((v) => v.trim());
      if (verts.length >= 3) polygons.push({ vertices: verts });
    } else if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      const verts = Array.isArray(rec.vertices)
        ? rec.vertices
            .filter((v): v is string => typeof v === 'string' && Boolean(pointMap[v.trim()]))
            .map((v) => v.trim())
        : [];
      if (verts.length >= 3) {
        polygons.push({ vertices: verts, ...(rec.fill ? { fill: true } : {}) });
      }
    }
  }

  const circles: GeometryCircle[] = [];
  const rawCircles = Array.isArray(obj.circles) ? obj.circles : [];
  for (const item of rawCircles.slice(0, MAX_PRIMITIVES)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const r = Number(rec.r);
    if (!Number.isFinite(r) || r <= 0) continue;
    const centerName = typeof rec.center === 'string' ? rec.center.trim() : undefined;
    const cx = centerName && pointMap[centerName] ? pointMap[centerName].x : Number(rec.cx);
    const cy = centerName && pointMap[centerName] ? pointMap[centerName].y : Number(rec.cy);
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) continue;
    const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : undefined;
    const dashed = Boolean(rec.dashed);
    circles.push({
      centerName,
      cx,
      cy,
      r,
      ...(label ? { label } : {}),
      ...(dashed ? { dashed: true } : {}),
    });
  }

  const rightAngles: GeometryRightAngle[] = [];
  const rawRights = Array.isArray(obj.rightAngles) ? obj.rightAngles : [];
  for (const item of rawRights.slice(0, MAX_PRIMITIVES)) {
    if (Array.isArray(item) && item.length === 3) {
      const [a, b, c] = item.map((v) => String(v).trim());
      if (pointMap[a] && pointMap[b] && pointMap[c]) rightAngles.push({ a, b, c });
    }
  }

  const angles: GeometryAngle[] = [];
  const rawAngles = Array.isArray(obj.angles) ? obj.angles : [];
  for (const item of rawAngles.slice(0, MAX_PRIMITIVES)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const a = typeof rec.a === 'string' ? rec.a.trim() : '';
    const b = typeof rec.b === 'string' ? rec.b.trim() : '';
    const c = typeof rec.c === 'string' ? rec.c.trim() : '';
    if (!pointMap[a] || !pointMap[b] || !pointMap[c]) continue;
    const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : undefined;
    angles.push({ a, b, c, ...(label ? { label } : {}) });
  }

  if (points.length === 0 && circles.length === 0) {
    return { ok: false, kind: 'geometry', error: 'Добавьте точки или окружность для чертежа' };
  }

  return {
    ok: true,
    kind: 'geometry',
    title,
    viewBox: explicitView ?? autoFitGeometryViewBox(points, circles, grid),
    ...(grid !== undefined ? { grid } : {}),
    points,
    pointMap,
    segments,
    polygons,
    circles,
    rightAngles,
    angles,
  };
}

export function parseGeometryDiagram(source: string): ParsedGeometryDiagram | DiagramParseError {
  if (typeof source !== 'string' || !source.trim()) {
    return { ok: false, kind: 'geometry', error: 'Пустое описание чертежа' };
  }

  const trimmed = source.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parseGeometryFromJson(parsed as Record<string, unknown>);
      }
      return { ok: false, kind: 'geometry', error: 'Некорректный JSON чертежа' };
    } catch {
      return { ok: false, kind: 'geometry', error: 'Некорректный JSON чертежа' };
    }
  }

  let title = '';
  let explicitView: [number, number, number, number] | null = null;
  let grid: number | undefined;
  const points: GeometryPoint[] = [];
  const pointMap: Record<string, GeometryPoint> = {};
  const segments: GeometrySegment[] = [];
  const polygons: GeometryPolygon[] = [];
  const circles: GeometryCircle[] = [];
  const pendingCircles: Array<{ centerName: string; r: number; label?: string; dashed?: boolean }> = [];
  const rightAngles: GeometryRightAngle[] = [];
  const angles: GeometryAngle[] = [];

  const lines = trimmed.replace(/\r\n?/g, '\n').split('\n');
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;

    const colon = line.indexOf(':');
    if (colon === -1) {
      return {
        ok: false,
        kind: 'geometry',
        error: `Непонятная строка в чертеже: «${line.slice(0, 40)}»`,
      };
    }

    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();

    if (key === 'title' || key === 'caption') {
      title = val.replace(/^["']|["']$/g, '').trim();
    } else if (key === 'grid') {
      const parsedGrid = parseGridValue(val);
      if (!parsedGrid.ok) {
        return { ok: false, kind: 'geometry', error: `Некорректный шаг сетки grid: «${val}»` };
      }
      grid = parsedGrid.grid;
    } else if (key === 'view' || key === 'viewbox') {
      const parts = val.split(/[\s,]+/).filter(Boolean);
      if (parts.length !== 4) {
        return { ok: false, kind: 'geometry', error: `Некорректная область view: «${val}»` };
      }
      const nums = parts.map(parseFiniteNumber);
      if (nums.some((n) => n === null) || (nums[2] as number) <= 0 || (nums[3] as number) <= 0) {
        return { ok: false, kind: 'geometry', error: `Некорректная область view: «${val}»` };
      }
      explicitView = [
        nums[0] as number,
        nums[1] as number,
        nums[2] as number,
        nums[3] as number,
      ];
    } else if (key === 'point' || key === 'pt') {
      if (points.length >= MAX_POINTS) continue;
      const { rest, quote } = stripQuoted(val);
      const cleaned = rest.replace(/[(),]/g, ' ');
      const parts = cleaned.split(/\s+/).filter(Boolean);
      if (parts.length < 3) {
        return { ok: false, kind: 'geometry', error: `Укажите имя и координаты точки: «${val}»` };
      }
      const name = parts[0];
      const x = parseFiniteNumber(parts[1]);
      const y = parseFiniteNumber(parts[2]);
      if (x === null || y === null) {
        return { ok: false, kind: 'geometry', error: `Некорректные координаты точки ${name}` };
      }
      const pt: GeometryPoint = { name, x, y, ...(quote ? { label: quote } : {}) };
      if (!pointMap[name]) points.push(pt);
      else {
        const idx = points.findIndex((p) => p.name === name);
        if (idx >= 0) points[idx] = pt;
      }
      pointMap[name] = pt;
    } else if (key === 'segment' || key === 'seg' || key === 'dashed' || key === 'vector') {
      if (segments.length >= MAX_PRIMITIVES) continue;
      const { rest, quote } = stripQuoted(val);
      const parts = rest.split(/\s+/).filter(Boolean);
      if (parts.length < 2) {
        return { ok: false, kind: 'geometry', error: `Укажите две вершины отрезка: «${val}»` };
      }
      const [from, to] = parts;
      let dashed = key === 'dashed';
      let arrow = key === 'vector';
      let ticks: 1 | 2 | 3 | undefined;

      for (const rawMod of parts.slice(2)) {
        const mod = rawMod.toLowerCase();
        if (mod === 'dashed') {
          dashed = true;
        } else if (mod === 'arrow') {
          arrow = true;
        } else if (mod.startsWith('ticks=') || mod.startsWith('tick=')) {
          const valPart = mod.slice(mod.indexOf('=') + 1);
          const parsedTicks = parseSegmentTicks(valPart);
          if (parsedTicks === null) {
            return {
              ok: false,
              kind: 'geometry',
              error: `Некорректный модификатор отрезка «${rawMod}» (допустимо ticks=1, ticks=2 или ticks=3)`,
            };
          }
          ticks = parsedTicks;
        } else {
          return {
            ok: false,
            kind: 'geometry',
            error: `Неизвестный модификатор отрезка: «${rawMod}»`,
          };
        }
      }

      segments.push({
        from,
        to,
        ...(quote ? { label: quote } : {}),
        ...(dashed ? { dashed: true } : {}),
        ...(ticks ? { ticks } : {}),
        ...(arrow ? { arrow: true } : {}),
      });
    } else if (key === 'polygon' || key === 'poly') {
      if (polygons.length >= MAX_PRIMITIVES) continue;
      const rawTokens = val.split(/[\s,]+/).filter(Boolean);
      let fill = false;
      const verts: string[] = [];
      for (const tok of rawTokens) {
        if (tok.toLowerCase() === 'fill') {
          fill = true;
        } else {
          verts.push(tok);
        }
      }
      if (verts.length < 3) {
        return { ok: false, kind: 'geometry', error: `Для многоугольника нужно минимум 3 точки` };
      }
      polygons.push({ vertices: verts, ...(fill ? { fill: true } : {}) });
    } else if (key === 'circle') {
      if (circles.length + pendingCircles.length >= MAX_PRIMITIVES) continue;
      const { rest, quote } = stripQuoted(val);
      const rawParts = rest.replace(/[(),]/g, ' ').split(/\s+/).filter(Boolean);
      let dashed = false;
      const parts: string[] = [];
      for (const tok of rawParts) {
        if (tok.toLowerCase() === 'dashed') {
          dashed = true;
        } else {
          parts.push(tok);
        }
      }
      if (parts.length === 2) {
        const centerName = parts[0];
        const r = parseFiniteNumber(parts[1]);
        if (!centerName || r === null || r <= 0) {
          return { ok: false, kind: 'geometry', error: `Некорректная окружность: «${val}»` };
        }
        pendingCircles.push({
          centerName,
          r,
          ...(quote ? { label: quote } : {}),
          ...(dashed ? { dashed: true } : {}),
        });
      } else if (parts.length === 3) {
        const cx = parseFiniteNumber(parts[0]);
        const cy = parseFiniteNumber(parts[1]);
        const r = parseFiniteNumber(parts[2]);
        if (cx === null || cy === null || r === null || r <= 0) {
          return { ok: false, kind: 'geometry', error: `Некорректная окружность: «${val}»` };
        }
        circles.push({
          cx,
          cy,
          r,
          ...(quote ? { label: quote } : {}),
          ...(dashed ? { dashed: true } : {}),
        });
      } else {
        return { ok: false, kind: 'geometry', error: `Некорректная окружность: «${val}»` };
      }
    } else if (key === 'right-angle' || key === 'right_angle' || key === 'rightangle') {
      if (rightAngles.length >= MAX_PRIMITIVES) continue;
      const parts = val.split(/[\s,]+/).filter(Boolean);
      if (parts.length !== 3) {
        return { ok: false, kind: 'geometry', error: `Укажите 3 точки для прямого угла: «${val}»` };
      }
      rightAngles.push({ a: parts[0], b: parts[1], c: parts[2] });
    } else if (key === 'angle') {
      if (angles.length >= MAX_PRIMITIVES) continue;
      const { rest, quote } = stripQuoted(val);
      const parts = rest.split(/[\s,]+/).filter(Boolean);
      if (parts.length !== 3) {
        return { ok: false, kind: 'geometry', error: `Укажите 3 точки для угла: «${val}»` };
      }
      angles.push({ a: parts[0], b: parts[1], c: parts[2], ...(quote ? { label: quote } : {}) });
    } else {
      return {
        ok: false,
        kind: 'geometry',
        error: `Неизвестный параметр чертежа: «${key}»`,
      };
    }
  }

  // Resolve named-center circles after all points have been read
  for (const pending of pendingCircles) {
    const center = pointMap[pending.centerName];
    if (!center) {
      return {
        ok: false,
        kind: 'geometry',
        error: `Не найдена точка центра окружности «${pending.centerName}»`,
      };
    }
    circles.push({
      centerName: pending.centerName,
      cx: center.x,
      cy: center.y,
      r: pending.r,
      ...(pending.label ? { label: pending.label } : {}),
      ...(pending.dashed ? { dashed: true } : {}),
    });
  }

  // Filter references to ensure all referenced vertices exist
  const validSegments = segments.filter((s) => pointMap[s.from] && pointMap[s.to]);
  const validPolygons = polygons
    .map((poly) => ({
      vertices: poly.vertices.filter((v) => Boolean(pointMap[v])),
      ...(poly.fill ? { fill: true } : {}),
    }))
    .filter((poly) => poly.vertices.length >= 3);
  const validRightAngles = rightAngles.filter(
    (ra) => pointMap[ra.a] && pointMap[ra.b] && pointMap[ra.c],
  );
  const validAngles = angles.filter(
    (ang) => pointMap[ang.a] && pointMap[ang.b] && pointMap[ang.c],
  );

  if (points.length === 0 && circles.length === 0) {
    return { ok: false, kind: 'geometry', error: 'Добавьте точки или окружность для чертежа' };
  }

  return {
    ok: true,
    kind: 'geometry',
    title,
    viewBox: explicitView ?? autoFitGeometryViewBox(points, circles, grid),
    ...(grid !== undefined ? { grid } : {}),
    points,
    pointMap,
    segments: validSegments,
    polygons: validPolygons,
    circles,
    rightAngles: validRightAngles,
    angles: validAngles,
  };
}

/**
 * Computes proportional SVG geometry styling metrics from the diagram `viewBox`
 * span so natural-unit figures (e.g. `[0..5]`) and large figures (e.g. `[0..400]`)
 * render with visually identical stroke weights, dots, markers, and label sizes.
 */
export function computeGeometryMetrics(
  viewBox: [number, number, number, number],
): GeometryScaleMetrics {
  const span = Math.max(viewBox[2], viewBox[3], 1e-6);
  const scale = span / 360;
  const strokeWidth = 1.8 * scale;
  return {
    scale,
    strokeWidth,
    rightAngleStrokeWidth: strokeWidth * 0.85,
    angleStrokeWidth: strokeWidth * 0.9,
    pointRadius: 3.4 * scale,
    pointOutlineWidth: 1.5 * scale,
    labelSize: 12.5 * scale,
    labelHaloWidth: 3.2 * scale,
    vertexLabelOffset: 16 * scale,
    segmentLabelOffset: 15 * scale,
    circleLabelOffset: 8 * scale,
    rightAngleSize: 16 * scale,
    angleArcRadius: 28 * scale,
    angleLabelOffset: 15 * scale,
    dashLength: 5 * scale,
    dashGap: 4 * scale,
  };
}
