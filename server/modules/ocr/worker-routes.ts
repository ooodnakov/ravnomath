import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import {
  flattenQuestions,
  resolveSubmissionHomework,
  sanitizeHomework,
} from '../../../lib.ts';
import { safeEqualSecret } from '../../shared/crypto.ts';
import { extractBearerToken, readJsonBody, runInTx } from '../../shared/http.ts';
import { rateLimit } from '../../shared/rate-limit.ts';
import type {
  AppContext,
  AppDeps,
  AppEnv,
  DbRow,
  JobQueue,
  SqlClient,
  StorageProvider,
} from '../../types.ts';
import { canAccessStudent } from '../auth.ts';
import { formatAttachment } from '../media.ts';
import { normalizeReportedState, recordWorkerHeartbeat } from './fleet-status.ts';
import { formatOcrRun, sanitizeOcrMatches, sanitizeRawPages } from './sanitize.ts';
import { OCR_QUEUE, type FormattedOcrRun, type OcrRunStatus } from './types.ts';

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

export function registerOcrWorkerRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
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
