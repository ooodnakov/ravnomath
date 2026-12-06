import { ApiError } from '../api';
import type {
  AttachmentAnnotation,
  QrTokenResponse,
  SubmissionAttachment,
} from './studentTypes';

const GENERIC_ERROR = 'Не получилось выполнить запрос. Попробуйте ещё раз.';
const NETWORK_ERROR = 'Нет соединения с сервером. Проверьте интернет.';

export type MediaTarget =
  | { assignmentId: string; homeworkId?: undefined }
  | { homeworkId: string; assignmentId?: undefined };

export interface MediaAttachment extends SubmissionAttachment {
  homeworkId?: string | null;
}

export interface QrUploadSessionInfo {
  assignmentId: string | null;
  homeworkId: string | null;
  assignmentTitle: string;
  questionId: string;
  questionPrompt: string;
  expiresAt: string;
  attachments: MediaAttachment[];
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'DELETE';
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

async function mediaRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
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

function normalizeAttachment(raw: unknown): MediaAttachment {
  const r = asRecord(raw);
  const rawAnns = Array.isArray(r.annotations) ? r.annotations : [];
  return {
    id: asString(r.id),
    assignmentId: asNullableString(r.assignmentId),
    homeworkId: asNullableString(r.homeworkId),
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

export async function uploadSolutionFile(
  file: File,
  target: MediaTarget,
  questionId = '',
): Promise<MediaAttachment> {
  const formData = new FormData();
  formData.append('file', file);
  if ('assignmentId' in target && target.assignmentId) {
    formData.append('assignmentId', target.assignmentId);
  } else if ('homeworkId' in target && target.homeworkId) {
    formData.append('homeworkId', target.homeworkId);
  }
  formData.append('questionId', questionId);

  const data = await mediaRequest<{ attachment: unknown }>('/api/media/upload', {
    method: 'POST',
    formData,
  });
  return normalizeAttachment(data.attachment);
}

export async function fetchDraftAttachments(
  target: MediaTarget,
  signal?: AbortSignal,
): Promise<MediaAttachment[]> {
  const query =
    'assignmentId' in target && target.assignmentId
      ? `assignmentId=${encodeURIComponent(target.assignmentId)}`
      : `homeworkId=${encodeURIComponent(target.homeworkId ?? '')}`;

  const data = await mediaRequest<{ attachments?: unknown[] }>(`/api/media/draft?${query}`, {
    signal,
  });
  return Array.isArray(data.attachments) ? data.attachments.map(normalizeAttachment) : [];
}

export function deleteAttachment(attachmentId: string): Promise<{ ok: true }> {
  return mediaRequest<{ ok: true }>(`/api/media/${encodeURIComponent(attachmentId)}`, {
    method: 'DELETE',
  });
}

export function createQrUploadToken(
  target: MediaTarget,
  questionId = '',
  signal?: AbortSignal,
): Promise<QrTokenResponse> {
  const body =
    'assignmentId' in target && target.assignmentId
      ? { assignmentId: target.assignmentId, questionId }
      : { homeworkId: target.homeworkId, questionId };

  return mediaRequest<QrTokenResponse>('/api/media/qr-token', {
    method: 'POST',
    body,
    signal,
  });
}

export async function fetchQrUploadSession(
  token: string,
  signal?: AbortSignal,
): Promise<QrUploadSessionInfo> {
  const data = await mediaRequest<Record<string, unknown>>(
    `/api/media/qr/${encodeURIComponent(token)}`,
    { signal },
  );
  const rawAttachments = Array.isArray(data.attachments) ? data.attachments : [];
  return {
    assignmentId: asNullableString(data.assignmentId),
    homeworkId: asNullableString(data.homeworkId),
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
): Promise<MediaAttachment> {
  const formData = new FormData();
  formData.append('file', file);
  const data = await mediaRequest<{ attachment: unknown }>(
    `/api/media/qr/${encodeURIComponent(token)}/upload`,
    {
      method: 'POST',
      formData,
    },
  );
  return normalizeAttachment(data.attachment);
}
