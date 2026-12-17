import { parseExpression } from '../expression.ts';
import { stripLeadingFunctionAssignment } from '../diagram/shared.ts';
import { parseNumberInput } from './checkVerifier.ts';
import { computeDefaultStep, parseExploreCondition } from './exploreEngine.ts';
import { DEFAULT_GOAL_TOLERANCE, EXPLORE_PALETTE } from './types.ts';
import type {
  ExploreFnSpec,
  ExploreGoalSpec,
  ExplorePointSpec,
  ExploreReadoutSpec,
  ExploreSliderSpec,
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

  const rawSliders = raw.data.sliders;
  if (!Array.isArray(rawSliders) || rawSliders.length < 1 || rawSliders.length > 6) {
    return {
      ok: false,
      kind: 'explore',
      error: 'Поле «sliders» должно содержать от 1 до 6 параметров',
    };
  }

  const rawFns = raw.data.fns;
  if (rawFns !== undefined && (!Array.isArray(rawFns) || rawFns.length > 6)) {
    return { ok: false, kind: 'explore', error: 'Поле «fns» должно быть массивом до 6 функций' };
  }
  const hasFns = Array.isArray(rawFns) && rawFns.length > 0;

  const sliders: ExploreSliderSpec[] = [];
  const sliderNames = new Set<string>();

  for (let i = 0; i < rawSliders.length; i += 1) {
    const s = rawSliders[i];
    if (!isRecord(s)) {
      return { ok: false, kind: 'explore', error: `Параметр sliders[${i}] должен быть объектом` };
    }
    const nameRaw = typeof s.name === 'string' ? s.name.trim() : '';
    if (!/^[a-zA-Z]$/.test(nameRaw)) {
      return {
        ok: false,
        kind: 'explore',
        error: `Имя параметра sliders[${i}].name должно быть одной латинской буквой (например a, b, k)`,
      };
    }
    if (hasFns && nameRaw === 'x') {
      return {
        ok: false,
        kind: 'explore',
        error: 'Имя параметра «x» занято осью графика; выберите другую букву',
      };
    }
    if (sliderNames.has(nameRaw)) {
      return {
        ok: false,
        kind: 'explore',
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
        kind: 'explore',
        error: `Для параметра «${nameRaw}» укажите числа min < max`,
      };
    }
    if (def === null || def < min || def > max) {
      return {
        ok: false,
        kind: 'explore',
        error: `Для параметра «${nameRaw}» значение default должно лежать между min и max`,
      };
    }

    let step: number;
    if (s.step !== undefined && s.step !== null) {
      const parsedStep = parseNumberInput(s.step);
      if (parsedStep === null || parsedStep <= 0 || parsedStep > max - min) {
        return {
          ok: false,
          kind: 'explore',
          error: `Для параметра «${nameRaw}» укажите положительный шаг step <= max - min`,
        };
      }
      step = parsedStep;
    } else {
      step = computeDefaultStep(min, max);
    }

    const labelRes = readOptionalText(s, 'label', 120, `sliders[${i}].label`);
    if (!labelRes.ok) return { ok: false, kind: 'explore', error: labelRes.error };

    const unitRes = readOptionalText(s, 'unit', 24, `sliders[${i}].unit`);
    if (!unitRes.ok) return { ok: false, kind: 'explore', error: unitRes.error };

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
        if (entry.dashed !== undefined && typeof entry.dashed !== 'boolean') {
          return { ok: false, kind: 'explore', error: `Поле fns[${i}].dashed должно быть boolean` };
        }
        dashed = Boolean(entry.dashed);
      } else {
        return { ok: false, kind: 'explore', error: `Элемент fns[${i}] должен быть объектом { fn, label? }` };
      }

      const expr = stripLeadingFunctionAssignment(fnRaw);
      const parsed = parseExpression(expr);
      if (!parsed.ok) {
        return { ok: false, kind: 'explore', error: `Ошибка в функции «${fnRaw}»: ${parsed.error}` };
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
      const xRaw = typeof pt.x === 'number' ? String(pt.x) : typeof pt.x === 'string' ? pt.x.trim() : '';
      const yRaw = typeof pt.y === 'number' ? String(pt.y) : typeof pt.y === 'string' ? pt.y.trim() : '';
      if (!xRaw || !yRaw || FORBIDDEN_CONTROL_RE.test(xRaw) || FORBIDDEN_CONTROL_RE.test(yRaw)) {
        return { ok: false, kind: 'explore', error: `Для точки points[${i}] укажите координаты x и y` };
      }
      const px = parseExpression(xRaw);
      if (!px.ok) {
        return { ok: false, kind: 'explore', error: `Ошибка в координате x точки points[${i}]: ${px.error}` };
      }
      const py = parseExpression(yRaw);
      if (!py.ok) {
        return { ok: false, kind: 'explore', error: `Ошибка в координате y точки points[${i}]: ${py.error}` };
      }
      const badX = px.variables.filter((v) => !sliderNames.has(v));
      const badY = py.variables.filter((v) => !sliderNames.has(v));
      if (badX.length > 0 || badY.length > 0) {
        return {
          ok: false,
          kind: 'explore',
          error: `Точка points[${i}] ссылается на неизвестный параметр: ${[...badX, ...badY].join(', ')}`,
        };
      }
      const lbl = readOptionalText(pt, 'label', 80, `points[${i}].label`);
      if (!lbl.ok) return { ok: false, kind: 'explore', error: lbl.error };
      points.push({
        xExpr: xRaw,
        yExpr: yRaw,
        xAst: px.ast,
        yAst: py.ast,
        ...(lbl.value ? { label: lbl.value } : {}),
      });
    }
  }

  const readouts: ExploreReadoutSpec[] = [];
  if (raw.data.readouts !== undefined) {
    if (!Array.isArray(raw.data.readouts) || raw.data.readouts.length > 8) {
      return { ok: false, kind: 'explore', error: 'Поле «readouts» должно быть массивом до 8 индикаторов' };
    }
    for (let i = 0; i < raw.data.readouts.length; i += 1) {
      const r = raw.data.readouts[i];
      if (!isRecord(r)) {
        return { ok: false, kind: 'explore', error: `Элемент readouts[${i}] должен быть объектом` };
      }
      const lbl = readRequiredText(r, 'label', 120, `readouts[${i}].label`);
      if (!lbl.ok) return { ok: false, kind: 'explore', error: lbl.error };
      const exprRes = readRequiredText(r, 'expr', 300, `readouts[${i}].expr`);
      if (!exprRes.ok) return { ok: false, kind: 'explore', error: exprRes.error };
      const parsed = parseExpression(exprRes.value);
      if (!parsed.ok) {
        return { ok: false, kind: 'explore', error: `Ошибка в формуле readouts[${i}]: ${parsed.error}` };
      }
      const bad = parsed.variables.filter((v) => !sliderNames.has(v));
      if (bad.length > 0) {
        return {
          ok: false,
          kind: 'explore',
          error: `Индикатор readouts[${i}] ссылается на неизвестный параметр: ${bad.join(', ')}`,
        };
      }
      const unitRes = readOptionalText(r, 'unit', 24, `readouts[${i}].unit`);
      if (!unitRes.ok) return { ok: false, kind: 'explore', error: unitRes.error };

      let precision: number | undefined;
      if (r.precision !== undefined && r.precision !== null) {
        if (typeof r.precision !== 'number' || !Number.isInteger(r.precision) || r.precision < 0 || r.precision > 6) {
          return { ok: false, kind: 'explore', error: `Поле readouts[${i}].precision должно быть целым от 0 до 6` };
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
  }

  const hasPlot = fns.length > 0 || points.length > 0;
  if (!hasPlot && readouts.length === 0) {
    return {
      ok: false,
      kind: 'explore',
      error: 'Укажите хотя бы одну функцию в «fns», точку в «points» или индикатор в «readouts»',
    };
  }

  let goal: ExploreGoalSpec | undefined;
  if (raw.data.goal !== undefined && raw.data.goal !== null) {
    if (!isRecord(raw.data.goal)) {
      return { ok: false, kind: 'explore', error: 'Поле «goal» должно быть объектом' };
    }
    const gPrompt = readRequiredText(raw.data.goal, 'prompt', 600, 'goal.prompt');
    if (!gPrompt.ok) return { ok: false, kind: 'explore', error: gPrompt.error };

    const gCond = readRequiredText(raw.data.goal, 'condition', 400, 'goal.condition');
    if (!gCond.ok) return { ok: false, kind: 'explore', error: gCond.error };

    const gExplain = readOptionalText(raw.data.goal, 'explain', 1000, 'goal.explain');
    if (!gExplain.ok) return { ok: false, kind: 'explore', error: gExplain.error };

    let gTol = DEFAULT_GOAL_TOLERANCE;
    if (raw.data.goal.tolerance !== undefined && raw.data.goal.tolerance !== null) {
      const parsedTol = parseNumberInput(raw.data.goal.tolerance);
      if (parsedTol === null || parsedTol <= 0 || parsedTol > 1e3) {
        return { ok: false, kind: 'explore', error: 'Поле «goal.tolerance» должно быть положительным числом' };
      }
      gTol = parsedTol;
    }

    const parsedCond = parseExploreCondition(gCond.value, sliderNames);
    if (!parsedCond.ok) return { ok: false, kind: 'explore', error: parsedCond.error };

    goal = {
      prompt: gPrompt.value,
      condition: gCond.value,
      clauses: parsedCond.clauses,
      tolerance: gTol,
      ...(gExplain.value ? { explain: gExplain.value } : {}),
    };
  }

  return {
    ok: true,
    kind: 'explore',
    ...(titleRes.value ? { title: titleRes.value } : {}),
    ...(promptRes.value ? { prompt: promptRes.value } : {}),
    xRange: xRes.value ?? [-6, 6],
    yRange: yRes.value ?? [-6, 6],
    hasPlot,
    sliders,
    fns,
    points,
    readouts,
    ...(goal ? { goal } : {}),
  };
}
