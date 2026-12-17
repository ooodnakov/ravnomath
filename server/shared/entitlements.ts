import type { AuthUser, CheckAccessInput, SqlClient } from '../types.ts';

interface EntitlementRow {
  status: string;
  starts_at: string | Date | null;
  ends_at: string | Date | null;
}

function isEntitlementActive(row: EntitlementRow, nowMs: number): boolean {
  if (row.status !== 'active') return false;
  if (row.starts_at && new Date(row.starts_at).getTime() > nowMs) return false;
  if (row.ends_at && new Date(row.ends_at).getTime() <= nowMs) return false;
  return true;
}

export interface LessonAccessCandidate {
  id: string;
  moduleId: string | null;
  isPublic?: boolean | null;
}

export interface AccessibleLessonIdsInput {
  sql: SqlClient;
  user: Pick<AuthUser, 'id' | 'role' | 'active'> | null | undefined;
  lessons: ReadonlyArray<LessonAccessCandidate>;
}

/**
 * Batch-resolves accessible lesson IDs with the exact same semantics as `checkAccess(scopeType='lesson')`,
 * avoiding N+1 queries on catalog/list endpoints.
 */
export async function getAccessibleLessonIds({
  sql,
  user,
  lessons,
}: AccessibleLessonIdsInput): Promise<Set<string>> {
  const allowed = new Set<string>();
  if (!lessons.length) return allowed;

  if (user && user.active !== false && (user.role === 'admin' || user.role === 'teacher')) {
    for (const lesson of lessons) allowed.add(lesson.id);
    return allowed;
  }

  if (!user || user.active === false) {
    for (const lesson of lessons) {
      if (!lesson.moduleId && lesson.isPublic !== false) {
        allowed.add(lesson.id);
      }
    }
    return allowed;
  }

  const entRows = await sql<{
    scope_id: string;
    status: string;
    starts_at: string | Date | null;
    ends_at: string | Date | null;
  }>`
    SELECT scope_id, status, starts_at, ends_at
    FROM entitlements
    WHERE user_id = ${user.id} AND scope_type = 'lesson'
  `;

  const nowMs = Date.now();
  const globalLessonEnts = entRows.filter((e) => e.scope_id === '');
  const entsByLesson = new Map<string, EntitlementRow[]>();
  for (const e of entRows) {
    if (!e.scope_id) continue;
    const list = entsByLesson.get(e.scope_id) ?? [];
    list.push(e);
    entsByLesson.set(e.scope_id, list);
  }

  const gatedModuleIds = [
    ...new Set(lessons.filter((l) => l.moduleId).map((l) => String(l.moduleId))),
  ];
  const needsPlanLookup = lessons.some((l) => Boolean(l.moduleId) || l.isPublic === false);

  const [modRows, enrRows, planRows] = await Promise.all([
    gatedModuleIds.length > 0
      ? sql<{ id: string; course_id: string | null }>`
          SELECT id, course_id FROM modules WHERE id = ANY(${gatedModuleIds}::text[])
        `
      : Promise.resolve([] as Array<{ id: string; course_id: string | null }>),
    gatedModuleIds.length > 0
      ? sql<{ course_id: string }>`
          SELECT course_id FROM enrollments WHERE user_id = ${user.id} AND status = 'active'
        `
      : Promise.resolve([] as Array<{ course_id: string }>),
    needsPlanLookup
      ? sql<{ lesson_id: string }>`
          SELECT pi.lesson_id
          FROM plan_items pi
          JOIN study_plans sp ON sp.id = pi.plan_id
          WHERE sp.student_id = ${user.id} AND pi.lesson_id IS NOT NULL
        `
      : Promise.resolve([] as Array<{ lesson_id: string }>),
  ]);

  const moduleCourseMap = new Map(
    modRows.map((m) => [String(m.id), m.course_id ? String(m.course_id) : null]),
  );
  const enrolledCourseIds = new Set(enrRows.map((e) => String(e.course_id)));
  const plannedLessonIds = new Set(planRows.map((p) => String(p.lesson_id)));

  for (const lesson of lessons) {
    const lessonEnts = entsByLesson.get(lesson.id);
    if (globalLessonEnts.length > 0 || (lessonEnts && lessonEnts.length > 0)) {
      const combined = lessonEnts ? [...globalLessonEnts, ...lessonEnts] : globalLessonEnts;
      if (combined.some((row) => isEntitlementActive(row, nowMs))) {
        allowed.add(lesson.id);
      }
      continue;
    }

    const courseId = lesson.moduleId ? (moduleCourseMap.get(lesson.moduleId) ?? null) : null;
    if (!courseId) {
      if (lesson.isPublic !== false || plannedLessonIds.has(lesson.id)) {
        allowed.add(lesson.id);
      }
      continue;
    }

    if (enrolledCourseIds.has(courseId) || plannedLessonIds.has(lesson.id)) {
      allowed.add(lesson.id);
    }
  }

  return allowed;
}

/**
 * Single access-control entry point for future monetization and course/content gating.
 * - Admins and teachers always have access.
 * - Students check active `entitlements` when defined for the scope, otherwise fall back
 *   to enrollments / assignment ownership / public visibility / explicit study plan items.
 */
export async function checkAccess({
  sql,
  user,
  scopeType,
  scopeId = '',
}: CheckAccessInput): Promise<boolean> {
  if (!user || user.active === false) return false;
  if (user.role === 'admin' || user.role === 'teacher') return true;

  const entRows = await sql<EntitlementRow>`
    SELECT status, starts_at, ends_at
    FROM entitlements
    WHERE user_id = ${user.id}
      AND scope_type = ${scopeType}
      AND (scope_id = ${scopeId} OR scope_id = '')
  `;

  if (entRows.length > 0) {
    const now = Date.now();
    return entRows.some((row) => isEntitlementActive(row, now));
  }

  if (scopeType === 'course' && scopeId) {
    const enrolled = await sql<{ id: string }>`
      SELECT id FROM enrollments
      WHERE user_id = ${user.id} AND course_id = ${scopeId} AND status = 'active'
      LIMIT 1
    `;
    return enrolled.length > 0;
  }

  if (scopeType === 'assignment' && scopeId) {
    const assigned = await sql<{ id: string }>`
      SELECT id FROM assignments
      WHERE id = ${scopeId} AND student_id = ${user.id} AND archived_at IS NULL
      LIMIT 1
    `;
    return assigned.length > 0;
  }

  if (scopeType === 'lesson' && scopeId) {
    const rows = await sql<{
      id: string;
      module_id: string | null;
      course_id: string | null;
      is_public: boolean | null;
    }>`
      SELECT n.id, n.module_id, m.course_id, n.is_public
      FROM notes n
      LEFT JOIN modules m ON m.id = n.module_id
      WHERE n.id = ${scopeId}
      LIMIT 1
    `;
    if (!rows.length) return false;
    const row = rows[0];
    if (!row.course_id) {
      if (row.is_public !== false) return true;
      const inPlan = await sql<{ id: string }>`
        SELECT pi.id FROM plan_items pi
        JOIN study_plans sp ON sp.id = pi.plan_id
        WHERE sp.student_id = ${user.id} AND pi.lesson_id = ${scopeId}
        LIMIT 1
      `;
      return inPlan.length > 0;
    }
    const enrolled = await sql<{ id: string }>`
      SELECT id FROM enrollments
      WHERE user_id = ${user.id} AND course_id = ${row.course_id} AND status = 'active'
      LIMIT 1
    `;
    if (enrolled.length > 0) return true;
    const inPlan = await sql<{ id: string }>`
      SELECT pi.id FROM plan_items pi
      JOIN study_plans sp ON sp.id = pi.plan_id
      WHERE sp.student_id = ${user.id} AND pi.lesson_id = ${scopeId}
      LIMIT 1
    `;
    return inPlan.length > 0;
  }

  return false;
}
