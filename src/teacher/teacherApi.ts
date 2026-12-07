import { ApiError } from '../api';
import { flattenQuestions } from '../questions';
import { bankRpc, coursesRpc, rpcOptions, unwrapRpc } from '../rpc';
import type { Homework, Note } from '../types';
import type {
  AdminUsersResponse,
  AnnotationGeometry,
  AnnotationKind,
  AssignmentStatus,
  AuthMeResponse,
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
  OcrQuestionMatch,
  OcrRawPage,
  OcrRegion,
  OcrRunStatus,
  PhotoAnnotation,
  PlanItemKind,
  PlanItemStatus,
  PlatformUser,
  PreviousAttemptSummary,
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
  SubmissionAttachment,
  SubmissionOcrRun,
  SubmissionStatus,
  TeacherAssignment,
  TeacherHomeworkQuestion,
  TeacherQuestion,
  TeacherSubmissionDetail,
  TopicMasteryItem,
  UpdateBankItemBody,
  UpdateCourseBody,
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

function normalizeAnnotation(raw: Record<string, unknown>): PhotoAnnotation {
  const geom = (raw.geometry && typeof raw.geometry === 'object' ? raw.geometry : {}) as Record<string, unknown>;
  return {
    id: asString(raw.id),
    attachmentId: asString(raw.attachmentId ?? raw.attachment_id),
    authorId: raw.authorId !== undefined ? (raw.authorId as string | null) : ((raw.author_id as string | null) ?? null),
    kind: raw.kind === 'rect' ? 'rect' : 'pin',
    geometry: {
      x: Number(geom.x ?? 0),
      y: Number(geom.y ?? 0),
      ...(geom.w !== undefined ? { w: Number(geom.w) } : {}),
      ...(geom.h !== undefined ? { h: Number(geom.h) } : {}),
    },
    commentMd: asString(raw.commentMd ?? raw.comment_md),
    color: asString(raw.color, '#1f4fd8'),
    createdAt: asString(raw.createdAt ?? raw.created_at),
  };
}

function normalizeAttachment(raw: Record<string, unknown>): SubmissionAttachment {
  const anns = Array.isArray(raw.annotations)
    ? raw.annotations
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map(normalizeAnnotation)
    : [];
  return {
    id: asString(raw.id),
    assignmentId: (raw.assignmentId ?? raw.assignment_id ?? null) as string | null,
    submissionId: (raw.submissionId ?? raw.submission_id ?? null) as string | null,
    questionId: asString(raw.questionId ?? raw.question_id),
    originalName: asString(raw.originalName ?? raw.original_name),
    mimeType: asString(raw.mimeType ?? raw.mime_type, 'application/octet-stream'),
    sizeBytes: Number(raw.sizeBytes ?? raw.size_bytes ?? 0),
    width: asNumberOrNull(raw.width),
    height: asNumberOrNull(raw.height),
    pageOrder: Number(raw.pageOrder ?? raw.page_order ?? 0),
    url: asString(raw.url),
    annotations: anns,
    createdAt: asString(raw.createdAt ?? raw.created_at),
  };
}

function normalizeReview(raw: Record<string, unknown>): QuestionReview {
  const verdictRaw = raw.verdict;
  const verdict: ReviewVerdict =
    verdictRaw === 'correct' || verdictRaw === 'partial' || verdictRaw === 'incorrect' || verdictRaw === 'revision'
      ? verdictRaw
      : 'incorrect';
  return {
    id: raw.id ? String(raw.id) : undefined,
    questionId: asString(raw.questionId ?? raw.question_id),
    reviewerId: (raw.reviewerId ?? raw.reviewer_id ?? null) as string | null,
    verdict,
    points: Number(raw.points ?? 0),
    maxPoints: Number(raw.maxPoints ?? raw.max_points ?? 1),
    commentMd: asString(raw.commentMd ?? raw.comment_md),
    createdAt: raw.createdAt ? String(raw.createdAt) : raw.created_at ? String(raw.created_at) : undefined,
    updatedAt: raw.updatedAt ? String(raw.updatedAt) : raw.updated_at ? String(raw.updated_at) : undefined,
  };
}

function normalizePreviousAttempt(raw: Record<string, unknown>): PreviousAttemptSummary {
  return {
    id: asString(raw.id),
    attemptNo: Number(raw.attemptNo ?? raw.attempt_no ?? 1),
    status: normalizeStatus(raw.status),
    autoScore: asNumberOrNull(raw.autoScore ?? raw.auto_score),
    manualScore: asNumberOrNull(raw.manualScore ?? raw.manual_score),
    maxScore: asNumberOrNull(raw.maxScore ?? raw.max_score),
    submittedAt: asString(raw.submittedAt ?? raw.createdAt ?? raw.created_at),
    reviewedAt: (raw.reviewedAt ?? raw.reviewed_at ?? null) as string | null,
  };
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

function normalizeSubmissionDetail(payload: Record<string, unknown>): TeacherSubmissionDetail {
  const sub = (payload.submission && typeof payload.submission === 'object'
    ? payload.submission
    : payload) as Record<string, unknown>;

  const hwObj = (payload.homework && typeof payload.homework === 'object'
    ? payload.homework
    : null) as Record<string, unknown> | null;

  const rawQuestions = Array.isArray(sub.questions)
    ? sub.questions
    : Array.isArray(hwObj?.questions)
      ? hwObj.questions
      : [];

  const rawReviews = Array.isArray(sub.reviews)
    ? sub.reviews
    : Array.isArray(payload.reviews)
      ? payload.reviews
      : sub.reviews && typeof sub.reviews === 'object'
        ? Object.entries(sub.reviews as Record<string, Record<string, unknown>>).map(([qId, rev]) => ({
            questionId: qId,
            ...rev,
          }))
        : [];

  const rawAttachments = Array.isArray(sub.attachments)
    ? sub.attachments
    : Array.isArray(payload.attachments)
      ? payload.attachments
      : [];

  const rawAttempts = Array.isArray(sub.previousAttempts)
    ? sub.previousAttempts
    : Array.isArray(payload.previousAttempts)
      ? payload.previousAttempts
      : [];

  const rawStudent =
    sub.student && typeof sub.student === 'object'
      ? (sub.student as Record<string, unknown>)
      : payload.student && typeof payload.student === 'object'
        ? (payload.student as Record<string, unknown>)
        : null;

  const studentId = (rawStudent?.id ?? sub.studentId ?? sub.student_id ?? null) as string | null;
  const studentName = asString(
    rawStudent?.fullName ?? rawStudent?.full_name ?? sub.studentName ?? sub.student_name,
    'Ученик',
  );
  const studentEmail = asString(rawStudent?.email ?? sub.studentEmail ?? sub.student_email);
  const studentGender = normalizeGender(
    rawStudent?.grammaticalGender ??
      rawStudent?.grammatical_gender ??
      sub.studentGrammaticalGender ??
      sub.student_grammatical_gender ??
      sub.grammaticalGender ??
      sub.grammatical_gender,
  );
  const studentGrade = asString(
    rawStudent?.grade ?? sub.studentGrade ?? sub.student_grade ?? sub.grade,
  );

  return {
    id: asString(sub.id),
    assignmentId: (sub.assignmentId ?? sub.assignment_id ?? null) as string | null,
    homeworkId: asString(sub.homeworkId ?? sub.homework_id),
    homeworkTitle: asString(sub.homeworkTitle ?? sub.title ?? sub.homework_title ?? hwObj?.title, 'Домашняя работа'),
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
    attemptNo: Number(sub.attemptNo ?? sub.attempt_no ?? 1),
    status: normalizeStatus(sub.status),
    answers: (sub.answers && typeof sub.answers === 'object' ? sub.answers : {}) as TeacherSubmissionDetail['answers'],
    results: (sub.results && typeof sub.results === 'object' ? sub.results : {}) as TeacherSubmissionDetail['results'],
    skipped: Array.isArray(sub.skipped) ? sub.skipped.map(String) : [],
    selfChecks: (sub.selfChecks ?? sub.self_checks ?? {}) as TeacherSubmissionDetail['selfChecks'],
    hintsOpened: Array.isArray(sub.hintsOpened ?? sub.hints_opened)
      ? ((sub.hintsOpened ?? sub.hints_opened) as unknown[]).map(String)
      : [],
    comments: (sub.comments && typeof sub.comments === 'object' ? sub.comments : {}) as Record<string, string>,
    autoScore: asNumberOrNull(sub.autoScore ?? sub.auto_score),
    manualScore: asNumberOrNull(sub.manualScore ?? sub.manual_score),
    maxScore: asNumberOrNull(sub.maxScore ?? sub.max_score),
    summaryComment: asString(sub.summaryComment ?? sub.summary_comment),
    submittedAt: asString(sub.submittedAt ?? sub.createdAt ?? sub.created_at),
    reviewedAt: (sub.reviewedAt ?? sub.reviewed_at ?? null) as string | null,
    questions: flattenQuestions(rawQuestions as TeacherHomeworkQuestion[]) as TeacherQuestion[],
    reviews: rawReviews
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'))
      .map(normalizeReview),
    attachments: rawAttachments
      .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
      .map(normalizeAttachment),
    ocr: normalizeOcrRun(sub.ocr ?? payload.ocr),
    ocrWorkerOnline: Boolean(sub.ocrWorkerOnline ?? payload.ocrWorkerOnline),
    previousAttempts: rawAttempts
      .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
      .map(normalizePreviousAttempt),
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
  const params = new URLSearchParams();
  if (filters?.status) params.set('status', filters.status);
  if (filters?.studentId) params.set('studentId', filters.studentId);
  if (filters?.topic) params.set('topic', filters.topic);
  const qs = params.toString();
  const data = await apiRequest<{ items?: Array<Record<string, unknown>> }>(
    `/api/teacher/review-queue${qs ? `?${qs}` : ''}`,
    { signal },
  );
  return (data.items ?? []).map((item) => ({
    id: asString(item.id),
    assignmentId: (item.assignmentId ?? item.assignment_id ?? null) as string | null,
    homeworkId: asString(item.homeworkId ?? item.homework_id),
    homeworkTitle: asString(item.homeworkTitle ?? item.homework_title ?? item.title, 'Домашняя работа'),
    studentId: (item.studentId ?? item.student_id ?? null) as string | null,
    studentName: asString(item.studentName ?? item.student_name, 'Ученик'),
    studentEmail: asString(item.studentEmail ?? item.student_email),
    attemptNo: Number(item.attemptNo ?? item.attempt_no ?? 1),
    status: normalizeStatus(item.status),
    autoScore: asNumberOrNull(item.autoScore ?? item.auto_score),
    manualScore: asNumberOrNull(item.manualScore ?? item.manual_score),
    maxScore: asNumberOrNull(item.maxScore ?? item.max_score),
    attachmentCount: Number(item.attachmentCount ?? item.attachment_count ?? 0),
    ocrStatus: normalizeOcrStatus(item.ocrStatus ?? item.ocr_status),
    submittedAt: asString(item.submittedAt ?? item.createdAt ?? item.created_at),
    reviewedAt: (item.reviewedAt ?? item.reviewed_at ?? null) as string | null,
    topics: Array.isArray(item.topics) ? item.topics.map(String) : [],
  }));
}

export async function fetchTeacherSubmission(
  submissionId: string,
  signal?: AbortSignal,
): Promise<TeacherSubmissionDetail> {
  const data = await apiRequest<Record<string, unknown>>(
    `/api/teacher/submissions/${encodeURIComponent(submissionId)}`,
    { signal },
  );
  return normalizeSubmissionDetail(data);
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
  const data = await apiRequest<{ review: Record<string, unknown> }>(
    `/api/teacher/submissions/${encodeURIComponent(submissionId)}/review`,
    { method: 'POST', body: payload },
  );
  return normalizeReview(data.review);
}

export async function finalizeSubmissionReview(
  submissionId: string,
  payload: {
    status: 'reviewed' | 'needs_revision';
    summaryComment?: string;
  },
): Promise<TeacherSubmissionDetail> {
  const data = await apiRequest<Record<string, unknown>>(
    `/api/teacher/submissions/${encodeURIComponent(submissionId)}/finalize`,
    { method: 'POST', body: payload },
  );
  return normalizeSubmissionDetail(data);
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
  const data = await apiRequest<{ annotation: Record<string, unknown> }>(
    `/api/attachments/${encodeURIComponent(attachmentId)}/annotations`,
    { method: 'POST', body: payload },
  );
  return normalizeAnnotation(data.annotation);
}

export function deleteAttachmentAnnotation(
  attachmentId: string,
  annotationId: string,
): Promise<{ ok: true }> {
  return apiRequest<{ ok: true }>(
    `/api/attachments/${encodeURIComponent(attachmentId)}/annotations/${encodeURIComponent(annotationId)}`,
    { method: 'DELETE' },
  );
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
  const data = await apiRequest<{ students?: Array<Record<string, unknown>> }>(
    '/api/teacher/students',
    { signal },
  );
  return (data.students ?? []).map((row) => ({
    ...normalizeUser(row),
    notes: asString(row.notes),
    assignmentsCount: Number(row.assignmentsCount ?? row.assignments_count ?? 0),
    submissionsCount: Number(row.submissionsCount ?? row.submissions_count ?? 0),
  }));
}

export async function fetchTeacherStudentDetail(
  studentId: string,
  signal?: AbortSignal,
): Promise<StudentDetailData> {
  const data = await apiRequest<{
    student: Record<string, unknown>;
    enrollments?: Array<Record<string, unknown>>;
    submissions?: Array<Record<string, unknown>>;
  }>(`/api/teacher/students/${encodeURIComponent(studentId)}`, { signal });

  const enrollments: StudentEnrollment[] = (data.enrollments ?? []).map((e) => ({
    id: asString(e.id),
    courseId: asString(e.courseId ?? e.course_id),
    courseTitle: asString(e.courseTitle ?? e.course_title),
    courseSlug: asString(e.courseSlug ?? e.course_slug),
    status: asString(e.status, 'active'),
  }));

  const submissions: StudentSubmissionBrief[] = (data.submissions ?? []).map((s) => ({
    id: asString(s.id),
    homeworkId: asString(s.homeworkId ?? s.homework_id),
    assignmentId: (s.assignmentId ?? s.assignment_id ?? null) as string | null,
    homeworkTitle: asString(s.homeworkTitle ?? s.homework_title ?? s.title, 'Домашняя работа'),
    attemptNo: Number(s.attemptNo ?? s.attempt_no ?? 1),
    status: normalizeStatus(s.status),
    autoScore: asNumberOrNull(s.autoScore ?? s.auto_score),
    manualScore: asNumberOrNull(s.manualScore ?? s.manual_score),
    maxScore: asNumberOrNull(s.maxScore ?? s.max_score),
    createdAt: asString(s.createdAt ?? s.created_at),
    reviewedAt: (s.reviewedAt ?? s.reviewed_at ?? null) as string | null,
  }));

  return {
    student: {
      ...normalizeUser(data.student),
      notes: asString(data.student.notes),
    },
    enrollments,
    submissions,
  };
}

export function deleteTeacherStudent(
  studentId: string,
  mode?: 'delete' | 'unlink',
): Promise<DeleteTeacherStudentResponse> {
  const qs = mode ? `?mode=${encodeURIComponent(mode)}` : '';
  return apiRequest<DeleteTeacherStudentResponse>(
    `/api/teacher/students/${encodeURIComponent(studentId)}${qs}`,
    { method: 'DELETE' },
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
  const qs = studentId ? `?studentId=${encodeURIComponent(studentId)}` : '';
  const data = await apiRequest<{ plans?: StudyPlan[] }>(`/api/teacher/plans${qs}`, { signal });
  return data.plans ?? [];
}

export async function createStudyPlan(payload: {
  studentId: string;
  title: string;
  active?: boolean;
}): Promise<StudyPlan> {
  const data = await apiRequest<{ plan: StudyPlan }>('/api/teacher/plans', {
    method: 'POST',
    body: payload,
  });
  return data.plan;
}

export function deleteStudyPlan(planId: string): Promise<{ ok: true }> {
  return apiRequest<{ ok: true }>(`/api/teacher/plans/${encodeURIComponent(planId)}`, {
    method: 'DELETE',
  });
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
  const data = await apiRequest<{ item: StudyPlanItem }>(
    `/api/teacher/plans/${encodeURIComponent(planId)}/items`,
    { method: 'POST', body: payload },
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
  const data = await apiRequest<{ item: StudyPlanItem }>(
    `/api/teacher/plans/${encodeURIComponent(planId)}/items/${encodeURIComponent(itemId)}`,
    { method: 'PUT', body: payload },
  );
  return data.item;
}

export function deletePlanItem(planId: string, itemId: string): Promise<{ ok: true }> {
  return apiRequest<{ ok: true }>(
    `/api/teacher/plans/${encodeURIComponent(planId)}/items/${encodeURIComponent(itemId)}`,
    { method: 'DELETE' },
  );
}

export async function fetchTeacherAssignments(
  studentId?: string,
  signal?: AbortSignal,
): Promise<TeacherAssignment[]> {
  const qs = studentId ? `?studentId=${encodeURIComponent(studentId)}` : '';
  const data = await apiRequest<{ assignments?: TeacherAssignment[] }>(`/api/teacher/assignments${qs}`, {
    signal,
  });
  return data.assignments ?? [];
}

export async function createTeacherAssignment(payload: {
  studentId: string;
  homeworkId: string;
  titleOverride?: string;
  dueAt?: string | null;
  maxAttempts?: number;
  showAnswersAfterReview?: boolean;
}): Promise<TeacherAssignment> {
  const data = await apiRequest<{ assignment: TeacherAssignment }>('/api/teacher/assignments', {
    method: 'POST',
    body: payload,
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
  const data = await apiRequest<{ assignment: TeacherAssignment }>(
    `/api/teacher/assignments/${encodeURIComponent(id)}`,
    { method: 'PUT', body: payload },
  );
  return data.assignment;
}

export function deleteTeacherAssignment(id: string): Promise<{ ok: true }> {
  return apiRequest<{ ok: true }>(`/api/teacher/assignments/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

// ---------------------------------------------------------------------------
// Public Homework Templates & Notes (for Plan & Assignment pickers)
// ---------------------------------------------------------------------------

export async function fetchHomeworkTemplates(signal?: AbortSignal): Promise<Homework[]> {
  const data = await apiRequest<{ homeworks?: Homework[] }>('/api/homework', { signal });
  return data.homeworks ?? [];
}

export async function fetchNoteTemplates(signal?: AbortSignal): Promise<Note[]> {
  const data = await apiRequest<{ notes?: Note[] }>('/api/notes', { signal });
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
  filters?: { topic?: string; q?: string; difficulty?: number | null },
  signal?: AbortSignal,
): Promise<QuestionBankItem[]> {
  const query: BankListQuery = {};
  if (filters?.topic) query.topic = filters.topic;
  if (filters?.q) query.q = filters.q;
  if (filters?.difficulty) query.difficulty = String(filters.difficulty);
  const data = await unwrapRpc(
    bankRpc.api.bank.$get({ query }, rpcOptions({ signal })),
    { authContext: 'session' },
  );
  return data.items;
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
  const data = await apiRequest<{ invites?: InviteItem[] }>('/api/teacher/invites', { signal });
  return data.invites ?? [];
}

export function createInvite(payload: {
  role: 'student' | 'teacher';
  courseId?: string;
  maxUses?: number;
  expiresInDays?: number;
}): Promise<{ code: string; invite: InviteItem }> {
  return apiRequest<{ code: string; invite: InviteItem }>('/api/teacher/invites', {
    method: 'POST',
    body: payload,
  });
}

export function deleteInvite(id: string): Promise<{ ok: true }> {
  return apiRequest<{ ok: true }>(`/api/teacher/invites/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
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
  const data = await apiRequest<{
    users?: Array<Record<string, unknown>>;
    teacherStudents?: AdminUsersResponse['teacherStudents'];
  }>('/api/admin/users', { signal });
  return {
    users: (data.users ?? []).map(normalizeUser),
    teacherStudents: data.teacherStudents ?? [],
  };
}

export async function patchAdminUser(
  id: string,
  payload: { role?: UserRole; active?: boolean; fullName?: string },
): Promise<PlatformUser> {
  const data = await apiRequest<{ user: Record<string, unknown> }>(
    `/api/admin/users/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: payload,
    },
  );
  return normalizeUser(data.user);
}

export function deleteAdminUser(userId: string): Promise<DeleteAdminUserResponse> {
  return apiRequest<DeleteAdminUserResponse>(
    `/api/admin/users/${encodeURIComponent(userId)}`,
    { method: 'DELETE' },
  );
}

export function linkTeacherStudent(payload: {
  teacherId: string;
  studentId: string;
  notes?: string;
}): Promise<{ ok: true }> {
  return apiRequest<{ ok: true }>('/api/admin/teacher-students', {
    method: 'POST',
    body: payload,
  });
}

export function unlinkTeacherStudent(teacherId: string, studentId: string): Promise<{ ok: true }> {
  return apiRequest<{ ok: true }>(
    `/api/admin/teacher-students?teacherId=${encodeURIComponent(teacherId)}&studentId=${encodeURIComponent(studentId)}`,
    { method: 'DELETE' },
  );
}
