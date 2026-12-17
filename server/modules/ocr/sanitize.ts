import type { FlattenedQuestion } from '../../../lib.ts';
import type { DbRow, SqlClient } from '../../types.ts';
import { evaluateExtractedAnswer } from './evaluator.ts';
import type {
  FormattedOcrRun,
  OcrConfidence,
  OcrQuestionMatch,
  OcrRawPage,
  OcrRegion,
  OcrRunStatus,
} from './types.ts';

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

export function sanitizeRawPages(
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
