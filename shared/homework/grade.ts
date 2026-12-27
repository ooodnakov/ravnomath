import { expressionsEquivalent } from '../math/expression.ts';
import { intervalsEquivalent } from '../math/interval.ts';
import { flattenQuestions } from './sanitize.ts';
import {
  isRecord,
  parseFraction,
  type AnswerValue,
  type FlattenedQuestion,
  type GradeOptions,
  type GradeResult,
  type HomeworkLike,
  type HomeworkQuestion,
} from './types.ts';

function canonicalNumberSet(nums: readonly number[]): number[] {
  const sorted = [...nums].sort((a, b) => a - b);
  const out: number[] = [];
  for (const n of sorted) {
    if (out.length === 0 || Math.abs(n - out[out.length - 1]) > 1e-8) {
      out.push(n);
    }
  }
  return out;
}

export function grade(
  h: HomeworkLike | ReadonlyArray<HomeworkQuestion | FlattenedQuestion>,
  answers: Record<string, unknown> | null | undefined,
  skipped: unknown = [],
  options: GradeOptions = {},
): GradeResult {
  if (!Array.isArray(skipped)) return { error: 'Некорректные данные' };
  const allowBlank = Boolean(options.allowBlank);
  const questions = flattenQuestions(h);
  const known = new Set(questions.map((q) => q.id));
  const skip = [...new Set(skipped.filter((id): id is string => typeof id === 'string' && known.has(id)))];
  const skipSet = new Set(skip);
  const clean: Record<string, AnswerValue> = {};
  const results: Record<string, boolean | null> = {};

  for (const q of questions) {
    if (skipSet.has(q.id)) {
      results[q.id] = null;
      continue;
    }
    const value = answers && Object.prototype.hasOwnProperty.call(answers, q.id) ? answers[q.id] : undefined;
    if (q.type === 'open') {
      if (value === undefined || value === null) {
        if (allowBlank) {
          clean[q.id] = '';
          results[q.id] = null;
          continue;
        }
        return { error: 'Ответьте на все задания перед отправкой' };
      }
      if (typeof value !== 'string' || value.length > 10000) {
        return { error: 'Текстовый ответ должен быть строкой до 10000 символов' };
      }
      clean[q.id] = value.trim();
      results[q.id] = null;
      continue;
    }
    if (value === undefined || value === null || value === '') {
      if (allowBlank) {
        results[q.id] = null;
        continue;
      }
      return { error: 'Ответьте на все задания перед отправкой' };
    }
    if (q.type === 'choice') {
      if (typeof value !== 'string' || !Array.isArray(q.options) || !q.options.includes(value)) {
        return { error: 'Выберите один из предложенных вариантов' };
      }
      clean[q.id] = value;
      results[q.id] = value === q.answer;
    } else if (q.type === 'multi_choice') {
      if (!Array.isArray(value) || !Array.isArray(q.options)) {
        return { error: 'Выберите один или несколько из предложенных вариантов' };
      }
      if (value.length === 0) {
        if (allowBlank) {
          results[q.id] = null;
          continue;
        }
        return { error: 'Ответьте на все задания перед отправкой' };
      }
      if (value.some((item) => typeof item !== 'string' || !q.options!.includes(item))) {
        return { error: 'Выберите варианты только из предложенного списка' };
      }
      const unique = [...new Set(value as string[])];
      const expected = Array.isArray(q.answer)
        ? new Set(q.answer.filter((item): item is string => typeof item === 'string'))
        : null;
      clean[q.id] = unique;
      results[q.id] = Boolean(
        expected && expected.size === unique.length && unique.every((item) => expected.has(item)),
      );
    } else if (q.type === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return { error: 'Введите число в каждом числовом задании' };
      }
      clean[q.id] = value;
      results[q.id] = typeof q.answer === 'number' && Math.abs(value - q.answer) <= 1e-8;
    } else if (q.type === 'number_set') {
      if (!Array.isArray(value)) {
        return { error: 'Укажите набор чисел в задании с несколькими корнями' };
      }
      if (value.length === 0) {
        if (allowBlank) {
          results[q.id] = null;
          continue;
        }
        return { error: 'Ответьте на все задания перед отправкой' };
      }
      if (value.length > 20 || value.some((item) => typeof item !== 'number' || !Number.isFinite(item))) {
        return { error: 'Укажите от 1 до 20 конечных чисел' };
      }
      const submittedNums = value as number[];
      clean[q.id] = [...submittedNums];
      if (!Array.isArray(q.answer) || q.answer.some((n) => typeof n !== 'number' || !Number.isFinite(n))) {
        results[q.id] = false;
      } else {
        const expectedCanon = canonicalNumberSet(q.answer as number[]);
        const actualCanon = canonicalNumberSet(submittedNums);
        results[q.id] =
          expectedCanon.length === actualCanon.length &&
          expectedCanon.every((exp, idx) => Math.abs(exp - actualCanon[idx]) <= 1e-8);
      }
    } else if (q.type === 'interval') {
      if (typeof value !== 'string' || value.length > 500) {
        return { error: 'Введите числовой промежуток до 500 символов' };
      }
      const trimmed = value.trim();
      if (!trimmed) {
        if (allowBlank) {
          results[q.id] = null;
          continue;
        }
        return { error: 'Ответьте на все задания перед отправкой' };
      }
      clean[q.id] = trimmed;
      results[q.id] = typeof q.answer === 'string' ? intervalsEquivalent(trimmed, q.answer) : false;
    } else if (q.type === 'expression') {
      if (typeof value !== 'string' || value.length > 500) {
        return { error: 'Введите математическое выражение до 500 символов' };
      }
      const trimmed = value.trim();
      if (!trimmed) {
        if (allowBlank) {
          results[q.id] = null;
          continue;
        }
        return { error: 'Ответьте на все задания перед отправкой' };
      }
      const expected = typeof q.answer === 'string' ? q.answer : q.correct;
      const declaredVariables = Array.isArray(q.variables)
        ? q.variables.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim())
        : [];
      const exprOptions = declaredVariables.length > 0 ? { variables: declaredVariables } : undefined;
      clean[q.id] = trimmed;
      results[q.id] = typeof expected === 'string' ? expressionsEquivalent(trimmed, expected, exprOptions) : false;
    } else if (q.type === 'matching') {
      if (!isRecord(value) || !Array.isArray(q.left) || !Array.isArray(q.right)) {
        return { error: 'Укажите соответствие для каждого пункта' };
      }
      const submittedKeys = Object.keys(value);
      if (submittedKeys.length === 0) {
        if (allowBlank) {
          results[q.id] = null;
          continue;
        }
        return { error: 'Ответьте на все задания перед отправкой' };
      }
      if (submittedKeys.some((key) => !q.left!.includes(key))) {
        return { error: 'Укажите соответствие только для предложенных пунктов' };
      }
      const cleanMap: Record<string, string> = {};
      let missingAny = false;
      for (const leftKey of q.left) {
        const mapped = value[leftKey];
        if (mapped === undefined || mapped === null || mapped === '') {
          missingAny = true;
          continue;
        }
        if (typeof mapped !== 'string' || !q.right.includes(mapped)) {
          return { error: 'Выберите значения соответствия из предложенного списка' };
        }
        cleanMap[leftKey] = mapped;
      }
      if (missingAny) {
        if (allowBlank) {
          clean[q.id] = cleanMap;
          results[q.id] = null;
          continue;
        }
        return { error: 'Укажите соответствие для каждого пункта' };
      }
      clean[q.id] = cleanMap;
      const expected = isRecord(q.answer) ? q.answer : null;
      results[q.id] = Boolean(expected && q.left.every((leftKey) => cleanMap[leftKey] === expected[leftKey]));
    } else if (q.type === 'fraction') {
      const fracObj = isRecord(value) ? value : null;
      const numerator = fracObj ? fracObj.numerator : undefined;
      const denominator = fracObj ? fracObj.denominator : undefined;
      if (
        !fracObj ||
        typeof numerator !== 'number' ||
        typeof denominator !== 'number' ||
        !Number.isSafeInteger(numerator) ||
        !Number.isSafeInteger(denominator) ||
        denominator === 0
      ) {
        return { error: 'Введите дробь: целые числитель и знаменатель, знаменатель не 0' };
      }
      const correct = parseFraction(q.answer);
      if (!correct) return { error: 'Для дробного задания укажите ответ вида 1/2' };
      clean[q.id] = { numerator, denominator };
      results[q.id] =
        BigInt(numerator) * BigInt(correct.denominator) === BigInt(correct.numerator) * BigInt(denominator);
    } else {
      return { error: 'Неизвестный тип задания' };
    }
  }
  return { answers: clean, results, skipped: skip };
}

export function homeworkHasOpenQuestions(hw: HomeworkLike): boolean {
  return flattenQuestions(hw).some((q) => q.type === 'open');
}

export function isAutoGradableHomework(hw: HomeworkLike): boolean {
  const flat = flattenQuestions(hw);
  return flat.length > 0 && !flat.some((q) => q.type === 'open');
}

export function shouldAutoFinalizeSubmission(params: {
  hw: HomeworkLike;
  gradingMode?: string | null;
  attachmentCount: number;
}): boolean {
  return params.attachmentCount === 0 && params.gradingMode !== 'manual' && isAutoGradableHomework(params.hw);
}
