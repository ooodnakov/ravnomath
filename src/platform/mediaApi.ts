import {
  ApiError,
  asArray,
  asNullableNumber,
  asNullableString,
  asNumber,
  asRecord,
  asString,
  httpFormData,
  httpJson,
} from '../http';
import type {
  AttachmentAnnotation,
  QrTokenResponse,
  SubmissionAttachment,
} from './studentTypes';

export { ApiError };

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

const MEDIA_STATUS_MESSAGES: Readonly<Record<number, string>> = {
  403: 'Нет доступа к этому разделу.',
  404: 'Материал не найден.',
  413: 'Файл слишком большой. Максимальный размер — 15 МБ.',
};

export function normalizeAnnotation(raw: unknown): AttachmentAnnotation {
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

export function normalizeAttachment(raw: unknown): MediaAttachment {
  const r = asRecord(raw);
  const rawAnns = asArray(r.annotations);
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

  const data = await httpFormData<{ attachment: unknown }>('/api/media/upload', formData, {
    statusMessages: MEDIA_STATUS_MESSAGES,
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

  const data = await httpJson<{ attachments?: unknown[] }>(`/api/media/draft?${query}`, {
    signal,
    statusMessages: MEDIA_STATUS_MESSAGES,
  });
  return asArray(data.attachments).map(normalizeAttachment);
}

export function deleteAttachment(attachmentId: string): Promise<{ ok: true }> {
  return httpJson<{ ok: true }>(`/api/media/${encodeURIComponent(attachmentId)}`, {
    method: 'DELETE',
    statusMessages: MEDIA_STATUS_MESSAGES,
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

  return httpJson<QrTokenResponse>('/api/media/qr-token', {
    method: 'POST',
    body,
    signal,
    statusMessages: MEDIA_STATUS_MESSAGES,
  });
}

export async function fetchQrUploadSession(
  token: string,
  signal?: AbortSignal,
): Promise<QrUploadSessionInfo> {
  const data = await httpJson<Record<string, unknown>>(
    `/api/media/qr/${encodeURIComponent(token)}`,
    { signal, statusMessages: MEDIA_STATUS_MESSAGES },
  );
  const rawAttachments = asArray(data.attachments);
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
  const data = await httpFormData<{ attachment: unknown }>(
    `/api/media/qr/${encodeURIComponent(token)}/upload`,
    formData,
    { statusMessages: MEDIA_STATUS_MESSAGES },
  );
  return normalizeAttachment(data.attachment);
}
