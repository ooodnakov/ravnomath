import { expressionToLatex, parseExpression } from '../../shared/math/expression';
import { formatIntervalLatex, parseIntervalSet } from '../../shared/math/interval';
import type { SelfCheck } from '../types';
import type { GrammaticalGender, SubmissionStatus } from './teacherTypes';

export const SUBMISSION_STATUS_LABELS: Record<SubmissionStatus, string> = {
  submitted: 'Ждёт проверки',
  in_review: 'Проверяется',
  needs_revision: 'На доработке',
  reviewed: 'Проверено',
};

const SELF_CHECK_BY_GENDER: Record<GrammaticalGender, Record<SelfCheck, string>> = {
  female: {
    alone: 'Сама',
    hint: 'С подсказкой',
    stuck: 'Не поняла',
  },
  male: {
    alone: 'Сам',
    hint: 'С подсказкой',
    stuck: 'Не понял',
  },
  neutral: {
    alone: 'Самостоятельно',
    hint: 'С подсказкой',
    stuck: 'Не получилось',
  },
};

export function formatStudentSelfCheck(
  selfCheck: SelfCheck,
  gender?: GrammaticalGender,
): string {
  const table =
    gender === 'female' || gender === 'male' || gender === 'neutral'
      ? SELF_CHECK_BY_GENDER[gender]
      : SELF_CHECK_BY_GENDER.neutral;
  return table[selfCheck];
}

const CYRILLIC_RE = /[А-Яа-яЁё]/;
const PLAIN_NUMBER_LIST_RE = /^[+-]?\d+(?:[.,]\d+)?(?:\s*;\s*[+-]?\d+(?:[.,]\d+)?)*$/;
const MATH_FUNCTION_RE =
  /\b(?:sqrt|cbrt|abs|sin|cos|tan|tg|cot|ctg|arcsin|asin|arccos|acos|arctan|atan|arctg|arccot|acot|arcctg|ln|log|lg|exp|pi|infty)\b/i;
const FORMULA_SYNTAX_RE = /[\^_\\]|<=|>=|!=|≤|≥|≠|±|√|∞|∪/;
const FRACTION_RE = /[0-9a-zA-Z)\]}]\s*\/\s*[0-9a-zA-Z(\[{]/;
const ALGEBRAIC_VAR_EXPR_RE =
  /(?:[a-zA-Z]\s*[+\-*/=<>^_]|[+\-*/=<>^_]\s*[a-zA-Z]|\d\s*[a-zA-Z](?![a-zA-Z])|[a-zA-Z]\s*\()/;
const NON_MATH_ENGLISH_WORD_RE = /\b[a-zA-Z]{4,}\b/g;

function hasPlainEnglishProse(text: string): boolean {
  const matches = text.match(NON_MATH_ENGLISH_WORD_RE);
  if (!matches) return false;
  return matches.some((word) => !MATH_FUNCTION_RE.test(word));
}

function looksLikeRawMath(trimmed: string): boolean {
  if (!trimmed) return false;
  if (CYRILLIC_RE.test(trimmed)) return false;
  if (PLAIN_NUMBER_LIST_RE.test(trimmed)) return false;
  if (trimmed.includes('\\')) return true;
  if (hasPlainEnglishProse(trimmed)) return false;
  if (FORMULA_SYNTAX_RE.test(trimmed)) return true;
  if (FRACTION_RE.test(trimmed)) return true;
  if (MATH_FUNCTION_RE.test(trimmed)) return true;
  if (ALGEBRAIC_VAR_EXPR_RE.test(trimmed)) return true;
  return false;
}

function normalizeRawLatexFragment(raw: string): string {
  return raw
    .replace(/<=/g, '\\le ')
    .replace(/>=/g, '\\ge ')
    .replace(/!=/g, '\\ne ')
    .replace(/≤/g, '\\le ')
    .replace(/≥/g, '\\ge ')
    .replace(/≠/g, '\\ne ')
    .replace(/±/g, '\\pm ')
    .replace(/∞/g, '\\infty')
    .replace(/∪/g, '\\cup ')
    .replace(/([_^])\(([^()]+)\)/g, '$1{$2}')
    .replace(/([_^])(-?[0-9]{2,}|-[0-9a-zA-Z]+)/g, '$1{$2}');
}

/**
 * Prepares an answer string for `<MathText>` so raw TeX/algebraic expressions
 * like `1001^{1001} + 999^{999}`, `1001^1001 + 999^999`, `x^7`, or
 * `4x^2 + 12x + 9` render via KaTeX while preserving Russian prose, plain
 * numbers, and strings that already contain `$...$` delimiters.
 */
export function formatMathAnswerForDisplay(raw: string): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return raw;
  if (trimmed.includes('$')) return raw;
  if (!looksLikeRawMath(trimmed)) return raw;

  if (/[(\[]/.test(trimmed) && /[)\]]/.test(trimmed) && (trimmed.includes(';') || /[∞∪]|\\infty|\\cup/.test(trimmed))) {
    const interval = parseIntervalSet(trimmed);
    if (interval.ok) {
      return `$${formatIntervalLatex(interval)}$`;
    }
  }

  if (!trimmed.includes('\\') && !trimmed.includes('{') && !trimmed.includes('}')) {
    if (trimmed.includes(';')) {
      const parts = trimmed.split(';').map((part) => part.trim());
      if (parts.length > 1 && parts.every((part) => part.length > 0 && parseExpression(part).ok)) {
        return parts.map((part) => `$${expressionToLatex(part)}$`).join('; ');
      }
    }

    const parsed = parseExpression(trimmed);
    if (parsed.ok) {
      return `$${expressionToLatex(trimmed)}$`;
    }
  }

  return `$${normalizeRawLatexFragment(trimmed)}$`;
}
