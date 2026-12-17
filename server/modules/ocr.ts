import type { Hono } from 'hono';
import type { AppDeps, AppEnv } from '../types.ts';
import {
  loadOcrWorkerHeartbeat,
  loadOcrWorkersRegistry,
  registerOcrStatusRoute,
} from './ocr/fleet-status.ts';
import { enqueueSubmissionOcr, registerOcrWorkerRoutes } from './ocr/worker-routes.ts';

export {
  OCR_HEARTBEAT_KEY,
  OCR_QUEUE,
  OCR_WORKER_ONLINE_TTL_MS,
  OCR_WORKERS_KEY,
  type FormattedOcrRun,
  type OcrConfidence,
  type OcrQuestionMatch,
  type OcrRawPage,
  type OcrRecentRun,
  type OcrRegion,
  type OcrRunStatus,
  type OcrStatusSummary,
  type OcrWorkerDisplayState,
  type OcrWorkerHeartbeat,
  type OcrWorkerRegistryEntry,
  type OcrWorkerReportedState,
  type OcrWorkerSnapshot,
  type OcrWorkerStats,
} from './ocr/types.ts';
export { evaluateExtractedAnswer } from './ocr/evaluator.ts';
export { formatOcrRun, loadLatestSubmissionOcr, sanitizeOcrMatches } from './ocr/sanitize.ts';
export { enqueueSubmissionOcr, loadOcrWorkerHeartbeat, loadOcrWorkersRegistry };

export function registerOcrRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  registerOcrWorkerRoutes(app, deps);
  registerOcrStatusRoute(app, deps);
}
