import type {
  HomeworkExamKind,
  HomeworkExamMeta,
  HomeworkExamMode,
  HomeworkExamSlotMeta,
} from '../../shared/homework/types.ts';
import { plural } from '../format';
import { convertExamScore, type ExamScoreConversionResult } from '../platform/examApi';
import type { QuestionReview } from '../platform/studentTypes';
import type { QuestionResult } from '../types';

export const EXAM_KIND_LABELS: Record<HomeworkExamKind, string> = {
  oge: 'ОГЭ',
  ege_profile: 'ЕГЭ Профиль',
  ege_base: 'ЕГЭ База',
  vpr5: 'ВПР · 5 класс',
  vpr6: 'ВПР · 6 класс',
  vpr7: 'ВПР · 7 класс',
  vpr8: 'ВПР · 8 класс',
};

export const EXAM_MODE_LABELS: Record<HomeworkExamMode, string> = {
  part1: 'Первая часть',
  full: 'Полный вариант',
};

export type ExamSlotOutcomeState = 'correct' | 'partial' | 'wrong' | 'skipped' | 'pending';

export interface ExamSlotOutcome {
  id: string;
  slotNumber: number;
  label: string;
  isGeometry: boolean;
  earned: number;
  maxPoints: number;
  state: ExamSlotOutcomeState;
}

export interface ExamQuestionLite {
  id: string;
  type: string;
  parentId?: string;
}

export interface ComputeExamResultInput {
  examMeta: HomeworkExamMeta;
  questions: readonly ExamQuestionLite[];
  results?: Record<string, QuestionResult | undefined> | null;
  reviews?: readonly QuestionReview[];
  skippedIds?: readonly string[];
  fallbackPrimaryScore?: number | null;
  answersVisible?: boolean;
}

export interface ExamResultSummary {
  exam: HomeworkExamKind;
  examLabel: string;
  mode: HomeworkExamMode;
  modeLabel: string;
  primaryScore: number;
  maxPrimaryScore: number;
  pct: number;
  geometryPrimaryScore: number;
  geometryMaxPrimaryScore: number;
  hasGeometryBreakdown: boolean;
  hasGeometryShortfall: boolean;
  geometryThresholdNote: string | null;
  conversion: ExamScoreConversionResult;
  passedUniversity: boolean;
  correctCount: number;
  wrongCount: number;
  skippedCount: number;
  openQuestionCount: number;
  pendingManualCount: number;
  isPreliminary: boolean;
  nextThresholdHint: string | null;
  slotBreakdown: ExamSlotOutcome[];
}

function pointsWord(n: number): string {
  return plural(Math.abs(Math.round(n)), ['первичный балл', 'первичных балла', 'первичных баллов']);
}

function buildNextThresholdHint(
  exam: HomeworkExamKind,
  primaryScore: number,
  conversion: ExamScoreConversionResult,
  geometryPrimaryScore: number,
  hasGeometryShortfall: boolean,
): string | null {
  if (exam === 'oge') {
    if (hasGeometryShortfall) {
      const needGeo = Math.max(0, 2 - geometryPrimaryScore);
      return `Для зачёта ОГЭ нужно минимум 2 балла по геометрии — не хватает ещё ${needGeo} ${plural(needGeo, ['балла', 'баллов', 'баллов'])}.`;
    }
    const nextGradeTarget: Record<number, { grade: number; min: number } | undefined> = {
      2: { grade: 3, min: 8 },
      3: { grade: 4, min: 15 },
      4: { grade: 5, min: 22 },
    };
    const next = conversion.grade ? nextGradeTarget[conversion.grade] : undefined;
    if (!next) return null;
    const diff = Math.max(1, next.min - primaryScore);
    return `До оценки ${next.grade} не хватает ${diff} ${pointsWord(diff)}.`;
  }

  if (exam === 'ege_profile') {
    const milestones: Array<{ min: number; label: string }> = [
      { min: 5, label: 'порога аттестата (27 тестовых)' },
      { min: 7, label: 'порога вуза (40 тестовых)' },
      { min: 12, label: '70 тестовых баллов (максимум первой части)' },
      { min: 15, label: '80 тестовых баллов' },
      { min: 20, label: '90 тестовых баллов' },
      { min: 29, label: '100 тестовых баллов' },
    ];
    for (const target of milestones) {
      if (primaryScore < target.min) {
        const diff = target.min - primaryScore;
        return `До ${target.label} не хватает ${diff} ${pointsWord(diff)}.`;
      }
    }
    return null;
  }

  if (exam === 'ege_base') {
    const nextGradeTarget: Record<number, { grade: number; min: number } | undefined> = {
      2: { grade: 3, min: 7 },
      3: { grade: 4, min: 12 },
      4: { grade: 5, min: 17 },
    };
    const next = conversion.grade ? nextGradeTarget[conversion.grade] : undefined;
    if (!next) return null;
    const diff = Math.max(1, next.min - primaryScore);
    return `До оценки ${next.grade} не хватает ${diff} ${pointsWord(diff)}.`;
  }

  const vprTargets: Record<'vpr5' | 'vpr6' | 'vpr7' | 'vpr8', Record<number, { grade: number; min: number }>> = {
    vpr5: { 2: { grade: 3, min: 7 }, 3: { grade: 4, min: 11 }, 4: { grade: 5, min: 15 } },
    vpr6: { 2: { grade: 3, min: 6 }, 3: { grade: 4, min: 9 }, 4: { grade: 5, min: 13 } },
    vpr7: { 2: { grade: 3, min: 7 }, 3: { grade: 4, min: 11 }, 4: { grade: 5, min: 15 } },
    vpr8: { 2: { grade: 3, min: 8 }, 3: { grade: 4, min: 12 }, 4: { grade: 5, min: 17 } },
  };
  const next = conversion.grade ? vprTargets[exam][conversion.grade] : undefined;
  if (!next) return null;
  const diff = Math.max(1, next.min - primaryScore);
  return `До оценки ${next.grade} не хватает ${diff} ${pointsWord(diff)}.`;
}

export function computeExamResultSummary(input: ComputeExamResultInput): ExamResultSummary {
  const {
    examMeta,
    questions,
    results = null,
    reviews = [],
    skippedIds = [],
    fallbackPrimaryScore = null,
    answersVisible = true,
  } = input;

  const skipSet = new Set(skippedIds);
  const reviewByQuestion = new Map<string, QuestionReview>();
  for (const rev of reviews) {
    reviewByQuestion.set(rev.questionId, rev);
  }

  const slotEntries = Object.entries(examMeta.slots).sort(
    ([, a], [, b]) => a.slotNumber - b.slotNumber,
  );
  const slotMaxSum = slotEntries.reduce((acc, [, s]) => acc + s.maxPoints, 0);
  const maxPrimaryScore =
    examMeta.maxPrimaryScore > 0 ? examMeta.maxPrimaryScore : slotMaxSum || questions.length;

  const leavesBySlot = new Map<string, ExamQuestionLite[]>();
  let openQuestionCount = 0;
  for (const q of questions) {
    if (q.type === 'open') openQuestionCount += 1;
    const slotKey =
      examMeta.slots[q.id] !== undefined
        ? q.id
        : q.parentId && examMeta.slots[q.parentId] !== undefined
          ? q.parentId
          : q.id;
    const list = leavesBySlot.get(slotKey) ?? [];
    list.push(q);
    leavesBySlot.set(slotKey, list);
  }

  const hasPerQuestionEvidence = Boolean(results && Object.keys(results).length > 0) || reviews.length > 0;
  const slotBreakdown: ExamSlotOutcome[] = [];

  let computedPrimary = 0;
  let geometryPrimaryScore = 0;
  let geometryMaxPrimaryScore = 0;
  let correctCount = 0;
  let wrongCount = 0;
  let skippedCount = 0;
  let pendingManualCount = 0;

  const iterateSlots: Array<[string, HomeworkExamSlotMeta]> =
    slotEntries.length > 0
      ? slotEntries
      : questions.map((q, idx) => [
          q.id,
          { slotNumber: idx + 1, label: `№${idx + 1}`, isGeometry: false, maxPoints: 1 },
        ]);

  for (const [slotKey, slot] of iterateSlots) {
    if (slot.isGeometry) geometryMaxPrimaryScore += slot.maxPoints;
    const leaves = leavesBySlot.get(slotKey) ?? [];
    const slotHasOpen = leaves.some((leaf) => leaf.type === 'open');

    if (!hasPerQuestionEvidence) {
      if (slotHasOpen) {
        pendingManualCount += 1;
      }
      continue;
    }

    if (leaves.length <= 1) {
      const leaf = leaves[0];
      const qId = leaf ? leaf.id : slotKey;
      const rev = reviewByQuestion.get(qId);
      const isSkipped = skipSet.has(qId);
      const autoVerdict = results ? results[qId] : undefined;

      let earned = 0;
      let state: ExamSlotOutcomeState;

      if (rev) {
        earned = Math.min(slot.maxPoints, Math.max(0, rev.points));
        if (earned >= slot.maxPoints) {
          state = 'correct';
          correctCount += 1;
        } else if (earned > 0) {
          state = 'partial';
        } else {
          state = 'wrong';
          wrongCount += 1;
        }
      } else if (autoVerdict === true) {
        earned = slot.maxPoints;
        state = 'correct';
        correctCount += 1;
      } else if (autoVerdict === false) {
        earned = 0;
        if (isSkipped) {
          state = 'skipped';
          skippedCount += 1;
        } else {
          state = 'wrong';
          wrongCount += 1;
        }
      } else if (slotHasOpen || autoVerdict === null) {
        earned = 0;
        state = 'pending';
        pendingManualCount += 1;
      } else if (isSkipped) {
        earned = 0;
        state = 'skipped';
        skippedCount += 1;
      } else {
        earned = 0;
        state = 'pending';
        pendingManualCount += 1;
      }

      computedPrimary += earned;
      if (slot.isGeometry) geometryPrimaryScore += earned;
      slotBreakdown.push({
        id: slotKey,
        slotNumber: slot.slotNumber,
        label: slot.label,
        isGeometry: slot.isGeometry,
        earned,
        maxPoints: slot.maxPoints,
        state,
      });
    } else {
      // Grouped subquestions mapped to a single exam slot.
      let revSum = 0;
      let hasAnyReview = false;
      let subCorrect = 0;
      let subWrong = 0;
      let subSkipped = 0;
      let subPending = 0;

      for (const leaf of leaves) {
        const rev = reviewByQuestion.get(leaf.id);
        if (rev) {
          hasAnyReview = true;
          revSum += Math.max(0, rev.points);
          continue;
        }
        const autoVerdict = results ? results[leaf.id] : undefined;
        if (autoVerdict === true) subCorrect += 1;
        else if (autoVerdict === false) {
          if (skipSet.has(leaf.id)) subSkipped += 1;
          else subWrong += 1;
        } else if (leaf.type === 'open' || autoVerdict === null) {
          subPending += 1;
        } else if (skipSet.has(leaf.id)) {
          subSkipped += 1;
        } else {
          subPending += 1;
        }
      }

      let earned = 0;
      let state: ExamSlotOutcomeState;
      if (hasAnyReview) {
        earned = Math.min(slot.maxPoints, revSum);
        state = earned >= slot.maxPoints ? 'correct' : earned > 0 ? 'partial' : 'wrong';
        if (state === 'correct') correctCount += 1;
        else if (state === 'wrong') wrongCount += 1;
      } else if (subPending > 0 && subCorrect === 0 && subWrong === 0) {
        earned = 0;
        state = 'pending';
        pendingManualCount += 1;
      } else if (subCorrect === leaves.length) {
        earned = slot.maxPoints;
        state = 'correct';
        correctCount += 1;
      } else if (subSkipped === leaves.length) {
        earned = 0;
        state = 'skipped';
        skippedCount += 1;
      } else if (subCorrect > 0) {
        earned = Math.min(slot.maxPoints, Math.floor((subCorrect / leaves.length) * slot.maxPoints));
        state = earned > 0 ? 'partial' : 'wrong';
        if (state === 'wrong') wrongCount += 1;
      } else {
        earned = 0;
        state = 'wrong';
        wrongCount += 1;
      }

      computedPrimary += earned;
      if (slot.isGeometry) geometryPrimaryScore += earned;
      slotBreakdown.push({
        id: slotKey,
        slotNumber: slot.slotNumber,
        label: slot.label,
        isGeometry: slot.isGeometry,
        earned,
        maxPoints: slot.maxPoints,
        state,
      });
    }
  }

  const primaryScore = hasPerQuestionEvidence
    ? Math.round(computedPrimary * 100) / 100
    : Math.max(0, fallbackPrimaryScore ?? 0);

  const hasGeometryBreakdown =
    examMeta.exam === 'oge' && geometryMaxPrimaryScore > 0 && hasPerQuestionEvidence && answersVisible;
  const conversion = convertExamScore(
    examMeta.exam,
    Math.floor(primaryScore),
    hasGeometryBreakdown ? Math.floor(geometryPrimaryScore) : undefined,
  );

  const hasGeometryShortfall = hasGeometryBreakdown && geometryPrimaryScore < 2;
  const geometryThresholdNote = hasGeometryBreakdown
    ? hasGeometryShortfall
      ? `Геометрия: ${geometryPrimaryScore} из ${geometryMaxPrimaryScore} · нужно минимум 2 балла`
      : `Геометрия: ${geometryPrimaryScore} из ${geometryMaxPrimaryScore} · порог пройден`
    : null;

  const isPreliminary = pendingManualCount > 0;
  const pct = maxPrimaryScore > 0 ? Math.min(100, Math.round((primaryScore / maxPrimaryScore) * 100)) : 0;

  const nextThresholdHint = buildNextThresholdHint(
    examMeta.exam,
    Math.floor(primaryScore),
    conversion,
    Math.floor(geometryPrimaryScore),
    hasGeometryShortfall,
  );

  const passedUniversity = examMeta.exam === 'ege_profile' && (conversion.testScore ?? 0) >= 40;

  return {
    exam: examMeta.exam,
    examLabel: EXAM_KIND_LABELS[examMeta.exam],
    mode: examMeta.mode,
    modeLabel: EXAM_MODE_LABELS[examMeta.mode],
    primaryScore,
    maxPrimaryScore,
    pct,
    geometryPrimaryScore,
    geometryMaxPrimaryScore,
    hasGeometryBreakdown,
    hasGeometryShortfall,
    geometryThresholdNote,
    conversion,
    passedUniversity,
    correctCount,
    wrongCount,
    skippedCount,
    openQuestionCount,
    pendingManualCount,
    isPreliminary,
    nextThresholdHint,
    slotBreakdown: answersVisible ? slotBreakdown : [],
  };
}

// ---------------------------------------------------------------------------
// Exam timer formatting & localStorage persistence
// ---------------------------------------------------------------------------

export interface ExamTimerState {
  elapsedBeforePauseSec: number;
  runningSinceMs: number | null;
  paused: boolean;
}

const TIMER_KEY_PREFIX = 'anymath:exam-timer:';
const ELAPSED_KEY_PREFIX = 'anymath:exam-elapsed:';

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function safeLocalStorage(): StorageLike | null {
  try {
    const store = (globalThis as { localStorage?: StorageLike }).localStorage;
    if (store && typeof store.getItem === 'function' && typeof store.setItem === 'function') {
      return store;
    }
  } catch {
    // Private browsing or SSR.
  }
  return null;
}

export function formatExamTimer(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const pad2 = (n: number) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${pad2(minutes)}:${pad2(seconds)}`;
  }
  return `${pad2(minutes)}:${pad2(seconds)}`;
}

export function formatExamDurationHuman(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  if (hours > 0) {
    return minutes > 0 ? `${hours} ч ${minutes} мин` : `${hours} ч`;
  }
  if (minutes > 0) {
    return seconds > 0 ? `${minutes} мин ${seconds} с` : `${minutes} мин`;
  }
  return `${seconds} с`;
}

export function computeElapsedSeconds(state: ExamTimerState, nowMs = Date.now()): number {
  const base = Math.max(0, state.elapsedBeforePauseSec);
  if (state.paused || state.runningSinceMs === null) {
    return Math.floor(base);
  }
  const deltaSec = Math.max(0, (nowMs - state.runningSinceMs) / 1000);
  return Math.floor(base + deltaSec);
}

export function readExamTimerState(scopeId: string): ExamTimerState | null {
  const store = safeLocalStorage();
  if (!store || !scopeId) return null;
  try {
    const raw = store.getItem(`${TIMER_KEY_PREFIX}${scopeId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ExamTimerState>;
    const elapsedBeforePauseSec = Number(parsed.elapsedBeforePauseSec);
    if (!Number.isFinite(elapsedBeforePauseSec) || elapsedBeforePauseSec < 0) return null;
    const paused = Boolean(parsed.paused);
    const runningSinceMs =
      !paused && typeof parsed.runningSinceMs === 'number' && Number.isFinite(parsed.runningSinceMs)
        ? parsed.runningSinceMs
        : null;
    return {
      elapsedBeforePauseSec,
      runningSinceMs,
      paused,
    };
  } catch {
    return null;
  }
}

export function writeExamTimerState(scopeId: string, state: ExamTimerState): void {
  const store = safeLocalStorage();
  if (!store || !scopeId) return;
  try {
    store.setItem(`${TIMER_KEY_PREFIX}${scopeId}`, JSON.stringify(state));
  } catch {
    // Quota or private mode.
  }
}

export function clearExamTimerState(scopeId: string): void {
  const store = safeLocalStorage();
  if (!store || !scopeId) return;
  try {
    store.removeItem(`${TIMER_KEY_PREFIX}${scopeId}`);
  } catch {
    // Ignore storage errors.
  }
}

export function getExamTimerElapsedSeconds(scopeId: string, nowMs = Date.now()): number | null {
  const state = readExamTimerState(scopeId);
  if (!state) return null;
  return computeElapsedSeconds(state, nowMs);
}

export function saveExamSubmissionElapsed(submissionId: string, elapsedSec: number): void {
  const store = safeLocalStorage();
  if (!store || !submissionId || !Number.isFinite(elapsedSec) || elapsedSec < 0) return;
  try {
    store.setItem(`${ELAPSED_KEY_PREFIX}${submissionId}`, String(Math.floor(elapsedSec)));
  } catch {
    // Ignore storage errors.
  }
}

export function readExamSubmissionElapsed(submissionId: string): number | null {
  const store = safeLocalStorage();
  if (!store || !submissionId) return null;
  try {
    const raw = store.getItem(`${ELAPSED_KEY_PREFIX}${submissionId}`);
    if (!raw) return null;
    const num = Number(raw);
    return Number.isFinite(num) && num >= 0 ? Math.floor(num) : null;
  } catch {
    return null;
  }
}
