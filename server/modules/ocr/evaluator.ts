import type { FlattenedQuestion } from '../../../lib.ts';
import { expressionsEquivalent } from '../../../shared/math/expression.ts';

const PLAIN_MIXED_FRAC_RE = /^([+-])?\s*(\d+)\s+(\d+)\s*\/\s*(\d+)$/;
const LATEX_MIXED_FRAC_RE =
  /^([+-])?\s*(\d+)\s*\\(?:d|t)?frac\s*\{\s*(\d+)\s*\}\s*\{\s*(\d+)\s*\}$/;
const FRACTION_TEXT_RE = /^([+-])?\s*(\d+)\s*\/\s*([+-]?\d+)$/;
const LATEX_FRAC_RE =
  /^([+-])?\s*\\(?:d|t)?frac\s*\{\s*([+-]?\d[\d ]*)\s*\}\s*\{\s*([+-]?\d[\d ]*)\s*\}$/;

function stripMathWrappers(raw: string): string {
  let s = raw.trim();
  if (s.startsWith('$$') && s.endsWith('$$') && s.length >= 4) {
    s = s.slice(2, -2).trim();
  } else if (s.startsWith('$') && s.endsWith('$') && s.length >= 2) {
    s = s.slice(1, -1).trim();
  } else if (s.startsWith('\\(') && s.endsWith('\\)') && s.length >= 4) {
    s = s.slice(2, -2).trim();
  } else if (s.startsWith('\\[') && s.endsWith('\\]') && s.length >= 4) {
    s = s.slice(2, -2).trim();
  }
  s = s.replace(/^\\displaystyle\s*/, '').trim();
  s = s.replace(/[.;]+$/, '').trim();
  return s;
}

function stripNumericAnswerPrefix(raw: string): string {
  let s = stripMathWrappers(raw);
  s = s.replace(/^(?:ответ|answer)\s*[:=—–-]?\s*/i, '').trim();
  s = stripMathWrappers(s);
  s = s.replace(/^[a-zA-Zа-яА-ЯёЁ](?:_\{?\d+\}?)?\s*=\s*/, '').trim();
  return stripMathWrappers(s);
}

function normalizeNumericSpacingAndSigns(raw: string): string {
  return raw
    .replace(/[\u2212\u2013]/g, '-')
    .replace(/\\(?:[,;:! ]|quad|qquad)|[~]/g, ' ')
    .replace(/[\u00a0\u2000-\u200b\u202f\u205f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseFractionLike(raw: string): { numerator: number; denominator: number } | null {
  const s = normalizeNumericSpacingAndSigns(stripNumericAnswerPrefix(raw));
  if (!s) return null;

  const latexMixed = LATEX_MIXED_FRAC_RE.exec(s);
  if (latexMixed) {
    const sign = latexMixed[1] === '-' ? -1 : 1;
    const whole = Number(latexMixed[2]);
    const num = Number(latexMixed[3]);
    const den = Number(latexMixed[4]);
    const totalNum = sign * (whole * den + num);
    if (Number.isSafeInteger(totalNum) && Number.isSafeInteger(den) && den > 0) {
      return { numerator: totalNum, denominator: den };
    }
    return null;
  }

  const plainMixed = PLAIN_MIXED_FRAC_RE.exec(s);
  if (plainMixed) {
    const sign = plainMixed[1] === '-' ? -1 : 1;
    const whole = Number(plainMixed[2]);
    const num = Number(plainMixed[3]);
    const den = Number(plainMixed[4]);
    const totalNum = sign * (whole * den + num);
    if (Number.isSafeInteger(totalNum) && Number.isSafeInteger(den) && den > 0) {
      return { numerator: totalNum, denominator: den };
    }
    return null;
  }

  const tex = LATEX_FRAC_RE.exec(s);
  if (tex) {
    const sign = tex[1] === '-' ? -1 : 1;
    const num = sign * Number(tex[2].replace(/\s+/g, ''));
    const den = Number(tex[3].replace(/\s+/g, ''));
    if (Number.isSafeInteger(num) && Number.isSafeInteger(den) && den !== 0) {
      return { numerator: num, denominator: den };
    }
    return null;
  }

  const plain = FRACTION_TEXT_RE.exec(s);
  if (plain) {
    const sign = plain[1] === '-' ? -1 : 1;
    const num = sign * Number(plain[2]);
    const den = Number(plain[3]);
    if (Number.isSafeInteger(num) && Number.isSafeInteger(den) && den !== 0) {
      return { numerator: num, denominator: den };
    }
    return null;
  }
  return null;
}

function parseNumberLike(raw: string): number | null {
  const s = normalizeNumericSpacingAndSigns(stripNumericAnswerPrefix(raw));
  if (!s) return null;
  const frac = parseFractionLike(s);
  if (frac) {
    const n = frac.numerator / frac.denominator;
    return Number.isFinite(n) ? n : null;
  }
  const cleaned = s.replace(/,/g, '.').replace(/\s+/g, '');
  if (!cleaned) return null;
  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(cleaned)) {
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * Evaluates a worker-extracted answer string against the authoritative server-side
 * question key. Returns `true`, `false`, or `null` when non-auto-gradable or unparseable.
 */
export function evaluateExtractedAnswer(
  q: FlattenedQuestion,
  extractedAnswer: string | null | undefined,
): boolean | null {
  if (typeof extractedAnswer !== 'string' || !extractedAnswer.trim()) return null;
  if (q.type === 'open') return null;

  if (q.type === 'number') {
    if (typeof q.answer !== 'number' || !Number.isFinite(q.answer)) return null;
    const parsed = parseNumberLike(extractedAnswer);
    if (parsed === null) return null;
    return Math.abs(parsed - q.answer) <= 1e-8;
  }

  if (q.type === 'fraction') {
    if (typeof q.answer !== 'string') return null;
    const expected = parseFractionLike(q.answer);
    const actual = parseFractionLike(extractedAnswer);
    if (!expected || !actual) return null;
    return (
      BigInt(actual.numerator) * BigInt(expected.denominator) ===
      BigInt(expected.numerator) * BigInt(actual.denominator)
    );
  }

  if (q.type === 'expression') {
    const expected = typeof q.answer === 'string' ? q.answer : q.correct;
    if (typeof expected !== 'string' || !expected.trim()) return null;
    const cleaned = stripMathWrappers(extractedAnswer);
    if (!cleaned || cleaned.length > 500) return null;
    if (expressionsEquivalent(cleaned, expected)) return true;
    const canon = (s: string) =>
      stripMathWrappers(s)
        .replace(/\\cdot/g, '*')
        .replace(/\^\{([^{}]+)\}/g, '^$1')
        .replace(/\s+/g, '');
    return canon(cleaned) === canon(expected);
  }

  if (q.type === 'choice') {
    if (typeof q.answer !== 'string') return null;
    const rawTrim = extractedAnswer.trim();
    if (rawTrim === q.answer) return true;
    const normExtracted = stripMathWrappers(rawTrim).replace(/\s+/g, '');
    const normAnswer = stripMathWrappers(q.answer).replace(/\s+/g, '');
    return normExtracted === normAnswer;
  }

  return null;
}
