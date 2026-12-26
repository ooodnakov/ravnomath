import { parseGeometryBlock } from '../../shared/math/geometry.ts';
import { evaluateExpression, parseExpression } from '../../shared/math/expression.ts';
import {
  INTERACTIVE_KINDS,
  getDefaultSliderValues,
  isInteractiveKind,
  parseExploreBlock,
  parseInteractiveBlock,
  renderReactiveTemplate,
  type InteractiveKind,
} from '../../shared/math/interactive.ts';

export { INTERACTIVE_KINDS, isInteractiveKind, type InteractiveKind };

export interface InteractiveValidationResult {
  ok: boolean;
  kind: InteractiveKind;
  errors: string[];
  proseStrings: string[];
}

const CONTROL_CHAR_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/;
const ACCIDENTAL_ESCAPE_RE = /\t(?:ext\{|imes\b|an\b|g\b|heta\b|o\b|riangle\b)|\r(?:ight\b|ho\b)/;
const FRACTION_STR_RE = /^\s*(?:([+-]?\d+)\s+(\d+)\s*\/\s*(\d+)|([+-]?\d+)\s*\/\s*([+-]?\d+)|([+-]?\d+))\s*$/;
const SINGLE_ASCII_LETTER_RE = /^[a-zA-Z]$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function checkStringField(
  value: unknown,
  field: string,
  opts: { required?: boolean; minLen?: number; maxLen: number; collectProse?: string[] },
  errors: string[],
): string | undefined {
  if (value === undefined || value === null) {
    if (opts.required) errors.push(`Отсутствует обязательное поле «${field}».`);
    return undefined;
  }
  if (typeof value !== 'string') {
    errors.push(`Поле «${field}» должно быть строкой.`);
    return undefined;
  }
  if (CONTROL_CHAR_RE.test(value)) {
    errors.push(
      `Поле «${field}» содержит недопустимый управляющий символ (вероятно, не экранирован обратный слэш LaTeX в JSON, например \\frac вместо \\\\frac или \\beta вместо \\\\beta).`,
    );
  } else if (ACCIDENTAL_ESCAPE_RE.test(value)) {
    errors.push(
      `Поле «${field}» содержит символ табуляции/возврата каретки перед командой LaTeX (экранируйте \\\\text, \\\\times, \\\\right двойным слэшем в JSON).`,
    );
  }
  const trimmed = value.trim();
  const minLen = opts.minLen ?? (opts.required ? 1 : 0);
  if (trimmed.length < minLen) {
    errors.push(`Поле «${field}» не должно быть пустым.`);
    return undefined;
  }
  if (trimmed.length > opts.maxLen) {
    errors.push(`Поле «${field}» превышает лимит ${opts.maxLen} символов (${trimmed.length}).`);
  }
  if (opts.collectProse && trimmed) {
    opts.collectProse.push(trimmed);
  }
  return trimmed;
}

function parseDecimalNumber(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'string') {
    const cleaned = raw.trim().replace(/\s+/g, '').replace(',', '.').replace(/[−–—]/g, '-');
    if (!cleaned) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function isValidFractionAnswer(raw: unknown): boolean {
  if (typeof raw === 'number') return Number.isSafeInteger(raw);
  if (typeof raw !== 'string') return false;
  const cleaned = raw.trim().replace(/[−–—]/g, '-');
  const m = FRACTION_STR_RE.exec(cleaned);
  if (!m) return false;
  if (m[3] !== undefined) {
    // Mixed fraction "w a/b"
    const den = Number(m[3]);
    return Number.isSafeInteger(den) && den > 0;
  }
  if (m[5] !== undefined) {
    const den = Number(m[5]);
    return Number.isSafeInteger(den) && den !== 0;
  }
  return true;
}

function validateCheckObject(
  obj: Record<string, unknown>,
  prefix: string,
  errors: string[],
  prose: string[],
  allowTitle: boolean,
): void {
  if (allowTitle) {
    checkStringField(obj.title, `${prefix}title`, { maxLen: 160, collectProse: prose }, errors);
  }
  checkStringField(obj.prompt, `${prefix}prompt`, { required: true, minLen: 1, maxLen: 2000, collectProse: prose }, errors);

  const type = obj.type;
  if (type !== 'choice' && type !== 'number' && type !== 'fraction' && type !== 'expression') {
    errors.push(`Поле «${prefix}type» должно быть одним из: choice, number, fraction, expression.`);
    return;
  }

  if (type === 'choice') {
    if (!Array.isArray(obj.options) || obj.options.length < 2 || obj.options.length > 8) {
      errors.push(`Поле «${prefix}options» для type="choice" должно содержать от 2 до 8 вариантов.`);
    } else {
      const seen = new Set<string>();
      const cleanedOptions: string[] = [];
      for (let i = 0; i < obj.options.length; i += 1) {
        const opt = checkStringField(
          obj.options[i],
          `${prefix}options[${i}]`,
          { required: true, minLen: 1, maxLen: 400, collectProse: prose },
          errors,
        );
        if (opt !== undefined) {
          if (seen.has(opt)) {
            errors.push(`В «${prefix}options» повторяется вариант «${opt.slice(0, 60)}».`);
          }
          seen.add(opt);
          cleanedOptions.push(opt);
        }
      }
      const ans = checkStringField(
        obj.answer,
        `${prefix}answer`,
        { required: true, minLen: 1, maxLen: 400 },
        errors,
      );
      if (ans !== undefined && cleanedOptions.length > 0 && !cleanedOptions.includes(ans)) {
        errors.push(`Поле «${prefix}answer» должно точно совпадать с одним из элементов «${prefix}options».`);
      }
    }
  } else if (type === 'number') {
    if (parseDecimalNumber(obj.answer) === null) {
      errors.push(`Поле «${prefix}answer» для type="number" должно быть конечным числом.`);
    }
    if (obj.tolerance !== undefined) {
      if (typeof obj.tolerance !== 'number' || !Number.isFinite(obj.tolerance) || obj.tolerance <= 0 || obj.tolerance > 1000) {
        errors.push(`Поле «${prefix}tolerance» должно быть числом в диапазоне (0, 1000].`);
      }
    }
  } else if (type === 'fraction') {
    if (!isValidFractionAnswer(obj.answer)) {
      errors.push(`Поле «${prefix}answer» для type="fraction" должно быть целым числом, дробью "a/b" (b != 0) или смешанным числом "w a/b".`);
    }
  } else if (type === 'expression') {
    const ans = checkStringField(obj.answer, `${prefix}answer`, { required: true, minLen: 1, maxLen: 500 }, errors);
    let allowedVars: Set<string> | null = null;
    if (obj.variables !== undefined) {
      if (!Array.isArray(obj.variables) || obj.variables.length > 12) {
        errors.push(`Поле «${prefix}variables» должно быть массивом до 12 имён переменных.`);
      } else {
        allowedVars = new Set<string>();
        for (let i = 0; i < obj.variables.length; i += 1) {
          const v = checkStringField(obj.variables[i], `${prefix}variables[${i}]`, { required: true, maxLen: 16 }, errors);
          if (v) allowedVars.add(v);
        }
      }
    }
    if (ans !== undefined) {
      const parsed = parseExpression(ans);
      if (!parsed.ok) {
        errors.push(`Поле «${prefix}answer» не является корректным выражением: ${parsed.error}`);
      } else if (allowedVars && allowedVars.size > 0) {
        const extra = parsed.variables.filter((v) => !allowedVars!.has(v));
        if (extra.length > 0) {
          errors.push(`Выражение «${prefix}answer» содержит переменные вне variables: ${extra.join(', ')}.`);
        }
      }
    }
  }

  checkStringField(obj.hint, `${prefix}hint`, { maxLen: 1000, collectProse: prose }, errors);
  checkStringField(obj.explain, `${prefix}explain`, { maxLen: 2000, collectProse: prose }, errors);
}

function validateRangeTuple(value: unknown, field: string, errors: string[]): [number, number] | null {
  if (value === undefined) return [-6, 6];
  if (!Array.isArray(value) || value.length !== 2) {
    errors.push(`Поле «${field}» должно быть массивом [min, max].`);
    return null;
  }
  const min = Number(value[0]);
  const max = Number(value[1]);
  if (
    !Number.isFinite(min) ||
    !Number.isFinite(max) ||
    min >= max ||
    Math.abs(min) > 1e6 ||
    Math.abs(max) > 1e6
  ) {
    errors.push(`Некорректный диапазон «${field}»: требуется min < max и |v| <= 1e6.`);
    return null;
  }
  return [min, max];
}

function stripBalancedOuterParens(input: string): string {
  let s = input.trim();
  while (s.startsWith('(') && s.endsWith(')')) {
    let depth = 0;
    let wrapsWhole = true;
    for (let i = 0; i < s.length; i += 1) {
      if (s[i] === '(') depth += 1;
      else if (s[i] === ')') depth -= 1;
      if (depth === 0 && i < s.length - 1) {
        wrapsWhole = false;
        break;
      }
      if (depth < 0) {
        wrapsWhole = false;
        break;
      }
    }
    if (!wrapsWhole || depth !== 0) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}

function validateExploreGoalCondition(
  condition: string,
  sliderNames: ReadonlySet<string>,
  errors: string[],
): void {
  const clauses = condition
    .split(/\s*(?:\|\||\bor\b)\s*/i)
    .flatMap((orPart) => orPart.split(/\s*(?:&&|\band\b)\s*/i))
    .map((s) => s.trim())
    .filter(Boolean);

  if (clauses.length === 0) {
    errors.push('Поле «goal.condition» не содержит проверяемых сравнений.');
    return;
  }

  const cmpTokenRe = /(==|!=|<=|>=|<|>|=)/g;

  for (const clause of clauses) {
    const stripped = stripBalancedOuterParens(clause);
    const parts = stripped.split(cmpTokenRe).map((p) => p.trim()).filter(Boolean);
    if (parts.length < 3 || parts.length % 2 === 0) {
      errors.push(`Некорректное условие в «goal.condition»: «${clause}».`);
      continue;
    }
    for (let i = 0; i < parts.length; i += 2) {
      const exprText = stripBalancedOuterParens(parts[i]);
      const parsed = parseExpression(exprText);
      if (!parsed.ok) {
        errors.push(`Ошибка выражения «${exprText}» в «goal.condition»: ${parsed.error}`);
        continue;
      }
      const unknown = parsed.variables.filter((v) => !sliderNames.has(v));
      if (unknown.length > 0) {
        errors.push(`В «goal.condition» использованы неизвестные параметры: ${unknown.join(', ')}.`);
      }
    }
  }
}

function validateExploreObject(obj: Record<string, unknown>, errors: string[], prose: string[]): void {
  checkStringField(obj.title, 'title', { maxLen: 160, collectProse: prose }, errors);
  checkStringField(obj.prompt, 'prompt', { maxLen: 2000, collectProse: prose }, errors);
  validateRangeTuple(obj.x, 'x', errors);
  validateRangeTuple(obj.y, 'y', errors);

  const sliderNames = new Set<string>();
  const defaultScope: Record<string, number> = {};

  if (!Array.isArray(obj.sliders) || obj.sliders.length < 1 || obj.sliders.length > 6) {
    errors.push('Поле «sliders» должно содержать от 1 до 6 ползунков.');
  } else {
    for (let i = 0; i < obj.sliders.length; i += 1) {
      const item = obj.sliders[i];
      if (!isRecord(item)) {
        errors.push(`Элемент «sliders[${i}]» должен быть объектом.`);
        continue;
      }
      const name = checkStringField(item.name, `sliders[${i}].name`, { required: true, maxLen: 4 }, errors);
      if (name !== undefined) {
        if (!SINGLE_ASCII_LETTER_RE.test(name)) {
          errors.push(`Имя ползунка «sliders[${i}].name» (${name}) должно быть одной латинской буквой [a-zA-Z].`);
        } else if (sliderNames.has(name)) {
          errors.push(`Имя ползунка «${name}» дублируется.`);
        } else {
          sliderNames.add(name);
        }
      }
      checkStringField(item.label, `sliders[${i}].label`, { maxLen: 120, collectProse: prose }, errors);
      checkStringField(item.unit, `sliders[${i}].unit`, { maxLen: 24, collectProse: prose }, errors);

      const min = typeof item.min === 'number' && Number.isFinite(item.min) ? item.min : null;
      const max = typeof item.max === 'number' && Number.isFinite(item.max) ? item.max : null;
      const def = typeof item.default === 'number' && Number.isFinite(item.default) ? item.default : null;

      if (min === null || max === null || min >= max) {
        errors.push(`Ползунок «sliders[${i}]» должен иметь конечные min < max.`);
      }
      if (def === null || (min !== null && def < min) || (max !== null && def > max)) {
        errors.push(`Значение «sliders[${i}].default» должно лежать в [min, max].`);
      } else if (name) {
        defaultScope[name] = def;
      }
      if (item.step !== undefined) {
        if (
          typeof item.step !== 'number' ||
          !Number.isFinite(item.step) ||
          item.step <= 0 ||
          (min !== null && max !== null && item.step > max - min)
        ) {
          errors.push(`Шаг «sliders[${i}].step» должен быть > 0 и <= max - min.`);
        }
      }
    }
  }

  let fnsCount = 0;
  let pointsCount = 0;
  let segmentsCount = 0;
  let vectorsCount = 0;
  let circlesCount = 0;
  let polygonsCount = 0;
  let readoutsCount = 0;

  if (obj.fns !== undefined) {
    if (!Array.isArray(obj.fns) || obj.fns.length > 6) {
      errors.push('Поле «fns» должно быть массивом до 6 функций.');
    } else {
      fnsCount = obj.fns.length;
      if (fnsCount > 0 && sliderNames.has('x')) {
        errors.push('Ползунок не может называться «x», если в «explore» заданы графики «fns».');
      }
      for (let i = 0; i < obj.fns.length; i += 1) {
        const item = obj.fns[i];
        if (!isRecord(item)) {
          errors.push(`Элемент «fns[${i}]» должен быть объектом.`);
          continue;
        }
        const fnExpr = checkStringField(item.fn, `fns[${i}].fn`, { required: true, maxLen: 300 }, errors);
        checkStringField(item.label, `fns[${i}].label`, { maxLen: 120, collectProse: prose }, errors);
        if (item.dashed !== undefined && typeof item.dashed !== 'boolean') {
          errors.push(`Поле «fns[${i}].dashed» должно быть boolean.`);
        }
        if (fnExpr) {
          const parsed = parseExpression(fnExpr);
          if (!parsed.ok) {
            errors.push(`Ошибка в формуле «fns[${i}].fn» (${fnExpr}): ${parsed.error}`);
          } else {
            const unknown = parsed.variables.filter((v) => v !== 'x' && !sliderNames.has(v));
            if (unknown.length > 0) {
              errors.push(`В «fns[${i}].fn» использованы неизвестные переменные: ${unknown.join(', ')}.`);
            }
          }
        }
      }
    }
  }

  if (obj.points !== undefined) {
    if (!Array.isArray(obj.points) || obj.points.length > 16) {
      errors.push('Поле «points» должно быть массивом до 16 точек.');
    } else {
      pointsCount = obj.points.length;
      for (let i = 0; i < obj.points.length; i += 1) {
        const item = obj.points[i];
        if (!isRecord(item)) {
          errors.push(`Элемент «points[${i}]» должен быть объектом.`);
          continue;
        }
        checkStringField(item.label, `points[${i}].label`, { maxLen: 80, collectProse: prose }, errors);
        for (const coord of ['x', 'y'] as const) {
          const val = item[coord];
          if (typeof val === 'number') {
            if (!Number.isFinite(val)) errors.push(`Координата «points[${i}].${coord}» должна быть конечным числом.`);
          } else if (typeof val === 'string' && val.trim()) {
            const parsed = parseExpression(val.trim());
            if (!parsed.ok) {
              errors.push(`Ошибка в «points[${i}].${coord}»: ${parsed.error}`);
            } else {
              const unknown = parsed.variables.filter((v) => !sliderNames.has(v));
              if (unknown.length > 0) {
                errors.push(`В «points[${i}].${coord}» использованы неизвестные параметры: ${unknown.join(', ')}.`);
              }
            }
          } else {
            errors.push(`Координата «points[${i}].${coord}» должна быть числом или выражением.`);
          }
        }
      }
    }
  }

  if (obj.readouts !== undefined) {
    if (!Array.isArray(obj.readouts) || obj.readouts.length > 8) {
      errors.push('Поле «readouts» должно быть массивом до 8 индикаторов.');
    } else {
      readoutsCount = obj.readouts.length;
      for (let i = 0; i < obj.readouts.length; i += 1) {
        const item = obj.readouts[i];
        if (!isRecord(item)) {
          errors.push(`Элемент «readouts[${i}]» должен быть объектом.`);
          continue;
        }
        checkStringField(item.label, `readouts[${i}].label`, { required: true, maxLen: 120, collectProse: prose }, errors);
        checkStringField(item.unit, `readouts[${i}].unit`, { maxLen: 24, collectProse: prose }, errors);
        const expr = checkStringField(item.expr, `readouts[${i}].expr`, { required: true, maxLen: 300 }, errors);
        if (item.precision !== undefined) {
          if (!Number.isInteger(item.precision) || (item.precision as number) < 0 || (item.precision as number) > 6) {
            errors.push(`Поле «readouts[${i}].precision» должно быть целым числом 0..6.`);
          }
        }
        if (expr) {
          const parsed = parseExpression(expr);
          if (!parsed.ok) {
            errors.push(`Ошибка в «readouts[${i}].expr»: ${parsed.error}`);
          } else {
            const unknown = parsed.variables.filter((v) => !sliderNames.has(v));
            if (unknown.length > 0) {
              errors.push(`В «readouts[${i}].expr» использованы неизвестные параметры: ${unknown.join(', ')}.`);
            } else if (Object.keys(defaultScope).length === sliderNames.size) {
              const evalResult = evaluateExpression(parsed.ast, defaultScope);
              if (!Number.isFinite(evalResult)) {
                errors.push(`Выражение «readouts[${i}].expr» даёт нечисловое значение при параметрах по умолчанию.`);
              }
            }
          }
        }
      }
    }
  }

  if (obj.segments !== undefined) {
    if (!Array.isArray(obj.segments) || obj.segments.length > 24) {
      errors.push('Поле «segments» должно быть массивом до 24 отрезков.');
    } else {
      segmentsCount = obj.segments.length;
      for (let i = 0; i < obj.segments.length; i += 1) {
        const item = obj.segments[i];
        if (isRecord(item)) {
          checkStringField(item.label, `segments[${i}].label`, { maxLen: 80, collectProse: prose }, errors);
        }
      }
    }
  }

  if (obj.vectors !== undefined) {
    if (!Array.isArray(obj.vectors) || obj.vectors.length > 16) {
      errors.push('Поле «vectors» должно быть массивом до 16 векторов.');
    } else {
      vectorsCount = obj.vectors.length;
      for (let i = 0; i < obj.vectors.length; i += 1) {
        const item = obj.vectors[i];
        if (isRecord(item)) {
          checkStringField(item.label, `vectors[${i}].label`, { maxLen: 80, collectProse: prose }, errors);
        }
      }
    }
  }

  if (obj.circles !== undefined) {
    if (!Array.isArray(obj.circles) || obj.circles.length > 12) {
      errors.push('Поле «circles» должно быть массивом до 12 окружностей.');
    } else {
      circlesCount = obj.circles.length;
      for (let i = 0; i < obj.circles.length; i += 1) {
        const item = obj.circles[i];
        if (isRecord(item)) {
          checkStringField(item.label, `circles[${i}].label`, { maxLen: 80, collectProse: prose }, errors);
        }
      }
    }
  }

  if (obj.polygons !== undefined) {
    if (!Array.isArray(obj.polygons) || obj.polygons.length > 12) {
      errors.push('Поле «polygons» должно быть массивом до 12 многоугольников.');
    } else {
      polygonsCount = obj.polygons.length;
      for (let i = 0; i < obj.polygons.length; i += 1) {
        const item = obj.polygons[i];
        if (isRecord(item)) {
          checkStringField(item.label, `polygons[${i}].label`, { maxLen: 80, collectProse: prose }, errors);
        }
      }
    }
  }

  if (obj.equalAxis !== undefined && typeof obj.equalAxis !== 'boolean') {
    errors.push('Поле «equalAxis» должно быть boolean.');
  }

  const geomCount = segmentsCount + vectorsCount + circlesCount + polygonsCount;
  if (fnsCount === 0 && pointsCount === 0 && geomCount === 0 && readoutsCount === 0) {
    errors.push('Блок «explore» должен содержать хотя бы одно непустое поле: fns, points, segments, vectors, circles, polygons или readouts.');
  }

  if (obj.goal !== undefined) {
    if (!isRecord(obj.goal)) {
      errors.push('Поле «goal» должно быть объектом.');
    } else {
      checkStringField(obj.goal.prompt, 'goal.prompt', { required: true, maxLen: 600, collectProse: prose }, errors);
      const condition = checkStringField(obj.goal.condition, 'goal.condition', { required: true, maxLen: 400 }, errors);
      checkStringField(obj.goal.explain, 'goal.explain', { maxLen: 1000, collectProse: prose }, errors);
      if (obj.goal.tolerance !== undefined) {
        if (typeof obj.goal.tolerance !== 'number' || !Number.isFinite(obj.goal.tolerance) || obj.goal.tolerance <= 0) {
          errors.push('Поле «goal.tolerance» должно быть положительным числом.');
        }
      }
      if (condition) {
        validateExploreGoalCondition(condition, sliderNames, errors);
      }
    }
  }
}

function checkAccidentalEscapesInString(value: unknown, field: string, errors: string[]): void {
  if (typeof value !== 'string') return;
  if (CONTROL_CHAR_RE.test(value)) {
    errors.push(
      `Поле «${field}» содержит недопустимый управляющий символ (вероятно, не экранирован обратный слэш LaTeX в JSON, например \\frac вместо \\\\frac или \\beta вместо \\\\beta).`,
    );
  } else if (ACCIDENTAL_ESCAPE_RE.test(value)) {
    errors.push(
      `Поле «${field}» содержит символ табуляции/возврата каретки перед командой LaTeX (экранируйте \\\\text, \\\\times, \\\\right двойным слэшем в JSON).`,
    );
  }
}

function validateReactiveObject(
  obj: Record<string, unknown>,
  rawSource: string,
  errors: string[],
  prose: string[],
): void {
  checkAccidentalEscapesInString(obj.title, 'title', errors);
  checkAccidentalEscapesInString(obj.prompt, 'prompt', errors);
  checkAccidentalEscapesInString(obj.template, 'template', errors);

  if (Array.isArray(obj.sliders)) {
    for (let i = 0; i < obj.sliders.length; i += 1) {
      const s = obj.sliders[i];
      if (!isRecord(s)) continue;
      checkAccidentalEscapesInString(s.label, `sliders[${i}].label`, errors);
      checkAccidentalEscapesInString(s.unit, `sliders[${i}].unit`, errors);
    }
  }

  if (Array.isArray(obj.cases)) {
    for (let i = 0; i < obj.cases.length; i += 1) {
      const c = obj.cases[i];
      if (!isRecord(c)) continue;
      checkAccidentalEscapesInString(c.when, `cases[${i}].when`, errors);
      checkAccidentalEscapesInString(c.text, `cases[${i}].text`, errors);
    }
  }

  if (Array.isArray(obj.readouts)) {
    for (let i = 0; i < obj.readouts.length; i += 1) {
      const r = obj.readouts[i];
      if (!isRecord(r)) continue;
      checkAccidentalEscapesInString(r.label, `readouts[${i}].label`, errors);
      checkAccidentalEscapesInString(r.unit, `readouts[${i}].unit`, errors);
    }
  }

  if (isRecord(obj.goal)) {
    checkAccidentalEscapesInString(obj.goal.prompt, 'goal.prompt', errors);
    checkAccidentalEscapesInString(obj.goal.explain, 'goal.explain', errors);
  }

  const parsedRes = parseInteractiveBlock('reactive', rawSource);
  if (!parsedRes.ok) {
    if (errors.length === 0) {
      errors.push(parsedRes.error);
    }
    return;
  }
  if (parsedRes.kind !== 'reactive') return;

  const defaultScope = getDefaultSliderValues(parsedRes.sliders);

  if (parsedRes.title) prose.push(parsedRes.title);
  if (parsedRes.prompt) prose.push(parsedRes.prompt);

  for (const slider of parsedRes.sliders) {
    if (slider.label) prose.push(slider.label);
    if (slider.unit) prose.push(slider.unit);
  }

  // Render template and all conditional cases at default slider values so KaTeX and editorial rules check real formulas
  const renderedTemplate = renderReactiveTemplate(parsedRes.parsedTemplate, defaultScope);
  if (renderedTemplate) prose.push(renderedTemplate);

  for (const caseSpec of parsedRes.cases) {
    const renderedCase = renderReactiveTemplate(caseSpec.textTemplate, defaultScope);
    if (renderedCase) prose.push(renderedCase);
  }

  for (let i = 0; i < parsedRes.readouts.length; i += 1) {
    const readout = parsedRes.readouts[i];
    prose.push(readout.label);
    if (readout.unit) prose.push(readout.unit);
    const evalResult = evaluateExpression(readout.ast, defaultScope);
    if (!Number.isFinite(evalResult)) {
      errors.push(`Выражение «readouts[${i}].expr» даёт нечисловое значение при параметрах по умолчанию.`);
    }
  }

  if (parsedRes.goal) {
    prose.push(parsedRes.goal.prompt);
    if (parsedRes.goal.explain) prose.push(parsedRes.goal.explain);
  }
}

/**
 * Strictly validates canonical JSON interactive blocks (`check`, `steps`, `explore`, `reactive`, `order`, `match`, `geometry-interactive`)
 * matching `src/math/interactive.ts` schema and returning all user-facing prose strings for KaTeX/editorial checks.
 */
export function validateInteractiveBlock(kind: InteractiveKind, source: string): InteractiveValidationResult {
  const errors: string[] = [];
  const proseStrings: string[] = [];
  const trimmed = String(source || '').trim();

  if (!trimmed) {
    return { ok: false, kind, errors: [`Пустой интерактивный блок «${kind}».`], proseStrings };
  }

  if (kind === 'geometry-interactive') {
    const result = parseGeometryBlock(trimmed);
    if (!result.ok) return { ok: false, kind, errors: [result.error], proseStrings };
    if (result.value.title) proseStrings.push(result.value.title);
    if (result.value.prompt) proseStrings.push(result.value.prompt);
    return { ok: true, kind, errors, proseStrings };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      kind,
      errors: [
        `Некорректный JSON в блоке «${kind}»: ${msg}. Проверьте запятые, кавычки и двойное экранирование слэшей LaTeX (\\\\frac, \\\\cdot, \\\\sqrt).`,
      ],
      proseStrings,
    };
  }

  if (!isRecord(parsed)) {
    return {
      ok: false,
      kind,
      errors: [`Блок «${kind}» должен быть JSON-объектом { ... }.`],
      proseStrings,
    };
  }

  if (kind === 'check') {
    validateCheckObject(parsed, '', errors, proseStrings, true);
  } else if (kind === 'steps') {
    checkStringField(parsed.title, 'title', { maxLen: 160, collectProse: proseStrings }, errors);
    checkStringField(parsed.prompt, 'prompt', { maxLen: 2000, collectProse: proseStrings }, errors);
    if (!Array.isArray(parsed.steps) || parsed.steps.length < 2 || parsed.steps.length > 12) {
      errors.push('Поле «steps» должно быть массивом от 2 до 12 шагов.');
    } else {
      for (let i = 0; i < parsed.steps.length; i += 1) {
        const step = parsed.steps[i];
        if (!isRecord(step)) {
          errors.push(`Шаг «steps[${i}]» должен быть объектом.`);
          continue;
        }
        checkStringField(step.title, `steps[${i}].title`, { maxLen: 160, collectProse: proseStrings }, errors);
        checkStringField(
          step.body,
          `steps[${i}].body`,
          { required: true, minLen: 1, maxLen: 2000, collectProse: proseStrings },
          errors,
        );
        if (step.check !== undefined) {
          if (!isRecord(step.check)) {
            errors.push(`Поле «steps[${i}].check» должно быть объектом.`);
          } else {
            validateCheckObject(step.check, `steps[${i}].check.`, errors, proseStrings, false);
          }
        }
      }
    }
  } else if (kind === 'explore') {
    validateExploreObject(parsed, errors, proseStrings);
    const hasGeomFields =
      parsed.segments !== undefined ||
      parsed.vectors !== undefined ||
      parsed.circles !== undefined ||
      parsed.polygons !== undefined ||
      parsed.equalAxis !== undefined;
    if (hasGeomFields || errors.length === 0) {
      // Delegate geometry primitives & runtime schema checks to parseExploreBlock, omitting `goal`
      // which validateExploreObject already checked (including outer-parenthesized clauses).
      const { goal: _ignoredGoal, ...withoutGoal } = parsed;
      const runtimeExplore = parseExploreBlock(JSON.stringify(withoutGoal));
      if (!runtimeExplore.ok) {
        if (errors.length === 0 || /(?:segments|vectors|circles|polygons|equalAxis|цвет)/i.test(runtimeExplore.error)) {
          errors.push(runtimeExplore.error);
        }
      }
    }
  } else if (kind === 'reactive') {
    validateReactiveObject(parsed, trimmed, errors, proseStrings);
  } else if (kind === 'order') {
    checkStringField(parsed.title, 'title', { maxLen: 160, collectProse: proseStrings }, errors);
    checkStringField(parsed.prompt, 'prompt', { required: true, minLen: 1, maxLen: 2000, collectProse: proseStrings }, errors);
    checkStringField(parsed.hint, 'hint', { maxLen: 1000, collectProse: proseStrings }, errors);
    checkStringField(parsed.explain, 'explain', { maxLen: 2000, collectProse: proseStrings }, errors);
    if (!Array.isArray(parsed.items) || parsed.items.length < 3 || parsed.items.length > 8) {
      errors.push('Поле «items» в блоке «order» должно содержать от 3 до 8 уникальных шагов.');
    } else {
      const seen = new Set<string>();
      for (let i = 0; i < parsed.items.length; i += 1) {
        const item = checkStringField(
          parsed.items[i],
          `items[${i}]`,
          { required: true, minLen: 1, maxLen: 400, collectProse: proseStrings },
          errors,
        );
        if (item !== undefined) {
          if (seen.has(item)) errors.push(`В «items» повторяется элемент «${item.slice(0, 60)}».`);
          seen.add(item);
        }
      }
    }
  } else if (kind === 'match') {
    checkStringField(parsed.title, 'title', { maxLen: 160, collectProse: proseStrings }, errors);
    checkStringField(parsed.prompt, 'prompt', { required: true, minLen: 1, maxLen: 2000, collectProse: proseStrings }, errors);
    checkStringField(parsed.hint, 'hint', { maxLen: 1000, collectProse: proseStrings }, errors);
    checkStringField(parsed.explain, 'explain', { maxLen: 2000, collectProse: proseStrings }, errors);
    if (!Array.isArray(parsed.pairs) || parsed.pairs.length < 3 || parsed.pairs.length > 6) {
      errors.push('Поле «pairs» в блоке «match» должно содержать от 3 до 6 пар.');
    } else {
      const seenLeft = new Set<string>();
      const seenRight = new Set<string>();
      for (let i = 0; i < parsed.pairs.length; i += 1) {
        const pair = parsed.pairs[i];
        if (!isRecord(pair)) {
          errors.push(`Элемент «pairs[${i}]» должен быть объектом { left, right }.`);
          continue;
        }
        const left = checkStringField(
          pair.left,
          `pairs[${i}].left`,
          { required: true, minLen: 1, maxLen: 300, collectProse: proseStrings },
          errors,
        );
        const right = checkStringField(
          pair.right,
          `pairs[${i}].right`,
          { required: true, minLen: 1, maxLen: 300, collectProse: proseStrings },
          errors,
        );
        if (left !== undefined) {
          if (seenLeft.has(left)) errors.push(`В «pairs» повторяется левая часть «${left.slice(0, 60)}».`);
          seenLeft.add(left);
        }
        if (right !== undefined) {
          if (seenRight.has(right)) errors.push(`В «pairs» повторяется правая часть «${right.slice(0, 60)}».`);
          seenRight.add(right);
        }
      }
    }
  }

  return {
    ok: errors.length === 0,
    kind,
    errors,
    proseStrings,
  };
}
