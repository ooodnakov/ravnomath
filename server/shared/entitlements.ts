import type { CheckAccessInput } from '../types.ts';

/**
 * Single access-control entry point for future monetization and course/content gating.
 * - Admins and teachers always have access.
 * - Students check active `entitlements` when defined for the scope, otherwise fall back
 *   to enrollments / assignment ownership.
 */
export async function checkAccess({
  sql,
  user,
  scopeType,
  scopeId = '',
}: CheckAccessInput): Promise<boolean> {
  if (!user || user.active === false) return false;
  if (user.role === 'admin' || user.role === 'teacher') return true;

  const entRows = await sql<{
    status: string;
    starts_at: string | Date | null;
    ends_at: string | Date | null;
  }>`
    SELECT status, starts_at, ends_at
    FROM entitlements
    WHERE user_id = ${user.id}
      AND scope_type = ${scopeType}
      AND (scope_id = ${scopeId} OR scope_id = '')
  `;

  if (entRows.length > 0) {
    const now = Date.now();
    return entRows.some((row) => {
      if (row.status !== 'active') return false;
      if (row.starts_at && new Date(row.starts_at).getTime() > now) return false;
      if (row.ends_at && new Date(row.ends_at).getTime() <= now) return false;
      return true;
    });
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
      WHERE id = ${scopeId} AND student_id = ${user.id}
      LIMIT 1
    `;
    return assigned.length > 0;
  }

  if (scopeType === 'lesson' && scopeId) {
    const rows = await sql<{ id: string; module_id: string | null; course_id: string | null }>`
      SELECT n.id, n.module_id, m.course_id
      FROM notes n
      LEFT JOIN modules m ON m.id = n.module_id
      WHERE n.id = ${scopeId}
      LIMIT 1
    `;
    if (!rows.length) return false;
    if (!rows[0].course_id) return true;
    const enrolled = await sql<{ id: string }>`
      SELECT id FROM enrollments
      WHERE user_id = ${user.id} AND course_id = ${rows[0].course_id} AND status = 'active'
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
