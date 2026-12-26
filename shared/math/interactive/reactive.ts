import { evaluateExpression, parseExpression } from '../expression.ts';
import { parseExploreGoalSpec, parseExploreReadouts, parseExploreSliders } from './explore.ts';
import {
  evaluateExploreCondition,
  formatExploreNumber,
  parseExploreCondition,
} from './exploreEngine.ts';
import type {
  InteractiveParseError,
  ParsedReactiveBlock,
  ParsedReactiveTemplate,
  ReactiveCaseSpec,
  ReactiveCaseTone,
  ReactiveTemplateToken,
} from './types.ts';
import {
  isRecord,
  parseSourceToObject,
  readOptionalText,
  readRequiredText,
} from './yamlMini.ts';

const VALID_CASE_TONES: ReadonlySet<string> = new Set<ReactiveCaseTone>(['neutral', 'ok', 'warn']);

/**
 * Splits `{{ expr | precision }}` without breaking absolute value bars like `{{ |x - 2| }}`
 * or `{{ |x - 2| | 2 }}`. Valid absolute-value expressions always contain an even number of
 * `|` characters, so an odd count means the final top-level `|` introduces precision.
 */
function splitPlaceholderPrecision(
  rawInner: string,
): { ok: true; expr: string; precision?: number } | { ok: false; error: string } {
  let pipeCount = 0;
  let lastTopLevelPipe = -1;
  let parenDepth = 0;

  for (let i = 0; i < rawInner.length; i += 1) {
    const ch = rawInner[i];
    if (ch === '(') {
      parenDepth += 1;
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
    } else if (ch === '|') {
      pipeCount += 1;
      if (parenDepth === 0) {
        lastTopLevelPipe = i;
      }
    }
  }

  if (pipeCount % 2 === 1 && lastTopLevelPipe !== -1) {
    const exprPart = rawInner.slice(0, lastTopLevelPipe).trim();
    const precPart = rawInner.slice(lastTopLevelPipe + 1).trim();
    if (!exprPart) {
      return { ok: false, error: `Пустое выражение в подстановке «{{${rawInner}}}»` };
    }
    if (!/^\d+$/.test(precPart)) {
      return {
        ok: false,
        error: `Некорректная точность «${precPart}» в подстановке «{{${rawInner}}}» (ожидается целое от 0 до 6)`,
      };
    }
    const precision = Number(precPart);
    if (!Number.isInteger(precision) || precision < 0 || precision > 6) {
      return {
        ok: false,
        error: `Точность в подстановке «{{${rawInner}}}» должна быть целым числом от 0 до 6`,
      };
    }
    return { ok: true, expr: exprPart, precision };
  }

  return { ok: true, expr: rawInner.trim() };
}

/**
 * Parses a template string containing `{{expr}}` or `{{expr | precision}}` placeholders,
 * validating every expression against `allowedVars` via `parseExpression` (zero `eval`).
 */
export function parseReactiveTemplate(
  raw: string,
  allowedVars: ReadonlySet<string>,
): { ok: true; value: ParsedReactiveTemplate } | { ok: false; error: string } {
  const tokens: ReactiveTemplateToken[] = [];
  const explicitVars = Array.from(allowedVars);
  let cursor = 0;

  while (cursor < raw.length) {
    const openIdx = raw.indexOf('{{', cursor);
    if (openIdx === -1) {
      if (cursor < raw.length) {
        tokens.push({ type: 'text', value: raw.slice(cursor) });
      }
      break;
    }

    if (openIdx > cursor) {
      tokens.push({ type: 'text', value: raw.slice(cursor, openIdx) });
    }

    const closeIdx = raw.indexOf('}}', openIdx + 2);
    if (closeIdx === -1) {
      return { ok: false, error: 'Незакрытая подстановка «{{» в шаблоне' };
    }

    const inner = raw.slice(openIdx + 2, closeIdx);
    if (inner.includes('{{')) {
      return { ok: false, error: 'Вложенные подстановки «{{...}}» в шаблоне не поддерживаются' };
    }
    const trimmedInner = inner.trim();
    if (!trimmedInner) {
      return { ok: false, error: 'Пустая подстановка «{{}}» в шаблоне' };
    }

    const split = splitPlaceholderPrecision(trimmedInner);
    if (!split.ok) return split;

    const parsed = parseExpression(split.expr, { variables: explicitVars });
    if (!parsed.ok) {
      return {
        ok: false,
        error: `Ошибка в выражении подстановки «${split.expr}»: ${parsed.error}`,
      };
    }
    const unknownVars = parsed.variables.filter((v) => !allowedVars.has(v));
    if (unknownVars.length > 0) {
      return {
        ok: false,
        error: `Подстановка «${split.expr}» использует неизвестный параметр: ${unknownVars.join(', ')}`,
      };
    }

    tokens.push({
      type: 'expr',
      raw: raw.slice(openIdx, closeIdx + 2),
      expr: split.expr,
      ast: parsed.ast,
      ...(split.precision !== undefined ? { precision: split.precision } : {}),
    });

    cursor = closeIdx + 2;
  }

  return { ok: true, value: { raw, tokens } };
}

/**
 * Purely interpolates a parsed reactive template against the current slider values.
 */
export function renderReactiveTemplate(
  parsedTemplate: ParsedReactiveTemplate,
  scope: Record<string, number>,
): string {
  return parsedTemplate.tokens
    .map((token) => {
      if (token.type === 'text') return token.value;
      const value = evaluateExpression(token.ast, scope);
      return formatExploreNumber(value, token.precision);
    })
    .join('');
}

/**
 * Evaluates all conditional cases against the current slider values, returning matching
 * cases with their interpolated text.
 */
export function evaluateReactiveCases(
  cases: readonly ReactiveCaseSpec[],
  scope: Record<string, number>,
): Array<{ caseSpec: ReactiveCaseSpec; renderedText: string }> {
  const matches: Array<{ caseSpec: ReactiveCaseSpec; renderedText: string }> = [];
  for (const caseSpec of cases) {
    if (evaluateExploreCondition(caseSpec.clauses, scope)) {
      matches.push({
        caseSpec,
        renderedText: renderReactiveTemplate(caseSpec.textTemplate, scope),
      });
    }
  }
  return matches;
}

export function parseReactiveBlock(source: string): ParsedReactiveBlock | InteractiveParseError {
  const raw = parseSourceToObject(source);
  if (!raw.ok) return { ok: false, kind: 'reactive', error: raw.error };

  const titleRes = readOptionalText(raw.data, 'title', 160, 'title');
  if (!titleRes.ok) return { ok: false, kind: 'reactive', error: titleRes.error };

  const promptRes = readOptionalText(raw.data, 'prompt', 2000, 'prompt');
  if (!promptRes.ok) return { ok: false, kind: 'reactive', error: promptRes.error };

  const slidersRes = parseExploreSliders(raw.data.sliders, { forbidX: false });
  if (!slidersRes.ok) return { ok: false, kind: 'reactive', error: slidersRes.error };
  const { sliders, sliderNames } = slidersRes;

  const templateRes = readRequiredText(raw.data, 'template', 6000, 'template');
  if (!templateRes.ok) return { ok: false, kind: 'reactive', error: templateRes.error };

  const parsedTemplateRes = parseReactiveTemplate(templateRes.value, sliderNames);
  if (!parsedTemplateRes.ok) {
    return { ok: false, kind: 'reactive', error: parsedTemplateRes.error };
  }

  const cases: ReactiveCaseSpec[] = [];
  if (raw.data.cases !== undefined && raw.data.cases !== null) {
    if (!Array.isArray(raw.data.cases) || raw.data.cases.length > 12) {
      return {
        ok: false,
        kind: 'reactive',
        error: 'Поле «cases» должно быть массивом до 12 условий',
      };
    }
    for (let i = 0; i < raw.data.cases.length; i += 1) {
      const c = raw.data.cases[i];
      if (!isRecord(c)) {
        return { ok: false, kind: 'reactive', error: `Условие cases[${i}] должно быть объектом` };
      }
      const whenRes = readRequiredText(c, 'when', 400, `cases[${i}].when`);
      if (!whenRes.ok) return { ok: false, kind: 'reactive', error: whenRes.error };

      const condRes = parseExploreCondition(whenRes.value, sliderNames);
      if (!condRes.ok) {
        return { ok: false, kind: 'reactive', error: `cases[${i}].when: ${condRes.error}` };
      }

      const textRes = readRequiredText(c, 'text', 2000, `cases[${i}].text`);
      if (!textRes.ok) return { ok: false, kind: 'reactive', error: textRes.error };

      const caseTemplateRes = parseReactiveTemplate(textRes.value, sliderNames);
      if (!caseTemplateRes.ok) {
        return {
          ok: false,
          kind: 'reactive',
          error: `cases[${i}].text: ${caseTemplateRes.error}`,
        };
      }

      let tone: ReactiveCaseTone | undefined;
      if (c.tone !== undefined && c.tone !== null) {
        if (typeof c.tone !== 'string' || !VALID_CASE_TONES.has(c.tone.trim())) {
          return {
            ok: false,
            kind: 'reactive',
            error: `Поле cases[${i}].tone должно быть одним из: neutral, ok, warn`,
          };
        }
        tone = c.tone.trim() as ReactiveCaseTone;
      }

      cases.push({
        when: whenRes.value,
        clauses: condRes.clauses,
        text: textRes.value,
        textTemplate: caseTemplateRes.value,
        ...(tone ? { tone } : {}),
      });
    }
  }

  const readoutsRes = parseExploreReadouts(raw.data.readouts, sliderNames);
  if (!readoutsRes.ok) return { ok: false, kind: 'reactive', error: readoutsRes.error };

  const goalRes = parseExploreGoalSpec(raw.data.goal, sliderNames);
  if (!goalRes.ok) return { ok: false, kind: 'reactive', error: goalRes.error };

  return {
    ok: true,
    kind: 'reactive',
    ...(titleRes.value ? { title: titleRes.value } : {}),
    ...(promptRes.value ? { prompt: promptRes.value } : {}),
    sliders,
    template: templateRes.value,
    parsedTemplate: parsedTemplateRes.value,
    cases,
    readouts: readoutsRes.readouts,
    ...(goalRes.goal ? { goal: goalRes.goal } : {}),
  };
}
