import { parseExpression } from '../expression.ts';
import type { ExpressionAst } from '../expression.ts';
import { stripLeadingFunctionAssignment } from '../diagram/shared.ts';
import { parseNumberInput } from './checkVerifier.ts';
import { computeDefaultStep, parseExploreCondition } from './exploreEngine.ts';
import { DEFAULT_GOAL_TOLERANCE, EXPLORE_PALETTE } from './types.ts';
import type {
  ExploreCircleSpec,
  ExploreFnSpec,
  ExploreGoalSpec,
  ExplorePointSpec,
  ExplorePolygonSpec,
  ExplorePolygonVertexSpec,
  ExploreReadoutSpec,
  ExploreSegmentSpec,
  ExploreSliderSpec,
  ExploreVectorSpec,
  InteractiveParseError,
  ParsedExploreBlock,
} from './types.ts';
import {
  FORBIDDEN_CONTROL_RE,
  isRecord,
  parseSourceToObject,
  readOptionalText,
  readRequiredText,
} from './yamlMini.ts';

const NAMED_EXPLORE_COLORS: Record<string, string> = {
  accent: '#1f4fd8',
  blue: '#1f4fd8',
  success: '#2d6a4f',
  green: '#2d6a4f',
  warn: '#8a5300',
  amber: '#8a5300',
  orange: '#8a5300',
  muted: '#46535c',
  gray: '#46535c',
  grey: '#46535c',
  danger: '#b3261e',
  red: '#b3261e',
  teal: '#0f766e',
  ink: '#151b20',
  black: '#151b20',
};

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

function parseOptionalExploreColor(
  raw: unknown,
  fallback: string,
  fieldLabel: string,
): { ok: true; value: string } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: fallback };
  if (typeof raw !== 'string') {
    return { ok: false, error: `Поле ${fieldLabel} должно быть строкой цвета` };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: fallback };
  const named = NAMED_EXPLORE_COLORS[trimmed.toLowerCase()];
  if (named) return { ok: true, value: named };
  if (HEX_COLOR_RE.test(trimmed)) return { ok: true, value: trimmed.toLowerCase() };
  return {
    ok: false,
    error: `Поле ${fieldLabel} содержит недопустимый цвет «${trimmed}» (используйте #rrggbb или имя палитры)`,
  };
}

function parseOptionalBoolean(
  raw: unknown,
  defaultValue: boolean,
  fieldLabel: string,
): { ok: true; value: boolean } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: defaultValue };
  if (typeof raw !== 'boolean') {
    return { ok: false, error: `Поле ${fieldLabel} должно быть boolean` };
  }
  return { ok: true, value: raw };
}

function parseCoordExpression(
  raw: unknown,
  sliderNames: ReadonlySet<string>,
  explicitVars: readonly string[],
  fieldLabel: string,
): { ok: true; expr: string; ast: ExpressionAst } | { ok: false; error: string } {
  const exprRaw =
    typeof raw === 'number'
      ? Number.isFinite(raw)
        ? String(raw)
        : ''
      : typeof raw === 'string'
        ? raw.trim()
        : '';
  if (!exprRaw || exprRaw.length > 300 || FORBIDDEN_CONTROL_RE.test(exprRaw)) {
    return { ok: false, error: `Для поля ${fieldLabel} укажите корректное число или выражение` };
  }
  const parsed = parseExpression(exprRaw, { variables: explicitVars });
  if (!parsed.ok) {
    return { ok: false, error: `Ошибка в выражении ${fieldLabel}: ${parsed.error}` };
  }
  const badVars = parsed.variables.filter((v) => !sliderNames.has(v));
  if (badVars.length > 0) {
    return {
      ok: false,
      error: `Выражение ${fieldLabel} ссылается на неизвестный параметр: ${badVars.join(', ')}`,
    };
  }
  return { ok: true, expr: exprRaw, ast: parsed.ast };
}

function parseTupleRange(
  raw: unknown,
  field: string,
): { ok: true; value: [number, number] | undefined } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  if (!Array.isArray(raw) || raw.length !== 2) {
    return { ok: false, error: `Поле «${field}» должно быть массивом из двух чисел [min, max]` };
  }
  const min = parseNumberInput(raw[0]);
  const max = parseNumberInput(raw[1]);
  if (min === null || max === null || min >= max) {
    return { ok: false, error: `В поле «${field}» должно выполняться min < max` };
  }
  if (Math.abs(min) > 1e6 || Math.abs(max) > 1e6 || max - min > 1e6) {
    return { ok: false, error: `Диапазон «${field}» выходит за допустимые пределы` };
  }
  return { ok: true, value: [min, max] };
}

export function parseExploreSliders(
  rawSliders: unknown,
  options: { forbidX?: boolean } = {},
):
  | { ok: true; sliders: ExploreSliderSpec[]; sliderNames: Set<string> }
  | { ok: false; error: string } {
  if (!Array.isArray(rawSliders) || rawSliders.length < 1 || rawSliders.length > 6) {
    return {
      ok: false,
      error: 'Поле «sliders» должно содержать от 1 до 6 параметров',
    };
  }

  const sliders: ExploreSliderSpec[] = [];
  const sliderNames = new Set<string>();

  for (let i = 0; i < rawSliders.length; i += 1) {
    const s = rawSliders[i];
    if (!isRecord(s)) {
      return { ok: false, error: `Параметр sliders[${i}] должен быть объектом` };
    }
    const nameRaw = typeof s.name === 'string' ? s.name.trim() : '';
    if (!/^[a-zA-Z]$/.test(nameRaw)) {
      return {
        ok: false,
        error: `Имя параметра sliders[${i}].name должно быть одной латинской буквой (например a, b, k)`,
      };
    }
    if (options.forbidX && nameRaw === 'x') {
      return {
        ok: false,
        error: 'Имя параметра «x» занято осью графика; выберите другую букву',
      };
    }
    if (sliderNames.has(nameRaw)) {
      return {
        ok: false,
        error: `Повторяющееся имя параметра «${nameRaw}»`,
      };
    }
    sliderNames.add(nameRaw);

    const min = parseNumberInput(s.min);
    const max = parseNumberInput(s.max);
    const def = parseNumberInput(s.default);
    if (min === null || max === null || min >= max) {
      return {
        ok: false,
        error: `Для параметра «${nameRaw}» укажите числа min < max`,
      };
    }
    if (def === null || def < min || def > max) {
      return {
        ok: false,
        error: `Для параметра «${nameRaw}» значение default должно лежать между min и max`,
      };
    }

    let step: number;
    if (s.step !== undefined && s.step !== null) {
      const parsedStep = parseNumberInput(s.step);
      if (parsedStep === null || parsedStep <= 0 || parsedStep > max - min) {
        return {
          ok: false,
          error: `Для параметра «${nameRaw}» укажите положительный шаг step <= max - min`,
        };
      }
      step = parsedStep;
    } else {
      step = computeDefaultStep(min, max);
    }

    const labelRes = readOptionalText(s, 'label', 120, `sliders[${i}].label`);
    if (!labelRes.ok) return { ok: false, error: labelRes.error };

    const unitRes = readOptionalText(s, 'unit', 24, `sliders[${i}].unit`);
    if (!unitRes.ok) return { ok: false, error: unitRes.error };

    sliders.push({
      name: nameRaw,
      label: labelRes.value ?? `$${nameRaw}$`,
      min,
      max,
      step,
      default: def,
      ...(unitRes.value ? { unit: unitRes.value } : {}),
    });
  }

  return { ok: true, sliders, sliderNames };
}

export function parseExploreReadouts(
  rawReadouts: unknown,
  sliderNames: ReadonlySet<string>,
): { ok: true; readouts: ExploreReadoutSpec[] } | { ok: false; error: string } {
  const readouts: ExploreReadoutSpec[] = [];
  if (rawReadouts === undefined || rawReadouts === null) {
    return { ok: true, readouts };
  }
  if (!Array.isArray(rawReadouts) || rawReadouts.length > 8) {
    return { ok: false, error: 'Поле «readouts» должно быть массивом до 8 индикаторов' };
  }
  const explicitVars = Array.from(sliderNames);
  for (let i = 0; i < rawReadouts.length; i += 1) {
    const r = rawReadouts[i];
    if (!isRecord(r)) {
      return { ok: false, error: `Элемент readouts[${i}] должен быть объектом` };
    }
    const lbl = readRequiredText(r, 'label', 120, `readouts[${i}].label`);
    if (!lbl.ok) return { ok: false, error: lbl.error };
    const exprRes = readRequiredText(r, 'expr', 300, `readouts[${i}].expr`);
    if (!exprRes.ok) return { ok: false, error: exprRes.error };
    const parsed = parseExpression(exprRes.value, { variables: explicitVars });
    if (!parsed.ok) {
      return { ok: false, error: `Ошибка в формуле readouts[${i}]: ${parsed.error}` };
    }
    const bad = parsed.variables.filter((v) => !sliderNames.has(v));
    if (bad.length > 0) {
      return {
        ok: false,
        error: `Индикатор readouts[${i}] ссылается на неизвестный параметр: ${bad.join(', ')}`,
      };
    }
    const unitRes = readOptionalText(r, 'unit', 24, `readouts[${i}].unit`);
    if (!unitRes.ok) return { ok: false, error: unitRes.error };

    let precision: number | undefined;
    if (r.precision !== undefined && r.precision !== null) {
      if (
        typeof r.precision !== 'number' ||
        !Number.isInteger(r.precision) ||
        r.precision < 0 ||
        r.precision > 6
      ) {
        return {
          ok: false,
          error: `Поле readouts[${i}].precision должно быть целым от 0 до 6`,
        };
      }
      precision = r.precision;
    }

    readouts.push({
      label: lbl.value,
      expr: exprRes.value,
      ast: parsed.ast,
      ...(unitRes.value ? { unit: unitRes.value } : {}),
      ...(precision !== undefined ? { precision } : {}),
    });
  }
  return { ok: true, readouts };
}

export function parseExploreGoalSpec(
  rawGoal: unknown,
  sliderNames: ReadonlySet<string>,
): { ok: true; goal: ExploreGoalSpec | undefined } | { ok: false; error: string } {
  if (rawGoal === undefined || rawGoal === null) {
    return { ok: true, goal: undefined };
  }
  if (!isRecord(rawGoal)) {
    return { ok: false, error: 'Поле «goal» должно быть объектом' };
  }
  const gPrompt = readRequiredText(rawGoal, 'prompt', 600, 'goal.prompt');
  if (!gPrompt.ok) return { ok: false, error: gPrompt.error };

  const gCond = readRequiredText(rawGoal, 'condition', 400, 'goal.condition');
  if (!gCond.ok) return { ok: false, error: gCond.error };

  const gExplain = readOptionalText(rawGoal, 'explain', 1000, 'goal.explain');
  if (!gExplain.ok) return { ok: false, error: gExplain.error };

  let gTol = DEFAULT_GOAL_TOLERANCE;
  if (rawGoal.tolerance !== undefined && rawGoal.tolerance !== null) {
    const parsedTol = parseNumberInput(rawGoal.tolerance);
    if (parsedTol === null || parsedTol <= 0 || parsedTol > 1e3) {
      return { ok: false, error: 'Поле «goal.tolerance» должно быть положительным числом' };
    }
    gTol = parsedTol;
  }

  const parsedCond = parseExploreCondition(gCond.value, sliderNames);
  if (!parsedCond.ok) return { ok: false, error: parsedCond.error };

  return {
    ok: true,
    goal: {
      prompt: gPrompt.value,
      condition: gCond.value,
      clauses: parsedCond.clauses,
      tolerance: gTol,
      ...(gExplain.value ? { explain: gExplain.value } : {}),
    },
  };
}

export function parseExploreBlock(source: string): ParsedExploreBlock | InteractiveParseError {
  const raw = parseSourceToObject(source);
  if (!raw.ok) return { ok: false, kind: 'explore', error: raw.error };

  const titleRes = readOptionalText(raw.data, 'title', 160, 'title');
  if (!titleRes.ok) return { ok: false, kind: 'explore', error: titleRes.error };

  const promptRes = readOptionalText(raw.data, 'prompt', 2000, 'prompt');
  if (!promptRes.ok) return { ok: false, kind: 'explore', error: promptRes.error };

  const xRes = parseTupleRange(raw.data.x, 'x');
  if (!xRes.ok) return { ok: false, kind: 'explore', error: xRes.error };

  const yRes = parseTupleRange(raw.data.y, 'y');
  if (!yRes.ok) return { ok: false, kind: 'explore', error: yRes.error };

  const rawFns = raw.data.fns;
  if (rawFns !== undefined && (!Array.isArray(rawFns) || rawFns.length > 6)) {
    return { ok: false, kind: 'explore', error: 'Поле «fns» должно быть массивом до 6 функций' };
  }
  const hasFns = Array.isArray(rawFns) && rawFns.length > 0;

  const slidersRes = parseExploreSliders(raw.data.sliders, { forbidX: hasFns });
  if (!slidersRes.ok) return { ok: false, kind: 'explore', error: slidersRes.error };
  const { sliders, sliderNames } = slidersRes;
  const explicitVars = Array.from(sliderNames);
  const fnExplicitVars = hasFns ? ['x', ...explicitVars] : explicitVars;

  const fns: ExploreFnSpec[] = [];
  if (Array.isArray(rawFns)) {
    for (let i = 0; i < rawFns.length; i += 1) {
      const entry = rawFns[i];
      let fnRaw = '';
      let label: string | undefined;
      let dashed = false;
      if (typeof entry === 'string') {
        if (FORBIDDEN_CONTROL_RE.test(entry)) {
          return { ok: false, kind: 'explore', error: `Управляющий символ в fns[${i}]` };
        }
        fnRaw = entry.trim();
      } else if (isRecord(entry)) {
        const fnText = readRequiredText(entry, 'fn', 300, `fns[${i}].fn`);
        if (!fnText.ok) return { ok: false, kind: 'explore', error: fnText.error };
        fnRaw = fnText.value;
        const lblText = readOptionalText(entry, 'label', 120, `fns[${i}].label`);
        if (!lblText.ok) return { ok: false, kind: 'explore', error: lblText.error };
        label = lblText.value;
        const dashedRes = parseOptionalBoolean(entry.dashed, false, `fns[${i}].dashed`);
        if (!dashedRes.ok) return { ok: false, kind: 'explore', error: dashedRes.error };
        dashed = dashedRes.value;
      } else {
        return {
          ok: false,
          kind: 'explore',
          error: `Элемент fns[${i}] должен быть объектом { fn, label? }`,
        };
      }

      const expr = stripLeadingFunctionAssignment(fnRaw);
      const parsed = parseExpression(expr, { variables: fnExplicitVars });
      if (!parsed.ok) {
        return {
          ok: false,
          kind: 'explore',
          error: `Ошибка в функции «${fnRaw}»: ${parsed.error}`,
        };
      }
      const unknownVars = parsed.variables.filter((v) => v !== 'x' && !sliderNames.has(v));
      if (unknownVars.length > 0) {
        return {
          ok: false,
          kind: 'explore',
          error: `Функция «${fnRaw}» использует неизвестные переменные: ${unknownVars.join(', ')}`,
        };
      }
      fns.push({
        fn: expr,
        label: label ?? `y = ${expr}`,
        dashed,
        color: EXPLORE_PALETTE[i % EXPLORE_PALETTE.length],
        ast: parsed.ast,
      });
    }
  }

  const points: ExplorePointSpec[] = [];
  if (raw.data.points !== undefined) {
    if (!Array.isArray(raw.data.points) || raw.data.points.length > 16) {
      return { ok: false, kind: 'explore', error: 'Поле «points» должно быть массивом до 16 точек' };
    }
    for (let i = 0; i < raw.data.points.length; i += 1) {
      const pt = raw.data.points[i];
      if (!isRecord(pt)) {
        return { ok: false, kind: 'explore', error: `Точка points[${i}] должна быть объектом` };
      }
      const px = parseCoordExpression(pt.x, sliderNames, explicitVars, `points[${i}].x`);
      if (!px.ok) return { ok: false, kind: 'explore', error: px.error };
      const py = parseCoordExpression(pt.y, sliderNames, explicitVars, `points[${i}].y`);
      if (!py.ok) return { ok: false, kind: 'explore', error: py.error };
      const lbl = readOptionalText(pt, 'label', 80, `points[${i}].label`);
      if (!lbl.ok) return { ok: false, kind: 'explore', error: lbl.error };
      points.push({
        xExpr: px.expr,
        yExpr: py.expr,
        xAst: px.ast,
        yAst: py.ast,
        ...(lbl.value ? { label: lbl.value } : {}),
      });
    }
  }

  const segments: ExploreSegmentSpec[] = [];
  if (raw.data.segments !== undefined) {
    if (!Array.isArray(raw.data.segments) || raw.data.segments.length > 24) {
      return {
        ok: false,
        kind: 'explore',
        error: 'Поле «segments» должно быть массивом до 24 отрезков',
      };
    }
    for (let i = 0; i < raw.data.segments.length; i += 1) {
      const seg = raw.data.segments[i];
      if (!isRecord(seg)) {
        return { ok: false, kind: 'explore', error: `Отрезок segments[${i}] должен быть объектом` };
      }
      const x1 = parseCoordExpression(seg.x1, sliderNames, explicitVars, `segments[${i}].x1`);
      if (!x1.ok) return { ok: false, kind: 'explore', error: x1.error };
      const y1 = parseCoordExpression(seg.y1, sliderNames, explicitVars, `segments[${i}].y1`);
      if (!y1.ok) return { ok: false, kind: 'explore', error: y1.error };
      const x2 = parseCoordExpression(seg.x2, sliderNames, explicitVars, `segments[${i}].x2`);
      if (!x2.ok) return { ok: false, kind: 'explore', error: x2.error };
      const y2 = parseCoordExpression(seg.y2, sliderNames, explicitVars, `segments[${i}].y2`);
      if (!y2.ok) return { ok: false, kind: 'explore', error: y2.error };

      const lbl = readOptionalText(seg, 'label', 80, `segments[${i}].label`);
      if (!lbl.ok) return { ok: false, kind: 'explore', error: lbl.error };
      const dashedRes = parseOptionalBoolean(seg.dashed, false, `segments[${i}].dashed`);
      if (!dashedRes.ok) return { ok: false, kind: 'explore', error: dashedRes.error };
      const colorRes = parseOptionalExploreColor(
        seg.color,
        EXPLORE_PALETTE[i % EXPLORE_PALETTE.length],
        `segments[${i}].color`,
      );
      if (!colorRes.ok) return { ok: false, kind: 'explore', error: colorRes.error };

      segments.push({
        x1Expr: x1.expr,
        y1Expr: y1.expr,
        x2Expr: x2.expr,
        y2Expr: y2.expr,
        x1Ast: x1.ast,
        y1Ast: y1.ast,
        x2Ast: x2.ast,
        y2Ast: y2.ast,
        ...(lbl.value ? { label: lbl.value } : {}),
        dashed: dashedRes.value,
        color: colorRes.value,
      });
    }
  }

  const vectors: ExploreVectorSpec[] = [];
  if (raw.data.vectors !== undefined) {
    if (!Array.isArray(raw.data.vectors) || raw.data.vectors.length > 16) {
      return {
        ok: false,
        kind: 'explore',
        error: 'Поле «vectors» должно быть массивом до 16 векторов',
      };
    }
    for (let i = 0; i < raw.data.vectors.length; i += 1) {
      const vec = raw.data.vectors[i];
      if (!isRecord(vec)) {
        return { ok: false, kind: 'explore', error: `Вектор vectors[${i}] должен быть объектом` };
      }
      const x1 = parseCoordExpression(vec.x1, sliderNames, explicitVars, `vectors[${i}].x1`);
      if (!x1.ok) return { ok: false, kind: 'explore', error: x1.error };
      const y1 = parseCoordExpression(vec.y1, sliderNames, explicitVars, `vectors[${i}].y1`);
      if (!y1.ok) return { ok: false, kind: 'explore', error: y1.error };
      const x2 = parseCoordExpression(vec.x2, sliderNames, explicitVars, `vectors[${i}].x2`);
      if (!x2.ok) return { ok: false, kind: 'explore', error: x2.error };
      const y2 = parseCoordExpression(vec.y2, sliderNames, explicitVars, `vectors[${i}].y2`);
      if (!y2.ok) return { ok: false, kind: 'explore', error: y2.error };

      const lbl = readOptionalText(vec, 'label', 80, `vectors[${i}].label`);
      if (!lbl.ok) return { ok: false, kind: 'explore', error: lbl.error };
      const colorRes = parseOptionalExploreColor(
        vec.color,
        EXPLORE_PALETTE[i % EXPLORE_PALETTE.length],
        `vectors[${i}].color`,
      );
      if (!colorRes.ok) return { ok: false, kind: 'explore', error: colorRes.error };

      vectors.push({
        x1Expr: x1.expr,
        y1Expr: y1.expr,
        x2Expr: x2.expr,
        y2Expr: y2.expr,
        x1Ast: x1.ast,
        y1Ast: y1.ast,
        x2Ast: x2.ast,
        y2Ast: y2.ast,
        ...(lbl.value ? { label: lbl.value } : {}),
        color: colorRes.value,
      });
    }
  }

  const circles: ExploreCircleSpec[] = [];
  if (raw.data.circles !== undefined) {
    if (!Array.isArray(raw.data.circles) || raw.data.circles.length > 12) {
      return {
        ok: false,
        kind: 'explore',
        error: 'Поле «circles» должно быть массивом до 12 окружностей',
      };
    }
    for (let i = 0; i < raw.data.circles.length; i += 1) {
      const c = raw.data.circles[i];
      if (!isRecord(c)) {
        return {
          ok: false,
          kind: 'explore',
          error: `Окружность circles[${i}] должна быть объектом`,
        };
      }
      const cx = parseCoordExpression(c.cx, sliderNames, explicitVars, `circles[${i}].cx`);
      if (!cx.ok) return { ok: false, kind: 'explore', error: cx.error };
      const cy = parseCoordExpression(c.cy, sliderNames, explicitVars, `circles[${i}].cy`);
      if (!cy.ok) return { ok: false, kind: 'explore', error: cy.error };
      const r = parseCoordExpression(c.r, sliderNames, explicitVars, `circles[${i}].r`);
      if (!r.ok) return { ok: false, kind: 'explore', error: r.error };

      const lbl = readOptionalText(c, 'label', 80, `circles[${i}].label`);
      if (!lbl.ok) return { ok: false, kind: 'explore', error: lbl.error };
      const dashedRes = parseOptionalBoolean(c.dashed, false, `circles[${i}].dashed`);
      if (!dashedRes.ok) return { ok: false, kind: 'explore', error: dashedRes.error };
      const fillRes = parseOptionalBoolean(c.fill, false, `circles[${i}].fill`);
      if (!fillRes.ok) return { ok: false, kind: 'explore', error: fillRes.error };
      const colorRes = parseOptionalExploreColor(
        c.color,
        EXPLORE_PALETTE[i % EXPLORE_PALETTE.length],
        `circles[${i}].color`,
      );
      if (!colorRes.ok) return { ok: false, kind: 'explore', error: colorRes.error };

      circles.push({
        cxExpr: cx.expr,
        cyExpr: cy.expr,
        rExpr: r.expr,
        cxAst: cx.ast,
        cyAst: cy.ast,
        rAst: r.ast,
        ...(lbl.value ? { label: lbl.value } : {}),
        dashed: dashedRes.value,
        fill: fillRes.value,
        color: colorRes.value,
      });
    }
  }

  const polygons: ExplorePolygonSpec[] = [];
  if (raw.data.polygons !== undefined) {
    if (!Array.isArray(raw.data.polygons) || raw.data.polygons.length > 12) {
      return {
        ok: false,
        kind: 'explore',
        error: 'Поле «polygons» должно быть массивом до 12 многоугольников',
      };
    }
    for (let i = 0; i < raw.data.polygons.length; i += 1) {
      const p = raw.data.polygons[i];
      if (!isRecord(p)) {
        return {
          ok: false,
          kind: 'explore',
          error: `Многоугольник polygons[${i}] должен быть объектом`,
        };
      }
      if (!Array.isArray(p.vertices) || p.vertices.length < 3 || p.vertices.length > 16) {
        return {
          ok: false,
          kind: 'explore',
          error: `Поле polygons[${i}].vertices должно содержать от 3 до 16 вершин`,
        };
      }
      const vertices: ExplorePolygonVertexSpec[] = [];
      for (let j = 0; j < p.vertices.length; j += 1) {
        const v = p.vertices[j];
        let rawVx: unknown;
        let rawVy: unknown;
        if (Array.isArray(v) && v.length === 2) {
          rawVx = v[0];
          rawVy = v[1];
        } else if (isRecord(v)) {
          rawVx = v.x;
          rawVy = v.y;
        } else {
          return {
            ok: false,
            kind: 'explore',
            error: `Вершина polygons[${i}].vertices[${j}] должна быть объектом { x, y } или массивом [x, y]`,
          };
        }
        const vx = parseCoordExpression(
          rawVx,
          sliderNames,
          explicitVars,
          `polygons[${i}].vertices[${j}].x`,
        );
        if (!vx.ok) return { ok: false, kind: 'explore', error: vx.error };
        const vy = parseCoordExpression(
          rawVy,
          sliderNames,
          explicitVars,
          `polygons[${i}].vertices[${j}].y`,
        );
        if (!vy.ok) return { ok: false, kind: 'explore', error: vy.error };
        vertices.push({
          xExpr: vx.expr,
          yExpr: vy.expr,
          xAst: vx.ast,
          yAst: vy.ast,
        });
      }

      const lbl = readOptionalText(p, 'label', 80, `polygons[${i}].label`);
      if (!lbl.ok) return { ok: false, kind: 'explore', error: lbl.error };
      const dashedRes = parseOptionalBoolean(p.dashed, false, `polygons[${i}].dashed`);
      if (!dashedRes.ok) return { ok: false, kind: 'explore', error: dashedRes.error };
      const fillRes = parseOptionalBoolean(p.fill, false, `polygons[${i}].fill`);
      if (!fillRes.ok) return { ok: false, kind: 'explore', error: fillRes.error };
      const colorRes = parseOptionalExploreColor(
        p.color,
        EXPLORE_PALETTE[i % EXPLORE_PALETTE.length],
        `polygons[${i}].color`,
      );
      if (!colorRes.ok) return { ok: false, kind: 'explore', error: colorRes.error };

      polygons.push({
        vertices,
        ...(lbl.value ? { label: lbl.value } : {}),
        dashed: dashedRes.value,
        fill: fillRes.value,
        color: colorRes.value,
      });
    }
  }

  const readoutsRes = parseExploreReadouts(raw.data.readouts, sliderNames);
  if (!readoutsRes.ok) return { ok: false, kind: 'explore', error: readoutsRes.error };
  const { readouts } = readoutsRes;

  const hasGeom =
    segments.length > 0 || vectors.length > 0 || circles.length > 0 || polygons.length > 0;
  const hasPlot = fns.length > 0 || points.length > 0 || hasGeom;
  if (!hasPlot && readouts.length === 0) {
    return {
      ok: false,
      kind: 'explore',
      error:
        'Укажите хотя бы одну функцию в «fns», геометрический элемент, точку в «points» или индикатор в «readouts»',
    };
  }

  const equalAxisRes = parseOptionalBoolean(
    raw.data.equalAxis,
    hasGeom && fns.length === 0,
    'equalAxis',
  );
  if (!equalAxisRes.ok) return { ok: false, kind: 'explore', error: equalAxisRes.error };

  const goalRes = parseExploreGoalSpec(raw.data.goal, sliderNames);
  if (!goalRes.ok) return { ok: false, kind: 'explore', error: goalRes.error };

  return {
    ok: true,
    kind: 'explore',
    ...(titleRes.value ? { title: titleRes.value } : {}),
    ...(promptRes.value ? { prompt: promptRes.value } : {}),
    xRange: xRes.value ?? [-6, 6],
    yRange: yRes.value ?? [-6, 6],
    hasPlot,
    equalAxis: equalAxisRes.value,
    sliders,
    fns,
    points,
    segments,
    vectors,
    circles,
    polygons,
    readouts,
    ...(goalRes.goal ? { goal: goalRes.goal } : {}),
  };
}
