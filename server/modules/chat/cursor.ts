import { randomBytes, randomUUID } from 'node:crypto';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import {
  deleteStorageKeys,
  readFileBounded,
  sanitizeUploadFilename,
  type UploadedFileLike,
} from '../../shared/http.ts';
import type { StorageProvider } from '../../types.ts';
import { detectAllowedMedia, MAX_UPLOAD_BYTES } from '../media.ts';

export const DEFAULT_LIMIT = 50;
export const MIN_LIMIT = 1;
export const MAX_LIMIT = 100;
export const MAX_ATTACHMENTS_PER_MESSAGE = 6;
export const MAX_CHAT_TOTAL_UPLOAD_BYTES = 20 * 1024 * 1024;

const ISO_TS_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

export interface ChatPaginationCursor {
  createdAt: string;
  id: string | null;
}

export interface PreparedChatAttachment {
  id: string;
  storageKey: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  sortOrder: number;
}

export type StoreChatUploadsResult =
  | { ok: true; files: PreparedChatAttachment[]; uploadedKeys: string[] }
  | { ok: false; status: ContentfulStatusCode; error: string };

let lastUuidMs = 0;
let lastUuidSeq = 0;

/**
 * Generates a lexicographically sortable RFC 9562 UUIDv7 so messages created
 * within the same millisecond break ties deterministically in chronological order.
 */
export function generateMessageId(): string {
  const nowMs = Date.now();
  if (nowMs > lastUuidMs) {
    lastUuidMs = nowMs;
    lastUuidSeq = 0;
  } else {
    lastUuidSeq = (lastUuidSeq + 1) & 0x0fff;
    if (lastUuidSeq === 0) {
      lastUuidMs += 1;
    }
  }

  const bytes = randomBytes(16);
  const ms = BigInt(lastUuidMs);
  bytes[0] = Number((ms >> 40n) & 0xffn);
  bytes[1] = Number((ms >> 32n) & 0xffn);
  bytes[2] = Number((ms >> 24n) & 0xffn);
  bytes[3] = Number((ms >> 16n) & 0xffn);
  bytes[4] = Number((ms >> 8n) & 0xffn);
  bytes[5] = Number(ms & 0xffn);
  bytes[6] = 0x70 | ((lastUuidSeq >> 8) & 0x0f);
  bytes[7] = lastUuidSeq & 0xff;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function parseLimit(raw: string | undefined): number {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return DEFAULT_LIMIT;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(MIN_LIMIT, parsed));
}

export function parseIsoTimestamp(raw: string | undefined): string | null {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return null;
  const match = ISO_TS_RE.exec(trimmed);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;

  const checkDate = new Date(Date.UTC(year, month - 1, day));
  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() + 1 !== month ||
    checkDate.getUTCDate() !== day
  ) {
    return null;
  }

  if (match[4] !== undefined) {
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = match[6] !== undefined ? Number(match[6]) : 0;
    if (hour > 23 || minute > 59 || second > 59) return null;
  }

  if (match[8] && match[8] !== 'Z') {
    const tzDigits = match[8].slice(1).replace(':', '');
    const tzHour = Number(tzDigits.slice(0, 2));
    const tzMin = Number(tzDigits.slice(2, 4));
    if (tzHour > 14 || tzMin > 59) return null;
  }

  if (!Number.isFinite(Date.parse(trimmed))) return null;
  return trimmed;
}

/**
 * Encodes a `(createdAt, id)` keyset cursor for `GET /api/chat/messages?before=...`.
 */
export function encodeChatCursor(createdAt: string, id: string): string {
  return Buffer.from(JSON.stringify({ createdAt, id }), 'utf8').toString('base64url');
}

/**
 * Parses either a composite keyset cursor (base64url JSON or `<iso>|<id>` or
 * ISO timestamp + `beforeId`) or a legacy timestamp-only ISO string.
 */
export function parseChatCursor(
  rawBefore: string | undefined,
  rawBeforeId?: string | undefined,
): ChatPaginationCursor | null {
  const trimmed = typeof rawBefore === 'string' ? rawBefore.trim() : '';
  if (!trimmed) return null;

  const trimmedId = typeof rawBeforeId === 'string' ? rawBeforeId.trim() : '';
  const directIso = parseIsoTimestamp(trimmed);
  if (directIso) {
    return { createdAt: directIso, id: trimmedId || null };
  }

  const pipeIdx = trimmed.indexOf('|');
  if (pipeIdx > 0) {
    const leftIso = parseIsoTimestamp(trimmed.slice(0, pipeIdx));
    const rightId = trimmed.slice(pipeIdx + 1).trim();
    if (leftIso && rightId) {
      return { createdAt: leftIso, id: rightId };
    }
    return null;
  }

  if (!/^[A-Za-z0-9_-]+$/.test(trimmed)) return null;
  try {
    const decoded = Buffer.from(trimmed, 'base64url').toString('utf8');
    const parsed = JSON.parse(decoded) as { createdAt?: unknown; id?: unknown };
    if (!parsed || typeof parsed !== 'object') return null;
    const createdAt = typeof parsed.createdAt === 'string' ? parseIsoTimestamp(parsed.createdAt) : null;
    const id = typeof parsed.id === 'string' ? parsed.id.trim() : '';
    if (!createdAt || !id) return null;
    return { createdAt, id };
  } catch {
    return null;
  }
}

export interface ValidatedChatUpload {
  buffer: Buffer;
  originalName: string;
  mimeType: string;
  ext: string;
  sizeBytes: number;
  sortOrder: number;
}

export type ValidateChatUploadsResult =
  | { ok: true; files: ValidatedChatUpload[] }
  | { ok: false; status: ContentfulStatusCode; error: string };

/**
 * Validates size budgets & media magic bytes for chat uploads without writing to object storage yet.
 */
export async function validateChatUploads(
  uploadedFiles: ReadonlyArray<UploadedFileLike>,
): Promise<ValidateChatUploadsResult> {
  let declaredTotalBytes = 0;
  for (const file of uploadedFiles) {
    if (typeof file.size === 'number') {
      if (file.size > MAX_UPLOAD_BYTES) {
        return { ok: false, status: 413, error: 'Размер файла не должен превышать 15 МБ' };
      }
      declaredTotalBytes += file.size;
      if (declaredTotalBytes > MAX_CHAT_TOTAL_UPLOAD_BYTES) {
        return { ok: false, status: 413, error: 'Общий размер вложений не должен превышать 20 МБ' };
      }
    }
  }

  const validated: ValidatedChatUpload[] = [];
  let totalAttachmentBytes = 0;

  for (let i = 0; i < uploadedFiles.length; i += 1) {
    const file = uploadedFiles[i];
    const remainingBudget = MAX_CHAT_TOTAL_UPLOAD_BYTES - totalAttachmentBytes;
    if (remainingBudget <= 0) {
      return { ok: false, status: 413, error: 'Общий размер вложений не должен превышать 20 МБ' };
    }
    const perFileCap = Math.min(MAX_UPLOAD_BYTES, remainingBudget);
    const read = await readFileBounded(file, perFileCap);
    if (read.tooLarge) {
      const hitTotalLimit = remainingBudget < MAX_UPLOAD_BYTES;
      return {
        ok: false,
        status: 413,
        error: hitTotalLimit
          ? 'Общий размер вложений не должен превышать 20 МБ'
          : 'Размер файла не должен превышать 15 МБ',
      };
    }
    const buffer = read.buffer;
    if (buffer.length === 0) {
      return { ok: false, status: 400, error: 'Файл пустой' };
    }
    totalAttachmentBytes += buffer.length;
    const detected = detectAllowedMedia(buffer);
    if (!detected) {
      return { ok: false, status: 400, error: 'Допускаются только файлы JPEG, PNG, WebP или PDF' };
    }
    validated.push({
      buffer,
      originalName: sanitizeUploadFilename(file.name, detected.ext, 'attachment'),
      mimeType: detected.mimeType,
      ext: detected.ext,
      sizeBytes: buffer.length,
      sortOrder: i,
    });
  }

  return { ok: true, files: validated };
}

export async function storeValidatedChatUploads({
  storage,
  validatedFiles,
  scopeSegment,
}: {
  storage: StorageProvider;
  validatedFiles: ReadonlyArray<ValidatedChatUpload>;
  scopeSegment: string;
}): Promise<StoreChatUploadsResult> {
  const preparedFiles: PreparedChatAttachment[] = [];
  const uploadedKeys: string[] = [];
  const safeSeg = scopeSegment.replace(/[^a-zA-Z0-9_-]/g, '_');

  try {
    for (const file of validatedFiles) {
      const attId = randomUUID();
      const storageKey = `chat/${safeSeg}/${attId}.${file.ext}`;
      await storage.put(storageKey, file.buffer, { contentType: file.mimeType });
      uploadedKeys.push(storageKey);
      preparedFiles.push({
        id: attId,
        storageKey,
        originalName: file.originalName,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
        sortOrder: file.sortOrder,
      });
    }
  } catch (err) {
    await deleteStorageKeys(storage, uploadedKeys);
    throw err;
  }

  return { ok: true, files: preparedFiles, uploadedKeys };
}

/**
 * Validates size budgets & media magic bytes for chat uploads and stores them in object storage,
 * rolling back any already-uploaded keys on failure.
 */
export async function validateAndStoreChatUploads({
  storage,
  uploadedFiles,
  teacherId,
  studentId,
  groupId,
}: {
  storage: StorageProvider;
  uploadedFiles: ReadonlyArray<UploadedFileLike>;
  teacherId?: string | null;
  studentId?: string | null;
  groupId?: string | null;
}): Promise<StoreChatUploadsResult> {
  const validated = await validateChatUploads(uploadedFiles);
  if (!validated.ok) return validated;
  const scopeSegment = groupId ? `group_${groupId}` : `${teacherId || 't'}_${studentId || 's'}`;
  return storeValidatedChatUploads({
    storage,
    validatedFiles: validated.files,
    scopeSegment,
  });
}
