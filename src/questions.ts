import type { QuestionBase } from './types';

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
