export type QuestionType = 'choice' | 'number' | 'fraction';

export interface QuestionBase {
  id: string;
  prompt: string;
  number?: string;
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

export interface ExpressionQuestion extends QuestionBase {
  type: 'expression';
  placeholder?: string;
  variables?: string[];
}

export interface OpenQuestionBase extends QuestionBase {
  type: 'open';
  maxPoints?: number;
}

export type LeafQuestion =
  | ChoiceQuestion
  | NumberQuestion
  | FractionQuestion
  | ExpressionQuestion
  | OpenQuestionBase;

export interface QuestionGroup<TSub extends QuestionBase = LeafQuestion> extends QuestionBase {
  type?: 'group';
  subquestions: TSub[];
}

export type Question = LeafQuestion | QuestionGroup<LeafQuestion>;

export type AdminLeafQuestion = LeafQuestion & {
  answer?: AnswerValue;
  rubric?: string;
  modelAnswer?: string;
  correct?: string;
  maxPoints?: number;
};

export type AdminQuestion = AdminLeafQuestion | QuestionGroup<AdminLeafQuestion>;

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
  gradingMode?: string;
  allowAttachments?: boolean;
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
}

export interface AdminHomeworkRow {
  id: string;
  title: string;
  data: {
    title: string;
    description?: string;
    questions: AdminQuestion[];
    gradingMode?: string;
    allowAttachments?: boolean;
    moduleId?: string | null;
  };
  created_at: string;
  module_id?: string | null;
  grading_mode?: string;
  allow_attachments?: boolean;
  created_by?: string | null;
  submission_count?: number;
  assignment_count?: number;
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

export interface AdminHomeworkListResponse {
  homeworks: AdminHomeworkRow[];
}

export interface PublishHomeworkResponse {
  id: string;
  homework?: AdminHomeworkRow;
}

export interface UpdateHomeworkResponse {
  ok: true;
  id: string;
  homework: AdminHomeworkRow;
}

export interface DeleteHomeworkResponse {
  ok: true;
  deletedSubmissions?: number;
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
  moduleId?: string | null;
  createdBy?: string | null;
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
