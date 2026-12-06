export type QuestionType = 'choice' | 'number' | 'fraction';

export interface QuestionBase {
  id: string;
  prompt: string;
  hint?: string;
  topic?: string;
}

export interface ChoiceQuestion extends QuestionBase {
  type: 'choice';
  options: string[];
}

export interface NumberQuestion extends QuestionBase {
  type: 'number';
}

export interface FractionQuestion extends QuestionBase {
  type: 'fraction';
}

export type Question = ChoiceQuestion | NumberQuestion | FractionQuestion;

export interface FractionAnswer {
  numerator: number;
  denominator: number;
}

export type AnswerValue = string | number | FractionAnswer;
export type Answers = Record<string, AnswerValue>;

export type SelfCheck = 'alone' | 'hint' | 'stuck';
export type GrammaticalGender = 'female' | 'male' | 'neutral';
export type QuestionResult = boolean | null;

export interface Homework {
  id: string;
  title: string;
  description: string;
  questions: Question[];
  createdAt: string;
}

export interface HomeworkListResponse {
  homeworks: Homework[];
}

export interface SubmitPayload {
  homeworkId: string;
  answers: Answers;
  skipped: string[];
  selfChecks: Record<string, SelfCheck>;
  hintsOpened: string[];
}

export interface SubmitResponse {
  ok: true;
}

export interface AdminHomeworkRow {
  id: string;
  title: string;
  data: {
    title: string;
    description?: string;
    questions: Array<Question & { answer?: AnswerValue }>;
  };
  created_at: string;
}

export interface AdminSubmission {
  id: string;
  answers: Answers;
  results: Record<string, QuestionResult | undefined>;
  skipped?: string[];
  self_checks?: Record<string, SelfCheck>;
  hints_opened?: string[];
  comments?: Record<string, string>;
  created_at: string;
  title: string;
  data: {
    title: string;
    description?: string;
    questions: Array<Question & { answer?: AnswerValue }>;
  };
}

export interface AdminResultsResponse {
  submissions: AdminSubmission[];
}

export interface AdminHomeworkListResponse {
  homeworks: AdminHomeworkRow[];
}

export interface PublishHomeworkResponse {
  id: string;
}

export interface InitResponse {
  ok: true;
}

export interface CommentResponse {
  ok: true;
}

export interface Note {
  id: string;
  title: string;
  topic: string;
  summary: string;
  content: string;
  order?: number;
  source?: 'repo' | 'db';
  createdAt: string;
  updatedAt: string;
}

export interface NoteInput {
  title: string;
  topic: string;
  summary: string;
  content: string;
  order?: number | null;
}

export interface NotesListResponse {
  notes: Note[];
}

export interface NoteResponse {
  note: Note;
}
