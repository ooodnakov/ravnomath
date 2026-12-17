import { ApiError, homeworkRpc, notesRpc, rpcOptions, textbooksRpc, unwrapRpc } from './rpc';
import type {
  AdminHomeworkListResponse,
  AdminResultsResponse,
  CommentResponse,
  DeleteHomeworkResponse,
  HomeworkListResponse,
  HomeworkWriteBody,
  InitResponse,
  NoteInput,
  NoteResponse,
  NoteWriteBody,
  NotesListResponse,
  PublishHomeworkResponse,
  SubmitPayload,
  SubmitResponse,
  TextbookResponse,
  TextbookWriteBody,
  TextbooksListResponse,
  UpdateHomeworkResponse,
} from './types';

export { ApiError };
export type ContentApiMode = 'admin' | 'teacher';

const GENERIC_ERROR = 'Не получилось выполнить запрос. Попробуйте ещё раз.';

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
  } catch (err: unknown) {
    if ((err instanceof Error || err instanceof DOMException) && err.name === 'AbortError') {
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
  return unwrapRpc(
    homeworkRpc.api.admin.homework.$get(undefined, rpcOptions({ secret, signal })),
    { authContext: 'admin' },
  );
}

export function fetchTeacherHomeworks(
  signal?: AbortSignal,
): Promise<AdminHomeworkListResponse> {
  return unwrapRpc(
    homeworkRpc.api.teacher.homework.$get(undefined, rpcOptions({ signal })),
    { authContext: 'session' },
  );
}

export function publishHomework<T extends object = HomeworkWriteBody>(
  secret: string,
  homework: T,
  mode: ContentApiMode = 'admin',
): Promise<PublishHomeworkResponse> {
  const json = homework as unknown as HomeworkWriteBody;
  if (mode === 'teacher') {
    return unwrapRpc(homeworkRpc.api.teacher.homework.$post({ json }), {
      authContext: 'session',
    });
  }
  return unwrapRpc(
    homeworkRpc.api.admin.homework.$post({ json }, rpcOptions({ secret })),
    { authContext: 'admin' },
  );
}

export function updateHomework<T extends object = HomeworkWriteBody>(
  secret: string,
  id: string,
  homework: T,
  mode: ContentApiMode = 'admin',
): Promise<UpdateHomeworkResponse> {
  const param = { id: encodeURIComponent(id) };
  const json = homework as unknown as HomeworkWriteBody;
  if (mode === 'teacher') {
    return unwrapRpc(homeworkRpc.api.teacher.homework[':id'].$put({ param, json }), {
      authContext: 'session',
    });
  }
  return unwrapRpc(
    homeworkRpc.api.admin.homework[':id'].$put({ param, json }, rpcOptions({ secret })),
    { authContext: 'admin' },
  );
}

export function deleteHomework(
  secret: string,
  id: string,
  mode: ContentApiMode = 'admin',
): Promise<DeleteHomeworkResponse> {
  const param = { id: encodeURIComponent(id) };
  if (mode === 'teacher') {
    return unwrapRpc(homeworkRpc.api.teacher.homework[':id'].$delete({ param }), {
      authContext: 'session',
    });
  }
  return unwrapRpc(
    homeworkRpc.api.admin.homework[':id'].$delete({ param }, rpcOptions({ secret })),
    { authContext: 'admin' },
  );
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

export interface FetchNotesOptions {
  signal?: AbortSignal;
  slim?: boolean;
}

export function fetchNotes(
  signalOrOptions?: AbortSignal | FetchNotesOptions,
): Promise<NotesListResponse> {
  const opts: FetchNotesOptions =
    signalOrOptions && 'aborted' in signalOrOptions
      ? { signal: signalOrOptions, slim: false }
      : (signalOrOptions ?? {});
  const query = opts.slim ? '?slim=1' : '';
  return request<NotesListResponse>(`/api/notes${query}`, { signal: opts.signal });
}

export function fetchNoteById(id: string, signal?: AbortSignal): Promise<NoteResponse> {
  return request<NoteResponse>(`/api/notes/${encodeURIComponent(id)}`, { signal });
}

export function fetchAdminNotes(
  secret: string,
  signal?: AbortSignal,
): Promise<NotesListResponse> {
  return unwrapRpc(
    notesRpc.api.admin.notes.$get(undefined, rpcOptions({ secret, signal })),
    { authContext: 'admin' },
  );
}

export function fetchTeacherNotes(signal?: AbortSignal): Promise<NotesListResponse> {
  return unwrapRpc(
    notesRpc.api.teacher.notes.$get(undefined, rpcOptions({ signal })),
    { authContext: 'session' },
  );
}

export function createNote(
  secret: string,
  note: NoteInput | NoteWriteBody,
  mode: ContentApiMode = 'admin',
): Promise<NoteResponse> {
  if (mode === 'teacher') {
    return unwrapRpc(notesRpc.api.teacher.notes.$post({ json: note }), {
      authContext: 'session',
    });
  }
  return unwrapRpc(
    notesRpc.api.admin.notes.$post({ json: note }, rpcOptions({ secret })),
    { authContext: 'admin' },
  );
}

export function updateNote(
  secret: string,
  id: string,
  note: NoteInput | NoteWriteBody,
  mode: ContentApiMode = 'admin',
): Promise<NoteResponse> {
  const param = { id: encodeURIComponent(id) };
  if (mode === 'teacher') {
    return unwrapRpc(notesRpc.api.teacher.notes[':id'].$put({ param, json: note }), {
      authContext: 'session',
    });
  }
  return unwrapRpc(
    notesRpc.api.admin.notes[':id'].$put({ param, json: note }, rpcOptions({ secret })),
    { authContext: 'admin' },
  );
}

export function deleteNote(
  secret: string,
  id: string,
  mode: ContentApiMode = 'admin',
): Promise<{ ok: true }> {
  const param = { id: encodeURIComponent(id) };
  if (mode === 'teacher') {
    return unwrapRpc(notesRpc.api.teacher.notes[':id'].$delete({ param }), {
      authContext: 'session',
    });
  }
  return unwrapRpc(
    notesRpc.api.admin.notes[':id'].$delete({ param }, rpcOptions({ secret })),
    { authContext: 'admin' },
  );
}

export function fetchTextbooks(signal?: AbortSignal): Promise<TextbooksListResponse> {
  return unwrapRpc(textbooksRpc.api.textbooks.$get(undefined, rpcOptions({ signal })));
}

export function fetchTeacherTextbooks(signal?: AbortSignal): Promise<TextbooksListResponse> {
  return unwrapRpc(textbooksRpc.api.teacher.textbooks.$get(undefined, rpcOptions({ signal })), {
    authContext: 'session',
  });
}

export function createTextbook(
  secret: string,
  textbook: TextbookWriteBody,
  mode: ContentApiMode = 'admin',
): Promise<TextbookResponse> {
  if (mode === 'teacher') {
    return unwrapRpc(textbooksRpc.api.teacher.textbooks.$post({ json: textbook }), {
      authContext: 'session',
    });
  }
  return unwrapRpc(
    textbooksRpc.api.admin.textbooks.$post({ json: textbook }, rpcOptions({ secret })),
    { authContext: 'admin' },
  );
}

export function updateTextbook(
  secret: string,
  id: string,
  textbook: TextbookWriteBody,
): Promise<TextbookResponse> {
  const param = { id: encodeURIComponent(id) };
  return unwrapRpc(
    textbooksRpc.api.admin.textbooks[':id'].$put({ param, json: textbook }, rpcOptions({ secret })),
    { authContext: 'admin' },
  );
}

export function deleteTextbook(secret: string, id: string): Promise<{ ok: true }> {
  const param = { id: encodeURIComponent(id) };
  return unwrapRpc(
    textbooksRpc.api.admin.textbooks[':id'].$delete({ param }, rpcOptions({ secret })),
    { authContext: 'admin' },
  );
}
