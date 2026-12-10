import { ApiError } from '../api';
import { assignmentsRpc, lessonNotesRpc, plansRpc, rpcOptions, unwrapRpc } from '../rpc';
import type {
  AnswerValue,
  Answers,
  GrammaticalGender,
  QuestionResult,
  QuestionVisual,
  SelfCheck,
} from '../types';
import { normalizeGrammaticalGender } from './genderPref';
import type {
  AssignmentDetail,
  AssignmentStatus,
  AssignmentSubmissionSummary,
  AssignmentSubmitPayload,
  AssignmentSubmitResponse,
  AttachmentAnnotation,
  AuthMeResponse,
  AuthUserResponse,
  CreateMyMcpTokenResponse,
  DraftPayload,
  LessonNote,
  LessonProgress,
  MyMcpTokensResponse,
  NotificationItem,
  NotificationsResponse,
  PersonalMcpToken,
  PlatformHomework,
  PlatformLeafQuestion,
  PlatformQuestion,
  PlatformUser,
  ProfileUpdateInput,
  QrSessionInfo,
  QrTokenResponse,
  QuestionReview,
  ServerDraft,
  StudentAssignment,
  StudentCourseCatalogItem,
  StudentSubmissionSummary,
  StudyPlan,
  SubmissionAttachment,
  TelegramAuthConfig,
  SubmissionDetail,
  SubmissionStatus,
  TopicMastery,
  UserRole,
} from './studentTypes';

const GENERIC_ERROR = 'Не получилось выполнить запрос. Попробуйте ещё раз.';
const NETWORK_ERROR = 'Нет соединения с сервером. Проверьте интернет.';

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  formData?: FormData;
  signal?: AbortSignal;
}

function errorMessage(data: unknown, status: number): string {
  if (data && typeof data === 'object' && 'error' in data) {
    const value = (data as { error?: unknown }).error;
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  if (status === 401) return 'Требуется вход в систему.';
  if (status === 403) return 'Нет доступа к этому разделу.';
  if (status === 404) return 'Материал не найден.';
  if (status === 413) return 'Файл слишком большой. Максимальный размер — 15 МБ.';
  if (status >= 500) return 'Сервер не ответил. Попробуйте ещё раз через минуту.';
  return GENERIC_ERROR;
}

async function platformRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {};
  let body: BodyInit | undefined;

  if (options.formData) {
    body = options.formData;
  } else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }

  let response: Response;
  try {
    response = await fetch(path, {
      method: options.method ?? 'GET',
      credentials: 'same-origin',
      headers,
      body,
      signal: options.signal,
    });
  } catch (error: unknown) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error;
    }
    throw new ApiError(NETWORK_ERROR, 0);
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
        : errorMessage(data, response.status),
      response.status,
    );
  }

  if (data === null) {
    throw new ApiError('Сервер вернул неожиданный ответ.', response.status);
  }

  return data as T;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function asNumber(value: unknown, fallback = 0): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function asNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function normalizeAnnotation(raw: unknown): AttachmentAnnotation {
  const r = asRecord(raw);
  const g = asRecord(r.geometry);
  const kind = r.kind === 'rect' ? 'rect' : 'pin';
  return {
    id: asString(r.id),
    attachmentId: asString(r.attachmentId) || undefined,
    authorId: asNullableString(r.authorId),
    kind,
    geometry: {
      x: asNumber(g.x, 0),
      y: asNumber(g.y, 0),
      ...(g.w !== undefined ? { w: asNumber(g.w, 0) } : {}),
      ...(g.h !== undefined ? { h: asNumber(g.h, 0) } : {}),
    },
    commentMd: asString(r.commentMd ?? r.comment_md),
    color: asString(r.color) || undefined,
    createdAt: asString(r.createdAt) || undefined,
  };
}

function normalizeAttachment(raw: unknown): SubmissionAttachment {
  const r = asRecord(raw);
  const rawAnns = Array.isArray(r.annotations) ? r.annotations : [];
  return {
    id: asString(r.id),
    assignmentId: asNullableString(r.assignmentId),
    submissionId: asNullableString(r.submissionId),
    questionId: asString(r.questionId ?? r.question_id),
    originalName: asString(r.originalName ?? r.original_name, 'Файл'),
    mimeType: asString(r.mimeType ?? r.mime_type, 'application/octet-stream'),
    sizeBytes: asNumber(r.sizeBytes ?? r.size_bytes, 0),
    width: asNullableNumber(r.width),
    height: asNullableNumber(r.height),
    pageOrder: asNumber(r.pageOrder ?? r.page_order, 0),
    url: asString(r.url),
    createdAt: asString(r.createdAt) || undefined,
    annotations: rawAnns.map(normalizeAnnotation),
  };
}

function normalizeVisual(raw: unknown): QuestionVisual | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  if (
    r.kind !== 'plot' &&
    r.kind !== 'geometry' &&
    r.kind !== 'numberline' &&
    r.kind !== 'chart' &&
    r.kind !== 'image'
  ) {
    return undefined;
  }
  const spec = typeof r.spec === 'string' && r.spec.trim() ? r.spec : undefined;
  const url = typeof r.url === 'string' && r.url.trim() ? r.url.trim() : undefined;
  const alt = typeof r.alt === 'string' && r.alt.trim() ? r.alt.trim() : undefined;
  const caption = typeof r.caption === 'string' && r.caption.trim() ? r.caption.trim() : undefined;
  return {
    kind: r.kind,
    ...(spec ? { spec } : {}),
    ...(url ? { url } : {}),
    ...(alt ? { alt } : {}),
    ...(caption ? { caption } : {}),
  };
}

function normalizeLeafQuestion(raw: unknown): PlatformLeafQuestion | null {
  const r = asRecord(raw);
  const id = asString(r.id);
  const prompt = asString(r.prompt);
  if (!id || !prompt) return null;

  const number = typeof r.number === 'string' && r.number.trim() ? r.number.trim() : undefined;
  const visual = normalizeVisual(r.visual);
  const solution = typeof r.solution === 'string' && r.solution.trim() ? r.solution : undefined;
  const base = {
    id,
    prompt,
    ...(number ? { number } : {}),
    ...(typeof r.hint === 'string' && r.hint ? { hint: r.hint } : {}),
    ...(typeof r.topic === 'string' && r.topic ? { topic: r.topic } : {}),
    ...(visual ? { visual } : {}),
    ...(solution ? { solution } : {}),
    ...(r.maxPoints !== undefined ? { maxPoints: asNumber(r.maxPoints, 1) } : {}),
    ...(r.answer !== undefined ? { answer: r.answer as AnswerValue } : {}),
  };

  if (r.type === 'choice') {
    const options = Array.isArray(r.options)
      ? r.options.filter((item): item is string => typeof item === 'string')
      : [];
    return { ...base, type: 'choice', options };
  }
  if (r.type === 'multi_choice') {
    const options = Array.isArray(r.options)
      ? r.options.filter((item): item is string => typeof item === 'string')
      : [];
    return { ...base, type: 'multi_choice', options };
  }
  if (r.type === 'number_set') {
    return { ...base, type: 'number_set' };
  }
  if (r.type === 'fraction') {
    return { ...base, type: 'fraction' };
  }
  if (r.type === 'interval') {
    const placeholder =
      typeof r.placeholder === 'string' && r.placeholder.trim()
        ? r.placeholder.trim()
        : undefined;
    return {
      ...base,
      type: 'interval',
      ...(placeholder ? { placeholder } : {}),
    };
  }
  if (r.type === 'matching') {
    const left = Array.isArray(r.left)
      ? r.left.filter((item): item is string => typeof item === 'string')
      : [];
    const right = Array.isArray(r.right)
      ? r.right.filter((item): item is string => typeof item === 'string')
      : [];
    return { ...base, type: 'matching', left, right };
  }
  if (r.type === 'open') {
    return { ...base, type: 'open' };
  }
  if (r.type === 'expression') {
    const placeholder =
      typeof r.placeholder === 'string' && r.placeholder.trim()
        ? r.placeholder.trim()
        : undefined;
    const variables = Array.isArray(r.variables)
      ? r.variables
          .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
          .map((item) => item.trim())
      : undefined;
    return {
      ...base,
      type: 'expression',
      ...(placeholder ? { placeholder } : {}),
      ...(variables && variables.length > 0 ? { variables } : {}),
    };
  }
  return { ...base, type: 'number' };
}

function normalizeQuestion(raw: unknown): PlatformQuestion | null {
  const r = asRecord(raw);
  const id = asString(r.id);
  const prompt = asString(r.prompt);
  if (!id || !prompt) return null;

  if (r.type === 'group' || Array.isArray(r.subquestions)) {
    const subs = Array.isArray(r.subquestions)
      ? r.subquestions
          .map(normalizeLeafQuestion)
          .filter((q): q is PlatformLeafQuestion => q !== null)
      : [];
    if (subs.length === 0) return null;
    const number = typeof r.number === 'string' && r.number.trim() ? r.number.trim() : undefined;
    const visual = normalizeVisual(r.visual);
    const solution = typeof r.solution === 'string' && r.solution.trim() ? r.solution : undefined;
    return {
      id,
      type: 'group',
      prompt,
      ...(number ? { number } : {}),
      ...(typeof r.hint === 'string' && r.hint ? { hint: r.hint } : {}),
      ...(typeof r.topic === 'string' && r.topic ? { topic: r.topic } : {}),
      ...(visual ? { visual } : {}),
      ...(solution ? { solution } : {}),
      subquestions: subs,
    };
  }

  return normalizeLeafQuestion(raw);
}

function normalizeAssignment(raw: unknown): StudentAssignment {
  const r = asRecord(raw);
  const topics = Array.isArray(r.topics)
    ? r.topics.filter((t): t is string => typeof t === 'string' && t.trim() !== '')
    : [];
  return {
    id: asString(r.id),
    studentId: asString(r.studentId) || undefined,
    homeworkId: asString(r.homeworkId),
    teacherId: asNullableString(r.teacherId),
    title: asString(r.title, 'Задание'),
    titleOverride: asString(r.titleOverride) || undefined,
    description: asString(r.description),
    dueAt: asNullableString(r.dueAt),
    maxAttempts: Math.max(1, asNumber(r.maxAttempts, 3)),
    status: (asString(r.status, 'todo') as AssignmentStatus),
    showAnswersAfterReview: r.showAnswersAfterReview !== false,
    gradingMode: asString(r.gradingMode) || undefined,
    allowAttachments: r.allowAttachments !== false,
    attemptsUsed: asNumber(r.attemptsUsed ?? r.attemptCount, 0),
    questionCount: asNumber(r.questionCount ?? r.questionsCount, 0),
    topics,
    lastSubmissionId: asNullableString(r.lastSubmissionId ?? r.latestSubmissionId),
    lastSubmissionStatus: asNullableString(
      r.lastSubmissionStatus ?? r.latestStatus,
    ) as SubmissionStatus | null,
    draftUpdatedAt: asNullableString(r.draftUpdatedAt),
    createdAt: asString(r.createdAt),
  };
}

function normalizeDraft(raw: unknown): ServerDraft {
  const r = asRecord(raw);
  const hasNestedPayload =
    r.payload && typeof r.payload === 'object' && !Array.isArray(r.payload);
  const payloadObj = hasNestedPayload ? asRecord(r.payload) : r;

  const answersRaw = asRecord(payloadObj.answers);
  const answers: Record<string, string> = {};
  for (const [k, v] of Object.entries(answersRaw)) {
    if (typeof v === 'string') answers[k] = v;
  }

  const selfChecksRaw = asRecord(payloadObj.selfChecks);
  const selfChecks: Record<string, SelfCheck> = {};
  for (const [k, v] of Object.entries(selfChecksRaw)) {
    if (v === 'alone' || v === 'hint' || v === 'stuck') selfChecks[k] = v;
  }

  const hintsOpened = Array.isArray(payloadObj.hintsOpened)
    ? payloadObj.hintsOpened.filter((x): x is string => typeof x === 'string')
    : [];
  const skipped = Array.isArray(payloadObj.skipped)
    ? payloadObj.skipped.filter((x): x is string => typeof x === 'string')
    : [];

  return {
    payload: { answers, selfChecks, hintsOpened, skipped },
    updatedAt: asNullableString(r.updatedAt),
  };
}

function normalizePlatformUser(raw: unknown): PlatformUser {
  const r = asRecord(raw);
  const roleRaw = asString(r.role, 'student');
  const role: PlatformUser['role'] =
    roleRaw === 'admin' || roleRaw === 'teacher' ? roleRaw : 'student';
  return {
    id: asString(r.id),
    email: asString(r.email),
    fullName: asString(r.fullName ?? r.full_name),
    role,
    grammaticalGender: normalizeGrammaticalGender(r.grammaticalGender ?? r.grammatical_gender),
    grade: asString(r.grade, ''),
    telegramId: asNullableString(r.telegramId ?? r.telegram_id),
    telegramUsername: asString(r.telegramUsername ?? r.telegram_username, ''),
    telegramContact: asString(r.telegramContact ?? r.telegram_contact, ''),
    emailVerified: Boolean(r.emailVerified ?? r.email_verified ?? r.emailVerifiedAt ?? r.email_verified_at),
    emailVerifiedAt: asNullableString(r.emailVerifiedAt ?? r.email_verified_at),
    emailNotifications: (r.emailNotifications ?? r.email_notifications) !== false,
    timezone: asString(r.timezone, 'Europe/Moscow'),
    ...(typeof r.active === 'boolean' ? { active: r.active } : {}),
    ...(typeof r.createdAt === 'string' && r.createdAt ? { createdAt: r.createdAt } : {}),
  };
}

function normalizeLessonNote(raw: unknown): LessonNote {
  const r = asRecord(raw);
  const lessonTitle = asString(r.lessonTitle ?? r.lesson_title);
  const lessonTopic = asString(r.lessonTopic ?? r.lesson_topic);
  const quote = asString(r.quote);
  const prefix = asString(r.prefix);
  const suffix = asString(r.suffix);
  return {
    id: asString(r.id),
    noteId: asString(r.noteId ?? r.note_id),
    content: asString(r.content),
    ...(quote ? { quote } : {}),
    ...(prefix ? { prefix } : {}),
    ...(suffix ? { suffix } : {}),
    createdAt: asString(r.createdAt ?? r.created_at),
    updatedAt: asString(r.updatedAt ?? r.updated_at),
    ...(lessonTitle ? { lessonTitle } : {}),
    ...(lessonTopic ? { lessonTopic } : {}),
  };
}

// ---------------------------------------------------------------------------
// Auth & Profile
// ---------------------------------------------------------------------------

export async function fetchAuthMe(signal?: AbortSignal): Promise<AuthMeResponse> {
  const data = await platformRequest<{
    user: unknown;
    unreadNotifications?: number;
    hasUsers?: boolean;
    emailVerificationEnabled?: boolean;
  }>('/api/auth/me', { signal });
  return {
    user: data.user ? normalizePlatformUser(data.user) : null,
    unreadNotifications: asNumber(data.unreadNotifications, 0),
    hasUsers: Boolean(data.hasUsers),
    emailVerificationEnabled: Boolean(data.emailVerificationEnabled),
  };
}

export async function loginUser(email: string, password: string): Promise<AuthUserResponse> {
  const data = await platformRequest<{ user: unknown }>('/api/auth/login', {
    method: 'POST',
    body: { email, password },
  });
  return { user: normalizePlatformUser(data.user) };
}

export async function registerUser(input: {
  email: string;
  password: string;
  fullName: string;
  inviteCode?: string;
  grammaticalGender?: GrammaticalGender;
  grade?: string;
}): Promise<AuthUserResponse> {
  const data = await platformRequest<{ user: unknown }>('/api/auth/register', {
    method: 'POST',
    body: {
      email: input.email,
      password: input.password,
      fullName: input.fullName,
      ...(input.inviteCode?.trim() ? { inviteCode: input.inviteCode.trim() } : {}),
      ...(input.grammaticalGender ? { grammaticalGender: input.grammaticalGender } : {}),
      ...(input.grade !== undefined ? { grade: input.grade.trim() } : {}),
    },
  });
  return { user: normalizePlatformUser(data.user) };
}

async function readActivePushSubscription(): Promise<{
  endpoint: string;
  subscription: PushSubscription;
} | null> {
  if (
    typeof window === 'undefined' ||
    typeof navigator === 'undefined' ||
    !('serviceWorker' in navigator) ||
    !('PushManager' in window)
  ) {
    return null;
  }
  try {
    const registration =
      (await navigator.serviceWorker.getRegistration('/')) ??
      (await navigator.serviceWorker.getRegistration());
    if (!registration?.pushManager) return null;
    const subscription = await registration.pushManager.getSubscription();
    if (!subscription?.endpoint) return null;
    return { endpoint: subscription.endpoint, subscription };
  } catch {
    return null;
  }
}

export async function logoutUser(): Promise<{ ok: true }> {
  const activePush = await readActivePushSubscription();
  const res = await platformRequest<{ ok: true }>('/api/auth/logout', {
    method: 'POST',
    ...(activePush ? { body: { endpoint: activePush.endpoint } } : {}),
  });
  if (activePush) {
    await activePush.subscription.unsubscribe().catch(() => {});
  }
  return res;
}

export async function fetchTelegramAuthConfig(signal?: AbortSignal): Promise<TelegramAuthConfig> {
  const data = await platformRequest<{ enabled?: boolean; botNotificationsEnabled?: boolean }>(
    '/api/auth/telegram/config',
    { signal },
  );
  return {
    enabled: Boolean(data.enabled),
    botNotificationsEnabled: Boolean(data.botNotificationsEnabled),
  };
}

export function startTelegramAuth(input: {
  purpose: 'login' | 'register' | 'link';
  inviteCode?: string;
  grammaticalGender?: GrammaticalGender;
  next?: string;
}): Promise<{ authorizeUrl: string }> {
  return platformRequest<{ authorizeUrl: string }>('/api/auth/telegram/start', {
    method: 'POST',
    body: {
      purpose: input.purpose,
      ...(input.inviteCode?.trim() ? { inviteCode: input.inviteCode.trim() } : {}),
      ...(input.grammaticalGender ? { grammaticalGender: input.grammaticalGender } : {}),
      ...(input.next ? { next: input.next } : {}),
    },
  });
}

export async function unlinkTelegram(): Promise<AuthUserResponse> {
  const data = await platformRequest<{ user: unknown }>('/api/auth/telegram/unlink', {
    method: 'POST',
  });
  return { user: normalizePlatformUser(data.user) };
}

export function sendTelegramTestMessage(): Promise<{ ok: true }> {
  return platformRequest<{ ok: true }>('/api/auth/telegram/test', {
    method: 'POST',
  });
}

export interface TelegramLinkCodeResponse {
  ok: boolean;
  code: string;
  botHandle: string;
  deepLink: string;
  expiresAt: string;
}

export function requestTelegramLinkCode(): Promise<TelegramLinkCodeResponse> {
  return platformRequest<TelegramLinkCodeResponse>('/api/auth/telegram/link-code', {
    method: 'POST',
  });
}

export async function fetchMyProfile(signal?: AbortSignal): Promise<AuthUserResponse> {
  const data = await platformRequest<{ user: unknown; emailVerificationEnabled?: boolean }>(
    '/api/me/profile',
    { signal },
  );
  return {
    user: normalizePlatformUser(data.user),
    emailVerificationEnabled: Boolean(data.emailVerificationEnabled),
  };
}

export function resendVerificationEmail(): Promise<{ ok: true; sent: boolean }> {
  return platformRequest<{ ok: true; sent: boolean }>('/api/auth/email/resend', {
    method: 'POST',
  });
}

export async function updateMyProfile(input: ProfileUpdateInput): Promise<AuthUserResponse> {
  const data = await platformRequest<{ user: unknown }>('/api/me/profile', {
    method: 'PATCH',
    body: input,
  });
  return { user: normalizePlatformUser(data.user) };
}

export function changePassword(
  currentPassword: string,
  newPassword: string,
): Promise<{ ok: true }> {
  return platformRequest<{ ok: true }>('/api/auth/change-password', {
    method: 'POST',
    body: { currentPassword, newPassword },
  });
}

export function requestPasswordReset(email: string): Promise<{ ok: true }> {
  return platformRequest<{ ok: true }>('/api/auth/forgot-password', {
    method: 'POST',
    body: { email },
  });
}

export function confirmPasswordReset(token: string, password: string): Promise<{ ok: true }> {
  return platformRequest<{ ok: true }>('/api/auth/reset-password', {
    method: 'POST',
    body: { token, password },
  });
}

export async function updateMyEmail(email: string): Promise<AuthUserResponse> {
  const data = await platformRequest<{ user: unknown; verificationEmailSent?: boolean }>(
    '/api/me/email',
    {
      method: 'POST',
      body: { email },
    },
  );
  return {
    user: normalizePlatformUser(data.user),
    verificationEmailSent: Boolean(data.verificationEmailSent),
  };
}

// ---------------------------------------------------------------------------
// Personal MCP Tokens (all roles)
// ---------------------------------------------------------------------------

function normalizeMcpToken(raw: unknown): PersonalMcpToken {
  const r = asRecord(raw);
  return {
    id: asString(r.id),
    label: asString(r.label),
    lastUsedAt: asNullableString(r.lastUsedAt ?? r.last_used_at),
    createdAt: asString(r.createdAt ?? r.created_at),
  };
}

function normalizeUserRole(raw: unknown): UserRole {
  if (raw === 'admin' || raw === 'teacher') return raw;
  return 'student';
}

export async function fetchMyMcpTokens(signal?: AbortSignal): Promise<MyMcpTokensResponse> {
  const data = await platformRequest<{
    tokens?: unknown[];
    role?: unknown;
    endpoint?: unknown;
  }>('/api/me/mcp-tokens', { signal });
  const list = Array.isArray(data.tokens) ? data.tokens : [];
  return {
    tokens: list.map(normalizeMcpToken),
    role: normalizeUserRole(data.role),
    endpoint: asString(
      data.endpoint,
      typeof window !== 'undefined' ? `${window.location.origin}/api/mcp` : '/api/mcp',
    ),
  };
}

export async function createMyMcpToken(label: string): Promise<CreateMyMcpTokenResponse> {
  const data = await platformRequest<{
    token?: unknown;
    item?: unknown;
    role?: unknown;
    endpoint?: unknown;
  }>('/api/me/mcp-tokens', {
    method: 'POST',
    body: { label },
  });
  return {
    token: asString(data.token),
    item: normalizeMcpToken(data.item),
    role: normalizeUserRole(data.role),
    endpoint: asString(
      data.endpoint,
      typeof window !== 'undefined' ? `${window.location.origin}/api/mcp` : '/api/mcp',
    ),
  };
}

export function deleteMyMcpToken(id: string): Promise<{ ok: true }> {
  return platformRequest<{ ok: true }>(`/api/me/mcp-tokens/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

// ---------------------------------------------------------------------------
// Personal Lesson Notes
// ---------------------------------------------------------------------------

export async function fetchLessonNotes(
  lessonId: string,
  signal?: AbortSignal,
): Promise<{ notes: LessonNote[] }> {
  const data = await unwrapRpc(
    lessonNotesRpc.api.lessons[':id'].notes.$get(
      { param: { id: encodeURIComponent(lessonId) } },
      rpcOptions({ signal }),
    ),
    { authContext: 'session' },
  );
  return { notes: data.notes.map(normalizeLessonNote) };
}

export async function createLessonNote(
  lessonId: string,
  content: string,
  anchor?: { quote?: string; prefix?: string; suffix?: string },
): Promise<{ note: LessonNote }> {
  const data = await unwrapRpc(
    lessonNotesRpc.api.lessons[':id'].notes.$post({
      param: { id: encodeURIComponent(lessonId) },
      json: {
        content,
        ...(anchor?.quote ? { quote: anchor.quote } : {}),
        ...(anchor?.prefix ? { prefix: anchor.prefix } : {}),
        ...(anchor?.suffix ? { suffix: anchor.suffix } : {}),
      },
    }),
    { authContext: 'session' },
  );
  return { note: normalizeLessonNote(data.note) };
}

export async function updateLessonNote(
  noteEntryId: string,
  content: string,
): Promise<{ note: LessonNote }> {
  const data = await unwrapRpc(
    lessonNotesRpc.api['lesson-notes'][':id'].$patch({
      param: { id: encodeURIComponent(noteEntryId) },
      json: { content },
    }),
    { authContext: 'session' },
  );
  return { note: normalizeLessonNote(data.note) };
}

export function deleteLessonNote(noteEntryId: string): Promise<{ ok: true }> {
  return unwrapRpc(
    lessonNotesRpc.api['lesson-notes'][':id'].$delete({
      param: { id: encodeURIComponent(noteEntryId) },
    }),
    { authContext: 'session' },
  );
}

export async function fetchMyLessonNotes(signal?: AbortSignal): Promise<{ notes: LessonNote[] }> {
  const data = await unwrapRpc(
    lessonNotesRpc.api.me['lesson-notes'].$get(undefined, rpcOptions({ signal })),
    { authContext: 'session' },
  );
  return { notes: data.notes.map(normalizeLessonNote) };
}

// ---------------------------------------------------------------------------
// Study Plan, Assignments, Drafts, Submissions, Lesson Progress
// ---------------------------------------------------------------------------

export async function fetchMyPlan(
  signal?: AbortSignal,
): Promise<{ plan: StudyPlan | null; plans: StudyPlan[] }> {
  const data = await unwrapRpc(
    plansRpc.api.me.plan.$get(undefined, rpcOptions({ signal })),
    { authContext: 'session' },
  );
  const plans = data.plans;
  const plan = data.plan ?? plans.find((p) => p.active) ?? plans[0] ?? null;
  return { plan, plans };
}

export async function fetchMyAssignments(
  signal?: AbortSignal,
): Promise<{ assignments: StudentAssignment[] }> {
  const data = await unwrapRpc(
    assignmentsRpc.api.me.assignments.$get(undefined, rpcOptions({ signal })),
    { authContext: 'session' },
  );
  return { assignments: data.assignments.map(normalizeAssignment) };
}

export async function fetchAssignmentDetail(
  assignmentId: string,
  signal?: AbortSignal,
): Promise<AssignmentDetail> {
  const data = await unwrapRpc(
    assignmentsRpc.api.assignments[':id'].$get(
      { param: { id: encodeURIComponent(assignmentId) } },
      rpcOptions({ signal }),
    ),
    { authContext: 'session' },
  );

  const questions = data.homework.questions
    .map(normalizeQuestion)
    .filter((q): q is PlatformQuestion => q !== null);

  const assignment = normalizeAssignment({
    ...data.assignment,
    questionCount: questions.length,
    description: asString(data.homework.description),
  });

  const homework: PlatformHomework = {
    id: asString(data.homework.id || assignment.homeworkId),
    title: assignment.title || asString(data.homework.title, 'Задание'),
    description: asString(data.homework.description ?? assignment.description),
    questions,
    createdAt: assignment.createdAt,
  };

  const draft = normalizeDraft(data.draft);
  const attachments = data.attachments.map(normalizeAttachment);
  const submissions: AssignmentSubmissionSummary[] = data.submissions.map((s) => ({
    id: s.id,
    attemptNo: s.attemptNo,
    status: s.status,
    manualScore: s.manualScore,
    maxScore: s.maxScore,
    createdAt: s.createdAt,
    reviewedAt: s.reviewedAt,
  }));

  return { assignment, homework, draft, attachments, submissions };
}

export async function fetchAssignmentDraft(
  assignmentId: string,
  signal?: AbortSignal,
): Promise<ServerDraft> {
  const data = await unwrapRpc(
    assignmentsRpc.api.assignments[':id'].draft.$get(
      { param: { id: encodeURIComponent(assignmentId) } },
      rpcOptions({ signal }),
    ),
    { authContext: 'session' },
  );
  return normalizeDraft(data.draft);
}

export async function saveAssignmentDraft(
  assignmentId: string,
  payload: DraftPayload,
  signal?: AbortSignal,
): Promise<ServerDraft> {
  const data = await unwrapRpc(
    assignmentsRpc.api.assignments[':id'].draft.$put(
      {
        param: { id: encodeURIComponent(assignmentId) },
        json: payload as Record<string, unknown>,
      },
      rpcOptions({ signal }),
    ),
    { authContext: 'session' },
  );
  return normalizeDraft(data.draft);
}

export function submitAssignment(
  assignmentId: string,
  payload: AssignmentSubmitPayload,
): Promise<AssignmentSubmitResponse> {
  return platformRequest<AssignmentSubmitResponse>(
    `/api/assignments/${encodeURIComponent(assignmentId)}/submit`,
    {
      method: 'POST',
      body: payload,
    },
  );
}

export async function fetchMySubmissions(
  signal?: AbortSignal,
): Promise<{ submissions: StudentSubmissionSummary[] }> {
  const data = await platformRequest<{ submissions?: StudentSubmissionSummary[] }>(
    '/api/me/submissions',
    { signal },
  );
  return { submissions: Array.isArray(data.submissions) ? data.submissions : [] };
}

export async function fetchSubmissionDetail(
  submissionId: string,
  signal?: AbortSignal,
): Promise<SubmissionDetail> {
  const data = await platformRequest<Record<string, unknown>>(
    `/api/submissions/${encodeURIComponent(submissionId)}`,
    { signal },
  );

  const sub = asRecord(data.submission);
  const hw = asRecord(data.homework);

  const rawQuestions = Array.isArray(hw.questions)
    ? hw.questions
    : Array.isArray(sub.questions)
      ? sub.questions
      : [];
  const questions = rawQuestions
    .map(normalizeQuestion)
    .filter((q): q is PlatformQuestion => q !== null);

  const rawReviews = Array.isArray(data.reviews)
    ? data.reviews
    : Array.isArray(sub.reviews)
      ? sub.reviews
      : [];
  const reviews: QuestionReview[] = rawReviews.map((item) => {
    const r = asRecord(item);
    return {
      id: asString(r.id) || undefined,
      questionId: asString(r.questionId ?? r.question_id),
      reviewerId: asNullableString(r.reviewerId),
      verdict: asString(r.verdict, 'partial') as QuestionReview['verdict'],
      points: asNumber(r.points, 0),
      maxPoints: asNumber(r.maxPoints ?? r.max_points, 1),
      commentMd: asString(r.commentMd ?? r.comment_md),
      createdAt: asString(r.createdAt) || undefined,
      updatedAt: asString(r.updatedAt) || undefined,
    };
  });

  const rawAttachments = Array.isArray(data.attachments)
    ? data.attachments
    : Array.isArray(sub.attachments)
      ? sub.attachments
      : [];
  const attachments = rawAttachments.map(normalizeAttachment);

  const commentsRaw = asRecord(sub.comments);
  const comments: Record<string, string> = {};
  for (const [k, v] of Object.entries(commentsRaw)) {
    if (typeof v === 'string') comments[k] = v;
  }

  const selfChecksRaw = asRecord(sub.selfChecks);
  const selfChecks: Record<string, SelfCheck> = {};
  for (const [k, v] of Object.entries(selfChecksRaw)) {
    if (v === 'alone' || v === 'hint' || v === 'stuck') selfChecks[k] = v;
  }

  return {
    id: asString(sub.id, submissionId),
    homeworkId: asString(sub.homeworkId),
    assignmentId: asNullableString(sub.assignmentId),
    homeworkTitle: asString(sub.homeworkTitle ?? sub.title ?? hw.title, 'Работа'),
    attemptNo: asNumber(sub.attemptNo, 1),
    status: asString(sub.status, 'submitted') as SubmissionStatus,
    autoGraded: Boolean(sub.autoGraded),
    answers: asRecord(sub.answers) as Answers,
    results:
      sub.results && typeof sub.results === 'object' && !Array.isArray(sub.results)
        ? (sub.results as Record<string, QuestionResult | undefined>)
        : null,
    skipped: Array.isArray(sub.skipped)
      ? sub.skipped.filter((x): x is string => typeof x === 'string')
      : [],
    selfChecks,
    hintsOpened: Array.isArray(sub.hintsOpened)
      ? sub.hintsOpened.filter((x): x is string => typeof x === 'string')
      : [],
    comments,
    autoScore: asNullableNumber(sub.autoScore),
    manualScore: asNullableNumber(sub.manualScore),
    maxScore: asNullableNumber(sub.maxScore),
    summaryComment: asString(sub.summaryComment),
    submittedAt: asString(sub.submittedAt ?? sub.createdAt),
    reviewedAt: asNullableString(sub.reviewedAt),
    answersVisible: Boolean(sub.answersVisible),
    questions,
    reviews,
    attachments,
  };
}

export async function fetchLessonProgress(
  lessonId: string,
  signal?: AbortSignal,
): Promise<LessonProgress> {
  const data = await unwrapRpc(
    plansRpc.api.lessons[':id'].progress.$get(
      { param: { id: encodeURIComponent(lessonId) } },
      rpcOptions({ signal }),
    ),
    { authContext: 'session' },
  );
  return data.progress;
}

export async function updateLessonProgress(
  lessonId: string,
  body: { status?: 'reading' | 'completed'; scrollPct?: number; bookmarks?: unknown[] },
): Promise<LessonProgress> {
  const data = await unwrapRpc(
    plansRpc.api.lessons[':id'].progress.$put({
      param: { id: encodeURIComponent(lessonId) },
      json: body,
    }),
    { authContext: 'session' },
  );
  return data.progress;
}

// ---------------------------------------------------------------------------
// Media & QR Mobile Upload
// ---------------------------------------------------------------------------

export async function uploadSolutionFile(
  file: File,
  assignmentId: string,
  questionId: string,
): Promise<SubmissionAttachment> {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('assignmentId', assignmentId);
  formData.append('questionId', questionId);
  const data = await platformRequest<{ attachment: unknown }>('/api/media/upload', {
    method: 'POST',
    formData,
  });
  return normalizeAttachment(data.attachment);
}

export async function fetchDraftAttachments(
  assignmentId: string,
  signal?: AbortSignal,
): Promise<SubmissionAttachment[]> {
  const data = await platformRequest<{ attachments?: unknown[] }>(
    `/api/media/draft?assignmentId=${encodeURIComponent(assignmentId)}`,
    { signal },
  );
  return Array.isArray(data.attachments) ? data.attachments.map(normalizeAttachment) : [];
}

export function deleteAttachment(attachmentId: string): Promise<{ ok: true }> {
  return platformRequest<{ ok: true }>(`/api/media/${encodeURIComponent(attachmentId)}`, {
    method: 'DELETE',
  });
}

export function createQrUploadToken(
  assignmentId: string,
  questionId: string,
  signal?: AbortSignal,
): Promise<QrTokenResponse> {
  return platformRequest<QrTokenResponse>('/api/media/qr-token', {
    method: 'POST',
    body: { assignmentId, questionId },
    signal,
  });
}

export async function fetchQrUploadSession(
  token: string,
  signal?: AbortSignal,
): Promise<QrSessionInfo> {
  const data = await platformRequest<Record<string, unknown>>(
    `/api/media/qr/${encodeURIComponent(token)}`,
    { signal },
  );
  const rawAttachments = Array.isArray(data.attachments) ? data.attachments : [];
  return {
    assignmentId: asString(data.assignmentId),
    assignmentTitle: asString(data.assignmentTitle, 'Задание'),
    questionId: asString(data.questionId),
    questionPrompt: asString(data.questionPrompt),
    expiresAt: asString(data.expiresAt),
    attachments: rawAttachments.map(normalizeAttachment),
  };
}

export async function uploadViaQrToken(
  token: string,
  file: File,
): Promise<SubmissionAttachment> {
  const formData = new FormData();
  formData.append('file', file);
  const data = await platformRequest<{ attachment: unknown }>(
    `/api/media/qr/${encodeURIComponent(token)}/upload`,
    {
      method: 'POST',
      formData,
    },
  );
  return normalizeAttachment(data.attachment);
}

// ---------------------------------------------------------------------------
// Mastery & Notifications
// ---------------------------------------------------------------------------

export async function fetchMyMastery(signal?: AbortSignal): Promise<{ topics: TopicMastery[] }> {
  const data = await platformRequest<{ topics?: TopicMastery[] }>('/api/me/mastery', {
    signal,
  });
  return { topics: Array.isArray(data.topics) ? data.topics : [] };
}

export async function fetchNotifications(
  unreadOnly = false,
  signal?: AbortSignal,
): Promise<NotificationsResponse> {
  const query = unreadOnly ? '?unreadOnly=1' : '';
  const data = await platformRequest<{
    notifications?: NotificationItem[];
    unreadCount?: number;
  }>(`/api/notifications${query}`, { signal });
  return {
    notifications: Array.isArray(data.notifications) ? data.notifications : [],
    unreadCount: asNumber(data.unreadCount, 0),
  };
}

export async function markNotificationsRead(input: {
  id?: string;
  all?: boolean;
}): Promise<{ ok: true; unreadCount: number }> {
  return platformRequest<{ ok: true; unreadCount: number }>('/api/notifications/read', {
    method: 'POST',
    body: input,
  });
}

// ---------------------------------------------------------------------------
// Student Courses Catalog & Self-Enrollment
// ---------------------------------------------------------------------------

export async function fetchStudentCoursesCatalog(
  signal?: AbortSignal,
): Promise<{ courses: StudentCourseCatalogItem[] }> {
  const data = await platformRequest<{ courses?: StudentCourseCatalogItem[] }>(
    '/api/courses/catalog',
    { signal },
  );
  return { courses: Array.isArray(data.courses) ? data.courses : [] };
}

export function enrollInCourse(
  courseId: string,
): Promise<{ ok: true; enrolled: boolean; courseId: string }> {
  return platformRequest<{ ok: true; enrolled: boolean; courseId: string }>(
    `/api/courses/${encodeURIComponent(courseId)}/enroll`,
    { method: 'POST' },
  );
}

export function unenrollFromCourse(
  courseId: string,
): Promise<{ ok: true; enrolled: boolean; courseId: string }> {
  return platformRequest<{ ok: true; enrolled: boolean; courseId: string }>(
    `/api/courses/${encodeURIComponent(courseId)}/enroll`,
    { method: 'DELETE' },
  );
}
