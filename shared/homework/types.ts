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

export type HomeworkExamKind =
  | 'oge'
  | 'ege_profile'
  | 'ege_base'
  | 'vpr5'
  | 'vpr6'
  | 'vpr7'
  | 'vpr8';

export type HomeworkExamMode = 'part1' | 'full';

export interface HomeworkExamSlotMeta {
  slotNumber: number;
  label: string;
  isGeometry: boolean;
  maxPoints: number;
}

export interface HomeworkExamMeta {
  exam: HomeworkExamKind;
  mode: HomeworkExamMode;
  seed?: string;
  durationMinutes: number;
  totalSlots: number;
  slotsMatched: number;
  maxPrimaryScore: number;
  slots: Record<string, HomeworkExamSlotMeta>;
}

export interface HomeworkData {
  title: string;
  description?: string;
  questions: HomeworkQuestion[];
  examMeta?: HomeworkExamMeta;
}

export interface HomeworkLike {
  title?: string;
  description?: string;
  questions?: ReadonlyArray<HomeworkQuestion | FlattenedQuestion>;
  examMeta?: HomeworkExamMeta;
}

export interface SanitizeHomeworkOptions {
  includeAnswers?: boolean;
}

export interface SanitizedHomeworkData {
  title: string;
  description: string;
  questions: HomeworkQuestion[];
  examMeta?: HomeworkExamMeta;
}

export interface GradeOptions {
  allowBlank?: boolean;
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

export interface HomeworkSnapshotData extends HomeworkData {
  gradingMode?: string;
}

export const FRACTION_RE = /^(-?\d+)\s*\/\s*(-?\d+)$/;
export const LEAF_TYPES: ReadonlySet<string> = new Set<QuestionType>([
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
export const VISUAL_KINDS: ReadonlySet<string> = new Set<QuestionVisualKind>([
  'plot',
  'geometry',
  'numberline',
  'chart',
  'image',
]);

export const MAX_NUMBER_LEN = 24;
export const MAX_PROMPT_LEN = 2000;
export const MAX_SOLUTION_LEN = 6000;
export const MAX_VISUAL_SPEC_LEN = 8000;
export const MAX_VISUAL_URL_LEN = 1000;
export const MAX_VISUAL_TEXT_LEN = 300;
export const MAX_TOP_QUESTIONS = 100;
export const MAX_SUBQUESTIONS = 50;
export const MAX_TOTAL_LEAVES = 200;

export const SUB_LETTERS: readonly string[] = [
  'а', 'б', 'в', 'г', 'д', 'е', 'ж', 'з', 'и', 'к',
  'л', 'м', 'н', 'о', 'п', 'р', 'с', 'т', 'у', 'ф',
];

export const NOTE_TEXTBOOK_ID_RE = /^[a-z0-9][a-z0-9_-]{0,79}$/;
export const MAX_NOTE_TEXTBOOKS = 20;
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

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export function cleanNumber(value: unknown): string {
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

export function parseFraction(value: unknown): FractionAnswer | null {
  const m = typeof value === 'string' ? FRACTION_RE.exec(value) : null;
  if (!m) return null;
  const numerator = Number(m[1]);
  const denominator = Number(m[2]);
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator) || denominator === 0) return null;
  return { numerator, denominator };
}

export function isSafeImageUrl(url: string): boolean {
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
