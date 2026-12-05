import { randomBytes, randomUUID } from 'node:crypto';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { randomToken, safeEqualSecret, sha256Hex } from '../shared/crypto.js';
import { hashPassword, verifyPassword } from '../shared/password.js';
import { rateLimit } from '../shared/rate-limit.js';

export const SESSION_COOKIE = 'math_session';
const SESSION_TTL_SEC = 30 * 24 * 60 * 60;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    role: row.role,
    telegramId: row.telegram_id || null,
    timezone: row.timezone || 'Europe/Moscow',
    active: row.active !== false,
    createdAt: row.created_at,
  };
}

export async function writeAuditLog(sql, { actorId = null, action, entityType, entityId = '', meta = {} }) {
  try {
    await sql`
      INSERT INTO audit_log (id, actor_id, action, entity_type, entity_id, meta)
      VALUES (${randomUUID()}, ${actorId}, ${action}, ${entityType}, ${String(entityId)}, ${JSON.stringify(meta)}::jsonb)
    `;
  } catch {
    // audit logging must never break primary request flow
  }
}

export async function canAccessStudent(sql, actor, studentId, { isAdminSecret = false } = {}) {
  if (isAdminSecret || actor?.role === 'admin') return true;
  if (!actor || !studentId) return false;
  if (actor.role === 'student') return actor.id === studentId;
  if (actor.role === 'teacher') {
    const rows = await sql`
      SELECT 1 FROM teacher_students
      WHERE teacher_id = ${actor.id} AND student_id = ${studentId}
      LIMIT 1
    `;
    return rows.length > 0;
  }
  return false;
}

function isSecureRequest(c, isDev) {
  if (isDev) return false;
  const proto = c.req.header('x-forwarded-proto');
  if (proto) return proto.split(',')[0].trim() === 'https';
  if (c.req.url.startsWith('https://')) return true;
  return process.env.NODE_ENV === 'production';
}

function extractBearer(c) {
  const auth = c.req.header('authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(auth);
  return match ? match[1].trim() : '';
}

async function createSession(sql, c, userId, isDev) {
  const token = randomToken(32);
  const tokenHash = sha256Hex(token);
  const sessionId = randomUUID();
  const expiresAt = new Date(Date.now() + SESSION_TTL_SEC * 1000).toISOString();
  const userAgent = (c.req.header('user-agent') || '').slice(0, 300);

  await sql`
    INSERT INTO sessions (id, user_id, token_hash, user_agent, expires_at)
    VALUES (${sessionId}, ${userId}, ${tokenHash}, ${userAgent}, ${expiresAt}::timestamptz)
  `;

  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_TTL_SEC,
    secure: isSecureRequest(c, isDev),
  });

  return { sessionId, expiresAt };
}

export function createAuthHelpers({ sql, adminSecret, tutorSecret }) {
  async function resolveActor(c, next) {
    const bearer = extractBearer(c);
    const isAdminSecret = Boolean(bearer && safeEqualSecret(bearer, adminSecret));
    const isTutorSecret = Boolean(bearer && safeEqualSecret(bearer, tutorSecret));

    c.set('isAdminSecret', isAdminSecret);
    c.set('isTutorSecret', isTutorSecret);
    c.set('user', null);
    c.set('sessionId', null);

    const rawToken = getCookie(c, SESSION_COOKIE);
    if (rawToken) {
      const tokenHash = sha256Hex(rawToken);
      const rows = await sql`
        SELECT u.*, s.id AS session_id
        FROM sessions s
        JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ${tokenHash}
          AND s.expires_at > now()
          AND u.active = true
        LIMIT 1
      `;
      if (rows.length) {
        const { session_id: sessionId, ...userRow } = rows[0];
        c.set('user', userRow);
        c.set('sessionId', sessionId);
      }
    }

    await next();
  }

  async function requireUser(c, next) {
    const user = c.get('user');
    if (!user) {
      return c.json({ error: 'Требуется вход в систему' }, 401);
    }
    await next();
  }

  function requireRole(...roles) {
    return async (c, next) => {
      const user = c.get('user');
      const isAdminSecret = Boolean(c.get('isAdminSecret'));
      if (roles.includes('admin') && isAdminSecret) {
        await next();
        return;
      }
      if (!user) {
        return c.json({ error: 'Требуется вход в систему' }, 401);
      }
      if (!roles.includes(user.role)) {
        return c.json({ error: 'Недостаточно прав' }, 403);
      }
      await next();
    };
  }

  return {
    resolveActor,
    requireUser,
    requireRole,
    canAccessStudent: (actor, studentId, opts) => canAccessStudent(sql, actor, studentId, opts),
    publicUser,
    writeAuditLog: (entry) => writeAuditLog(sql, entry),
  };
}

function inviteRow(row) {
  return {
    id: row.id,
    codePreview: row.code_preview,
    role: row.role,
    createdBy: row.created_by,
    teacherId: row.teacher_id,
    courseId: row.course_id,
    maxUses: row.max_uses,
    usedCount: row.used_count,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  };
}

async function readJsonBody(c) {
  try {
    const body = await c.req.json();
    return body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  } catch {
    return null;
  }
}

export function registerAuthRoutes(app, deps) {
  const { sql, isDev, auth } = deps;
  const { requireRole } = auth;

  const loginLimiter = rateLimit({ windowMs: 5 * 60_000, max: 30 });
  const registerLimiter = rateLimit({ windowMs: 15 * 60_000, max: 20 });

  // GET /api/auth/me
  app.get('/api/auth/me', async (c) => {
    const user = c.get('user');
    const countRows = await sql`SELECT COUNT(*)::int AS cnt FROM users`;
    const hasUsers = Number(countRows[0]?.cnt || 0) > 0;
    let unreadNotifications = 0;
    if (user) {
      const notifRows = await sql`
        SELECT COUNT(*)::int AS cnt
        FROM notifications
        WHERE user_id = ${user.id} AND read_at IS NULL
      `;
      unreadNotifications = Number(notifRows[0]?.cnt || 0);
    }
    return c.json({
      user: publicUser(user),
      unreadNotifications,
      hasUsers,
    });
  });

  // POST /api/auth/login
  app.post('/api/auth/login', loginLimiter, async (c) => {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!email || !password) {
      return c.json({ error: 'Укажите email и пароль' }, 400);
    }

    const rows = await sql`SELECT * FROM users WHERE LOWER(email) = ${email} LIMIT 1`;
    if (!rows.length || !rows[0].active) {
      return c.json({ error: 'Неверный email или пароль' }, 401);
    }

    const valid = await verifyPassword(password, rows[0].password_hash);
    if (!valid) {
      return c.json({ error: 'Неверный email или пароль' }, 401);
    }

    await createSession(sql, c, rows[0].id, isDev);
    await writeAuditLog(sql, { actorId: rows[0].id, action: 'auth.login', entityType: 'user', entityId: rows[0].id });

    return c.json({ user: publicUser(rows[0]) });
  });

  // POST /api/auth/logout
  app.post('/api/auth/logout', async (c) => {
    const sessionId = c.get('sessionId');
    const rawToken = getCookie(c, SESSION_COOKIE);
    if (sessionId) {
      await sql`DELETE FROM sessions WHERE id = ${sessionId}`;
    } else if (rawToken) {
      await sql`DELETE FROM sessions WHERE token_hash = ${sha256Hex(rawToken)}`;
    }
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    return c.json({ ok: true });
  });

  // POST /api/auth/register
  app.post('/api/auth/register', registerLimiter, async (c) => {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const rawName = typeof body.fullName === 'string' ? body.fullName : body.full_name;
    const fullName = typeof rawName === 'string' ? rawName.trim() : '';
    const inviteCode = typeof body.inviteCode === 'string' ? body.inviteCode.trim() : '';
    const timezone = typeof body.timezone === 'string' && body.timezone.trim().length <= 64 ? body.timezone.trim() : 'Europe/Moscow';

    if (!EMAIL_RE.test(email) || email.length > 160) {
      return c.json({ error: 'Укажите корректный email' }, 400);
    }
    if (password.length < 6 || password.length > 128) {
      return c.json({ error: 'Пароль должен содержать от 6 до 128 символов' }, 400);
    }
    if (!fullName || fullName.length > 120) {
      return c.json({ error: 'Укажите имя до 120 символов' }, 400);
    }

    const existing = await sql`SELECT id FROM users WHERE LOWER(email) = ${email} LIMIT 1`;
    if (existing.length) {
      return c.json({ error: 'Пользователь с таким email уже зарегистрирован' }, 409);
    }

    const countRows = await sql`SELECT COUNT(*)::int AS cnt FROM users`;
    const isFirstUser = Number(countRows[0]?.cnt || 0) === 0;

    let role = 'admin';
    let invite = null;

    if (!isFirstUser) {
      if (!inviteCode) {
        return c.json({ error: 'Для регистрации нужен код приглашения' }, 400);
      }
      const codeHash = sha256Hex(inviteCode);
      const inviteRows = await sql`SELECT * FROM invites WHERE code_hash = ${codeHash} LIMIT 1`;
      if (!inviteRows.length) {
        return c.json({ error: 'Приглашение недействительно или истекло' }, 400);
      }
      invite = inviteRows[0];
      if (invite.used_count >= invite.max_uses) {
        return c.json({ error: 'Лимит использований приглашения исчерпан' }, 400);
      }
      if (invite.expires_at && new Date(invite.expires_at).getTime() <= Date.now()) {
        return c.json({ error: 'Срок действия приглашения истёк' }, 400);
      }
      role = invite.role;
    }

    const passwordHash = await hashPassword(password);
    const userId = randomUUID();

    const applyRegistration = async (txSql) => {
      if (invite) {
        const updated = await txSql`
          UPDATE invites
          SET used_count = used_count + 1
          WHERE id = ${invite.id} AND used_count < max_uses
          RETURNING *
        `;
        if (!updated.length) {
          return null;
        }
      }

      const inserted = await txSql`
        INSERT INTO users (id, email, password_hash, full_name, role, timezone)
        VALUES (${userId}, ${email}, ${passwordHash}, ${fullName}, ${role}, ${timezone})
        RETURNING *
      `;

      if (invite && role === 'student' && invite.teacher_id) {
        await txSql`
          INSERT INTO teacher_students (teacher_id, student_id)
          VALUES (${invite.teacher_id}, ${userId})
          ON CONFLICT (teacher_id, student_id) DO NOTHING
        `;
      }

      if (invite && invite.course_id) {
        const courseRows = await txSql`SELECT id FROM courses WHERE id = ${invite.course_id} LIMIT 1`;
        if (courseRows.length) {
          await txSql`
            INSERT INTO enrollments (id, user_id, course_id, teacher_id, status)
            VALUES (${randomUUID()}, ${userId}, ${invite.course_id}, ${invite.teacher_id}, 'active')
            ON CONFLICT (user_id, course_id) DO NOTHING
          `;
        }
      }

      return inserted[0];
    };

    const createdUser = typeof sql.transaction === 'function'
      ? await sql.transaction(applyRegistration)
      : await applyRegistration(sql);

    if (!createdUser) {
      return c.json({ error: 'Лимит использований приглашения исчерпан' }, 400);
    }

    await createSession(sql, c, createdUser.id, isDev);
    await writeAuditLog(sql, {
      actorId: createdUser.id,
      action: 'auth.register',
      entityType: 'user',
      entityId: createdUser.id,
      meta: { role, viaInvite: Boolean(invite), isFirstUser },
    });

    return c.json({ user: publicUser(createdUser) }, 201);
  });

  // POST /api/auth/bootstrap-admin
  app.post('/api/auth/bootstrap-admin', async (c) => {
    if (!c.get('isAdminSecret')) {
      return c.json({ error: 'Нет доступа' }, 401);
    }
    const existingAdmin = await sql`SELECT id FROM users WHERE role = 'admin' LIMIT 1`;
    if (existingAdmin.length) {
      return c.json({ error: 'Администратор уже создан' }, 409);
    }

    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const fullName = typeof body.fullName === 'string' && body.fullName.trim() ? body.fullName.trim() : 'Администратор';

    if (!EMAIL_RE.test(email) || email.length > 160) {
      return c.json({ error: 'Укажите корректный email' }, 400);
    }
    if (password.length < 6 || password.length > 128) {
      return c.json({ error: 'Пароль должен содержать от 6 до 128 символов' }, 400);
    }

    const existingEmail = await sql`SELECT id FROM users WHERE LOWER(email) = ${email} LIMIT 1`;
    if (existingEmail.length) {
      return c.json({ error: 'Пользователь с таким email уже существует' }, 409);
    }

    const passwordHash = await hashPassword(password);
    const id = randomUUID();
    const rows = await sql`
      INSERT INTO users (id, email, password_hash, full_name, role)
      VALUES (${id}, ${email}, ${passwordHash}, ${fullName}, 'admin')
      RETURNING *
    `;

    await createSession(sql, c, id, isDev);
    await writeAuditLog(sql, { actorId: id, action: 'auth.bootstrap_admin', entityType: 'user', entityId: id });
    return c.json({ user: publicUser(rows[0]) }, 201);
  });

  // GET /api/teacher/invites
  app.get('/api/teacher/invites', requireRole('teacher', 'admin'), async (c) => {
    const user = c.get('user');
    const isAdmin = Boolean(c.get('isAdminSecret')) || user?.role === 'admin';
    const rows = isAdmin
      ? await sql`SELECT * FROM invites ORDER BY created_at DESC LIMIT 200`
      : await sql`
          SELECT * FROM invites
          WHERE created_by = ${user.id} OR teacher_id = ${user.id}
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
    const role = body.role === 'teacher' ? 'teacher' : 'student';

    if (role === 'teacher' && !isAdmin) {
      return c.json({ error: 'Только администратор может приглашать преподавателей' }, 403);
    }

    const maxUses = body.maxUses === undefined ? 1 : Number(body.maxUses);
    if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 100) {
      return c.json({ error: 'maxUses должен быть целым числом от 1 до 100' }, 400);
    }

    let teacherId = null;
    if (role === 'student') {
      if (!isAdmin) {
        teacherId = user.id;
      } else if (typeof body.teacherId === 'string' && body.teacherId.trim()) {
        const tRows = await sql`
          SELECT id FROM users WHERE id = ${body.teacherId.trim()} AND role IN ('teacher', 'admin') LIMIT 1
        `;
        if (!tRows.length) return c.json({ error: 'Преподаватель не найден' }, 404);
        teacherId = tRows[0].id;
      } else {
        teacherId = user?.id || null;
      }
    }

    let courseId = null;
    if (typeof body.courseId === 'string' && body.courseId.trim()) {
      const cRows = await sql`SELECT id FROM courses WHERE id = ${body.courseId.trim()} LIMIT 1`;
      if (!cRows.length) return c.json({ error: 'Курс не найден' }, 404);
      courseId = cRows[0].id;
    }

    let expiresAt = null;
    if (body.expiresAt) {
      const parsed = new Date(body.expiresAt);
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

    await writeAuditLog(sql, {
      actorId: user?.id || null,
      action: 'invite.create',
      entityType: 'invite',
      entityId: id,
      meta: { role, maxUses, courseId, teacherId },
    });

    return c.json({ invite: inviteRow(rows[0]), code: rawCode }, 201);
  });

  // DELETE /api/teacher/invites/:id (and /api/teacher/invites?id=...)
  async function deleteInviteHandler(c) {
    const user = c.get('user');
    const isAdmin = Boolean(c.get('isAdminSecret')) || user?.role === 'admin';
    const body = c.req.param('id') ? null : await readJsonBody(c);
    const id = (c.req.param('id') || c.req.query('id') || body?.id || '').trim();
    if (!id) return c.json({ error: 'Приглашение не найдено' }, 404);

    const rows = isAdmin
      ? await sql`DELETE FROM invites WHERE id = ${id} RETURNING id`
      : await sql`DELETE FROM invites WHERE id = ${id} AND (created_by = ${user.id} OR teacher_id = ${user.id}) RETURNING id`;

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
          WHERE ts.teacher_id = ${user.id} AND u.role = 'student'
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

    const allowed = await canAccessStudent(sql, user, studentId, { isAdminSecret });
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
        : Promise.resolve([]),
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
  async function patchUserHandler(c) {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    const id = (c.req.param('id') || body.id || '').trim();
    if (!id) return c.json({ error: 'Не указан id пользователя' }, 400);

    const existing = await sql`SELECT * FROM users WHERE id = ${id} LIMIT 1`;
    if (!existing.length) return c.json({ error: 'Пользователь не найден' }, 404);
    const current = existing[0];

    const role = body.role !== undefined ? body.role : current.role;
    if (!['student', 'teacher', 'admin'].includes(role)) {
      return c.json({ error: 'Некорректная роль' }, 400);
    }
    const active = body.active !== undefined ? Boolean(body.active) : current.active;
    const fullName = typeof body.fullName === 'string' && body.fullName.trim() ? body.fullName.trim().slice(0, 120) : current.full_name;
    const telegramId = body.telegramId === null ? null : typeof body.telegramId === 'string' ? body.telegramId.trim() || null : current.telegram_id;
    const timezone = typeof body.timezone === 'string' && body.timezone.trim() ? body.timezone.trim().slice(0, 64) : current.timezone;

    const rows = await sql`
      UPDATE users
      SET role = ${role}, active = ${active}, full_name = ${fullName}, telegram_id = ${telegramId}, timezone = ${timezone}
      WHERE id = ${id}
      RETURNING *
    `;

    if (!active) {
      await sql`DELETE FROM sessions WHERE user_id = ${id}`;
    }

    await writeAuditLog(sql, {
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
    const teacherId = (c.req.query('teacherId') || body?.teacherId || '').trim();
    const studentId = (c.req.query('studentId') || body?.studentId || '').trim();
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

/**
 * Dev-only demo data bootstrap. Runs ONLY when `isDev === true` AND `users` is empty.
 */
export async function seedDevPlatform(sql, { logger = null } = {}) {
  const countRows = await sql`SELECT COUNT(*)::int AS cnt FROM users`;
  if (Number(countRows[0]?.cnt || 0) > 0) return { seeded: false };

  const demoPasswordHash = await hashPassword('demo1234');

  const demoUsers = [
    { id: 'dev-admin', email: 'admin@math.local', fullName: 'Администратор', role: 'admin' },
    { id: 'dev-teacher', email: 'teacher@math.local', fullName: 'Мария Петровна', role: 'teacher' },
    { id: 'dev-student-1', email: 'student@math.local', fullName: 'Софья Орлова', role: 'student' },
    { id: 'dev-student-2', email: 'student2@math.local', fullName: 'Иван Кузнецов', role: 'student' },
  ];

  for (const u of demoUsers) {
    await sql`
      INSERT INTO users (id, email, password_hash, full_name, role)
      VALUES (${u.id}, ${u.email}, ${demoPasswordHash}, ${u.fullName}, ${u.role})
      ON CONFLICT (id) DO NOTHING
    `;
  }

  await sql`
    INSERT INTO teacher_students (teacher_id, student_id, notes)
    VALUES ('dev-teacher', 'dev-student-1', 'Основная программа 6–7 класс'),
           ('dev-teacher', 'dev-student-2', 'Подготовка к контрольной')
    ON CONFLICT (teacher_id, student_id) DO NOTHING
  `;

  await sql`
    INSERT INTO courses (id, slug, title, description, grade_range, status, owner_id)
    VALUES (
      'dev-course-1',
      'math-6-7',
      'Математика 6–7 класс',
      'Дроби, проценты, пропорции, линейные уравнения и основы алгебры.',
      '6–7',
      'active',
      'dev-teacher'
    )
    ON CONFLICT (id) DO NOTHING
  `;

  const demoModules = [
    { id: 'dev-mod-1', title: 'Дроби и проценты', topic: 'Дроби', sortOrder: 10 },
    { id: 'dev-mod-2', title: 'Уравнения и пропорции', topic: 'Уравнения', sortOrder: 20 },
    { id: 'dev-mod-3', title: 'Основы алгебры', topic: 'Алгебра', sortOrder: 30 },
  ];
  for (const mod of demoModules) {
    await sql`
      INSERT INTO modules (id, course_id, title, topic, sort_order)
      VALUES (${mod.id}, 'dev-course-1', ${mod.title}, ${mod.topic}, ${mod.sortOrder})
      ON CONFLICT (id) DO NOTHING
    `;
  }

  // Link synced repo notes to modules
  await sql`UPDATE notes SET module_id = 'dev-mod-1' WHERE id IN ('initial-note-01', 'initial-note-03') AND module_id IS NULL`;
  await sql`UPDATE notes SET module_id = 'dev-mod-2' WHERE id = 'initial-note-02' AND module_id IS NULL`;
  await sql`UPDATE notes SET module_id = 'dev-mod-3' WHERE id = 'initial-note-04' AND module_id IS NULL`;

  await sql`
    INSERT INTO enrollments (id, user_id, course_id, teacher_id, status)
    VALUES ('dev-enr-1', 'dev-student-1', 'dev-course-1', 'dev-teacher', 'active'),
           ('dev-enr-2', 'dev-student-2', 'dev-course-1', 'dev-teacher', 'active')
    ON CONFLICT (user_id, course_id) DO NOTHING
  `;

  const openHomework = {
    title: 'Линейные уравнения и подробное решение',
    description: 'Первые два задания проверяются автоматически, третье — развёрнутое решение текстом или фото из тетради.',
    questions: [
      {
        id: 'q1',
        type: 'number',
        topic: 'Уравнения',
        prompt: 'Решите уравнение $4x - 5 = 11$. Впишите значение $x$.',
        answer: 4,
        maxPoints: 1,
      },
      {
        id: 'q2',
        type: 'fraction',
        topic: 'Дроби',
        prompt: 'Вычислите $\\frac{1}{3} + \\frac{1}{6}$ и запишите ответ дробью.',
        answer: '1/2',
        maxPoints: 1,
      },
      {
        id: 'q3',
        type: 'open',
        topic: 'Уравнения',
        prompt: 'Решите уравнение $3(x - 2) + 4 = 2x + 5$ с подробной записью шагов или прикрепите фото решения.',
        answer: '$3x - 6 + 4 = 2x + 5 \\Rightarrow 3x - 2 = 2x + 5 \\Rightarrow x = 7$',
        rubric: '1 балл — раскрытие скобок, 1 балл — приведение подобных и перенос, 1 балл — верный ответ.',
        maxPoints: 3,
      },
    ],
  };

  await sql`
    INSERT INTO homework (id, title, data, module_id, grading_mode, allow_attachments, created_by)
    VALUES ('initial-homework-02', ${openHomework.title}, ${JSON.stringify(openHomework)}::jsonb, 'dev-mod-2', 'mixed', true, 'dev-teacher')
    ON CONFLICT (id) DO NOTHING
  `;
  await sql`UPDATE homework SET module_id = 'dev-mod-1', created_by = 'dev-teacher' WHERE id = 'initial-homework-01' AND module_id IS NULL`;

  const dueSoon = new Date(Date.now() + 3 * 86_400_000).toISOString();
  const dueWeek = new Date(Date.now() + 7 * 86_400_000).toISOString();

  await sql`
    INSERT INTO assignments (id, student_id, homework_id, teacher_id, title_override, due_at, max_attempts, status, show_answers_after_review)
    VALUES
      ('dev-asgn-1', 'dev-student-1', 'initial-homework-01', 'dev-teacher', '', ${dueSoon}::timestamptz, 3, 'todo', true),
      ('dev-asgn-2', 'dev-student-1', 'initial-homework-02', 'dev-teacher', '', ${dueWeek}::timestamptz, 3, 'todo', true)
    ON CONFLICT (id) DO NOTHING
  `;

  await sql`
    INSERT INTO study_plans (id, student_id, teacher_id, title, active)
    VALUES ('dev-plan-1', 'dev-student-1', 'dev-teacher', 'Учебный план: дроби и уравнения', true)
    ON CONFLICT (id) DO NOTHING
  `;

  const noteExists = await sql`SELECT id FROM notes WHERE id IN ('initial-note-01', 'initial-note-02')`;
  const noteIds = new Set(noteExists.map((r) => r.id));

  await sql`
    INSERT INTO plan_items (id, plan_id, kind, lesson_id, assignment_id, title, due_at, sort_order, status)
    VALUES
      ('dev-pi-1', 'dev-plan-1', 'lesson', ${noteIds.has('initial-note-01') ? 'initial-note-01' : null}, NULL, 'Повторить основное свойство дроби', ${dueSoon}::timestamptz, 10, 'todo'),
      ('dev-pi-2', 'dev-plan-1', 'assignment', NULL, 'dev-asgn-1', 'Дроби, проценты, пропорции и уравнения', ${dueSoon}::timestamptz, 20, 'todo'),
      ('dev-pi-3', 'dev-plan-1', 'lesson', ${noteIds.has('initial-note-02') ? 'initial-note-02' : null}, NULL, 'Разобрать линейные уравнения', ${dueWeek}::timestamptz, 30, 'todo'),
      ('dev-pi-4', 'dev-plan-1', 'assignment', NULL, 'dev-asgn-2', 'Линейные уравнения и подробное решение', ${dueWeek}::timestamptz, 40, 'todo')
    ON CONFLICT (id) DO NOTHING
  `;

  logger?.info?.('dev_platform_seeded', { users: demoUsers.length });
  return { seeded: true };
}
