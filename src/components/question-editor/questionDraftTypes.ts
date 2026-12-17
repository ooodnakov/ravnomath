import type { AnswerValue, QuestionType, QuestionVisual } from '../../types.ts';
import type { VisualDraft } from './visualDraftModel.ts';

export const MAX_TITLE = 160;
export const MAX_NUMBER = 24;
export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 10;
export const MIN_MATCH_ITEMS = 2;
export const MAX_MATCH_ITEMS = 12;
export const MAX_SUBQUESTIONS = 50;
export const MAX_SOLUTION_LEN = 6000;
export const MAX_PROMPT_LEN = 2000;
export const MAX_PLACEHOLDER_LEN = 160;

export const INTEGER_PATTERN = /^[+-]?\d+$/;
export const FRACTION_PATTERN = /^\s*([+-]?\d+)\s*\/\s*([+-]?\d+)\s*$/;

export const INTERVAL_KEYS = [
  { label: '−∞', insert: '-∞', aria: 'Минус бесконечность' },
  { label: '+∞', insert: '+∞', aria: 'Плюс бесконечность' },
  { label: '∪', insert: ' ∪ ', aria: 'Объединение' },
  { label: ';', insert: '; ', aria: 'Точка с запятой' },
  { label: '(', insert: '(', aria: 'Круглая открывающая скобка' },
  { label: ')', insert: ')', aria: 'Круглая закрывающая скобка' },
  { label: '[', insert: '[', aria: 'Квадратная открывающая скобка' },
  { label: ']', insert: ']', aria: 'Квадратная закрывающая скобка' },
  { label: '∅', insert: '∅', aria: 'Пустое множество' },
] as const;

export type EditorLeafType = QuestionType;
export type EditorQuestionType = EditorLeafType | 'group';

export interface OptionDraft {
  key: string;
  text: string;
}

export interface MatchingLeftDraft {
  key: string;
  text: string;
  rightKey: string;
}

export interface LeafDraft {
  key: string;
  originalId?: string;
  number: string;
  prompt: string;
  type: EditorLeafType;
  topic: string;
  hint: string;
  solution: string;
  visual: VisualDraft;
  options: OptionDraft[];
  answerId: string;
  multiAnswerIds: string[];
  numberAnswer: string;
  numberSetAnswer: string;
  numerator: string;
  denominator: string;
  intervalAnswer: string;
  intervalPlaceholder: string;
  expressionAnswer: string;
  variablesText: string;
  expressionPlaceholder: string;
  matchLeft: MatchingLeftDraft[];
  matchRight: OptionDraft[];
  openAnswer: string;
  rubric: string;
  maxPoints: string;
}

export interface QuestionDraft extends Omit<LeafDraft, 'type'> {
  type: EditorQuestionType;
  subquestions: LeafDraft[];
}

export interface LeafQuestionLike {
  id?: string;
  type?: string;
  prompt?: string;
  number?: string;
  topic?: string;
  hint?: string;
  solution?: string;
  visual?: QuestionVisual | null;
  options?: string[];
  left?: string[];
  right?: string[];
  answer?: AnswerValue;
  correct?: string;
  modelAnswer?: string;
  rubric?: string;
  variables?: string[];
  placeholder?: string;
  maxPoints?: number;
}

export interface PublishLeafQuestion {
  id: string;
  type: EditorLeafType;
  prompt: string;
  number?: string;
  topic?: string;
  hint?: string;
  solution?: string;
  visual?: QuestionVisual;
  options?: string[];
  left?: string[];
  right?: string[];
  answer?: AnswerValue;
  variables?: string[];
  placeholder?: string;
  rubric?: string;
  maxPoints?: number;
}

export interface PublishGroupQuestion {
  id: string;
  type: 'group';
  prompt: string;
  number?: string;
  topic?: string;
  hint?: string;
  solution?: string;
  visual?: QuestionVisual;
  subquestions: PublishLeafQuestion[];
}

export type PublishQuestion = PublishLeafQuestion | PublishGroupQuestion;

export interface PublishBody {
  title: string;
  description: string;
  questions: PublishQuestion[];
  gradingMode?: string;
  allowAttachments?: boolean;
  moduleId?: string | null;
}

export interface ValidateLeafOptions {
  mode?: 'homework' | 'bank';
}

export function parseVariablesList(raw: string): string[] {
  return raw
    .split(/[\s,;]+/)
    .map((v) => v.trim())
    .filter(Boolean)
    .slice(0, 12);
}
