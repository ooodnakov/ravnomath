export const OCR_QUEUE = 'ocr_homework';
export const OCR_HEARTBEAT_KEY = 'ocr_worker_heartbeat';
export const OCR_WORKERS_KEY = 'ocr_workers_registry';
export const OCR_WORKER_ONLINE_TTL_MS = 60_000;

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
