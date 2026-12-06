import { randomBytes, randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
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
import { sha256Hex } from '../shared/crypto.ts';
import { deleteStorageKeys, readJsonBody, runInTx } from '../shared/http.ts';

const VALID_GENDERS: ReadonlySet<string> = new Set<GrammaticalGender>(['female', 'male', 'neutral']);

export interface DeleteUserOptions {
  actorId?: string | null;
  meta?: Record<string, unknown>;
}

export interface DeleteUserResult {
  deleted: boolean;
  attachmentsDeleted: number;
}

export interface FormattedInvite {
  id: string;
  codePreview: string;
  role: AuthRole;
  createdBy: string | null;
  teacherId: string | null;
  courseId: string | null;
  maxUses: number;
  usedCount: number;
  expiresAt: string | Date | null;
  createdAt: string | Date;
}

function isGrammaticalGender(value: unknown): value is GrammaticalGender {
  return typeof value === 'string' && VALID_GENDERS.has(value);
}

function inviteRow(row: DbRow): FormattedInvite {
  return {
    id: row.id,
    codePreview: row.code_preview,
    role: row.role as AuthRole,
    createdBy: row.created_by,
    teacherId: row.teacher_id,
    courseId: row.course_id,
    maxUses: row.max_uses,
    usedCount: row.used_count,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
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

  await deleteStorageKeys(storage, attachments);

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

export function registerAuthAdminRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, storage, auth } = deps;
  const { requireRole, canAccessStudent, publicUser, writeAuditLog } = auth;

  // GET /api/teacher/invites
  app.get('/api/teacher/invites', requireRole('teacher', 'admin'), async (c) => {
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
    return c.json({ invites: rows.map(inviteRow) });
  });

  // POST /api/teacher/invites
  app.post('/api/teacher/invites', requireRole('teacher', 'admin'), async (c) => {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    const user = c.get('user');
    const isAdmin = Boolean(c.get('isAdminSecret')) || user?.role === 'admin';
    const role: AuthRole = body.role === 'teacher' ? 'teacher' : 'student';

    if (role === 'teacher' && !isAdmin) {
      return c.json({ error: 'Только администратор может приглашать преподавателей' }, 403);
    }

    const maxUses = body.maxUses === undefined ? 1 : Number(body.maxUses);
    if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 100) {
      return c.json({ error: 'maxUses должен быть целым числом от 1 до 100' }, 400);
    }

    let teacherId: string | null = null;
    if (role === 'student') {
      if (!isAdmin) {
        teacherId = user!.id;
      } else if (typeof body.teacherId === 'string' && body.teacherId.trim()) {
        const tRows = await sql`
          SELECT id FROM users WHERE id = ${body.teacherId.trim()} AND role IN ('teacher', 'admin') LIMIT 1
        `;
        if (!tRows.length) return c.json({ error: 'Преподаватель не найден' }, 404);
        teacherId = String(tRows[0].id);
      } else {
        teacherId = user?.id || null;
      }
    }

    let courseId: string | null = null;
    if (typeof body.courseId === 'string' && body.courseId.trim()) {
      const cRows = await sql`SELECT id FROM courses WHERE id = ${body.courseId.trim()} LIMIT 1`;
      if (!cRows.length) return c.json({ error: 'Курс не найден' }, 404);
      courseId = String(cRows[0].id);
    }

    let expiresAt: string | null = null;
    if (body.expiresAt) {
      const parsed = new Date(body.expiresAt as string | number | Date);
      if (Number.isNaN(parsed.getTime())) return c.json({ error: 'Некорректная дата истечения' }, 400);
      expiresAt = parsed.toISOString();
    } else if (body.expiresInDays !== null) {
      const days = body.expiresInDays === undefined ? 14 : Number(body.expiresInDays);
      if (!Number.isFinite(days) || days <= 0 || days > 365) {
        return c.json({ error: 'expiresInDays должен быть от 1 до 365' }, 400);
      }
      expiresAt = new Date(Date.now() + days * 86_400_000).toISOString();
    }

    const rawCode = randomBytes(9).toString('base64url');
    const codeHash = sha256Hex(rawCode);
    const codePreview = `${rawCode.slice(0, 4)}…${rawCode.slice(-2)}`;
    const id = randomUUID();
    const rows = await sql`
      INSERT INTO invites (id, code_hash, code_preview, role, created_by, teacher_id, course_id, max_uses, expires_at)
      VALUES (${id}, ${codeHash}, ${codePreview}, ${role}, ${user?.id || null}, ${teacherId}, ${courseId}, ${maxUses}, ${expiresAt}::timestamptz)
      RETURNING *
    `;
    await writeAuditLog({
      actorId: user?.id || null,
      action: 'invite.create',
      entityType: 'invite',
      entityId: id,
      meta: { role, maxUses, courseId, teacherId },
    });
    return c.json({ invite: inviteRow(rows[0]), code: rawCode }, 201);
  });

  // DELETE /api/teacher/invites/:id (and /api/teacher/invites?id=...)
  async function deleteInviteHandler(c: AppContext) {
    const user = c.get('user');
    const isAdmin = Boolean(c.get('isAdminSecret')) || user?.role === 'admin';
    const body = c.req.param('id') ? null : await readJsonBody(c);
    const id = (c.req.param('id') || c.req.query('id') || (typeof body?.id === 'string' ? body.id : '')).trim();
    if (!id) return c.json({ error: 'Приглашение не найдено' }, 404);

    const rows = isAdmin
      ? await sql`DELETE FROM invites WHERE id = ${id} RETURNING id`
      : await sql`DELETE FROM invites WHERE id = ${id} AND (created_by = ${user!.id} OR teacher_id = ${user!.id}) RETURNING id`;

    if (!rows.length) return c.json({ error: 'Приглашение не найдено' }, 404);
    return c.json({ ok: true });
  }
  app.delete('/api/teacher/invites/:id', requireRole('teacher', 'admin'), deleteInviteHandler);
  app.delete('/api/teacher/invites', requireRole('teacher', 'admin'), deleteInviteHandler);

  // GET /api/teacher/students
  app.get('/api/teacher/students', requireRole('teacher', 'admin'), async (c) => {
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

    return c.json({
      students: rows.map((row) => ({
        ...publicUser(row),
        notes: row.teacher_notes || '',
        assignmentsCount: Number(row.assignments_count || 0),
        submissionsCount: Number(row.submissions_count || 0),
      })),
    });
  });

  // GET /api/teacher/students/:id
  app.get('/api/teacher/students/:id', requireRole('teacher', 'admin'), async (c) => {
    const studentId = c.req.param('id');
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

    return c.json({
      student: {
        ...publicUser(userRows[0]),
        notes: linkRows[0]?.notes || '',
      },
      enrollments,
      plans,
      assignments,
      submissions,
      topicMastery: mastery,
    });
  });

  // DELETE /api/teacher/students/:id
  app.delete('/api/teacher/students/:id', requireRole('teacher', 'admin'), async (c) => {
    const studentId = (c.req.param('id') || '').trim();
    const user = c.get('user');
    const isAdminSecret = Boolean(c.get('isAdminSecret'));
    const isAdmin = isAdminSecret || user?.role === 'admin';

    if (!(await canAccessStudent(user, studentId, { isAdminSecret }))) {
      return c.json({ error: 'Нет доступа к этому ученику' }, 403);
    }
    const userRows = await sql`SELECT id, role FROM users WHERE id = ${studentId} AND role = 'student' LIMIT 1`;
    if (!userRows.length) return c.json({ error: 'Ученик не найден' }, 404);

    const mode = (c.req.query('mode') || '').trim().toLowerCase();
    if (mode === 'unlink') {
      if (user?.id) await sql`DELETE FROM teacher_students WHERE teacher_id = ${user.id} AND student_id = ${studentId}`;
      await writeAuditLog({
        actorId: user?.id || null,
        action: 'teacher.student.unlink',
        entityType: 'user',
        entityId: studentId,
        meta: { mode: 'unlink' },
      });
      return c.json({ ok: true, mode: 'unlinked', studentId });
    }

    let canDeleteCompletely = isAdmin;
    if (!canDeleteCompletely && user?.id) {
      const otherTeachers = await sql`
        SELECT teacher_id FROM teacher_students WHERE student_id = ${studentId} AND teacher_id <> ${user.id} LIMIT 1
      `;
      canDeleteCompletely = otherTeachers.length === 0;
    }

    if (canDeleteCompletely) {
      await deleteUserCompletely(sql, storage, studentId, { actorId: user?.id || null, meta: { via: 'teacher_students' } });
      return c.json({ ok: true, mode: 'deleted', deletedUserId: studentId });
    }

    await sql`DELETE FROM teacher_students WHERE teacher_id = ${user!.id} AND student_id = ${studentId}`;
    await writeAuditLog({
      actorId: user?.id || null,
      action: 'teacher.student.unlink',
      entityType: 'user',
      entityId: studentId,
      meta: { reason: 'other_teachers_linked' },
    });
    return c.json({ ok: true, mode: 'unlinked', studentId });
  });

  // GET /api/admin/users
  app.get('/api/admin/users', requireRole('admin'), async (c) => {
    const [users, links] = await Promise.all([
      sql`SELECT * FROM users ORDER BY created_at DESC LIMIT 500`,
      sql`SELECT teacher_id, student_id, notes, created_at FROM teacher_students ORDER BY created_at DESC`,
    ]);
    return c.json({
      users: users.map(publicUser),
      teacherStudents: links.map((l) => ({
        teacherId: l.teacher_id,
        studentId: l.student_id,
        notes: l.notes,
        createdAt: l.created_at,
      })),
    });
  });

  // PATCH /api/admin/users and PATCH /api/admin/users/:id
  async function patchUserHandler(c: AppContext) {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    const id = (c.req.param('id') || (typeof body.id === 'string' ? body.id : '')).trim();
    if (!id) return c.json({ error: 'Не указан id пользователя' }, 400);

    const existing = await sql`SELECT * FROM users WHERE id = ${id} LIMIT 1`;
    if (!existing.length) return c.json({ error: 'Пользователь не найден' }, 404);
    const current = existing[0];

    const rawRole = body.role !== undefined ? body.role : current.role;
    if (rawRole !== 'student' && rawRole !== 'teacher' && rawRole !== 'admin') {
      return c.json({ error: 'Некорректная роль' }, 400);
    }
    const role: AuthRole = rawRole;
    const active = body.active !== undefined ? Boolean(body.active) : current.active;

    if (current.role === 'admin' && current.active !== false && (role !== 'admin' || !active)) {
      const otherAdmins = await sql`
        SELECT COUNT(*)::int AS cnt FROM users WHERE role = 'admin' AND active = true AND id <> ${id}
      `;
      if (Number(otherAdmins[0]?.cnt || 0) === 0) {
        return c.json({ error: 'Нельзя отключить или понизить последнего администратора' }, 400);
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
    if (!grammaticalGender) return c.json({ error: 'Некорректное значение grammaticalGender' }, 400);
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
    return c.json({ user: publicUser(rows[0]) });
  }
  app.patch('/api/admin/users', requireRole('admin'), patchUserHandler);
  app.patch('/api/admin/users/:id', requireRole('admin'), patchUserHandler);

  // DELETE /api/admin/users/:id
  app.delete('/api/admin/users/:id', requireRole('admin'), async (c) => {
    const id = (c.req.param('id') || '').trim();
    if (!id) return c.json({ error: 'Пользователь не найден' }, 404);

    const actor = c.get('user');
    if (actor && actor.id === id) return c.json({ error: 'Нельзя удалить собственную учётную запись' }, 400);

    const existing = await sql`SELECT id, role, active FROM users WHERE id = ${id} LIMIT 1`;
    if (!existing.length) return c.json({ error: 'Пользователь не найден' }, 404);

    if (existing[0].role === 'admin' && existing[0].active !== false) {
      const otherAdmins = await sql`
        SELECT COUNT(*)::int AS cnt FROM users WHERE role = 'admin' AND active = true AND id <> ${id}
      `;
      if (Number(otherAdmins[0]?.cnt || 0) === 0) return c.json({ error: 'Нельзя удалить последнего администратора' }, 400);
    }

    await deleteUserCompletely(sql, storage, id, { actorId: actor?.id || null, meta: { via: 'admin_users' } });
    return c.json({ ok: true, deletedUserId: id });
  });

  // POST /api/admin/teacher-students
  app.post('/api/admin/teacher-students', requireRole('admin'), async (c) => {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    const teacherId = typeof body.teacherId === 'string' ? body.teacherId.trim() : '';
    const studentId = typeof body.studentId === 'string' ? body.studentId.trim() : '';
    const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 2000) : '';
    if (!teacherId || !studentId) {
      return c.json({ error: 'Укажите teacherId и studentId' }, 400);
    }

    const [tRows, sRows] = await Promise.all([
      sql`SELECT id FROM users WHERE id = ${teacherId} AND role IN ('teacher', 'admin') LIMIT 1`,
      sql`SELECT id FROM users WHERE id = ${studentId} AND role = 'student' LIMIT 1`,
    ]);
    if (!tRows.length) return c.json({ error: 'Преподаватель не найден' }, 404);
    if (!sRows.length) return c.json({ error: 'Ученик не найден' }, 404);

    await sql`
      INSERT INTO teacher_students (teacher_id, student_id, notes)
      VALUES (${teacherId}, ${studentId}, ${notes})
      ON CONFLICT (teacher_id, student_id) DO UPDATE SET notes = EXCLUDED.notes
    `;

    return c.json({ ok: true, teacherId, studentId, notes }, 201);
  });

  // DELETE /api/admin/teacher-students
  app.delete('/api/admin/teacher-students', requireRole('admin'), async (c) => {
    const body = await readJsonBody(c);
    const teacherId = (c.req.query('teacherId') || (typeof body?.teacherId === 'string' ? body.teacherId : '')).trim();
    const studentId = (c.req.query('studentId') || (typeof body?.studentId === 'string' ? body.studentId : '')).trim();
    if (!teacherId || !studentId) {
      return c.json({ error: 'Укажите teacherId и studentId' }, 400);
    }
    const rows = await sql`
      DELETE FROM teacher_students
      WHERE teacher_id = ${teacherId} AND student_id = ${studentId}
      RETURNING teacher_id
    `;
    if (!rows.length) return c.json({ error: 'Связь не найдена' }, 404);
    return c.json({ ok: true });
  });
}
