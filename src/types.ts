export type QuestionType = 'choice' | 'number';

export interface ChoiceQuestion {
  id: string;
  type: 'choice';
  prompt: string;
  options: string[];
  hint?: string;
}

export interface NumberQuestion {
  id: string;
  type: 'number';
  prompt: string;
  hint?: string;
}

export type Question = ChoiceQuestion | NumberQuestion;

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

export type AnswerValue = string | number;
export type Answers = Record<string, AnswerValue>;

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
  results: Record<string, boolean>;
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
