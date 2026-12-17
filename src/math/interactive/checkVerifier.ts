import { expressionsEquivalent, parseExpression } from '../expression.ts';
import { CHECK_TYPES, DEFAULT_NUMBER_TOLERANCE } from './types.ts';
import type {
  CheckAnswerType,
  CheckCoreSpec,
  CheckVerificationResult,
  OrderVerificationResult,
  ReducedFraction,
} from './types.ts';
import {
  FORBIDDEN_CONTROL_RE,
  readOptionalText,
  readRequiredText,
} from './yamlMini.ts';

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

export function validateCheckCore(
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
