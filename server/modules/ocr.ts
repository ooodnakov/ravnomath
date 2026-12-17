import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import {
  flattenQuestions,
  resolveSubmissionHomework,
  sanitizeHomework,
  type FlattenedQuestion,
} from '../../lib.ts';
import { expressionsEquivalent } from '../../src/math/expression.ts';
import { safeEqualSecret } from '../shared/crypto.ts';
import { readJsonBody, runInTx } from '../shared/http.ts';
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
export const OCR_WORKERS_KEY = 'ocr_workers_registry';
export const OCR_WORKER_ONLINE_TTL_MS = 60_000;
const OCR_WORKER_PRUNE_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export type OcrRunStatus = 'queued' | 'processing' | 'done' | 'failed';
export type OcrConfidence = 'high' | 'medium' | 'low';
export type OcrWorkerReportedState = 'idle' | 'processing' | 'gpu_busy';
export type OcrWorkerDisplayState = OcrWorkerReportedState | 'offline';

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

export interface OcrWorkerRegistryEntry {
  workerId: string;
  seenAt: string;
  model: string;
  state: OcrWorkerReportedState;
  gpuFreeMb: number | null;
  gpuTotalMb: number | null;
  currentJobId: string | null;
  currentSubmissionId: string | null;
  currentHomeworkTitle: string | null;
}

export interface OcrWorkerStats {
  doneCount: number;
  failedCount: number;
  activeCount: number;
  pagesProcessed: number;
  avgDurationMs: number | null;
  avgPageMs: number | null;
  lastCompletedAt: string | null;
}

export interface OcrWorkerSnapshot {
  workerId: string;
  online: boolean;
  state: OcrWorkerDisplayState;
  lastSeenAt: string | null;
  model: string;
  gpuFreeMb: number | null;
  gpuTotalMb: number | null;
  currentSubmissionId: string | null;
  currentHomeworkTitle: string | null;
  stats: OcrWorkerStats;
}

export interface OcrStatusSummary {
  totalRuns: number;
  doneRuns: number;
  failedRuns: number;
  queuedRuns: number;
  processingRuns: number;
  runsLast24h: number;
  runsLast7d: number;
  totalPages: number;
  totalMatches: number;
  avgDurationMs: number | null;
  avgPageMs: number | null;
  successRate: number | null;
}

export interface OcrRecentRun {
  id: string;
  submissionId: string;
  homeworkTitle: string;
  studentName: string;
  status: OcrRunStatus;
  workerId: string;
  model: string;
  pagesCount: number;
  matchesCount: number;
  durationMs: number | null;
  error: string | null;
  createdAt: string;
  completedAt: string | null;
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

function normalizeReportedState(value: unknown): OcrWorkerReportedState {
  if (value === 'processing' || value === 'gpu_busy' || value === 'idle') return value;
  return 'idle';
}

function parseRegistryEntry(key: string, raw: unknown): OcrWorkerRegistryEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const seenAt = typeof rec.seenAt === 'string' && rec.seenAt.trim() ? rec.seenAt.trim() : '';
  if (!seenAt) return null;
  const workerId =
    typeof rec.workerId === 'string' && rec.workerId.trim()
      ? rec.workerId.trim().slice(0, 80)
      : key.trim().slice(0, 80) || 'worker';
  return {
    workerId,
    seenAt,
    model: typeof rec.model === 'string' ? rec.model.trim().slice(0, 120) : '',
    state: normalizeReportedState(rec.state),
    gpuFreeMb:
      typeof rec.gpuFreeMb === 'number' && Number.isFinite(rec.gpuFreeMb)
        ? Math.max(0, Math.round(rec.gpuFreeMb))
        : null,
    gpuTotalMb:
      typeof rec.gpuTotalMb === 'number' && Number.isFinite(rec.gpuTotalMb)
        ? Math.max(0, Math.round(rec.gpuTotalMb))
        : null,
    currentJobId:
      typeof rec.currentJobId === 'string' && rec.currentJobId.trim()
        ? rec.currentJobId.trim().slice(0, 80)
        : null,
    currentSubmissionId:
      typeof rec.currentSubmissionId === 'string' && rec.currentSubmissionId.trim()
        ? rec.currentSubmissionId.trim().slice(0, 80)
        : null,
    currentHomeworkTitle:
      typeof rec.currentHomeworkTitle === 'string' && rec.currentHomeworkTitle.trim()
        ? rec.currentHomeworkTitle.trim().slice(0, 200)
        : null,
  };
}

export async function loadOcrWorkersRegistry(sql: SqlClient): Promise<OcrWorkerRegistryEntry[]> {
  const rows = await sql<{ key: string; value_json: DbRow }>`
    SELECT key, value_json FROM app_settings
    WHERE key IN (${OCR_WORKERS_KEY}, ${OCR_HEARTBEAT_KEY})
  `;
  const byId = new Map<string, OcrWorkerRegistryEntry>();
  const nowMs = Date.now();

  for (const row of rows) {
    if (row.key === OCR_WORKERS_KEY && row.value_json && typeof row.value_json === 'object') {
      for (const [k, v] of Object.entries(row.value_json)) {
        const entry = parseRegistryEntry(k, v);
        if (!entry) continue;
        const seenMs = Date.parse(entry.seenAt);
        if (Number.isFinite(seenMs) && nowMs - seenMs > OCR_WORKER_PRUNE_AGE_MS) continue;
        byId.set(entry.workerId, entry);
      }
    }
  }

  // Backward-compatible fallback if only legacy single-worker heartbeat exists
  for (const row of rows) {
    if (row.key === OCR_HEARTBEAT_KEY && row.value_json && typeof row.value_json === 'object') {
      const legacy = parseRegistryEntry('worker', row.value_json);
      if (legacy && !byId.has(legacy.workerId)) {
        byId.set(legacy.workerId, legacy);
      }
    }
  }

  return [...byId.values()].sort((a, b) => Date.parse(b.seenAt) - Date.parse(a.seenAt));
}

export async function loadOcrWorkerHeartbeat(sql: SqlClient): Promise<OcrWorkerHeartbeat> {
  const entries = await loadOcrWorkersRegistry(sql);
  if (!entries.length) {
    return {
      workerOnline: false,
      lastSeenAt: null,
      workerId: '',
      model: '',
      gpuFreeMb: null,
    };
  }
  const nowMs = Date.now();
  const isOnline = (e: OcrWorkerRegistryEntry) => {
    const ms = Date.parse(e.seenAt);
    return Number.isFinite(ms) && nowMs - ms <= OCR_WORKER_ONLINE_TTL_MS;
  };
  const onlineEntries = entries.filter(isOnline);
  const best = onlineEntries[0] || entries[0];
  return {
    workerOnline: onlineEntries.length > 0,
    lastSeenAt: best.seenAt,
    workerId: best.workerId,
    model: best.model,
    gpuFreeMb: best.gpuFreeMb,
  };
}

async function recordWorkerHeartbeat(
  sql: SqlClient,
  info: {
    workerId?: unknown;
    model?: unknown;
    gpuFreeMb?: unknown;
    gpuTotalMb?: unknown;
    state?: OcrWorkerReportedState;
    currentJobId?: string | null;
    currentSubmissionId?: string | null;
    currentHomeworkTitle?: string | null;
  },
): Promise<void> {
  const rawWorkerId = typeof info.workerId === 'string' ? info.workerId.trim().slice(0, 80) : '';
  const workerId = rawWorkerId || 'worker';
  const model = typeof info.model === 'string' ? info.model.trim().slice(0, 120) : '';
  const gpuFreeMb =
    typeof info.gpuFreeMb === 'number' && Number.isFinite(info.gpuFreeMb)
      ? Math.max(0, Math.round(info.gpuFreeMb))
      : null;
  const gpuTotalMb =
    typeof info.gpuTotalMb === 'number' && Number.isFinite(info.gpuTotalMb)
      ? Math.max(0, Math.round(info.gpuTotalMb))
      : null;
  const state = normalizeReportedState(info.state);
  const seenAt = new Date().toISOString();
  const entry: OcrWorkerRegistryEntry = {
    workerId,
    seenAt,
    model,
    state,
    gpuFreeMb,
    gpuTotalMb,
    currentJobId: info.currentJobId ?? null,
    currentSubmissionId: info.currentSubmissionId ?? null,
    currentHomeworkTitle: info.currentHomeworkTitle ? info.currentHomeworkTitle.slice(0, 200) : null,
  };

  // Race-free multi-worker JSONB merge: each worker updates only its own key.
  await sql`
    INSERT INTO app_settings (key, value_json, updated_at)
    VALUES (${OCR_WORKERS_KEY}, ${JSON.stringify({ [workerId]: entry })}::jsonb, now())
    ON CONFLICT (key) DO UPDATE
      SET value_json = COALESCE(app_settings.value_json, '{}'::jsonb) || EXCLUDED.value_json,
          updated_at = now()
  `;

  // Keep legacy single-worker key updated for older readers
  const legacyPayload = {
    seenAt,
    workerId,
    model,
    gpuFreeMb,
  };
  await sql`
    INSERT INTO app_settings (key, value_json, updated_at)
    VALUES (${OCR_HEARTBEAT_KEY}, ${JSON.stringify(legacyPayload)}::jsonb, now())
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
  return runInTx(sql, async (txSql) => {
    // Lock the submission row to serialize concurrent OCR enqueue/rerun calls
    const subRows = await txSql<{ id: string }>`
      SELECT id
      FROM submissions
      WHERE id = ${submissionId}
      FOR UPDATE
    `;
    if (!subRows.length) {
      return null;
    }

    const attCountRows = await txSql<{ cnt: number | string }>`
      SELECT COUNT(*)::int AS cnt
      FROM submission_attachments
      WHERE submission_id = ${submissionId}
    `;
    if (Number(attCountRows[0]?.cnt || 0) === 0) {
      return null;
    }

    if (force) {
      const supersededRuns = await txSql<{ id: string; job_id: string | null }>`
        SELECT id, job_id
        FROM submission_ocr_runs
        WHERE submission_id = ${submissionId}
          AND status IN ('queued', 'processing')
      `;
      if (supersededRuns.length) {
        const runIds = supersededRuns.map((r) => r.id);
        const jobIds = supersededRuns
          .map((r) => r.job_id)
          .filter((jid): jid is string => typeof jid === 'string' && jid.length > 0);
        await txSql`
          UPDATE submission_ocr_runs
          SET status = 'failed',
              claim_token = NULL,
              error = COALESCE(error, 'Отменено повторным запуском OCR'),
              updated_at = now()
          WHERE id = ANY(${runIds}::text[])
        `;
        if (jobIds.length) {
          await txSql`
            UPDATE jobs
            SET status = 'failed',
                locked_at = NULL,
                claim_token = NULL,
                last_error = COALESCE(last_error, 'Superseded by OCR rerun')
            WHERE id = ANY(${jobIds}::text[])
              AND status IN ('pending', 'running')
          `;
        }
      }
    } else {
      const activeRows = await txSql`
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
      sql: txSql,
    });

    const inserted = await txSql`
      INSERT INTO submission_ocr_runs (id, submission_id, job_id, status, attempt)
      VALUES (${ocrRunId}, ${submissionId}, ${job.id}, 'queued', 1)
      RETURNING *
    `;
    return formatOcrRun(inserted[0]);
  });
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
  const workerLimiter = rateLimit({ windowMs: 60_000, max: 600 });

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
  app.post('/api/worker/ocr/ping', workerLimiter, async (c) => {
    const authError = authorizeWorker(c);
    if (authError) return authError;

    const body = (await readJsonBody(c)) || {};
    await recordWorkerHeartbeat(sql, {
      workerId: body.workerId,
      model: body.model,
      gpuFreeMb: body.gpuFreeMb,
      gpuTotalMb: body.gpuTotalMb,
      state: normalizeReportedState(body.state),
    });
    return c.json({ ok: true });
  });

  app.post('/api/worker/ocr/claim', workerLimiter, async (c) => {
    const authError = authorizeWorker(c);
    if (authError) return authError;

    const body = (await readJsonBody(c)) || {};
    const job = await jobs.claimNextJob(OCR_QUEUE);
    if (!job) {
      await recordWorkerHeartbeat(sql, {
        workerId: body.workerId,
        model: body.model,
        gpuFreeMb: body.gpuFreeMb,
        gpuTotalMb: body.gpuTotalMb,
        state: 'idle',
      });
      return c.json({ job: null });
    }

    const submissionId =
      typeof job.payload?.submissionId === 'string' ? job.payload.submissionId.trim() : '';
    const ocrRunId =
      typeof job.payload?.ocrRunId === 'string' ? job.payload.ocrRunId.trim() : '';

    if (!submissionId) {
      await jobs.failJob(job.id, 'Missing submissionId in OCR job payload', {
        claimToken: job.claim_token ?? null,
        attempt: Number(job.attempts || 1),
      });
      return c.json({ job: null });
    }

    const subRows = await sql`
      SELECT s.id, s.homework_id, s.assignment_id, s.attempt_no, s.homework_snapshot,
             COALESCE(NULLIF(s.homework_snapshot->>'title', ''), h.title) AS homework_title,
             COALESCE(s.homework_snapshot, h.data) AS homework_data,
             a.title_override
      FROM submissions s
      JOIN homework h ON h.id = s.homework_id
      LEFT JOIN assignments a ON a.id = s.assignment_id
      WHERE s.id = ${submissionId}
      LIMIT 1
    `;
    if (!subRows.length) {
      await jobs.completeJob(job.id, {
        claimToken: job.claim_token ?? null,
        attempt: Number(job.attempts || 1),
      });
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
          SET status = 'failed', claim_token = NULL, error = 'Нет вложений для распознавания', updated_at = now()
          WHERE id = ${ocrRunId} AND job_id = ${job.id}
        `;
      }
      await jobs.completeJob(job.id, {
        claimToken: job.claim_token ?? null,
        attempt: Number(job.attempts || 1),
      });
      return c.json({ job: null });
    }

    const workerId =
      typeof body.workerId === 'string' ? body.workerId.trim().slice(0, 80) : '';
    const model = typeof body.model === 'string' ? body.model.trim().slice(0, 120) : '';
    const jobAttempt = Number(job.attempts || 1);
    const claimToken = typeof job.claim_token === 'string' ? job.claim_token : null;

    let resolvedRunId = ocrRunId;
    if (resolvedRunId) {
      const updated = await sql<{ id: string }>`
        UPDATE submission_ocr_runs
        SET status = 'processing',
            worker_id = ${workerId},
            model = ${model},
            attempt = ${jobAttempt},
            claim_token = ${claimToken},
            started_at = COALESCE(started_at, now()),
            error = NULL,
            updated_at = now()
        WHERE id = ${resolvedRunId}
          AND job_id = ${job.id}
          AND status IN ('queued', 'processing')
        RETURNING id
      `;
      if (!updated.length) resolvedRunId = '';
    }
    if (!resolvedRunId) {
      resolvedRunId = randomUUID();
      await sql`
        INSERT INTO submission_ocr_runs (id, submission_id, job_id, status, worker_id, model, attempt, claim_token, started_at)
        VALUES (${resolvedRunId}, ${submissionId}, ${job.id}, 'processing', ${workerId}, ${model}, ${jobAttempt}, ${claimToken}, now())
      `;
    }

    // Strictly sanitize homework: NEVER leak answer keys, rubric, or modelAnswer to external worker.
    const effectiveHomework = resolveSubmissionHomework(sub.homework_snapshot, sub.homework_data, sub.homework_title);
    const sanitized = sanitizeHomework(effectiveHomework, { includeAnswers: false });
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

    const homeworkTitle = String(sub.title_override || sub.homework_title || '').trim();
    await recordWorkerHeartbeat(sql, {
      workerId: body.workerId,
      model: body.model,
      gpuFreeMb: body.gpuFreeMb,
      gpuTotalMb: body.gpuTotalMb,
      state: 'processing',
      currentJobId: job.id,
      currentSubmissionId: submissionId,
      currentHomeworkTitle: homeworkTitle,
    });

    return c.json({
      job: {
        id: job.id,
        ocrRunId: resolvedRunId,
        submissionId,
        homeworkTitle,
        attempt: jobAttempt,
        maxAttempts: Number(job.max_attempts || 3),
        claimToken: claimToken || '',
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
    const claimTokenHeader = c.req.header('x-claim-token');
    const claimToken =
      body.claimToken !== undefined
        ? typeof body.claimToken === 'string'
          ? body.claimToken.trim()
          : ''
        : claimTokenHeader !== undefined
          ? claimTokenHeader.trim()
          : undefined;
    const attempt =
      body.attempt !== undefined
        ? typeof body.attempt === 'number' && Number.isInteger(body.attempt)
          ? body.attempt
          : -1
        : undefined;

    const extended = await jobs.extendJobLock(jobId, {
      ...(claimToken !== undefined ? { claimToken } : {}),
      ...(attempt !== undefined ? { attempt } : {}),
    });
    let currentSubmissionId: string | null =
      typeof body.submissionId === 'string' && body.submissionId.trim()
        ? body.submissionId.trim()
        : null;
    let currentHomeworkTitle: string | null =
      typeof body.homeworkTitle === 'string' && body.homeworkTitle.trim()
        ? body.homeworkTitle.trim()
        : null;
    if (!currentSubmissionId) {
      const runRows = await sql<{ submission_id: string; homework_title: string | null }>`
        SELECT r.submission_id, COALESCE(a.title_override, NULLIF(s.homework_snapshot->>'title', ''), h.title) AS homework_title
        FROM submission_ocr_runs r
        JOIN submissions s ON s.id = r.submission_id
        JOIN homework h ON h.id = s.homework_id
        LEFT JOIN assignments a ON a.id = s.assignment_id
        WHERE r.job_id = ${jobId}
        ORDER BY r.created_at DESC
        LIMIT 1
      `;
      if (runRows.length) {
        currentSubmissionId = runRows[0].submission_id;
        currentHomeworkTitle = runRows[0].homework_title || currentHomeworkTitle;
      }
    }
    if (extended) {
      await recordWorkerHeartbeat(sql, {
        workerId: body.workerId,
        model: body.model,
        gpuFreeMb: body.gpuFreeMb,
        gpuTotalMb: body.gpuTotalMb,
        state: 'processing',
        currentJobId: jobId,
        currentSubmissionId,
        currentHomeworkTitle,
      });
      return c.json({ ok: true });
    }
    const existing = await sql<{ id: string }>`SELECT id FROM jobs WHERE id = ${jobId} AND queue = ${OCR_QUEUE} LIMIT 1`;
    if (existing.length) {
      return c.json({ error: 'Устаревшая попытка OCR или задача уже завершена' }, 409);
    }
    return c.json({ error: 'Задача не найдена или уже не выполняется' }, 404);
  });

  app.post('/api/worker/ocr/:jobId/complete', workerLimiter, async (c) => {
    const authError = authorizeWorker(c);
    if (authError) return authError;

    const jobId = c.req.param('jobId');
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректное тело запроса' }, 400);

    const claimTokenHeader = c.req.header('x-claim-token');
    const claimToken =
      body.claimToken !== undefined
        ? typeof body.claimToken === 'string'
          ? body.claimToken.trim()
          : ''
        : claimTokenHeader !== undefined
          ? claimTokenHeader.trim()
          : undefined;
    const attempt =
      body.attempt !== undefined
        ? typeof body.attempt === 'number' && Number.isInteger(body.attempt)
          ? body.attempt
          : -1
        : undefined;

    const model = typeof body.model === 'string' ? body.model.trim().slice(0, 120) : '';
    const workerId =
      typeof body.workerId === 'string' ? body.workerId.trim().slice(0, 80) : '';
    const durationMs =
      typeof body.durationMs === 'number' && Number.isFinite(body.durationMs) && body.durationMs >= 0
        ? Math.round(body.durationMs)
        : null;

    type CompleteTxResult =
      | { status: 404 | 409; error: string }
      | { status: 200; ocrRunId: string; matchedCount: number };

    const txResult = await runInTx<CompleteTxResult>(sql, async (txSql) => {
      const jobRows = await txSql`
        SELECT * FROM jobs WHERE id = ${jobId} AND queue = ${OCR_QUEUE} FOR UPDATE
      `;
      if (!jobRows.length) return { status: 404, error: 'Задача не найдена' };
      const job = jobRows[0];

      if (job.status !== 'running') {
        return { status: 409, error: 'Задача уже завершена или передана другой попытке' };
      }
      if (claimToken !== undefined && (!claimToken || claimToken !== job.claim_token)) {
        return { status: 409, error: 'Устаревший токен попытки OCR' };
      }
      const jobAttempt = Number(job.attempts || 1);
      if (attempt !== undefined && attempt !== jobAttempt) {
        return { status: 409, error: 'Устаревший номер попытки OCR' };
      }

      const submissionId =
        typeof job.payload?.submissionId === 'string' ? job.payload.submissionId.trim() : '';
      const ocrRunId =
        typeof job.payload?.ocrRunId === 'string' ? job.payload.ocrRunId.trim() : '';

      if (ocrRunId) {
        const runRows = await txSql`
          SELECT * FROM submission_ocr_runs WHERE id = ${ocrRunId} FOR UPDATE
        `;
        if (runRows.length) {
          const run = runRows[0];
          if (run.job_id !== jobId || run.status !== 'processing') {
            return { status: 409, error: 'Устаревший запуск OCR не может перезаписать результат' };
          }
          if (run.claim_token && job.claim_token && run.claim_token !== job.claim_token) {
            return { status: 409, error: 'Устаревший токен запуска OCR' };
          }
          if (Number(run.attempt || 1) !== jobAttempt) {
            return { status: 409, error: 'Устаревшая попытка запуска OCR' };
          }
          if (workerId && run.worker_id && workerId !== run.worker_id) {
            return { status: 409, error: 'Запуск OCR принадлежит другому воркеру' };
          }
          const newerRuns = await txSql`
            SELECT 1 FROM submission_ocr_runs
            WHERE submission_id = ${submissionId}
              AND id <> ${ocrRunId}
              AND created_at > ${run.created_at}::timestamptz
            LIMIT 1
          `;
          if (newerRuns.length) {
            return { status: 409, error: 'Появился более новый запуск OCR для этой работы' };
          }
        }
      }

      const subRows = await txSql`
        SELECT s.id, s.homework_snapshot, h.data AS homework_data, h.title AS homework_title
        FROM submissions s
        JOIN homework h ON h.id = s.homework_id
        WHERE s.id = ${submissionId}
        LIMIT 1
      `;
      if (!subRows.length) {
        await jobs.completeJob(jobId, {
          claimToken: job.claim_token ?? null,
          attempt: jobAttempt,
          sql: txSql,
        });
        return { status: 404, error: 'Работа не найдена' };
      }

      const attRows = await txSql<{ id: string }>`
        SELECT id FROM submission_attachments WHERE submission_id = ${submissionId}
      `;
      const validAttIds = new Set(attRows.map((a) => a.id));
      const effectiveHomework = resolveSubmissionHomework(
        subRows[0].homework_snapshot,
        subRows[0].homework_data,
        subRows[0].homework_title,
      );
      const questions = flattenQuestions(effectiveHomework);

      const matches = sanitizeOcrMatches(body.matches, questions, validAttIds);
      const rawPages = sanitizeRawPages(body.rawPages, validAttIds);

      let savedRun: DbRow | null = null;
      if (ocrRunId) {
        const hasJobClaimToken = typeof job.claim_token === 'string' && job.claim_token.length > 0;
        const jobClaimTokenVal = hasJobClaimToken ? String(job.claim_token) : '';
        const updated = await txSql`
          UPDATE submission_ocr_runs
          SET status = 'done',
              model = CASE WHEN ${model} <> '' THEN ${model} ELSE model END,
              worker_id = CASE WHEN ${workerId} <> '' THEN ${workerId} ELSE worker_id END,
              matches = ${JSON.stringify(matches)}::jsonb,
              raw_pages = ${JSON.stringify(rawPages)}::jsonb,
              duration_ms = ${durationMs},
              claim_token = NULL,
              error = NULL,
              completed_at = now(),
              updated_at = now()
          WHERE id = ${ocrRunId}
            AND job_id = ${jobId}
            AND status = 'processing'
            AND attempt = ${jobAttempt}
            AND (${!hasJobClaimToken} OR claim_token = ${jobClaimTokenVal})
          RETURNING *
        `;
        savedRun = updated[0] || null;
        if (!savedRun) {
          return { status: 409, error: 'Устаревшая попытка распознавания не может перезаписать результат' };
        }
      } else {
        const id = randomUUID();
        const inserted = await txSql`
          INSERT INTO submission_ocr_runs (
            id, submission_id, job_id, status, model, worker_id, attempt, matches, raw_pages, duration_ms, completed_at
          )
          VALUES (
            ${id}, ${submissionId}, ${jobId}, 'done', ${model}, ${workerId}, ${jobAttempt},
            ${JSON.stringify(matches)}::jsonb, ${JSON.stringify(rawPages)}::jsonb, ${durationMs}, now()
          )
          RETURNING *
        `;
        savedRun = inserted[0];
      }

      const completed = await jobs.completeJob(jobId, {
        claimToken: job.claim_token ?? null,
        attempt: jobAttempt,
        sql: txSql,
      });
      if (!completed) {
        return { status: 409, error: 'Задача уже завершена или передана другой попытке' };
      }

      return {
        status: 200,
        ocrRunId: String(savedRun.id),
        matchedCount: matches.length,
      };
    });

    if (txResult.status !== 200) {
      return c.json({ error: txResult.error }, txResult.status);
    }

    await recordWorkerHeartbeat(sql, {
      workerId: body.workerId,
      model: body.model,
      gpuFreeMb: body.gpuFreeMb,
      gpuTotalMb: body.gpuTotalMb,
      state: 'idle',
    });

    return c.json({
      ok: true,
      ocrRunId: txResult.ocrRunId,
      matchedCount: txResult.matchedCount,
    });
  });

  app.post('/api/worker/ocr/:jobId/fail', workerLimiter, async (c) => {
    const authError = authorizeWorker(c);
    if (authError) return authError;

    const jobId = c.req.param('jobId');
    const body = (await readJsonBody(c)) || {};
    const claimTokenHeader = c.req.header('x-claim-token');
    const claimToken =
      body.claimToken !== undefined
        ? typeof body.claimToken === 'string'
          ? body.claimToken.trim()
          : ''
        : claimTokenHeader !== undefined
          ? claimTokenHeader.trim()
          : undefined;
    const attempt =
      body.attempt !== undefined
        ? typeof body.attempt === 'number' && Number.isInteger(body.attempt)
          ? body.attempt
          : -1
        : undefined;
    const workerId =
      typeof body.workerId === 'string' ? body.workerId.trim().slice(0, 80) : '';
    const errorMsg =
      typeof body.error === 'string' && body.error.trim()
        ? body.error.trim().slice(0, 2000)
        : 'OCR worker error';
    const retryDelaySec =
      typeof body.retryDelaySec === 'number' && Number.isFinite(body.retryDelaySec)
        ? Math.max(5, Math.min(3600, Math.round(body.retryDelaySec)))
        : null;

    type FailTxResult =
      | { status: 404 | 409; error: string }
      | { status: 200; runStatus: OcrRunStatus };

    const txResult = await runInTx<FailTxResult>(sql, async (txSql) => {
      const jobRows = await txSql`
        SELECT * FROM jobs WHERE id = ${jobId} AND queue = ${OCR_QUEUE} FOR UPDATE
      `;
      if (!jobRows.length) return { status: 404, error: 'Задача не найдена' };
      const job = jobRows[0];

      if (job.status !== 'running') {
        return { status: 409, error: 'Задача уже завершена или передана другой попытке' };
      }
      if (claimToken !== undefined && (!claimToken || claimToken !== job.claim_token)) {
        return { status: 409, error: 'Устаревший токен попытки OCR' };
      }
      const jobAttempt = Number(job.attempts || 1);
      if (attempt !== undefined && attempt !== jobAttempt) {
        return { status: 409, error: 'Устаревший номер попытки OCR' };
      }

      const submissionId =
        typeof job.payload?.submissionId === 'string' ? job.payload.submissionId.trim() : '';
      const ocrRunId =
        typeof job.payload?.ocrRunId === 'string' ? job.payload.ocrRunId.trim() : '';

      if (ocrRunId) {
        const runRows = await txSql`
          SELECT * FROM submission_ocr_runs WHERE id = ${ocrRunId} FOR UPDATE
        `;
        if (runRows.length) {
          const run = runRows[0];
          if (run.job_id !== jobId || run.status !== 'processing') {
            return { status: 409, error: 'Устаревший запуск OCR не может перезаписать статус' };
          }
          if (run.claim_token && job.claim_token && run.claim_token !== job.claim_token) {
            return { status: 409, error: 'Устаревший токен запуска OCR' };
          }
          if (Number(run.attempt || 1) !== jobAttempt) {
            return { status: 409, error: 'Устаревшая попытка запуска OCR' };
          }
          if (workerId && run.worker_id && workerId !== run.worker_id) {
            return { status: 409, error: 'Запуск OCR принадлежит другому воркеру' };
          }
          const newerRuns = await txSql`
            SELECT 1 FROM submission_ocr_runs
            WHERE submission_id = ${submissionId}
              AND id <> ${ocrRunId}
              AND created_at > ${run.created_at}::timestamptz
            LIMIT 1
          `;
          if (newerRuns.length) {
            return { status: 409, error: 'Появился более новый запуск OCR для этой работы' };
          }
        }
      }

      const updatedJob = await jobs.failJob(jobId, errorMsg, {
        retryDelaySec,
        claimToken: job.claim_token ?? null,
        attempt: jobAttempt,
        sql: txSql,
      });
      if (!updatedJob) {
        return { status: 409, error: 'Задача уже завершена или передана другой попытке' };
      }
      const nextRunStatus: OcrRunStatus = updatedJob.status === 'pending' ? 'queued' : 'failed';

      if (ocrRunId) {
        await txSql`
          UPDATE submission_ocr_runs
          SET status = ${nextRunStatus},
              claim_token = NULL,
              error = ${errorMsg},
              updated_at = now()
          WHERE id = ${ocrRunId}
            AND job_id = ${jobId}
            AND attempt = ${jobAttempt}
        `;
      }

      return { status: 200, runStatus: nextRunStatus };
    });

    if (txResult.status !== 200) {
      return c.json({ error: txResult.error }, txResult.status);
    }

    if (typeof body.workerId === 'string' && body.workerId.trim()) {
      await recordWorkerHeartbeat(sql, {
        workerId: body.workerId,
        model: body.model,
        gpuFreeMb: body.gpuFreeMb,
        gpuTotalMb: body.gpuTotalMb,
        state: 'idle',
      });
    }

    return c.json({ ok: true, status: txResult.runStatus });
  });

  // ---------------------------------------------------------------------------
  // Teacher endpoints
  // ---------------------------------------------------------------------------
  app.get('/api/teacher/ocr/status', requireRole('teacher', 'admin'), async (c) => {
    const user = c.get('user');
    const isAdminSecret = Boolean(c.get('isAdminSecret'));
    const seeAll = isAdminSecret || user?.role === 'admin';
    const teacherId = user?.id || '';

    const [registry, globalQueueCounts, scopedRuns] = await Promise.all([
      loadOcrWorkersRegistry(sql),
      sql<{ status: string; cnt: number | string }>`
        SELECT status, COUNT(*)::int AS cnt
        FROM submission_ocr_runs
        WHERE status IN ('queued', 'processing')
        GROUP BY status
      `,
      seeAll
        ? sql<{
            id: string;
            submission_id: string;
            status: OcrRunStatus;
            worker_id: string;
            model: string;
            duration_ms: number | null;
            error: string | null;
            pages_count: number | string;
            matches_count: number | string;
            page_duration_sum_ms: number | string | null;
            page_duration_count: number | string | null;
            created_at: string | Date;
            completed_at: string | Date | null;
            homework_title: string | null;
            student_name: string | null;
          }>`
            SELECT r.id, r.submission_id, r.status, r.worker_id, r.model,
                   r.duration_ms, r.error,
                   CASE WHEN jsonb_typeof(r.raw_pages) = 'array' THEN jsonb_array_length(r.raw_pages) ELSE 0 END AS pages_count,
                   CASE WHEN jsonb_typeof(r.matches) = 'array' THEN jsonb_array_length(r.matches) ELSE 0 END AS matches_count,
                   COALESCE(page_stats.page_duration_sum_ms, 0) AS page_duration_sum_ms,
                   COALESCE(page_stats.page_duration_count, 0) AS page_duration_count,
                   r.created_at, r.completed_at,
                   COALESCE(a.title_override, NULLIF(s.homework_snapshot->>'title', ''), h.title) AS homework_title,
                   COALESCE(u.full_name, '') AS student_name
            FROM submission_ocr_runs r
            JOIN submissions s ON s.id = r.submission_id
            JOIN homework h ON h.id = s.homework_id
            LEFT JOIN assignments a ON a.id = s.assignment_id
            LEFT JOIN users u ON u.id = s.student_id
            LEFT JOIN LATERAL (
              SELECT
                COALESCE(SUM((elem->>'durationMs')::double precision), 0) AS page_duration_sum_ms,
                COUNT(*)::int AS page_duration_count
              FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(r.raw_pages) = 'array' THEN r.raw_pages ELSE '[]'::jsonb END
              ) AS elem
              WHERE jsonb_typeof(elem) = 'object'
                AND jsonb_typeof(elem->'durationMs') = 'number'
                AND (elem->>'durationMs')::double precision >= 0
            ) AS page_stats ON r.status = 'done'
            ORDER BY r.created_at DESC
            LIMIT 500
          `
        : sql<{
            id: string;
            submission_id: string;
            status: OcrRunStatus;
            worker_id: string;
            model: string;
            duration_ms: number | null;
            error: string | null;
            pages_count: number | string;
            matches_count: number | string;
            page_duration_sum_ms: number | string | null;
            page_duration_count: number | string | null;
            created_at: string | Date;
            completed_at: string | Date | null;
            homework_title: string | null;
            student_name: string | null;
          }>`
            SELECT r.id, r.submission_id, r.status, r.worker_id, r.model,
                   r.duration_ms, r.error,
                   CASE WHEN jsonb_typeof(r.raw_pages) = 'array' THEN jsonb_array_length(r.raw_pages) ELSE 0 END AS pages_count,
                   CASE WHEN jsonb_typeof(r.matches) = 'array' THEN jsonb_array_length(r.matches) ELSE 0 END AS matches_count,
                   COALESCE(page_stats.page_duration_sum_ms, 0) AS page_duration_sum_ms,
                   COALESCE(page_stats.page_duration_count, 0) AS page_duration_count,
                   r.created_at, r.completed_at,
                   COALESCE(a.title_override, NULLIF(s.homework_snapshot->>'title', ''), h.title) AS homework_title,
                   COALESCE(u.full_name, '') AS student_name
            FROM submission_ocr_runs r
            JOIN submissions s ON s.id = r.submission_id
            JOIN teacher_students ts ON ts.student_id = s.student_id AND ts.teacher_id = ${teacherId}
            JOIN homework h ON h.id = s.homework_id
            LEFT JOIN assignments a ON a.id = s.assignment_id
            LEFT JOIN users u ON u.id = s.student_id
            LEFT JOIN LATERAL (
              SELECT
                COALESCE(SUM((elem->>'durationMs')::double precision), 0) AS page_duration_sum_ms,
                COUNT(*)::int AS page_duration_count
              FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(r.raw_pages) = 'array' THEN r.raw_pages ELSE '[]'::jsonb END
              ) AS elem
              WHERE jsonb_typeof(elem) = 'object'
                AND jsonb_typeof(elem->'durationMs') = 'number'
                AND (elem->>'durationMs')::double precision >= 0
            ) AS page_stats ON r.status = 'done'
            ORDER BY r.created_at DESC
            LIMIT 500
          `,
    ]);

    let queuedCount = 0;
    let processingCount = 0;
    for (const row of globalQueueCounts) {
      if (row.status === 'queued') queuedCount = Number(row.cnt || 0);
      if (row.status === 'processing') processingCount = Number(row.cnt || 0);
    }

    const nowMs = Date.now();
    const dayAgoMs = nowMs - 24 * 60 * 60 * 1000;
    const weekAgoMs = nowMs - 7 * 24 * 60 * 60 * 1000;

    interface MutableWorkerAgg {
      doneCount: number;
      failedCount: number;
      activeCount: number;
      pagesProcessed: number;
      durationSumMs: number;
      durationCount: number;
      pageDurationSumMs: number;
      pageDurationCount: number;
      lastCompletedAt: string | null;
      lastModel: string;
      activeSubmissionId: string | null;
      activeHomeworkTitle: string | null;
    }

    const emptyAgg = (): MutableWorkerAgg => ({
      doneCount: 0,
      failedCount: 0,
      activeCount: 0,
      pagesProcessed: 0,
      durationSumMs: 0,
      durationCount: 0,
      pageDurationSumMs: 0,
      pageDurationCount: 0,
      lastCompletedAt: null,
      lastModel: '',
      activeSubmissionId: null,
      activeHomeworkTitle: null,
    });

    const perWorker = new Map<string, MutableWorkerAgg>();
    let totalRuns = 0;
    let doneRuns = 0;
    let failedRuns = 0;
    let queuedRuns = 0;
    let processingRuns = 0;
    let runsLast24h = 0;
    let runsLast7d = 0;
    let totalPages = 0;
    let totalMatches = 0;
    let durationSumMs = 0;
    let durationCount = 0;
    let pageDurationSumMs = 0;
    let pageDurationCount = 0;

    const recentRuns: OcrRecentRun[] = [];

    for (const row of scopedRuns) {
      totalRuns += 1;
      const status = row.status;
      if (status === 'done') doneRuns += 1;
      else if (status === 'failed') failedRuns += 1;
      else if (status === 'queued') queuedRuns += 1;
      else if (status === 'processing') processingRuns += 1;

      const createdIso =
        row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at || '');
      const completedIso =
        row.completed_at instanceof Date
          ? row.completed_at.toISOString()
          : row.completed_at
            ? String(row.completed_at)
            : null;
      const createdMs = Date.parse(createdIso);
      if (Number.isFinite(createdMs)) {
        if (createdMs >= dayAgoMs) runsLast24h += 1;
        if (createdMs >= weekAgoMs) runsLast7d += 1;
      }

      const pagesCount = Math.max(0, Number(row.pages_count || 0));
      const matchesCount = Math.max(0, Number(row.matches_count || 0));
      const rowPageDurSum = Number(row.page_duration_sum_ms || 0);
      const rowPageDurCount = Math.max(0, Number(row.page_duration_count || 0));
      const durMs =
        row.duration_ms !== null && row.duration_ms !== undefined && Number.isFinite(Number(row.duration_ms))
          ? Math.max(0, Math.round(Number(row.duration_ms)))
          : null;

      if (status === 'done') {
        totalPages += pagesCount;
        totalMatches += matchesCount;
        if (durMs !== null) {
          durationSumMs += durMs;
          durationCount += 1;
        }
        if (rowPageDurCount > 0 && Number.isFinite(rowPageDurSum) && rowPageDurSum >= 0) {
          pageDurationSumMs += rowPageDurSum;
          pageDurationCount += rowPageDurCount;
        }
      }

      const wid = typeof row.worker_id === 'string' ? row.worker_id.trim() : '';
      if (wid) {
        let agg = perWorker.get(wid);
        if (!agg) {
          agg = emptyAgg();
          perWorker.set(wid, agg);
        }
        if (!agg.lastModel && row.model) agg.lastModel = String(row.model);
        if (status === 'done') {
          agg.doneCount += 1;
          agg.pagesProcessed += pagesCount;
          if (durMs !== null) {
            agg.durationSumMs += durMs;
            agg.durationCount += 1;
          }
          if (rowPageDurCount > 0 && Number.isFinite(rowPageDurSum) && rowPageDurSum >= 0) {
            agg.pageDurationSumMs += rowPageDurSum;
            agg.pageDurationCount += rowPageDurCount;
          }
          if (completedIso && (!agg.lastCompletedAt || completedIso > agg.lastCompletedAt)) {
            agg.lastCompletedAt = completedIso;
          }
        } else if (status === 'failed') {
          agg.failedCount += 1;
        } else if (status === 'processing') {
          agg.activeCount += 1;
          if (!agg.activeSubmissionId) {
            agg.activeSubmissionId = row.submission_id;
            agg.activeHomeworkTitle = row.homework_title || '';
          }
        }
      }

      if (recentRuns.length < 20) {
        recentRuns.push({
          id: row.id,
          submissionId: row.submission_id,
          homeworkTitle: row.homework_title || 'Домашняя работа',
          studentName: row.student_name || 'Ученик',
          status,
          workerId: wid,
          model: typeof row.model === 'string' ? row.model : '',
          pagesCount,
          matchesCount,
          durationMs: durMs,
          error: typeof row.error === 'string' && row.error.trim() ? row.error.trim() : null,
          createdAt: createdIso,
          completedAt: completedIso,
        });
      }
    }

    // Build unified multi-worker fleet list from live heartbeat registry + historical workers
    const seenWorkerIds = new Set<string>();
    const workers: OcrWorkerSnapshot[] = [];

    const buildStats = (agg: MutableWorkerAgg | undefined): OcrWorkerStats => {
      if (!agg) {
        return {
          doneCount: 0,
          failedCount: 0,
          activeCount: 0,
          pagesProcessed: 0,
          avgDurationMs: null,
          avgPageMs: null,
          lastCompletedAt: null,
        };
      }
      return {
        doneCount: agg.doneCount,
        failedCount: agg.failedCount,
        activeCount: agg.activeCount,
        pagesProcessed: agg.pagesProcessed,
        avgDurationMs: agg.durationCount > 0 ? Math.round(agg.durationSumMs / agg.durationCount) : null,
        avgPageMs: agg.pageDurationCount > 0 ? Math.round(agg.pageDurationSumMs / agg.pageDurationCount) : null,
        lastCompletedAt: agg.lastCompletedAt,
      };
    };

    for (const entry of registry) {
      seenWorkerIds.add(entry.workerId);
      const seenMs = Date.parse(entry.seenAt);
      const online = Number.isFinite(seenMs) && nowMs - seenMs <= OCR_WORKER_ONLINE_TTL_MS;
      const agg = perWorker.get(entry.workerId);
      const displayState: OcrWorkerDisplayState = !online
        ? 'offline'
        : entry.state === 'processing' || (agg && agg.activeCount > 0)
          ? 'processing'
          : entry.state;

      // Only reveal active submission link/title if visible to this teacher (or admin)
      const visibleActiveSubId = seeAll
        ? entry.currentSubmissionId || agg?.activeSubmissionId || null
        : agg?.activeSubmissionId || null;
      const visibleActiveTitle = seeAll
        ? entry.currentHomeworkTitle || agg?.activeHomeworkTitle || null
        : agg?.activeHomeworkTitle || null;

      workers.push({
        workerId: entry.workerId,
        online,
        state: displayState,
        lastSeenAt: entry.seenAt,
        model: entry.model || agg?.lastModel || '',
        gpuFreeMb: online ? entry.gpuFreeMb : null,
        gpuTotalMb: entry.gpuTotalMb,
        currentSubmissionId: displayState === 'processing' ? visibleActiveSubId : null,
        currentHomeworkTitle: displayState === 'processing' ? visibleActiveTitle : null,
        stats: buildStats(agg),
      });
    }

    for (const [wid, agg] of perWorker.entries()) {
      if (seenWorkerIds.has(wid)) continue;
      workers.push({
        workerId: wid,
        online: false,
        state: 'offline',
        lastSeenAt: agg.lastCompletedAt,
        model: agg.lastModel,
        gpuFreeMb: null,
        gpuTotalMb: null,
        currentSubmissionId: null,
        currentHomeworkTitle: null,
        stats: buildStats(agg),
      });
    }

    const stateOrder: Record<OcrWorkerDisplayState, number> = {
      processing: 0,
      idle: 1,
      gpu_busy: 2,
      offline: 3,
    };
    workers.sort((a, b) => {
      const diff = stateOrder[a.state] - stateOrder[b.state];
      if (diff !== 0) return diff;
      const am = a.lastSeenAt ? Date.parse(a.lastSeenAt) : 0;
      const bm = b.lastSeenAt ? Date.parse(b.lastSeenAt) : 0;
      return bm - am;
    });

    const onlineWorkers = workers.filter((w) => w.online);
    const primary = onlineWorkers[0] || workers[0] || null;
    const finishedCount = doneRuns + failedRuns;

    const summary: OcrStatusSummary = {
      totalRuns,
      doneRuns,
      failedRuns,
      queuedRuns,
      processingRuns,
      runsLast24h,
      runsLast7d,
      totalPages,
      totalMatches,
      avgDurationMs: durationCount > 0 ? Math.round(durationSumMs / durationCount) : null,
      avgPageMs: pageDurationCount > 0 ? Math.round(pageDurationSumMs / pageDurationCount) : null,
      successRate: finishedCount > 0 ? Math.round((doneRuns / finishedCount) * 100) : null,
    };

    return c.json({
      configured: Boolean(ocrWorkerSecret && ocrWorkerSecret.length >= 32),
      workerOnline: onlineWorkers.length > 0,
      onlineWorkersCount: onlineWorkers.length,
      totalWorkersCount: workers.length,
      lastSeenAt: primary?.lastSeenAt ?? null,
      workerId: primary?.workerId ?? '',
      model: primary?.model ?? '',
      gpuFreeMb: primary?.gpuFreeMb ?? null,
      queuedCount,
      processingCount,
      workers,
      summary,
      recentRuns,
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
