import type { Hono } from 'hono';
import { toIsoOrNull } from '../../shared/contracts/common.ts';
import type { AppDeps, AppEnv, AuthUser, DbRow, SqlClient } from '../types.ts';
import { getUnreadTotal } from './chat.ts';

const SHORT_MONTHS = [
  'янв',
  'фев',
  'мар',
  'апр',
  'мая',
  'июн',
  'июл',
  'авг',
  'сен',
  'окт',
  'ноя',
  'дек',
];

function utcDayKey(input: Date | string): string | null {
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return null;
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatDayLabel(dayKey: string): string {
  const parts = dayKey.split('-');
  if (parts.length !== 3) return dayKey;
  const m = Number(parts[1]) - 1;
  const d = Number(parts[2]);
  return `${d} ${SHORT_MONTHS[m] ?? ''}`.trim();
}

function buildRecentDayKeys(days: number): string[] {
  const out: string[] = [];
  const now = new Date();
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  for (let i = days - 1; i >= 0; i -= 1) {
    const dt = new Date(todayUtc - i * 86_400_000);
    const key = utcDayKey(dt);
    if (key) out.push(key);
  }
  return out;
}

function computeStreakDays(activeDayKeys: ReadonlySet<string>): number {
  const now = new Date();
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const todayKey = utcDayKey(new Date(todayUtc))!;
  const yesterdayKey = utcDayKey(new Date(todayUtc - 86_400_000))!;

  let cursorMs: number;
  if (activeDayKeys.has(todayKey)) {
    cursorMs = todayUtc;
  } else if (activeDayKeys.has(yesterdayKey)) {
    cursorMs = todayUtc - 86_400_000;
  } else {
    return 0;
  }

  let streak = 0;
  for (let i = 0; i < 365; i += 1) {
    const key = utcDayKey(new Date(cursorMs - i * 86_400_000));
    if (!key || !activeDayKeys.has(key)) break;
    streak += 1;
  }
  return streak;
}

function parseDaysParam(raw: string | undefined): 7 | 30 | 90 {
  if (raw === '7') return 7;
  if (raw === '90') return 90;
  return 30;
}

function submissionPct(row: DbRow): number | null {
  const score = row.score !== null && row.score !== undefined ? Number(row.score) : Number.NaN;
  const maxScore =
    row.max_score !== null && row.max_score !== undefined ? Number(row.max_score) : Number.NaN;
  if (!Number.isFinite(score) || !Number.isFinite(maxScore) || maxScore <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((score / maxScore) * 100)));
}

async function resolveScopedStudentIds(
  sql: SqlClient,
  userId: string,
  isAdmin: boolean,
): Promise<string[] | null> {
  if (isAdmin) return null; // null = platform-wide
  const rows = await sql<{ student_id: string }>`
    SELECT ts.student_id
    FROM teacher_students ts
    JOIN users u ON u.id = ts.student_id
    WHERE ts.teacher_id = ${userId} AND u.role = 'student'
  `;
  return rows.map((r) => String(r.student_id));
}

export function registerAnalyticsRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, auth } = deps;
  const { requireUser, requireRole } = auth;
  const staffOnly = requireRole('teacher', 'admin');

  // GET /api/me/dashboard — personalized student overview & charts
  app.get('/api/me/dashboard', requireUser, async (c) => {
    const user = c.get('user')!;
    const since90Iso = new Date(Date.now() - 90 * 86_400_000).toISOString();

    const [
      assignmentRows,
      submissionRows,
      lessonRows,
      masteryRows,
      enrollmentRows,
      recentLessonRows,
    ] = await Promise.all([
      sql`
        SELECT id, status, due_at
        FROM assignments
        WHERE student_id = ${user.id}
          AND archived_at IS NULL
      `,
      sql`
        SELECT
          s.id,
          s.status,
          COALESCE(s.manual_score, s.auto_score) AS score,
          s.max_score,
          s.created_at AS submitted_at,
          COALESCE(h.title, s.homework_id, 'Работа') AS title
        FROM submissions s
        LEFT JOIN homework h ON h.id = s.homework_id
        WHERE s.student_id = ${user.id}
        ORDER BY s.created_at DESC, s.id DESC
        LIMIT 200
      `,
      sql`
        SELECT lesson_id, status, updated_at
        FROM lesson_progress
        WHERE user_id = ${user.id}
      `,
      sql`
        SELECT topic, mastery_score, attempts, next_review_at
        FROM topic_mastery
        WHERE user_id = ${user.id}
        ORDER BY mastery_score ASC, attempts DESC
      `,
      sql`
        SELECT COUNT(*)::int AS cnt
        FROM enrollments
        WHERE user_id = ${user.id} AND status = 'active'
      `,
      sql`
        SELECT lp.lesson_id, lp.status, lp.updated_at, n.title, n.topic
        FROM lesson_progress lp
        JOIN notes n ON n.id = lp.lesson_id
        WHERE lp.user_id = ${user.id}
        ORDER BY lp.updated_at DESC
        LIMIT 4
      `,
    ]);

    let reviewedCount = 0;
    let pendingCount = 0;
    let needsRevisionCount = 0;
    let todoCount = 0;
    for (const a of assignmentRows) {
      const st = String(a.status || '');
      if (st === 'reviewed') reviewedCount += 1;
      else if (st === 'needs_revision' || st === 'revision') needsRevisionCount += 1;
      else if (st === 'submitted' || st === 'in_review') pendingCount += 1;
      else todoCount += 1;
    }

    const completedLessons = lessonRows.filter((r) => r.status === 'completed').length;
    const totalEnrolledCourses = Number(enrollmentRows[0]?.cnt || 0);

    // Build 14-day activity series + 90-day streak set
    const activeDaySet = new Set<string>();
    const subByDay = new Map<string, number>();
    const lessonByDay = new Map<string, number>();

    const scoreHistory: Array<{
      submissionId: string;
      title: string;
      submittedAt: string;
      score: number;
      maxScore: number;
      pct: number;
    }> = [];

    const pcts: number[] = [];

    for (const s of submissionRows) {
      const submittedIso = toIsoOrNull(s.submitted_at);
      if (submittedIso) {
        const key = utcDayKey(submittedIso);
        if (key) {
          if (submittedIso >= since90Iso) activeDaySet.add(key);
          subByDay.set(key, (subByDay.get(key) ?? 0) + 1);
        }
      }
      if (s.status === 'reviewed') {
        const pct = submissionPct(s);
        if (pct !== null) {
          pcts.push(pct);
          if (scoreHistory.length < 10 && submittedIso) {
            scoreHistory.push({
              submissionId: String(s.id),
              title: String(s.title ?? 'Работа'),
              submittedAt: submittedIso,
              score: Number(s.score),
              maxScore: Number(s.max_score),
              pct,
            });
          }
        }
      }
    }
    scoreHistory.reverse();

    for (const l of lessonRows) {
      if (l.status !== 'completed') continue;
      const updatedIso = toIsoOrNull(l.updated_at);
      if (!updatedIso) continue;
      const key = utcDayKey(updatedIso);
      if (key) {
        if (updatedIso >= since90Iso) activeDaySet.add(key);
        lessonByDay.set(key, (lessonByDay.get(key) ?? 0) + 1);
      }
    }

    const dayKeys14 = buildRecentDayKeys(14);
    const activitySeries = dayKeys14.map((date) => {
      const submissions = subByDay.get(date) ?? 0;
      const lessons = lessonByDay.get(date) ?? 0;
      return {
        date,
        label: formatDayLabel(date),
        submissions,
        lessons,
        total: submissions + lessons,
      };
    });
    const activeDays14 = activitySeries.filter((d) => d.total > 0).length;
    const streakDays = computeStreakDays(activeDaySet);

    const nowMs = Date.now();
    let dueTopicsCount = 0;
    let masterySum = 0;
    const weakTopics: Array<{
      topic: string;
      masteryPct: number;
      dueForReview: boolean;
      attempts: number;
    }> = [];

    for (const m of masteryRows) {
      const score = Number(m.mastery_score || 0);
      const masteryPct = Math.max(0, Math.min(100, Math.round(score)));
      masterySum += masteryPct;
      const nextReviewIso = toIsoOrNull(m.next_review_at);
      const dueForReview = Boolean(nextReviewIso && Date.parse(nextReviewIso) <= nowMs);
      if (dueForReview) dueTopicsCount += 1;
      if (weakTopics.length < 5) {
        weakTopics.push({
          topic: String(m.topic),
          masteryPct,
          dueForReview,
          attempts: Number(m.attempts || 0),
        });
      }
    }

    const avgMasteryPct =
      masteryRows.length > 0 ? Math.round(masterySum / masteryRows.length) : null;
    const avgScorePct =
      pcts.length > 0 ? Math.round(pcts.reduce((sum, p) => sum + p, 0) / pcts.length) : null;

    const recentLessons = recentLessonRows.map((r) => ({
      id: String(r.lesson_id),
      title: String(r.title ?? ''),
      topic: String(r.topic ?? ''),
      status: String(r.status ?? 'reading'),
      updatedAt: toIsoOrNull(r.updated_at),
    }));

    return c.json(
      {
        summary: {
          completedLessons,
          totalEnrolledCourses,
          reviewedCount,
          pendingCount,
          needsRevisionCount,
          todoCount,
          avgScorePct,
          streakDays,
          activeDays14,
          dueTopicsCount,
          avgMasteryPct,
          trackedTopicsCount: masteryRows.length,
        },
        activitySeries,
        scoreHistory,
        weakTopics,
        recentLessons,
      },
      200,
    );
  });

  // GET /api/teacher/analytics?days=7|30|90 — teacher/admin dashboard with charts
  app.get('/api/teacher/analytics', staffOnly, async (c) => {
    const user = c.get('user') ?? null;
    const isAdmin = Boolean(c.get('isAdminSecret')) || user?.role === 'admin';
    if (!isAdmin && !user) {
      return c.json({ error: 'Требуется вход в систему' }, 401);
    }
    const days = parseDaysParam(c.req.query('days'));
    const payload = await buildTeacherAnalytics({
      sql,
      teacherId: user?.id ?? '',
      isAdmin,
      days,
    });
    return c.json(payload, 200);
  });
}

export interface TeacherAnalyticsInput {
  sql: SqlClient;
  teacherId: string;
  isAdmin: boolean;
  days: 7 | 30 | 90;
}

export async function buildTeacherAnalytics({
  sql,
  teacherId,
  isAdmin,
  days: rawDays,
}: TeacherAnalyticsInput) {
  const days = parseDaysParam(String(rawDays));
  const user = teacherId
    ? ({ id: teacherId, role: isAdmin ? 'admin' : 'teacher' } as unknown as AuthUser)
    : null;
  const sinceIso = new Date(Date.now() - days * 86_400_000).toISOString();

    const scopedIds = await resolveScopedStudentIds(sql, user?.id ?? '', isAdmin);
    const hasNoScopedStudents = scopedIds !== null && scopedIds.length === 0;

    const [
      studentUsersRows,
      teacherCountRows,
      submissionRows,
      periodLessonRows,
      periodChatRows,
      unreadMessages,
      masteryRows,
      notesByGradeRows,
      bankByGradeRows,
      courseStatsRows,
      enrollmentCountRows,
    ] = await Promise.all([
      scopedIds === null
        ? sql`
            SELECT id, full_name, grade, active, created_at
            FROM users
            WHERE role = 'student'
          `
        : hasNoScopedStudents
          ? Promise.resolve([] as DbRow[])
          : sql`
              SELECT id, full_name, grade, active, created_at
              FROM users
              WHERE id = ANY(${scopedIds}::text[])
            `,
      isAdmin
        ? sql`SELECT COUNT(*)::int AS cnt FROM users WHERE role IN ('teacher', 'admin')`
        : Promise.resolve([{ cnt: 1 }] as DbRow[]),
      scopedIds === null
        ? sql`
            SELECT
              s.id,
              s.student_id,
              s.status,
              COALESCE(s.manual_score, s.auto_score) AS score,
              s.max_score,
              s.created_at AS submitted_at,
              s.reviewed_at,
              COALESCE(h.grading_mode, 'manual') AS grading_mode
            FROM submissions s
            LEFT JOIN homework h ON h.id = s.homework_id
            WHERE s.student_id IS NOT NULL
          `
        : hasNoScopedStudents
          ? Promise.resolve([] as DbRow[])
          : sql`
              SELECT
                s.id,
                s.student_id,
                s.status,
                COALESCE(s.manual_score, s.auto_score) AS score,
                s.max_score,
                s.created_at AS submitted_at,
                s.reviewed_at,
                COALESCE(h.grading_mode, 'manual') AS grading_mode
              FROM submissions s
              LEFT JOIN homework h ON h.id = s.homework_id
              WHERE s.student_id = ANY(${scopedIds}::text[])
            `,
      scopedIds === null
        ? sql`
            SELECT user_id, updated_at
            FROM lesson_progress
            WHERE status = 'completed' AND updated_at >= ${sinceIso}::timestamptz
          `
        : hasNoScopedStudents
          ? Promise.resolve([] as DbRow[])
          : sql`
              SELECT user_id, updated_at
              FROM lesson_progress
              WHERE status = 'completed'
                AND user_id = ANY(${scopedIds}::text[])
                AND updated_at >= ${sinceIso}::timestamptz
            `,
      scopedIds === null
        ? sql`
            SELECT created_at
            FROM chat_messages
            WHERE deleted_at IS NULL AND created_at >= ${sinceIso}::timestamptz
          `
        : hasNoScopedStudents || !user
          ? Promise.resolve([] as DbRow[])
          : sql`
              SELECT created_at
              FROM chat_messages
              WHERE teacher_id = ${user.id}
                AND student_id = ANY(${scopedIds}::text[])
                AND deleted_at IS NULL
                AND created_at >= ${sinceIso}::timestamptz
            `,
      user && (user.role === 'teacher' || user.role === 'admin')
        ? getUnreadTotal(sql, user)
        : Promise.resolve(0),
      scopedIds === null
        ? sql`
            SELECT user_id, topic, mastery_score, attempts
            FROM topic_mastery
          `
        : hasNoScopedStudents
          ? Promise.resolve([] as DbRow[])
          : sql`
              SELECT user_id, topic, mastery_score, attempts
              FROM topic_mastery
              WHERE user_id = ANY(${scopedIds}::text[])
            `,
      sql`
        SELECT grade, COUNT(*)::int AS cnt
        FROM notes
        WHERE grade BETWEEN 5 AND 11
        GROUP BY grade
      `,
      sql`
        SELECT
          grade,
          COUNT(*)::int AS cnt,
          SUM(CASE WHEN verified THEN 1 ELSE 0 END)::int AS verified_cnt
        FROM question_bank
        GROUP BY grade
      `,
      sql`
        SELECT
          COUNT(*)::int AS total_courses,
          SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END)::int AS active_courses
        FROM courses
      `,
      scopedIds === null
        ? sql`SELECT COUNT(*)::int AS cnt FROM enrollments WHERE status = 'active'`
        : hasNoScopedStudents
          ? Promise.resolve([{ cnt: 0 }] as DbRow[])
          : sql`
              SELECT COUNT(*)::int AS cnt
              FROM enrollments
              WHERE status = 'active' AND user_id = ANY(${scopedIds}::text[])
            `,
    ]);

    const dayKeys = buildRecentDayKeys(days);
    const dayMap = new Map<
      string,
      {
        date: string;
        label: string;
        submissions: number;
        reviewed: number;
        lessons: number;
        messages: number;
        newUsers: number;
      }
    >();
    for (const key of dayKeys) {
      dayMap.set(key, {
        date: key,
        label: formatDayLabel(key),
        submissions: 0,
        reviewed: 0,
        lessons: 0,
        messages: 0,
        newUsers: 0,
      });
    }

    const activeStudentIds = new Set<string>();
    const studentMeta = new Map<
      string,
      {
        id: string;
        fullName: string;
        grade: string;
        pendingCount: number;
        revisionCount: number;
        masterySum: number;
        masteryCount: number;
        lastActivityAt: string | null;
      }
    >();

    for (const u of studentUsersRows) {
      const id = String(u.id);
      studentMeta.set(id, {
        id,
        fullName: String(u.full_name ?? ''),
        grade: typeof u.grade === 'string' ? u.grade : '',
        pendingCount: 0,
        revisionCount: 0,
        masterySum: 0,
        masteryCount: 0,
        lastActivityAt: null,
      });
      const createdIso = toIsoOrNull(u.created_at);
      if (createdIso && createdIso >= sinceIso) {
        const k = utcDayKey(createdIso);
        const bucket = k ? dayMap.get(k) : undefined;
        if (bucket) bucket.newUsers += 1;
      }
    }

    let submissionsInPeriod = 0;
    let pendingReviewCount = 0;
    let needsRevisionCount = 0;
    let reviewedTotal = 0;
    let autoGradedCount = 0;
    let manualGradedCount = 0;
    const periodPcts: number[] = [];
    const allPcts: number[] = [];
    const scoreBuckets = [
      { label: '85–100%', min: 85, max: 100, count: 0, tone: 'success' as const },
      { label: '70–84%', min: 70, max: 84, count: 0, tone: 'accent' as const },
      { label: '50–69%', min: 50, max: 69, count: 0, tone: 'warn' as const },
      { label: '0–49%', min: 0, max: 49, count: 0, tone: 'danger' as const },
    ];

    for (const s of submissionRows) {
      const st = String(s.status || '');
      const sid = s.student_id ? String(s.student_id) : null;
      const submittedIso = toIsoOrNull(s.submitted_at);
      const reviewedIso = toIsoOrNull(s.reviewed_at);

      if (st === 'submitted' || st === 'in_review') pendingReviewCount += 1;
      else if (st === 'needs_revision' || st === 'revision') needsRevisionCount += 1;
      else if (st === 'reviewed') reviewedTotal += 1;

      if (String(s.grading_mode) === 'auto') autoGradedCount += 1;
      else manualGradedCount += 1;

      const sm = sid ? studentMeta.get(sid) : undefined;
      if (sm) {
        if (st === 'submitted' || st === 'in_review') sm.pendingCount += 1;
        if (st === 'needs_revision' || st === 'revision') sm.revisionCount += 1;
        if (submittedIso && (!sm.lastActivityAt || submittedIso > sm.lastActivityAt)) {
          sm.lastActivityAt = submittedIso;
        }
      }

      if (submittedIso && submittedIso >= sinceIso) {
        submissionsInPeriod += 1;
        if (sid) activeStudentIds.add(sid);
        const k = utcDayKey(submittedIso);
        const bucket = k ? dayMap.get(k) : undefined;
        if (bucket) bucket.submissions += 1;
      }

      if (reviewedIso && reviewedIso >= sinceIso) {
        const k = utcDayKey(reviewedIso);
        const bucket = k ? dayMap.get(k) : undefined;
        if (bucket) bucket.reviewed += 1;
      }

      if (st === 'reviewed') {
        const pct = submissionPct(s);
        if (pct !== null) {
          allPcts.push(pct);
          if (submittedIso && submittedIso >= sinceIso) periodPcts.push(pct);
          const targetBucket = scoreBuckets.find((b) => pct >= b.min && pct <= b.max);
          if (targetBucket) targetBucket.count += 1;
        }
      }
    }

    for (const l of periodLessonRows) {
      const uid = String(l.user_id);
      const updatedIso = toIsoOrNull(l.updated_at);
      activeStudentIds.add(uid);
      const sm = studentMeta.get(uid);
      if (sm && updatedIso && (!sm.lastActivityAt || updatedIso > sm.lastActivityAt)) {
        sm.lastActivityAt = updatedIso;
      }
      if (updatedIso) {
        const k = utcDayKey(updatedIso);
        const bucket = k ? dayMap.get(k) : undefined;
        if (bucket) bucket.lessons += 1;
      }
    }

    for (const msg of periodChatRows) {
      const createdIso = toIsoOrNull(msg.created_at);
      if (createdIso) {
        const k = utcDayKey(createdIso);
        const bucket = k ? dayMap.get(k) : undefined;
        if (bucket) bucket.messages += 1;
      }
    }

    // Topic mastery aggregation
    const topicAgg = new Map<
      string,
      { sum: number; count: number; attempts: number; students: Set<string> }
    >();
    for (const m of masteryRows) {
      const topic = String(m.topic || '').trim();
      if (!topic) continue;
      const pct = Math.max(0, Math.min(100, Math.round(Number(m.mastery_score || 0))));
      const uid = String(m.user_id);
      const sm = studentMeta.get(uid);
      if (sm) {
        sm.masterySum += pct;
        sm.masteryCount += 1;
      }
      const existing = topicAgg.get(topic);
      if (existing) {
        existing.sum += pct;
        existing.count += 1;
        existing.attempts += Number(m.attempts || 0);
        existing.students.add(uid);
      } else {
        topicAgg.set(topic, {
          sum: pct,
          count: 1,
          attempts: Number(m.attempts || 0),
          students: new Set([uid]),
        });
      }
    }

    const topTopics = [...topicAgg.entries()]
      .map(([topic, data]) => ({
        topic,
        avgMasteryPct: Math.round(data.sum / data.count),
        attempts: data.attempts,
        studentCount: data.students.size,
      }))
      .sort((a, b) => b.attempts - a.attempts || a.avgMasteryPct - b.avgMasteryPct)
      .slice(0, 8);

    const studentsNeedingAttention = [...studentMeta.values()]
      .map((s) => ({
        id: s.id,
        fullName: s.fullName,
        grade: s.grade,
        pendingCount: s.pendingCount,
        revisionCount: s.revisionCount,
        avgMasteryPct: s.masteryCount > 0 ? Math.round(s.masterySum / s.masteryCount) : null,
        lastActivityAt: s.lastActivityAt,
      }))
      .filter(
        (s) =>
          s.pendingCount > 0 ||
          s.revisionCount > 0 ||
          (s.avgMasteryPct !== null && s.avgMasteryPct < 65),
      )
      .sort(
        (a, b) =>
          b.pendingCount * 3 +
          b.revisionCount * 2 -
          (a.pendingCount * 3 + a.revisionCount * 2) ||
          (a.avgMasteryPct ?? 100) - (b.avgMasteryPct ?? 100),
      )
      .slice(0, 6);

    // Notes & Question bank coverage by grade 5..11
    const notesGradeMap = new Map<number, number>();
    let totalNotes = 0;
    for (const r of notesByGradeRows) {
      const g = Number(r.grade);
      const cnt = Number(r.cnt || 0);
      notesGradeMap.set(g, cnt);
      totalNotes += cnt;
    }

    const bankGradeMap = new Map<number, { count: number; verified: number }>();
    let totalBankItems = 0;
    let verifiedBankItems = 0;
    for (const r of bankByGradeRows) {
      const cnt = Number(r.cnt || 0);
      const vCnt = Number(r.verified_cnt || 0);
      totalBankItems += cnt;
      verifiedBankItems += vCnt;
      const g = r.grade !== null && r.grade !== undefined ? Number(r.grade) : null;
      if (g !== null && g >= 5 && g <= 11) {
        bankGradeMap.set(g, { count: cnt, verified: vCnt });
      }
    }

    const contentByGrade = [5, 6, 7, 8, 9, 10, 11].map((grade) => ({
      grade,
      label: `${grade} кл`,
      notesCount: notesGradeMap.get(grade) ?? 0,
      bankCount: bankGradeMap.get(grade)?.count ?? 0,
      verifiedBankCount: bankGradeMap.get(grade)?.verified ?? 0,
    }));

    const scoreSource = periodPcts.length > 0 ? periodPcts : allPcts;
    const avgScorePct =
      scoreSource.length > 0
        ? Math.round(scoreSource.reduce((sum, p) => sum + p, 0) / scoreSource.length)
        : null;

    return {
      scope: isAdmin ? ('platform' as const) : ('teacher' as const),
      days,
        kpis: {
          totalStudents: studentUsersRows.length,
          activeStudentsInPeriod: activeStudentIds.size,
          totalTeachers: Number(teacherCountRows[0]?.cnt || 0),
          submissionsInPeriod,
          submissionsTotal: submissionRows.length,
          pendingReviewCount,
          needsRevisionCount,
          avgScorePct,
          lessonsCompletedInPeriod: periodLessonRows.length,
          chatMessagesInPeriod: periodChatRows.length,
          unreadMessages,
          totalNotes,
          totalBankItems,
          verifiedBankItems,
          activeCourses: Number(courseStatsRows[0]?.active_courses || 0),
          totalEnrollments: Number(enrollmentCountRows[0]?.cnt || 0),
        },
        dailyActivity: dayKeys.map((k) => dayMap.get(k)!),
        scoreDistribution: scoreBuckets.map(({ label, count, tone }) => ({ label, count, tone })),
        submissionBreakdown: {
          reviewed: reviewedTotal,
          pending: pendingReviewCount,
          needsRevision: needsRevisionCount,
          autoGraded: autoGradedCount,
          manualGraded: manualGradedCount,
        },
        topTopics,
        studentsNeedingAttention,
        contentByGrade,
      };
}
