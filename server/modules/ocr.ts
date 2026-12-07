import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import {
  flattenQuestions,
  sanitizeHomework,
  type FlattenedQuestion,
  type HomeworkData,
} from '../../lib.ts';
import { expressionsEquivalent } from '../../src/math/expression.ts';
import { safeEqualSecret } from '../shared/crypto.ts';
import { readJsonBody } from '../shared/http.ts';
import { rateLimit } from '../shared/rate-limit.ts';
import type {
  AppContext,
  AppDeps,
  AppEnv,
  DbRow,
  JobQueue,
  SqlClient,
  StorageProvider,
} from '../types.ts';
import { canAccessStudent } from './auth.ts';
import { formatAttachment } from './media.ts';

export const OCR_QUEUE = 'ocr_homework';
export const OCR_HEARTBEAT_KEY = 'ocr_worker_heartbeat';
export const OCR_WORKER_ONLINE_TTL_MS = 60_000;

export type OcrRunStatus = 'queued' | 'processing' | 'done' | 'failed';
export type OcrConfidence = 'high' | 'medium' | 'low';

export interface OcrRegion {
  attachmentId: string;
  pageIndex: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface OcrQuestionMatch {
  questionId: string;
  writtenLabel: string;
  solutionMd: string;
  extractedAnswer: string | null;
  confidence: OcrConfidence;
  autoCheck: boolean | null;
  issues: string;
  regions: OcrRegion[];
}

export interface OcrRawPage {
  attachmentId: string;
  pageIndex: number;
  text: string;
  durationMs?: number;
}

export interface FormattedOcrRun {
  id: string;
  submissionId: string;
  jobId: string | null;
  status: OcrRunStatus;
  model: string;
  workerId: string;
  matches: OcrQuestionMatch[];
  rawPages: OcrRawPage[];
  error: string | null;
  durationMs: number | null;
  createdAt: string | Date;
  startedAt: string | Date | null;
  completedAt: string | Date | null;
  updatedAt: string | Date;
}

export interface OcrWorkerHeartbeat {
  workerOnline: boolean;
  lastSeenAt: string | null;
  workerId: string;
  model: string;
  gpuFreeMb: number | null;
}

const PLAIN_MIXED_FRAC_RE = /^([+-])?\s*(\d+)\s+(\d+)\s*\/\s*(\d+)$/;
const LATEX_MIXED_FRAC_RE =
  /^([+-])?\s*(\d+)\s*\\(?:d|t)?frac\s*\{\s*(\d+)\s*\}\s*\{\s*(\d+)\s*\}$/;
const FRACTION_TEXT_RE = /^([+-])?\s*(\d+)\s*\/\s*([+-]?\d+)$/;
const LATEX_FRAC_RE =
  /^([+-])?\s*\\(?:d|t)?frac\s*\{\s*([+-]?\d[\d ]*)\s*\}\s*\{\s*([+-]?\d[\d ]*)\s*\}$/;

function stripMathWrappers(raw: string): string {
  let s = raw.trim();
  if (s.startsWith('$$') && s.endsWith('$$') && s.length >= 4) {
    s = s.slice(2, -2).trim();
  } else if (s.startsWith('$') && s.endsWith('$') && s.length >= 2) {
    s = s.slice(1, -1).trim();
  } else if (s.startsWith('\\(') && s.endsWith('\\)') && s.length >= 4) {
    s = s.slice(2, -2).trim();
  } else if (s.startsWith('\\[') && s.endsWith('\\]') && s.length >= 4) {
    s = s.slice(2, -2).trim();
  }
  s = s.replace(/^\\displaystyle\s*/, '').trim();
  s = s.replace(/[.;]+$/, '').trim();
  return s;
}

function stripNumericAnswerPrefix(raw: string): string {
  let s = stripMathWrappers(raw);
  s = s.replace(/^(?:ответ|answer)\s*[:=—–-]?\s*/i, '').trim();
  s = stripMathWrappers(s);
  s = s.replace(/^[a-zA-Zа-яА-ЯёЁ](?:_\{?\d+\}?)?\s*=\s*/, '').trim();
  return stripMathWrappers(s);
}

function normalizeNumericSpacingAndSigns(raw: string): string {
  return raw
    .replace(/[\u2212\u2013]/g, '-')
    .replace(/\\(?:[,;:! ]|quad|qquad)|[~]/g, ' ')
    .replace(/[\u00a0\u2000-\u200b\u202f\u205f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseFractionLike(raw: string): { numerator: number; denominator: number } | null {
  const s = normalizeNumericSpacingAndSigns(stripNumericAnswerPrefix(raw));
  if (!s) return null;

  const latexMixed = LATEX_MIXED_FRAC_RE.exec(s);
  if (latexMixed) {
    const sign = latexMixed[1] === '-' ? -1 : 1;
    const whole = Number(latexMixed[2]);
    const num = Number(latexMixed[3]);
    const den = Number(latexMixed[4]);
    const totalNum = sign * (whole * den + num);
    if (Number.isSafeInteger(totalNum) && Number.isSafeInteger(den) && den > 0) {
      return { numerator: totalNum, denominator: den };
    }
    return null;
  }

  const plainMixed = PLAIN_MIXED_FRAC_RE.exec(s);
  if (plainMixed) {
    const sign = plainMixed[1] === '-' ? -1 : 1;
    const whole = Number(plainMixed[2]);
    const num = Number(plainMixed[3]);
    const den = Number(plainMixed[4]);
    const totalNum = sign * (whole * den + num);
    if (Number.isSafeInteger(totalNum) && Number.isSafeInteger(den) && den > 0) {
      return { numerator: totalNum, denominator: den };
    }
    return null;
  }

  const tex = LATEX_FRAC_RE.exec(s);
  if (tex) {
    const sign = tex[1] === '-' ? -1 : 1;
    const num = sign * Number(tex[2].replace(/\s+/g, ''));
    const den = Number(tex[3].replace(/\s+/g, ''));
    if (Number.isSafeInteger(num) && Number.isSafeInteger(den) && den !== 0) {
      return { numerator: num, denominator: den };
    }
    return null;
  }

  const plain = FRACTION_TEXT_RE.exec(s);
  if (plain) {
    const sign = plain[1] === '-' ? -1 : 1;
    const num = sign * Number(plain[2]);
    const den = Number(plain[3]);
    if (Number.isSafeInteger(num) && Number.isSafeInteger(den) && den !== 0) {
      return { numerator: num, denominator: den };
    }
    return null;
  }
  return null;
}

function parseNumberLike(raw: string): number | null {
  const s = normalizeNumericSpacingAndSigns(stripNumericAnswerPrefix(raw));
  if (!s) return null;
  const frac = parseFractionLike(s);
  if (frac) {
    const n = frac.numerator / frac.denominator;
    return Number.isFinite(n) ? n : null;
  }
  const cleaned = s.replace(/,/g, '.').replace(/\s+/g, '');
  if (!cleaned) return null;
  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(cleaned)) {
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * Evaluates a worker-extracted answer string against the authoritative server-side
 * question key. Returns `true`, `false`, or `null` when non-auto-gradable or unparseable.
 */
export function evaluateExtractedAnswer(
  q: FlattenedQuestion,
  extractedAnswer: string | null | undefined,
): boolean | null {
  if (typeof extractedAnswer !== 'string' || !extractedAnswer.trim()) return null;
  if (q.type === 'open') return null;

  if (q.type === 'number') {
    if (typeof q.answer !== 'number' || !Number.isFinite(q.answer)) return null;
    const parsed = parseNumberLike(extractedAnswer);
    if (parsed === null) return null;
    return Math.abs(parsed - q.answer) <= 1e-8;
  }

  if (q.type === 'fraction') {
    if (typeof q.answer !== 'string') return null;
    const expected = parseFractionLike(q.answer);
    const actual = parseFractionLike(extractedAnswer);
    if (!expected || !actual) return null;
    return (
      BigInt(actual.numerator) * BigInt(expected.denominator) ===
      BigInt(expected.numerator) * BigInt(actual.denominator)
    );
  }

  if (q.type === 'expression') {
    const expected = typeof q.answer === 'string' ? q.answer : q.correct;
    if (typeof expected !== 'string' || !expected.trim()) return null;
    const cleaned = stripMathWrappers(extractedAnswer);
    if (!cleaned || cleaned.length > 500) return null;
    if (expressionsEquivalent(cleaned, expected)) return true;
    const canon = (s: string) =>
      stripMathWrappers(s)
        .replace(/\\cdot/g, '*')
        .replace(/\^\{([^{}]+)\}/g, '^$1')
        .replace(/\s+/g, '');
    return canon(cleaned) === canon(expected);
  }

  if (q.type === 'choice') {
    if (typeof q.answer !== 'string') return null;
    const rawTrim = extractedAnswer.trim();
    if (rawTrim === q.answer) return true;
    const normExtracted = stripMathWrappers(rawTrim).replace(/\s+/g, '');
    const normAnswer = stripMathWrappers(q.answer).replace(/\s+/g, '');
    return normExtracted === normAnswer;
  }

  return null;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function normalizeConfidence(value: unknown): OcrConfidence {
  if (value === 'high' || value === 'medium' || value === 'low') return value;
  return 'medium';
}

function parseSingleRegion(
  raw: unknown,
  validAttachmentIds: ReadonlySet<string>,
  fallbackAttachmentId?: string,
): OcrRegion | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const attId =
    typeof rec.attachmentId === 'string' && rec.attachmentId.trim()
      ? rec.attachmentId.trim()
      : fallbackAttachmentId || '';
  if (!attId || !validAttachmentIds.has(attId)) return null;

  const pageIndex =
    typeof rec.pageIndex === 'number' && Number.isInteger(rec.pageIndex) && rec.pageIndex >= 0
      ? Math.min(rec.pageIndex, 200)
      : 0;

  if (Array.isArray(rec.bbox_2d) && rec.bbox_2d.length === 4) {
    const nums = rec.bbox_2d.map((v) => Number(v));
    if (nums.every((n) => Number.isFinite(n))) {
      const scale = nums.some((n) => n > 1.001) ? 1000 : 1;
      const x1 = clamp01(Math.min(nums[0], nums[2]) / scale);
      const y1 = clamp01(Math.min(nums[1], nums[3]) / scale);
      const x2 = clamp01(Math.max(nums[0], nums[2]) / scale);
      const y2 = clamp01(Math.max(nums[1], nums[3]) / scale);
      const w = round4(x2 - x1);
      const h = round4(y2 - y1);
      if (w >= 0.005 && h >= 0.005) {
        return { attachmentId: attId, pageIndex, x: round4(x1), y: round4(y1), w, h };
      }
    }
    return null;
  }

  const x = Number(rec.x);
  const y = Number(rec.y);
  const w = Number(rec.w);
  const h = Number(rec.h);
  if (![x, y, w, h].every((n) => Number.isFinite(n))) return null;
  const cx = clamp01(x);
  const cy = clamp01(y);
  const cw = clamp01(Math.min(w, 1 - cx));
  const ch = clamp01(Math.min(h, 1 - cy));
  if (cw < 0.005 || ch < 0.005) return null;
  return {
    attachmentId: attId,
    pageIndex,
    x: round4(cx),
    y: round4(cy),
    w: round4(cw),
    h: round4(ch),
  };
}

export function sanitizeOcrMatches(
  rawMatches: unknown,
  questions: ReadonlyArray<FlattenedQuestion>,
  validAttachmentIds: ReadonlySet<string>,
): OcrQuestionMatch[] {
  if (!Array.isArray(rawMatches)) return [];
  const questionById = new Map(questions.map((q) => [q.id, q]));
  const merged = new Map<string, OcrQuestionMatch>();

  for (const item of rawMatches.slice(0, 400)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const qid = typeof rec.questionId === 'string' ? rec.questionId.trim() : '';
    const q = questionById.get(qid);
    if (!q) continue;

    const writtenLabel =
      typeof rec.writtenLabel === 'string' ? rec.writtenLabel.trim().slice(0, 64) : '';
    const solutionMd =
      typeof rec.solutionMd === 'string' ? rec.solutionMd.trim().slice(0, 12000) : '';
    const extractedAnswer =
      typeof rec.extractedAnswer === 'string' && rec.extractedAnswer.trim()
        ? rec.extractedAnswer.trim().slice(0, 500)
        : null;
    const confidence = normalizeConfidence(rec.confidence);
    const issues = typeof rec.issues === 'string' ? rec.issues.trim().slice(0, 500) : '';

    const regions: OcrRegion[] = [];
    const fallbackAttId =
      typeof rec.attachmentId === 'string' ? rec.attachmentId.trim() : undefined;
    if (Array.isArray(rec.regions)) {
      for (const r of rec.regions.slice(0, 12)) {
        const parsed = parseSingleRegion(r, validAttachmentIds, fallbackAttId);
        if (parsed) regions.push(parsed);
      }
    } else if (rec.bbox_2d !== undefined || rec.x !== undefined) {
      const parsed = parseSingleRegion(rec, validAttachmentIds, fallbackAttId);
      if (parsed) regions.push(parsed);
    }

    const existing = merged.get(qid);
    if (!existing) {
      merged.set(qid, {
        questionId: qid,
        writtenLabel,
        solutionMd,
        extractedAnswer,
        confidence,
        autoCheck: evaluateExtractedAnswer(q, extractedAnswer),
        issues,
        regions,
      });
    } else {
      if (!existing.writtenLabel && writtenLabel) existing.writtenLabel = writtenLabel;
      if (solutionMd) {
        existing.solutionMd = existing.solutionMd
          ? `${existing.solutionMd}\n\n${solutionMd}`
          : solutionMd;
      }
      if (extractedAnswer) {
        existing.extractedAnswer = extractedAnswer;
        existing.autoCheck = evaluateExtractedAnswer(q, extractedAnswer);
      }
      if (issues) {
        existing.issues = existing.issues ? `${existing.issues}; ${issues}` : issues;
      }
      if (confidence === 'low' || (confidence === 'medium' && existing.confidence === 'high')) {
        existing.confidence = confidence;
      }
      for (const r of regions) {
        if (existing.regions.length < 12) existing.regions.push(r);
      }
    }
  }

  return [...merged.values()];
}

function sanitizeRawPages(
  rawPages: unknown,
  validAttachmentIds: ReadonlySet<string>,
): OcrRawPage[] {
  if (!Array.isArray(rawPages)) return [];
  const out: OcrRawPage[] = [];
  for (const item of rawPages.slice(0, 80)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const attId = typeof rec.attachmentId === 'string' ? rec.attachmentId.trim() : '';
    if (!attId || !validAttachmentIds.has(attId)) continue;
    const pageIndex =
      typeof rec.pageIndex === 'number' && Number.isInteger(rec.pageIndex) && rec.pageIndex >= 0
        ? Math.min(rec.pageIndex, 200)
        : 0;
    const text = typeof rec.text === 'string' ? rec.text.slice(0, 20000) : '';
    const durationMs =
      typeof rec.durationMs === 'number' && Number.isFinite(rec.durationMs) && rec.durationMs >= 0
        ? Math.round(rec.durationMs)
        : undefined;
    out.push({
      attachmentId: attId,
      pageIndex,
      text,
      ...(durationMs !== undefined ? { durationMs } : {}),
    });
  }
  return out;
}

export function formatOcrRun(row: DbRow): FormattedOcrRun {
  return {
    id: row.id,
    submissionId: row.submission_id,
    jobId: row.job_id || null,
    status: row.status as OcrRunStatus,
    model: row.model || '',
    workerId: row.worker_id || '',
    matches: Array.isArray(row.matches) ? (row.matches as OcrQuestionMatch[]) : [],
    rawPages: Array.isArray(row.raw_pages) ? (row.raw_pages as OcrRawPage[]) : [],
    error: row.error || null,
    durationMs: row.duration_ms !== null && row.duration_ms !== undefined ? Number(row.duration_ms) : null,
    createdAt: row.created_at,
    startedAt: row.started_at || null,
    completedAt: row.completed_at || null,
    updatedAt: row.updated_at,
  };
}

export async function loadLatestSubmissionOcr(
  sql: SqlClient,
  submissionId: string,
): Promise<FormattedOcrRun | null> {
  const rows = await sql`
    SELECT * FROM submission_ocr_runs
    WHERE submission_id = ${submissionId}
    ORDER BY created_at DESC
    LIMIT 1
  `;
  return rows.length ? formatOcrRun(rows[0]) : null;
}

export async function loadOcrWorkerHeartbeat(sql: SqlClient): Promise<OcrWorkerHeartbeat> {
  const rows = await sql<{ value_json: DbRow }>`
    SELECT value_json FROM app_settings
    WHERE key = ${OCR_HEARTBEAT_KEY}
    LIMIT 1
  `;
  const val = rows[0]?.value_json;
  const lastSeenAt = typeof val?.seenAt === 'string' ? val.seenAt : null;
  const lastMs = lastSeenAt ? Date.parse(lastSeenAt) : Number.NaN;
  const workerOnline =
    Number.isFinite(lastMs) && Date.now() - lastMs <= OCR_WORKER_ONLINE_TTL_MS;
  return {
    workerOnline,
    lastSeenAt,
    workerId: typeof val?.workerId === 'string' ? val.workerId : '',
    model: typeof val?.model === 'string' ? val.model : '',
    gpuFreeMb:
      typeof val?.gpuFreeMb === 'number' && Number.isFinite(val.gpuFreeMb)
        ? Math.round(val.gpuFreeMb)
        : null,
  };
}

async function recordWorkerHeartbeat(
  sql: SqlClient,
  info: { workerId?: unknown; model?: unknown; gpuFreeMb?: unknown },
): Promise<void> {
  const workerId =
    typeof info.workerId === 'string' ? info.workerId.trim().slice(0, 80) : '';
  const model = typeof info.model === 'string' ? info.model.trim().slice(0, 120) : '';
  const gpuFreeMb =
    typeof info.gpuFreeMb === 'number' && Number.isFinite(info.gpuFreeMb)
      ? Math.max(0, Math.round(info.gpuFreeMb))
      : null;
  const payload = {
    seenAt: new Date().toISOString(),
    workerId,
    model,
    gpuFreeMb,
  };
  await sql`
    INSERT INTO app_settings (key, value_json, updated_at)
    VALUES (${OCR_HEARTBEAT_KEY}, ${JSON.stringify(payload)}::jsonb, now())
    ON CONFLICT (key) DO UPDATE
      SET value_json = EXCLUDED.value_json,
          updated_at = now()
  `;
}

export async function enqueueSubmissionOcr({
  sql,
  jobs,
  submissionId,
  force = false,
}: {
  sql: SqlClient;
  jobs: JobQueue;
  submissionId: string;
  force?: boolean;
}): Promise<FormattedOcrRun | null> {
  const attCountRows = await sql<{ cnt: number | string }>`
    SELECT COUNT(*)::int AS cnt
    FROM submission_attachments
    WHERE submission_id = ${submissionId}
  `;
  if (Number(attCountRows[0]?.cnt || 0) === 0) {
    return null;
  }

  if (!force) {
    const activeRows = await sql`
      SELECT * FROM submission_ocr_runs
      WHERE submission_id = ${submissionId}
        AND status IN ('queued', 'processing')
      ORDER BY created_at DESC
      LIMIT 1
    `;
    if (activeRows.length) {
      return formatOcrRun(activeRows[0]);
    }
  }

  const ocrRunId = randomUUID();
  const job = await jobs.enqueueJob({
    queue: OCR_QUEUE,
    payload: { submissionId, ocrRunId },
    maxAttempts: 3,
  });

  const inserted = await sql`
    INSERT INTO submission_ocr_runs (id, submission_id, job_id, status)
    VALUES (${ocrRunId}, ${submissionId}, ${job.id}, 'queued')
    RETURNING *
  `;
  return formatOcrRun(inserted[0]);
}

function extractBearerToken(c: AppContext): string {
  const authHeader = c.req.header('authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  return match ? match[1].trim() : '';
}

function buildAbsoluteDownloadUrl(
  c: AppContext,
  appUrl: string | undefined,
  relativePath: string,
): string {
  if (/^https?:\/\//i.test(relativePath)) return relativePath;
  const base = (appUrl || '').trim().replace(/\/+$/, '');
  if (base) return `${base}${relativePath}`;
  try {
    const origin = new URL(c.req.url).origin;
    return `${origin}${relativePath}`;
  } catch {
    return relativePath;
  }
}

export function registerOcrRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, storage, jobs, auth, ocrWorkerSecret, appUrl } = deps;
  const { requireRole } = auth;
  const workerLimiter = rateLimit({ windowMs: 60_000, max: 300 });

  function authorizeWorker(c: AppContext): Response | null {
    if (!ocrWorkerSecret || ocrWorkerSecret.length < 32) {
      return c.json({ error: 'OCR-воркер не настроен на сервере' }, 503);
    }
    const token = extractBearerToken(c);
    if (!safeEqualSecret(token, ocrWorkerSecret)) {
      return c.json({ error: 'Требуется корректный ключ OCR-воркера' }, 401);
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // Pull-worker endpoints (protected by OCR_WORKER_SECRET)
  // ---------------------------------------------------------------------------
  app.post('/api/worker/ocr/claim', workerLimiter, async (c) => {
    const authError = authorizeWorker(c);
    if (authError) return authError;

    const body = (await readJsonBody(c)) || {};
    await recordWorkerHeartbeat(sql, {
      workerId: body.workerId,
      model: body.model,
      gpuFreeMb: body.gpuFreeMb,
    });

    const job = await jobs.claimNextJob(OCR_QUEUE);
    if (!job) {
      return c.json({ job: null });
    }

    const submissionId =
      typeof job.payload?.submissionId === 'string' ? job.payload.submissionId.trim() : '';
    const ocrRunId =
      typeof job.payload?.ocrRunId === 'string' ? job.payload.ocrRunId.trim() : '';

    if (!submissionId) {
      await jobs.failJob(job.id, 'Missing submissionId in OCR job payload');
      return c.json({ job: null });
    }

    const subRows = await sql`
      SELECT s.id, s.homework_id, s.assignment_id, s.attempt_no,
             h.title AS homework_title, h.data AS homework_data,
             a.title_override
      FROM submissions s
      JOIN homework h ON h.id = s.homework_id
      LEFT JOIN assignments a ON a.id = s.assignment_id
      WHERE s.id = ${submissionId}
      LIMIT 1
    `;
    if (!subRows.length) {
      await jobs.completeJob(job.id);
      return c.json({ job: null });
    }
    const sub = subRows[0];

    const attRows = await sql`
      SELECT * FROM submission_attachments
      WHERE submission_id = ${submissionId}
      ORDER BY question_id ASC, page_order ASC, created_at ASC
    `;
    if (!attRows.length) {
      if (ocrRunId) {
        await sql`
          UPDATE submission_ocr_runs
          SET status = 'failed', error = 'Нет вложений для распознавания', updated_at = now()
          WHERE id = ${ocrRunId}
        `;
      }
      await jobs.completeJob(job.id);
      return c.json({ job: null });
    }

    const workerId =
      typeof body.workerId === 'string' ? body.workerId.trim().slice(0, 80) : '';
    const model = typeof body.model === 'string' ? body.model.trim().slice(0, 120) : '';

    let resolvedRunId = ocrRunId;
    if (resolvedRunId) {
      const updated = await sql<{ id: string }>`
        UPDATE submission_ocr_runs
        SET status = 'processing',
            worker_id = ${workerId},
            model = ${model},
            started_at = COALESCE(started_at, now()),
            error = NULL,
            updated_at = now()
        WHERE id = ${resolvedRunId}
        RETURNING id
      `;
      if (!updated.length) resolvedRunId = '';
    }
    if (!resolvedRunId) {
      resolvedRunId = randomUUID();
      await sql`
        INSERT INTO submission_ocr_runs (id, submission_id, job_id, status, worker_id, model, started_at)
        VALUES (${resolvedRunId}, ${submissionId}, ${job.id}, 'processing', ${workerId}, ${model}, now())
      `;
    }

    // Strictly sanitize homework: NEVER leak answer keys, rubric, or modelAnswer to external worker.
    const sanitized = sanitizeHomework(sub.homework_data as HomeworkData, { includeAnswers: false });
    const questions = flattenQuestions(sanitized).map((q) => ({
      id: q.id,
      displayNumber: q.displayNumber,
      number: q.number || '',
      type: q.type,
      prompt: q.prompt,
      ...(q.options ? { options: q.options } : {}),
      ...(q.parentPrompt ? { parentPrompt: q.parentPrompt } : {}),
      ...(q.parentNumber ? { parentNumber: q.parentNumber } : {}),
    }));

    const attachments = attRows.map((att) => {
      const formatted = formatAttachment(att, storage as StorageProvider, []);
      return {
        id: formatted.id,
        questionId: formatted.questionId,
        originalName: formatted.originalName,
        mimeType: formatted.mimeType,
        sizeBytes: formatted.sizeBytes,
        pageOrder: formatted.pageOrder,
        url: formatted.url,
        downloadUrl: buildAbsoluteDownloadUrl(c, appUrl, formatted.url),
      };
    });

    return c.json({
      job: {
        id: job.id,
        ocrRunId: resolvedRunId,
        submissionId,
        homeworkTitle: sub.title_override || sub.homework_title || '',
        attempt: Number(job.attempts || 1),
        maxAttempts: Number(job.max_attempts || 3),
        questions,
        attachments,
      },
    });
  });

  app.post('/api/worker/ocr/:jobId/heartbeat', workerLimiter, async (c) => {
    const authError = authorizeWorker(c);
    if (authError) return authError;

    const jobId = c.req.param('jobId');
    const body = (await readJsonBody(c)) || {};
    await recordWorkerHeartbeat(sql, {
      workerId: body.workerId,
      model: body.model,
      gpuFreeMb: body.gpuFreeMb,
    });
    const extended = await jobs.extendJobLock(jobId);
    if (!extended) {
      return c.json({ error: 'Задача не найдена или уже не выполняется' }, 404);
    }
    return c.json({ ok: true });
  });

  app.post('/api/worker/ocr/:jobId/complete', workerLimiter, async (c) => {
    const authError = authorizeWorker(c);
    if (authError) return authError;

    const jobId = c.req.param('jobId');
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректное тело запроса' }, 400);

    await recordWorkerHeartbeat(sql, {
      workerId: body.workerId,
      model: body.model,
      gpuFreeMb: body.gpuFreeMb,
    });

    const jobRows = await sql`
      SELECT * FROM jobs WHERE id = ${jobId} AND queue = ${OCR_QUEUE} LIMIT 1
    `;
    if (!jobRows.length) return c.json({ error: 'Задача не найдена' }, 404);
    const job = jobRows[0];

    const submissionId =
      typeof job.payload?.submissionId === 'string' ? job.payload.submissionId.trim() : '';
    const ocrRunId =
      typeof job.payload?.ocrRunId === 'string' ? job.payload.ocrRunId.trim() : '';

    const subRows = await sql`
      SELECT s.id, h.data AS homework_data
      FROM submissions s
      JOIN homework h ON h.id = s.homework_id
      WHERE s.id = ${submissionId}
      LIMIT 1
    `;
    if (!subRows.length) {
      await jobs.completeJob(jobId);
      return c.json({ error: 'Работа не найдена' }, 404);
    }

    const attRows = await sql<{ id: string }>`
      SELECT id FROM submission_attachments WHERE submission_id = ${submissionId}
    `;
    const validAttIds = new Set(attRows.map((a) => a.id));
    const questions = flattenQuestions(subRows[0].homework_data as HomeworkData);

    const matches = sanitizeOcrMatches(body.matches, questions, validAttIds);
    const rawPages = sanitizeRawPages(body.rawPages, validAttIds);
    const model = typeof body.model === 'string' ? body.model.trim().slice(0, 120) : '';
    const workerId =
      typeof body.workerId === 'string' ? body.workerId.trim().slice(0, 80) : '';
    const durationMs =
      typeof body.durationMs === 'number' && Number.isFinite(body.durationMs) && body.durationMs >= 0
        ? Math.round(body.durationMs)
        : null;

    let savedRun: DbRow | null = null;
    if (ocrRunId) {
      const updated = await sql`
        UPDATE submission_ocr_runs
        SET status = 'done',
            model = CASE WHEN ${model} <> '' THEN ${model} ELSE model END,
            worker_id = CASE WHEN ${workerId} <> '' THEN ${workerId} ELSE worker_id END,
            matches = ${JSON.stringify(matches)}::jsonb,
            raw_pages = ${JSON.stringify(rawPages)}::jsonb,
            duration_ms = ${durationMs},
            error = NULL,
            completed_at = now(),
            updated_at = now()
        WHERE id = ${ocrRunId}
        RETURNING *
      `;
      savedRun = updated[0] || null;
    }
    if (!savedRun) {
      const id = ocrRunId || randomUUID();
      const inserted = await sql`
        INSERT INTO submission_ocr_runs (
          id, submission_id, job_id, status, model, worker_id, matches, raw_pages, duration_ms, completed_at
        )
        VALUES (
          ${id}, ${submissionId}, ${jobId}, 'done', ${model}, ${workerId},
          ${JSON.stringify(matches)}::jsonb, ${JSON.stringify(rawPages)}::jsonb, ${durationMs}, now()
        )
        RETURNING *
      `;
      savedRun = inserted[0];
    }

    await jobs.completeJob(jobId);

    return c.json({
      ok: true,
      ocrRunId: savedRun.id,
      matchedCount: matches.length,
    });
  });

  app.post('/api/worker/ocr/:jobId/fail', workerLimiter, async (c) => {
    const authError = authorizeWorker(c);
    if (authError) return authError;

    const jobId = c.req.param('jobId');
    const body = (await readJsonBody(c)) || {};
    const errorMsg =
      typeof body.error === 'string' && body.error.trim()
        ? body.error.trim().slice(0, 2000)
        : 'OCR worker error';
    const retryDelaySec =
      typeof body.retryDelaySec === 'number' && Number.isFinite(body.retryDelaySec)
        ? Math.max(5, Math.min(3600, Math.round(body.retryDelaySec)))
        : null;

    const jobRows = await sql`
      SELECT * FROM jobs WHERE id = ${jobId} AND queue = ${OCR_QUEUE} LIMIT 1
    `;
    if (!jobRows.length) return c.json({ error: 'Задача не найдена' }, 404);
    const job = jobRows[0];

    const updatedJob = await jobs.failJob(jobId, errorMsg, { retryDelaySec });
    const ocrRunId =
      typeof job.payload?.ocrRunId === 'string' ? job.payload.ocrRunId.trim() : '';
    const nextRunStatus: OcrRunStatus = updatedJob?.status === 'pending' ? 'queued' : 'failed';

    if (ocrRunId) {
      await sql`
        UPDATE submission_ocr_runs
        SET status = ${nextRunStatus},
            error = ${errorMsg},
            updated_at = now()
        WHERE id = ${ocrRunId}
      `;
    }

    return c.json({ ok: true, status: nextRunStatus });
  });

  // ---------------------------------------------------------------------------
  // Teacher endpoints
  // ---------------------------------------------------------------------------
  app.get('/api/teacher/ocr/status', requireRole('teacher', 'admin'), async (c) => {
    const [heartbeat, counts] = await Promise.all([
      loadOcrWorkerHeartbeat(sql),
      sql<{ status: string; cnt: number | string }>`
        SELECT status, COUNT(*)::int AS cnt
        FROM submission_ocr_runs
        WHERE status IN ('queued', 'processing')
        GROUP BY status
      `,
    ]);
    let queuedCount = 0;
    let processingCount = 0;
    for (const row of counts) {
      if (row.status === 'queued') queuedCount = Number(row.cnt || 0);
      if (row.status === 'processing') processingCount = Number(row.cnt || 0);
    }
    return c.json({
      configured: Boolean(ocrWorkerSecret && ocrWorkerSecret.length >= 32),
      ...heartbeat,
      queuedCount,
      processingCount,
    });
  });

  app.post('/api/teacher/submissions/:id/ocr/rerun', requireRole('teacher', 'admin'), async (c) => {
    const user = c.get('user');
    const isAdminSecret = Boolean(c.get('isAdminSecret'));
    const submissionId = c.req.param('id');

    const subRows = await sql`
      SELECT id, student_id FROM submissions WHERE id = ${submissionId} LIMIT 1
    `;
    if (!subRows.length) return c.json({ error: 'Работа не найдена' }, 404);
    const allowed =
      isAdminSecret ||
      user?.role === 'admin' ||
      (user && subRows[0].student_id
        ? await canAccessStudent(sql, user, subRows[0].student_id, { isAdminSecret })
        : false);
    if (!allowed) return c.json({ error: 'Нет доступа к этой работе' }, 403);

    const ocr = await enqueueSubmissionOcr({ sql, jobs, submissionId, force: true });
    if (!ocr) {
      return c.json({ error: 'К этой работе не прикреплены файлы для распознавания' }, 400);
    }
    return c.json({ ok: true, ocr }, 202);
  });
}
