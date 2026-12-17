import type { Hono } from 'hono';
import type { AppDeps, AppEnv, DbRow, SqlClient } from '../../types.ts';
import {
  OCR_HEARTBEAT_KEY,
  OCR_WORKER_ONLINE_TTL_MS,
  OCR_WORKERS_KEY,
  type OcrRecentRun,
  type OcrRunStatus,
  type OcrStatusSummary,
  type OcrWorkerDisplayState,
  type OcrWorkerHeartbeat,
  type OcrWorkerRegistryEntry,
  type OcrWorkerReportedState,
  type OcrWorkerSnapshot,
  type OcrWorkerStats,
} from './types.ts';

const OCR_WORKER_PRUNE_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export function normalizeReportedState(value: unknown): OcrWorkerReportedState {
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

export async function recordWorkerHeartbeat(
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

export function registerOcrStatusRoute(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, auth, ocrWorkerSecret } = deps;
  const { requireRole } = auth;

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
}
