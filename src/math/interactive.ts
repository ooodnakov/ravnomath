/**
 * Pure TypeScript parser, strict validator, math grading engine, and live
 * exploration evaluator for Brilliant-style interactive Markdown blocks:
 * `check`, `steps`, `explore`, `order`, `match`, and `geometry-interactive`.
 *
 * ZERO `eval` / `new Function` — all algebraic evaluation uses `src/math/expression.ts`.
 */

import {
  evaluateExpression,
  expressionsEquivalent,
  parseExpression,
} from './expression.ts';
import type { ExpressionAst } from './expression.ts';
import { parseGeometryBlock } from './geometry.ts';
import type { GeometryBlockSpec } from './geometry.ts';

export type InteractiveKind = 'check' | 'steps' | 'explore' | 'order' | 'match' | 'geometry-interactive';

export const INTERACTIVE_KINDS: readonly InteractiveKind[] = [
  'check',
  'steps',
  'explore',
  'order',
  'match',
  'geometry-interactive',
] as const;

const INTERACTIVE_KIND_SET: ReadonlySet<string> = new Set<string>(INTERACTIVE_KINDS);

export function isInteractiveKind(value: string): value is InteractiveKind {
  return INTERACTIVE_KIND_SET.has(value);
}

export type CheckAnswerType = 'choice' | 'number' | 'fraction' | 'expression';

const CHECK_TYPES: ReadonlySet<string> = new Set<CheckAnswerType>([
  'choice',
  'number',
  'fraction',
  'expression',
]);

export const EXPLORE_PALETTE: readonly string[] = [
  '#1f4fd8',
  '#2d6a4f',
  '#8a5300',
  '#46535c',
  '#b3261e',
  '#0f766e',
] as const;

export const DEFAULT_NUMBER_TOLERANCE = 1e-6;
export const DEFAULT_GOAL_TOLERANCE = 1e-4;
const DEFAULT_SAMPLE_STEPS = 240;

export interface ReducedFraction {
  num: number;
  den: number;
}

export interface CheckCoreSpec {
  prompt: string;
  type: CheckAnswerType;
  options?: string[];
  /** Canonical answer: string for choice/fraction/expression, finite number for number. */
  answer: string | number;
  /** Human-readable answer for reveal UI. */
  displayAnswer: string;
  tolerance: number;
  variables?: string[];
  hint?: string;
  explain?: string;
}

export interface ParsedCheckBlock extends CheckCoreSpec {
  ok: true;
  kind: 'check';
  title?: string;
}

export interface StepItemSpec {
  title?: string;
  body: string;
  check?: CheckCoreSpec;
}

export interface ParsedStepsBlock {
  ok: true;
  kind: 'steps';
  title?: string;
  prompt?: string;
  steps: StepItemSpec[];
}

export interface ExploreSliderSpec {
  name: string;
  label: string;
  min: number;
  max: number;
  step: number;
  default: number;
  unit?: string;
}

export interface ExploreFnSpec {
  fn: string;
  label: string;
  dashed: boolean;
  color: string;
  ast: ExpressionAst;
}

export interface ExplorePointSpec {
  xExpr: string;
  yExpr: string;
  xAst: ExpressionAst;
  yAst: ExpressionAst;
  label?: string;
}

export interface ExploreReadoutSpec {
  label: string;
  expr: string;
  ast: ExpressionAst;
  unit?: string;
  precision?: number;
}

export type ComparisonOp = '==' | '!=' | '<' | '<=' | '>' | '>=';

export interface ExploreConditionComparison {
  op: ComparisonOp;
  left: ExpressionAst;
  right: ExpressionAst;
}

export interface ExploreGoalSpec {
  prompt: string;
  condition: string;
  /** Disjunction (OR) of conjunctions (AND) of safe AST comparisons. */
  clauses: ExploreConditionComparison[][];
  tolerance: number;
  explain?: string;
}

export interface ParsedExploreBlock {
  ok: true;
  kind: 'explore';
  title?: string;
  prompt?: string;
  xRange: [number, number];
  yRange: [number, number];
  hasPlot: boolean;
  sliders: ExploreSliderSpec[];
  fns: ExploreFnSpec[];
  points: ExplorePointSpec[];
  readouts: ExploreReadoutSpec[];
  goal?: ExploreGoalSpec;
}

export interface ParsedOrderBlock {
  ok: true;
  kind: 'order';
  title?: string;
  prompt: string;
  items: string[];
  hint?: string;
  explain?: string;
}

export interface MatchPairSpec {
  left: string;
  right: string;
}

export interface ParsedMatchBlock {
  ok: true;
  kind: 'match';
  title?: string;
  prompt: string;
  pairs: MatchPairSpec[];
  hint?: string;
  explain?: string;
}

export interface InteractiveParseError {
  ok: false;
  kind: InteractiveKind;
  error: string;
}

interface ParsedGeometryBlock extends GeometryBlockSpec {
  ok: true;
  kind: 'geometry-interactive';
}

export type ParsedInteractiveBlock =
  | ParsedCheckBlock
  | ParsedStepsBlock
  | ParsedExploreBlock
  | ParsedOrderBlock
  | ParsedMatchBlock
  | ParsedGeometryBlock
  | InteractiveParseError;

export interface CheckVerificationResult {
  correct: boolean;
  empty?: boolean;
  invalidInput?: boolean;
  feedback: string;
}

export interface OrderVerificationResult {
  solved: boolean;
  positionCorrect: boolean[];
  correctCount: number;
  total: number;
}

// ---------------------------------------------------------------------------
// Hashing & deterministic shuffle utilities
// ---------------------------------------------------------------------------

/**
 * Computes a deterministic 32-bit FNV-1a hex hash string (8 lowercase hex chars).
 */
export function hashStringFnv1a(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function fnv1aUint32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deterministically shuffles `[0, 1, ..., length - 1]` using `seed`.
 * Guaranteed never to return the sorted identity sequence for `length >= 2`.
 */
export function computeDeterministicShuffle(length: number, seed: string): number[] {
  const n = Math.max(0, Math.trunc(length));
  if (n <= 1) return n === 1 ? [0] : [];

  const baseSeed = fnv1aUint32(seed || 'anymath-interactive');
  const rng = mulberry32(baseSeed || 1);
  const perm = Array.from({ length: n }, (_, i) => i);

  for (let i = n - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = perm[i];
    perm[i] = perm[j];
    perm[j] = tmp;
  }

  const isIdentity = perm.every((val, idx) => val === idx);
  if (isIdentity) {
    const shift = 1 + (baseSeed % (n - 1));
    return perm.map((_, idx) => (idx + shift) % n);
  }
  return perm;
}

/**
 * Generates a stable identifier for an interactive block inside a lesson.
 */
export function computeInteractiveBlockId(
  kind: InteractiveKind,
  source: string,
  index: number,
): string {
  return `${kind}-${index}-${hashStringFnv1a(source)}`;
}

// ---------------------------------------------------------------------------
// Number & fraction parsing / grading
// ---------------------------------------------------------------------------

/**
 * Parses a finite number supporting Russian decimal comma (`0,5`) and Unicode minus (`−3`).
 */
export function parseNumberInput(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw !== 'string') return null;
  let cleaned = raw.trim();
  if (!cleaned) return null;
  if (cleaned.startsWith('$') && cleaned.endsWith('$') && cleaned.length > 2) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  cleaned = cleaned
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, '')
    .replace(/[−–—]/g, '-')
    .replace(/\{\s*,\s*\}/g, '.')
    .replace(',', '.');
  if (!/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(cleaned)) {
    return null;
  }
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function gcdBigInt(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === 0n ? 1n : x;
}

function reduceFractionBigInt(num: bigint, den: bigint): ReducedFraction | null {
  if (den === 0n) return null;
  const sign = den < 0n ? -1n : 1n;
  const signedNum = num * sign;
  const signedDen = den * sign;
  const g = gcdBigInt(signedNum, signedDen);
  const rNum = signedNum / g;
  const rDen = signedDen / g;
  const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
  if (rNum > maxSafe || rNum < -maxSafe || rDen > maxSafe) {
    return null;
  }
  return { num: Number(rNum), den: Number(rDen) };
}

/**
 * Parses an integer, simple fraction (`-3/6`), mixed number (`1 1/2`, `-2 3/4`),
 * or LaTeX fraction (`\frac{3}{4}`) into a reduced rational `{ num, den }` with `den > 0`.
 */
export function parseFractionInput(raw: unknown): ReducedFraction | null {
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw)) return null;
    return { num: raw, den: 1 };
  }
  if (typeof raw !== 'string') return null;

  let s = raw.trim();
  if (!s) return null;

  if (s.startsWith('$$') && s.endsWith('$$') && s.length > 4) {
    s = s.slice(2, -2).trim();
  } else if (s.startsWith('$') && s.endsWith('$') && s.length > 2) {
    s = s.slice(1, -1).trim();
  }

  s = s.replace(/\u00a0/g, ' ').replace(/[−–—]/g, '-').trim();

  // Optional LaTeX form: optional sign + optional whole + \frac{a}{b}
  const latexMatch =
    /^([+-])?\s*(?:(\d+)\s*)?\\(?:d|t)?frac\s*\{\s*([+-]?\d+)\s*\}\s*\{\s*([+-]?\d+)\s*\}$/.exec(
      s,
    );
  if (latexMatch) {
    const leadingSign = latexMatch[1] === '-' ? -1n : 1n;
    const wholeStr = latexMatch[2];
    const numVal = BigInt(latexMatch[3]);
    const denVal = BigInt(latexMatch[4]);
    if (denVal === 0n) return null;
    if (wholeStr !== undefined) {
      if (numVal < 0n || denVal < 0n) return null;
      const wholeVal = BigInt(wholeStr);
      return reduceFractionBigInt(leadingSign * (wholeVal * denVal + numVal), denVal);
    }
    return reduceFractionBigInt(leadingSign * numVal, denVal);
  }

  // Mixed number: [+-]whole num/den (e.g. "1 1/2", "-2 3/4")
  const mixedMatch = /^([+-])?\s*(\d+)\s+(\d+)\s*\/\s*(\d+)$/.exec(s);
  if (mixedMatch) {
    const sign = mixedMatch[1] === '-' ? -1n : 1n;
    const whole = BigInt(mixedMatch[2]);
    const num = BigInt(mixedMatch[3]);
    const den = BigInt(mixedMatch[4]);
    if (den === 0n) return null;
    return reduceFractionBigInt(sign * (whole * den + num), den);
  }

  // Simple fraction: a/b (e.g. "2/4", "-3 / 5")
  const simpleMatch = /^([+-]?\d+)\s*\/\s*([+-]?\d+)$/.exec(s);
  if (simpleMatch) {
    const num = BigInt(simpleMatch[1]);
    const den = BigInt(simpleMatch[2]);
    return reduceFractionBigInt(num, den);
  }

  // Integer
  const intMatch = /^([+-]?\d+)$/.exec(s);
  if (intMatch) {
    const num = BigInt(intMatch[1]);
    return reduceFractionBigInt(num, 1n);
  }

  return null;
}

export function fractionsEqual(a: ReducedFraction, b: ReducedFraction): boolean {
  return BigInt(a.num) * BigInt(b.den) === BigInt(b.num) * BigInt(a.den);
}

export function formatNumberDisplay(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const clean = Math.abs(value) < 1e-12 ? 0 : value;
  return String(clean);
}

/**
 * Verifies a user's submitted answer against a parsed `CheckCoreSpec`.
 */
export function verifyCheckAnswer(
  spec: CheckCoreSpec,
  userInput: string,
): CheckVerificationResult {
  const raw = typeof userInput === 'string' ? userInput : '';
  const trimmed = raw.trim();

  if (!trimmed) {
    return {
      correct: false,
      empty: true,
      feedback:
        spec.type === 'choice'
          ? 'Выберите один из вариантов ответа.'
          : 'Введите ответ перед проверкой.',
    };
  }

  if (spec.type === 'choice') {
    const expected = String(spec.answer);
    if (raw === expected || trimmed === expected.trim()) {
      return { correct: true, feedback: 'Верно.' };
    }
    return {
      correct: false,
      feedback: 'Пока неверно. Подумайте и попробуйте другой вариант.',
    };
  }

  if (spec.type === 'number') {
    const parsedUser = parseNumberInput(trimmed);
    if (parsedUser === null) {
      return {
        correct: false,
        invalidInput: true,
        feedback: 'Введите число, например 2,5 или -3.',
      };
    }
    const expected = typeof spec.answer === 'number' ? spec.answer : parseNumberInput(spec.answer);
    if (expected === null) {
      return { correct: false, feedback: 'Не удалось сверить ответ.' };
    }
    const tol = spec.tolerance > 0 ? spec.tolerance : DEFAULT_NUMBER_TOLERANCE;
    if (Math.abs(parsedUser - expected) <= tol) {
      return { correct: true, feedback: 'Верно.' };
    }
    return {
      correct: false,
      feedback: 'Пока неверно. Проверьте вычисления и попробуйте ещё раз.',
    };
  }

  if (spec.type === 'fraction') {
    const parsedUser = parseFractionInput(trimmed);
    if (!parsedUser) {
      return {
        correct: false,
        invalidInput: true,
        feedback: 'Введите дробь вида 3/4 или смешанное число 1 1/2.',
      };
    }
    const expected = parseFractionInput(spec.answer);
    if (!expected) {
      return { correct: false, feedback: 'Не удалось сверить ответ.' };
    }
    if (fractionsEqual(parsedUser, expected)) {
      return { correct: true, feedback: 'Верно.' };
    }
    return {
      correct: false,
      feedback: 'Пока неверно. Проверьте дробь и попробуйте ещё раз.',
    };
  }

  // expression
  const parsedUser = parseExpression(trimmed);
  if (!parsedUser.ok) {
    return {
      correct: false,
      invalidInput: true,
      feedback: parsedUser.error || 'Проверьте запись алгебраического выражения.',
    };
  }
  const expected = String(spec.answer);
  if (expressionsEquivalent(trimmed, expected)) {
    return { correct: true, feedback: 'Верно.' };
  }
  return {
    correct: false,
    feedback: 'Выражение не эквивалентно верному ответу. Попробуйте ещё раз.',
  };
}

/**
 * Checks whether the current index permutation matches `[0, 1, ..., length - 1]`.
 */
export function checkOrderSequence(
  currentIndices: readonly number[],
  length: number,
): OrderVerificationResult {
  const total = Math.max(0, Math.trunc(length));
  const positionCorrect: boolean[] = [];
  let correctCount = 0;
  for (let i = 0; i < total; i += 1) {
    const ok = currentIndices[i] === i;
    positionCorrect.push(ok);
    if (ok) correctCount += 1;
  }
  return {
    solved: total > 0 && correctCount === total && currentIndices.length === total,
    positionCorrect,
    correctCount,
    total,
  };
}

// ---------------------------------------------------------------------------
// Minimal safe YAML / key-value fallback parser (when block is not JSON)
// ---------------------------------------------------------------------------

function parseYamlScalar(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === '') return '';
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed === 'null' || trimmed === '~') return null;

  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    if (trimmed[0] === '"') {
      try {
        return JSON.parse(trimmed);
      } catch {
        return trimmed.slice(1, -1);
      }
    }
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }

  if ((trimmed.startsWith('[') && trimmed.endsWith(']')) || (trimmed.startsWith('{') && trimmed.endsWith('}'))) {
    try {
      return JSON.parse(trimmed);
    } catch {
      if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
        const inner = trimmed.slice(1, -1).trim();
        if (!inner) return [];
        return inner.split(',').map((part) => parseYamlScalar(part));
      }
    }
  }

  if (/^[+-]?(?:\d+(?:\.\d+)?)$/.test(trimmed)) {
    const n = Number(trimmed);
    if (Number.isFinite(n)) return n;
  }

  return trimmed;
}

interface YamlLine {
  indent: number;
  text: string;
}

function splitKeyValueLine(text: string): { key: string; rest: string } | null {
  const match = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:(?:\s+(.*)|\s*)$/.exec(text);
  if (!match) return null;
  return { key: match[1], rest: match[2] ?? '' };
}

function parseYamlBlock(lines: YamlLine[], start: number, minIndent: number): { value: unknown; next: number } {
  if (start >= lines.length || lines[start].indent < minIndent) {
    return { value: {}, next: start };
  }
  const baseIndent = lines[start].indent;
  if (lines[start].text.startsWith('- ') || lines[start].text === '-') {
    return parseYamlArray(lines, start, baseIndent);
  }
  return parseYamlObject(lines, start, baseIndent);
}

function parseYamlArray(lines: YamlLine[], start: number, indent: number): { value: unknown[]; next: number } {
  const out: unknown[] = [];
  let i = start;

  while (i < lines.length && lines[i].indent === indent) {
    const line = lines[i];
    if (!(line.text.startsWith('- ') || line.text === '-')) break;

    const afterDash = line.text === '-' ? '' : line.text.slice(2).trim();
    i += 1;

    if (!afterDash) {
      if (i < lines.length && lines[i].indent > indent) {
        const child = parseYamlBlock(lines, i, lines[i].indent);
        out.push(child.value);
        i = child.next;
      } else {
        out.push('');
      }
      continue;
    }

    const kv = splitKeyValueLine(afterDash);
    if (kv) {
      const obj: Record<string, unknown> = {};
      if (kv.rest !== '') {
        obj[kv.key] = parseYamlScalar(kv.rest);
      } else if (i < lines.length && lines[i].indent > indent + 2) {
        const child = parseYamlBlock(lines, i, lines[i].indent);
        obj[kv.key] = child.value;
        i = child.next;
      } else {
        obj[kv.key] = '';
      }

      if (i < lines.length && lines[i].indent > indent) {
        const objIndent = lines[i].indent;
        const restObj = parseYamlObject(lines, i, objIndent);
        Object.assign(obj, restObj.value);
        i = restObj.next;
      }
      out.push(obj);
      continue;
    }

    out.push(parseYamlScalar(afterDash));
  }

  return { value: out, next: i };
}

function parseYamlObject(
  lines: YamlLine[],
  start: number,
  indent: number,
): { value: Record<string, unknown>; next: number } {
  const obj: Record<string, unknown> = {};
  let i = start;

  while (i < lines.length && lines[i].indent === indent) {
    const kv = splitKeyValueLine(lines[i].text);
    if (!kv) {
      throw new Error(`Не удалось разобрать строку: «${lines[i].text.slice(0, 60)}»`);
    }
    i += 1;
    if (kv.rest !== '') {
      obj[kv.key] = parseYamlScalar(kv.rest);
    } else if (i < lines.length && lines[i].indent > indent) {
      const child = parseYamlBlock(lines, i, lines[i].indent);
      obj[kv.key] = child.value;
      i = child.next;
    } else {
      obj[kv.key] = '';
    }
  }

  return { value: obj, next: i };
}

function parseSourceToObject(source: string): { ok: true; data: Record<string, unknown> } | { ok: false; error: string } {
  const trimmed = typeof source === 'string' ? source.trim() : '';
  if (!trimmed) {
    return { ok: false, error: 'Пустой интерактивный блок' };
  }

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, error: 'Ожидается JSON-объект вида { ... }' };
      }
      return { ok: true, data: parsed as Record<string, unknown> };
    } catch {
      return {
        ok: false,
        error: 'Некорректный JSON в интерактивном блоке (проверьте кавычки, запятые и экранирование \\\\ в LaTeX)',
      };
    }
  }

  // Fallback minimal YAML / key-value parser
  const rawLines = trimmed.replace(/\r\n?/g, '\n').split('\n');
  const yamlLines: YamlLine[] = [];
  for (const rawLine of rawLines) {
    const stripped = rawLine.trim();
    if (!stripped || stripped.startsWith('#')) continue;
    const indentMatch = /^( *)/.exec(rawLine.replace(/\t/g, '  '));
    yamlLines.push({
      indent: indentMatch ? indentMatch[1].length : 0,
      text: stripped,
    });
  }

  if (yamlLines.length === 0) {
    return { ok: false, error: 'Пустой интерактивный блок' };
  }

  try {
    const res = parseYamlObject(yamlLines, 0, yamlLines[0].indent);
    if (res.next < yamlLines.length) {
      return { ok: false, error: 'Проверьте отступы и структуру блока' };
    }
    return { ok: true, data: res.value };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Некорректный синтаксис интерактивного блока',
    };
  }
}

// ---------------------------------------------------------------------------
// Strict schema validators
// ---------------------------------------------------------------------------

// Control chars that commonly indicate unescaped JSON LaTeX commands (\frac -> \f, \beta -> \b)
// eslint-disable-next-line no-control-regex
const FORBIDDEN_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function readRequiredText(
  obj: Record<string, unknown>,
  field: string,
  maxLen: number,
  label: string,
): { ok: true; value: string } | { ok: false; error: string } {
  const val = obj[field];
  if (typeof val !== 'string') {
    return { ok: false, error: `Поле «${label}» обязательно и должно быть строкой` };
  }
  if (FORBIDDEN_CONTROL_RE.test(val)) {
    return {
      ok: false,
      error: `В поле «${label}» найден управляющий символ (экранируйте \\\\ в формулах LaTeX внутри JSON)`,
    };
  }
  const trimmed = val.trim();
  if (!trimmed) {
    return { ok: false, error: `Поле «${label}» не должно быть пустым` };
  }
  if (trimmed.length > maxLen) {
    return { ok: false, error: `Поле «${label}» превышает допустимую длину (${maxLen})` };
  }
  return { ok: true, value: trimmed };
}

function readOptionalText(
  obj: Record<string, unknown>,
  field: string,
  maxLen: number,
  label: string,
): { ok: true; value: string | undefined } | { ok: false; error: string } {
  const val = obj[field];
  if (val === undefined || val === null) return { ok: true, value: undefined };
  if (typeof val !== 'string') {
    return { ok: false, error: `Поле «${label}» должно быть строкой` };
  }
  if (FORBIDDEN_CONTROL_RE.test(val)) {
    return {
      ok: false,
      error: `В поле «${label}» найден управляющий символ (экранируйте \\\\ в формулах LaTeX внутри JSON)`,
    };
  }
  const trimmed = val.trim();
  if (!trimmed) return { ok: true, value: undefined };
  if (trimmed.length > maxLen) {
    return { ok: false, error: `Поле «${label}» превышает допустимую длину (${maxLen})` };
  }
  return { ok: true, value: trimmed };
}

function validateCheckCore(
  obj: Record<string, unknown>,
  contextPrefix = '',
): { ok: true; spec: CheckCoreSpec } | { ok: false; error: string } {
  const pfx = contextPrefix ? `${contextPrefix}: ` : '';

  const promptRes = readRequiredText(obj, 'prompt', 2000, 'prompt');
  if (!promptRes.ok) return { ok: false, error: `${pfx}${promptRes.error}` };

  const typeRaw = obj.type;
  if (typeof typeRaw !== 'string' || !CHECK_TYPES.has(typeRaw)) {
    return {
      ok: false,
      error: `${pfx}Поле «type» должно быть одним из: choice, number, fraction, expression`,
    };
  }
  const type = typeRaw as CheckAnswerType;

  const hintRes = readOptionalText(obj, 'hint', 1000, 'hint');
  if (!hintRes.ok) return { ok: false, error: `${pfx}${hintRes.error}` };

  const explainRes = readOptionalText(obj, 'explain', 2000, 'explain');
  if (!explainRes.ok) return { ok: false, error: `${pfx}${explainRes.error}` };

  let tolerance = DEFAULT_NUMBER_TOLERANCE;
  if (obj.tolerance !== undefined) {
    if (typeof obj.tolerance !== 'number' || !Number.isFinite(obj.tolerance) || obj.tolerance <= 0 || obj.tolerance > 1e3) {
      return { ok: false, error: `${pfx}Поле «tolerance» должно быть положительным числом` };
    }
    tolerance = obj.tolerance;
  }

  let variables: string[] | undefined;
  if (obj.variables !== undefined) {
    if (
      !Array.isArray(obj.variables) ||
      obj.variables.length > 12 ||
      obj.variables.some((v) => typeof v !== 'string' || !v.trim() || v.trim().length > 16 || FORBIDDEN_CONTROL_RE.test(v))
    ) {
      return { ok: false, error: `${pfx}Поле «variables» должно быть массивом коротких строк` };
    }
    const cleanedVars = obj.variables.map((v) => (v as string).trim());
    if (cleanedVars.length > 0) variables = cleanedVars;
  }

  if (type === 'choice') {
    if (!Array.isArray(obj.options) || obj.options.length < 2 || obj.options.length > 8) {
      return { ok: false, error: `${pfx}Для типа choice нужно от 2 до 8 вариантов в «options»` };
    }
    const cleanedOptions: string[] = [];
    const seen = new Set<string>();
    for (const opt of obj.options) {
      if (typeof opt !== 'string' || FORBIDDEN_CONTROL_RE.test(opt)) {
        return { ok: false, error: `${pfx}Каждый вариант в «options» должен быть корректной строкой` };
      }
      const clean = opt.trim();
      if (!clean || clean.length > 400) {
        return { ok: false, error: `${pfx}Варианты в «options» не должны быть пустыми или длиннее 400 символов` };
      }
      if (seen.has(clean)) {
        return { ok: false, error: `${pfx}Варианты в «options» не должны повторяться` };
      }
      seen.add(clean);
      cleanedOptions.push(clean);
    }

    if (typeof obj.answer !== 'string' || FORBIDDEN_CONTROL_RE.test(obj.answer)) {
      return { ok: false, error: `${pfx}Для типа choice поле «answer» должно быть строкой из «options»` };
    }
    const ansClean = obj.answer.trim();
    if (!seen.has(ansClean)) {
      return { ok: false, error: `${pfx}Ответ «answer» должен точно совпадать с одним из вариантов «options»` };
    }

    return {
      ok: true,
      spec: {
        prompt: promptRes.value,
        type,
        options: cleanedOptions,
        answer: ansClean,
        displayAnswer: ansClean,
        tolerance,
        ...(hintRes.value ? { hint: hintRes.value } : {}),
        ...(explainRes.value ? { explain: explainRes.value } : {}),
      },
    };
  }

  if (type === 'number') {
    if (typeof obj.answer === 'string' && FORBIDDEN_CONTROL_RE.test(obj.answer)) {
      return { ok: false, error: `${pfx}В поле «answer» найден управляющий символ` };
    }
    const parsedNum = parseNumberInput(obj.answer);
    if (parsedNum === null) {
      return { ok: false, error: `${pfx}Для типа number поле «answer» должно быть конечным числом` };
    }
    return {
      ok: true,
      spec: {
        prompt: promptRes.value,
        type,
        answer: parsedNum,
        displayAnswer: formatNumberDisplay(parsedNum),
        tolerance,
        ...(hintRes.value ? { hint: hintRes.value } : {}),
        ...(explainRes.value ? { explain: explainRes.value } : {}),
      },
    };
  }

  if (type === 'fraction') {
    if (typeof obj.answer === 'string' && FORBIDDEN_CONTROL_RE.test(obj.answer)) {
      return { ok: false, error: `${pfx}В поле «answer» найден управляющий символ` };
    }
    const parsedFrac = parseFractionInput(obj.answer);
    if (!parsedFrac) {
      return { ok: false, error: `${pfx}Для типа fraction укажите ответ вида 3/4 или 1 1/2` };
    }
    const canonical =
      typeof obj.answer === 'string' && obj.answer.trim()
        ? obj.answer.trim()
        : parsedFrac.den === 1
          ? String(parsedFrac.num)
          : `${parsedFrac.num}/${parsedFrac.den}`;
    return {
      ok: true,
      spec: {
        prompt: promptRes.value,
        type,
        answer: canonical,
        displayAnswer: canonical,
        tolerance,
        ...(hintRes.value ? { hint: hintRes.value } : {}),
        ...(explainRes.value ? { explain: explainRes.value } : {}),
      },
    };
  }

  // expression
  if (typeof obj.answer !== 'string' || FORBIDDEN_CONTROL_RE.test(obj.answer)) {
    return { ok: false, error: `${pfx}Для типа expression поле «answer» должно быть строкой-выражением` };
  }
  const ansExpr = obj.answer.trim();
  if (!ansExpr || ansExpr.length > 500) {
    return { ok: false, error: `${pfx}Эталонное выражение «answer» не должно быть пустым или длиннее 500 символов` };
  }
  const parsedExpr = parseExpression(ansExpr);
  if (!parsedExpr.ok) {
    return { ok: false, error: `${pfx}Некорректное выражение в «answer»: ${parsedExpr.error}` };
  }

  return {
    ok: true,
    spec: {
      prompt: promptRes.value,
      type,
      answer: ansExpr,
      displayAnswer: ansExpr,
      tolerance,
      ...(variables ? { variables } : {}),
      ...(hintRes.value ? { hint: hintRes.value } : {}),
      ...(explainRes.value ? { explain: explainRes.value } : {}),
    },
  };
}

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

function parseExploreCondition(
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
      for (const exprText of chain.exprs) {
        const parsed = parseExpression(exprText);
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
 * Safely evaluates an `explore` block's goal condition against the current slider values.
 */
export function evaluateExploreGoal(
  goal: ExploreGoalSpec,
  scope: Record<string, number>,
): boolean {
  const tol = goal.tolerance > 0 ? goal.tolerance : DEFAULT_GOAL_TOLERANCE;
  for (const conjunction of goal.clauses) {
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

// ---------------------------------------------------------------------------
// Explore helpers (sliders, ticks, curve sampling, points, readouts)
// ---------------------------------------------------------------------------

function stripLeadingFnAssignment(raw: string): string {
  const trimmed = raw.trim();
  const m = /^(?:y|f\s*\(\s*x\s*\)|g\s*\(\s*x\s*\)|h\s*\(\s*x\s*\))\s*=\s*(.+)$/i.exec(trimmed);
  return m ? m[1].trim() : trimmed;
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

function computeDefaultStep(min: number, max: number): number {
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

export function formatExploreTick(n: number): string {
  if (Math.abs(n) < 1e-10) return '0';
  const rounded = Math.round(n * 1e6) / 1e6;
  return String(rounded);
}

export function computeExploreTicks(min: number, max: number, maxTicks = 10): number[] {
  const span = max - min;
  if (!Number.isFinite(span) || span <= 0) return [];
  const roughStep = span / Math.max(4, Math.min(maxTicks, 8));
  const magnitude = Math.pow(10, Math.floor(Math.log10(roughStep)));
  const normalized = roughStep / magnitude;

  let niceNormalized = 1;
  if (normalized <= 1.2) niceNormalized = 1;
  else if (normalized <= 2.4) niceNormalized = 2;
  else if (normalized <= 5.5) niceNormalized = 5;
  else niceNormalized = 10;

  const step = niceNormalized * magnitude;
  const first = Math.ceil(min / step - 1e-9) * step;
  const ticks: number[] = [];

  for (let v = first; v <= max + step * 1e-6 && ticks.length < 32; v += step) {
    const clean = Math.abs(v) < step * 1e-6 ? 0 : Math.round(v * 1e9) / 1e9;
    if (clean >= min - 1e-9 && clean <= max + 1e-9) {
      ticks.push(clean);
    }
  }
  return ticks;
}

/**
 * Samples a parameterized function `ast` across `xRange` with `{ ...scope, x }`,
 * splitting polylines cleanly at NaN, domain holes, vertical asymptotes, and frame exits.
 */
export function sampleExploreFunction(
  ast: ExpressionAst,
  xRange: [number, number],
  yRange: [number, number],
  scope: Record<string, number>,
  steps = DEFAULT_SAMPLE_STEPS,
): Array<Array<[number, number]>> {
  const [xMin, xMax] = xRange;
  const [yMin, yMax] = yRange;
  const ySpan = yMax - yMin;
  const clipLow = yMin - ySpan * 0.4;
  const clipHigh = yMax + ySpan * 0.4;
  const jumpThreshold = ySpan * 1.45;
  const count = Math.max(32, Math.min(600, Math.trunc(steps)));

  const polylines: Array<Array<[number, number]>> = [];
  let current: Array<[number, number]> = [];
  let prevX: number | null = null;
  let prevY: number | null = null;
  const evalScope: Record<string, number> = { ...scope };

  const flush = () => {
    if (current.length >= 2) {
      polylines.push(current);
    }
    current = [];
  };

  for (let i = 0; i <= count; i += 1) {
    const x = xMin + ((xMax - xMin) * i) / count;
    evalScope.x = x;
    const y = evaluateExpression(ast, evalScope);

    if (!Number.isFinite(y)) {
      flush();
      prevX = null;
      prevY = null;
      continue;
    }

    const inExtendedFrame = y >= clipLow && y <= clipHigh;
    const prevInFrame = prevY !== null && prevY >= clipLow && prevY <= clipHigh;

    if (prevY !== null && prevX !== null && Math.abs(y - prevY) > jumpThreshold) {
      flush();
    }

    if (inExtendedFrame) {
      if (current.length === 0 && prevX !== null && prevY !== null && !prevInFrame) {
        if (Math.abs(y - prevY) <= jumpThreshold) {
          const boundY = prevY < clipLow ? clipLow : clipHigh;
          const denom = y - prevY;
          if (Math.abs(denom) > 1e-12) {
            const t = Math.max(0, Math.min(1, (boundY - prevY) / denom));
            current.push([prevX + (x - prevX) * t, boundY]);
          }
        }
      }
      current.push([x, y]);
    } else {
      if (current.length > 0 && prevX !== null && prevY !== null && prevInFrame) {
        if (Math.abs(y - prevY) <= jumpThreshold) {
          const boundY = y < clipLow ? clipLow : clipHigh;
          const denom = y - prevY;
          if (Math.abs(denom) > 1e-12) {
            const t = Math.max(0, Math.min(1, (boundY - prevY) / denom));
            current.push([prevX + (x - prevX) * t, boundY]);
          }
        }
      }
      flush();
    }

    prevX = x;
    prevY = y;
  }

  flush();
  return polylines;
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

export function evaluateExploreReadout(
  readout: ExploreReadoutSpec,
  scope: Record<string, number>,
): number {
  return evaluateExpression(readout.ast, scope);
}

// ---------------------------------------------------------------------------
// Per-block parsers
// ---------------------------------------------------------------------------

export function parseCheckBlock(source: string): ParsedCheckBlock | InteractiveParseError {
  const raw = parseSourceToObject(source);
  if (!raw.ok) return { ok: false, kind: 'check', error: raw.error };

  const titleRes = readOptionalText(raw.data, 'title', 160, 'title');
  if (!titleRes.ok) return { ok: false, kind: 'check', error: titleRes.error };

  const core = validateCheckCore(raw.data);
  if (!core.ok) return { ok: false, kind: 'check', error: core.error };

  return {
    ok: true,
    kind: 'check',
    ...(titleRes.value ? { title: titleRes.value } : {}),
    ...core.spec,
  };
}

export function parseStepsBlock(source: string): ParsedStepsBlock | InteractiveParseError {
  const raw = parseSourceToObject(source);
  if (!raw.ok) return { ok: false, kind: 'steps', error: raw.error };

  const titleRes = readOptionalText(raw.data, 'title', 160, 'title');
  if (!titleRes.ok) return { ok: false, kind: 'steps', error: titleRes.error };

  const promptRes = readOptionalText(raw.data, 'prompt', 2000, 'prompt');
  if (!promptRes.ok) return { ok: false, kind: 'steps', error: promptRes.error };

  const rawSteps = raw.data.steps;
  if (!Array.isArray(rawSteps) || rawSteps.length < 2 || rawSteps.length > 12) {
    return {
      ok: false,
      kind: 'steps',
      error: 'Поле «steps» должно быть массивом от 2 до 12 шагов',
    };
  }

  const steps: StepItemSpec[] = [];
  for (let i = 0; i < rawSteps.length; i += 1) {
    const item = rawSteps[i];
    if (!isRecord(item)) {
      return { ok: false, kind: 'steps', error: `Шаг ${i + 1} должен быть объектом` };
    }
    const stepTitle = readOptionalText(item, 'title', 160, `steps[${i}].title`);
    if (!stepTitle.ok) return { ok: false, kind: 'steps', error: stepTitle.error };

    const bodyRes = readRequiredText(item, 'body', 2000, `steps[${i}].body`);
    if (!bodyRes.ok) return { ok: false, kind: 'steps', error: bodyRes.error };

    let microCheck: CheckCoreSpec | undefined;
    if (item.check !== undefined && item.check !== null) {
      if (!isRecord(item.check)) {
        return {
          ok: false,
          kind: 'steps',
          error: `Шаг ${i + 1}: поле «check» должно быть объектом`,
        };
      }
      const validated = validateCheckCore(item.check, `Шаг ${i + 1}`);
      if (!validated.ok) return { ok: false, kind: 'steps', error: validated.error };
      microCheck = validated.spec;
    }

    steps.push({
      ...(stepTitle.value ? { title: stepTitle.value } : {}),
      body: bodyRes.value,
      ...(microCheck ? { check: microCheck } : {}),
    });
  }

  return {
    ok: true,
    kind: 'steps',
    ...(titleRes.value ? { title: titleRes.value } : {}),
    ...(promptRes.value ? { prompt: promptRes.value } : {}),
    steps,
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

      const expr = stripLeadingFnAssignment(fnRaw);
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

export function parseOrderBlock(source: string): ParsedOrderBlock | InteractiveParseError {
  const raw = parseSourceToObject(source);
  if (!raw.ok) return { ok: false, kind: 'order', error: raw.error };

  const titleRes = readOptionalText(raw.data, 'title', 160, 'title');
  if (!titleRes.ok) return { ok: false, kind: 'order', error: titleRes.error };

  const promptRes = readRequiredText(raw.data, 'prompt', 2000, 'prompt');
  if (!promptRes.ok) return { ok: false, kind: 'order', error: promptRes.error };

  const hintRes = readOptionalText(raw.data, 'hint', 1000, 'hint');
  if (!hintRes.ok) return { ok: false, kind: 'order', error: hintRes.error };

  const explainRes = readOptionalText(raw.data, 'explain', 2000, 'explain');
  if (!explainRes.ok) return { ok: false, kind: 'order', error: explainRes.error };

  const rawItems = raw.data.items;
  if (!Array.isArray(rawItems) || rawItems.length < 3 || rawItems.length > 8) {
    return {
      ok: false,
      kind: 'order',
      error: 'Поле «items» должно содержать от 3 до 8 шагов в правильном порядке',
    };
  }

  const items: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < rawItems.length; i += 1) {
    const it = rawItems[i];
    if (typeof it !== 'string' || FORBIDDEN_CONTROL_RE.test(it)) {
      return { ok: false, kind: 'order', error: `Элемент items[${i}] должен быть корректной строкой` };
    }
    const clean = it.trim();
    if (!clean || clean.length > 400) {
      return { ok: false, kind: 'order', error: `Элемент items[${i}] не должен быть пустым или длиннее 400 символов` };
    }
    if (seen.has(clean)) {
      return { ok: false, kind: 'order', error: 'Пункты в «items» не должны повторяться' };
    }
    seen.add(clean);
    items.push(clean);
  }

  return {
    ok: true,
    kind: 'order',
    ...(titleRes.value ? { title: titleRes.value } : {}),
    prompt: promptRes.value,
    items,
    ...(hintRes.value ? { hint: hintRes.value } : {}),
    ...(explainRes.value ? { explain: explainRes.value } : {}),
  };
}

export function parseMatchBlock(source: string): ParsedMatchBlock | InteractiveParseError {
  const raw = parseSourceToObject(source);
  if (!raw.ok) return { ok: false, kind: 'match', error: raw.error };

  const titleRes = readOptionalText(raw.data, 'title', 160, 'title');
  if (!titleRes.ok) return { ok: false, kind: 'match', error: titleRes.error };

  const promptRes = readRequiredText(raw.data, 'prompt', 2000, 'prompt');
  if (!promptRes.ok) return { ok: false, kind: 'match', error: promptRes.error };

  const hintRes = readOptionalText(raw.data, 'hint', 1000, 'hint');
  if (!hintRes.ok) return { ok: false, kind: 'match', error: hintRes.error };

  const explainRes = readOptionalText(raw.data, 'explain', 2000, 'explain');
  if (!explainRes.ok) return { ok: false, kind: 'match', error: explainRes.error };

  const rawPairs = raw.data.pairs;
  if (!Array.isArray(rawPairs) || rawPairs.length < 3 || rawPairs.length > 6) {
    return {
      ok: false,
      kind: 'match',
      error: 'Поле «pairs» должно содержать от 3 до 6 пар { left, right }',
    };
  }

  const pairs: MatchPairSpec[] = [];
  const seenLeft = new Set<string>();
  const seenRight = new Set<string>();

  for (let i = 0; i < rawPairs.length; i += 1) {
    const p = rawPairs[i];
    if (!isRecord(p)) {
      return { ok: false, kind: 'match', error: `Пара pairs[${i}] должна быть объектом { left, right }` };
    }
    const leftRes = readRequiredText(p, 'left', 300, `pairs[${i}].left`);
    if (!leftRes.ok) return { ok: false, kind: 'match', error: leftRes.error };
    const rightRes = readRequiredText(p, 'right', 300, `pairs[${i}].right`);
    if (!rightRes.ok) return { ok: false, kind: 'match', error: rightRes.error };

    if (seenLeft.has(leftRes.value)) {
      return { ok: false, kind: 'match', error: 'Левые элементы пар «pairs» не должны повторяться' };
    }
    if (seenRight.has(rightRes.value)) {
      return { ok: false, kind: 'match', error: 'Правые элементы пар «pairs» не должны повторяться' };
    }
    seenLeft.add(leftRes.value);
    seenRight.add(rightRes.value);
    pairs.push({ left: leftRes.value, right: rightRes.value });
  }

  return {
    ok: true,
    kind: 'match',
    ...(titleRes.value ? { title: titleRes.value } : {}),
    prompt: promptRes.value,
    pairs,
    ...(hintRes.value ? { hint: hintRes.value } : {}),
    ...(explainRes.value ? { explain: explainRes.value } : {}),
  };
}

/**
 * Strictly parses and validates an interactive fenced Markdown block.
 * Never throws; returns `{ ok: false, kind, error }` on invalid JSON/YAML or schema violations.
 */
export function parseInteractiveBlock(
  kind: InteractiveKind,
  source: string,
): ParsedInteractiveBlock {
  switch (kind) {
    case 'check':
      return parseCheckBlock(source);
    case 'steps':
      return parseStepsBlock(source);
    case 'explore':
      return parseExploreBlock(source);
    case 'order':
      return parseOrderBlock(source);
    case 'match':
      return parseMatchBlock(source);
    case 'geometry-interactive': {
      const parsed = parseGeometryBlock(source);
      return parsed.ok ? { ok: true, kind, ...parsed.value } : { ...parsed, kind };
    }
  }
}
