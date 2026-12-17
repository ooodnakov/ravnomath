import type { GrammaticalGender } from '../types';

export type { GrammaticalGender };

export type UserRole = 'student' | 'teacher' | 'admin';

export interface PlatformUser {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
  grammaticalGender: GrammaticalGender;
  grade: string;
  telegramId: string | null;
  telegramUsername?: string;
  telegramContact?: string;
  emailVerified?: boolean;
  emailVerifiedAt?: string | null;
  emailNotifications?: boolean;
  timezone: string;
  active: boolean;
  createdAt: string;
}

export interface AuthMeResponse {
  user: PlatformUser | null;
  unreadNotifications: number;
  hasUsers: boolean;
  emailVerificationEnabled?: boolean;
  publicSignupEnabled?: boolean;
}

export type SubmissionStatus =
  | 'submitted'
  | 'in_review'
  | 'reviewed'
  | 'needs_revision';

export type AssignmentStatus =
  | 'todo'
  | 'in_progress'
  | 'submitted'
  | 'reviewed'
  | 'needs_revision'
  | 'revision';

export type StudentAssignmentStatus = AssignmentStatus | 'in_review';

export type ReviewVerdict = 'correct' | 'partial' | 'incorrect' | 'revision';

export interface AnnotationGeometry {
  x: number;
  y: number;
  w?: number;
  h?: number;
}

export interface QuestionReview {
  id?: string;
  questionId: string;
  reviewerId?: string | null;
  verdict: ReviewVerdict;
  points: number;
  maxPoints: number;
  commentMd: string;
  createdAt?: string;
  updatedAt?: string;
}

export type PlanItemKind = 'lesson' | 'assignment' | 'milestone';

export type PlanItemStatus =
  | 'todo'
  | 'in_progress'
  | 'submitted'
  | 'done'
  | 'needs_revision';

export interface PlanItem {
  id: string;
  planId: string;
  kind: PlanItemKind;
  lessonId: string | null;
  assignmentId: string | null;
  title: string;
  dueAt: string | null;
  sortOrder: number;
  status: PlanItemStatus;
  createdAt: string;
  lessonTitle?: string;
  lessonTopic?: string;
  assignmentStatus?: string;
  homeworkTitle?: string;
}

export type StudyPlanItem = PlanItem;

export interface StudyPlan {
  id: string;
  studentId: string;
  teacherId: string | null;
  title: string;
  active: boolean;
  createdAt: string;
  items: PlanItem[];
}
