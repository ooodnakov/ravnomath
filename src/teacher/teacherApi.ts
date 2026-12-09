import type { DetailedSubmission } from '../../shared/contracts/review.ts';
import { ApiError } from '../api';
import { flattenQuestions } from '../questions';
import {
  assignmentsRpc,
  authAdminRpc,
  bankRpc,
  coursesRpc,
  plansRpc,
  reviewRpc,
  rpcOptions,
  unwrapRpc,
} from '../rpc';
import type { Homework, Note } from '../types';
import type {
  AdminUsersResponse,
  AnnotationGeometry,
  AnnotationKind,
  AssignmentStatus,
  AuthMeResponse,
  BankItemsListResponse,
  BankListQuery,
  Course,
  CourseDetail,
  CourseModule,
  CreateBankItemBody,
  CreateCourseBody,
  CreateCourseModuleBody,
  DeleteAdminUserResponse,
  DeleteTeacherStudentResponse,
  GrammaticalGender,
  InviteItem,
  McpTokenItem,
  OcrConfidence,
  OcrDashboardStatus,
  OcrQuestionMatch,
  OcrRawPage,
  OcrRegion,
  OcrRunStatus,
  PhotoAnnotation,
  PlanItemKind,
  PlanItemStatus,
  PlatformUser,
  QuestionBankFilters,
  QuestionBankItem,
  QuestionReview,
  ReviewQueueItem,
  ReviewVerdict,
  StudentDetailData,
  StudentEnrollment,
  StudentSubmissionBrief,
  StudentSummary,
  StudyPlan,
  StudyPlanItem,
  SubmissionOcrRun,
  SubmissionStatus,
  TeacherAssignment,
  TeacherHomeworkQuestion,
  TeacherQuestion,
  TeacherSubmissionDetail,
  TopicMasteryItem,
  UpdateBankItemBody,
  UpdateCourseBody,
  UpdateCourseModuleBody,
  UserRole,
} from './teacherTypes';

const GENERIC_ERROR = 'Не получилось выполнить запрос. Попробуйте ещё раз.';

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
}

function extractError(data: unknown, status: number): string {
  if (data && typeof data === 'object' && 'error' in data) {
    const val = (data as { error?: unknown }).error;
    if (typeof val === 'string' && val.trim()) return val;
  }
  if (status === 401) return 'Требуется вход в систему.';
  if (status === 403) return 'Недостаточно прав для этого действия.';
  if (status === 404) return 'Запись не найдена.';
  if (status >= 500) return 'Сервер не ответил. Попробуйте ещё раз через минуту.';
  return GENERIC_ERROR;
}

async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  let response: Response;
  try {
    response = await fetch(path, {
      method: options.method ?? 'GET',
      credentials: 'same-origin',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: options.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new ApiError('Нет соединения с сервером. Проверьте интернет.', 0);
  }

  const raw = await response.text();
  let data: unknown = null;
  if (raw) {
    try {
      data = JSON.parse(raw);
    } catch {
      data = null;
    }
  }

  if (!response.ok) {
    throw new ApiError(
      data === null && response.status >= 500
        ? 'Сервер не ответил. Попробуйте ещё раз через минуту.'
        : extractError(data, response.status),
      response.status,
    );
  }

  if (data === null) {
    throw new ApiError('Сервер вернул неожиданный ответ.', response.status);
  }

  return data as T;
}

function asNumberOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function asString(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}

function normalizeGender(v: unknown): GrammaticalGender | undefined {
  if (v === 'female' || v === 'male' || v === 'neutral') return v;
  return undefined;
}

function normalizeUserRole(v: unknown): UserRole {
  if (v === 'admin' || v === 'teacher' || v === 'student') return v;
  return 'student';
}

function normalizeUser(raw: Record<string, unknown>): PlatformUser {
  const grammaticalGender = normalizeGender(raw.grammaticalGender ?? raw.grammatical_gender);
  const grade = typeof raw.grade === 'string' ? raw.grade : undefined;
  return {
    id: asString(raw.id),
    email: asString(raw.email),
    fullName: asString(raw.fullName ?? raw.full_name),
    role: normalizeUserRole(raw.role),
    telegramId: (raw.telegramId ?? raw.telegram_id ?? null) as string | null,
    timezone: asString(raw.timezone, 'Europe/Moscow'),
    active: raw.active !== false,
    createdAt: asString(raw.createdAt ?? raw.created_at),
    ...(grammaticalGender ? { grammaticalGender } : {}),
    ...(grade !== undefined ? { grade } : {}),
  };
}

function normalizeStatus(v: unknown): SubmissionStatus {
  if (v === 'in_review' || v === 'needs_revision' || v === 'reviewed' || v === 'submitted') {
    return v;
  }
  if (v === 'revision') return 'needs_revision';
  return 'submitted';
}

function normalizeOcrStatus(v: unknown): OcrRunStatus | null {
  if (v === 'queued' || v === 'processing' || v === 'done' || v === 'failed') return v;
  return null;
}

function normalizeOcrConfidence(v: unknown): OcrConfidence {
  if (v === 'high' || v === 'medium' || v === 'low') return v;
  return 'medium';
}

function normalizeOcrRun(raw: unknown): SubmissionOcrRun | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const status = normalizeOcrStatus(r.status);
  if (!status) return null;

  const rawMatches = Array.isArray(r.matches) ? r.matches : [];
  const matches: OcrQuestionMatch[] = rawMatches
    .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object' && !Array.isArray(m)))
    .map((m) => {
      const rawRegions = Array.isArray(m.regions) ? m.regions : [];
      const regions: OcrRegion[] = rawRegions
        .filter((reg): reg is Record<string, unknown> => Boolean(reg && typeof reg === 'object'))
        .map((reg) => ({
          attachmentId: asString(reg.attachmentId ?? reg.attachment_id),
          pageIndex: Number(reg.pageIndex ?? reg.page_index ?? 0),
          x: Number(reg.x ?? 0),
          y: Number(reg.y ?? 0),
          w: Number(reg.w ?? 0),
          h: Number(reg.h ?? 0),
        }))
        .filter((reg) => Boolean(reg.attachmentId) && reg.w > 0 && reg.h > 0);
      return {
        questionId: asString(m.questionId ?? m.question_id),
        writtenLabel: asString(m.writtenLabel ?? m.written_label),
        solutionMd: asString(m.solutionMd ?? m.solution_md),
        extractedAnswer:
          typeof m.extractedAnswer === 'string' && m.extractedAnswer.trim()
            ? m.extractedAnswer.trim()
            : typeof m.extracted_answer === 'string' && m.extracted_answer.trim()
              ? m.extracted_answer.trim()
              : null,
        confidence: normalizeOcrConfidence(m.confidence),
        autoCheck: typeof m.autoCheck === 'boolean' ? m.autoCheck : null,
        issues: asString(m.issues),
        regions,
      };
    })
    .filter((m) => Boolean(m.questionId));

  const rawPagesList = Array.isArray(r.rawPages ?? r.raw_pages)
    ? ((r.rawPages ?? r.raw_pages) as unknown[])
    : [];
  const rawPages: OcrRawPage[] = rawPagesList
    .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
    .map((p) => ({
      attachmentId: asString(p.attachmentId ?? p.attachment_id),
      pageIndex: Number(p.pageIndex ?? p.page_index ?? 0),
      text: asString(p.text),
      ...(p.durationMs !== undefined ? { durationMs: Number(p.durationMs) } : {}),
    }))
    .filter((p) => Boolean(p.attachmentId));

  return {
    id: asString(r.id),
    submissionId: asString(r.submissionId ?? r.submission_id),
    jobId: (r.jobId ?? r.job_id ?? null) as string | null,
    status,
    model: asString(r.model),
    workerId: asString(r.workerId ?? r.worker_id),
    matches,
    rawPages,
    error: typeof r.error === 'string' && r.error.trim() ? r.error : null,
    durationMs: asNumberOrNull(r.durationMs ?? r.duration_ms),
    createdAt: asString(r.createdAt ?? r.created_at),
    startedAt: (r.startedAt ?? r.started_at ?? null) as string | null,
    completedAt: (r.completedAt ?? r.completed_at ?? null) as string | null,
    updatedAt: asString(r.updatedAt ?? r.updated_at),
  };
}

function normalizeSubmissionDetail(sub: DetailedSubmission): TeacherSubmissionDetail {
  const rawStudent = sub.student;
  const studentId = rawStudent?.id ?? sub.studentId;
  const studentName = rawStudent?.fullName || sub.studentName || 'Ученик';
  const studentEmail = rawStudent?.email ?? sub.studentEmail;
  const studentGender = normalizeGender(
    rawStudent?.grammaticalGender ?? sub.studentGrammaticalGender,
  );
  const studentGrade = rawStudent?.grade || sub.studentGrade;

  return {
    id: sub.id,
    assignmentId: sub.assignmentId,
    homeworkId: sub.homeworkId,
    homeworkTitle: sub.homeworkTitle || 'Домашняя работа',
    studentId,
    studentName,
    studentEmail,
    student: {
      id: studentId,
      fullName: studentName,
      email: studentEmail,
      ...(studentGender ? { grammaticalGender: studentGender } : {}),
      ...(studentGrade ? { grade: studentGrade } : {}),
    },
    attemptNo: sub.attemptNo,
    status: sub.status,
    answers: sub.answers as TeacherSubmissionDetail['answers'],
    results: sub.results as TeacherSubmissionDetail['results'],
    skipped: sub.skipped.map(String),
    selfChecks: sub.selfChecks as TeacherSubmissionDetail['selfChecks'],
    hintsOpened: sub.hintsOpened.map(String),
    comments: sub.comments as Record<string, string>,
    autoScore: sub.autoScore,
    manualScore: sub.manualScore,
    maxScore: sub.maxScore,
    summaryComment: sub.summaryComment,
    submittedAt: sub.submittedAt,
    reviewedAt: sub.reviewedAt,
    questions: flattenQuestions(sub.questions as unknown as TeacherHomeworkQuestion[]) as TeacherQuestion[],
    reviews: sub.reviews,
    attachments: sub.attachments,
    ocr: sub.ocr,
    ocrWorkerOnline: sub.ocrWorkerOnline,
    previousAttempts: sub.previousAttempts,
  };
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

export async function fetchAuthMe(signal?: AbortSignal): Promise<AuthMeResponse> {
  const data = await apiRequest<{
    user: Record<string, unknown> | null;
    unreadNotifications: number;
    hasUsers: boolean;
  }>('/api/auth/me', { signal });
  return {
    ...data,
    user: data.user ? normalizeUser(data.user) : null,
  };
}

export async function loginWithPassword(
  email: string,
  password: string,
): Promise<{ user: PlatformUser }> {
  const data = await apiRequest<{ user: Record<string, unknown> }>('/api/auth/login', {
    method: 'POST',
    body: { email, password },
  });
  return { user: normalizeUser(data.user) };
}

export function logoutSession(): Promise<{ ok: true }> {
  return apiRequest<{ ok: true }>('/api/auth/logout', { method: 'POST' });
}

// ---------------------------------------------------------------------------
// Review Queue, Grading & Annotations
// ---------------------------------------------------------------------------

export async function fetchReviewQueue(
  filters?: { status?: string; studentId?: string; topic?: string },
  signal?: AbortSignal,
): Promise<ReviewQueueItem[]> {
  const query: { status?: string; studentId?: string; topic?: string } = {};
  if (filters?.status) query.status = filters.status;
  if (filters?.studentId) query.studentId = filters.studentId;
  if (filters?.topic) query.topic = filters.topic;
  const data = await unwrapRpc(
    reviewRpc.api.teacher['review-queue'].$get({ query }, rpcOptions({ signal })),
    { authContext: 'session' },
  );
  return data.items;
}

export async function fetchTeacherSubmission(
  submissionId: string,
  signal?: AbortSignal,
): Promise<TeacherSubmissionDetail> {
  const data = await unwrapRpc(
    reviewRpc.api.teacher.submissions[':id'].$get(
      { param: { id: encodeURIComponent(submissionId) } },
      rpcOptions({ signal }),
    ),
    { authContext: 'session' },
  );
  return normalizeSubmissionDetail(data.submission);
}

export function deleteTeacherSubmission(
  submissionId: string,
): Promise<{ ok: true; id: string }> {
  return unwrapRpc(
    reviewRpc.api.teacher.submissions[':id'].$delete({
      param: { id: encodeURIComponent(submissionId) },
    }),
    { authContext: 'session' },
  );
}

export async function saveQuestionReview(
  submissionId: string,
  payload: {
    questionId: string;
    verdict: ReviewVerdict;
    points: number;
    maxPoints?: number;
    commentMd?: string;
  },
): Promise<QuestionReview> {
  const data = await unwrapRpc(
    reviewRpc.api.teacher.submissions[':id'].review.$post({
      param: { id: encodeURIComponent(submissionId) },
      json: payload,
    }),
    { authContext: 'session' },
  );
  return data.review;
}

export async function finalizeSubmissionReview(
  submissionId: string,
  payload: {
    status: 'reviewed' | 'needs_revision';
    summaryComment?: string;
  },
): Promise<TeacherSubmissionDetail> {
  const data = await unwrapRpc(
    reviewRpc.api.teacher.submissions[':id'].finalize.$post({
      param: { id: encodeURIComponent(submissionId) },
      json: payload,
    }),
    { authContext: 'session' },
  );
  return normalizeSubmissionDetail(data.submission);
}

export async function createAttachmentAnnotation(
  attachmentId: string,
  payload: {
    kind: AnnotationKind;
    geometry: AnnotationGeometry;
    commentMd?: string;
    color?: string;
  },
): Promise<PhotoAnnotation> {
  const data = await unwrapRpc(
    reviewRpc.api.attachments[':id'].annotations.$post({
      param: { id: encodeURIComponent(attachmentId) },
      json: payload,
    }),
    { authContext: 'session' },
  );
  return data.annotation;
}

export function deleteAttachmentAnnotation(
  attachmentId: string,
  annotationId: string,
): Promise<{ ok: true }> {
  return unwrapRpc(
    reviewRpc.api.attachments[':id'].annotations[':annId'].$delete({
      param: {
        id: encodeURIComponent(attachmentId),
        annId: encodeURIComponent(annotationId),
      },
    }),
    { authContext: 'session' },
  );
}

export async function fetchOcrStatus(signal?: AbortSignal): Promise<OcrDashboardStatus> {
  const data = await apiRequest<Partial<OcrDashboardStatus>>('/api/teacher/ocr/status', { signal });
  return {
    configured: Boolean(data.configured),
    workerOnline: Boolean(data.workerOnline),
    onlineWorkersCount: Number(data.onlineWorkersCount ?? (data.workerOnline ? 1 : 0)),
    totalWorkersCount: Number(data.totalWorkersCount ?? (Array.isArray(data.workers) ? data.workers.length : 0)),
    lastSeenAt: typeof data.lastSeenAt === 'string' ? data.lastSeenAt : null,
    workerId: asString(data.workerId),
    model: asString(data.model),
    gpuFreeMb: asNumberOrNull(data.gpuFreeMb),
    queuedCount: Number(data.queuedCount ?? 0),
    processingCount: Number(data.processingCount ?? 0),
    workers: Array.isArray(data.workers) ? data.workers : [],
    summary: data.summary ?? {
      totalRuns: 0,
      doneRuns: 0,
      failedRuns: 0,
      queuedRuns: 0,
      processingRuns: 0,
      runsLast24h: 0,
      runsLast7d: 0,
      totalPages: 0,
      totalMatches: 0,
      avgDurationMs: null,
      avgPageMs: null,
      successRate: null,
    },
    recentRuns: Array.isArray(data.recentRuns) ? data.recentRuns : [],
  };
}

export async function rerunSubmissionOcr(submissionId: string): Promise<SubmissionOcrRun> {
  const data = await apiRequest<{ ocr: Record<string, unknown> }>(
    `/api/teacher/submissions/${encodeURIComponent(submissionId)}/ocr/rerun`,
    { method: 'POST' },
  );
  const normalized = normalizeOcrRun(data.ocr);
  if (!normalized) {
    throw new ApiError('Сервер вернул некорректный статус распознавания.', 500);
  }
  return normalized;
}

// ---------------------------------------------------------------------------
// Students, Mastery, Plans & Assignments
// ---------------------------------------------------------------------------

export async function fetchTeacherStudents(signal?: AbortSignal): Promise<StudentSummary[]> {
  const data = await unwrapRpc(
    authAdminRpc.api.teacher.students.$get(undefined, rpcOptions({ signal })),
    { authContext: 'session' },
  );
  return data.students;
}

export async function fetchTeacherStudentDetail(
  studentId: string,
  signal?: AbortSignal,
): Promise<StudentDetailData> {
  const data = await unwrapRpc(
    authAdminRpc.api.teacher.students[':id'].$get(
      { param: { id: encodeURIComponent(studentId) } },
      rpcOptions({ signal }),
    ),
    { authContext: 'session' },
  );

  const enrollments: StudentEnrollment[] = data.enrollments.map((e) => ({
    id: e.id,
    courseId: e.course_id,
    courseTitle: e.course_title,
    courseSlug: e.course_slug,
    status: e.status || 'active',
  }));

  const submissions: StudentSubmissionBrief[] = data.submissions.map((s) => ({
    id: s.id,
    homeworkId: s.homework_id,
    assignmentId: s.assignment_id,
    homeworkTitle: s.homework_title || 'Домашняя работа',
    attemptNo: s.attempt_no,
    status: normalizeStatus(s.status),
    autoScore: s.auto_score,
    manualScore: s.manual_score,
    maxScore: s.max_score,
    createdAt: s.created_at,
    reviewedAt: s.reviewed_at,
  }));

  return {
    student: data.student,
    enrollments,
    submissions,
  };
}

export function deleteTeacherStudent(
  studentId: string,
  mode?: 'delete' | 'unlink',
): Promise<DeleteTeacherStudentResponse> {
  const query: { mode?: string } = {};
  if (mode) query.mode = mode;
  return unwrapRpc(
    authAdminRpc.api.teacher.students[':id'].$delete({
      param: { id: encodeURIComponent(studentId) },
      query,
    }),
    { authContext: 'session' },
  );
}

export async function fetchStudentMastery(
  studentId: string,
  signal?: AbortSignal,
): Promise<TopicMasteryItem[]> {
  const data = await apiRequest<{ topics?: TopicMasteryItem[] }>(
    `/api/teacher/students/${encodeURIComponent(studentId)}/mastery`,
    { signal },
  );
  return data.topics ?? [];
}

export async function fetchTeacherPlans(
  studentId?: string,
  signal?: AbortSignal,
): Promise<StudyPlan[]> {
  const data = await unwrapRpc(
    plansRpc.api.teacher.plans.$get(
      { query: studentId ? { studentId } : {} },
      rpcOptions({ signal }),
    ),
    { authContext: 'session' },
  );
  return data.plans;
}

export async function createStudyPlan(payload: {
  studentId: string;
  title: string;
  active?: boolean;
}): Promise<StudyPlan> {
  const data = await unwrapRpc(plansRpc.api.teacher.plans.$post({ json: payload }), {
    authContext: 'session',
  });
  return data.plan;
}

export function deleteStudyPlan(planId: string): Promise<{ ok: true }> {
  return unwrapRpc(
    plansRpc.api.teacher.plans[':id'].$delete({
      param: { id: encodeURIComponent(planId) },
    }),
    { authContext: 'session' },
  );
}

export async function createPlanItem(
  planId: string,
  payload: {
    kind: PlanItemKind;
    lessonId?: string | null;
    assignmentId?: string | null;
    title: string;
    dueAt?: string | null;
    sortOrder?: number;
    status?: PlanItemStatus;
  },
): Promise<StudyPlanItem> {
  const data = await unwrapRpc(
    plansRpc.api.teacher.plans[':planId'].items.$post({
      param: { planId: encodeURIComponent(planId) },
      json: payload,
    }),
    { authContext: 'session' },
  );
  return data.item;
}

export async function updatePlanItem(
  planId: string,
  itemId: string,
  payload: {
    title?: string;
    dueAt?: string | null;
    sortOrder?: number;
    status?: 'todo' | 'in_progress' | 'submitted' | 'done';
  },
): Promise<StudyPlanItem> {
  const data = await unwrapRpc(
    plansRpc.api.teacher.plans[':planId'].items[':itemId'].$put({
      param: {
        planId: encodeURIComponent(planId),
        itemId: encodeURIComponent(itemId),
      },
      json: payload,
    }),
    { authContext: 'session' },
  );
  return data.item;
}

export function deletePlanItem(planId: string, itemId: string): Promise<{ ok: true }> {
  return unwrapRpc(
    plansRpc.api.teacher.plans[':planId'].items[':itemId'].$delete({
      param: {
        planId: encodeURIComponent(planId),
        itemId: encodeURIComponent(itemId),
      },
    }),
    { authContext: 'session' },
  );
}

export async function fetchTeacherAssignments(
  studentId?: string,
  signal?: AbortSignal,
): Promise<TeacherAssignment[]> {
  const data = await unwrapRpc(
    assignmentsRpc.api.teacher.assignments.$get(
      { query: studentId ? { studentId } : {} },
      rpcOptions({ signal }),
    ),
    { authContext: 'session' },
  );
  return data.assignments;
}

export async function createTeacherAssignment(payload: {
  studentId: string;
  homeworkId: string;
  titleOverride?: string;
  dueAt?: string | null;
  maxAttempts?: number;
  showAnswersAfterReview?: boolean;
}): Promise<TeacherAssignment> {
  const data = await unwrapRpc(assignmentsRpc.api.teacher.assignments.$post({ json: payload }), {
    authContext: 'session',
  });
  return data.assignment;
}

export async function updateTeacherAssignment(
  id: string,
  payload: {
    titleOverride?: string;
    dueAt?: string | null;
    maxAttempts?: number;
    status?: AssignmentStatus;
    showAnswersAfterReview?: boolean;
  },
): Promise<TeacherAssignment> {
  const data = await unwrapRpc(
    assignmentsRpc.api.teacher.assignments[':id'].$put({
      param: { id: encodeURIComponent(id) },
      json: payload,
    }),
    { authContext: 'session' },
  );
  return data.assignment;
}

export function deleteTeacherAssignment(id: string): Promise<{ ok: true }> {
  return unwrapRpc(
    assignmentsRpc.api.teacher.assignments[':id'].$delete({
      param: { id: encodeURIComponent(id) },
    }),
    { authContext: 'session' },
  );
}

// ---------------------------------------------------------------------------
// Public Homework Templates & Notes (for Plan & Assignment pickers)
// ---------------------------------------------------------------------------

export async function fetchHomeworkTemplates(signal?: AbortSignal): Promise<Homework[]> {
  const data = await apiRequest<{ homeworks?: Homework[] }>('/api/homework', { signal });
  return data.homeworks ?? [];
}

export async function fetchNoteTemplates(signal?: AbortSignal): Promise<Note[]> {
  const data = await apiRequest<{ notes?: Note[] }>('/api/notes?slim=1', { signal });
  return data.notes ?? [];
}

// ---------------------------------------------------------------------------
// Courses, Modules & Question Bank
// ---------------------------------------------------------------------------

export async function fetchCourses(signal?: AbortSignal): Promise<Course[]> {
  const data = await unwrapRpc(
    coursesRpc.api.courses.$get(undefined, rpcOptions({ signal })),
    { authContext: 'session' },
  );
  return data.courses;
}

export async function fetchCourseDetail(
  id: string,
  signal?: AbortSignal,
): Promise<CourseDetail> {
  const data = await unwrapRpc(
    coursesRpc.api.courses[':id'].$get(
      { param: { id: encodeURIComponent(id) } },
      rpcOptions({ signal }),
    ),
    { authContext: 'session' },
  );
  return data.course;
}

export async function createCourse(payload: CreateCourseBody): Promise<Course> {
  const data = await unwrapRpc(coursesRpc.api.courses.$post({ json: payload }), {
    authContext: 'session',
  });
  return data.course;
}

export async function updateCourse(
  id: string,
  payload: UpdateCourseBody,
): Promise<Course> {
  const data = await unwrapRpc(
    coursesRpc.api.courses[':id'].$put({
      param: { id: encodeURIComponent(id) },
      json: payload,
    }),
    { authContext: 'session' },
  );
  return data.course;
}

export function deleteCourse(id: string): Promise<{ ok: true }> {
  return unwrapRpc(
    coursesRpc.api.courses[':id'].$delete({
      param: { id: encodeURIComponent(id) },
    }),
    { authContext: 'session' },
  );
}

export async function createCourseModule(
  courseId: string,
  payload: CreateCourseModuleBody,
): Promise<CourseModule> {
  const data = await unwrapRpc(
    coursesRpc.api.courses[':id'].modules.$post({
      param: { id: encodeURIComponent(courseId) },
      json: payload,
    }),
    { authContext: 'session' },
  );
  return data.module;
}

export async function updateCourseModule(
  courseId: string,
  moduleId: string,
  payload: UpdateCourseModuleBody,
): Promise<CourseModule> {
  const data = await unwrapRpc(
    coursesRpc.api.courses[':id'].modules[':moduleId'].$put({
      param: {
        id: encodeURIComponent(courseId),
        moduleId: encodeURIComponent(moduleId),
      },
      json: payload,
    }),
    { authContext: 'session' },
  );
  return data.module;
}

export function deleteCourseModule(courseId: string, moduleId: string): Promise<{ ok: true }> {
  return unwrapRpc(
    coursesRpc.api.courses[':id'].modules[':moduleId'].$delete({
      param: {
        id: encodeURIComponent(courseId),
        moduleId: encodeURIComponent(moduleId),
      },
    }),
    { authContext: 'session' },
  );
}

export async function fetchQuestionBank(
  filters?: QuestionBankFilters,
  signal?: AbortSignal,
): Promise<BankItemsListResponse> {
  const query: BankListQuery = {};
  if (filters?.topic?.trim()) query.topic = filters.topic.trim();
  if (
    filters?.grade !== undefined &&
    filters?.grade !== null &&
    String(filters.grade).trim() !== ''
  ) {
    query.grade = String(filters.grade).trim();
  }
  if (filters?.subject?.trim()) query.subject = filters.subject.trim();
  if (
    filters?.difficulty !== undefined &&
    filters?.difficulty !== null &&
    String(filters.difficulty).trim() !== ''
  ) {
    query.difficulty = String(filters.difficulty).trim();
  }
  if (filters?.tag?.trim()) query.tag = filters.tag.trim();
  if (filters?.source?.trim()) query.source = filters.source.trim();
  if (typeof filters?.verified === 'boolean') {
    query.verified = filters.verified ? 'true' : 'false';
  }
  if (filters?.q?.trim()) query.q = filters.q.trim();
  if (typeof filters?.limit === 'number' && Number.isFinite(filters.limit)) {
    query.limit = String(Math.max(1, Math.trunc(filters.limit)));
  }
  if (typeof filters?.offset === 'number' && Number.isFinite(filters.offset)) {
    query.offset = String(Math.max(0, Math.trunc(filters.offset)));
  }
  return unwrapRpc(
    bankRpc.api.bank.$get({ query }, rpcOptions({ signal })),
    { authContext: 'session' },
  );
}

export async function createBankQuestion(
  payload: CreateBankItemBody,
): Promise<QuestionBankItem> {
  const data = await unwrapRpc(bankRpc.api.bank.$post({ json: payload }), {
    authContext: 'session',
  });
  return data.item;
}

export async function updateBankQuestion(
  id: string,
  payload: UpdateBankItemBody,
): Promise<QuestionBankItem> {
  const data = await unwrapRpc(
    bankRpc.api.bank[':id'].$put({
      param: { id: encodeURIComponent(id) },
      json: payload,
    }),
    { authContext: 'session' },
  );
  return data.item;
}

export function deleteBankQuestion(id: string): Promise<{ ok: true }> {
  return unwrapRpc(
    bankRpc.api.bank[':id'].$delete({
      param: { id: encodeURIComponent(id) },
    }),
    { authContext: 'session' },
  );
}

// ---------------------------------------------------------------------------
// Invites, Teacher MCP Tokens & Admin Users
// ---------------------------------------------------------------------------

export async function fetchInvites(signal?: AbortSignal): Promise<InviteItem[]> {
  const data = await unwrapRpc(
    authAdminRpc.api.teacher.invites.$get(undefined, rpcOptions({ signal })),
    { authContext: 'session' },
  );
  return data.invites;
}

export function createInvite(payload: {
  role: 'student' | 'teacher';
  courseId?: string;
  maxUses?: number;
  expiresInDays?: number;
}): Promise<{ code: string; invite: InviteItem }> {
  return unwrapRpc(authAdminRpc.api.teacher.invites.$post({ json: payload }), {
    authContext: 'session',
  });
}

export function deleteInvite(id: string): Promise<{ ok: true }> {
  return unwrapRpc(
    authAdminRpc.api.teacher.invites[':id'].$delete({
      param: { id: encodeURIComponent(id) },
    }),
    { authContext: 'session' },
  );
}

export async function fetchMcpTokens(signal?: AbortSignal): Promise<McpTokenItem[]> {
  const data = await apiRequest<{ tokens?: McpTokenItem[] }>('/api/teacher/mcp-tokens', { signal });
  return data.tokens ?? [];
}

export function createMcpToken(label: string): Promise<{ token: string; item: McpTokenItem }> {
  return apiRequest<{ token: string; item: McpTokenItem }>('/api/teacher/mcp-tokens', {
    method: 'POST',
    body: { label },
  });
}

export function deleteMcpToken(id: string): Promise<{ ok: true }> {
  return apiRequest<{ ok: true }>(`/api/teacher/mcp-tokens/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function fetchAdminUsers(signal?: AbortSignal): Promise<AdminUsersResponse> {
  return unwrapRpc(
    authAdminRpc.api.admin.users.$get(undefined, rpcOptions({ signal })),
    { authContext: 'session' },
  );
}

export async function patchAdminUser(
  id: string,
  payload: { role?: UserRole; active?: boolean; fullName?: string },
): Promise<PlatformUser> {
  const data = await unwrapRpc(
    authAdminRpc.api.admin.users[':id'].$patch({
      param: { id: encodeURIComponent(id) },
      json: payload,
    }),
    { authContext: 'session' },
  );
  return data.user;
}

export function deleteAdminUser(userId: string): Promise<DeleteAdminUserResponse> {
  return unwrapRpc(
    authAdminRpc.api.admin.users[':id'].$delete({
      param: { id: encodeURIComponent(userId) },
    }),
    { authContext: 'session' },
  );
}

export function linkTeacherStudent(payload: {
  teacherId: string;
  studentId: string;
  notes?: string;
}): Promise<{ ok: true }> {
  return unwrapRpc(authAdminRpc.api.admin['teacher-students'].$post({ json: payload }), {
    authContext: 'session',
  });
}

export function unlinkTeacherStudent(teacherId: string, studentId: string): Promise<{ ok: true }> {
  return unwrapRpc(
    authAdminRpc.api.admin['teacher-students'].$delete({
      query: { teacherId, studentId },
    }),
    { authContext: 'session' },
  );
}
