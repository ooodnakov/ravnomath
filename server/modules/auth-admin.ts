import { randomBytes, randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import {
  createTeacherInviteRoute,
  deleteAdminUserRoute,
  deleteTeacherInviteRoute,
  deleteTeacherStudentRoute,
  getTeacherStudentRoute,
  linkTeacherStudentRoute,
  listAdminUsersRoute,
  listTeacherInvitesRoute,
  listTeacherStudentsRoute,
  patchAdminUserRoute,
  unlinkTeacherStudentRoute,
  type AuthAdminRpcApp,
  type Invite,
  type InviteRole,
  type StudentAssignmentRow,
  type StudentEnrollmentRow,
  type StudentPlanRow,
  type StudentSubmissionRow,
  type StudentTopicMasteryRow,
  type UserProfile,
} from '../../shared/contracts/auth-admin.ts';
import {
  toIso,
  toIsoOrNull,
  type AssertSatisfies,
  type ExtractHonoSchema,
} from '../../shared/contracts/common.ts';
import { sha256Hex } from '../shared/crypto.ts';
import { deleteStorageKeys, readJsonBody, runInTx } from '../shared/http.ts';
import { createOpenApiSubApp } from '../shared/openapi.ts';
import { writeAuditLog } from './auth.ts';
import type {
  AppContext,
  AppDeps,
  AppEnv,
  AuthRole,
  DbRow,
  GrammaticalGender,
  SqlClient,
  StorageProvider,
} from '../types.ts';

const VALID_GENDERS: ReadonlySet<string> = new Set<GrammaticalGender>(['female', 'male', 'neutral']);

export interface DeleteUserOptions {
  actorId?: string | null;
  meta?: Record<string, unknown>;
}

export interface DeleteUserResult {
  deleted: boolean;
  attachmentsDeleted: number;
}

export type FormattedInvite = Invite;

type DeleteInviteResult =
  | { ok: false; status: 404; error: string }
  | { ok: true };

type PatchUserResult =
  | { ok: false; status: 400 | 404; error: string }
  | { ok: true; user: UserProfile };

async function unlinkTeacherStudent(
  sql: SqlClient,
  teacherId: string,
  studentId: string,
): Promise<boolean> {
  return runInTx(sql, async (txSql) => {
    const rows = await txSql`
      DELETE FROM teacher_students
      WHERE teacher_id = ${teacherId} AND student_id = ${studentId}
      RETURNING teacher_id
    `;
    await txSql`
      DELETE FROM student_group_members
      WHERE student_id = ${studentId}
        AND group_id IN (
          SELECT id FROM student_groups WHERE teacher_id = ${teacherId}
        )
    `;
    return rows.length > 0;
  });
}

function isGrammaticalGender(value: unknown): value is GrammaticalGender {
  return typeof value === 'string' && VALID_GENDERS.has(value);
}

function inviteRow(row: DbRow): Invite {
  const role: InviteRole = row.role === 'teacher' ? 'teacher' : 'student';
  return {
    id: String(row.id),
    codePreview: typeof row.code_preview === 'string' ? row.code_preview : '',
    role,
    createdBy: row.created_by ? String(row.created_by) : null,
    teacherId: row.teacher_id ? String(row.teacher_id) : null,
    courseId: row.course_id ? String(row.course_id) : null,
    maxUses: Number(row.max_uses ?? 1),
    usedCount: Number(row.used_count ?? 0),
    expiresAt: toIsoOrNull(row.expires_at),
    createdAt: toIso(row.created_at),
  };
}

function formatEnrollmentRow(row: DbRow): StudentEnrollmentRow {
  return {
    id: String(row.id),
    user_id: String(row.user_id),
    course_id: String(row.course_id),
    teacher_id: row.teacher_id ? String(row.teacher_id) : null,
    status: typeof row.status === 'string' ? row.status : 'active',
    created_at: toIso(row.created_at),
    course_title: typeof row.course_title === 'string' ? row.course_title : '',
    course_slug: typeof row.course_slug === 'string' ? row.course_slug : '',
  };
}

function formatPlanRow(row: DbRow): StudentPlanRow {
  return {
    id: String(row.id),
    student_id: String(row.student_id),
    teacher_id: row.teacher_id ? String(row.teacher_id) : null,
    title: typeof row.title === 'string' ? row.title : '',
    active: row.active !== false,
    created_at: toIso(row.created_at),
  };
}

function formatAssignmentRow(row: DbRow): StudentAssignmentRow {
  return {
    id: String(row.id),
    student_id: String(row.student_id),
    homework_id: String(row.homework_id),
    teacher_id: row.teacher_id ? String(row.teacher_id) : null,
    title_override: typeof row.title_override === 'string' ? row.title_override : '',
    due_at: toIsoOrNull(row.due_at),
    max_attempts: Number(row.max_attempts ?? 3),
    status: typeof row.status === 'string' ? row.status : 'todo',
    show_answers_after_review: row.show_answers_after_review !== false,
    source_kind: typeof row.source_kind === 'string' ? row.source_kind : 'teacher',
    created_at: toIso(row.created_at),
    homework_title: typeof row.homework_title === 'string' ? row.homework_title : '',
  };
}

function formatSubmissionRow(row: DbRow): StudentSubmissionRow {
  return {
    id: String(row.id),
    homework_id: String(row.homework_id),
    assignment_id: row.assignment_id ? String(row.assignment_id) : null,
    attempt_no: Number(row.attempt_no ?? 1),
    status: typeof row.status === 'string' ? row.status : 'submitted',
    auto_score: row.auto_score !== null && row.auto_score !== undefined ? Number(row.auto_score) : null,
    manual_score: row.manual_score !== null && row.manual_score !== undefined ? Number(row.manual_score) : null,
    max_score: row.max_score !== null && row.max_score !== undefined ? Number(row.max_score) : null,
    created_at: toIso(row.created_at),
    reviewed_at: toIsoOrNull(row.reviewed_at),
    homework_title: typeof row.homework_title === 'string' ? row.homework_title : '',
  };
}

function formatTopicMasteryRow(row: DbRow): StudentTopicMasteryRow {
  return {
    user_id: String(row.user_id),
    topic: typeof row.topic === 'string' ? row.topic : '',
    attempts: Number(row.attempts ?? 0),
    correct: Number(row.correct ?? 0),
    stability: Number(row.stability ?? 1),
    difficulty: Number(row.difficulty ?? 5),
    mastery_score: Number(row.mastery_score ?? 0),
    last_practiced_at: toIso(row.last_practiced_at),
    next_review_at: toIsoOrNull(row.next_review_at),
  };
}

/**
 * Permanently deletes a user account along with their uploaded media files,
 * submission attachments, submissions, and cascading relations.
 */
export async function deleteUserCompletely(
  sql: SqlClient,
  storage: Pick<StorageProvider, 'delete'> | null | undefined,
  userId: string,
  { actorId = null, meta = {} }: DeleteUserOptions = {},
): Promise<DeleteUserResult> {
  const attachments = await sql`
    SELECT id, storage_key
    FROM submission_attachments
    WHERE uploader_id = ${userId}
       OR submission_id IN (SELECT id FROM submissions WHERE student_id = ${userId})
       OR assignment_id IN (SELECT id FROM assignments WHERE student_id = ${userId})
  `;

  const chatAttachments = await sql`
    SELECT id, storage_key
    FROM chat_attachments
    WHERE uploader_id = ${userId}
       OR message_id IN (
         SELECT id FROM chat_messages WHERE teacher_id = ${userId} OR student_id = ${userId}
       )
  `;

  const deleted = await runInTx(sql, async (txSql) => {
    await txSql`
      DELETE FROM submission_attachments
      WHERE uploader_id = ${userId}
         OR submission_id IN (SELECT id FROM submissions WHERE student_id = ${userId})
         OR assignment_id IN (SELECT id FROM assignments WHERE student_id = ${userId})
    `;
    await txSql`DELETE FROM submissions WHERE student_id = ${userId}`;
    return txSql`DELETE FROM users WHERE id = ${userId} RETURNING id, email, role, full_name`;
  });

  await deleteStorageKeys(storage, [...attachments, ...chatAttachments]);

  if (deleted.length) {
    const auditMeta = JSON.stringify({
      email: deleted[0].email,
      role: deleted[0].role,
      deletedAttachments: attachments.length,
      ...meta,
    });
    try {
      await sql`
        INSERT INTO audit_log (id, actor_id, action, entity_type, entity_id, meta)
        VALUES (${randomUUID()}, ${actorId}, 'user.delete', 'user', ${String(userId)}, ${auditMeta}::jsonb)
      `;
    } catch {
      // audit logging must never break primary request flow
    }
  }

  return { deleted: deleted.length > 0, attachmentsDeleted: attachments.length };
}

export interface CreateInviteCoreInput {
  sql: SqlClient;
  actorId: string | null;
  isAdmin: boolean;
  role?: unknown;
  maxUses?: unknown;
  teacherId?: unknown;
  courseId?: unknown;
  expiresAt?: unknown;
  expiresInDays?: unknown;
}

export type CreateInviteCoreResult =
  | { ok: true; invite: FormattedInvite; code: string }
  | { ok: false; status: 400 | 403 | 404; error: string };

export async function createInviteCore(input: CreateInviteCoreInput): Promise<CreateInviteCoreResult> {
  const { sql, actorId, isAdmin } = input;
  const role: InviteRole = input.role === 'teacher' ? 'teacher' : 'student';

  if (role === 'teacher' && !isAdmin) {
    return { ok: false, status: 403, error: 'Только администратор может приглашать преподавателей' };
  }

  const maxUses = input.maxUses === undefined ? 1 : Number(input.maxUses);
  if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 100) {
    return { ok: false, status: 400, error: 'maxUses должен быть целым числом от 1 до 100' };
  }

  let teacherId: string | null = null;
  if (role === 'student') {
    if (!isAdmin) {
      teacherId = actorId;
    } else if (typeof input.teacherId === 'string' && input.teacherId.trim()) {
      const tRows = await sql`
        SELECT id FROM users WHERE id = ${input.teacherId.trim()} AND role IN ('teacher', 'admin') LIMIT 1
      `;
      if (!tRows.length) return { ok: false, status: 404, error: 'Преподаватель не найден' };
      teacherId = String(tRows[0].id);
    } else {
      teacherId = actorId || null;
    }
  }

  let courseId: string | null = null;
  if (typeof input.courseId === 'string' && input.courseId.trim()) {
    const cRows = await sql`SELECT id FROM courses WHERE id = ${input.courseId.trim()} LIMIT 1`;
    if (!cRows.length) return { ok: false, status: 404, error: 'Курс не найден' };
    courseId = String(cRows[0].id);
  }

  let expiresAt: string | null = null;
  if (input.expiresAt !== undefined && input.expiresAt !== null && input.expiresAt !== '') {
    if (
      typeof input.expiresAt !== 'string' &&
      typeof input.expiresAt !== 'number' &&
      !(input.expiresAt instanceof Date)
    ) {
      return { ok: false, status: 400, error: 'Некорректная дата истечения' };
    }
    const parsed = new Date(input.expiresAt);
    if (Number.isNaN(parsed.getTime())) {
      return { ok: false, status: 400, error: 'Некорректная дата истечения' };
    }
    expiresAt = parsed.toISOString();
  } else if (input.expiresInDays !== null) {
    const days = input.expiresInDays === undefined ? 14 : Number(input.expiresInDays);
    if (!Number.isFinite(days) || days <= 0 || days > 365) {
      return { ok: false, status: 400, error: 'expiresInDays должен быть от 1 до 365' };
    }
    expiresAt = new Date(Date.now() + days * 86_400_000).toISOString();
  }

  const rawCode = randomBytes(9).toString('base64url');
  const codeHash = sha256Hex(rawCode);
  const codePreview = `${rawCode.slice(0, 4)}…${rawCode.slice(-2)}`;
  const id = randomUUID();
  const rows = await sql`
    INSERT INTO invites (id, code_hash, code_preview, role, created_by, teacher_id, course_id, max_uses, expires_at)
    VALUES (${id}, ${codeHash}, ${codePreview}, ${role}, ${actorId}, ${teacherId}, ${courseId}, ${maxUses}, ${expiresAt}::timestamptz)
    RETURNING *
  `;
  await writeAuditLog(sql, {
    actorId,
    action: 'invite.create',
    entityType: 'invite',
    entityId: id,
    meta: { role, maxUses, courseId, teacherId },
  });
  return { ok: true, invite: inviteRow(rows[0]), code: rawCode };
}

export interface LinkStudentCoreInput {
  sql: SqlClient;
  teacherId: string;
  studentId: string;
  notes?: string | null;
}

export type LinkStudentCoreResult =
  | { ok: true; teacherId: string; studentId: string; notes: string }
  | { ok: false; status: 400 | 404; error: string };

export async function linkStudentCore(input: LinkStudentCoreInput): Promise<LinkStudentCoreResult> {
  const teacherId = input.teacherId.trim();
  const studentId = input.studentId.trim();
  const notes = typeof input.notes === 'string' ? input.notes.trim().slice(0, 2000) : '';
  if (!teacherId || !studentId) {
    return { ok: false, status: 400, error: 'Укажите teacherId и studentId' };
  }

  const [tRows, sRows] = await Promise.all([
    input.sql`SELECT id FROM users WHERE id = ${teacherId} AND role IN ('teacher', 'admin') LIMIT 1`,
    input.sql`SELECT id FROM users WHERE id = ${studentId} AND role = 'student' LIMIT 1`,
  ]);
  if (!tRows.length) return { ok: false, status: 404, error: 'Преподаватель не найден' };
  if (!sRows.length) return { ok: false, status: 404, error: 'Ученик не найден' };

  await input.sql`
    INSERT INTO teacher_students (teacher_id, student_id, notes)
    VALUES (${teacherId}, ${studentId}, ${notes})
    ON CONFLICT (teacher_id, student_id) DO UPDATE SET notes = EXCLUDED.notes
  `;

  return { ok: true, teacherId, studentId, notes };
}

export function registerAuthAdminRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, storage, auth } = deps;
  const { requireRole, canAccessStudent, publicUser, writeAuditLog } = auth;
  const staffOnly = requireRole('teacher', 'admin');
  const adminOnly = requireRole('admin');

  function formatUserProfile(row: DbRow): UserProfile {
    const pub = publicUser(row);
    if (!pub) {
      throw new Error('Expected user row');
    }
    return {
      id: pub.id,
      email: pub.email,
      fullName: pub.fullName,
      role: pub.role,
      grammaticalGender: pub.grammaticalGender,
      grade: pub.grade,
      telegramId: pub.telegramId,
      telegramUsername: pub.telegramUsername,
      emailVerified: pub.emailVerified,
      emailVerifiedAt: toIsoOrNull(pub.emailVerifiedAt),
      emailNotifications: pub.emailNotifications,
      timezone: pub.timezone,
      active: pub.active,
      createdAt: pub.createdAt ? toIso(pub.createdAt) : '',
    };
  }

  async function deleteInviteCore(c: AppContext, id: string): Promise<DeleteInviteResult> {
    if (!id) return { ok: false, status: 404, error: 'Приглашение не найдено' };

    const user = c.get('user');
    const isAdmin = Boolean(c.get('isAdminSecret')) || user?.role === 'admin';
    const rows = isAdmin
      ? await sql`DELETE FROM invites WHERE id = ${id} RETURNING id`
      : await sql`DELETE FROM invites WHERE id = ${id} AND (created_by = ${user!.id} OR teacher_id = ${user!.id}) RETURNING id`;

    if (!rows.length) return { ok: false, status: 404, error: 'Приглашение не найдено' };
    return { ok: true };
  }

  async function patchUserCore(c: AppContext, id: string, body: DbRow): Promise<PatchUserResult> {
    if (!id) return { ok: false, status: 400, error: 'Не указан id пользователя' };

    const existing = await sql`SELECT * FROM users WHERE id = ${id} LIMIT 1`;
    if (!existing.length) return { ok: false, status: 404, error: 'Пользователь не найден' };
    const current = existing[0];

    const rawRole = body.role !== undefined ? body.role : current.role;
    if (rawRole !== 'student' && rawRole !== 'teacher' && rawRole !== 'admin') {
      return { ok: false, status: 400, error: 'Некорректная роль' };
    }
    const role: AuthRole = rawRole;
    const active = body.active !== undefined ? Boolean(body.active) : current.active;

    if (current.role === 'admin' && current.active !== false && (role !== 'admin' || !active)) {
      const otherAdmins = await sql`
        SELECT COUNT(*)::int AS cnt FROM users WHERE role = 'admin' AND active = true AND id <> ${id}
      `;
      if (Number(otherAdmins[0]?.cnt || 0) === 0) {
        return {
          ok: false,
          status: 400,
          error: 'Нельзя отключить или понизить последнего администратора',
        };
      }
    }

    const fullName =
      typeof body.fullName === 'string' && body.fullName.trim()
        ? body.fullName.trim().slice(0, 120)
        : current.full_name;
    const telegramId =
      body.telegramId === null
        ? null
        : typeof body.telegramId === 'string'
          ? body.telegramId.trim().slice(0, 64) || null
          : current.telegram_id;
    const timezone =
      typeof body.timezone === 'string' && body.timezone.trim()
        ? body.timezone.trim().slice(0, 64)
        : current.timezone;
    const grammaticalGender: GrammaticalGender | null =
      body.grammaticalGender !== undefined
        ? isGrammaticalGender(body.grammaticalGender)
          ? body.grammaticalGender
          : null
        : isGrammaticalGender(current.grammatical_gender)
          ? current.grammatical_gender
          : 'neutral';
    if (!grammaticalGender) {
      return { ok: false, status: 400, error: 'Некорректное значение grammaticalGender' };
    }
    const grade =
      body.grade !== undefined
        ? typeof body.grade === 'string'
          ? body.grade.trim().slice(0, 60)
          : ''
        : current.grade || '';

    const rows = await sql`
      UPDATE users
      SET role = ${role}, active = ${active}, full_name = ${fullName},
          grammatical_gender = ${grammaticalGender}, grade = ${grade},
          telegram_id = ${telegramId}, timezone = ${timezone}
      WHERE id = ${id}
      RETURNING *
    `;

    if (!active) await sql`DELETE FROM sessions WHERE user_id = ${id}`;
    await writeAuditLog({
      actorId: c.get('user')?.id || null,
      action: 'admin.user.update',
      entityType: 'user',
      entityId: id,
      meta: { role, active },
    });
    return { ok: true, user: formatUserProfile(rows[0]) };
  }

  const authAdminRouter = createOpenApiSubApp()
    // -------------------------------------------------------------------------
    // GET /api/teacher/invites
    // -------------------------------------------------------------------------
    .openapi({ ...listTeacherInvitesRoute, middleware: staffOnly }, async (c) => {
      const user = c.get('user');
      const isAdmin = Boolean(c.get('isAdminSecret')) || user?.role === 'admin';
      const rows = isAdmin
        ? await sql`SELECT * FROM invites ORDER BY created_at DESC LIMIT 200`
        : await sql`
            SELECT * FROM invites
            WHERE created_by = ${user!.id} OR teacher_id = ${user!.id}
            ORDER BY created_at DESC
            LIMIT 200
          `;
      return c.json({ invites: rows.map(inviteRow) }, 200);
    })
    // -------------------------------------------------------------------------
    // POST /api/teacher/invites
    // -------------------------------------------------------------------------
    .openapi({ ...createTeacherInviteRoute, middleware: staffOnly }, async (c) => {
      const body = c.req.valid('json');
      const user = c.get('user');
      const isAdmin = Boolean(c.get('isAdminSecret')) || user?.role === 'admin';
      const result = await createInviteCore({
        sql,
        actorId: user?.id || null,
        isAdmin,
        role: body.role,
        maxUses: body.maxUses,
        teacherId: body.teacherId,
        courseId: body.courseId,
        expiresAt: body.expiresAt,
        expiresInDays: body.expiresInDays,
      });
      if (!result.ok) {
        if (result.status === 400) return c.json({ error: result.error }, 400);
        if (result.status === 403) return c.json({ error: result.error }, 403);
        return c.json({ error: result.error }, 404);
      }
      return c.json({ invite: result.invite, code: result.code }, 201);
    })
    // -------------------------------------------------------------------------
    // DELETE /api/teacher/invites/:id
    // -------------------------------------------------------------------------
    .openapi({ ...deleteTeacherInviteRoute, middleware: staffOnly }, async (c) => {
      const { id } = c.req.valid('param');
      const result = await deleteInviteCore(c, id);
      if (!result.ok) return c.json({ error: result.error }, 404);
      return c.json({ ok: true as const }, 200);
    })
    // -------------------------------------------------------------------------
    // GET /api/teacher/students
    // -------------------------------------------------------------------------
    .openapi({ ...listTeacherStudentsRoute, middleware: staffOnly }, async (c) => {
      const user = c.get('user');
      const isAdmin = Boolean(c.get('isAdminSecret')) || user?.role === 'admin';

      const rows = isAdmin
        ? await sql`
            SELECT u.*, '' AS teacher_notes,
              (SELECT COUNT(*)::int FROM assignments a WHERE a.student_id = u.id) AS assignments_count,
              (SELECT COUNT(*)::int FROM submissions s WHERE s.student_id = u.id) AS submissions_count
            FROM users u
            WHERE u.role = 'student'
            ORDER BY u.created_at DESC
          `
        : await sql`
            SELECT u.*, ts.notes AS teacher_notes,
              (SELECT COUNT(*)::int FROM assignments a WHERE a.student_id = u.id) AS assignments_count,
              (SELECT COUNT(*)::int FROM submissions s WHERE s.student_id = u.id) AS submissions_count
            FROM teacher_students ts
            JOIN users u ON u.id = ts.student_id
            WHERE ts.teacher_id = ${user!.id} AND u.role = 'student'
            ORDER BY u.full_name ASC
          `;

      return c.json(
        {
          students: rows.map((row) => ({
            ...formatUserProfile(row),
            notes: typeof row.teacher_notes === 'string' ? row.teacher_notes : '',
            assignmentsCount: Number(row.assignments_count || 0),
            submissionsCount: Number(row.submissions_count || 0),
          })),
        },
        200,
      );
    })
    // -------------------------------------------------------------------------
    // GET /api/teacher/students/:id
    // -------------------------------------------------------------------------
    .openapi({ ...getTeacherStudentRoute, middleware: staffOnly }, async (c) => {
      const { id: studentId } = c.req.valid('param');
      const user = c.get('user');
      const isAdminSecret = Boolean(c.get('isAdminSecret'));

      const allowed = await canAccessStudent(user, studentId, { isAdminSecret });
      if (!allowed) {
        return c.json({ error: 'Нет доступа к этому ученику' }, 403);
      }

      const userRows = await sql`SELECT * FROM users WHERE id = ${studentId} AND role = 'student' LIMIT 1`;
      if (!userRows.length) {
        return c.json({ error: 'Ученик не найден' }, 404);
      }

      const [linkRows, enrollments, plans, assignments, submissions, mastery] = await Promise.all([
        user
          ? sql`SELECT notes FROM teacher_students WHERE teacher_id = ${user.id} AND student_id = ${studentId} LIMIT 1`
          : Promise.resolve<DbRow[]>([]),
        sql`
          SELECT e.*, c.title AS course_title, c.slug AS course_slug
          FROM enrollments e
          JOIN courses c ON c.id = e.course_id
          WHERE e.user_id = ${studentId}
          ORDER BY e.created_at DESC
        `,
        sql`SELECT * FROM study_plans WHERE student_id = ${studentId} ORDER BY active DESC, created_at DESC`,
        sql`
          SELECT a.*, h.title AS homework_title
          FROM assignments a
          JOIN homework h ON h.id = a.homework_id
          WHERE a.student_id = ${studentId}
          ORDER BY a.created_at DESC
        `,
        sql`
          SELECT s.id, s.homework_id, s.assignment_id, s.attempt_no, s.status, s.auto_score, s.manual_score, s.max_score, s.created_at, s.reviewed_at, h.title AS homework_title
          FROM submissions s
          JOIN homework h ON h.id = s.homework_id
          WHERE s.student_id = ${studentId}
          ORDER BY s.created_at DESC
          LIMIT 50
        `,
        sql`SELECT * FROM topic_mastery WHERE user_id = ${studentId} ORDER BY mastery_score ASC`,
      ]);

      return c.json(
        {
          student: {
            ...formatUserProfile(userRows[0]),
            notes: typeof linkRows[0]?.notes === 'string' ? linkRows[0].notes : '',
          },
          enrollments: enrollments.map(formatEnrollmentRow),
          plans: plans.map(formatPlanRow),
          assignments: assignments.map(formatAssignmentRow),
          submissions: submissions.map(formatSubmissionRow),
          topicMastery: mastery.map(formatTopicMasteryRow),
        },
        200,
      );
    })
    // -------------------------------------------------------------------------
    // DELETE /api/teacher/students/:id
    // -------------------------------------------------------------------------
    .openapi({ ...deleteTeacherStudentRoute, middleware: staffOnly }, async (c) => {
      const { id: studentId } = c.req.valid('param');
      const query = c.req.valid('query');
      const user = c.get('user');
      const isAdminSecret = Boolean(c.get('isAdminSecret'));
      const isAdmin = isAdminSecret || user?.role === 'admin';

      if (!(await canAccessStudent(user, studentId, { isAdminSecret }))) {
        return c.json({ error: 'Нет доступа к этому ученику' }, 403);
      }
      const userRows = await sql`SELECT id, role FROM users WHERE id = ${studentId} AND role = 'student' LIMIT 1`;
      if (!userRows.length) return c.json({ error: 'Ученик не найден' }, 404);

      const mode = (query.mode || '').trim().toLowerCase();
      if (mode === 'unlink') {
        if (user?.id) await unlinkTeacherStudent(sql, user.id, studentId);
        await writeAuditLog({
          actorId: user?.id || null,
          action: 'teacher.student.unlink',
          entityType: 'user',
          entityId: studentId,
          meta: { mode: 'unlink' },
        });
        return c.json({ ok: true as const, mode: 'unlinked' as const, studentId }, 200);
      }

      let canDeleteCompletely = isAdmin;
      if (!canDeleteCompletely && user?.id) {
        const otherTeachers = await sql`
          SELECT teacher_id FROM teacher_students WHERE student_id = ${studentId} AND teacher_id <> ${user.id} LIMIT 1
        `;
        canDeleteCompletely = otherTeachers.length === 0;
      }

      if (canDeleteCompletely) {
        await deleteUserCompletely(sql, storage, studentId, {
          actorId: user?.id || null,
          meta: { via: 'teacher_students' },
        });
        return c.json({ ok: true as const, mode: 'deleted' as const, deletedUserId: studentId }, 200);
      }

      await unlinkTeacherStudent(sql, user!.id, studentId);
      await writeAuditLog({
        actorId: user?.id || null,
        action: 'teacher.student.unlink',
        entityType: 'user',
        entityId: studentId,
        meta: { reason: 'other_teachers_linked' },
      });
      return c.json({ ok: true as const, mode: 'unlinked' as const, studentId }, 200);
    })
    // -------------------------------------------------------------------------
    // GET /api/admin/users
    // -------------------------------------------------------------------------
    .openapi({ ...listAdminUsersRoute, middleware: adminOnly }, async (c) => {
      const [users, links] = await Promise.all([
        sql`SELECT * FROM users ORDER BY created_at DESC LIMIT 500`,
        sql`SELECT teacher_id, student_id, notes, created_at FROM teacher_students ORDER BY created_at DESC`,
      ]);
      return c.json(
        {
          users: users.map(formatUserProfile),
          teacherStudents: links.map((l) => ({
            teacherId: String(l.teacher_id),
            studentId: String(l.student_id),
            notes: typeof l.notes === 'string' ? l.notes : '',
            createdAt: toIso(l.created_at),
          })),
        },
        200,
      );
    })
    // -------------------------------------------------------------------------
    // PATCH /api/admin/users/:id
    // -------------------------------------------------------------------------
    .openapi({ ...patchAdminUserRoute, middleware: adminOnly }, async (c) => {
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');
      const result = await patchUserCore(c, id, body);
      if (!result.ok) {
        if (result.status === 400) return c.json({ error: result.error }, 400);
        return c.json({ error: result.error }, 404);
      }
      return c.json({ user: result.user }, 200);
    })
    // -------------------------------------------------------------------------
    // DELETE /api/admin/users/:id
    // -------------------------------------------------------------------------
    .openapi({ ...deleteAdminUserRoute, middleware: adminOnly }, async (c) => {
      const { id } = c.req.valid('param');
      if (!id) return c.json({ error: 'Пользователь не найден' }, 404);

      const actor = c.get('user');
      if (actor && actor.id === id) return c.json({ error: 'Нельзя удалить собственную учётную запись' }, 400);

      const existing = await sql`SELECT id, role, active FROM users WHERE id = ${id} LIMIT 1`;
      if (!existing.length) return c.json({ error: 'Пользователь не найден' }, 404);

      if (existing[0].role === 'admin' && existing[0].active !== false) {
        const otherAdmins = await sql`
          SELECT COUNT(*)::int AS cnt FROM users WHERE role = 'admin' AND active = true AND id <> ${id}
        `;
        if (Number(otherAdmins[0]?.cnt || 0) === 0) {
          return c.json({ error: 'Нельзя удалить последнего администратора' }, 400);
        }
      }

      await deleteUserCompletely(sql, storage, id, { actorId: actor?.id || null, meta: { via: 'admin_users' } });
      return c.json({ ok: true as const, deletedUserId: id }, 200);
    })
    // -------------------------------------------------------------------------
    // POST /api/admin/teacher-students
    // -------------------------------------------------------------------------
    .openapi({ ...linkTeacherStudentRoute, middleware: adminOnly }, async (c) => {
      const body = c.req.valid('json');
      const result = await linkStudentCore({
        sql,
        teacherId: body.teacherId,
        studentId: body.studentId,
        notes: body.notes,
      });
      if (!result.ok) {
        if (result.status === 400) return c.json({ error: result.error }, 400);
        return c.json({ error: result.error }, 404);
      }
      return c.json(
        {
          ok: true as const,
          teacherId: result.teacherId,
          studentId: result.studentId,
          notes: result.notes,
        },
        201,
      );
    })
    // -------------------------------------------------------------------------
    // DELETE /api/admin/teacher-students
    // -------------------------------------------------------------------------
    .openapi({ ...unlinkTeacherStudentRoute, middleware: adminOnly }, async (c) => {
      const query = c.req.valid('query');
      const body = query.teacherId && query.studentId ? null : await readJsonBody(c);
      const teacherId = (query.teacherId || (typeof body?.teacherId === 'string' ? body.teacherId : '')).trim();
      const studentId = (query.studentId || (typeof body?.studentId === 'string' ? body.studentId : '')).trim();
      if (!teacherId || !studentId) {
        return c.json({ error: 'Укажите teacherId и studentId' }, 400);
      }
      const unlinked = await unlinkTeacherStudent(sql, teacherId, studentId);
      if (!unlinked) return c.json({ error: 'Связь не найдена' }, 404);
      return c.json({ ok: true as const }, 200);
    });

  const _verifyAuthAdminContract: AssertSatisfies<
    ExtractHonoSchema<typeof authAdminRouter>,
    ExtractHonoSchema<AuthAdminRpcApp>
  > = true;
  void _verifyAuthAdminContract;

  app.route('/', authAdminRouter);

  // Legacy pathless aliases (kept outside OpenAPI schema for backward compatibility)
  app.delete('/api/teacher/invites', staffOnly, async (c) => {
    const body = await readJsonBody(c);
    const id = (c.req.query('id') || (typeof body?.id === 'string' ? body.id : '')).trim();
    const result = await deleteInviteCore(c, id);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ ok: true });
  });

  app.patch('/api/admin/users', adminOnly, async (c) => {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);
    const id = (typeof body.id === 'string' ? body.id : '').trim();
    const result = await patchUserCore(c, id, body);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ user: result.user });
  });
}
