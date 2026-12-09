import type { QuestionBase, QuestionType, QuestionVisual } from './types';

export const LEAF_QUESTION_TYPE_LABELS: Record<QuestionType, string> = {
  choice: 'Выбор ответа',
  multi_choice: 'Несколько вариантов',
  number: 'Число',
  number_set: 'Набор чисел',
  fraction: 'Дробь',
  interval: 'Промежуток',
  expression: 'Выражение',
  matching: 'Соответствие',
  open: 'Развёрнутый ответ',
};

export const QUESTION_TYPE_LABELS: Record<QuestionType | 'group', string> = {
  ...LEAF_QUESTION_TYPE_LABELS,
  group: 'Группа заданий',
};

export type ParseNumberSetResult =
  | { ok: true; values: number[]; error: null }
  | { ok: false; values: number[]; error: string };

const NUMBER_SET_TOKEN_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;
const SINGLE_RU_DECIMAL_RE = /^(?:±|[+-])?\s*\d+,\d+$/;
const NUMBER_SET_ERROR = 'Введите числа через точку с запятой, например -2; 5 или ±3';

export function formatNumberSetValue(values: readonly number[]): string {
  return values.map((n) => String(Object.is(n, -0) ? 0 : n).replace('.', ',')).join('; ');
}

export function parseNumberSetInput(raw: string): ParseNumberSetResult {
  if (typeof raw !== 'string') {
    return { ok: false, values: [], error: NUMBER_SET_ERROR };
  }

  const normalized = raw
    .trim()
    .replace(/[−–—]/g, '-')
    .replace(/\\pm\b/gi, '±')
    .replace(/\+-|-\+/g, '±');

  if (!normalized) {
    return { ok: false, values: [], error: 'Введите хотя бы одно число' };
  }

  let rawTokens: string[];
  if (/[;\n]/.test(normalized)) {
    rawTokens = normalized.split(/[;\n]+/);
  } else if (SINGLE_RU_DECIMAL_RE.test(normalized)) {
    rawTokens = [normalized];
  } else if (/,\s+/.test(normalized)) {
    rawTokens = normalized.split(/,\s+/);
  } else if (normalized.includes(',')) {
    rawTokens = normalized.split(',');
  } else {
    rawTokens = [normalized];
  }

  const values: number[] = [];
  const pushUnique = (num: number) => {
    const clean = Object.is(num, -0) || Math.abs(num) <= 1e-15 ? 0 : num;
    if (!values.some((existing) => Math.abs(existing - clean) <= 1e-8)) {
      values.push(clean);
    }
  };

  for (const part of rawTokens) {
    const token = part.trim();
    if (!token) continue;

    if (token.startsWith('±')) {
      const rest = token.slice(1).trim().replace(',', '.');
      if (!NUMBER_SET_TOKEN_RE.test(rest)) {
        return { ok: false, values, error: NUMBER_SET_ERROR };
      }
      const parsed = Number(rest);
      if (!Number.isFinite(parsed)) {
        return { ok: false, values, error: NUMBER_SET_ERROR };
      }
      const absVal = Math.abs(parsed);
      if (absVal <= 1e-15) {
        pushUnique(0);
      } else {
        pushUnique(-absVal);
        pushUnique(absVal);
      }
      continue;
    }

    const numText = token.replace(',', '.');
    if (!NUMBER_SET_TOKEN_RE.test(numText)) {
      return { ok: false, values, error: NUMBER_SET_ERROR };
    }
    const parsed = Number(numText);
    if (!Number.isFinite(parsed)) {
      return { ok: false, values, error: NUMBER_SET_ERROR };
    }
    pushUnique(parsed);
  }

  if (values.length === 0) {
    return { ok: false, values: [], error: NUMBER_SET_ERROR };
  }
  if (values.length > 20) {
    return { ok: false, values: values.slice(0, 20), error: 'Укажите не более 20 чисел' };
  }

  return { ok: true, values, error: null };
}

const SUB_LETTERS = [
  'а',
  'б',
  'в',
  'г',
  'д',
  'е',
  'ж',
  'з',
  'и',
  'к',
  'л',
  'м',
  'н',
  'о',
  'п',
  'р',
  'с',
  'т',
  'у',
  'ф',
] as const;

export interface GroupLike<TLeaf extends QuestionBase = QuestionBase> extends QuestionBase {
  type?: 'group';
  subquestions: TLeaf[];
}

export type FlattenedQuestion<TLeaf extends QuestionBase> = TLeaf & {
  number: string;
  displayNumber: string;
  parentId?: string;
  parentNumber?: string;
  parentPrompt?: string;
  parentHint?: string;
  parentVisual?: QuestionVisual;
};

function cleanNumber(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function defaultSubNumber(index: number): string {
  return SUB_LETTERS[index] ?? String(index + 1);
}

export function isQuestionGroup<TLeaf extends QuestionBase>(
  question: TLeaf | GroupLike<TLeaf> | null | undefined,
): question is GroupLike<TLeaf> {
  return Boolean(
    question &&
      typeof question === 'object' &&
      ((question as { type?: string }).type === 'group' ||
        Array.isArray((question as { subquestions?: unknown }).subquestions)),
  );
}

export function formatFullQuestionNumber(parentNumber: string, subNumber: string): string {
  const parent = cleanNumber(parentNumber);
  const sub = cleanNumber(subNumber);
  if (!parent) return sub;
  if (!sub) return parent;
  if (sub.startsWith(parent)) return sub;
  if (/^[a-zA-Zа-яА-ЯёЁ]+\)?\*?$/.test(sub)) return `${parent}${sub}`;
  if (/^\d+\)?\*?$/.test(sub)) return `${parent}.${sub}`;
  return `${parent} ${sub}`;
}

export function flattenQuestions<TLeaf extends QuestionBase>(
  questions: ReadonlyArray<TLeaf | GroupLike<TLeaf>> | null | undefined,
): Array<FlattenedQuestion<TLeaf>> {
  if (!Array.isArray(questions)) return [];
  const out: Array<FlattenedQuestion<TLeaf>> = [];

  for (let i = 0; i < questions.length; i += 1) {
    const item = questions[i];
    if (!item || typeof item !== 'object') continue;
    const topNum = cleanNumber(item.number) || String(i + 1);

    if (isQuestionGroup<TLeaf>(item)) {
      const subs = Array.isArray(item.subquestions) ? item.subquestions : [];
      const parentTopic =
        typeof item.topic === 'string' && item.topic.trim() ? item.topic.trim() : undefined;
      const parentHint =
        typeof item.hint === 'string' && item.hint.trim() ? item.hint.trim() : undefined;
      const parentVisual = item.visual;

      for (let j = 0; j < subs.length; j += 1) {
        const sub = subs[j];
        if (!sub || typeof sub !== 'object') continue;
        const subNum = cleanNumber(sub.number) || defaultSubNumber(j);
        const ownTopic =
          typeof sub.topic === 'string' && sub.topic.trim() ? sub.topic.trim() : undefined;
        const effectiveTopic = ownTopic || parentTopic;
        out.push({
          ...sub,
          ...(effectiveTopic ? { topic: effectiveTopic } : {}),
          number: subNum,
          displayNumber: formatFullQuestionNumber(topNum, subNum),
          parentId: item.id,
          parentNumber: topNum,
          parentPrompt: item.prompt,
          ...(parentHint ? { parentHint } : {}),
          ...(parentVisual ? { parentVisual } : {}),
        });
      }
    } else {
      const existingDisplay = cleanNumber((item as { displayNumber?: unknown }).displayNumber);
      const hasParent = Boolean((item as { parentId?: unknown }).parentId);
      out.push({
        ...item,
        number: topNum,
        displayNumber: hasParent && existingDisplay ? existingDisplay : topNum,
      });
    }
  }

  return out;
}

export function countGradableQuestions<TLeaf extends QuestionBase>(
  questions: ReadonlyArray<TLeaf | GroupLike<TLeaf>> | null | undefined,
): number {
  return flattenQuestions(questions).length;
}

export function collectQuestionHintIds<TLeaf extends QuestionBase>(
  questions: ReadonlyArray<TLeaf | GroupLike<TLeaf>> | null | undefined,
): Set<string> {
  const ids = new Set<string>();
  if (!Array.isArray(questions)) return ids;
  for (const item of questions) {
    if (!item || typeof item !== 'object') continue;
    if (typeof item.id === 'string') ids.add(item.id);
    if (isQuestionGroup<TLeaf>(item) && Array.isArray(item.subquestions)) {
      for (const sub of item.subquestions) {
        if (sub && typeof sub.id === 'string') ids.add(sub.id);
      }
    }
  }
  return ids;
}

export type HomeworkFormat = 'test' | 'solution';

export const HOMEWORK_FORMAT_LABELS: Record<HomeworkFormat, string> = {
  test: 'Тест',
  solution: 'С решением',
};

export function resolveHomeworkFormat(input: {
  gradingMode?: string | null;
  allowAttachments?: boolean | null;
  questions?: ReadonlyArray<{ type?: string; subquestions?: ReadonlyArray<{ type?: string }> }> | null;
}): HomeworkFormat {
  if (Array.isArray(input.questions)) {
    const flat = flattenQuestions(
      input.questions as ReadonlyArray<QuestionBase & { type?: string }>,
    );
    if (flat.some((q) => q.type === 'open')) return 'solution';
  }
  if (input.gradingMode === 'manual') return 'solution';
  if (input.allowAttachments === false) return 'test';
  return 'solution';
}
