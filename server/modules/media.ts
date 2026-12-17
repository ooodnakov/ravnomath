import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { flattenQuestions, type HomeworkLike } from '../../lib.ts';
import { sha256Hex } from '../shared/crypto.ts';
import { readJsonBody } from '../shared/http.ts';
import { rateLimit } from '../shared/rate-limit.ts';
import type { AppDeps, AppEnv, AppLogger, DbRow, JobQueue, SignDownloadUrlOptions, SqlClient, StorageProvider } from '../types.ts';
import { canAccessStudent, writeAuditLog } from './auth.ts';

export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_QUESTION = 10;
export const MAX_ATTACHMENTS_WHOLE_WORK = 20;
export const MAX_ATTACHMENTS_PER_SUBMISSION = 20;
export const DEFAULT_SIGNED_URL_TTL_SEC = 900;
export const MEDIA_STORAGE_CLEANUP_QUEUE = 'media_storage_cleanup';
const QR_TOKEN_TTL_MS = 15 * 60 * 1000;

export interface SignMediaUrlOptions extends SignDownloadUrlOptions {
  maxExpSec?: number;
}

export interface DetectedMedia {
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf';
  ext: 'jpg' | 'png' | 'webp' | 'pdf';
}

export interface MediaStorageLike extends Partial<StorageProvider> {
  signUrl?: (id: string) => string;
  verifySignedUrl?: (id: string, exp: unknown, sig: unknown) => boolean;
}

export interface FormattedAttachment<TAnnotation = unknown> {
  id: string;
  assignmentId: string | null;
  homeworkId: string | null;
  submissionId: string | null;
  questionId: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  pageOrder: number;
  url: string;
  createdAt: string | Date;
  annotations: TAnnotation[];
}

export interface UploadedFileLike {
  name?: string;
  size?: number;
  stream?: () => ReadableStream<Uint8Array>;
  arrayBuffer: () => Promise<ArrayBuffer>;
}

export interface SaveUploadedAttachmentInput {
  sql: SqlClient;
  storage: StorageProvider;
  file: unknown;
  assignmentId?: string | null;
  homeworkId?: string | null;
  questionId?: string;
  uploaderId: string;
  signOptions?: SignMediaUrlOptions;
}

export type SaveUploadedAttachmentResult =
  | { error: string; status: ContentfulStatusCode; attachment?: undefined }
  | { error?: undefined; attachment: FormattedAttachment; status: 201 };

/**
 * Detect allowed media format strictly from file magic bytes.
 * Only JPEG, PNG, WebP, and PDF are permitted.
 */
export function detectAllowedMedia(buffer: unknown): DetectedMedia | null {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return null;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: 'jpg' };
  }

  // PNG: 89 50 4E 47
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return { mimeType: 'image/png', ext: 'png' };
  }

  // WebP: RIFF....WEBP
  if (
    buffer.length >= 12 &&
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return { mimeType: 'image/webp', ext: 'webp' };
  }

  // PDF: %PDF-
  if (
    buffer.length >= 5 &&
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46 &&
    buffer[4] === 0x2d
  ) {
    return { mimeType: 'application/pdf', ext: 'pdf' };
  }

  return null;
}

function sanitizeOriginalName(rawName: unknown, ext: string): string {
  const base =
    typeof rawName === 'string'
      ? path
          .basename(rawName)
          .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, '')
          .trim()
      : '';
  if (!base) return `solution.${ext}`;
  return base.slice(0, 200);
}

function signMediaUrl(storage: MediaStorageLike, id: string, options?: SignMediaUrlOptions): string {
  if (typeof storage.signDownloadUrl === 'function') {
    const { maxExpSec, ...signOpts } = options ?? {};
    const url = storage.signDownloadUrl(id, signOpts);
    if (typeof maxExpSec === 'number') {
      const match = /[?&]exp=(\d+)/.exec(url);
      const signedExp = match ? Number(match[1]) : NaN;
      if (Number.isFinite(signedExp) && signedExp > maxExpSec) {
        const baseTtl = signOpts.expiresInSec ?? DEFAULT_SIGNED_URL_TTL_SEC;
        const clampedTtl = Math.max(0, baseTtl - (signedExp - maxExpSec));
        return storage.signDownloadUrl(id, { ...signOpts, expiresInSec: clampedTtl });
      }
    }
    return url;
  }
  if (typeof storage.signUrl === 'function') return storage.signUrl(id);
  return `/api/media/${encodeURIComponent(id)}/file`;
}

function getQrSignOptions(expiresAt: string | Date): SignMediaUrlOptions | null {
  const expiresAtMs = new Date(expiresAt).getTime();
  if (!Number.isFinite(expiresAtMs)) return null;
  const nowMs = Date.now();
  if (expiresAtMs <= nowMs) return null;
  const maxExpSec = Math.floor(expiresAtMs / 1000);
  const nowSec = Math.floor(nowMs / 1000);
  const expiresInSec = Math.min(DEFAULT_SIGNED_URL_TTL_SEC, Math.max(0, maxExpSec - nowSec));
  return { expiresInSec, maxExpSec };
}

export interface StorageCleanupDeps {
  storage: Pick<StorageProvider, 'delete'> | null | undefined;
  jobs?: Pick<JobQueue, 'enqueueJob'> | null | undefined;
  logger?: Pick<AppLogger, 'warn'> | null | undefined;
}

/**
 * Deletes a storage object and enqueues a retryable cleanup job if deletion fails.
 */
export async function deleteStorageKeyWithRetry(
  deps: StorageCleanupDeps,
  storageKey: string,
  meta: { attachmentId?: string | null; assignmentId?: string | null } = {},
): Promise<boolean> {
  if (!deps.storage || typeof deps.storage.delete !== 'function' || !storageKey) {
    return false;
  }
  try {
    await deps.storage.delete(storageKey);
    return true;
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    deps.logger?.warn?.('media_storage_delete_failed', {
      storageKey,
      ...meta,
      error: errorMsg,
    });
    if (deps.jobs && typeof deps.jobs.enqueueJob === 'function') {
      try {
        await deps.jobs.enqueueJob({
          queue: MEDIA_STORAGE_CLEANUP_QUEUE,
          payload: {
            storageKey,
            ...(meta.attachmentId ? { attachmentId: meta.attachmentId } : {}),
            ...(meta.assignmentId ? { assignmentId: meta.assignmentId } : {}),
          },
          runAt: new Date(Date.now() + 60_000).toISOString(),
          maxAttempts: 5,
        });
      } catch (enqueueErr) {
        deps.logger?.warn?.('media_storage_cleanup_enqueue_failed', {
          storageKey,
          ...meta,
          error: enqueueErr instanceof Error ? enqueueErr.message : String(enqueueErr),
        });
      }
    }
    return false;
  }
}

/**
 * Deletes unique storage keys with retry-job fallback on individual failures.
 */
export async function deleteStorageKeysWithRetry(
  deps: StorageCleanupDeps,
  rows: ReadonlyArray<string | { storage_key?: string | null } | null | undefined> | null | undefined,
  meta: { assignmentId?: string | null } = {},
): Promise<number> {
  if (!Array.isArray(rows) || rows.length === 0) return 0;
  const seen = new Set<string>();
  let deleted = 0;
  for (const row of rows) {
    const key = typeof row === 'string' ? row : row?.storage_key;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (await deleteStorageKeyWithRetry(deps, key, meta)) {
      deleted += 1;
    }
  }
  return deleted;
}

/**
 * Job handler for retrying failed storage deletions without ever touching still-referenced files.
 */
export function createMediaStorageCleanupHandler({
  sql,
  storage,
}: {
  sql: SqlClient;
  storage: Pick<StorageProvider, 'delete'>;
}): (payload: DbRow) => Promise<void> {
  return async (payload: DbRow) => {
    const storageKey = typeof payload?.storageKey === 'string' ? payload.storageKey.trim() : '';
    if (!storageKey) return;
    const stillReferenced = await sql<{ id: string }>`
      SELECT id FROM submission_attachments WHERE storage_key = ${storageKey} LIMIT 1
    `;
    if (stillReferenced.length > 0) return;
    await storage.delete(storageKey);
  };
}

export function verifyMediaSignature(storage: MediaStorageLike, id: string, exp: unknown, sig: unknown): boolean {
  if (typeof storage.verifyDownloadSignature === 'function') return storage.verifyDownloadSignature(id, exp, sig);
  if (typeof storage.verifySignedUrl === 'function') return storage.verifySignedUrl(id, exp, sig);
  return false;
}

export function formatAttachment<TAnnotation = unknown>(
  row: DbRow,
  storage: MediaStorageLike,
  annotations: TAnnotation[] = [],
  signOptions?: SignMediaUrlOptions,
): FormattedAttachment<TAnnotation> {
  return {
    id: row.id,
    assignmentId: row.assignment_id || null,
    homeworkId: row.homework_id || null,
    submissionId: row.submission_id || null,
    questionId: row.question_id || '',
    originalName: row.original_name || '',
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes),
    pageOrder: Number(row.page_order || 0),
    url: signMediaUrl(storage, row.id, signOptions),
    createdAt: row.created_at,
    annotations,
  };
}

function isUploadedFile(value: unknown): value is UploadedFileLike {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    typeof (value as UploadedFileLike).arrayBuffer === 'function'
  );
}

async function readFileBounded(
  file: UploadedFileLike,
  maxBytes: number,
): Promise<{ tooLarge: true; buffer?: undefined } | { tooLarge?: undefined; buffer: Buffer }> {
  if (typeof file.stream === 'function') {
    const reader = file.stream().getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { tooLarge: true };
      }
      chunks.push(Buffer.from(value));
    }
    return { buffer: Buffer.concat(chunks) };
  }
  const buffer = Buffer.from(await file.arrayBuffer());
  if (buffer.length > maxBytes) return { tooLarge: true };
  return { buffer };
}

export async function saveUploadedAttachment({
  sql,
  storage,
  file,
  assignmentId = null,
  homeworkId = null,
  questionId = '',
  uploaderId,
  signOptions,
}: SaveUploadedAttachmentInput): Promise<SaveUploadedAttachmentResult> {
  if (!assignmentId && !homeworkId) {
    return { error: 'Укажите assignmentId или homeworkId', status: 400 };
  }

  if (!isUploadedFile(file)) {
    return { error: 'Файл не передан', status: 400 };
  }

  if (typeof file.size === 'number' && file.size > MAX_UPLOAD_BYTES) {
    return { error: 'Размер файла не должен превышать 15 МБ', status: 413 };
  }

  const read = await readFileBounded(file, MAX_UPLOAD_BYTES);
  if (read.tooLarge) {
    return { error: 'Размер файла не должен превышать 15 МБ', status: 413 };
  }
  const buffer = read.buffer;
  if (buffer.length === 0) {
    return { error: 'Файл пустой', status: 400 };
  }
  if (buffer.length > MAX_UPLOAD_BYTES) {
    return { error: 'Размер файла не должен превышать 15 МБ', status: 413 };
  }

  const detected = detectAllowedMedia(buffer);
  if (!detected) {
    return { error: 'Допускаются только файлы JPEG, PNG, WebP или PDF', status: 400 };
  }

  const normalizedQuestionId = typeof questionId === 'string' ? questionId.trim() : '';

  const [countRows, totalRows] = assignmentId
    ? await Promise.all([
        sql<{ cnt: number | string; max_order: number | string }>`
          SELECT COUNT(*)::int AS cnt, COALESCE(MAX(page_order), -1)::int AS max_order
          FROM submission_attachments
          WHERE assignment_id = ${assignmentId}
            AND question_id = ${normalizedQuestionId}
            AND submission_id IS NULL
        `,
        sql<{ cnt: number | string }>`
          SELECT COUNT(*)::int AS cnt
          FROM submission_attachments
          WHERE assignment_id = ${assignmentId}
            AND submission_id IS NULL
        `,
      ])
    : await Promise.all([
        sql<{ cnt: number | string; max_order: number | string }>`
          SELECT COUNT(*)::int AS cnt, COALESCE(MAX(page_order), -1)::int AS max_order
          FROM submission_attachments
          WHERE homework_id = ${homeworkId}
            AND assignment_id IS NULL
            AND uploader_id = ${uploaderId}
            AND question_id = ${normalizedQuestionId}
            AND submission_id IS NULL
        `,
        sql<{ cnt: number | string }>`
          SELECT COUNT(*)::int AS cnt
          FROM submission_attachments
          WHERE homework_id = ${homeworkId}
            AND assignment_id IS NULL
            AND uploader_id = ${uploaderId}
            AND submission_id IS NULL
        `,
      ]);

  const count = Number(countRows[0]?.cnt || 0);
  const slotLimit = normalizedQuestionId ? MAX_ATTACHMENTS_PER_QUESTION : MAX_ATTACHMENTS_WHOLE_WORK;
  if (count >= slotLimit) {
    return {
      error: normalizedQuestionId
        ? `Можно прикрепить не более ${slotLimit} файлов к одному заданию`
        : `Можно прикрепить не более ${slotLimit} общих файлов к работе`,
      status: 400,
    };
  }

  const totalCount = Number(totalRows[0]?.cnt || 0);
  if (totalCount >= MAX_ATTACHMENTS_PER_SUBMISSION) {
    return {
      error: `Можно прикрепить не более ${MAX_ATTACHMENTS_PER_SUBMISSION} файлов к одной работе`,
      status: 400,
    };
  }

  const pageOrder = Number(countRows[0]?.max_order ?? -1) + 1;
  const id = randomUUID();
  const scopePrefix = assignmentId ? 'assignments' : 'homeworks';
  const safeScopeSeg = String(assignmentId || homeworkId).replace(/[^a-zA-Z0-9_-]/g, '_');
  const storageKey = `${scopePrefix}/${safeScopeSeg}/${id}.${detected.ext}`;
  const originalName = sanitizeOriginalName(file.name, detected.ext);

  await storage.put(storageKey, buffer, { contentType: detected.mimeType });

  let inserted: DbRow[];
  try {
    inserted = await sql`
      INSERT INTO submission_attachments (
        id, submission_id, assignment_id, homework_id, question_id, uploader_id,
        storage_key, original_name, mime_type, size_bytes, page_order
      )
      VALUES (
        ${id},
        NULL,
        ${assignmentId || null},
        ${assignmentId ? null : homeworkId || null},
        ${normalizedQuestionId},
        ${uploaderId},
        ${storageKey},
        ${originalName},
        ${detected.mimeType},
        ${buffer.length},
        ${pageOrder}
      )
      RETURNING *
    `;
  } catch (err) {
    await storage.delete(storageKey).catch(() => {});
    throw err;
  }

  return { attachment: formatAttachment(inserted[0], storage, [], signOptions), status: 201 };
}

export function registerMediaRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, storage, jobs, logger, auth } = deps;
  const { requireUser } = auth;

  const uploadLimiter = rateLimit({ windowMs: 5 * 60_000, max: 120 });
  const qrTokenLimiter = rateLimit({ windowMs: 5 * 60_000, max: 60 });
  const qrReadLimiter = rateLimit({ windowMs: 5 * 60_000, max: 180 });

  // POST /api/media/upload
  app.post('/api/media/upload', requireUser, uploadLimiter, async (c) => {
    const user = c.get('user');
    if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
    let formData: FormData;
    try {
      formData = await c.req.formData();
    } catch {
      return c.json({ error: 'Ожидается multipart/form-data' }, 400);
    }

    const file = formData.get('file');
    const rawAssignmentId = formData.get('assignmentId');
    const rawHomeworkId = formData.get('homeworkId');
    const rawQuestionId = formData.get('questionId');
    const assignmentId = typeof rawAssignmentId === 'string' ? rawAssignmentId.trim() : '';
    const homeworkId = typeof rawHomeworkId === 'string' ? rawHomeworkId.trim() : '';
    const questionId = typeof rawQuestionId === 'string' ? rawQuestionId.trim() : '';

    if ((!assignmentId && !homeworkId) || (assignmentId && homeworkId)) {
      return c.json({ error: 'Укажите assignmentId или homeworkId' }, 400);
    }
    if (questionId.length > 80) {
      return c.json({ error: 'Некорректный идентификатор задания' }, 400);
    }

    let homeworkData: HomeworkLike | null = null;
    if (assignmentId) {
      const assignmentRows = await sql`
        SELECT a.*, h.data AS homework_data, h.allow_attachments
        FROM assignments a
        JOIN homework h ON h.id = a.homework_id
        WHERE a.id = ${assignmentId}
          AND a.archived_at IS NULL
        LIMIT 1
      `;
      if (!assignmentRows.length) {
        return c.json({ error: 'Назначение не найдено' }, 404);
      }
      const assignment = assignmentRows[0];

      const allowed = await canAccessStudent(sql, user, assignment.student_id, {
        isAdminSecret: Boolean(c.get('isAdminSecret')),
      });
      if (!allowed) {
        return c.json({ error: 'Нет доступа к этому заданию' }, 403);
      }
      if (assignment.allow_attachments === false) {
        return c.json({ error: 'Вложения отключены для этой работы' }, 403);
      }
      homeworkData = assignment.homework_data;
    } else {
      const isStaff = Boolean(c.get('isAdminSecret')) || user.role === 'admin' || user.role === 'teacher';
      const hwRows = isStaff
        ? await sql`
            SELECT id, data, allow_attachments
            FROM homework
            WHERE id = ${homeworkId}
            LIMIT 1
          `
        : await sql`
            SELECT id, data, allow_attachments
            FROM homework
            WHERE id = ${homeworkId}
              AND is_public = true
              AND id NOT LIKE 'prac-%'
            LIMIT 1
          `;
      if (!hwRows.length) {
        return c.json({ error: 'Работа не найдена' }, 404);
      }
      if (hwRows[0].allow_attachments === false) {
        return c.json({ error: 'Вложения отключены для этой работы' }, 403);
      }
      homeworkData = hwRows[0].data;
    }

    if (questionId) {
      const questions = flattenQuestions(homeworkData);
      if (questions.length && !questions.some((q) => q.id === questionId)) {
        return c.json({ error: 'Задание не найдено в работе' }, 400);
      }
    }

    const result = await saveUploadedAttachment({
      sql,
      storage,
      file,
      assignmentId: assignmentId || null,
      homeworkId: assignmentId ? null : homeworkId,
      questionId,
      uploaderId: user.id,
    });
    if (result.error !== undefined) {
      return c.json({ error: result.error }, result.status);
    }

    await writeAuditLog(sql, {
      actorId: user.id,
      action: 'media.upload',
      entityType: 'submission_attachment',
      entityId: result.attachment.id,
      meta: {
        assignmentId: assignmentId || null,
        homeworkId: assignmentId ? null : homeworkId,
        questionId,
        mimeType: result.attachment.mimeType,
        sizeBytes: result.attachment.sizeBytes,
      },
    });

    return c.json({ attachment: result.attachment }, 201);
  });

  // GET /api/media/draft?assignmentId=... | ?homeworkId=...
  app.get('/api/media/draft', requireUser, async (c) => {
    const user = c.get('user');
    if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
    const assignmentId = (c.req.query('assignmentId') || '').trim();
    const homeworkId = (c.req.query('homeworkId') || '').trim();
    const questionId = (c.req.query('questionId') || '').trim();

    if ((!assignmentId && !homeworkId) || (assignmentId && homeworkId)) {
      return c.json({ error: 'Укажите assignmentId или homeworkId' }, 400);
    }

    let rows: DbRow[];
    if (assignmentId) {
      const assignmentRows = await sql`
        SELECT id, student_id FROM assignments WHERE id = ${assignmentId} AND archived_at IS NULL LIMIT 1
      `;
      if (!assignmentRows.length) {
        return c.json({ error: 'Назначение не найдено' }, 404);
      }

      const allowed = await canAccessStudent(sql, user, assignmentRows[0].student_id, {
        isAdminSecret: Boolean(c.get('isAdminSecret')),
      });
      if (!allowed) {
        return c.json({ error: 'Нет доступа к этому заданию' }, 403);
      }

      rows = questionId
        ? await sql`
            SELECT * FROM submission_attachments
            WHERE assignment_id = ${assignmentId}
              AND question_id = ${questionId}
              AND submission_id IS NULL
            ORDER BY page_order ASC, created_at ASC
          `
        : await sql`
            SELECT * FROM submission_attachments
            WHERE assignment_id = ${assignmentId}
              AND submission_id IS NULL
            ORDER BY question_id ASC, page_order ASC, created_at ASC
          `;
    } else {
      const isStaff = Boolean(c.get('isAdminSecret')) || user.role === 'admin' || user.role === 'teacher';
      const hwRows = isStaff
        ? await sql`
            SELECT id FROM homework WHERE id = ${homeworkId} LIMIT 1
          `
        : await sql`
            SELECT id FROM homework
            WHERE id = ${homeworkId}
              AND is_public = true
              AND id NOT LIKE 'prac-%'
            LIMIT 1
          `;
      if (!hwRows.length) {
        return c.json({ error: 'Работа не найдена' }, 404);
      }

      rows = questionId
        ? await sql`
            SELECT * FROM submission_attachments
            WHERE homework_id = ${homeworkId}
              AND assignment_id IS NULL
              AND uploader_id = ${user.id}
              AND question_id = ${questionId}
              AND submission_id IS NULL
            ORDER BY page_order ASC, created_at ASC
          `
        : await sql`
            SELECT * FROM submission_attachments
            WHERE homework_id = ${homeworkId}
              AND assignment_id IS NULL
              AND uploader_id = ${user.id}
              AND submission_id IS NULL
            ORDER BY question_id ASC, page_order ASC, created_at ASC
          `;
    }

    return c.json({
      attachments: rows.map((row) => formatAttachment(row, storage, [])),
    });
  });

  // GET /api/media/:id/file
  app.get('/api/media/:id/file', async (c) => {
    const id = (c.req.param('id') || '').trim();
    const exp = c.req.query('exp');
    const sig = c.req.query('sig');

    const hasValidSig = Boolean(exp && sig && verifyMediaSignature(storage, id, exp, sig));
    const user = c.get('user');
    const isAdminSecret = Boolean(c.get('isAdminSecret'));

    if (!hasValidSig && !user && !isAdminSecret) {
      return c.json({ error: 'Нет доступа к файлу' }, 403);
    }

    const rows = await sql`
      SELECT sa.*,
             a.student_id AS assignment_student_id,
             s.student_id AS submission_student_id
      FROM submission_attachments sa
      LEFT JOIN assignments a ON a.id = sa.assignment_id
      LEFT JOIN submissions s ON s.id = sa.submission_id
      WHERE sa.id = ${id}
      LIMIT 1
    `;
    if (!rows.length) {
      return c.json({ error: 'Файл не найден' }, 404);
    }
    const row = rows[0];

    if (!hasValidSig) {
      const ownerStudentId = row.submission_student_id || row.assignment_student_id || row.uploader_id;
      const isDirectUploader = Boolean(user && row.uploader_id && row.uploader_id === user.id);
      const canAccess =
        isDirectUploader || (await canAccessStudent(sql, user, ownerStudentId, { isAdminSecret }));
      if (!canAccess) {
        return c.json({ error: 'Нет доступа к файлу' }, 403);
      }
    }

    const fileObj = await storage.get(row.storage_key);
    if (!fileObj || !fileObj.buffer) {
      return c.json({ error: 'Файл не найден в хранилище' }, 404);
    }

    c.header('Content-Type', row.mime_type);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Content-Disposition', 'inline');
    if (row.mime_type === 'application/pdf') {
      c.header('Content-Security-Policy', "default-src 'none'; sandbox");
    }
    c.header('Cache-Control', 'private, max-age=300');
    return c.body(new Uint8Array(fileObj.buffer), 200);
  });

  // DELETE /api/media/:id
  app.delete('/api/media/:id', requireUser, async (c) => {
    const user = c.get('user');
    if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
    const id = (c.req.param('id') || '').trim();
    if (!id) {
      return c.json({ error: 'Файл не найден' }, 404);
    }

    const isAdmin = Boolean(c.get('isAdminSecret')) || user.role === 'admin';
    const deleted = isAdmin
      ? await sql<DbRow>`
          DELETE FROM submission_attachments
          WHERE id = ${id}
          RETURNING *
        `
      : await sql<DbRow>`
          DELETE FROM submission_attachments
          WHERE id = ${id}
            AND uploader_id = ${user.id}
            AND submission_id IS NULL
          RETURNING *
        `;
    if (!deleted.length) {
      const existing = await sql<{ id: string }>`
        SELECT id FROM submission_attachments WHERE id = ${id} LIMIT 1
      `;
      if (!existing.length) {
        return c.json({ error: 'Файл не найден' }, 404);
      }
      return c.json({ error: 'Нельзя удалить это вложение' }, 403);
    }
    const row = deleted[0];

    await deleteStorageKeyWithRetry({ storage, jobs, logger }, row.storage_key, {
      attachmentId: id,
    });

    await writeAuditLog(sql, {
      actorId: user.id,
      action: 'media.delete',
      entityType: 'submission_attachment',
      entityId: id,
    });

    return c.json({ ok: true });
  });

  // POST /api/media/qr-token
  app.post('/api/media/qr-token', requireUser, qrTokenLimiter, async (c) => {
    const user = c.get('user');
    if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
    const body = await readJsonBody(c);
    if (!body) {
      return c.json({ error: 'Некорректные данные' }, 400);
    }

    const assignmentId = typeof body.assignmentId === 'string' ? body.assignmentId.trim() : '';
    const homeworkId = typeof body.homeworkId === 'string' ? body.homeworkId.trim() : '';
    const questionId = typeof body.questionId === 'string' ? body.questionId.trim() : '';
    if ((!assignmentId && !homeworkId) || (assignmentId && homeworkId)) {
      return c.json({ error: 'Укажите assignmentId или homeworkId' }, 400);
    }
    if (questionId.length > 80) {
      return c.json({ error: 'Некорректный идентификатор задания' }, 400);
    }

    let targetStudentId = user.id;
    let homeworkData: HomeworkLike | null = null;

    if (assignmentId) {
      const assignmentRows = await sql`
        SELECT a.*, h.data AS homework_data, h.allow_attachments
        FROM assignments a
        JOIN homework h ON h.id = a.homework_id
        WHERE a.id = ${assignmentId}
          AND a.archived_at IS NULL
        LIMIT 1
      `;
      if (!assignmentRows.length) {
        return c.json({ error: 'Назначение не найдено' }, 404);
      }
      const assignment = assignmentRows[0];

      const isAdmin = Boolean(c.get('isAdminSecret')) || user.role === 'admin';
      if (!isAdmin && assignment.student_id !== user.id) {
        return c.json({ error: 'Нет доступа к этому заданию' }, 403);
      }
      if (assignment.allow_attachments === false) {
        return c.json({ error: 'Вложения отключены для этой работы' }, 403);
      }
      targetStudentId = assignment.student_id;
      homeworkData = assignment.homework_data;
    } else {
      const isStaff = Boolean(c.get('isAdminSecret')) || user.role === 'admin' || user.role === 'teacher';
      const hwRows = isStaff
        ? await sql`
            SELECT id, data, allow_attachments
            FROM homework
            WHERE id = ${homeworkId}
            LIMIT 1
          `
        : await sql`
            SELECT id, data, allow_attachments
            FROM homework
            WHERE id = ${homeworkId}
              AND is_public = true
              AND id NOT LIKE 'prac-%'
            LIMIT 1
          `;
      if (!hwRows.length) {
        return c.json({ error: 'Работа не найдена' }, 404);
      }
      if (hwRows[0].allow_attachments === false) {
        return c.json({ error: 'Вложения отключены для этой работы' }, 403);
      }
      homeworkData = hwRows[0].data;
    }

    if (questionId) {
      const questions = flattenQuestions(homeworkData);
      if (questions.length && !questions.some((q) => q.id === questionId)) {
        return c.json({ error: 'Задание не найдено в работе' }, 400);
      }
    }

    const token = randomBytes(24).toString('hex');
    const tokenHash = sha256Hex(token);
    const expiresAt = new Date(Date.now() + QR_TOKEN_TTL_MS).toISOString();

    await sql`
      INSERT INTO qr_upload_tokens (token_hash, assignment_id, homework_id, question_id, student_id, expires_at)
      VALUES (
        ${tokenHash},
        ${assignmentId || null},
        ${assignmentId ? null : homeworkId},
        ${questionId},
        ${targetStudentId},
        ${expiresAt}::timestamptz
      )
    `;

    return c.json(
      {
        token,
        expiresAt,
        uploadPath: `/upload/${token}`,
      },
      201,
    );
  });

  // GET /api/media/qr/:token (public with valid unexpired token)
  app.get('/api/media/qr/:token', qrReadLimiter, async (c) => {
    const token = (c.req.param('token') || '').trim();
    if (!token || token.length > 128) {
      return c.json({ error: 'Ссылка истекла или не найдена' }, 404);
    }

    const tokenHash = sha256Hex(token);
    const rows = await sql`
      SELECT t.*, a.title_override, h.id AS resolved_homework_id, h.title AS homework_title, h.data AS homework_data
      FROM qr_upload_tokens t
      LEFT JOIN assignments a ON a.id = t.assignment_id
      JOIN homework h ON h.id = COALESCE(t.homework_id, a.homework_id)
      WHERE t.token_hash = ${tokenHash}
        AND t.expires_at > now()
        AND (t.assignment_id IS NULL OR a.archived_at IS NULL)
      LIMIT 1
    `;
    if (!rows.length) {
      return c.json({ error: 'Ссылка истекла или не найдена' }, 404);
    }

    const tokenRow = rows[0];
    const signOptions = getQrSignOptions(tokenRow.expires_at);
    if (!signOptions) {
      return c.json({ error: 'Ссылка истекла или не найдена' }, 404);
    }
    const questions = flattenQuestions(tokenRow.homework_data);
    const matchedQuestion = tokenRow.question_id ? questions.find((q) => q.id === tokenRow.question_id) : null;

    const attRows = tokenRow.assignment_id
      ? await sql`
          SELECT * FROM submission_attachments
          WHERE assignment_id = ${tokenRow.assignment_id}
            AND question_id = ${tokenRow.question_id}
            AND submission_id IS NULL
          ORDER BY page_order ASC, created_at ASC
        `
      : await sql`
          SELECT * FROM submission_attachments
          WHERE homework_id = ${tokenRow.homework_id}
            AND assignment_id IS NULL
            AND uploader_id = ${tokenRow.student_id}
            AND question_id = ${tokenRow.question_id}
            AND submission_id IS NULL
          ORDER BY page_order ASC, created_at ASC
        `;

    return c.json({
      assignmentId: tokenRow.assignment_id || null,
      homeworkId: tokenRow.homework_id || tokenRow.resolved_homework_id || null,
      assignmentTitle: tokenRow.title_override || tokenRow.homework_title || '',
      questionId: tokenRow.question_id || '',
      questionNumber: matchedQuestion?.displayNumber || '',
      questionPrompt: matchedQuestion
        ? matchedQuestion.parentPrompt
          ? `${matchedQuestion.parentPrompt} — ${matchedQuestion.prompt}`
          : matchedQuestion.prompt
        : '',
      expiresAt: tokenRow.expires_at,
      attachments: attRows.map((row) => formatAttachment(row, storage, [], signOptions)),
    });
  });

  // POST /api/media/qr/:token/upload (public with valid unexpired token)
  app.post('/api/media/qr/:token/upload', uploadLimiter, async (c) => {
    const token = (c.req.param('token') || '').trim();
    if (!token || token.length > 128) {
      return c.json({ error: 'Ссылка истекла или не найдена' }, 404);
    }

    const tokenHash = sha256Hex(token);
    const rows = await sql`
      SELECT t.*
      FROM qr_upload_tokens t
      LEFT JOIN assignments a ON a.id = t.assignment_id
      WHERE t.token_hash = ${tokenHash}
        AND t.expires_at > now()
        AND (t.assignment_id IS NULL OR a.archived_at IS NULL)
      LIMIT 1
    `;
    if (!rows.length) {
      return c.json({ error: 'Ссылка истекла или не найдена' }, 404);
    }
    const tokenRow = rows[0];
    const signOptions = getQrSignOptions(tokenRow.expires_at);
    if (!signOptions) {
      return c.json({ error: 'Ссылка истекла или не найдена' }, 404);
    }

    let formData: FormData;
    try {
      formData = await c.req.formData();
    } catch {
      return c.json({ error: 'Ожидается multipart/form-data' }, 400);
    }

    const file = formData.get('file');
    const result = await saveUploadedAttachment({
      sql,
      storage,
      file,
      assignmentId: tokenRow.assignment_id || null,
      homeworkId: tokenRow.assignment_id ? null : tokenRow.homework_id || null,
      questionId: tokenRow.question_id || '',
      uploaderId: tokenRow.student_id,
      signOptions,
    });
    if (result.error !== undefined) {
      return c.json({ error: result.error }, result.status);
    }

    return c.json({ attachment: result.attachment }, 201);
  });
}
