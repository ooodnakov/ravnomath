import { isDiagramKind, parseDiagram } from './src/math/diagram.ts';
import { expressionsEquivalent, parseExpression } from './src/math/expression.ts';
import { intervalsEquivalent, parseIntervalSet } from './src/math/interval.ts';

export type QuestionType =
  | 'choice'
  | 'multi_choice'
  | 'number'
  | 'number_set'
  | 'fraction'
  | 'interval'
  | 'expression'
  | 'matching'
  | 'open';

export type QuestionResult = boolean | null;

export interface FractionAnswer {
  numerator: number;
  denominator: number;
}

export type AnswerValue =
  | string
  | number
  | FractionAnswer
  | number[]
  | string[]
  | Record<string, string>;

export type QuestionVisualKind = 'plot' | 'geometry' | 'numberline' | 'chart' | 'image';

export interface QuestionVisual {
  kind: QuestionVisualKind;
  spec?: string;
  url?: string;
  alt?: string;
  caption?: string;
}

export interface LeafQuestion {
  id: string;
  type: QuestionType;
  prompt: string;
  number?: string;
  topic?: string;
  hint?: string;
  maxPoints?: number;
  options?: string[];
  left?: string[];
  right?: string[];
  visual?: QuestionVisual;
  solution?: string;
  answer?: AnswerValue;
  correct?: string;
  rubric?: string;
  modelAnswer?: string;
  placeholder?: string;
  variables?: string[];
}

export interface QuestionGroup {
  id: string;
  type?: 'group';
  prompt: string;
  number?: string;
  topic?: string;
  hint?: string;
  visual?: QuestionVisual;
  solution?: string;
  subquestions: LeafQuestion[];
}

export type HomeworkQuestion = LeafQuestion | QuestionGroup;

export interface FlattenedQuestion extends LeafQuestion {
  number: string;
  displayNumber: string;
  parentId?: string;
  parentNumber?: string;
  parentPrompt?: string;
  parentHint?: string;
  parentVisual?: QuestionVisual;
}

export interface HomeworkData {
  title: string;
  description?: string;
  questions: HomeworkQuestion[];
}

export interface HomeworkLike {
  title?: string;
  description?: string;
  questions?: ReadonlyArray<HomeworkQuestion | FlattenedQuestion>;
}

export interface SanitizeHomeworkOptions {
  includeAnswers?: boolean;
}

export interface SanitizedHomeworkData {
  title: string;
  description: string;
  questions: HomeworkQuestion[];
}

export interface GradeSuccess {
  error?: undefined;
  answers: Record<string, AnswerValue>;
  results: Record<string, boolean | null>;
  skipped: string[];
}

export interface GradeFailure {
  error: string;
  answers?: undefined;
  results?: undefined;
  skipped?: undefined;
}

export type GradeResult = GradeSuccess | GradeFailure;

export interface NoteTextbookRefInput {
  textbookId: string;
  section?: string;
  pages?: string;
}

export interface NormalizedNoteTextbookRef {
  textbookId: string;
  section: string;
  pages: string;
}

export interface NoteInput {
  id?: string;
  title: string;
  topic?: string;
  summary?: string;
  order?: number | null;
  grade?: number | null;
  subject?: string;
  content: string;
  textbooks?: NoteTextbookRefInput[];
}

export interface NormalizedNote {
  title: string;
  topic: string;
  summary: string;
  order: number | null;
  grade?: number | null;
  subject?: string;
  content: string;
  textbooks?: NormalizedNoteTextbookRef[];
}

const text = (x: unknown, max = 1000): x is string =>
  typeof x === 'string' && x.trim().length > 0 && x.length <= max;

const FRACTION_RE = /^(-?\d+)\s*\/\s*(-?\d+)$/;
const LEAF_TYPES: ReadonlySet<string> = new Set<QuestionType>([
  'choice',
  'multi_choice',
  'number',
  'number_set',
  'fraction',
  'interval',
  'expression',
  'matching',
  'open',
]);
const VISUAL_KINDS: ReadonlySet<string> = new Set<QuestionVisualKind>([
  'plot',
  'geometry',
  'numberline',
  'chart',
  'image',
]);
const MAX_NUMBER_LEN = 24;
const MAX_PROMPT_LEN = 2000;
const MAX_SOLUTION_LEN = 6000;
const MAX_VISUAL_SPEC_LEN = 8000;
const MAX_VISUAL_URL_LEN = 1000;
const MAX_VISUAL_TEXT_LEN = 300;
const MAX_TOP_QUESTIONS = 100;
const MAX_SUBQUESTIONS = 50;
const MAX_TOTAL_LEAVES = 200;
const SUB_LETTERS: readonly string[] = [
  'а', 'б', 'в', 'г', 'д', 'е', 'ж', 'з', 'и', 'к',
  'л', 'м', 'н', 'о', 'п', 'р', 'с', 'т', 'у', 'ф',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function cleanNumber(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function defaultSubNumber(index: number): string {
  return SUB_LETTERS[index] ?? String(index + 1);
}

export function isQuestionGroup(q: unknown): q is QuestionGroup {
  if (!q || typeof q !== 'object') return false;
  const rec = q as Record<string, unknown>;
  return rec.type === 'group' || Array.isArray(rec.subquestions);
}

export function formatFullQuestionNumber(
  parentNumber: string | null | undefined,
  subNumber: string | null | undefined,
): string {
  const parent = cleanNumber(parentNumber);
  const sub = cleanNumber(subNumber);
  if (!parent) return sub;
  if (!sub) return parent;
  if (sub.startsWith(parent)) return sub;
  if (/^[a-zA-Zа-яА-ЯёЁ]+\)?\*?$/.test(sub)) return `${parent}${sub}`;
  if (/^\d+\)?\*?$/.test(sub)) return `${parent}.${sub}`;
  return `${parent} ${sub}`;
}

export function flattenQuestions(
  homeworkOrQuestions:
    | HomeworkLike
    | ReadonlyArray<HomeworkQuestion | FlattenedQuestion>
    | null
    | undefined,
): FlattenedQuestion[] {
  const list: ReadonlyArray<HomeworkQuestion | FlattenedQuestion> = Array.isArray(homeworkOrQuestions)
    ? homeworkOrQuestions
    : homeworkOrQuestions && 'questions' in homeworkOrQuestions && Array.isArray(homeworkOrQuestions.questions)
      ? homeworkOrQuestions.questions
      : [];
  const out: FlattenedQuestion[] = [];
  for (let i = 0; i < list.length; i += 1) {
    const q = list[i];
    if (!q || typeof q !== 'object') continue;
    const topNum = cleanNumber(q.number) || String(i + 1);
    if (isQuestionGroup(q)) {
      const subs = Array.isArray(q.subquestions) ? q.subquestions : [];
      const parentTopic = typeof q.topic === 'string' && q.topic.trim() ? q.topic.trim() : undefined;
      const parentHint = typeof q.hint === 'string' && q.hint.trim() ? q.hint.trim() : undefined;
      const parentVisual = sanitizeVisual(q.visual);
      for (let j = 0; j < subs.length; j += 1) {
        const sub = subs[j];
        if (!sub || typeof sub !== 'object') continue;
        const subNum = cleanNumber(sub.number) || defaultSubNumber(j);
        const ownTopic = typeof sub.topic === 'string' && sub.topic.trim() ? sub.topic.trim() : undefined;
        const effectiveTopic = ownTopic || parentTopic;
        out.push({
          ...sub,
          ...(effectiveTopic ? { topic: effectiveTopic } : {}),
          number: subNum,
          displayNumber: formatFullQuestionNumber(topNum, subNum),
          parentId: q.id,
          parentNumber: topNum,
          parentPrompt: q.prompt,
          ...(parentHint ? { parentHint } : {}),
          ...(parentVisual ? { parentVisual } : {}),
        });
      }
    } else {
      const maybeFlat = q as FlattenedQuestion;
      const existingDisplay = cleanNumber(maybeFlat.displayNumber);
      out.push({
        ...q,
        number: topNum,
        displayNumber: maybeFlat.parentId && existingDisplay ? existingDisplay : topNum,
      });
    }
  }
  return out;
}

export function knownQuestionIds(hw: HomeworkLike | null | undefined): Set<string> {
  return new Set(flattenQuestions(hw).map((q) => q.id));
}

export function knownHintIds(hw: HomeworkLike | null | undefined): Set<string> {
  const list = Array.isArray(hw?.questions) ? hw.questions : [];
  const ids = new Set<string>();
  for (const q of list) {
    if (!q || typeof q !== 'object') continue;
    if (typeof q.id === 'string') ids.add(q.id);
    if (isQuestionGroup(q) && Array.isArray(q.subquestions)) {
      for (const sub of q.subquestions) {
        if (sub && typeof sub.id === 'string') ids.add(sub.id);
      }
    }
  }
  return ids;
}

function parseFraction(value: unknown): FractionAnswer | null {
  const m = typeof value === 'string' ? FRACTION_RE.exec(value) : null;
  if (!m) return null;
  const numerator = Number(m[1]);
  const denominator = Number(m[2]);
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator) || denominator === 0) return null;
  return { numerator, denominator };
}

function isSafeImageUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > MAX_VISUAL_URL_LEN) return false;
  if (/[\s\u0000-\u001f]/.test(trimmed)) return false;
  if (trimmed.startsWith('/')) {
    return !trimmed.startsWith('//');
  }
  if (trimmed.startsWith('https://')) {
    return trimmed.length > 'https://'.length;
  }
  return false;
}

function validateVisual(visual: unknown): string | null {
  if (visual === undefined) return null;
  if (!isRecord(visual)) return 'Поле visual должно быть объектом';
  if (typeof visual.kind !== 'string' || !VISUAL_KINDS.has(visual.kind)) {
    return 'Укажите тип иллюстрации: plot, geometry, numberline, chart или image';
  }
  if (isDiagramKind(visual.kind)) {
    if (
      typeof visual.spec !== 'string' ||
      !visual.spec.trim() ||
      visual.spec.length > MAX_VISUAL_SPEC_LEN
    ) {
      return 'Для графической схемы укажите непустое поле spec до 8000 символов';
    }
    const parsed = parseDiagram(visual.kind, visual.spec);
    if (!parsed.ok) {
      return `Ошибка в схеме ${visual.kind}: ${parsed.error}`;
    }
  } else if (typeof visual.url !== 'string' || !isSafeImageUrl(visual.url)) {
    return 'Для изображения укажите безопасный URL, начинающийся с / или https:// (до 1000 символов)';
  }
  if (visual.alt !== undefined && (typeof visual.alt !== 'string' || visual.alt.length > MAX_VISUAL_TEXT_LEN)) {
    return 'Описание alt должно быть строкой до 300 символов';
  }
  if (
    visual.caption !== undefined &&
    (typeof visual.caption !== 'string' || visual.caption.length > MAX_VISUAL_TEXT_LEN)
  ) {
    return 'Подпись caption должна быть строкой до 300 символов';
  }
  return null;
}

function validateSolution(solution: unknown): string | null {
  if (solution === undefined) return null;
  if (typeof solution !== 'string' || solution.length > MAX_SOLUTION_LEN) {
    return 'Разбор решения должен быть строкой до 6000 символов';
  }
  return null;
}

function sanitizeVisual(visual: unknown): QuestionVisual | undefined {
  if (!isRecord(visual)) return undefined;
  if (typeof visual.kind !== 'string' || !VISUAL_KINDS.has(visual.kind)) return undefined;
  const kind = visual.kind as QuestionVisualKind;
  const safeUrl =
    typeof visual.url === 'string' && isSafeImageUrl(visual.url) ? visual.url.trim() : undefined;
  if (kind === 'image' && !safeUrl) return undefined;
  return {
    kind,
    ...(typeof visual.spec === 'string' && visual.spec.trim() ? { spec: visual.spec } : {}),
    ...(safeUrl ? { url: safeUrl } : {}),
    ...(typeof visual.alt === 'string' && visual.alt.trim() ? { alt: visual.alt.trim() } : {}),
    ...(typeof visual.caption === 'string' && visual.caption.trim() ? { caption: visual.caption.trim() } : {}),
  };
}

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

function validateLeafQuestion(q: unknown, ids: Set<string>): string | null {
  if (!isRecord(q)) return 'Проверьте id, условие и тип задания';
  const id = q.id;
  const prompt = q.prompt;
  const type = q.type;
  if (!text(id, 80) || ids.has(id) || !text(prompt, MAX_PROMPT_LEN) || typeof type !== 'string' || !LEAF_TYPES.has(type)) {
    return 'Проверьте id, условие и тип задания';
  }
  ids.add(id);
  if (q.number !== undefined && (typeof q.number !== 'string' || q.number.trim().length > MAX_NUMBER_LEN)) {
    return 'Номер задания должен быть строкой до 24 символов';
  }
  if (q.topic !== undefined && (typeof q.topic !== 'string' || q.topic.trim().length > 60)) {
    return 'Проверьте тему задания';
  }
  if (q.hint !== undefined && typeof q.hint !== 'string') {
    return 'Подсказка должна быть текстом';
  }
  const visualErr = validateVisual(q.visual);
  if (visualErr) return visualErr;
  const solutionErr = validateSolution(q.solution);
  if (solutionErr) return solutionErr;
  if (
    q.maxPoints !== undefined &&
    (typeof q.maxPoints !== 'number' || !Number.isInteger(q.maxPoints) || q.maxPoints < 1 || q.maxPoints > 100)
  ) {
    return 'Максимум баллов должен быть целым числом от 1 до 100';
  }
  if (type === 'number' && (typeof q.answer !== 'number' || !Number.isFinite(q.answer))) {
    return 'Для числового задания укажите правильный ответ числом';
  }
  if (
    type === 'number_set' &&
    (
      !Array.isArray(q.answer) ||
      q.answer.length < 1 ||
      q.answer.length > 20 ||
      q.answer.some((x) => typeof x !== 'number' || !Number.isFinite(x))
    )
  ) {
    return 'Для задания с набором чисел укажите от 1 до 20 конечных чисел';
  }
  if (type === 'fraction' && !parseFraction(q.answer)) {
    return 'Для дробного задания укажите ответ вида 1/2';
  }
  if (
    type === 'choice' &&
    (
      !Array.isArray(q.options) ||
      q.options.length < 2 ||
      q.options.length > 10 ||
      q.options.some((x) => !text(x, 300)) ||
      new Set(q.options).size !== q.options.length ||
      typeof q.answer !== 'string' ||
      !q.options.includes(q.answer)
    )
  ) {
    return 'У выбора должны быть разные варианты и ответ из списка';
  }
  if (type === 'multi_choice') {
    const validOptions =
      Array.isArray(q.options) &&
      q.options.length >= 2 &&
      q.options.length <= 10 &&
      !q.options.some((x) => !text(x, 300)) &&
      new Set(q.options).size === q.options.length;
    if (!validOptions) {
      return 'Для множественного выбора укажите от 2 до 10 разных вариантов и непустой список уникальных правильных ответов';
    }
    const opts = q.options as string[];
    if (
      !Array.isArray(q.answer) ||
      q.answer.length < 1 ||
      q.answer.length > opts.length ||
      q.answer.some((x) => typeof x !== 'string' || !opts.includes(x)) ||
      new Set(q.answer).size !== q.answer.length
    ) {
      return 'Для множественного выбора укажите от 2 до 10 разных вариантов и непустой список уникальных правильных ответов';
    }
  }
  if (type === 'interval') {
    if (
      typeof q.answer !== 'string' ||
      !q.answer.trim() ||
      q.answer.length > 500 ||
      !parseIntervalSet(q.answer).ok
    ) {
      return 'Для интервального задания укажите корректный числовой промежуток';
    }
    if (
      q.placeholder !== undefined &&
      (typeof q.placeholder !== 'string' || q.placeholder.length > 160)
    ) {
      return 'Подсказка ввода должна быть текстом до 160 символов';
    }
  }
  if (type === 'matching') {
    const validLeft =
      Array.isArray(q.left) &&
      q.left.length >= 2 &&
      q.left.length <= 12 &&
      !q.left.some((x) => !text(x, 300)) &&
      new Set(q.left).size === q.left.length;
    const validRight =
      Array.isArray(q.right) &&
      q.right.length >= 2 &&
      q.right.length <= 12 &&
      !q.right.some((x) => !text(x, 300)) &&
      new Set(q.right).size === q.right.length;
    if (!validLeft || !validRight || !isRecord(q.answer)) {
      return 'Для задания на соответствие укажите списки left и right (от 2 до 12 разных пунктов) и словарь ответов';
    }
    const leftItems = q.left as string[];
    const rightItems = q.right as string[];
    const ansKeys = Object.keys(q.answer);
    if (
      ansKeys.length !== leftItems.length ||
      leftItems.some(
        (key) =>
          !Object.prototype.hasOwnProperty.call(q.answer, key) ||
          typeof (q.answer as Record<string, unknown>)[key] !== 'string' ||
          !rightItems.includes((q.answer as Record<string, unknown>)[key] as string),
      )
    ) {
      return 'Ответ на соответствие должен сопоставлять каждый пункт из left с элементом из right';
    }
  }
  if (type === 'open') {
    if (q.answer !== undefined && (typeof q.answer !== 'string' || q.answer.length > 4000)) {
      return 'Для развёрнутого задания эталонный ответ должен быть текстом до 4000 символов';
    }
    if (q.rubric !== undefined && (typeof q.rubric !== 'string' || q.rubric.length > 2000)) {
      return 'Критерии проверки должны быть текстом до 2000 символов';
    }
  }
  if (type === 'expression') {
    const expected = typeof q.answer === 'string' ? q.answer : q.correct;
    if (
      typeof expected !== 'string' ||
      !expected.trim() ||
      expected.length > 500 ||
      !parseExpression(expected).ok
    ) {
      return 'Для алгебраического задания укажите корректное эталонное выражение';
    }
    if (
      q.placeholder !== undefined &&
      (typeof q.placeholder !== 'string' || q.placeholder.length > 160)
    ) {
      return 'Подсказка ввода должна быть текстом до 160 символов';
    }
    if (
      q.variables !== undefined &&
      (!Array.isArray(q.variables) ||
        q.variables.length > 12 ||
        q.variables.some((v) => typeof v !== 'string' || !v.trim() || v.trim().length > 16))
    ) {
      return 'Список переменных должен быть массивом коротких строк';
    }
  }
  return null;
}

export function validateHomework(h: unknown): string | null {
  if (
    !isRecord(h) ||
    !text(h.title, 160) ||
    !Array.isArray(h.questions) ||
    h.questions.length < 1 ||
    h.questions.length > MAX_TOP_QUESTIONS
  ) {
    return 'Нужны название и от 1 до 100 заданий';
  }
  const ids = new Set<string>();
  let totalLeaves = 0;
  for (const q of h.questions) {
    if (isQuestionGroup(q)) {
      const groupRec = q as unknown as Record<string, unknown>;
      if (groupRec.type !== undefined && groupRec.type !== 'group') {
        return 'Группа с подзаданиями должна иметь тип group или не указывать тип';
      }
      if (!text(groupRec.id, 80) || ids.has(groupRec.id) || !text(groupRec.prompt, MAX_PROMPT_LEN)) {
        return 'Проверьте id и общее условие группы заданий';
      }
      ids.add(groupRec.id);
      if (
        groupRec.number !== undefined &&
        (typeof groupRec.number !== 'string' || groupRec.number.trim().length > MAX_NUMBER_LEN)
      ) {
        return 'Номер задания должен быть строкой до 24 символов';
      }
      if (
        groupRec.topic !== undefined &&
        (typeof groupRec.topic !== 'string' || groupRec.topic.trim().length > 60)
      ) {
        return 'Проверьте тему задания';
      }
      if (groupRec.hint !== undefined && typeof groupRec.hint !== 'string') {
        return 'Подсказка должна быть текстом';
      }
      const groupVisualErr = validateVisual(groupRec.visual);
      if (groupVisualErr) return groupVisualErr;
      const groupSolutionErr = validateSolution(groupRec.solution);
      if (groupSolutionErr) return groupSolutionErr;
      if (
        !Array.isArray(groupRec.subquestions) ||
        groupRec.subquestions.length < 1 ||
        groupRec.subquestions.length > MAX_SUBQUESTIONS
      ) {
        return 'В группе должно быть от 1 до 50 подзаданий';
      }
      for (const sub of groupRec.subquestions) {
        if (isQuestionGroup(sub)) {
          return 'Вложенные группы подзаданий не поддерживаются';
        }
        const subErr = validateLeafQuestion(sub, ids);
        if (subErr) return subErr;
        totalLeaves += 1;
      }
    } else {
      const leafErr = validateLeafQuestion(q, ids);
      if (leafErr) return leafErr;
      totalLeaves += 1;
    }
  }
  if (totalLeaves < 1 || totalLeaves > MAX_TOTAL_LEAVES) {
    return 'В работе должно быть от 1 до 200 заданий с учётом подзаданий';
  }
  return null;
}

function sanitizeLeaf(q: LeafQuestion, includeAnswers: boolean): LeafQuestion {
  const {
    id,
    type,
    prompt,
    options,
    left,
    right,
    visual,
    solution,
    topic,
    hint,
    maxPoints,
    placeholder,
    variables,
    number,
    answer,
    correct,
  } = q;
  const cleanNum = cleanNumber(number);
  const cleanVisual = sanitizeVisual(visual);
  const cleanVariables = Array.isArray(variables)
    ? variables
        .filter((v): v is string => typeof v === 'string' && Boolean(v.trim()))
        .map((v) => v.trim())
    : [];
  return {
    id,
    type,
    prompt,
    ...(cleanNum ? { number: cleanNum } : {}),
    ...(options ? { options } : {}),
    ...(left ? { left } : {}),
    ...(right ? { right } : {}),
    ...(cleanVisual ? { visual: cleanVisual } : {}),
    ...(typeof topic === 'string' && topic.trim() ? { topic: topic.trim() } : {}),
    ...(hint ? { hint } : {}),
    ...(typeof maxPoints === 'number' && Number.isInteger(maxPoints) ? { maxPoints } : {}),
    ...(typeof placeholder === 'string' && placeholder.trim() ? { placeholder: placeholder.trim() } : {}),
    ...(cleanVariables.length > 0 ? { variables: cleanVariables } : {}),
    ...(includeAnswers && answer !== undefined ? { answer } : {}),
    ...(includeAnswers && type === 'expression' && typeof correct === 'string' && correct.trim()
      ? { correct }
      : {}),
    ...(includeAnswers && typeof solution === 'string' && solution.trim() ? { solution } : {}),
  };
}

export function sanitizeHomework(
  h: HomeworkData,
  { includeAnswers = false }: SanitizeHomeworkOptions = {},
): SanitizedHomeworkData {
  return {
    title: h.title,
    description: typeof h.description === 'string' ? h.description : '',
    questions: (Array.isArray(h.questions) ? h.questions : []).map((q): HomeworkQuestion => {
      if (isQuestionGroup(q)) {
        const cleanNum = cleanNumber(q.number);
        const topic = typeof q.topic === 'string' && q.topic.trim() ? q.topic.trim() : '';
        const cleanVisual = sanitizeVisual(q.visual);
        return {
          id: q.id,
          type: 'group',
          prompt: q.prompt,
          ...(cleanNum ? { number: cleanNum } : {}),
          ...(topic ? { topic } : {}),
          ...(q.hint ? { hint: q.hint } : {}),
          ...(cleanVisual ? { visual: cleanVisual } : {}),
          ...(includeAnswers && typeof q.solution === 'string' && q.solution.trim()
            ? { solution: q.solution }
            : {}),
          subquestions: (Array.isArray(q.subquestions) ? q.subquestions : []).map((sub) =>
            sanitizeLeaf(sub, includeAnswers),
          ),
        };
      }
      return sanitizeLeaf(q, includeAnswers);
    }),
  };
}

export interface GradeOptions {
  allowBlank?: boolean;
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
  const skip = [
    ...new Set(skipped.filter((id): id is string => typeof id === 'string' && known.has(id))),
  ];
  const skipSet = new Set(skip);
  const clean: Record<string, AnswerValue> = {};
  const results: Record<string, boolean | null> = {};

  for (const q of questions) {
    if (skipSet.has(q.id)) {
      results[q.id] = null;
      continue;
    }
    const value =
      answers && Object.prototype.hasOwnProperty.call(answers, q.id) ? answers[q.id] : undefined;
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
        expected &&
          expected.size === unique.length &&
          unique.every((item) => expected.has(item)),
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
      if (
        value.length > 20 ||
        value.some((item) => typeof item !== 'number' || !Number.isFinite(item))
      ) {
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
      clean[q.id] = trimmed;
      results[q.id] =
        typeof expected === 'string' ? expressionsEquivalent(trimmed, expected) : false;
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
      results[q.id] = Boolean(
        expected && q.left.every((leftKey) => cleanMap[leftKey] === expected[leftKey]),
      );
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

const NOTE_TEXTBOOK_ID_RE = /^[a-z0-9][a-z0-9_-]{0,79}$/;
const MAX_NOTE_TEXTBOOKS = 20;
export const NOTE_GRADE_MIN = 5;
export const NOTE_GRADE_MAX = 11;
export const NOTE_SUBJECTS = [
  'Математика',
  'Алгебра',
  'Геометрия',
  'Вероятность и статистика',
  'Алгебра и начала анализа',
  'Алгебра и начала математического анализа',
  'Подготовка к ЕГЭ',
] as const;

export function validateNote(n: unknown): string | null {
  if (!isRecord(n)) return 'Некорректные данные';
  if (typeof n.title !== 'string' || !n.title.trim() || n.title.trim().length > 160) {
    return 'Укажите название конспекта до 160 символов';
  }
  if (n.topic !== undefined && (typeof n.topic !== 'string' || n.topic.trim().length > 60)) {
    return 'Тема должна быть строкой до 60 символов';
  }
  if (n.summary !== undefined && (typeof n.summary !== 'string' || n.summary.trim().length > 300)) {
    return 'Краткое описание должно быть до 300 символов';
  }
  if (
    n.order !== undefined &&
    n.order !== null &&
    (typeof n.order !== 'number' || !Number.isFinite(n.order) || Math.abs(n.order) > 100000)
  ) {
    return 'Порядок должен быть числом от -100000 до 100000';
  }
  if (
    n.grade !== undefined &&
    n.grade !== null &&
    (typeof n.grade !== 'number' ||
      !Number.isInteger(n.grade) ||
      n.grade < NOTE_GRADE_MIN ||
      n.grade > NOTE_GRADE_MAX)
  ) {
    return `Класс должен быть целым числом от ${NOTE_GRADE_MIN} до ${NOTE_GRADE_MAX}`;
  }
  if (n.subject !== undefined && (typeof n.subject !== 'string' || n.subject.trim().length > 80)) {
    return 'Предмет должен быть строкой до 80 символов';
  }
  if (typeof n.content !== 'string' || !n.content.trim()) return 'Добавьте текст конспекта';
  if (n.content.length > 40000) return 'Текст конспекта слишком длинный';
  if (n.textbooks !== undefined) {
    if (!Array.isArray(n.textbooks)) return 'Список учебников должен быть массивом';
    if (n.textbooks.length > MAX_NOTE_TEXTBOOKS) {
      return `К одному уроку можно привязать не более ${MAX_NOTE_TEXTBOOKS} учебников`;
    }
    for (const ref of n.textbooks) {
      if (!isRecord(ref)) return 'Некорректная ссылка на учебник';
      if (typeof ref.textbookId !== 'string' || !NOTE_TEXTBOOK_ID_RE.test(ref.textbookId.trim())) {
        return 'Идентификатор учебника должен содержать строчные латинские буквы, цифры, дефис или подчёркивание';
      }
      if (ref.section !== undefined && (typeof ref.section !== 'string' || ref.section.trim().length > 200)) {
        return 'Раздел учебника не должен превышать 200 символов';
      }
      if (ref.pages !== undefined && (typeof ref.pages !== 'string' || ref.pages.trim().length > 80)) {
        return 'Страницы не должны превышать 80 символов';
      }
    }
  }
  return null;
}

export function normalizeNote(n: NoteInput): NormalizedNote {
  let normalizedTextbooks: NormalizedNoteTextbookRef[] | undefined;
  if (Array.isArray(n.textbooks)) {
    const seen = new Set<string>();
    normalizedTextbooks = [];
    for (const ref of n.textbooks) {
      const textbookId = typeof ref?.textbookId === 'string' ? ref.textbookId.trim() : '';
      if (!textbookId) continue;
      const section = typeof ref.section === 'string' ? ref.section.trim() : '';
      const pages = typeof ref.pages === 'string' ? ref.pages.trim() : '';
      const key = `${textbookId}\0${section}`;
      if (seen.has(key)) continue;
      seen.add(key);
      normalizedTextbooks.push({ textbookId, section, pages });
    }
  }
  const normalizedGrade =
    n.grade === undefined
      ? undefined
      : typeof n.grade === 'number' &&
          Number.isInteger(n.grade) &&
          n.grade >= NOTE_GRADE_MIN &&
          n.grade <= NOTE_GRADE_MAX
        ? n.grade
        : null;
  const normalizedSubject =
    n.subject === undefined
      ? undefined
      : typeof n.subject === 'string'
        ? n.subject.trim()
        : '';
  return {
    title: n.title.trim(),
    topic: typeof n.topic === 'string' ? n.topic.trim() : '',
    summary: typeof n.summary === 'string' ? n.summary.trim() : '',
    order: typeof n.order === 'number' && Number.isFinite(n.order) ? Math.trunc(n.order) : null,
    content: n.content.replace(/\r\n?/g, '\n').trim(),
    ...(normalizedGrade !== undefined ? { grade: normalizedGrade } : {}),
    ...(normalizedSubject !== undefined ? { subject: normalizedSubject } : {}),
    ...(normalizedTextbooks !== undefined ? { textbooks: normalizedTextbooks } : {}),
  };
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
  return (
    params.attachmentCount === 0 &&
    params.gradingMode !== 'manual' &&
    isAutoGradableHomework(params.hw)
  );
}

export interface HomeworkSnapshotData extends HomeworkData {
  gradingMode?: string;
}

/**
 * Creates a deep JSON clone of a homework definition pinned onto a submission.
 */
export function buildHomeworkSnapshot(
  hw: HomeworkLike | null | undefined,
  fallbackTitle?: string | null,
  gradingMode?: string | null,
): HomeworkSnapshotData {
  const raw = hw && typeof hw === 'object' ? (structuredClone(hw) as Record<string, unknown>) : {};
  const title =
    typeof raw.title === 'string' && raw.title.trim()
      ? raw.title.trim()
      : typeof fallbackTitle === 'string'
        ? fallbackTitle
        : '';
  const questions = Array.isArray(raw.questions) ? (raw.questions as HomeworkQuestion[]) : [];
  const resolvedGradingMode =
    typeof gradingMode === 'string' && gradingMode
      ? gradingMode
      : typeof raw.gradingMode === 'string' && raw.gradingMode
        ? raw.gradingMode
        : undefined;
  return {
    ...(raw as unknown as HomeworkData),
    title,
    questions,
    ...(resolvedGradingMode ? { gradingMode: resolvedGradingMode } : {}),
  };
}

/**
 * Resolves the effective homework definition for an existing submission,
 * preferring the pinned submission snapshot and falling back to current homework data.
 */
export function resolveSubmissionHomework(
  snapshot: unknown,
  fallbackData: unknown,
  fallbackTitle?: string | null,
): HomeworkSnapshotData {
  if (snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)) {
    const snapRec = snapshot as Record<string, unknown>;
    if (Array.isArray(snapRec.questions)) {
      return {
        ...(snapRec as unknown as HomeworkSnapshotData),
        title:
          typeof snapRec.title === 'string' && snapRec.title.trim()
            ? snapRec.title
            : typeof fallbackTitle === 'string'
              ? fallbackTitle
              : '',
        questions: snapRec.questions as HomeworkQuestion[],
      };
    }
  }
  const fb = fallbackData && typeof fallbackData === 'object' && !Array.isArray(fallbackData)
    ? (fallbackData as Record<string, unknown>)
    : {};
  return {
    ...(fb as unknown as HomeworkSnapshotData),
    title:
      typeof fb.title === 'string' && fb.title.trim()
        ? fb.title
        : typeof fallbackTitle === 'string'
          ? fallbackTitle
          : '',
    questions: Array.isArray(fb.questions) ? (fb.questions as HomeworkQuestion[]) : [],
  };
}
