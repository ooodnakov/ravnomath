import { runInTx } from '../shared/http.js';
import { canAccessStudent } from './auth.js';

const NO_TOPIC = 'Без темы';
const DAY_MS = 86_400_000;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function round(value, decimals = 2) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function normalizeTopic(topic) {
  return typeof topic === 'string' && topic.trim() ? topic.trim().slice(0, 60) : NO_TOPIC;
}

/**
 * Pure DSR-inspired state transition for a single practice/review outcome.
 */
export function computeNextMasteryState(current, outcome, nowMs = Date.now()) {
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
export function formatMasteryRow(row, nowMs = Date.now()) {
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
export async function updateTopicMastery({ sql, studentId, outcomes }) {
  if (!studentId || !Array.isArray(outcomes) || outcomes.length === 0) {
    return [];
  }

  const byTopic = new Map();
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
    const updated = [];

    for (const topic of sortedTopics) {
      const topicOutcomes = byTopic.get(topic);
      const existingRows = await txSql`
        SELECT * FROM topic_mastery
        WHERE user_id = ${studentId} AND topic = ${topic}
        FOR UPDATE
      `;

      let state = existingRows.length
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

      for (const outcome of topicOutcomes) {
        state = computeNextMasteryState(state, outcome, nowMs);
      }

      const saved = await txSql`
        INSERT INTO topic_mastery (
          user_id, topic, attempts, correct, stability, difficulty, mastery_score, last_practiced_at, next_review_at
        )
        VALUES (
          ${studentId},
          ${topic},
          ${state.attempts},
          ${state.correct},
          ${state.stability},
          ${state.difficulty},
          ${state.masteryScore},
          ${state.lastPracticedAt}::timestamptz,
          ${state.nextReviewAt}::timestamptz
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

export function registerMasteryRoutes(app, deps) {
  const { sql, auth } = deps;
  const { requireUser, requireRole } = auth;

  // GET /api/me/mastery
  app.get('/api/me/mastery', requireUser, async (c) => {
    const user = c.get('user');
    const rows = await sql`
      SELECT * FROM topic_mastery
      WHERE user_id = ${user.id}
      ORDER BY mastery_score ASC, topic ASC
    `;
    const nowMs = Date.now();
    return c.json({ topics: rows.map((row) => formatMasteryRow(row, nowMs)) });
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
