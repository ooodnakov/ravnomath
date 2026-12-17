import {
  MAX_POINTS,
  computeNiceTicks,
  parseBooleanFlag,
  parseFiniteNumber,
  parseRange,
} from './shared.ts';
import type {
  ChartDatum,
  ChartSubtype,
  DiagramParseError,
  ParsedChartDiagram,
} from './shared.ts';

function parseChartDatum(raw: string): ChartDatum | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let label = '';
  let valStr = '';

  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    const quoteChar = trimmed[0];
    const closeIdx = trimmed.indexOf(quoteChar, 1);
    if (closeIdx === -1) return null;
    label = trimmed.slice(1, closeIdx).trim();
    valStr = trimmed.slice(closeIdx + 1).trim();
    if (valStr.startsWith(',') || valStr.startsWith(';')) {
      valStr = valStr.slice(1).trim();
    }
  } else if (trimmed.includes(';')) {
    const idx = trimmed.lastIndexOf(';');
    label = trimmed.slice(0, idx).trim();
    valStr = trimmed.slice(idx + 1).trim();
  } else if (trimmed.includes(',')) {
    const firstComma = trimmed.indexOf(',');
    const rightFirst = trimmed.slice(firstComma + 1).trim();
    const lastComma = trimmed.lastIndexOf(',');
    // Handle `Янв, 12,5` (label + Russian decimal comma) before falling back to last comma
    if (parseFiniteNumber(rightFirst) !== null) {
      label = trimmed.slice(0, firstComma).trim();
      valStr = rightFirst;
    } else {
      label = trimmed.slice(0, lastComma).trim();
      valStr = trimmed.slice(lastComma + 1).trim();
    }
  } else {
    const ws = /^(.+?)\s+([+\-−–—]?\d+(?:[.,]\d+)?)$/.exec(trimmed);
    if (!ws) return null;
    label = ws[1].trim();
    valStr = ws[2].trim();
  }

  label = label.replace(/^["']|["']$/g, '').trim();
  if (!label || label.length > 60) return null;
  const value = parseFiniteNumber(valStr);
  if (value === null || Math.abs(value) > 1e9) return null;
  return { label, value };
}

function parseChartDataTuples(raw: string): ChartDatum[] | null {
  const items: ChartDatum[] = [];
  let i = 0;
  const n = raw.length;

  while (i < n) {
    while (i < n && /[\s,;]/.test(raw[i])) i += 1;
    if (i >= n) break;
    if (raw[i] !== '(') return null;
    i += 1;

    let inner = '';
    let inQuote: '"' | "'" | null = null;
    let closed = false;
    while (i < n) {
      const ch = raw[i];
      if (inQuote) {
        inner += ch;
        if (ch === inQuote) inQuote = null;
        i += 1;
        continue;
      }
      if (ch === '"' || ch === "'") {
        inQuote = ch;
        inner += ch;
        i += 1;
        continue;
      }
      if (ch === ')') {
        closed = true;
        i += 1;
        break;
      }
      inner += ch;
      i += 1;
    }

    if (!closed || inQuote) return null;
    const datum = parseChartDatum(inner);
    if (!datum) return null;
    items.push(datum);
    if (items.length >= MAX_POINTS) break;
  }

  return items.length > 0 ? items : null;
}

function niceChartStep(span: number): number {
  const rough = span / 5;
  if (!Number.isFinite(rough) || rough <= 0) return 1;
  const mag = Math.pow(10, Math.floor(Math.log10(rough)));
  const norm = rough / mag;
  if (norm <= 1.2) return 1 * mag;
  if (norm <= 2.4) return 2 * mag;
  if (norm <= 5.5) return 5 * mag;
  return 10 * mag;
}

function computeAutoChartYRange(items: ChartDatum[], chartType: ChartSubtype): [number, number] {
  const values = items.map((d) => d.value);
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);

  const clean = (v: number): number => {
    const rounded = Math.round(v * 1e9) / 1e9;
    return Math.abs(rounded) < 1e-9 ? 0 : rounded;
  };

  if (chartType === 'bar') {
    const lo = Math.min(0, minVal);
    const hi = Math.max(0, maxVal);
    if (Math.abs(hi - lo) < 1e-9) return [0, 1];
    const span = hi - lo;
    const step = niceChartStep(span);
    const yMin = lo < 0 ? clean(Math.floor((lo - span * 0.12) / step) * step) : 0;
    const yMax = hi > 0 ? clean(Math.ceil((hi + span * 0.12) / step) * step) : 0;
    return yMin < yMax ? [yMin, yMax] : [yMin, yMin + 1];
  }

  // Line chart
  if (Math.abs(maxVal - minVal) < 1e-9) {
    if (Math.abs(maxVal) < 1e-9) return [0, 1];
    if (maxVal > 0) return [0, clean(Math.ceil(maxVal * 1.25))];
    return [clean(Math.floor(minVal * 1.25)), 0];
  }
  const span = maxVal - minVal;
  const rawLo = minVal >= 0 && minVal <= maxVal * 0.35 ? 0 : minVal - span * 0.12;
  const rawHi = maxVal + span * 0.12;
  const step = niceChartStep(rawHi - rawLo);
  const yMin = rawLo === 0 ? 0 : clean(Math.floor(rawLo / step) * step);
  const yMax = clean(Math.ceil(rawHi / step) * step);
  return yMin < yMax ? [yMin, yMax] : [yMin, yMin + 1];
}

function parseChartFromJson(
  obj: Record<string, unknown>,
): ParsedChartDiagram | DiagramParseError {
  const title = typeof obj.title === 'string' ? obj.title.trim() : '';
  const rawSubtype =
    typeof obj.chart === 'string'
      ? obj.chart.trim().toLowerCase()
      : typeof obj.type === 'string'
        ? obj.type.trim().toLowerCase()
        : 'bar';
  if (rawSubtype !== 'bar' && rawSubtype !== 'line') {
    return { ok: false, kind: 'chart', error: `Некорректный тип диаграммы: «${rawSubtype}» (ожидается bar или line)` };
  }
  const chartType: ChartSubtype = rawSubtype;

  const xLabel =
    typeof obj.xLabel === 'string' && obj.xLabel.trim()
      ? obj.xLabel.trim()
      : typeof obj['x-label'] === 'string' && (obj['x-label'] as string).trim()
        ? (obj['x-label'] as string).trim()
        : undefined;
  const yLabel =
    typeof obj.yLabel === 'string' && obj.yLabel.trim()
      ? obj.yLabel.trim()
      : typeof obj['y-label'] === 'string' && (obj['y-label'] as string).trim()
        ? (obj['y-label'] as string).trim()
        : undefined;

  let explicitYRange: [number, number] | null = null;
  const rawYRange = obj.yRange ?? obj['y-range'] ?? obj.y;
  if (rawYRange !== undefined) {
    if (typeof rawYRange === 'string') {
      const r = parseRange(rawYRange);
      if (!r) return { ok: false, kind: 'chart', error: 'Некорректный диапазон y-range' };
      explicitYRange = r;
    } else if (Array.isArray(rawYRange) && rawYRange.length === 2) {
      const a = Number(rawYRange[0]);
      const b = Number(rawYRange[1]);
      if (!Number.isFinite(a) || !Number.isFinite(b) || a >= b) {
        return { ok: false, kind: 'chart', error: 'Некорректный диапазон y-range' };
      }
      explicitYRange = [a, b];
    } else {
      return { ok: false, kind: 'chart', error: 'Некорректный диапазон y-range' };
    }
  }

  const showValues = Boolean(obj.values ?? obj.showValues);
  const rawItems = Array.isArray(obj.items) ? obj.items : Array.isArray(obj.data) ? obj.data : [];
  const items: ChartDatum[] = [];
  for (const entry of rawItems.slice(0, MAX_POINTS)) {
    if (typeof entry === 'string') {
      const d = parseChartDatum(entry);
      if (!d) return { ok: false, kind: 'chart', error: `Некорректная точка диаграммы: «${entry}»` };
      items.push(d);
    } else if (Array.isArray(entry) && entry.length === 2) {
      const label = String(entry[0] ?? '').trim();
      const value = Number(entry[1]);
      if (!label || !Number.isFinite(value)) {
        return { ok: false, kind: 'chart', error: 'Некорректный элемент данных диаграммы' };
      }
      items.push({ label, value });
    } else if (entry && typeof entry === 'object') {
      const rec = entry as Record<string, unknown>;
      const label = typeof rec.label === 'string' ? rec.label.trim() : '';
      const value = Number(rec.value);
      if (!label || !Number.isFinite(value)) {
        return { ok: false, kind: 'chart', error: 'Некорректный элемент данных диаграммы' };
      }
      items.push({ label, value });
    }
  }

  if (items.length === 0) {
    return { ok: false, kind: 'chart', error: 'Добавьте хотя бы одно значение для диаграммы' };
  }

  const yRange = explicitYRange ?? computeAutoChartYRange(items, chartType);
  return {
    ok: true,
    kind: 'chart',
    chartType,
    title,
    ...(xLabel ? { xLabel } : {}),
    ...(yLabel ? { yLabel } : {}),
    yRange,
    yTicks: computeNiceTicks(yRange[0], yRange[1], 6),
    showValues,
    items,
  };
}

export function parseChartDiagram(source: string): ParsedChartDiagram | DiagramParseError {
  if (typeof source !== 'string' || !source.trim()) {
    return { ok: false, kind: 'chart', error: 'Пустое описание диаграммы' };
  }

  const trimmed = source.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parseChartFromJson(parsed as Record<string, unknown>);
      }
      return { ok: false, kind: 'chart', error: 'Некорректный JSON диаграммы' };
    } catch {
      return { ok: false, kind: 'chart', error: 'Некорректный JSON диаграммы' };
    }
  }

  let title = '';
  let chartType: ChartSubtype = 'bar';
  let xLabel: string | undefined;
  let yLabel: string | undefined;
  let explicitYRange: [number, number] | null = null;
  let showValues = false;
  const items: ChartDatum[] = [];

  const lines = trimmed.replace(/\r\n?/g, '\n').split('\n');
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;

    const colon = line.indexOf(':');
    if (colon === -1) {
      return {
        ok: false,
        kind: 'chart',
        error: `Непонятная строка в диаграмме: «${line.slice(0, 40)}»`,
      };
    }

    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();

    if (key === 'title' || key === 'caption') {
      title = val.replace(/^["']|["']$/g, '').trim();
    } else if (key === 'chart' || key === 'type') {
      const lower = val.toLowerCase();
      if (lower !== 'bar' && lower !== 'line') {
        return {
          ok: false,
          kind: 'chart',
          error: `Некорректный тип диаграммы «${val}» (укажите bar или line)`,
        };
      }
      chartType = lower;
    } else if (key === 'x-label' || key === 'xlabel') {
      xLabel = val.replace(/^["']|["']$/g, '').trim() || undefined;
    } else if (key === 'y-label' || key === 'ylabel') {
      yLabel = val.replace(/^["']|["']$/g, '').trim() || undefined;
    } else if (key === 'y-range' || key === 'yrange' || key === 'y') {
      const r = parseRange(val);
      if (!r) {
        return { ok: false, kind: 'chart', error: `Некорректный диапазон y-range: «${val}»` };
      }
      explicitYRange = r;
    } else if (key === 'values' || key === 'show-values' || key === 'showvalues') {
      const parsedBool = parseBooleanFlag(val);
      if (parsedBool === null) {
        return { ok: false, kind: 'chart', error: `Некорректное значение values: «${val}»` };
      }
      showValues = parsedBool;
    } else if (key === 'bar' || key === 'point' || key === 'pt' || key === 'item') {
      if (items.length >= MAX_POINTS) continue;
      const d = parseChartDatum(val);
      if (!d) {
        return { ok: false, kind: 'chart', error: `Некорректное значение диаграммы: «${val}»` };
      }
      items.push(d);
    } else if (key === 'data') {
      const parsedTuples = parseChartDataTuples(val);
      if (!parsedTuples) {
        return { ok: false, kind: 'chart', error: `Некорректный список data: «${val}»` };
      }
      for (const d of parsedTuples) {
        if (items.length < MAX_POINTS) items.push(d);
      }
    } else {
      return {
        ok: false,
        kind: 'chart',
        error: `Неизвестный параметр диаграммы: «${key}»`,
      };
    }
  }

  if (items.length === 0) {
    return {
      ok: false,
      kind: 'chart',
      error: 'Добавьте хотя бы один столбец (bar:), точку (point:) или список data:',
    };
  }

  const yRange = explicitYRange ?? computeAutoChartYRange(items, chartType);
  return {
    ok: true,
    kind: 'chart',
    chartType,
    title,
    ...(xLabel ? { xLabel } : {}),
    ...(yLabel ? { yLabel } : {}),
    yRange,
    yTicks: computeNiceTicks(yRange[0], yRange[1], 6),
    showValues,
    items,
  };
}
