import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type {
  AppContext,
  AppDeps,
  AppEnv,
  AppMiddleware,
  AuditLogEntry,
  AuthMiddlewareSet,
  AuthRole,
  AuthUser,
  CanAccessStudentOptions,
  DbRow,
  GrammaticalGender,
  PublicUser,
  SqlClient,
} from '../types.ts';
import { randomToken, safeEqualSecret, sha256Hex } from '../shared/crypto.ts';
import { extractBearerToken, isSecureRequest, readJsonBody, runInTx } from '../shared/http.ts';
import { hashPassword, verifyPassword } from '../shared/password.ts';
import { rateLimit } from '../shared/rate-limit.ts';
import { registerAuthAdminRoutes } from './auth-admin.ts';
import { seedDevPlatform } from './auth-dev-seed.ts';
import { issueEmailVerification, resolveAppOrigin } from './email-verification.ts';
import { createNotification } from './notifications.ts';

export { seedDevPlatform };

export const SESSION_COOKIE = 'math_session';
const SESSION_TTL_SEC = 30 * 24 * 60 * 60;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VALID_GENDERS: ReadonlySet<string> = new Set<GrammaticalGender>(['female', 'male', 'neutral']);
const REGISTER_LOCK_KEY = 7281901;

export interface CreateAuthHelpersOptions {
  sql: SqlClient;
  adminSecret?: string;
  tutorSecret?: string;
}

export interface SessionInfo {
  sessionId: string;
  expiresAt: string;
}

type ProfilePatchResult =
  | { error: string }
  | {
      error?: undefined;
      fullName: string;
      grammaticalGender: GrammaticalGender;
      grade: string;
      telegramContact: string;
      timezone: string;
      emailNotifications: boolean;
    };

type RegisterTxResult =
  | { error: string; status: ContentfulStatusCode }
  | {
      error?: undefined;
      user: DbRow;
      role: AuthRole;
      viaInvite: boolean;
      isFirstUser: boolean;
      invitedTeacherId: string | null;
    };

type BootstrapTxResult = { error: string; status: ContentfulStatusCode } | { error?: undefined; user: DbRow };

function isGrammaticalGender(value: unknown): value is GrammaticalGender {
  return typeof value === 'string' && VALID_GENDERS.has(value);
}

function isPublicSignupEnabled(deps?: Pick<AppDeps, 'publicSignupEnabled'>): boolean {
  if (typeof deps?.publicSignupEnabled === 'boolean') return deps.publicSignupEnabled;
  const raw = String(process.env.PUBLIC_SIGNUP_ENABLED ?? '')
    .trim()
    .toLowerCase();
  return raw !== 'false' && raw !== '0';
}

/**
 * Returns true when Telegram is the account's sole login method
 * (synthetic `@telegram.local` email or missing email/password hash).
 */
export function isTelegramOnlyAccount(row: DbRow | AuthUser | null | undefined): boolean {
  if (!row) return false;
  const email = typeof row.email === 'string' ? row.email.trim().toLowerCase() : '';
  if (!email || email.endsWith('@telegram.local')) return true;
  if ('password_hash' in row && (typeof row.password_hash !== 'string' || !row.password_hash)) {
    return true;
  }
  return false;
}

export function publicUser(row: AuthUser | DbRow | null | undefined): PublicUser | null {
  if (!row) return null;
  const gender = row.grammatical_gender;
  return {
    id: String(row.id),
    email: String(row.email),
    fullName: String(row.full_name),
    role: row.role as AuthRole,
    grammaticalGender: isGrammaticalGender(gender) ? gender : 'neutral',
    grade: typeof row.grade === 'string' ? row.grade : '',
    telegramId: row.telegram_id || null,
    telegramUsername: typeof row.telegram_username === 'string' ? row.telegram_username : '',
    telegramContact: typeof row.telegram_contact === 'string' ? row.telegram_contact : '',
    emailVerified: Boolean(row.email_verified_at),
    emailVerifiedAt: row.email_verified_at || null,
    emailNotifications: row.email_notifications !== false,
    timezone: row.timezone || 'Europe/Moscow',
    active: row.active !== false,
    createdAt: row.created_at,
  };
}

export function parseCookieValue(cookieHeader: string | null | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    if (key !== name) continue;
    const raw = part.slice(eq + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return null;
}

export async function resolveUserFromCookieHeader(
  sql: SqlClient,
  cookieHeader: string | null | undefined,
): Promise<AuthUser | null> {
  const rawToken = parseCookieValue(cookieHeader, SESSION_COOKIE);
  if (!rawToken) return null;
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
  if (!rows.length) return null;
  const { session_id: _sessionId, ...userRow } = rows[0];
  return userRow as AuthUser;
}

export async function writeAuditLog(
  sql: SqlClient,
  { actorId = null, action, entityType, entityId = '', meta = {} }: AuditLogEntry,
): Promise<void> {
  try {
    await sql`
      INSERT INTO audit_log (id, actor_id, action, entity_type, entity_id, meta)
      VALUES (${randomUUID()}, ${actorId}, ${action}, ${entityType}, ${String(entityId)}, ${JSON.stringify(meta)}::jsonb)
    `;
  } catch {
    // audit logging must never break primary request flow
  }
}

export async function canAccessStudent(
  sql: SqlClient,
  actor: AuthUser | null | undefined,
  studentId: string | null | undefined,
  { isAdminSecret = false }: CanAccessStudentOptions = {},
): Promise<boolean> {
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

export async function createSession(
  sql: SqlClient,
  c: AppContext,
  userId: string,
  isDev: boolean,
): Promise<SessionInfo> {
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

function validateProfilePatch(body: Record<string, unknown>, cur: DbRow): ProfilePatchResult {
  let fullName = String(cur.full_name ?? '');
  if (body.fullName !== undefined) {
    const t = typeof body.fullName === 'string' ? body.fullName.trim() : '';
    if (!t || t.length > 120) return { error: 'Укажите имя от 1 до 120 символов' };
    fullName = t;
  }
  let grammaticalGender: GrammaticalGender = isGrammaticalGender(cur.grammatical_gender)
    ? cur.grammatical_gender
    : 'neutral';
  if (body.grammaticalGender !== undefined) {
    if (!isGrammaticalGender(body.grammaticalGender)) {
      return { error: 'Некорректное значение grammaticalGender' };
    }
    grammaticalGender = body.grammaticalGender;
  }
  let grade = typeof cur.grade === 'string' ? cur.grade : '';
  if (body.grade !== undefined) {
    if (body.grade !== null && typeof body.grade !== 'string') return { error: 'Класс должен быть строкой' };
    const t = body.grade === null ? '' : body.grade.trim();
    if (t.length > 60) return { error: 'Класс не должен превышать 60 символов' };
    grade = t;
  }
  let telegramContact = typeof cur.telegram_contact === 'string' ? cur.telegram_contact : '';
  if (body.telegramContact !== undefined) {
    if (body.telegramContact !== null && typeof body.telegramContact !== 'string') {
      return { error: 'Контакт Telegram должен быть строкой' };
    }
    const t = body.telegramContact === null ? '' : body.telegramContact.trim();
    if (t.length > 64) return { error: 'Контакт Telegram не должен превышать 64 символа' };
    telegramContact = t;
  }
  if (body.telegramId !== undefined) {
    if (body.telegramId !== null && typeof body.telegramId !== 'string') {
      return { error: 'Telegram ID должен быть строкой' };
    }
    const requested = body.telegramId === null ? '' : body.telegramId.trim();
    if (requested.length > 64) return { error: 'Telegram ID не должен превышать 64 символа' };
    const requestedId = requested || null;
    const currentId = typeof cur.telegram_id === 'string' && cur.telegram_id.trim() ? cur.telegram_id.trim() : null;
    if (requestedId !== currentId) {
      if (isTelegramOnlyAccount(cur)) {
        return {
          error: 'Нельзя отвязать Telegram от аккаунта без почты и пароля — вы потеряете доступ.',
        };
      }
      return {
        error: 'Привязку Telegram нельзя изменить в профиле — используйте подтверждённую привязку.',
      };
    }
  }
  let timezone = typeof cur.timezone === 'string' && cur.timezone ? cur.timezone : 'Europe/Moscow';
  if (body.timezone !== undefined) {
    const t = typeof body.timezone === 'string' ? body.timezone.trim() : '';
    if (!t || t.length > 64) return { error: 'Часовой пояс должен содержать от 1 до 64 символов' };
    timezone = t;
  }
  let emailNotifications = cur.email_notifications !== false;
  if (body.emailNotifications !== undefined) {
    if (typeof body.emailNotifications !== 'boolean') {
      return { error: 'Параметр emailNotifications должен быть логическим значением' };
    }
    emailNotifications = body.emailNotifications;
  }
  return { fullName, grammaticalGender, grade, telegramContact, timezone, emailNotifications };
}

export function createAuthHelpers({ sql, adminSecret, tutorSecret }: CreateAuthHelpersOptions): AuthMiddlewareSet {
  const resolveActor: AppMiddleware = async (c, next) => {
    const bearer = extractBearerToken(c);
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
        c.set('user', userRow as AuthUser);
        c.set('sessionId', String(sessionId));
      }
    }

    await next();
  };

  const requireUser: AppMiddleware = async (c, next) => {
    if (!c.get('user')) return c.json({ error: 'Требуется вход в систему' }, 401);
    await next();
  };

  function requireRole(...roles: AuthRole[]): AppMiddleware {
    return async (c, next) => {
      const user = c.get('user');
      if (roles.includes('admin') && Boolean(c.get('isAdminSecret'))) {
        await next();
        return;
      }
      if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
      if (!roles.includes(user.role)) return c.json({ error: 'Недостаточно прав' }, 403);
      await next();
    };
  }

  return {
    resolveActor,
    requireUser,
    requireRole,
    publicUser,
    canAccessStudent: (actor, studentId, opts) => canAccessStudent(sql, actor, studentId, opts),
    writeAuditLog: (entry) => writeAuditLog(sql, entry),
  };
}

export function registerAuthRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, isDev, auth, mailer, jobs, logger, appUrl = process.env.APP_URL || '' } = deps;
  const { requireUser } = auth;

  const loginLimiter = rateLimit({ windowMs: 5 * 60_000, max: 30 });
  const registerLimiter = rateLimit({ windowMs: 15 * 60_000, max: 20 });
  const passwordLimiter = rateLimit({ windowMs: 5 * 60_000, max: 30 });
  const emailChangeLimiter = rateLimit({ windowMs: 15 * 60_000, max: 10 });
  const bootstrapLimiter = rateLimit({ windowMs: 15 * 60_000, max: 15 });

  // GET /api/auth/me
  app.get('/api/auth/me', async (c) => {
    const user = c.get('user');
    const existsRows = await sql<{ has_users: boolean }>`SELECT EXISTS(SELECT 1 FROM users) AS has_users`;
    const hasUsers = Boolean(existsRows[0]?.has_users);
    let unreadNotifications = 0;
    if (user) {
      const notifRows =
        await sql`SELECT COUNT(*)::int AS cnt FROM notifications WHERE user_id = ${user.id} AND read_at IS NULL`;
      unreadNotifications = Number(notifRows[0]?.cnt || 0);
    }
    return c.json({
      user: publicUser(user),
      unreadNotifications,
      hasUsers,
      emailVerificationEnabled: Boolean(mailer?.enabled),
      publicSignupEnabled: isPublicSignupEnabled(deps),
    });
  });

  // POST /api/auth/login
  app.post('/api/auth/login', loginLimiter, async (c) => {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!email || !password) return c.json({ error: 'Укажите email и пароль' }, 400);

    const rows = await sql`SELECT * FROM users WHERE LOWER(email) = ${email} LIMIT 1`;
    if (!rows.length || !rows[0].active) return c.json({ error: 'Неверный email или пароль' }, 401);
    if (!(await verifyPassword(password, rows[0].password_hash))) {
      return c.json({ error: 'Неверный email или пароль' }, 401);
    }

    await createSession(sql, c, String(rows[0].id), isDev);
    await writeAuditLog(sql, {
      actorId: String(rows[0].id),
      action: 'auth.login',
      entityType: 'user',
      entityId: String(rows[0].id),
    });
    return c.json({ user: publicUser(rows[0]) });
  });

  // POST /api/auth/logout
  app.post('/api/auth/logout', async (c) => {
    const sessionId = c.get('sessionId');
    const user = c.get('user');
    const rawToken = getCookie(c, SESSION_COOKIE);
    const body = await readJsonBody(c);
    const rawEndpoint = body && typeof body.endpoint === 'string' ? body.endpoint.trim() : '';
    const endpoint = rawEndpoint && rawEndpoint.length <= 2000 ? rawEndpoint : '';

    let resolvedSessionId = sessionId;
    let resolvedUserId = user?.id || null;
    if (!resolvedSessionId && rawToken) {
      const sessRows = await sql<{ id: string; user_id: string }>`
        SELECT id, user_id
        FROM sessions
        WHERE token_hash = ${sha256Hex(rawToken)}
        LIMIT 1
      `;
      if (sessRows.length) {
        resolvedSessionId = String(sessRows[0].id);
        resolvedUserId = String(sessRows[0].user_id);
      }
    }

    if (resolvedUserId) {
      if (endpoint && resolvedSessionId) {
        await sql`
          DELETE FROM push_subscriptions
          WHERE user_id = ${resolvedUserId}
            AND (endpoint = ${endpoint} OR session_id = ${resolvedSessionId})
        `;
      } else if (endpoint) {
        await sql`
          DELETE FROM push_subscriptions
          WHERE user_id = ${resolvedUserId}
            AND endpoint = ${endpoint}
        `;
      } else if (resolvedSessionId) {
        await sql`
          DELETE FROM push_subscriptions
          WHERE user_id = ${resolvedUserId}
            AND session_id = ${resolvedSessionId}
        `;
      }
    }

    if (resolvedSessionId) await sql`DELETE FROM sessions WHERE id = ${resolvedSessionId}`;
    else if (rawToken) await sql`DELETE FROM sessions WHERE token_hash = ${sha256Hex(rawToken)}`;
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
    const timezone =
      typeof body.timezone === 'string' && body.timezone.trim().length <= 64
        ? body.timezone.trim() || 'Europe/Moscow'
        : 'Europe/Moscow';

    let grammaticalGender: GrammaticalGender = 'neutral';
    if (body.grammaticalGender !== undefined && body.grammaticalGender !== null && body.grammaticalGender !== '') {
      if (!isGrammaticalGender(body.grammaticalGender)) {
        return c.json({ error: 'Некорректное значение grammaticalGender' }, 400);
      }
      grammaticalGender = body.grammaticalGender;
    }

    if (body.grade !== undefined && body.grade !== null && typeof body.grade !== 'string') {
      return c.json({ error: 'Класс должен быть строкой' }, 400);
    }
    const grade = typeof body.grade === 'string' ? body.grade.trim() : '';
    if (grade.length > 60) return c.json({ error: 'Класс не должен превышать 60 символов' }, 400);

    if (!EMAIL_RE.test(email) || email.length > 160) return c.json({ error: 'Укажите корректный email' }, 400);
    if (password.length < 6 || password.length > 128) {
      return c.json({ error: 'Пароль должен содержать от 6 до 128 символов' }, 400);
    }
    if (!fullName || fullName.length > 120) return c.json({ error: 'Укажите имя до 120 символов' }, 400);

    const passwordHash = await hashPassword(password);
    const userId = randomUUID();
    const publicSignupEnabled = isPublicSignupEnabled(deps);

    const result = await runInTx<RegisterTxResult>(sql, async (txSql) => {
      await txSql`SELECT pg_advisory_xact_lock(${REGISTER_LOCK_KEY})`;

      const existing = await txSql`SELECT id FROM users WHERE LOWER(email) = ${email} LIMIT 1`;
      if (existing.length) return { error: 'Пользователь с таким email уже зарегистрирован', status: 409 };

      const countRows = await txSql`SELECT COUNT(*)::int AS cnt FROM users`;
      const isFirstUser = Number(countRows[0]?.cnt || 0) === 0;
      let role: AuthRole = 'admin';
      let invite: DbRow | null = null;

      if (!isFirstUser) {
        if (inviteCode) {
          const inviteRows =
            await txSql`SELECT * FROM invites WHERE code_hash = ${sha256Hex(inviteCode)} LIMIT 1 FOR UPDATE`;
          if (!inviteRows.length) return { error: 'Приглашение недействительно или истекло', status: 400 };
          invite = inviteRows[0];
          if (invite.used_count >= invite.max_uses)
            return { error: 'Лимит использований приглашения исчерпан', status: 400 };
          if (invite.expires_at && new Date(invite.expires_at).getTime() <= Date.now()) {
            return { error: 'Срок действия приглашения истёк', status: 400 };
          }
          role = invite.role as AuthRole;

          const updated = await txSql`
            UPDATE invites SET used_count = used_count + 1
            WHERE id = ${invite.id} AND used_count < max_uses RETURNING *
          `;
          if (!updated.length) return { error: 'Лимит использований приглашения исчерпан', status: 400 };
        } else if (publicSignupEnabled) {
          // Public self-registration strictly forces student role regardless of request body
          role = 'student';
        } else {
          return { error: 'Для регистрации нужен код приглашения', status: 400 };
        }
      }

      const inserted = await txSql`
        INSERT INTO users (id, email, password_hash, full_name, role, grammatical_gender, grade, timezone)
        VALUES (${userId}, ${email}, ${passwordHash}, ${fullName}, ${role}, ${grammaticalGender}, ${grade}, ${timezone})
        RETURNING *
      `;
      if (invite && role === 'student' && invite.teacher_id) {
        await txSql`
          INSERT INTO teacher_students (teacher_id, student_id)
          VALUES (${invite.teacher_id}, ${userId}) ON CONFLICT (teacher_id, student_id) DO NOTHING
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
      const invitedTeacherId: string | null =
        invite && role === 'student' && invite.teacher_id ? String(invite.teacher_id) : null;
      return { user: inserted[0], role, viaInvite: Boolean(invite), isFirstUser, invitedTeacherId };
    });

    if (result.error !== undefined) return c.json({ error: result.error }, result.status);

    await createSession(sql, c, String(result.user.id), isDev);
    let verificationEmailSent = false;
    if (mailer?.enabled) {
      try {
        const issued = await issueEmailVerification({
          sql,
          mailer,
          jobs,
          logger,
          userId: String(result.user.id),
          email: String(result.user.email),
          fullName: String(result.user.full_name || ''),
          appOrigin: resolveAppOrigin(c, { isDev, appUrl }),
        });
        verificationEmailSent = Boolean(issued.sent);
      } catch (err) {
        logger?.warn?.('register_verification_email_failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (result.invitedTeacherId) {
      const studentLabel = result.user.grade
        ? `${result.user.full_name} (${result.user.grade})`
        : String(result.user.full_name || '');
      await createNotification({
        sql,
        jobs,
        mailer,
        appUrl: resolveAppOrigin(c, { isDev, appUrl }),
        logger,
        userId: result.invitedTeacherId,
        kind: 'student_joined',
        title: 'Новый ученик по приглашению',
        body: studentLabel,
        link: `/teacher/students/${result.user.id}`,
        payload: {
          studentId: result.user.id,
          studentName: result.user.full_name,
        },
        enqueueTelegram: true,
      }).catch((err: unknown) => {
        logger?.warn?.('student_joined_notification_failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }
    await writeAuditLog(sql, {
      actorId: String(result.user.id),
      action: 'auth.register',
      entityType: 'user',
      entityId: String(result.user.id),
      meta: { role: result.role, viaInvite: result.viaInvite, isFirstUser: result.isFirstUser, verificationEmailSent },
    });
    return c.json({ user: publicUser(result.user), verificationEmailSent }, 201);
  });

  // POST /api/auth/bootstrap-admin
  app.post('/api/auth/bootstrap-admin', bootstrapLimiter, async (c) => {
    if (!c.get('isAdminSecret')) return c.json({ error: 'Нет доступа' }, 401);

    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const fullName = typeof body.fullName === 'string' && body.fullName.trim() ? body.fullName.trim() : 'Администратор';
    if (!EMAIL_RE.test(email) || email.length > 160) return c.json({ error: 'Укажите корректный email' }, 400);
    if (password.length < 6 || password.length > 128) {
      return c.json({ error: 'Пароль должен содержать от 6 до 128 символов' }, 400);
    }

    const passwordHash = await hashPassword(password);
    const id = randomUUID();
    const result = await runInTx<BootstrapTxResult>(sql, async (txSql) => {
      await txSql`SELECT pg_advisory_xact_lock(${REGISTER_LOCK_KEY})`;
      const existingAdmin = await txSql`SELECT id FROM users WHERE role = 'admin' LIMIT 1`;
      if (existingAdmin.length) return { error: 'Администратор уже создан', status: 409 };
      const existingEmail = await txSql`SELECT id FROM users WHERE LOWER(email) = ${email} LIMIT 1`;
      if (existingEmail.length) return { error: 'Пользователь с таким email уже существует', status: 409 };
      const rows = await txSql`
        INSERT INTO users (id, email, password_hash, full_name, role)
        VALUES (${id}, ${email}, ${passwordHash}, ${fullName}, 'admin') RETURNING *
      `;
      return { user: rows[0] };
    });

    if (result.error !== undefined) return c.json({ error: result.error }, result.status);

    await createSession(sql, c, id, isDev);
    await writeAuditLog(sql, { actorId: id, action: 'auth.bootstrap_admin', entityType: 'user', entityId: id });
    return c.json({ user: publicUser(result.user) }, 201);
  });

  // GET /api/me/profile
  app.get('/api/me/profile', requireUser, async (c) => {
    const user = c.get('user')!;
    const rows = await sql`SELECT * FROM users WHERE id = ${user.id} LIMIT 1`;
    if (!rows.length) return c.json({ error: 'Пользователь не найден' }, 404);
    return c.json({
      user: publicUser(rows[0]),
      emailVerificationEnabled: Boolean(mailer?.enabled),
    });
  });

  // PATCH /api/me/profile
  app.patch('/api/me/profile', requireUser, async (c) => {
    const user = c.get('user')!;
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    const existing = await sql`SELECT * FROM users WHERE id = ${user.id} LIMIT 1`;
    if (!existing.length) return c.json({ error: 'Пользователь не найден' }, 404);

    const parsed = validateProfilePatch(body, existing[0]);
    if (parsed.error !== undefined) return c.json({ error: parsed.error }, 400);

    const rows = await sql`
      UPDATE users
      SET full_name = ${parsed.fullName}, grammatical_gender = ${parsed.grammaticalGender},
          grade = ${parsed.grade}, telegram_contact = ${parsed.telegramContact},
          timezone = ${parsed.timezone}, email_notifications = ${parsed.emailNotifications}
      WHERE id = ${user.id}
      RETURNING *
    `;

    await writeAuditLog(sql, {
      actorId: user.id,
      action: 'profile.update',
      entityType: 'user',
      entityId: user.id,
      meta: {
        grammaticalGender: parsed.grammaticalGender,
        grade: parsed.grade,
        emailNotifications: parsed.emailNotifications,
      },
    });
    return c.json({ user: publicUser(rows[0]) });
  });

  // POST /api/me/email
  app.post('/api/me/email', requireUser, emailChangeLimiter, async (c) => {
    const user = c.get('user')!;
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    const cleanEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!cleanEmail || !EMAIL_RE.test(cleanEmail) || cleanEmail.length > 160) {
      return c.json({ error: 'Укажите корректный адрес электронной почты' }, 400);
    }
    if (cleanEmail.endsWith('@telegram.local')) {
      return c.json({ error: 'Укажите настоящий адрес электронной почты' }, 400);
    }

    const existingRows = await sql`SELECT * FROM users WHERE id = ${user.id} LIMIT 1`;
    if (!existingRows.length) return c.json({ error: 'Пользователь не найден' }, 404);
    const cur = existingRows[0];

    if (typeof cur.email === 'string' && cur.email.trim().toLowerCase() === cleanEmail) {
      return c.json({ error: 'Этот адрес уже указан в вашем профиле' }, 400);
    }

    const dup = await sql`
      SELECT id FROM users
      WHERE LOWER(email) = ${cleanEmail} AND id <> ${user.id}
      LIMIT 1
    `;
    if (dup.length) {
      return c.json({ error: 'Этот адрес электронной почты уже занят' }, 409);
    }

    let updatedRow: DbRow | null = null;
    try {
      updatedRow = await runInTx(sql, async (txSql) => {
        const updated = await txSql`
          UPDATE users
          SET email = ${cleanEmail},
              email_verified_at = NULL,
              credentials_version = credentials_version + 1
          WHERE id = ${user.id}
          RETURNING *
        `;
        const row = updated[0] || null;
        if (row) {
          await txSql`
            DELETE FROM email_verification_tokens
            WHERE user_id = ${user.id} AND consumed_at IS NULL
          `;
          await txSql`
            DELETE FROM password_reset_tokens
            WHERE user_id = ${user.id} AND consumed_at IS NULL
          `;
        }
        return row;
      });
    } catch (err: unknown) {
      if (typeof err === 'object' && err !== null && 'code' in err && (err as { code?: unknown }).code === '23505') {
        return c.json({ error: 'Этот адрес электронной почты уже занят' }, 409);
      }
      throw err;
    }

    if (!updatedRow) return c.json({ error: 'Пользователь не найден' }, 404);

    let verificationEmailSent = false;
    if (mailer?.enabled) {
      try {
        const issued = await issueEmailVerification({
          sql,
          mailer,
          jobs,
          logger,
          userId: user.id,
          email: cleanEmail,
          fullName: String(updatedRow.full_name || ''),
          appOrigin: resolveAppOrigin(c, { isDev, appUrl }),
          deliverImmediately: true,
        });
        verificationEmailSent = Boolean(issued.sent);
      } catch (err) {
        logger?.warn?.('email_change_verification_failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    await writeAuditLog(sql, {
      actorId: user.id,
      action: 'profile.email_change',
      entityType: 'user',
      entityId: user.id,
      meta: { previousEmail: cur.email, newEmail: cleanEmail, verificationEmailSent },
    });

    return c.json({
      user: publicUser(updatedRow),
      verificationEmailSent,
    });
  });

  // POST /api/auth/change-password
  app.post('/api/auth/change-password', requireUser, passwordLimiter, async (c) => {
    const user = c.get('user')!;
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    if (!currentPassword) return c.json({ error: 'Укажите текущий пароль' }, 400);
    if (newPassword.length < 6 || newPassword.length > 128) {
      return c.json({ error: 'Новый пароль должен содержать от 6 до 128 символов' }, 400);
    }

    const rows = await sql`SELECT id, password_hash FROM users WHERE id = ${user.id} LIMIT 1`;
    if (!rows.length) return c.json({ error: 'Пользователь не найден' }, 404);
    if (!(await verifyPassword(currentPassword, rows[0].password_hash))) {
      return c.json({ error: 'Неверный текущий пароль' }, 400);
    }

    const nextHash = await hashPassword(newPassword);
    const currentSessionId = c.get('sessionId');
    await runInTx(sql, async (txSql) => {
      await txSql`
        UPDATE users
        SET password_hash = ${nextHash},
            credentials_version = credentials_version + 1
        WHERE id = ${user.id}
      `;
      await txSql`
        DELETE FROM password_reset_tokens
        WHERE user_id = ${user.id} AND consumed_at IS NULL
      `;
      if (currentSessionId) {
        await txSql`DELETE FROM sessions WHERE user_id = ${user.id} AND id <> ${currentSessionId}`;
      } else {
        await txSql`DELETE FROM sessions WHERE user_id = ${user.id}`;
      }
      await txSql`
        UPDATE oauth_tokens
        SET revoked_at = now()
        WHERE user_id = ${user.id} AND revoked_at IS NULL
      `;
      await txSql`DELETE FROM mcp_tokens WHERE user_id = ${user.id}`;
      await txSql`DELETE FROM push_subscriptions WHERE user_id = ${user.id}`;
    });

    await writeAuditLog(sql, {
      actorId: user.id,
      action: 'auth.change_password',
      entityType: 'user',
      entityId: user.id,
    });
    return c.json({ ok: true });
  });

  registerAuthAdminRoutes(app, deps);
}
