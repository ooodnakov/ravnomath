import type {
  AdminHomeworkData,
  AdminHomeworkListResponse,
  AdminHomeworkRow,
  AdminLeafQuestion,
  AdminQuestion,
  AdminQuestionGroup,
  AnswerValue,
  DeleteHomeworkResponse,
  FractionAnswer,
  GradingMode,
  HomeworkWriteBody,
  PublishHomeworkResponse,
  QuestionVisual,
  UpdateHomeworkResponse,
} from '../shared/contracts/homework.ts';
import type {
  Note,
  NoteResponse,
  NoteSource,
  NoteWriteBody,
  NotesListResponse,
} from '../shared/contracts/notes.ts';
import type {
  NoteTextbookRef,
  NoteTextbookRefInput,
  Textbook,
  TextbookLessonLink,
  TextbookResponse,
  TextbookWithLessons,
  TextbookWriteBody,
  TextbooksListResponse,
} from '../shared/contracts/textbooks.ts';

export type {
  AdminHomeworkData,
  AdminHomeworkListResponse,
  AdminHomeworkRow,
  AdminLeafQuestion,
  AdminQuestion,
  AdminQuestionGroup,
  AnswerValue,
  DeleteHomeworkResponse,
  FractionAnswer,
  GradingMode,
  HomeworkWriteBody,
  Note,
  NoteResponse,
  NoteSource,
  NoteTextbookRef,
  NoteTextbookRefInput,
  NoteWriteBody,
  NotesListResponse,
  PublishHomeworkResponse,
  QuestionVisual,
  Textbook,
  TextbookLessonLink,
  TextbookResponse,
  TextbookWithLessons,
  TextbookWriteBody,
  TextbooksListResponse,
  UpdateHomeworkResponse,
};

export type StudyNote = Note;
export type TextbookRef = NoteTextbookRef;
export type TextbookItem = TextbookWithLessons;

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

export interface QuestionBase {
  id: string;
  prompt: string;
  number?: string;
  hint?: string;
  topic?: string;
  visual?: QuestionVisual;
  solution?: string;
}

export interface ChoiceQuestion extends QuestionBase {
  type: 'choice';
  options: string[];
}

export interface MultiChoiceQuestion extends QuestionBase {
  type: 'multi_choice';
  options: string[];
}

export interface NumberQuestion extends QuestionBase {
  type: 'number';
}

export interface NumberSetQuestion extends QuestionBase {
  type: 'number_set';
}

export interface FractionQuestion extends QuestionBase {
  type: 'fraction';
}

export interface IntervalQuestion extends QuestionBase {
  type: 'interval';
  placeholder?: string;
}

export interface ExpressionQuestion extends QuestionBase {
  type: 'expression';
  placeholder?: string;
  variables?: string[];
}

export interface MatchingQuestion extends QuestionBase {
  type: 'matching';
  left: string[];
  right: string[];
}

export interface OpenQuestionBase extends QuestionBase {
  type: 'open';
  maxPoints?: number;
}

export type LeafQuestion =
  | ChoiceQuestion
  | MultiChoiceQuestion
  | NumberQuestion
  | NumberSetQuestion
  | FractionQuestion
  | IntervalQuestion
  | ExpressionQuestion
  | MatchingQuestion
  | OpenQuestionBase;

export interface QuestionGroup<TSub extends QuestionBase = LeafQuestion> extends QuestionBase {
  type?: 'group';
  subquestions: TSub[];
}

export type Question = LeafQuestion | QuestionGroup<LeafQuestion>;

export type Answers = Record<string, AnswerValue>;

export type SelfCheck = 'alone' | 'hint' | 'stuck';
export type GrammaticalGender = 'female' | 'male' | 'neutral';
export type QuestionResult = boolean | null;

import type { HomeworkExamMeta } from '../shared/homework/types.ts';

export interface Homework {
  id: string;
  title: string;
  description: string;
  questions: Question[];
  gradingMode?: string;
  allowAttachments?: boolean;
  examMeta?: HomeworkExamMeta;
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
  attachmentIds?: string[];
}

export interface SubmitResponse {
  ok: true;
  submissionId?: string;
  attachedCount?: number;
  status?: 'submitted' | 'reviewed';
  autoGraded?: boolean;
  autoScore?: number;
  maxScore?: number;
  results?: Record<string, QuestionResult | undefined>;
  answers?: Answers;
  skipped?: string[];
  homework?: {
    title: string;
    description?: string;
    questions: AdminQuestion[];
  };
}

export interface AdminSubmissionAttachment {
  id: string;
  assignmentId?: string | null;
  homeworkId?: string | null;
  submissionId?: string | null;
  questionId: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  pageOrder: number;
  url: string;
  createdAt?: string;
}

export interface AdminSubmission {
  id: string;
  answers: Answers;
  results: Record<string, QuestionResult | undefined>;
  skipped?: string[];
  self_checks?: Record<string, SelfCheck>;
  hints_opened?: string[];
  comments?: Record<string, string>;
  attachments?: AdminSubmissionAttachment[];
  created_at: string;
  title: string;
  data: {
    title: string;
    description?: string;
    questions: AdminQuestion[];
  };
}

export interface AdminResultsResponse {
  submissions: AdminSubmission[];
}

export interface InitResponse {
  ok: true;
}

export interface CommentResponse {
  ok: true;
}

export interface NoteInput {
  title: string;
  topic: string;
  summary: string;
  content: string;
  order?: number | null;
  grade?: number | null;
  subject?: string;
  textbooks?: NoteTextbookRefInput[];
}
