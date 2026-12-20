import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import {
  flattenQuestions,
  isQuestionGroup,
  validateHomework,
  type HomeworkQuestion,
  type LeafQuestion,
} from '../../lib.ts';
import { TEXTBOOK_ID_RE } from '../../shared/contracts/textbooks.ts';
import { runInTx, type SelfCheckValue } from '../shared/http.ts';
import { rateLimit } from '../shared/rate-limit.ts';
import type { AppContext, AppDeps, AppEnv, DbRow, SqlClient } from '../types.ts';
import { canAccessStudent } from './auth.ts';
import { seedStarterBankIfEmpty } from './bank-seed.ts';

const NO_TOPIC = 'Без темы';
const DAY_MS = 86_400_000;

export interface MasteryStateInput {
  attempts?: number | string | null;
  correct?: number | string | null;
  stability?: number | string | null;
  difficulty?: number | string | null;
}

export interface MasteryOutcome {
  topic?: string | null;
  correct?: boolean;
  partial?: boolean;
  selfCheck?: SelfCheckValue | string | null;
}

export interface NextMasteryState {
  attempts: number;
  correct: number;
  stability: number;
  difficulty: number;
  masteryScore: number;
  lastPracticedAt: string;
  nextReviewAt: string;
}

export interface FormattedMasteryRow {
  topic: string;
  attempts: number;
  correct: number;
  accuracy: number;
  stability: number;
  difficulty: number;
  masteryScore: number;
  retrievability: number;
  dueForReview: boolean;
  lastPracticedAt: string | Date | null;
  nextReviewAt: string | Date | null;
}

export interface UpdateTopicMasteryInput {
  sql: SqlClient;
  studentId: string | null | undefined;
  outcomes: ReadonlyArray<MasteryOutcome | null | undefined>;
}

interface BankPracticeRow {
  id: string;
  topic: string | null;
  grade?: number | null;
  subject?: string | null;
  textbook_id?: string | null;
  section_ref?: string | null;
  difficulty: number;
  question: DbRow;
}

type OptionalJsonResult =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; body: null };

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round(value: number, decimals = 2): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function normalizeTopic(topic: unknown): string {
  return typeof topic === 'string' && topic.trim() ? topic.trim().slice(0, 60) : NO_TOPIC;
}

function normalizeSectionRef(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().replace(/\s+/g, ' ').slice(0, 200);
}

/**
 * Pure DSR-inspired state transition for a single practice/review outcome.
 */
export function computeNextMasteryState(
  current: MasteryStateInput | null | undefined,
  outcome: MasteryOutcome | null | undefined,
  nowMs = Date.now(),
): NextMasteryState {
  const prevAttempts = Number(current?.attempts || 0);
  const prevCorrect = Number(current?.correct || 0);
  let stability = current?.stability !== undefined && current?.stability !== null ? Number(current.stability) : 1.0;
  let difficulty = current?.difficulty !== undefined && current?.difficulty !== null ? Number(current.difficulty) : 5.0;

  if (!Number.isFinite(stability) || stability <= 0) stability = 1.0;
  if (!Number.isFinite(difficulty)) difficulty = 5.0;

  const isCorrect = outcome?.correct === true;
  const isPartial = !isCorrect && outcome?.partial === true;
  const selfCheck = outcome?.selfCheck;

  const attempts = prevAttempts + 1;
  const correct = prevCorrect + (isCorrect ? 1 : 0);

  if (isCorrect) {
    if (selfCheck === 'stuck') {
      stability = clamp(Math.max(1.0, stability * 1.15), 0.5, 180);
      difficulty = clamp(difficulty + 0.3, 1.0, 10.0);
    } else if (selfCheck === 'hint') {
      stability = clamp(stability * 1.45 + 0.3, 0.5, 180);
      difficulty = clamp(difficulty + 0.1, 1.0, 10.0);
    } else {
      // 'alone' or unspecified
      const gain = 1.8 + (10 - difficulty) * 0.12;
      stability = clamp(stability * gain + 0.5, 0.5, 365);
      difficulty = clamp(difficulty - 0.35, 1.0, 10.0);
    }
  } else if (isPartial) {
    stability = clamp(Math.max(0.75, stability * 0.85), 0.5, 180);
    difficulty = clamp(difficulty + 0.25, 1.0, 10.0);
  } else {
    // Incorrect: reset stability toward 1.0 (or slightly lower if 'stuck')
    const base = selfCheck === 'stuck' ? 0.5 : 0.65;
    stability = clamp(Math.min(1.0, base + Math.min(stability, 5) * 0.07), 0.5, 1.0);
    difficulty = clamp(difficulty + (selfCheck === 'stuck' ? 0.9 : 0.65), 1.0, 10.0);
  }

  stability = round(stability, 2);
  difficulty = round(difficulty, 2);

  // Smoothed accuracy (Bayesian prior toward 0.5) + logarithmic stability contribution -> 0..100
  const smoothedAcc = (correct + 0.5) / (attempts + 1.0);
  const stabilityFactor = Math.min(1, Math.log1p(stability) / Math.log1p(30));
  const masteryScore = round(clamp(smoothedAcc * 75 + stabilityFactor * 25, 0, 100), 1);

  // Interval where retrievability exp(-t / S) reaches ~0.70 (t ~= S * 0.36)
  const intervalDays = Math.max(0.25, stability * 0.36);
  const lastPracticedAt = new Date(nowMs).toISOString();
  const nextReviewAt = new Date(nowMs + Math.round(intervalDays * DAY_MS)).toISOString();

  return {
    attempts,
    correct,
    stability,
    difficulty,
    masteryScore,
    lastPracticedAt,
    nextReviewAt,
  };
}

/**
 * Format a topic_mastery DB row with live retrievability & dueForReview flag.
 */
export function formatMasteryRow(row: DbRow, nowMs = Date.now()): FormattedMasteryRow {
  const attempts = Number(row.attempts || 0);
  const correct = Number(row.correct || 0);
  const stability = Number(row.stability ?? 1.0);
  const difficulty = Number(row.difficulty ?? 5.0);
  const masteryScore = Number(row.mastery_score ?? 0);
  const accuracy = attempts > 0 ? round(correct / attempts, 4) : 0;

  const lastPracticedMs = row.last_practiced_at ? new Date(row.last_practiced_at).getTime() : nowMs;
  const daysSince = Number.isFinite(lastPracticedMs) ? Math.max(0, (nowMs - lastPracticedMs) / DAY_MS) : 0;
  const retrievability = round(clamp(Math.exp(-daysSince / Math.max(stability, 0.5)), 0, 1), 4);

  const nextReviewMs = row.next_review_at ? new Date(row.next_review_at).getTime() : null;
  const nextReviewDue = nextReviewMs !== null && Number.isFinite(nextReviewMs) && nextReviewMs <= nowMs;
  const dueForReview = nextReviewDue || retrievability < 0.7 || masteryScore < 65;

  return {
    topic: row.topic,
    attempts,
    correct,
    accuracy,
    stability,
    difficulty,
    masteryScore,
    retrievability,
    dueForReview,
    lastPracticedAt: row.last_practiced_at,
    nextReviewAt: row.next_review_at || null,
  };
}

/**
 * Update topic_mastery rows for a student from a list of graded outcomes.
 * Each outcome: { topic, correct: boolean, selfCheck?: 'alone'|'hint'|'stuck', partial?: boolean }
 */
export async function updateTopicMastery({
  sql,
  studentId,
  outcomes,
}: UpdateTopicMasteryInput): Promise<FormattedMasteryRow[]> {
  if (!studentId || !Array.isArray(outcomes) || outcomes.length === 0) {
    return [];
  }

  const byTopic = new Map<string, MasteryOutcome[]>();
  for (const outcome of outcomes) {
    if (!outcome || typeof outcome !== 'object') continue;
    const topic = normalizeTopic(outcome.topic);
    const list = byTopic.get(topic) || [];
    list.push(outcome);
    byTopic.set(topic, list);
  }

  const sortedTopics = [...byTopic.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const nowMs = Date.now();

  return runInTx(sql, async (txSql) => {
    const updated: FormattedMasteryRow[] = [];

    for (const topic of sortedTopics) {
      const topicOutcomes = byTopic.get(topic);
      if (!topicOutcomes || topicOutcomes.length === 0) continue;

      const existingRows = await txSql`
        SELECT * FROM topic_mastery
        WHERE user_id = ${studentId} AND topic = ${topic}
        FOR UPDATE
      `;

      let currentState: MasteryStateInput = existingRows.length
        ? {
            attempts: Number(existingRows[0].attempts || 0),
            correct: Number(existingRows[0].correct || 0),
            stability: Number(existingRows[0].stability ?? 1.0),
            difficulty: Number(existingRows[0].difficulty ?? 5.0),
          }
        : {
            attempts: 0,
            correct: 0,
            stability: 1.0,
            difficulty: 5.0,
          };

      let nextState: NextMasteryState | null = null;
      for (const outcome of topicOutcomes) {
        nextState = computeNextMasteryState(currentState, outcome, nowMs);
        currentState = nextState;
      }
      if (!nextState) continue;

      const saved = await txSql`
        INSERT INTO topic_mastery (
          user_id, topic, attempts, correct, stability, difficulty, mastery_score, last_practiced_at, next_review_at
        )
        VALUES (
          ${studentId},
          ${topic},
          ${nextState.attempts},
          ${nextState.correct},
          ${nextState.stability},
          ${nextState.difficulty},
          ${nextState.masteryScore},
          ${nextState.lastPracticedAt}::timestamptz,
          ${nextState.nextReviewAt}::timestamptz
        )
        ON CONFLICT (user_id, topic)
        DO UPDATE SET
          attempts = EXCLUDED.attempts,
          correct = EXCLUDED.correct,
          stability = EXCLUDED.stability,
          difficulty = EXCLUDED.difficulty,
          mastery_score = EXCLUDED.mastery_score,
          last_practiced_at = EXCLUDED.last_practiced_at,
          next_review_at = EXCLUDED.next_review_at
        RETURNING *
      `;

      if (saved.length) {
        updated.push(formatMasteryRow(saved[0], nowMs));
      }
    }

    return updated;
  });
}

function shuffleWithCrypto<T>(list: ReadonlyArray<T>): T[] {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function isAutoGradable(row: BankPracticeRow): boolean {
  const q = row?.question;
  if (!q || typeof q !== 'object') return false;
  if (isQuestionGroup(q)) {
    const subs = Array.isArray(q.subquestions) ? q.subquestions : [];
    return (
      subs.length > 0 &&
      subs.every((sub) => Boolean(sub && typeof sub === 'object' && sub.type && sub.type !== 'open'))
    );
  }
  return Boolean(q.type && q.type !== 'open');
}

function copyLeafForPractice(q: DbRow, id: string, fallbackTopic: string): LeafQuestion {
  const topic = normalizeTopic(q.topic || fallbackTopic);
  return {
    id,
    type: q.type,
    topic,
    prompt: q.prompt,
    ...(typeof q.number === 'string' && q.number.trim() ? { number: q.number.trim() } : {}),
    ...(Array.isArray(q.options) ? { options: q.options } : {}),
    ...(Array.isArray(q.left) ? { left: q.left } : {}),
    ...(Array.isArray(q.right) ? { right: q.right } : {}),
    ...(q.visual && typeof q.visual === 'object' && !Array.isArray(q.visual) ? { visual: q.visual } : {}),
    ...(typeof q.solution === 'string' && q.solution.trim() ? { solution: q.solution } : {}),
    ...(q.answer !== undefined ? { answer: q.answer } : {}),
    ...(typeof q.correct === 'string' && q.correct.trim() ? { correct: q.correct } : {}),
    ...(typeof q.hint === 'string' && q.hint.trim() ? { hint: q.hint.trim() } : {}),
    ...(typeof q.rubric === 'string' && q.rubric.trim() ? { rubric: q.rubric.trim() } : {}),
    ...(typeof q.modelAnswer === 'string' && q.modelAnswer.trim()
      ? { modelAnswer: q.modelAnswer.trim() }
      : {}),
    ...(typeof q.maxPoints === 'number' && Number.isInteger(q.maxPoints) ? { maxPoints: q.maxPoints } : {}),
    ...(typeof q.placeholder === 'string' && q.placeholder.trim()
      ? { placeholder: q.placeholder.trim() }
      : {}),
    ...(Array.isArray(q.variables) && q.variables.length > 0 ? { variables: q.variables } : {}),
  } as LeafQuestion;
}

function pickRoundRobin(
  pool: ReadonlyArray<BankPracticeRow>,
  limit: number,
  selectedIds: Set<string>,
  preferredTopicOrder: ReadonlyArray<string> = [],
): BankPracticeRow[] {
  if (limit <= 0 || pool.length === 0) return [];
  const byTopic = new Map<string, BankPracticeRow[]>();
  for (const row of pool) {
    if (selectedIds.has(row.id)) continue;
    const topicKey = normalizeTopic(row.topic || row.question?.topic);
    const list = byTopic.get(topicKey) || [];
    list.push(row);
    byTopic.set(topicKey, list);
  }
  if (byTopic.size === 0) return [];

  for (const [key, list] of byTopic.entries()) {
    byTopic.set(key, shuffleWithCrypto(list));
  }

  const preferredLower = preferredTopicOrder.map((t) => t.toLowerCase());
  const topicKeys = [...byTopic.keys()].sort((a, b) => {
    const ia = preferredLower.indexOf(a.toLowerCase());
    const ib = preferredLower.indexOf(b.toLowerCase());
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b, 'ru');
  });

  const picked: BankPracticeRow[] = [];
  let progressed = true;
  while (picked.length < limit && progressed) {
    progressed = false;
    for (const key of topicKeys) {
      if (picked.length >= limit) break;
      const bucket = byTopic.get(key);
      if (!bucket || bucket.length === 0) continue;
      const item = bucket.shift();
      if (item && !selectedIds.has(item.id)) {
        selectedIds.add(item.id);
        picked.push(item);
        progressed = true;
      }
    }
  }
  return picked;
}

function selectPracticeRows(
  bankRows: ReadonlyArray<BankPracticeRow>,
  targetTopics: ReadonlyArray<string>,
  count: number,
  isDiagnostic: boolean,
  options: {
    autoOnly?: boolean;
    targetGrade?: number | null;
    targetTextbookId?: string | null;
    targetSectionRef?: string | null;
  } = {},
): BankPracticeRow[] {
  const autoOnly = Boolean(options.autoOnly);
  const targetGrade = typeof options.targetGrade === 'number' ? options.targetGrade : null;
  const targetTextbookId =
    typeof options.targetTextbookId === 'string' && options.targetTextbookId.trim()
      ? options.targetTextbookId.trim().toLowerCase()
      : null;
  const targetSectionRef = normalizeSectionRef(options.targetSectionRef).toLowerCase() || null;
  const selectedIds = new Set<string>();
  const picked: BankPracticeRow[] = [];

  if (targetSectionRef) {
    const sectionPool = bankRows.filter((row) => {
      if (normalizeSectionRef(row.section_ref).toLowerCase() !== targetSectionRef) return false;
      if (targetTextbookId) {
        return (
          typeof row.textbook_id === 'string' &&
          row.textbook_id.trim().toLowerCase() === targetTextbookId
        );
      }
      return true;
    });
    if (sectionPool.length > 0) {
      const secPicked = selectPracticeRows(
        sectionPool,
        targetTopics,
        count,
        isDiagnostic || targetTopics.length === 0,
        {
          autoOnly,
          targetGrade,
        },
      );
      for (const row of secPicked) {
        if (!selectedIds.has(row.id)) {
          selectedIds.add(row.id);
          picked.push(row);
        }
      }
      if (picked.length < count) {
        picked.push(
          ...pickRoundRobin(sectionPool.filter(isAutoGradable), count - picked.length, selectedIds),
        );
      }
      if (!autoOnly && picked.length < count) {
        picked.push(
          ...pickRoundRobin(
            sectionPool.filter((row) => !isAutoGradable(row)),
            count - picked.length,
            selectedIds,
          ),
        );
      }
      if (picked.length >= count) {
        return picked.slice(0, count);
      }
    }
  }

  if (targetTextbookId && picked.length < count) {
    const textbookPool = bankRows.filter(
      (row) =>
        !selectedIds.has(row.id) &&
        typeof row.textbook_id === 'string' &&
        row.textbook_id.trim().toLowerCase() === targetTextbookId,
    );
    if (textbookPool.length > 0) {
      const tbPicked = selectPracticeRows(
        textbookPool,
        targetTopics,
        count - picked.length,
        isDiagnostic,
        {
          autoOnly,
          targetGrade,
        },
      );
      for (const row of tbPicked) {
        if (!selectedIds.has(row.id)) {
          selectedIds.add(row.id);
          picked.push(row);
        }
      }
      if (picked.length >= count) {
        return picked.slice(0, count);
      }
    }
  }

  if (isDiagnostic || targetTopics.length === 0) {
    const autoPool = bankRows.filter(isAutoGradable);
    const openPool = autoOnly ? [] : bankRows.filter((row) => !isAutoGradable(row));
    if (picked.length < count) {
      picked.push(...pickRoundRobin(autoPool, count - picked.length, selectedIds));
    }
    if (picked.length < count && openPool.length > 0) {
      picked.push(...pickRoundRobin(openPool, count - picked.length, selectedIds));
    }
    return picked;
  }

  const targetLowers = targetTopics.map((t) => t.toLowerCase());
  const targetSet = new Set(targetLowers);
  const targetKeywords = [
    ...new Set(
      targetLowers
        .flatMap((t) => t.split(/[^a-z0-9а-яё]+/i))
        .map((w) => w.trim())
        .filter((w) => w.length >= 5),
    ),
  ];

  const exactMatches: BankPracticeRow[] = [];
  const softMatches: BankPracticeRow[] = [];
  const gradeMatches: BankPracticeRow[] = [];
  const otherRows: BankPracticeRow[] = [];

  for (const row of bankRows) {
    const rowTopic = normalizeTopic(row.topic || row.question?.topic).toLowerCase();
    if (targetSet.has(rowTopic)) {
      exactMatches.push(row);
    } else if (
      targetLowers.some(
        (target) =>
          target.length >= 4 &&
          rowTopic.length >= 4 &&
          (rowTopic.includes(target) || target.includes(rowTopic)),
      ) ||
      (targetKeywords.length > 0 && targetKeywords.some((kw) => rowTopic.includes(kw)))
    ) {
      softMatches.push(row);
    } else if (targetGrade !== null && row.grade === targetGrade) {
      gradeMatches.push(row);
    } else {
      otherRows.push(row);
    }
  }

  // Prioritize auto-gradable questions on target topics first for instant FSRS feedback
  if (picked.length < count) {
    picked.push(
      ...pickRoundRobin(exactMatches.filter(isAutoGradable), count - picked.length, selectedIds, targetTopics),
    );
  }
  if (picked.length < count) {
    picked.push(
      ...pickRoundRobin(softMatches.filter(isAutoGradable), count - picked.length, selectedIds, targetTopics),
    );
  }
  if (picked.length < count && gradeMatches.length > 0) {
    picked.push(
      ...pickRoundRobin(gradeMatches.filter(isAutoGradable), count - picked.length, selectedIds),
    );
  }
  if (!autoOnly && picked.length < count) {
    picked.push(
      ...pickRoundRobin(exactMatches.filter((r) => !isAutoGradable(r)), count - picked.length, selectedIds, targetTopics),
    );
  }
  if (!autoOnly && picked.length < count) {
    picked.push(
      ...pickRoundRobin(softMatches.filter((r) => !isAutoGradable(r)), count - picked.length, selectedIds, targetTopics),
    );
  }

  // Pad from other bank topics if fewer than 3 target-topic questions matched
  const minDesired = Math.min(3, count);
  if (picked.length < minDesired && otherRows.length > 0) {
    picked.push(
      ...pickRoundRobin(otherRows.filter(isAutoGradable), count - picked.length, selectedIds),
    );
    if (!autoOnly && picked.length < count) {
      picked.push(
        ...pickRoundRobin(otherRows.filter((r) => !isAutoGradable(r)), count - picked.length, selectedIds),
      );
    }
  }

  return picked;
}

function buildPracticeTitle(topics: ReadonlyArray<string>, isDiagnostic: boolean): string {
  if (isDiagnostic) return 'Диагностическая тренировка';
  if (topics.length === 1) return `Тренировка: ${topics[0]}`.slice(0, 160);
  if (topics.length === 2) return `Тренировка: ${topics[0]} и ${topics[1]}`.slice(0, 160);
  return `Тренировка по ${topics.length} темам`;
}

async function readOptionalJsonObject(c: AppContext): Promise<OptionalJsonResult> {
  const raw = await c.req.text();
  if (!raw || !raw.trim()) return { ok: true, body: {} };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, body: null };
    }
    return { ok: true, body: parsed as Record<string, unknown> };
  } catch {
    return { ok: false, body: null };
  }
}

export interface GeneratePracticeWorkoutInput {
  count?: unknown;
  topics?: unknown;
  lessonId?: string;
  lessonTitle?: string;
  textbookId?: string | null;
  sectionRef?: string | null;
  grade?: number | null;
  autoOnly?: boolean;
  starterBankPath?: string;
}

export type GeneratePracticeWorkoutResult =
  | {
      ok: true;
      assignmentId: string;
      homeworkId: string;
      title: string;
      questionCount: number;
      topics: string[];
      isDiagnostic: boolean;
    }
  | {
      ok: false;
      status: 400 | 404 | 500;
      error: string;
    };

/**
 * Generates an FSRS-targeted (or diagnostic) practice assignment for a user
 * from `question_bank`, seeding the starter bank when empty.
 */
export async function generatePracticeWorkoutForUser(
  sql: SqlClient,
  userId: string,
  {
    count: rawCount,
    topics: rawTopics,
    lessonId,
    lessonTitle,
    textbookId: rawTextbookId = null,
    sectionRef: rawSectionRef = null,
    grade: targetGrade = null,
    autoOnly = false,
    starterBankPath,
  }: GeneratePracticeWorkoutInput = {},
): Promise<GeneratePracticeWorkoutResult> {
  let count = lessonTitle ? 4 : 5;
  if (rawCount !== undefined && rawCount !== null) {
    const num = Number(rawCount);
    if (!Number.isFinite(num)) {
      return { ok: false, status: 400, error: 'Количество заданий должно быть числом от 3 до 10' };
    }
    count = clamp(Math.round(num), 3, 10);
  }

  const requestedTopics: string[] = [];
  if (rawTopics !== undefined && rawTopics !== null) {
    if (!Array.isArray(rawTopics)) {
      return { ok: false, status: 400, error: 'Поле topics должно быть списком тем' };
    }
    const seen = new Set<string>();
    for (const rawTopic of rawTopics) {
      if (typeof rawTopic !== 'string') continue;
      const clean = rawTopic.trim().slice(0, 60);
      const key = clean.toLowerCase();
      if (clean && !seen.has(key)) {
        seen.add(key);
        requestedTopics.push(clean);
        if (requestedTopics.length >= 10) break;
      }
    }
  }

  await seedStarterBankIfEmpty(
    sql,
    starterBankPath !== undefined ? { bankPath: starterBankPath } : {},
  );

  const targetTextbookId =
    typeof rawTextbookId === 'string' && rawTextbookId.trim()
      ? rawTextbookId.trim().toLowerCase()
      : null;
  const targetSectionRef = normalizeSectionRef(rawSectionRef) || null;

  let targetTopics = requestedTopics;
  let isDiagnostic = false;

  if (targetTopics.length === 0 && !lessonTitle && !targetSectionRef) {
    const masteryRows = await sql`
      SELECT * FROM topic_mastery
      WHERE user_id = ${userId}
    `;
    if (masteryRows.length === 0) {
      isDiagnostic = true;
    } else {
      const nowMs = Date.now();
      const ranked = masteryRows
        .map((row) => formatMasteryRow(row, nowMs))
        .sort((a, b) => {
          if (a.dueForReview !== b.dueForReview) return a.dueForReview ? -1 : 1;
          if (a.masteryScore !== b.masteryScore) return a.masteryScore - b.masteryScore;
          if (a.retrievability !== b.retrievability) return a.retrievability - b.retrievability;
          return a.topic.localeCompare(b.topic, 'ru');
        });
      const dueOnly = ranked.filter((row) => row.dueForReview);
      const focus = (dueOnly.length > 0 ? dueOnly : ranked).slice(0, 3);
      targetTopics = focus.map((row) => row.topic);
    }
  }

  const bankById = new Map<string, BankPracticeRow>();
  const addCandidates = (rows: ReadonlyArray<BankPracticeRow>) => {
    for (const row of rows) {
      if (!bankById.has(row.id)) bankById.set(row.id, row);
    }
  };

  if (targetTextbookId && targetSectionRef) {
    const sectionRows = await sql<BankPracticeRow>`
      SELECT id, topic, grade, subject, textbook_id, section_ref, difficulty, question
      FROM question_bank
      WHERE LOWER(textbook_id) = ${targetTextbookId}
        AND LOWER(REGEXP_REPLACE(BTRIM(COALESCE(section_ref, '')), '\s+', ' ', 'g')) = LOWER(${targetSectionRef})
      ORDER BY CASE WHEN COALESCE(question->>'type', '') <> 'open' THEN 0 ELSE 1 END ASC, difficulty ASC, id ASC
      LIMIT 300
    `;
    addCandidates(sectionRows);
  } else if (targetSectionRef) {
    const sectionRows = await sql<BankPracticeRow>`
      SELECT id, topic, grade, subject, textbook_id, section_ref, difficulty, question
      FROM question_bank
      WHERE LOWER(REGEXP_REPLACE(BTRIM(COALESCE(section_ref, '')), '\s+', ' ', 'g')) = LOWER(${targetSectionRef})
      ORDER BY CASE WHEN COALESCE(question->>'type', '') <> 'open' THEN 0 ELSE 1 END ASC, difficulty ASC, id ASC
      LIMIT 300
    `;
    addCandidates(sectionRows);
  }

  if (targetTextbookId) {
    const textbookRows = await sql<BankPracticeRow>`
      SELECT id, topic, grade, subject, textbook_id, section_ref, difficulty, question
      FROM question_bank
      WHERE LOWER(textbook_id) = ${targetTextbookId}
      ORDER BY CASE WHEN COALESCE(question->>'type', '') <> 'open' THEN 0 ELSE 1 END ASC, difficulty ASC, id ASC
      LIMIT 300
    `;
    addCandidates(textbookRows);
  }

  if (targetTopics.length > 0) {
    const lowerTargets = targetTopics.map((t) => t.toLowerCase());
    const keywordPatterns = [
      ...new Set(
        lowerTargets
          .flatMap((t) => [t, ...t.split(/[^a-z0-9а-яё]+/i)])
          .map((token) => token.trim())
          .filter((token) => token.length >= 4)
          .slice(0, 8),
      ),
    ].map((token) => `%${token}%`);

    const exactRows = await sql<BankPracticeRow>`
      SELECT id, topic, grade, subject, textbook_id, section_ref, difficulty, question
      FROM question_bank
      WHERE LOWER(topic) = ANY(${lowerTargets}::text[])
      ORDER BY CASE WHEN COALESCE(question->>'type', '') <> 'open' THEN 0 ELSE 1 END ASC, difficulty ASC, id ASC
      LIMIT 300
    `;
    addCandidates(exactRows);

    if (bankById.size < count * 3 && keywordPatterns.length > 0) {
      const softRows = await sql<BankPracticeRow>`
        SELECT id, topic, grade, subject, textbook_id, section_ref, difficulty, question
        FROM question_bank
        WHERE LOWER(topic) LIKE ANY(${keywordPatterns}::text[])
        ORDER BY CASE WHEN COALESCE(question->>'type', '') <> 'open' THEN 0 ELSE 1 END ASC, difficulty ASC, id ASC
        LIMIT 250
      `;
      addCandidates(softRows);
    }
  }

  if (targetGrade !== null && bankById.size < count * 3) {
    const gradeRows = await sql<BankPracticeRow>`
      SELECT id, topic, grade, subject, textbook_id, section_ref, difficulty, question
      FROM question_bank
      WHERE grade = ${targetGrade}
      ORDER BY CASE WHEN COALESCE(question->>'type', '') <> 'open' THEN 0 ELSE 1 END ASC, difficulty ASC, id ASC
      LIMIT 200
    `;
    addCandidates(gradeRows);
  }

  if (bankById.size < Math.max(count * 3, 20)) {
    const fallbackRows = await sql<BankPracticeRow>`
      SELECT id, topic, grade, subject, textbook_id, section_ref, difficulty, question
      FROM question_bank
      ORDER BY CASE WHEN COALESCE(question->>'type', '') <> 'open' THEN 0 ELSE 1 END ASC, difficulty ASC, id ASC
      LIMIT 500
    `;
    addCandidates(fallbackRows);
  }

  const bankRows = [...bankById.values()];
  if (!bankRows.length) {
    return { ok: false, status: 404, error: 'В банке заданий пока нет подходящих задач' };
  }

  const chosenRows = selectPracticeRows(bankRows, targetTopics, count, isDiagnostic, {
    autoOnly,
    targetGrade,
    targetTextbookId,
    targetSectionRef,
  });
  if (!chosenRows.length) {
    return { ok: false, status: 404, error: 'Не удалось подобрать задания для тренировки' };
  }

  const bankItemIds: Record<string, string> = {};
  const questions: HomeworkQuestion[] = chosenRows.map((row, index) => {
    const q: DbRow = row.question || {};
    const topic = normalizeTopic(row.topic || q.topic);
    const qId = `q${index + 1}`;
    bankItemIds[qId] = row.id;
    if (isQuestionGroup(q)) {
      const rawSubs = Array.isArray(q.subquestions) ? q.subquestions : [];
      return {
        id: qId,
        type: 'group',
        topic,
        prompt: q.prompt,
        ...(typeof q.hint === 'string' && q.hint.trim() ? { hint: q.hint.trim() } : {}),
        ...(q.visual && typeof q.visual === 'object' && !Array.isArray(q.visual) ? { visual: q.visual } : {}),
        ...(typeof q.solution === 'string' && q.solution.trim() ? { solution: q.solution } : {}),
        subquestions: rawSubs.map((sub: DbRow, subIdx: number) => {
          const subId = `${qId}_${subIdx + 1}`;
          bankItemIds[subId] = row.id;
          return copyLeafForPractice(sub || {}, subId, topic);
        }),
      };
    }
    return copyLeafForPractice(q, qId, topic);
  });

  const selectedTopics = [...new Set(questions.map((q) => normalizeTopic(q.topic)))];
  const cleanLessonTitle = typeof lessonTitle === 'string' ? lessonTitle.trim() : '';
  const title = cleanLessonTitle
    ? `Мини-тест: ${cleanLessonTitle}`.slice(0, 160)
    : targetSectionRef
      ? `Тренировка: ${targetSectionRef}`.slice(0, 160)
      : buildPracticeTitle(selectedTopics, isDiagnostic);
  const description = cleanLessonTitle
    ? `Короткий тест с автопроверкой по уроку «${cleanLessonTitle}».`
    : targetSectionRef
      ? `Подборка заданий по разделу «${targetSectionRef}».`
      : isDiagnostic
        ? 'Подборка заданий из разных тем для первичной оценки уровня.'
        : `Персональная тренировка по темам: ${selectedTopics.join(', ')}.`;

  const hwData = {
    title,
    description,
    questions,
    practiceMeta: {
      lessonId: typeof lessonId === 'string' && lessonId.trim() ? lessonId.trim() : null,
      lessonTitle: cleanLessonTitle || null,
      textbookId: targetTextbookId,
      sectionRef: targetSectionRef,
      requestedTopics: targetTopics,
      bankItemIds,
    },
  };
  const validationError = validateHomework(hwData);
  if (validationError) {
    return { ok: false, status: 500, error: validationError };
  }

  const flatLeaves = flattenQuestions(questions);
  const hasOpen = flatLeaves.some((q) => q.type === 'open');
  const hasAuto = flatLeaves.some((q) => q.type !== 'open');
  const gradingMode = hasOpen && hasAuto ? 'mixed' : hasOpen ? 'manual' : 'auto';

  const homeworkId = `prac-${randomBytes(8).toString('hex')}`;
  const assignmentId = randomUUID();

  await runInTx(sql, async (txSql) => {
    await txSql`
      INSERT INTO homework (id, title, data, grading_mode, allow_attachments, created_by)
      VALUES (${homeworkId}, ${title}, ${JSON.stringify(hwData)}::jsonb, ${gradingMode}, ${hasOpen}, ${userId})
    `;
    await txSql`
      INSERT INTO assignments (
        id, student_id, homework_id, teacher_id, title_override,
        max_attempts, status, show_answers_after_review, source_kind
      )
      VALUES (
        ${assignmentId},
        ${userId},
        ${homeworkId},
        ${null},
        ${''},
        3,
        'todo',
        true,
        'fsrs_practice'
      )
    `;
  });

  return {
    ok: true,
    assignmentId,
    homeworkId,
    title,
    questionCount: questions.length,
    topics: selectedTopics,
    isDiagnostic,
  };
}

export function registerMasteryRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, auth, checkAccess } = deps;
  const { requireUser, requireRole } = auth;
  const practiceLimiter = rateLimit({ windowMs: 5 * 60_000, max: 30 });

  // GET /api/me/mastery
  app.get('/api/me/mastery', requireUser, async (c) => {
    const user = c.get('user');
    if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
    const rows = await sql`
      SELECT * FROM topic_mastery
      WHERE user_id = ${user.id}
      ORDER BY mastery_score ASC, topic ASC
    `;
    const nowMs = Date.now();
    return c.json({ topics: rows.map((row) => formatMasteryRow(row, nowMs)) });
  });

  // POST /api/me/practice/generate
  app.post('/api/me/practice/generate', practiceLimiter, requireUser, async (c) => {
    const user = c.get('user');
    if (!user) {
      return c.json({ error: 'Войдите под учётной записью для запуска тренировки' }, 401);
    }

    const parsedBody = await readOptionalJsonObject(c);
    if (!parsedBody.ok) {
      return c.json({ error: 'Некорректные данные' }, 400);
    }
    const body = parsedBody.body;

    let lessonId: string | undefined;
    let lessonTitle: string | undefined;
    let lessonGrade: number | null = null;
    let textbookId: string | null = null;
    let sectionRef: string | null = null;
    let resolvedTopics = body.topics;
    const autoOnly = Boolean(body.autoOnly);

    if (body.textbookId !== undefined && body.textbookId !== null && body.textbookId !== '') {
      if (typeof body.textbookId !== 'string') {
        return c.json({ error: 'Некорректный идентификатор учебника' }, 400);
      }
      const cleanTb = body.textbookId.trim().toLowerCase();
      if (cleanTb && !TEXTBOOK_ID_RE.test(cleanTb)) {
        return c.json({ error: 'Некорректный идентификатор учебника' }, 400);
      }
      textbookId = cleanTb || null;
    }

    if (body.sectionRef !== undefined && body.sectionRef !== null && body.sectionRef !== '') {
      if (typeof body.sectionRef !== 'string') {
        return c.json({ error: 'Некорректный раздел учебника' }, 400);
      }
      const trimmedSec = body.sectionRef.trim();
      if (trimmedSec.length > 200) {
        return c.json({ error: 'Раздел учебника не должен превышать 200 символов' }, 400);
      }
      sectionRef = normalizeSectionRef(trimmedSec) || null;
    }

    if (typeof body.lessonId === 'string' && body.lessonId.trim()) {
      lessonId = body.lessonId.trim();
      const allowed = await checkAccess({ sql, user, scopeType: 'lesson', scopeId: lessonId });
      if (!allowed) {
        return c.json({ error: 'Нет доступа к этому уроку' }, 403);
      }
      const noteRows = await sql<{ id: string; title: string; topic: string; grade: number | null }>`
        SELECT id, title, topic, grade FROM notes WHERE id = ${lessonId} LIMIT 1
      `;
      if (!noteRows.length) {
        return c.json({ error: 'Урок не найден' }, 404);
      }
      lessonTitle = noteRows[0].title;
      lessonGrade = typeof noteRows[0].grade === 'number' ? noteRows[0].grade : null;
      if (resolvedTopics === undefined || resolvedTopics === null) {
        const derivedTopics = [noteRows[0].topic, noteRows[0].title]
          .map((t) => (typeof t === 'string' ? t.trim() : ''))
          .filter(Boolean);
        resolvedTopics = derivedTopics;
      }
    }

    const result = await generatePracticeWorkoutForUser(sql, user.id, {
      count: body.count,
      topics: resolvedTopics,
      lessonId,
      lessonTitle,
      textbookId,
      sectionRef,
      grade: lessonGrade,
      autoOnly: autoOnly || Boolean(lessonTitle),
      starterBankPath: deps.starterBankPath,
    });
    if (!result.ok) {
      return c.json({ error: result.error }, result.status);
    }

    return c.json(
      {
        ok: true,
        assignmentId: result.assignmentId,
        homeworkId: result.homeworkId,
        title: result.title,
        topics: result.topics,
        questionCount: result.questionCount,
      },
      201,
    );
  });

  // POST /api/me/practice/feedback — student flags an off-topic question in an auto-generated test
  app.post('/api/me/practice/feedback', practiceLimiter, requireUser, async (c) => {
    const user = c.get('user');
    if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);

    const parsedBody = await readOptionalJsonObject(c);
    if (!parsedBody.ok) return c.json({ error: 'Некорректные данные' }, 400);
    const body = parsedBody.body;

    const homeworkId = typeof body.homeworkId === 'string' ? body.homeworkId.trim() : '';
    const questionId = typeof body.questionId === 'string' ? body.questionId.trim() : '';
    const assignmentId =
      typeof body.assignmentId === 'string' && body.assignmentId.trim()
        ? body.assignmentId.trim()
        : null;
    const submissionId =
      typeof body.submissionId === 'string' && body.submissionId.trim()
        ? body.submissionId.trim()
        : null;
    const rawReason = typeof body.reason === 'string' ? body.reason.trim() : 'off_topic';
    const reason = rawReason === 'bad_question' ? 'bad_question' : 'off_topic';
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : '';

    if (!homeworkId || !questionId || !homeworkId.startsWith('prac-')) {
      return c.json({ error: 'Можно отмечать только задания из автосгенерированных тестов' }, 400);
    }

    const hwRows = await sql<{ id: string; title: string; data: DbRow; created_by: string | null }>`
      SELECT id, title, data, created_by
      FROM homework
      WHERE id = ${homeworkId}
      LIMIT 1
    `;
    if (!hwRows.length) return c.json({ error: 'Тест не найден' }, 404);
    const hwRow = hwRows[0];

    const isStaff = user.role === 'admin' || user.role === 'teacher';
    if (!isStaff && hwRow.created_by !== user.id) {
      const assigned = await sql<{ id: string }>`
        SELECT id FROM assignments
        WHERE homework_id = ${homeworkId} AND student_id = ${user.id}
        LIMIT 1
      `;
      if (!assigned.length) {
        return c.json({ error: 'Нет доступа к этому тесту' }, 403);
      }
    }

    const hwData = hwRow.data || {};
    const flatQuestions = flattenQuestions(hwData);
    const matchedQuestion = flatQuestions.find((q) => q.id === questionId);
    if (!matchedQuestion) {
      return c.json({ error: 'Задание не найдено в этом тесте' }, 404);
    }

    const practiceMeta =
      hwData.practiceMeta && typeof hwData.practiceMeta === 'object' && !Array.isArray(hwData.practiceMeta)
        ? (hwData.practiceMeta as Record<string, unknown>)
        : {};
    const bankItemIds =
      practiceMeta.bankItemIds &&
      typeof practiceMeta.bankItemIds === 'object' &&
      !Array.isArray(practiceMeta.bankItemIds)
        ? (practiceMeta.bankItemIds as Record<string, unknown>)
        : {};
    const bankItemId =
      typeof bankItemIds[questionId] === 'string' ? String(bankItemIds[questionId]) : null;
    const lessonId =
      typeof practiceMeta.lessonId === 'string' && practiceMeta.lessonId.trim()
        ? practiceMeta.lessonId.trim()
        : null;
    const lessonTitle =
      typeof practiceMeta.lessonTitle === 'string' && practiceMeta.lessonTitle.trim()
        ? practiceMeta.lessonTitle.trim()
        : hwRow.title;
    const requestedTopics = Array.isArray(practiceMeta.requestedTopics)
      ? practiceMeta.requestedTopics
          .filter((t): t is string => typeof t === 'string' && Boolean(t.trim()))
          .join(', ')
          .slice(0, 200)
      : '';
    const questionTopic =
      typeof matchedQuestion.topic === 'string' ? matchedQuestion.topic.slice(0, 120) : '';
    const questionPrompt =
      typeof matchedQuestion.prompt === 'string' ? matchedQuestion.prompt.slice(0, 600) : '';

    const id = randomUUID();
    const inserted = await sql<{ id: string }>`
      INSERT INTO practice_question_feedback (
        id, user_id, homework_id, assignment_id, submission_id, question_id,
        bank_item_id, lesson_id, lesson_title, expected_topic,
        question_topic, question_prompt, reason, note
      )
      VALUES (
        ${id},
        ${user.id},
        ${homeworkId},
        ${assignmentId},
        ${submissionId},
        ${questionId},
        ${bankItemId},
        ${lessonId},
        ${lessonTitle},
        ${requestedTopics},
        ${questionTopic},
        ${questionPrompt},
        ${reason},
        ${note}
      )
      ON CONFLICT (user_id, homework_id, question_id)
      WHERE user_id IS NOT NULL
      DO UPDATE SET
        reason = EXCLUDED.reason,
        note = EXCLUDED.note,
        submission_id = COALESCE(EXCLUDED.submission_id, practice_question_feedback.submission_id),
        created_at = now()
      RETURNING id
    `;

    return c.json({ ok: true, id: inserted[0]?.id ?? id, recorded: true }, 201);
  });

  // GET /api/teacher/practice-feedback — staff inspection of off-topic flags
  app.get('/api/teacher/practice-feedback', requireRole('teacher', 'admin'), async (c) => {
    const rows = await sql`
      SELECT f.*, u.full_name AS student_name
      FROM practice_question_feedback f
      LEFT JOIN users u ON u.id = f.user_id
      ORDER BY f.created_at DESC
      LIMIT 100
    `;
    return c.json({
      items: rows.map((row) => ({
        id: String(row.id),
        userId: row.user_id ? String(row.user_id) : null,
        studentName: typeof row.student_name === 'string' ? row.student_name : '',
        homeworkId: String(row.homework_id),
        assignmentId: row.assignment_id ? String(row.assignment_id) : null,
        submissionId: row.submission_id ? String(row.submission_id) : null,
        questionId: String(row.question_id),
        bankItemId: row.bank_item_id ? String(row.bank_item_id) : null,
        lessonId: row.lesson_id ? String(row.lesson_id) : null,
        lessonTitle: typeof row.lesson_title === 'string' ? row.lesson_title : '',
        expectedTopic: typeof row.expected_topic === 'string' ? row.expected_topic : '',
        questionTopic: typeof row.question_topic === 'string' ? row.question_topic : '',
        questionPrompt: typeof row.question_prompt === 'string' ? row.question_prompt : '',
        reason: typeof row.reason === 'string' ? row.reason : 'off_topic',
        note: typeof row.note === 'string' ? row.note : '',
        createdAt: row.created_at,
      })),
    });
  });

  // GET /api/teacher/students/:id/mastery
  app.get('/api/teacher/students/:id/mastery', requireRole('teacher', 'admin'), async (c) => {
    const studentId = c.req.param('id');
    const user = c.get('user');
    const isAdminSecret = Boolean(c.get('isAdminSecret'));

    const allowed = await canAccessStudent(sql, user, studentId, { isAdminSecret });
    if (!allowed) {
      return c.json({ error: 'Нет доступа к этому ученику' }, 403);
    }

    const userRows = await sql`
      SELECT id FROM users WHERE id = ${studentId} AND role = 'student' LIMIT 1
    `;
    if (!userRows.length) {
      return c.json({ error: 'Ученик не найден' }, 404);
    }

    const rows = await sql`
      SELECT * FROM topic_mastery
      WHERE user_id = ${studentId}
      ORDER BY mastery_score ASC, topic ASC
    `;
    const nowMs = Date.now();
    return c.json({ topics: rows.map((row) => formatMasteryRow(row, nowMs)) });
  });
}
