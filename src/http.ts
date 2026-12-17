import type {
  AuthMeResponse,
  GrammaticalGender,
  PlatformUser,
  UserRole,
} from './platform/sharedTypes';

export const NETWORK_ERROR = 'Нет соединения с сервером. Проверьте интернет.';
export const SERVER_ERROR = 'Сервер не ответил. Попробуйте ещё раз через минуту.';
export const GENERIC_ERROR = 'Не получилось выполнить запрос. Попробуйте ещё раз.';
export const UNEXPECTED_RESPONSE_ERROR = 'Сервер вернул неожиданный ответ.';

const DEFAULT_STATUS_MESSAGES: Readonly<Record<number, string>> = {
  401: 'Требуется вход в систему.',
  403: 'Недостаточно прав для этого действия.',
  404: 'Запись не найдена.',
  413: 'Файл слишком большой. Максимальный размер — 15 МБ.',
  429: 'Слишком много запросов. Подождите немного и попробуйте снова.',
};

export interface ApiErrorOptions {
  retryAfter?: number;
  code?: string;
  payload?: unknown;
}

export class ApiError extends Error {
  readonly status: number;
  readonly retryAfter?: number;
  readonly code?: string;
  readonly payload?: unknown;

  constructor(message: string, status: number, options?: ApiErrorOptions) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    if (options?.retryAfter !== undefined) this.retryAfter = options.retryAfter;
    if (options?.code !== undefined) this.code = options.code;
    if (options?.payload !== undefined) this.payload = options.payload;
  }
}

export type HttpCredentials = 'omit' | 'same-origin' | 'include';

export interface HttpRequestBaseOptions {
  headers?: Record<string, string>;
  secret?: string;
  signal?: AbortSignal;
  credentials?: HttpCredentials;
  statusMessages?: Partial<Record<number, string>>;
  defaultError?: string;
}

export interface HttpJsonOptions extends HttpRequestBaseOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
}

export interface HttpFormDataOptions extends HttpRequestBaseOptions {
  method?: 'POST' | 'PUT' | 'PATCH';
}

export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof Error || error instanceof DOMException) &&
    error.name === 'AbortError'
  );
}

export function parseRetryAfter(header: string | null | undefined): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (!trimmed) return undefined;
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return seconds;
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, Math.ceil((dateMs - Date.now()) / 1000));
  }
  return undefined;
}

export function resolveErrorMessage(
  data: unknown,
  status: number,
  statusMessages?: Partial<Record<number, string>>,
  defaultError: string = GENERIC_ERROR,
): string {
  if (data === null && status >= 500) {
    return SERVER_ERROR;
  }
  if (data && typeof data === 'object') {
    const obj = data as { error?: unknown; error_description?: unknown };
    if (typeof obj.error === 'string' && obj.error.trim()) {
      return obj.error.trim();
    }
    if (typeof obj.error_description === 'string' && obj.error_description.trim()) {
      return obj.error_description.trim();
    }
  }
  const customStatus = statusMessages?.[status];
  if (customStatus) return customStatus;
  const fallbackStatus = DEFAULT_STATUS_MESSAGES[status];
  if (fallbackStatus) return fallbackStatus;
  if (status >= 500) return SERVER_ERROR;
  return defaultError;
}

function parseJsonBody(raw: string): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function extractErrorOptions(response: Response, data: unknown): ApiErrorOptions | undefined {
  const retryAfter =
    response.status === 429
      ? parseRetryAfter(response.headers?.get?.('retry-after'))
      : undefined;
  const code =
    data &&
    typeof data === 'object' &&
    'code' in data &&
    typeof (data as { code?: unknown }).code === 'string'
      ? (data as { code: string }).code
      : undefined;
  const hasPayload = data !== null;
  if (retryAfter === undefined && code === undefined && !hasPayload) {
    return undefined;
  }
  return {
    ...(retryAfter !== undefined ? { retryAfter } : {}),
    ...(code !== undefined ? { code } : {}),
    ...(hasPayload ? { payload: data } : {}),
  };
}

async function performRequest<T>(
  url: string,
  method: string,
  headers: Record<string, string>,
  body: string | FormData | undefined,
  options: HttpRequestBaseOptions,
): Promise<T> {
  let response: Response;
  let raw: string;
  try {
    response = await fetch(url, {
      method,
      credentials: options.credentials ?? 'same-origin',
      headers,
      body,
      signal: options.signal,
    });
    raw = await response.text();
  } catch (error: unknown) {
    if (isAbortError(error)) {
      throw error;
    }
    throw new ApiError(NETWORK_ERROR, 0);
  }

  const data = parseJsonBody(raw);

  if (!response.ok) {
    throw new ApiError(
      resolveErrorMessage(data, response.status, options.statusMessages, options.defaultError),
      response.status,
      extractErrorOptions(response, data),
    );
  }

  if (data === null) {
    throw new ApiError(UNEXPECTED_RESPONSE_ERROR, response.status);
  }

  return data as T;
}

export function httpJson<T>(url: string, options: HttpJsonOptions = {}): Promise<T> {
  const headers: Record<string, string> = { ...options.headers };
  let body: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  if (options.secret) {
    headers.Authorization = `Bearer ${options.secret}`;
  }
  return performRequest<T>(url, options.method ?? 'GET', headers, body, options);
}

export function httpFormData<T>(
  url: string,
  formData: FormData,
  options: HttpFormDataOptions = {},
): Promise<T> {
  const headers: Record<string, string> = { ...options.headers };
  if (options.secret) {
    headers.Authorization = `Bearer ${options.secret}`;
  }
  return performRequest<T>(url, options.method ?? 'POST', headers, formData, options);
}

// ---------------------------------------------------------------------------
// Shared runtime JSON normalizers
// ---------------------------------------------------------------------------

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

export function asNullableString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

export function asNumber(value: unknown, fallback = 0): number {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
    return fallback;
  }
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function asNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
    return null;
  }
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

export function asBoolean(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

export function asArray<T = unknown>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

// ---------------------------------------------------------------------------
// Shared Auth / User normalizer & /api/auth/me client
// ---------------------------------------------------------------------------

export function normalizeUserRole(value: unknown): UserRole {
  if (value === 'admin' || value === 'teacher') return value;
  return 'student';
}

export function normalizePlatformUser(raw: unknown): PlatformUser {
  const r = asRecord(raw);
  const rawGender = r.grammaticalGender ?? r.grammatical_gender;
  const grammaticalGender: GrammaticalGender =
    rawGender === 'female' || rawGender === 'male' || rawGender === 'neutral'
      ? rawGender
      : 'neutral';
  return {
    id: asString(r.id),
    email: asString(r.email),
    fullName: asString(r.fullName ?? r.full_name),
    role: normalizeUserRole(r.role),
    grammaticalGender,
    grade: asString(r.grade, ''),
    telegramId: asNullableString(r.telegramId ?? r.telegram_id),
    telegramUsername: asString(r.telegramUsername ?? r.telegram_username, ''),
    telegramContact: asString(r.telegramContact ?? r.telegram_contact, ''),
    emailVerified: Boolean(
      r.emailVerified ?? r.email_verified ?? r.emailVerifiedAt ?? r.email_verified_at,
    ),
    emailVerifiedAt: asNullableString(r.emailVerifiedAt ?? r.email_verified_at),
    emailNotifications: (r.emailNotifications ?? r.email_notifications) !== false,
    timezone: asString(r.timezone, 'Europe/Moscow'),
    active: r.active !== false,
    createdAt: asString(r.createdAt ?? r.created_at),
  };
}

export async function fetchAuthMe(signal?: AbortSignal): Promise<AuthMeResponse> {
  const data = await httpJson<{
    user?: unknown;
    unreadNotifications?: unknown;
    hasUsers?: unknown;
    emailVerificationEnabled?: unknown;
    publicSignupEnabled?: unknown;
  }>('/api/auth/me', { signal });
  return {
    user: data.user ? normalizePlatformUser(data.user) : null,
    unreadNotifications: asNumber(data.unreadNotifications, 0),
    hasUsers: Boolean(data.hasUsers),
    emailVerificationEnabled: Boolean(data.emailVerificationEnabled),
    publicSignupEnabled: data.publicSignupEnabled !== false,
  };
}
