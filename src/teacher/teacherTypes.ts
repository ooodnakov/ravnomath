import type { AnswerValue, QuestionResult, SelfCheck } from '../types';

export type UserRole = 'student' | 'teacher' | 'admin';
export type GrammaticalGender = 'female' | 'male' | 'neutral';

export interface PlatformUser {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
  telegramId: string | null;
  timezone: string;
  active: boolean;
  createdAt: string;
  grammaticalGender?: GrammaticalGender;
  grade?: string;
}

export type AdminUser = PlatformUser;

export interface AuthMeResponse {
  user: PlatformUser | null;
  unreadNotifications: number;
  hasUsers: boolean;
}

export type ExtendedQuestionType = 'choice' | 'number' | 'fraction' | 'open' | 'expression';

export interface TeacherQuestion {
  id: string;
  type: ExtendedQuestionType;
  prompt: string;
  number?: string;
  displayNumber?: string;
  parentId?: string;
  parentNumber?: string;
  parentPrompt?: string;
  parentHint?: string;
  topic?: string;
  hint?: string;
  options?: string[];
  answer?: AnswerValue;
  rubric?: string;
  maxPoints?: number;
  placeholder?: string;
  variables?: string[];
}

export interface TeacherQuestionGroup {
  id: string;
  type?: 'group';
  number?: string;
  prompt: string;
  topic?: string;
  hint?: string;
  subquestions: TeacherQuestion[];
}

export type TeacherHomeworkQuestion = TeacherQuestion | TeacherQuestionGroup;

export type SubmissionStatus = 'submitted' | 'in_review' | 'needs_revision' | 'reviewed';
export type ReviewVerdict = 'correct' | 'partial' | 'incorrect' | 'revision';
export type AnnotationKind = 'pin' | 'rect';
export type OcrRunStatus = 'queued' | 'processing' | 'done' | 'failed';
export type OcrConfidence = 'high' | 'medium' | 'low';

export interface OcrRegion {
  attachmentId: string;
  pageIndex: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface OcrQuestionMatch {
  questionId: string;
  writtenLabel: string;
  solutionMd: string;
  extractedAnswer: string | null;
  confidence: OcrConfidence;
  autoCheck: boolean | null;
  issues: string;
  regions: OcrRegion[];
}

export interface OcrRawPage {
  attachmentId: string;
  pageIndex: number;
  text: string;
  durationMs?: number;
}

export interface SubmissionOcrRun {
  id: string;
  submissionId: string;
  jobId: string | null;
  status: OcrRunStatus;
  model: string;
  workerId: string;
  matches: OcrQuestionMatch[];
  rawPages: OcrRawPage[];
  error: string | null;
  durationMs: number | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
}

export interface AnnotationGeometry {
  x: number;
  y: number;
  w?: number;
  h?: number;
}

export interface PhotoAnnotation {
  id: string;
  attachmentId: string;
  authorId: string | null;
  kind: AnnotationKind;
  geometry: AnnotationGeometry;
  commentMd: string;
  color: string;
  createdAt: string;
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
  pageOrder: number;
  url: string;
  annotations: PhotoAnnotation[];
  createdAt: string;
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

export interface PreviousAttemptSummary {
  id: string;
  attemptNo: number;
  status: SubmissionStatus;
  autoScore: number | null;
  manualScore: number | null;
  maxScore: number | null;
  submittedAt: string;
  reviewedAt: string | null;
}

export interface ReviewQueueItem {
  id: string;
  assignmentId: string | null;
  homeworkId: string;
  homeworkTitle: string;
  studentId: string | null;
  studentName: string;
  studentEmail: string;
  attemptNo: number;
  status: SubmissionStatus;
  autoScore: number | null;
  manualScore: number | null;
  maxScore: number | null;
  attachmentCount: number;
  ocrStatus?: OcrRunStatus | null;
  submittedAt: string;
  reviewedAt: string | null;
  topics: string[];
}

export interface TeacherSubmissionStudent {
  id: string | null;
  fullName: string;
  email: string;
  grammaticalGender?: GrammaticalGender;
  grade?: string;
}

export interface TeacherSubmissionDetail {
  id: string;
  assignmentId: string | null;
  homeworkId: string;
  homeworkTitle: string;
  studentId: string | null;
  studentName: string;
  studentEmail: string;
  student?: TeacherSubmissionStudent;
  attemptNo: number;
  status: SubmissionStatus;
  answers: Record<string, AnswerValue>;
  results: Record<string, QuestionResult | undefined>;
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
  questions: TeacherQuestion[];
  reviews: QuestionReview[];
  attachments: SubmissionAttachment[];
  ocr: SubmissionOcrRun | null;
  ocrWorkerOnline: boolean;
  previousAttempts: PreviousAttemptSummary[];
}

export interface StudentSummary extends PlatformUser {
  notes: string;
  assignmentsCount: number;
  submissionsCount: number;
}

export interface TopicMasteryItem {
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

export type PlanItemKind = 'lesson' | 'assignment' | 'milestone';
export type PlanItemStatus = 'todo' | 'in_progress' | 'submitted' | 'done' | 'needs_revision';

export interface StudyPlanItem {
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

export interface StudyPlan {
  id: string;
  studentId: string;
  teacherId: string | null;
  title: string;
  active: boolean;
  createdAt: string;
  items: StudyPlanItem[];
}

export type AssignmentStatus = 'todo' | 'in_progress' | 'submitted' | 'reviewed' | 'needs_revision' | 'revision';

export interface TeacherAssignment {
  id: string;
  studentId: string;
  homeworkId: string;
  teacherId: string | null;
  titleOverride: string;
  title: string;
  dueAt: string | null;
  maxAttempts: number;
  status: AssignmentStatus;
  showAnswersAfterReview: boolean;
  createdAt: string;
  studentName?: string;
  gradingMode?: string;
  allowAttachments?: boolean;
  attemptsUsed?: number;
}

export interface StudentSubmissionBrief {
  id: string;
  homeworkId: string;
  assignmentId: string | null;
  homeworkTitle: string;
  attemptNo: number;
  status: SubmissionStatus;
  autoScore: number | null;
  manualScore: number | null;
  maxScore: number | null;
  createdAt: string;
  reviewedAt: string | null;
}

export interface StudentEnrollment {
  id: string;
  courseId: string;
  courseTitle: string;
  courseSlug: string;
  status: string;
}

export interface StudentDetailData {
  student: PlatformUser & { notes: string };
  enrollments: StudentEnrollment[];
  submissions: StudentSubmissionBrief[];
}

export interface CourseModule {
  id: string;
  courseId: string;
  title: string;
  topic: string;
  sortOrder: number;
  createdAt: string;
}

export type CourseStatus = 'active' | 'draft' | 'archived';

export interface Course {
  id: string;
  slug: string;
  title: string;
  description: string;
  gradeRange: string;
  status: CourseStatus;
  ownerId: string | null;
  createdAt: string;
  modules: CourseModule[];
}

export interface QuestionBankItem {
  id: string;
  topic: string;
  difficulty: number;
  question: TeacherQuestion;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface InviteItem {
  id: string;
  codePreview: string;
  role: 'student' | 'teacher';
  createdBy: string | null;
  teacherId: string | null;
  courseId: string | null;
  maxUses: number;
  usedCount: number;
  expiresAt: string | null;
  createdAt: string;
}

export interface McpTokenItem {
  id: string;
  label: string;
  lastUsedAt: string | null;
  createdAt: string;
}

export interface TeacherStudentLink {
  teacherId: string;
  studentId: string;
  notes: string;
  createdAt: string;
}

export interface AdminUsersResponse {
  users: PlatformUser[];
  teacherStudents: TeacherStudentLink[];
}

export interface DeleteTeacherStudentResponse {
  ok: true;
  mode: 'deleted' | 'unlinked';
  studentId?: string;
  deletedUserId?: string;
}

export interface DeleteAdminUserResponse {
  ok: true;
  deletedUserId: string;
}
