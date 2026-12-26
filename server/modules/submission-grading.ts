import type { ContentfulStatusCode } from 'hono/utils/http-status';
import {
  buildHomeworkSnapshot,
  flattenQuestions,
  grade,
  knownHintIds,
  shouldAutoFinalizeSubmission,
  type FlattenedQuestion,
  type GradeSuccess,
  type HomeworkLike,
  type HomeworkSnapshotData,
  type QuestionResult,
} from '../../lib.ts';
import {
  sanitizeIds,
  sanitizeSelfChecks,
  type SelfCheckValue,
} from '../shared/http.ts';
import type { SqlClient } from '../types.ts';
import { updateTopicMastery, type MasteryOutcome } from './mastery.ts';

export interface SubmissionAttachmentRef {
  id: string;
  question_id: string;
}

/**
 * Trims, filters, and dedupes client-supplied attachment ids while preserving first-seen order.
 */
export function normalizeAttachmentIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const value of raw) {
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    ids.push(trimmed);
  }
  return ids;
}

/**
 * Maps normalized attachment ids to the caller's already-authorized draft attachment rows.
 */
export function resolveVerifiedAttachments(
  rawAttachmentIds: ReadonlyArray<string>,
  allowedAttachments: ReadonlyArray<SubmissionAttachmentRef>,
): SubmissionAttachmentRef[] {
  const allowedAttMap = new Map(allowedAttachments.map((attachment) => [attachment.id, attachment]));
  return rawAttachmentIds
    .map((attachmentId) => allowedAttMap.get(attachmentId))
    .filter((attachment): attachment is SubmissionAttachmentRef => Boolean(attachment));
}

export interface PrepareSubmissionGradingInput {
  hw: HomeworkLike;
  body: Record<string, unknown>;
  verifiedAttachments: ReadonlyArray<SubmissionAttachmentRef>;
  homeworkTitle: string;
  gradingMode: string | null;
}

export interface PreparedSubmissionGrading {
  questions: FlattenedQuestion[];
  hintsOpened: string[];
  selfChecks: Record<string, SelfCheckValue>;
  graded: GradeSuccess;
  autoScore: number;
  maxScore: number;
  autoFinalized: boolean;
  status: 'submitted' | 'reviewed';
  manualScore: number | null;
  hwSnapshot: HomeworkSnapshotData;
}

export type PrepareSubmissionGradingResult =
  | { error: string; status: ContentfulStatusCode }
  | { error?: undefined; prepared: PreparedSubmissionGrading };

/**
 * Shared grading preparation for assigned and public submissions:
 * sanitizes answer metadata, fills photo-backed open questions, grades, scores,
 * resolves auto-finalization, and pins the homework snapshot.
 */
export function prepareSubmissionGrading({
  hw,
  body,
  verifiedAttachments,
  homeworkTitle,
  gradingMode,
}: PrepareSubmissionGradingInput): PrepareSubmissionGradingResult {
  const questions = flattenQuestions(hw);
  const ids = new Set(questions.map((question) => question.id));
  const hintIds = knownHintIds(hw);

  const skipped = sanitizeIds(body.skipped, ids);
  const hintsOpened = sanitizeIds(body.hintsOpened, hintIds);
  const selfChecks = sanitizeSelfChecks(body.selfChecks, ids);

  // Allow photo-backed submissions to leave individual answer fields blank for OCR/manual review
  const answersForGrading: Record<string, unknown> = {
    ...(body.answers as Record<string, unknown>),
  };
  const skipSet = new Set(skipped);
  const hasAnyAttachment = verifiedAttachments.length > 0;
  const attQuestionIds = new Set(verifiedAttachments.map((attachment) => attachment.question_id));
  const hasWholeWorkAttachment = attQuestionIds.has('');
  for (const question of questions) {
    if (
      question.type === 'open' &&
      !skipSet.has(question.id) &&
      answersForGrading[question.id] === undefined &&
      (attQuestionIds.has(question.id) || hasWholeWorkAttachment)
    ) {
      answersForGrading[question.id] = '';
    }
  }

  const graded = grade(hw, answersForGrading, skipped, { allowBlank: hasAnyAttachment });
  if (graded.error !== undefined) return { error: graded.error, status: 400 };
  if (questions.length > 0 && graded.skipped.length >= questions.length && !hasAnyAttachment) {
    return { error: 'Ответьте хотя бы на одно задание перед отправкой', status: 400 };
  }

  let autoScore = 0;
  let maxScore = 0;
  for (const question of questions) {
    const qMax =
      typeof question.maxPoints === 'number' && Number.isInteger(question.maxPoints)
        ? question.maxPoints
        : 1;
    maxScore += qMax;
    if (graded.results[question.id] === true) autoScore += qMax;
  }

  const autoFinalized = shouldAutoFinalizeSubmission({
    hw,
    gradingMode,
    attachmentCount: verifiedAttachments.length,
  });
  const status: 'submitted' | 'reviewed' = autoFinalized ? 'reviewed' : 'submitted';
  const manualScore = autoFinalized ? autoScore : null;
  const hwSnapshot = buildHomeworkSnapshot(hw, homeworkTitle, gradingMode);

  return {
    prepared: {
      questions,
      hintsOpened,
      selfChecks,
      graded,
      autoScore,
      maxScore,
      autoFinalized,
      status,
      manualScore,
      hwSnapshot,
    },
  };
}

export interface ApplyAutoMasteryOutcomesInput {
  sql: SqlClient;
  studentId: string | null | undefined;
  questions: ReadonlyArray<Pick<FlattenedQuestion, 'id' | 'topic'>>;
  results: Readonly<Record<string, QuestionResult>>;
  selfChecks: Readonly<Record<string, SelfCheckValue>>;
}

/**
 * Records FSRS topic_mastery outcomes for auto-graded (true/false) answers.
 * Callers invoke this once per freshly persisted submission.
 */
export async function applyAutoMasteryOutcomes({
  sql,
  studentId,
  questions,
  results,
  selfChecks,
}: ApplyAutoMasteryOutcomesInput): Promise<void> {
  if (!studentId) return;
  const outcomes: MasteryOutcome[] = [];
  for (const question of questions) {
    const result = results[question.id];
    if (result === true || result === false) {
      outcomes.push({
        topic: question.topic || 'Без темы',
        correct: result === true,
        selfCheck: selfChecks[question.id],
      });
    }
  }
  if (outcomes.length > 0) {
    await updateTopicMastery({ sql, studentId, outcomes });
  }
}
