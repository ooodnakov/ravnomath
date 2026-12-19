import { evaluateExpression, parseExpression } from '../expression.ts';
import type { ExpressionAst } from '../expression.ts';
import {
  DEFAULT_SAMPLE_STEPS,
  computeNiceTicks,
  formatTickNumber,
  samplePlotFunction,
} from '../diagram/shared.ts';
import { DEFAULT_GOAL_TOLERANCE } from './types.ts';
import type {
  ComparisonOp,
  ExploreCircleSpec,
  ExploreConditionComparison,
  ExploreGoalSpec,
  ExplorePointSpec,
  ExplorePolygonSpec,
  ExploreReadoutSpec,
  ExploreSegmentSpec,
  ExploreSliderSpec,
  ExploreVectorSpec,
} from './types.ts';

// ---------------------------------------------------------------------------
// Safe explore goal condition parser & evaluator (zero eval)
// ---------------------------------------------------------------------------

function splitTopLevelBoolean(input: string, operator: '||' | '&&'): string[] {
  const parts: string[] = [];
  let start = 0;
  let parenDepth = 0;
  let inAbs = false;
  const wordOp = operator === '||' ? 'or' : 'and';

  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (ch === '(') {
      parenDepth += 1;
      i += 1;
      continue;
    }
    if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      i += 1;
      continue;
    }
    // Distinguish `||` from single `|` absolute value markers
    if (parenDepth === 0 && input.startsWith(operator, i)) {
      if (operator === '||' || !inAbs) {
        parts.push(input.slice(start, i).trim());
        i += operator.length;
        start = i;
        continue;
      }
    }
    if (ch === '|' && input[i + 1] !== '|' && input[i - 1] !== '|') {
      inAbs = !inAbs;
      i += 1;
      continue;
    }
    if (parenDepth === 0 && !inAbs) {
      const slice = input.slice(i);
      const wordRe = new RegExp(`^\\s+${wordOp}\\s+`, 'i');
      const m = wordRe.exec(slice);
      if (m && i > start) {
        parts.push(input.slice(start, i).trim());
        i += m[0].length;
        start = i;
        continue;
      }
    }
    i += 1;
  }

  parts.push(input.slice(start).trim());
  return parts;
}

function splitComparisonChain(
  clause: string,
): { ok: true; exprs: string[]; ops: ComparisonOp[] } | { ok: false; error: string } {
  const exprs: string[] = [];
  const ops: ComparisonOp[] = [];
  let start = 0;
  let parenDepth = 0;
  let inAbs = false;
  let i = 0;

  while (i < clause.length) {
    const ch = clause[i];
    if (ch === '(') {
      parenDepth += 1;
      i += 1;
      continue;
    }
    if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      i += 1;
      continue;
    }
    if (ch === '|') {
      inAbs = !inAbs;
      i += 1;
      continue;
    }

    if (parenDepth === 0 && !inAbs) {
      let matchedOp: ComparisonOp | null = null;
      let opLen = 0;
      const two = clause.slice(i, i + 2);
      if (two === '==' || two === '!=' || two === '<=' || two === '>=') {
        matchedOp = two;
        opLen = 2;
      } else if (ch === '=') {
        matchedOp = '==';
        opLen = 1;
      } else if (ch === '<' || ch === '>') {
        matchedOp = ch;
        opLen = 1;
      } else if (ch === '≤') {
        matchedOp = '<=';
        opLen = 1;
      } else if (ch === '≥') {
        matchedOp = '>=';
        opLen = 1;
      } else if (ch === '≠') {
        matchedOp = '!=';
        opLen = 1;
      }

      if (matchedOp) {
        const segment = clause.slice(start, i).trim();
        if (!segment) {
          return { ok: false, error: `Пропущено выражение перед оператором ${matchedOp}` };
        }
        exprs.push(segment);
        ops.push(matchedOp);
        i += opLen;
        start = i;
        continue;
      }
    }
    i += 1;
  }

  const tail = clause.slice(start).trim();
  if (!tail) {
    return { ok: false, error: 'Пропущено выражение в правой части условия цели' };
  }
  exprs.push(tail);

  if (ops.length === 0) {
    return {
      ok: false,
      error: 'Условие цели должно содержать оператор сравнения (=, ≠, <, ≤, >, ≥)',
    };
  }
  return { ok: true, exprs, ops };
}

export function parseExploreCondition(
  rawCondition: string,
  allowedVars: ReadonlySet<string>,
): { ok: true; clauses: ExploreConditionComparison[][] } | { ok: false; error: string } {
  const orParts = splitTopLevelBoolean(rawCondition, '||');
  if (orParts.length === 0 || orParts.some((part) => !part)) {
    return { ok: false, error: 'Некорректное логическое условие цели' };
  }

  const clauses: ExploreConditionComparison[][] = [];
  for (const orPart of orParts) {
    const andParts = splitTopLevelBoolean(orPart, '&&');
    if (andParts.length === 0 || andParts.some((part) => !part)) {
      return { ok: false, error: 'Некорректное логическое условие цели' };
    }
    const comparisons: ExploreConditionComparison[] = [];
    for (const andPart of andParts) {
      const chain = splitComparisonChain(andPart);
      if (!chain.ok) return chain;
      const asts: ExpressionAst[] = [];
      const explicitVars = Array.from(allowedVars);
      for (const exprText of chain.exprs) {
        const parsed = parseExpression(exprText, { variables: explicitVars });
        if (!parsed.ok) {
          return { ok: false, error: `Ошибка в выражении условия «${exprText}»: ${parsed.error}` };
        }
        const unknown = parsed.variables.filter((v) => !allowedVars.has(v));
        if (unknown.length > 0) {
          return {
            ok: false,
            error: `В условии цели указан неизвестный параметр: ${unknown.join(', ')}`,
          };
        }
        asts.push(parsed.ast);
      }
      for (let k = 0; k < chain.ops.length; k += 1) {
        comparisons.push({
          op: chain.ops[k],
          left: asts[k],
          right: asts[k + 1],
        });
      }
    }
    clauses.push(comparisons);
  }

  return { ok: true, clauses };
}

/**
 * Safely evaluates parsed boolean condition clauses (DNF of AST comparisons)
 * against the current slider values.
 */
export function evaluateExploreCondition(
  clauses: readonly ExploreConditionComparison[][],
  scope: Record<string, number>,
  tolerance = DEFAULT_GOAL_TOLERANCE,
): boolean {
  const tol = tolerance > 0 ? tolerance : DEFAULT_GOAL_TOLERANCE;
  for (const conjunction of clauses) {
    let allTrue = true;
    for (const cmp of conjunction) {
      const left = evaluateExpression(cmp.left, scope);
      const right = evaluateExpression(cmp.right, scope);
      if (!Number.isFinite(left) || !Number.isFinite(right)) {
        allTrue = false;
        break;
      }
      let ok = false;
      switch (cmp.op) {
        case '==':
          ok = Math.abs(left - right) <= tol;
          break;
        case '!=':
          ok = Math.abs(left - right) > tol;
          break;
        case '<':
          ok = left < right - 1e-12;
          break;
        case '<=':
          ok = left <= right + tol;
          break;
        case '>':
          ok = left > right + 1e-12;
          break;
        case '>=':
          ok = left >= right - tol;
          break;
      }
      if (!ok) {
        allTrue = false;
        break;
      }
    }
    if (allTrue) return true;
  }
  return false;
}

/**
 * Safely evaluates an `explore` or `reactive` block's goal condition against the current slider values.
 */
export function evaluateExploreGoal(
  goal: ExploreGoalSpec,
  scope: Record<string, number>,
): boolean {
  return evaluateExploreCondition(goal.clauses, scope, goal.tolerance);
}

// ---------------------------------------------------------------------------
// Explore helpers (sliders, ticks, curve sampling, points, readouts)
// ---------------------------------------------------------------------------

export function computeDefaultStep(min: number, max: number): number {
  const span = max - min;
  if (span <= 0) return 1;
  const rough = span / 20;
  const mag = Math.pow(10, Math.floor(Math.log10(rough)));
  const norm = rough / mag;
  let nice = 1;
  if (norm <= 1.5) nice = 1;
  else if (norm <= 3) nice = 2;
  else if (norm <= 7) nice = 5;
  else nice = 10;
  const step = Math.round(nice * mag * 1e9) / 1e9;
  return step > 0 && step <= span ? step : Math.round((span / 10) * 1e9) / 1e9;
}

function countDecimals(n: number): number {
  const s = String(n);
  const expIdx = s.indexOf('e-');
  if (expIdx !== -1) {
    return Math.min(8, Number(s.slice(expIdx + 2)) || 0);
  }
  const dotIdx = s.indexOf('.');
  return dotIdx === -1 ? 0 : Math.min(8, s.length - dotIdx - 1);
}

/**
 * Snaps a raw slider value to the slider's step grid within `[min, max]`,
 * eliminating binary floating-point drift (e.g. `0.30000000000000004`).
 */
export function clampSliderValue(slider: ExploreSliderSpec, raw: number): number {
  if (!Number.isFinite(raw)) return slider.default;
  const clamped = Math.min(slider.max, Math.max(slider.min, raw));
  const steps = Math.round((clamped - slider.min) / slider.step);
  const snapped = Math.min(slider.max, Math.max(slider.min, slider.min + steps * slider.step));
  const decs = Math.max(countDecimals(slider.step), countDecimals(slider.min));
  const factor = Math.pow(10, Math.min(8, decs));
  const clean = Math.round(snapped * factor) / factor;
  return Math.abs(clean) < 1e-12 ? 0 : clean;
}

export function getDefaultSliderValues(
  sliders: readonly ExploreSliderSpec[],
): Record<string, number> {
  const values: Record<string, number> = {};
  for (const s of sliders) {
    values[s.name] = s.default;
  }
  return values;
}

export function formatExploreNumber(value: number, precision?: number): string {
  if (!Number.isFinite(value)) return '—';
  const clean = Math.abs(value) < 1e-10 ? 0 : value;
  const digits = precision !== undefined ? Math.max(0, Math.min(6, Math.trunc(precision))) : 3;
  const factor = Math.pow(10, digits);
  const rounded = Math.round(clean * factor) / factor;
  const normalized = Math.abs(rounded) < 1e-10 ? 0 : rounded;
  if (precision !== undefined) {
    return normalized.toFixed(digits);
  }
  return String(normalized);
}

export const formatExploreTick = formatTickNumber;
export const computeExploreTicks = computeNiceTicks;

/**
 * Samples a parameterized function `ast` across `xRange` with `{ ...scope, x }`,
 * delegating to the shared adaptive sampler in `diagram/shared.ts`.
 */
export function sampleExploreFunction(
  ast: ExpressionAst,
  xRange: [number, number],
  yRange: [number, number],
  scope: Record<string, number>,
  steps = DEFAULT_SAMPLE_STEPS,
): Array<Array<[number, number]>> {
  return samplePlotFunction(ast, xRange, yRange, steps, scope);
}

export function evaluateExplorePoint(
  point: ExplorePointSpec,
  scope: Record<string, number>,
): { x: number; y: number } | null {
  const x = evaluateExpression(point.xAst, scope);
  const y = evaluateExpression(point.yAst, scope);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

export function evaluateExploreSegment(
  segment: ExploreSegmentSpec,
  scope: Record<string, number>,
): { x1: number; y1: number; x2: number; y2: number } | null {
  const x1 = evaluateExpression(segment.x1Ast, scope);
  const y1 = evaluateExpression(segment.y1Ast, scope);
  const x2 = evaluateExpression(segment.x2Ast, scope);
  const y2 = evaluateExpression(segment.y2Ast, scope);
  if (
    !Number.isFinite(x1) ||
    !Number.isFinite(y1) ||
    !Number.isFinite(x2) ||
    !Number.isFinite(y2)
  ) {
    return null;
  }
  return { x1, y1, x2, y2 };
}

export function evaluateExploreVector(
  vector: ExploreVectorSpec,
  scope: Record<string, number>,
): { x1: number; y1: number; x2: number; y2: number } | null {
  const x1 = evaluateExpression(vector.x1Ast, scope);
  const y1 = evaluateExpression(vector.y1Ast, scope);
  const x2 = evaluateExpression(vector.x2Ast, scope);
  const y2 = evaluateExpression(vector.y2Ast, scope);
  if (
    !Number.isFinite(x1) ||
    !Number.isFinite(y1) ||
    !Number.isFinite(x2) ||
    !Number.isFinite(y2)
  ) {
    return null;
  }
  return { x1, y1, x2, y2 };
}

export function evaluateExploreCircle(
  circle: ExploreCircleSpec,
  scope: Record<string, number>,
): { cx: number; cy: number; r: number } | null {
  const cx = evaluateExpression(circle.cxAst, scope);
  const cy = evaluateExpression(circle.cyAst, scope);
  const r = evaluateExpression(circle.rAst, scope);
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(r) || r <= 0) {
    return null;
  }
  return { cx, cy, r };
}

export function evaluateExplorePolygon(
  polygon: ExplorePolygonSpec,
  scope: Record<string, number>,
): Array<{ x: number; y: number }> | null {
  const pts: Array<{ x: number; y: number }> = [];
  for (const v of polygon.vertices) {
    const x = evaluateExpression(v.xAst, scope);
    const y = evaluateExpression(v.yAst, scope);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    pts.push({ x, y });
  }
  return pts.length >= 3 ? pts : null;
}

export function evaluateExploreReadout(
  readout: ExploreReadoutSpec,
  scope: Record<string, number>,
): number {
  return evaluateExpression(readout.ast, scope);
}
