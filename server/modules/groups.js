import { randomUUID } from 'node:crypto';
import { readJsonBody, runInTx } from '../shared/http.js';
import { buildNotificationEmail } from '../shared/mailer.js';
import { writeAuditLog } from './auth.js';
import { normalizeNotificationPrefs } from './push.js';

const DEFAULT_APP_URL = 'https://app.example.com';

function isAdminActor(c) {
  return Boolean(c.get('isAdminSecret')) || c.get('user')?.role === 'admin';
}

function parseOptionalDate(value) {
  if (value === undefined || value === null || value === '') return { ok: true, value: null };
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return { ok: false, value: null };
  return { ok: true, value: date.toISOString() };
}

function normalizeStudentIds(raw) {
  if (!Array.isArray(raw)) return null;
  const seen = new Set();
  const list = [];
  for (const item of raw) {
    if (typeof item !== 'string') return null;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    list.push(trimmed);
  }
  return list;
}

function formatMember(row) {
  return {
    id: row.student_id || row.id,
    fullName: row.full_name,
    email: row.email,
    grade: typeof row.grade === 'string' ? row.grade : '',
    addedAt: row.added_at || null,
  };
}

function formatGroup(row, members = []) {
  return {
    id: row.id,
    teacherId: row.teacher_id,
    title: row.title,
    description: typeof row.description === 'string' ? row.description : '',
    createdAt: row.created_at,
    members,
  };
}

async function hydrateGroups(sql, groupRows) {
  if (!groupRows.length) return [];
  const groupIds = groupRows.map((g) => g.id);
  const memberRows = await sql`
    SELECT m.group_id, m.student_id, m.added_at, u.full_name, u.email, u.grade
    FROM student_group_members m
    JOIN users u ON u.id = m.student_id
    WHERE m.group_id = ANY(${groupIds}::text[])
      AND u.active = true
    ORDER BY u.full_name ASC, m.added_at ASC
  `;
  const byGroup = new Map();
  for (const row of memberRows) {
    const list = byGroup.get(row.group_id) || [];
    list.push(formatMember(row));
    byGroup.set(row.group_id, list);
  }
  return groupRows.map((row) => formatGroup(row, byGroup.get(row.id) || []));
}

async function loadAuthorizedGroup(sql, c, groupId) {
  const rows = await sql`SELECT * FROM student_groups WHERE id = ${groupId} LIMIT 1`;
  if (!rows.length) return { error: 'Группа не найдена', status: 404 };
  const group = rows[0];
  const user = c.get('user');
  if (!isAdminActor(c) && group.teacher_id !== user?.id) {
    return { error: 'Нет доступа к этой группе', status: 403 };
  }
  return { group };
}

async function verifyStudentsForActor(sql, { user, isAdmin, studentIds }) {
  if (studentIds.length === 0) return { ok: true };
  if (studentIds.length > 200) {
    return { ok: false, status: 400, error: 'Слишком много учеников в одном запросе (максимум 200)' };
  }

  const foundUsers = await sql`
    SELECT id
    FROM users
    WHERE id = ANY(${studentIds}::text[])
      AND role = 'student'
      AND active = true
  `;
  const foundSet = new Set(foundUsers.map((r) => r.id));
  for (const sid of studentIds) {
    if (!foundSet.has(sid)) {
      return { ok: false, status: 404, error: 'Один или несколько учеников не найдены' };
    }
  }

  if (!isAdmin) {
    const linked = await sql`
      SELECT student_id
      FROM teacher_students
      WHERE teacher_id = ${user.id}
        AND student_id = ANY(${studentIds}::text[])
    `;
    const linkedSet = new Set(linked.map((r) => r.student_id));
    for (const sid of studentIds) {
      if (!linkedSet.has(sid)) {
        return { ok: false, status: 403, error: 'Ученик не закреплён за вашим кабинетом' };
      }
    }
  }

  return { ok: true };
}

function buildCtaUrl(appUrl, link) {
  const base = String(appUrl || DEFAULT_APP_URL).trim().replace(/\/+$/, '') || DEFAULT_APP_URL;
  const cleanLink = typeof link === 'string' ? link.trim() : '';
  if (!cleanLink) return `${base}/`;
  return `${base}${cleanLink.startsWith('/') ? cleanLink : `/${cleanLink}`}`;
}

export function registerGroupRoutes(app, ctx) {
  const { sql, auth, jobs = null, mailer = null, logger = null, appUrl = process.env.APP_URL || DEFAULT_APP_URL } = ctx;
  const { requireRole } = auth;

  // GET /api/teacher/groups
  app.get('/api/teacher/groups', requireRole('teacher', 'admin'), async (c) => {
    const user = c.get('user');
    const isAdmin = isAdminActor(c);
    const groupRows = isAdmin
      ? await sql`
          SELECT * FROM student_groups
          ORDER BY created_at DESC
          LIMIT 200
        `
      : await sql`
          SELECT * FROM student_groups
          WHERE teacher_id = ${user.id}
          ORDER BY created_at DESC
          LIMIT 200
        `;
    const groups = await hydrateGroups(sql, groupRows);
    return c.json({ groups });
  });

  // POST /api/teacher/groups
  app.post('/api/teacher/groups', requireRole('teacher', 'admin'), async (c) => {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    const user = c.get('user');
    const isAdmin = isAdminActor(c);
    const teacherId = user?.id || (isAdmin && typeof body.teacherId === 'string' ? body.teacherId.trim() : '');
    if (!teacherId) return c.json({ error: 'Требуется вход в систему' }, 401);

    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (!title || title.length > 120) {
      return c.json({ error: 'Укажите название группы от 1 до 120 символов' }, 400);
    }

    if (body.description !== undefined && body.description !== null && typeof body.description !== 'string') {
      return c.json({ error: 'Описание группы должно быть строкой' }, 400);
    }
    const description = typeof body.description === 'string' ? body.description.trim() : '';
    if (description.length > 500) {
      return c.json({ error: 'Описание группы не должно превышать 500 символов' }, 400);
    }

    let studentIds = [];
    if (body.studentIds !== undefined) {
      const normalized = normalizeStudentIds(body.studentIds);
      if (!normalized) {
        return c.json({ error: 'Поле studentIds должно быть массивом идентификаторов' }, 400);
      }
      studentIds = normalized;
    }

    const check = await verifyStudentsForActor(sql, { user, isAdmin, studentIds });
    if (!check.ok) return c.json({ error: check.error }, check.status);

    const groupId = randomUUID();
    const createdRow = await runInTx(sql, async (txSql) => {
      const rows = await txSql`
        INSERT INTO student_groups (id, teacher_id, title, description)
        VALUES (${groupId}, ${teacherId}, ${title}, ${description})
        RETURNING *
      `;
      for (const studentId of studentIds) {
        await txSql`
          INSERT INTO student_group_members (group_id, student_id)
          VALUES (${groupId}, ${studentId})
          ON CONFLICT (group_id, student_id) DO NOTHING
        `;
      }
      return rows[0];
    });

    const [group] = await hydrateGroups(sql, [createdRow]);
    await writeAuditLog(sql, {
      actorId: user?.id || null,
      action: 'group.create',
      entityType: 'student_group',
      entityId: groupId,
      meta: { title, memberCount: studentIds.length },
    });
    return c.json({ group }, 201);
  });

  // PATCH /api/teacher/groups/:id
  app.patch('/api/teacher/groups/:id', requireRole('teacher', 'admin'), async (c) => {
    const id = (c.req.param('id') || '').trim();
    if (!id) return c.json({ error: 'Группа не найдена' }, 404);

    const loaded = await loadAuthorizedGroup(sql, c, id);
    if (loaded.error) return c.json({ error: loaded.error }, loaded.status);

    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    let title = loaded.group.title;
    if (body.title !== undefined) {
      const next = typeof body.title === 'string' ? body.title.trim() : '';
      if (!next || next.length > 120) {
        return c.json({ error: 'Укажите название группы от 1 до 120 символов' }, 400);
      }
      title = next;
    }

    let description = loaded.group.description || '';
    if (body.description !== undefined) {
      if (body.description !== null && typeof body.description !== 'string') {
        return c.json({ error: 'Описание группы должно быть строкой' }, 400);
      }
      const next = body.description === null ? '' : body.description.trim();
      if (next.length > 500) {
        return c.json({ error: 'Описание группы не должно превышать 500 символов' }, 400);
      }
      description = next;
    }

    const updated = await sql`
      UPDATE student_groups
      SET title = ${title}, description = ${description}
      WHERE id = ${id}
      RETURNING *
    `;
    const [group] = await hydrateGroups(sql, updated);
    await writeAuditLog(sql, {
      actorId: c.get('user')?.id || null,
      action: 'group.update',
      entityType: 'student_group',
      entityId: id,
      meta: { title },
    });
    return c.json({ group });
  });

  // DELETE /api/teacher/groups/:id
  app.delete('/api/teacher/groups/:id', requireRole('teacher', 'admin'), async (c) => {
    const id = (c.req.param('id') || '').trim();
    if (!id) return c.json({ error: 'Группа не найдена' }, 404);

    const loaded = await loadAuthorizedGroup(sql, c, id);
    if (loaded.error) return c.json({ error: loaded.error }, loaded.status);

    await sql`DELETE FROM student_groups WHERE id = ${id}`;
    await writeAuditLog(sql, {
      actorId: c.get('user')?.id || null,
      action: 'group.delete',
      entityType: 'student_group',
      entityId: id,
      meta: { title: loaded.group.title },
    });
    return c.json({ ok: true, id });
  });

  // POST /api/teacher/groups/:id/members
  app.post('/api/teacher/groups/:id/members', requireRole('teacher', 'admin'), async (c) => {
    const id = (c.req.param('id') || '').trim();
    if (!id) return c.json({ error: 'Группа не найдена' }, 404);

    const loaded = await loadAuthorizedGroup(sql, c, id);
    if (loaded.error) return c.json({ error: loaded.error }, loaded.status);

    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    let studentIds = null;
    if (body.studentIds !== undefined) {
      studentIds = normalizeStudentIds(body.studentIds);
    } else if (typeof body.studentId === 'string' && body.studentId.trim()) {
      studentIds = [body.studentId.trim()];
    }

    if (!studentIds || studentIds.length === 0) {
      return c.json({ error: 'Укажите хотя бы одного ученика' }, 400);
    }

    const user = c.get('user');
    const isAdmin = isAdminActor(c);
    const check = await verifyStudentsForActor(sql, { user, isAdmin, studentIds });
    if (!check.ok) return c.json({ error: check.error }, check.status);

    await runInTx(sql, async (txSql) => {
      for (const studentId of studentIds) {
        await txSql`
          INSERT INTO student_group_members (group_id, student_id)
          VALUES (${id}, ${studentId})
          ON CONFLICT (group_id, student_id) DO NOTHING
        `;
      }
    });

    const [group] = await hydrateGroups(sql, [loaded.group]);
    await writeAuditLog(sql, {
      actorId: user?.id || null,
      action: 'group.members_add',
      entityType: 'student_group',
      entityId: id,
      meta: { addedCount: studentIds.length },
    });
    return c.json({ ok: true, group });
  });

  // DELETE /api/teacher/groups/:id/members/:studentId
  app.delete('/api/teacher/groups/:id/members/:studentId', requireRole('teacher', 'admin'), async (c) => {
    const id = (c.req.param('id') || '').trim();
    const studentId = (c.req.param('studentId') || '').trim();
    if (!id || !studentId) return c.json({ error: 'Группа или ученик не найдены' }, 404);

    const loaded = await loadAuthorizedGroup(sql, c, id);
    if (loaded.error) return c.json({ error: loaded.error }, loaded.status);

    await sql`
      DELETE FROM student_group_members
      WHERE group_id = ${id} AND student_id = ${studentId}
    `;

    const [group] = await hydrateGroups(sql, [loaded.group]);
    await writeAuditLog(sql, {
      actorId: c.get('user')?.id || null,
      action: 'group.member_remove',
      entityType: 'student_group',
      entityId: id,
      meta: { studentId },
    });
    return c.json({ ok: true, group });
  });

  // POST /api/teacher/groups/:id/assign
  app.post('/api/teacher/groups/:id/assign', requireRole('teacher', 'admin'), async (c) => {
    const id = (c.req.param('id') || '').trim();
    if (!id) return c.json({ error: 'Группа не найдена' }, 404);

    const loaded = await loadAuthorizedGroup(sql, c, id);
    if (loaded.error) return c.json({ error: loaded.error }, loaded.status);

    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    const homeworkId = typeof body.homeworkId === 'string' ? body.homeworkId.trim() : '';
    if (!homeworkId) return c.json({ error: 'Укажите homeworkId' }, 400);

    const hwRows = await sql`
      SELECT id, title
      FROM homework
      WHERE id = ${homeworkId}
      LIMIT 1
    `;
    if (!hwRows.length) return c.json({ error: 'Домашнее задание не найдено' }, 404);

    const due = parseOptionalDate(body.dueAt);
    if (!due.ok) return c.json({ error: 'Некорректная дата dueAt' }, 400);

    const maxAttempts = body.maxAttempts === undefined ? 3 : Number(body.maxAttempts);
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 50) {
      return c.json({ error: 'maxAttempts должен быть целым числом от 1 до 50' }, 400);
    }

    const titleOverride = typeof body.titleOverride === 'string' ? body.titleOverride.trim().slice(0, 160) : '';
    const showAnswersAfterReview =
      body.showAnswersAfterReview !== undefined ? Boolean(body.showAnswersAfterReview) : true;
    const displayTitle = titleOverride || hwRows[0].title;

    const user = c.get('user');
    const isAdmin = isAdminActor(c);
    const members = isAdmin
      ? await sql`
          SELECT
            u.id,
            u.email,
            u.full_name,
            u.email_verified_at,
            u.email_notifications,
            u.notification_prefs,
            u.active,
            EXISTS (
              SELECT 1 FROM push_subscriptions ps WHERE ps.user_id = u.id
            ) AS has_push_subscriptions
          FROM student_group_members m
          JOIN users u ON u.id = m.student_id
          WHERE m.group_id = ${id}
            AND u.role = 'student'
            AND u.active = true
          ORDER BY u.full_name ASC, m.added_at ASC
        `
      : await sql`
          SELECT
            u.id,
            u.email,
            u.full_name,
            u.email_verified_at,
            u.email_notifications,
            u.notification_prefs,
            u.active,
            EXISTS (
              SELECT 1 FROM push_subscriptions ps WHERE ps.user_id = u.id
            ) AS has_push_subscriptions
          FROM student_group_members m
          JOIN users u ON u.id = m.student_id
          JOIN teacher_students ts ON ts.student_id = u.id AND ts.teacher_id = ${user.id}
          WHERE m.group_id = ${id}
            AND u.role = 'student'
            AND u.active = true
          ORDER BY u.full_name ASC, m.added_at ASC
        `;

    if (members.length === 0) {
      return c.json({ error: 'В группе пока нет учеников' }, 400);
    }

    const assignedBy = user?.id || loaded.group.teacher_id || null;
    const created = await runInTx(sql, async (txSql) => {
      const items = [];
      for (const member of members) {
        const assignmentId = randomUUID();
        const notificationId = randomUUID();
        const link = `/assignment/${assignmentId}`;
        await txSql`
          INSERT INTO assignments (
            id, student_id, homework_id, teacher_id, title_override,
            due_at, max_attempts, status, show_answers_after_review
          )
          VALUES (
            ${assignmentId}, ${member.id}, ${homeworkId}, ${assignedBy}, ${titleOverride},
            ${due.value}::timestamptz, ${maxAttempts}, 'todo', ${showAnswersAfterReview}
          )
        `;
        await txSql`
          INSERT INTO notifications (id, user_id, kind, title, body, link, payload)
          VALUES (
            ${notificationId},
            ${member.id},
            'assignment_assigned',
            'Новое задание',
            ${displayTitle},
            ${link},
            ${JSON.stringify({ assignmentId, homeworkId, groupId: id })}::jsonb
          )
        `;
        items.push({ member, assignmentId, notificationId, link });
      }
      return items;
    });

    if (jobs && typeof jobs.enqueueJob === 'function') {
      let jobsToKick = 0;
      let shouldKick = false;

      for (const item of created) {
        const prefs = normalizeNotificationPrefs(item.member.notification_prefs);
        if (prefs.assignments === false) continue;

        if (item.member.has_push_subscriptions) {
          await jobs
            .enqueueJob({
              queue: 'web_push',
              payload: {
                userId: item.member.id,
                notificationId: item.notificationId,
                kind: 'assignment_assigned',
                title: 'Новое задание',
                body: displayTitle,
                link: item.link,
                url: item.link,
                tag: 'assignment_assigned',
              },
            })
            .then(() => {
              jobsToKick += 1;
              shouldKick = true;
            })
            .catch(() => {});
        }

        await jobs
          .enqueueJob({
            queue: 'telegram_notify',
            payload: {
              userId: item.member.id,
              notificationId: item.notificationId,
              kind: 'assignment_assigned',
              title: 'Новое задание',
              body: displayTitle,
              link: item.link,
              assignmentId: item.assignmentId,
              homeworkId,
              groupId: id,
            },
          })
          .then(() => {
            jobsToKick += 1;
          })
          .catch(() => {});

        const recipientEmail =
          typeof item.member.email === 'string' ? item.member.email.trim().toLowerCase() : '';
        if (
          mailer?.enabled &&
          recipientEmail &&
          !recipientEmail.endsWith('@telegram.local') &&
          item.member.email_verified_at &&
          item.member.email_notifications !== false
        ) {
          try {
            const buildEmail =
              typeof mailer.buildNotificationEmail === 'function'
                ? mailer.buildNotificationEmail
                : buildNotificationEmail;
            const emailContent = buildEmail({
              fullName: item.member.full_name || '',
              title: 'Новое задание',
              body: displayTitle,
              ctaLabel: 'Открыть задание',
              ctaUrl: buildCtaUrl(appUrl, item.link),
            });
            await jobs.enqueueJob({
              queue: 'send_email',
              payload: {
                to: recipientEmail,
                subject: emailContent.subject,
                text: emailContent.text,
                html: emailContent.html,
                userId: item.member.id,
                notificationId: item.notificationId,
                kind: 'assignment_assigned',
              },
            });
            jobsToKick += 1;
            shouldKick = true;
          } catch (err) {
            logger?.warn?.('group_assign_email_enqueue_failed', {
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
      }

      if (shouldKick && jobsToKick > 0 && typeof jobs.processNext === 'function') {
        const maxKicks = Math.min(jobsToKick, 50);
        void (async () => {
          for (let i = 0; i < maxKicks; i += 1) {
            if (!(await jobs.processNext())) break;
          }
        })().catch((err) => {
          logger?.warn?.('group_assign_dispatch_kick_failed', {
            error: err instanceof Error ? err.message : String(err),
          });
        });
      }
    }

    const assignmentIds = created.map((item) => item.assignmentId);
    await writeAuditLog(sql, {
      actorId: user?.id || null,
      action: 'group.bulk_assign',
      entityType: 'student_group',
      entityId: id,
      meta: { homeworkId, assignedCount: assignmentIds.length, assignmentIds },
    });

    return c.json(
      {
        ok: true,
        assignedCount: assignmentIds.length,
        assignmentIds,
      },
      201,
    );
  });
}
