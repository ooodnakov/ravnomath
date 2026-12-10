import type {
  AnswerValue,
  Answers,
  ChoiceQuestion,
  ExpressionQuestion,
  FractionQuestion,
  GrammaticalGender,
  IntervalQuestion,
  MatchingQuestion,
  MultiChoiceQuestion,
  NumberQuestion,
  NumberSetQuestion,
  QuestionBase,
  QuestionResult,
  QuestionVisual,
  SelfCheck,
} from '../types';

export type UserRole = 'student' | 'teacher' | 'admin';

export interface PlatformUser {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
  grammaticalGender: GrammaticalGender;
  grade: string;
  telegramId?: string | null;
  telegramUsername?: string;
  telegramContact?: string;
  emailVerified?: boolean;
  emailVerifiedAt?: string | null;
  emailNotifications?: boolean;
  timezone: string;
  active?: boolean;
  createdAt?: string;
}

export interface TelegramAuthConfig {
  enabled: boolean;
  botNotificationsEnabled: boolean;
}

export interface ProfileUpdateInput {
  fullName?: string;
  grammaticalGender?: GrammaticalGender;
  grade?: string;
  telegramContact?: string | null;
  timezone?: string;
  emailNotifications?: boolean;
}

export interface PersonalMcpToken {
  id: string;
  label: string;
  lastUsedAt: string | null;
  createdAt: string;
}

export interface MyMcpTokensResponse {
  tokens: PersonalMcpToken[];
  role: UserRole;
  endpoint: string;
}

export interface CreateMyMcpTokenResponse {
  token: string;
  item: PersonalMcpToken;
  role: UserRole;
  endpoint: string;
}

export interface LessonNoteAnchor {
  quote: string;
  prefix?: string;
  suffix?: string;
}

export interface LessonNote {
  id: string;
  noteId: string;
  content: string;
  quote?: string;
  prefix?: string;
  suffix?: string;
  createdAt: string;
  updatedAt: string;
  lessonTitle?: string;
  lessonTopic?: string;
}

export interface AuthMeResponse {
  user: PlatformUser | null;
  unreadNotifications: number;
  hasUsers: boolean;
  emailVerificationEnabled?: boolean;
}

export interface AuthUserResponse {
  user: PlatformUser;
  emailVerificationEnabled?: boolean;
  verificationEmailSent?: boolean;
}

export interface OpenQuestion extends QuestionBase {
  type: 'open';
  maxPoints?: number;
}

export type PlatformLeafQuestion =
  | (ChoiceQuestion & { maxPoints?: number; answer?: AnswerValue })
  | (MultiChoiceQuestion & { maxPoints?: number; answer?: AnswerValue })
  | (NumberQuestion & { maxPoints?: number; answer?: AnswerValue })
  | (NumberSetQuestion & { maxPoints?: number; answer?: AnswerValue })
  | (FractionQuestion & { maxPoints?: number; answer?: AnswerValue })
  | (IntervalQuestion & { maxPoints?: number; answer?: AnswerValue })
  | (ExpressionQuestion & { maxPoints?: number; answer?: AnswerValue })
  | (MatchingQuestion & { maxPoints?: number; answer?: AnswerValue })
  | (OpenQuestion & { answer?: AnswerValue });

export interface PlatformQuestionGroup extends QuestionBase {
  type?: 'group';
  subquestions: PlatformLeafQuestion[];
}

export type PlatformQuestion = PlatformLeafQuestion | PlatformQuestionGroup;

export type FlattenedPlatformQuestion = PlatformLeafQuestion & {
  number: string;
  displayNumber: string;
  parentId?: string;
  parentNumber?: string;
  parentPrompt?: string;
  parentHint?: string;
  parentVisual?: QuestionVisual;
};

export interface PlatformHomework {
  id: string;
  title: string;
  description: string;
  questions: PlatformQuestion[];
  createdAt?: string;
}

export type AssignmentStatus =
  | 'todo'
  | 'in_progress'
  | 'submitted'
  | 'in_review'
  | 'reviewed'
  | 'needs_revision'
  | 'revision';

export type SubmissionStatus =
  | 'submitted'
  | 'in_review'
  | 'reviewed'
  | 'needs_revision';

export type ReviewVerdict = 'correct' | 'partial' | 'incorrect' | 'revision';

export type PlanItemKind = 'lesson' | 'assignment' | 'milestone';

export interface StudyPlanItem {
  id: string;
  planId?: string;
  kind: PlanItemKind;
  lessonId: string | null;
  assignmentId: string | null;
  title: string;
  dueAt: string | null;
  sortOrder: number;
  status: string;
  lessonTitle?: string;
  lessonTopic?: string;
  assignmentStatus?: string;
  homeworkTitle?: string;
}

export interface StudyPlan {
  id: string;
  studentId?: string;
  teacherId?: string | null;
  title: string;
  active: boolean;
  createdAt?: string;
  items: StudyPlanItem[];
}

export interface StudentAssignment {
  id: string;
  studentId?: string;
  homeworkId: string;
  teacherId?: string | null;
  title: string;
  titleOverride?: string;
  description: string;
  dueAt: string | null;
  maxAttempts: number;
  status: AssignmentStatus;
  showAnswersAfterReview: boolean;
  gradingMode?: string;
  allowAttachments?: boolean;
  attemptsUsed: number;
  questionCount: number;
  topics: string[];
  lastSubmissionId: string | null;
  lastSubmissionStatus: SubmissionStatus | null;
  draftUpdatedAt: string | null;
  createdAt: string;
}

export interface DraftPayload {
  answers?: Record<string, string>;
  selfChecks?: Record<string, SelfCheck>;
  hintsOpened?: string[];
  skipped?: string[];
}

export interface ServerDraft {
  payload: DraftPayload;
  updatedAt: string | null;
}

export interface AnnotationGeometry {
  x: number;
  y: number;
  w?: number;
  h?: number;
}

export interface AttachmentAnnotation {
  id: string;
  attachmentId?: string;
  authorId?: string | null;
  kind: 'pin' | 'rect';
  geometry: AnnotationGeometry;
  commentMd: string;
  color?: string;
  createdAt?: string;
}

export interface SubmissionAttachment {
  id: string;
  assignmentId?: string | null;
  submissionId?: string | null;
  questionId: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  width?: number | null;
  height?: number | null;
  pageOrder?: number;
  url: string;
  createdAt?: string;
  annotations: AttachmentAnnotation[];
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

export interface AssignmentSubmissionSummary {
  id: string;
  attemptNo: number;
  status: SubmissionStatus;
  manualScore: number | null;
  maxScore: number | null;
  createdAt: string;
  reviewedAt: string | null;
}

export interface AssignmentDetail {
  assignment: StudentAssignment;
  homework: PlatformHomework;
  draft: ServerDraft;
  attachments: SubmissionAttachment[];
  submissions: AssignmentSubmissionSummary[];
}

export interface AssignmentSubmitPayload {
  answers: Answers;
  skipped: string[];
  selfChecks: Record<string, SelfCheck>;
  hintsOpened: string[];
  attachmentIds: string[];
}

export interface AssignmentSubmitResponse {
  ok?: true;
  submission: {
    id: string;
    assignmentId: string;
    homeworkId: string;
    attemptNo: number;
    status: SubmissionStatus;
    autoGraded?: boolean;
    autoScore?: number | null;
    manualScore?: number | null;
    maxScore?: number | null;
    answersVisible?: boolean;
    results?: Record<string, QuestionResult | undefined>;
    createdAt: string;
    reviewedAt?: string | null;
  };
}

export interface StudentSubmissionSummary {
  id: string;
  homeworkId: string;
  assignmentId: string | null;
  title: string;
  attemptNo: number;
  status: SubmissionStatus;
  autoScore: number | null;
  manualScore: number | null;
  maxScore: number | null;
  summaryComment: string;
  createdAt: string;
  reviewedAt: string | null;
}

export interface SubmissionDetail {
  id: string;
  homeworkId: string;
  assignmentId: string | null;
  homeworkTitle: string;
  attemptNo: number;
  status: SubmissionStatus;
  autoGraded?: boolean;
  answers: Answers;
  results: Record<string, QuestionResult | undefined> | null;
  skipped: string[];
  selfChecks: Record<string, SelfCheck>;
  hintsOpened: string[];
  comments: Record<string, string>;
  autoScore: number | null;
  manualScore: number | null;
  maxScore: number | null;
  summaryComment: string;
  submittedAt: string;
  reviewedAt: string | null;
  answersVisible: boolean;
  questions: PlatformQuestion[];
  reviews: QuestionReview[];
  attachments: SubmissionAttachment[];
}

export interface LessonProgress {
  userId?: string;
  lessonId: string;
  status: 'unread' | 'reading' | 'completed';
  scrollPct: number;
  bookmarks: unknown[];
  completedAt: string | null;
  updatedAt: string | null;
}

export interface QrTokenResponse {
  token: string;
  expiresAt: string;
  uploadPath: string;
}

export interface QrSessionInfo {
  assignmentId: string;
  assignmentTitle: string;
  questionId: string;
  questionPrompt: string;
  expiresAt: string;
  attachments: SubmissionAttachment[];
}

export interface TopicMastery {
  topic: string;
  attempts: number;
  correct: number;
  accuracy: number;
  stability: number;
  difficulty: number;
  masteryScore: number;
  retrievability: number;
  dueForReview: boolean;
  lastPracticedAt: string | null;
  nextReviewAt: string | null;
}

export interface NotificationItem {
  id: string;
  kind: string;
  title: string;
  body: string;
  link: string | null;
  readAt: string | null;
  createdAt: string;
}

export interface NotificationsResponse {
  notifications: NotificationItem[];
  unreadCount: number;
}

export interface RevisionDraftContext {
  assignmentId: string;
  submissionId: string;
  attemptNo: number;
  previousAnswers: Answers;
  revisionQuestionIds: string[];
}

export interface StudentCourseCatalogNote {
  id: string;
  title: string;
  topic: string;
  summary: string;
  order: number;
  completed: boolean;
}

export interface StudentCourseCatalogModule {
  id: string;
  courseId: string;
  title: string;
  topic: string;
  sortOrder: number;
  createdAt: string;
  notes: StudentCourseCatalogNote[];
}

export interface StudentCourseCatalogItem {
  id: string;
  slug: string;
  title: string;
  description: string;
  gradeRange: string;
  status: 'active' | 'draft' | 'archived';
  createdAt: string;
  enrolled: boolean;
  selfEnrolled: boolean;
  totalLessonCount: number;
  completedLessonCount: number;
  modules: StudentCourseCatalogModule[];
}
