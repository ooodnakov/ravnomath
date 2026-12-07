import type {
  AdminHomeworkListResponse,
  AdminResultsResponse,
  CommentResponse,
  DeleteHomeworkResponse,
  HomeworkListResponse,
  InitResponse,
  NoteInput,
  NoteResponse,
  NotesListResponse,
  PublishHomeworkResponse,
  SubmitPayload,
  SubmitResponse,
  UpdateHomeworkResponse,
} from './types';

export type ContentApiMode = 'admin' | 'teacher';

const GENERIC_ERROR = 'Не получилось выполнить запрос. Попробуйте ещё раз.';

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  secret?: string;
  signal?: AbortSignal;
}

function errorMessage(data: unknown, status: number): string {
  if (data && typeof data === 'object' && 'error' in data) {
    const value = data.error;
    if (typeof value === 'string' && value.trim()) return value;
  }
  if (status === 401) return 'Нет доступа. Проверьте ключ.';
  if (status === 404) return 'Страница не найдена.';
  if (status >= 500) return 'Сервер не ответил. Попробуйте ещё раз через минуту.';
  return GENERIC_ERROR;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.secret) headers.Authorization = `Bearer ${options.secret}`;

  let response: Response;
  try {
    response = await fetch(path, {
      method: options.method ?? 'GET',
      credentials: 'same-origin',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: options.signal,
    });
  } catch {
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
        : errorMessage(data, response.status),
      response.status,
    );
  }
  if (data === null) {
    throw new ApiError('Сервер вернул неожиданный ответ.', response.status);
  }
  return data as T;
}

export function fetchHomeworks(signal?: AbortSignal): Promise<HomeworkListResponse> {
  return request<HomeworkListResponse>('/api/homework', { signal });
}

export function submitHomework(payload: SubmitPayload): Promise<SubmitResponse> {
  return request<SubmitResponse>('/api/submit', {
    method: 'POST',
    body: payload,
  });
}

export function adminInit(secret: string): Promise<InitResponse> {
  return request<InitResponse>('/api/admin/init', { method: 'POST', secret });
}

export function fetchAdminResults(
  secret: string,
  signal?: AbortSignal,
): Promise<AdminResultsResponse> {
  return request<AdminResultsResponse>('/api/admin/results', { secret, signal });
}

export function fetchAdminHomeworks(
  secret: string,
  signal?: AbortSignal,
): Promise<AdminHomeworkListResponse> {
  return request<AdminHomeworkListResponse>('/api/admin/homework', { secret, signal });
}

export function fetchTeacherHomeworks(
  signal?: AbortSignal,
): Promise<AdminHomeworkListResponse> {
  return request<AdminHomeworkListResponse>('/api/teacher/homework', { signal });
}

export function publishHomework<T extends object>(
  secret: string,
  homework: T,
  mode: ContentApiMode = 'admin',
): Promise<PublishHomeworkResponse> {
  if (mode === 'teacher') {
    return request<PublishHomeworkResponse>('/api/teacher/homework', {
      method: 'POST',
      body: homework,
    });
  }
  return request<PublishHomeworkResponse>('/api/admin/homework', {
    method: 'POST',
    secret,
    body: homework,
  });
}

export function updateHomework<T extends object>(
  secret: string,
  id: string,
  homework: T,
  mode: ContentApiMode = 'admin',
): Promise<UpdateHomeworkResponse> {
  const encodedId = encodeURIComponent(id);
  if (mode === 'teacher') {
    return request<UpdateHomeworkResponse>(`/api/teacher/homework/${encodedId}`, {
      method: 'PUT',
      body: homework,
    });
  }
  return request<UpdateHomeworkResponse>(`/api/admin/homework/${encodedId}`, {
    method: 'PUT',
    secret,
    body: homework,
  });
}

export function deleteHomework(
  secret: string,
  id: string,
  mode: ContentApiMode = 'admin',
): Promise<DeleteHomeworkResponse> {
  const encodedId = encodeURIComponent(id);
  if (mode === 'teacher') {
    return request<DeleteHomeworkResponse>(`/api/teacher/homework/${encodedId}`, {
      method: 'DELETE',
    });
  }
  return request<DeleteHomeworkResponse>(`/api/admin/homework/${encodedId}`, {
    method: 'DELETE',
    secret,
  });
}

export function deleteSubmission(
  secret: string,
  submissionId: string,
): Promise<{ ok: true }> {
  return request<{ ok: true }>('/api/admin/delete', {
    method: 'POST',
    secret,
    body: { id: submissionId },
  });
}

export function deleteAllSubmissions(secret: string): Promise<{ deleted: number }> {
  return request<{ deleted: number }>('/api/admin/delete-all', {
    method: 'POST',
    secret,
    body: { confirm: 'DELETE' },
  });
}

export function saveComment(
  secret: string,
  submissionId: string,
  questionId: string,
  comment: string,
): Promise<CommentResponse> {
  return request<CommentResponse>('/api/admin/comment', {
    method: 'POST',
    secret,
    body: { submissionId, questionId, comment },
  });
}

export function fetchNotes(signal?: AbortSignal): Promise<NotesListResponse> {
  return request<NotesListResponse>('/api/notes', { signal });
}

export function fetchAdminNotes(
  secret: string,
  signal?: AbortSignal,
): Promise<NotesListResponse> {
  return request<NotesListResponse>('/api/admin/notes', { secret, signal });
}

export function fetchTeacherNotes(signal?: AbortSignal): Promise<NotesListResponse> {
  return request<NotesListResponse>('/api/teacher/notes', { signal });
}

export function createNote(
  secret: string,
  note: NoteInput,
  mode: ContentApiMode = 'admin',
): Promise<NoteResponse> {
  if (mode === 'teacher') {
    return request<NoteResponse>('/api/teacher/notes', {
      method: 'POST',
      body: note,
    });
  }
  return request<NoteResponse>('/api/admin/notes', {
    method: 'POST',
    secret,
    body: note,
  });
}

export function updateNote(
  secret: string,
  id: string,
  note: NoteInput,
  mode: ContentApiMode = 'admin',
): Promise<NoteResponse> {
  if (mode === 'teacher') {
    return request<NoteResponse>(`/api/teacher/notes/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: note,
    });
  }
  return request<NoteResponse>('/api/admin/notes', {
    method: 'PUT',
    secret,
    body: { id, ...note },
  });
}

export function deleteNote(
  secret: string,
  id: string,
  mode: ContentApiMode = 'admin',
): Promise<{ ok: true }> {
  if (mode === 'teacher') {
    return request<{ ok: true }>(`/api/teacher/notes/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }
  return request<{ ok: true }>(`/api/admin/notes?id=${encodeURIComponent(id)}`, {
    method: 'DELETE',
    secret,
  });
}
