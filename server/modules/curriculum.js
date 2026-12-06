import { randomUUID } from 'node:crypto';
import { grade, sanitizeHomework } from '../../lib.js';
import { canAccessStudent, writeAuditLog } from './auth.js';
import { updateTopicMastery } from './mastery.js';

async function readJsonBody(c) {
  try {
    const body = await c.req.json();
    return body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  } catch {
    return null;
  }
}

function slugifyCourse(title) {
  const base = String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9а-яё]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `${base || 'course'}-${randomUUID().slice(0, 6)}`;
}

function sanitizeIds(value, ids) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((id) => typeof id === 'string' && ids.has(id)))];
}

function sanitizeSelfChecks(value, ids) {
  const clean = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return clean;
  for (const [id, check] of Object.entries(value)) {
    if (ids.has(id) && (check === 'alone' || check === 'hint' || check === 'stuck')) {
      clean[id] = check;
    }
  }
  return clean;
}

function formatCourse(row, modules = []) {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    description: row.description,
    gradeRange: row.grade_range,
    status: row.status,
    ownerId: row.owner_id,
    createdAt: row.created_at,
    modules,
  };
}

function formatModule(row) {
  return {
    id: row.id,
    courseId: row.course_id,
    title: row.title,
    topic: row.topic,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
  };
}

function formatPlan(row, items = []) {
  return {
    id: row.id,
    studentId: row.student_id,
    teacherId: row.teacher_id,
    title: row.title,
    active: row.active,
    createdAt: row.created_at,
    items,
  };
}

function formatPlanItem(row) {
  return {
    id: row.id,
    planId: row.plan_id,
    kind: row.kind,
    lessonId: row.lesson_id,
    assignmentId: row.assignment_id,
    title: row.title,
    dueAt: row.due_at,
    sortOrder: row.sort_order,
    status: row.status,
    createdAt: row.created_at,
  };
}

function formatAssignment(row) {
  return {
    id: row.id,
    studentId: row.student_id,
    homeworkId: row.homework_id,
    teacherId: row.teacher_id,
    titleOverride: row.title_override || '',
    title: row.title_override || row.homework_title || '',
    dueAt: row.due_at,
    maxAttempts: row.max_attempts,
    status: row.status,
    showAnswersAfterReview: row.show_answers_after_review,
    createdAt: row.created_at,
    ...(row.grading_mode !== undefined ? { gradingMode: row.grading_mode } : {}),
    ...(row.allow_attachments !== undefined ? { allowAttachments: row.allow_attachments } : {}),
    ...(row.attempts_used !== undefined ? { attemptsUsed: Number(row.attempts_used || 0) } : {}),
  };
}

function formatProgress(row) {
  return {
    userId: row.user_id,
    lessonId: row.lesson_id,
    status: row.status,
    scrollPct: Number(row.scroll_pct || 0),
    bookmarks: Array.isArray(row.bookmarks) ? row.bookmarks : [],
    completedAt: row.completed_at,
    updatedAt: row.updated_at,
  };
}

function parseOptionalDate(value) {
  if (value === undefined || value === null || value === '') return { ok: true, value: null };
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return { ok: false, value: null };
  return { ok: true, value: date.toISOString() };
}

export function registerCurriculumRoutes(app, deps) {
  const { sql, storage, auth, checkAccess } = deps;
  const { requireUser, requireRole } = auth;

  // ---------------------------------------------------------------------------
  // Courses & Modules
  // ---------------------------------------------------------------------------

  app.get('/api/courses', requireUser, async (c) => {
    const user = c.get('user');
    const isStaff = user.role === 'admin' || user.role === 'teacher';

    const courses = isStaff
      ? await sql`SELECT * FROM courses ORDER BY created_at DESC LIMIT 100`
      : await sql`
          SELECT DISTINCT c.*
          FROM courses c
          LEFT JOIN enrollments e ON e.course_id = c.id AND e.user_id = ${user.id} AND e.status = 'active'
          LEFT JOIN entitlements ent ON ent.user_id = ${user.id} AND ent.scope_type = 'course' AND (ent.scope_id = c.id OR ent.scope_id = '') AND ent.status = 'active'
          WHERE c.status = 'active' AND (e.id IS NOT NULL OR ent.id IS NOT NULL)
          ORDER BY c.created_at DESC
          LIMIT 100
        `;

    if (!courses.length) return c.json({ courses: [] });

    const allModules = await sql`SELECT * FROM modules ORDER BY sort_order ASC, created_at ASC`;
    const byCourse = new Map();
    for (const mod of allModules) {
      const list = byCourse.get(mod.course_id) || [];
      list.push(formatModule(mod));
      byCourse.set(mod.course_id, list);
    }

    return c.json({
      courses: courses.map((course) => formatCourse(course, byCourse.get(course.id) || [])),
    });
  });

  app.get('/api/courses/:id', requireUser, async (c) => {
    const user = c.get('user');
    const courseId = c.req.param('id');
    const rows = await sql`SELECT * FROM courses WHERE id = ${courseId} LIMIT 1`;
    if (!rows.length) return c.json({ error: 'Курс не найден' }, 404);

    const allowed = await checkAccess({ sql, user, scopeType: 'course', scopeId: courseId });
    if (!allowed) return c.json({ error: 'Нет доступа к курсу' }, 403);

    const modules = await sql`
      SELECT * FROM modules WHERE course_id = ${courseId} ORDER BY sort_order ASC, created_at ASC
    `;
    const notes = await sql`
      SELECT id, title, topic, summary, module_id, sort_order
      FROM notes
      WHERE module_id IN (SELECT id FROM modules WHERE course_id = ${courseId})
      ORDER BY sort_order ASC, created_at ASC
    `;

    const notesByModule = new Map();
    for (const n of notes) {
      const list = notesByModule.get(n.module_id) || [];
      list.push({ id: n.id, title: n.title, topic: n.topic, summary: n.summary, order: n.sort_order });
      notesByModule.set(n.module_id, list);
    }

    return c.json({
      course: formatCourse(
        rows[0],
        modules.map((m) => ({ ...formatModule(m), notes: notesByModule.get(m.id) || [] })),
      ),
    });
  });

  app.post('/api/courses', requireRole('teacher', 'admin'), async (c) => {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (!title || title.length > 160) {
      return c.json({ error: 'Укажите название курса до 160 символов' }, 400);
    }
    const slug = typeof body.slug === 'string' && body.slug.trim()
      ? body.slug.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 80)
      : slugifyCourse(title);
    const description = typeof body.description === 'string' ? body.description.trim().slice(0, 2000) : '';
    const gradeRange = typeof body.gradeRange === 'string' ? body.gradeRange.trim().slice(0, 40) : '';
    const status = body.status === 'archived' || body.status === 'draft' ? body.status : 'active';
    const id = randomUUID();
    const ownerId = c.get('user')?.id || null;

    const existingSlug = await sql`SELECT id FROM courses WHERE slug = ${slug} LIMIT 1`;
    if (existingSlug.length) {
      return c.json({ error: 'Курс с таким slug уже существует' }, 409);
    }

    const rows = await sql`
      INSERT INTO courses (id, slug, title, description, grade_range, status, owner_id)
      VALUES (${id}, ${slug}, ${title}, ${description}, ${gradeRange}, ${status}, ${ownerId})
      RETURNING *
    `;

    return c.json({ course: formatCourse(rows[0], []) }, 201);
  });

  async function updateCourseHandler(c) {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);
    const id = (c.req.param('id') || body.id || '').trim();
    if (!id) return c.json({ error: 'Курс не найден' }, 404);

    const existing = await sql`SELECT * FROM courses WHERE id = ${id} LIMIT 1`;
    if (!existing.length) return c.json({ error: 'Курс не найден' }, 404);

    const user = c.get('user');
    const isAdmin = Boolean(c.get('isAdminSecret')) || user?.role === 'admin';
    if (!isAdmin && existing[0].owner_id && existing[0].owner_id !== user.id) {
      return c.json({ error: 'Нет доступа к этому курсу' }, 403);
    }

    const cur = existing[0];
    const title = body.title !== undefined ? String(body.title).trim() : cur.title;
    if (!title || title.length > 160) return c.json({ error: 'Укажите название курса до 160 символов' }, 400);
    const description = body.description !== undefined ? String(body.description).trim().slice(0, 2000) : cur.description;
    const gradeRange = body.gradeRange !== undefined ? String(body.gradeRange).trim().slice(0, 40) : cur.grade_range;
    const status = body.status !== undefined && ['active', 'draft', 'archived'].includes(body.status) ? body.status : cur.status;

    const rows = await sql`
      UPDATE courses
      SET title = ${title}, description = ${description}, grade_range = ${gradeRange}, status = ${status}
      WHERE id = ${id}
      RETURNING *
    `;
    const modules = await sql`SELECT * FROM modules WHERE course_id = ${id} ORDER BY sort_order ASC, created_at ASC`;
    return c.json({ course: formatCourse(rows[0], modules.map(formatModule)) });
  }
  app.put('/api/courses/:id', requireRole('teacher', 'admin'), updateCourseHandler);
  app.put('/api/courses', requireRole('teacher', 'admin'), updateCourseHandler);

  async function deleteCourseHandler(c) {
    const body = c.req.param('id') ? null : await readJsonBody(c);
    const id = (c.req.param('id') || c.req.query('id') || body?.id || '').trim();
    if (!id) return c.json({ error: 'Курс не найден' }, 404);

    const existing = await sql`SELECT * FROM courses WHERE id = ${id} LIMIT 1`;
    if (!existing.length) return c.json({ error: 'Курс не найден' }, 404);

    const user = c.get('user');
    const isAdmin = Boolean(c.get('isAdminSecret')) || user?.role === 'admin';
    if (!isAdmin && existing[0].owner_id && existing[0].owner_id !== user.id) {
      return c.json({ error: 'Нет доступа к этому курсу' }, 403);
    }

    await sql`DELETE FROM courses WHERE id = ${id}`;
    return c.json({ ok: true });
  }
  app.delete('/api/courses/:id', requireRole('teacher', 'admin'), deleteCourseHandler);
  app.delete('/api/courses', requireRole('teacher', 'admin'), deleteCourseHandler);

  app.post('/api/courses/:id/modules', requireRole('teacher', 'admin'), async (c) => {
    const courseId = c.req.param('id');
    const courseRows = await sql`SELECT * FROM courses WHERE id = ${courseId} LIMIT 1`;
    if (!courseRows.length) return c.json({ error: 'Курс не найден' }, 404);

    const user = c.get('user');
    const isAdmin = Boolean(c.get('isAdminSecret')) || user?.role === 'admin';
    if (!isAdmin && courseRows[0].owner_id && courseRows[0].owner_id !== user.id) {
      return c.json({ error: 'Нет доступа к этому курсу' }, 403);
    }

    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (!title || title.length > 160) {
      return c.json({ error: 'Укажите название модуля до 160 символов' }, 400);
    }
    const topic = typeof body.topic === 'string' ? body.topic.trim().slice(0, 60) : '';
    const sortOrder = Number.isInteger(body.sortOrder) ? body.sortOrder : 100;
    const id = randomUUID();

    const rows = await sql`
      INSERT INTO modules (id, course_id, title, topic, sort_order)
      VALUES (${id}, ${courseId}, ${title}, ${topic}, ${sortOrder})
      RETURNING *
    `;
    return c.json({ module: formatModule(rows[0]) }, 201);
  });

  async function deleteModuleHandler(c) {
    const courseId = c.req.param('id');
    const courseRows = await sql`SELECT * FROM courses WHERE id = ${courseId} LIMIT 1`;
    if (!courseRows.length) return c.json({ error: 'Курс не найден' }, 404);

    const user = c.get('user');
    const isAdmin = Boolean(c.get('isAdminSecret')) || user?.role === 'admin';
    if (!isAdmin && courseRows[0].owner_id && courseRows[0].owner_id !== user.id) {
      return c.json({ error: 'Нет доступа к этому курсу' }, 403);
    }

    const body = c.req.param('moduleId') ? null : await readJsonBody(c);
    const moduleId = (c.req.param('moduleId') || c.req.query('moduleId') || c.req.query('id') || body?.moduleId || body?.id || '').trim();
    if (!moduleId) return c.json({ error: 'Модуль не найден' }, 404);

    const rows = await sql`DELETE FROM modules WHERE id = ${moduleId} AND course_id = ${courseId} RETURNING id`;
    if (!rows.length) return c.json({ error: 'Модуль не найден' }, 404);
    return c.json({ ok: true });
  }
  app.delete('/api/courses/:id/modules/:moduleId', requireRole('teacher', 'admin'), deleteModuleHandler);
  app.delete('/api/courses/:id/modules', requireRole('teacher', 'admin'), deleteModuleHandler);

  // ---------------------------------------------------------------------------
  // Study Plans & Plan Items
  // ---------------------------------------------------------------------------

  async function hydratePlans(planRows) {
    if (!planRows.length) return [];
    const items = await sql`
      SELECT pi.*,
        n.title AS lesson_title, n.topic AS lesson_topic,
        a.status AS assignment_status, a.due_at AS assignment_due_at, h.title AS homework_title
      FROM plan_items pi
      LEFT JOIN notes n ON n.id = pi.lesson_id
      LEFT JOIN assignments a ON a.id = pi.assignment_id
      LEFT JOIN homework h ON h.id = a.homework_id
      ORDER BY pi.sort_order ASC, pi.created_at ASC
    `;
    const byPlan = new Map();
    for (const item of items) {
      const list = byPlan.get(item.plan_id) || [];
      list.push({
        ...formatPlanItem(item),
        ...(item.lesson_title ? { lessonTitle: item.lesson_title, lessonTopic: item.lesson_topic || '' } : {}),
        ...(item.assignment_status ? { assignmentStatus: item.assignment_status, homeworkTitle: item.homework_title || '' } : {}),
      });
      byPlan.set(item.plan_id, list);
    }
    return planRows.map((p) => formatPlan(p, byPlan.get(p.id) || []));
  }

  app.get('/api/me/plan', requireUser, async (c) => {
    const user = c.get('user');
    const planRows = await sql`
      SELECT * FROM study_plans
      WHERE student_id = ${user.id}
      ORDER BY active DESC, created_at DESC
    `;
    const plans = await hydratePlans(planRows);
    const activePlan = plans.find((p) => p.active) || plans[0] || null;
    return c.json({ plan: activePlan, plans });
  });

  app.get('/api/teacher/plans', requireRole('teacher', 'admin'), async (c) => {
    const user = c.get('user');
    const isAdminSecret = Boolean(c.get('isAdminSecret'));
    const isAdmin = isAdminSecret || user?.role === 'admin';
    const studentId = (c.req.query('studentId') || '').trim();

    if (studentId) {
      const allowed = await canAccessStudent(sql, user, studentId, { isAdminSecret });
      if (!allowed) return c.json({ error: 'Нет доступа к этому ученику' }, 403);
      const rows = await sql`SELECT * FROM study_plans WHERE student_id = ${studentId} ORDER BY active DESC, created_at DESC`;
      return c.json({ plans: await hydratePlans(rows) });
    }

    const rows = isAdmin
      ? await sql`SELECT * FROM study_plans ORDER BY created_at DESC LIMIT 200`
      : await sql`
          SELECT sp.* FROM study_plans sp
          JOIN teacher_students ts ON ts.student_id = sp.student_id
          WHERE ts.teacher_id = ${user.id}
          ORDER BY sp.created_at DESC
          LIMIT 200
        `;
    return c.json({ plans: await hydratePlans(rows) });
  });

  app.post('/api/teacher/plans', requireRole('teacher', 'admin'), async (c) => {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    const user = c.get('user');
    const isAdminSecret = Boolean(c.get('isAdminSecret'));
    const studentId = typeof body.studentId === 'string' ? body.studentId.trim() : '';
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const active = body.active !== undefined ? Boolean(body.active) : true;

    if (!studentId || !title || title.length > 160) {
      return c.json({ error: 'Укажите ученика и название плана до 160 символов' }, 400);
    }

    const allowed = await canAccessStudent(sql, user, studentId, { isAdminSecret });
    if (!allowed) return c.json({ error: 'Нет доступа к этому ученику' }, 403);

    const studentRows = await sql`SELECT id FROM users WHERE id = ${studentId} AND role = 'student' LIMIT 1`;
    if (!studentRows.length) return c.json({ error: 'Ученик не найден' }, 404);

    const id = randomUUID();
    const rows = await sql`
      INSERT INTO study_plans (id, student_id, teacher_id, title, active)
      VALUES (${id}, ${studentId}, ${user?.id || null}, ${title}, ${active})
      RETURNING *
    `;

    const createdItems = [];
    if (Array.isArray(body.items)) {
      for (let i = 0; i < Math.min(body.items.length, 100); i += 1) {
        const it = body.items[i];
        if (!it || !['lesson', 'assignment', 'milestone'].includes(it.kind)) continue;
        const itemTitle = typeof it.title === 'string' ? it.title.trim().slice(0, 160) : '';
        if (!itemTitle) continue;
        const due = parseOptionalDate(it.dueAt);
        const itemRows = await sql`
          INSERT INTO plan_items (id, plan_id, kind, lesson_id, assignment_id, title, due_at, sort_order, status)
          VALUES (
            ${randomUUID()},
            ${id},
            ${it.kind},
            ${typeof it.lessonId === 'string' && it.lessonId.trim() ? it.lessonId.trim() : null},
            ${typeof it.assignmentId === 'string' && it.assignmentId.trim() ? it.assignmentId.trim() : null},
            ${itemTitle},
            ${due.ok ? due.value : null}::timestamptz,
            ${Number.isInteger(it.sortOrder) ? it.sortOrder : (i + 1) * 10},
            ${typeof it.status === 'string' && it.status.trim() ? it.status.trim() : 'todo'}
          )
          RETURNING *
        `;
        createdItems.push(formatPlanItem(itemRows[0]));
      }
    }

    return c.json({ plan: formatPlan(rows[0], createdItems) }, 201);
  });

  async function updatePlanHandler(c) {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);
    const id = (c.req.param('id') || body.id || '').trim();
    if (!id) return c.json({ error: 'План не найден' }, 404);

    const existing = await sql`SELECT * FROM study_plans WHERE id = ${id} LIMIT 1`;
    if (!existing.length) return c.json({ error: 'План не найден' }, 404);

    const allowed = await canAccessStudent(sql, c.get('user'), existing[0].student_id, {
      isAdminSecret: Boolean(c.get('isAdminSecret')),
    });
    if (!allowed) return c.json({ error: 'Нет доступа к этому плану' }, 403);

    const title = body.title !== undefined ? String(body.title).trim() : existing[0].title;
    if (!title || title.length > 160) return c.json({ error: 'Укажите название плана до 160 символов' }, 400);
    const active = body.active !== undefined ? Boolean(body.active) : existing[0].active;

    const rows = await sql`
      UPDATE study_plans SET title = ${title}, active = ${active}
      WHERE id = ${id}
      RETURNING *
    `;
    const hydrated = await hydratePlans(rows);
    return c.json({ plan: hydrated[0] });
  }
  app.put('/api/teacher/plans/:id', requireRole('teacher', 'admin'), updatePlanHandler);
  app.put('/api/teacher/plans', requireRole('teacher', 'admin'), updatePlanHandler);

  async function deletePlanHandler(c) {
    const body = c.req.param('id') ? null : await readJsonBody(c);
    const id = (c.req.param('id') || c.req.query('id') || body?.id || '').trim();
    if (!id) return c.json({ error: 'План не найден' }, 404);

    const existing = await sql`SELECT * FROM study_plans WHERE id = ${id} LIMIT 1`;
    if (!existing.length) return c.json({ error: 'План не найден' }, 404);

    const allowed = await canAccessStudent(sql, c.get('user'), existing[0].student_id, {
      isAdminSecret: Boolean(c.get('isAdminSecret')),
    });
    if (!allowed) return c.json({ error: 'Нет доступа к этому плану' }, 403);

    await sql`DELETE FROM study_plans WHERE id = ${id}`;
    return c.json({ ok: true });
  }
  app.delete('/api/teacher/plans/:id', requireRole('teacher', 'admin'), deletePlanHandler);
  app.delete('/api/teacher/plans', requireRole('teacher', 'admin'), deletePlanHandler);

  app.post('/api/teacher/plans/:planId/items', requireRole('teacher', 'admin'), async (c) => {
    const planId = c.req.param('planId');
    const planRows = await sql`SELECT * FROM study_plans WHERE id = ${planId} LIMIT 1`;
    if (!planRows.length) return c.json({ error: 'План не найден' }, 404);

    const allowed = await canAccessStudent(sql, c.get('user'), planRows[0].student_id, {
      isAdminSecret: Boolean(c.get('isAdminSecret')),
    });
    if (!allowed) return c.json({ error: 'Нет доступа к этому плану' }, 403);

    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    const kind = body.kind;
    if (!['lesson', 'assignment', 'milestone'].includes(kind)) {
      return c.json({ error: 'kind должен быть lesson, assignment или milestone' }, 400);
    }
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (!title || title.length > 160) return c.json({ error: 'Укажите название пункта до 160 символов' }, 400);

    const due = parseOptionalDate(body.dueAt);
    if (!due.ok) return c.json({ error: 'Некорректная дата dueAt' }, 400);

    const lessonId = typeof body.lessonId === 'string' && body.lessonId.trim() ? body.lessonId.trim() : null;
    const assignmentId = typeof body.assignmentId === 'string' && body.assignmentId.trim() ? body.assignmentId.trim() : null;
    const sortOrder = Number.isInteger(body.sortOrder) ? body.sortOrder : 100;
    const status = typeof body.status === 'string' && ['todo', 'in_progress', 'submitted', 'done'].includes(body.status) ? body.status : 'todo';

    const rows = await sql`
      INSERT INTO plan_items (id, plan_id, kind, lesson_id, assignment_id, title, due_at, sort_order, status)
      VALUES (${randomUUID()}, ${planId}, ${kind}, ${lessonId}, ${assignmentId}, ${title}, ${due.value}::timestamptz, ${sortOrder}, ${status})
      RETURNING *
    `;
    return c.json({ item: formatPlanItem(rows[0]) }, 201);
  });

  async function updatePlanItemHandler(c) {
    const planId = c.req.param('planId');
    const planRows = await sql`SELECT * FROM study_plans WHERE id = ${planId} LIMIT 1`;
    if (!planRows.length) return c.json({ error: 'План не найден' }, 404);

    const allowed = await canAccessStudent(sql, c.get('user'), planRows[0].student_id, {
      isAdminSecret: Boolean(c.get('isAdminSecret')),
    });
    if (!allowed) return c.json({ error: 'Нет доступа к этому плану' }, 403);

    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);
    const itemId = (c.req.param('itemId') || body.id || body.itemId || '').trim();
    if (!itemId) return c.json({ error: 'Пункт плана не найден' }, 404);

    const existing = await sql`SELECT * FROM plan_items WHERE id = ${itemId} AND plan_id = ${planId} LIMIT 1`;
    if (!existing.length) return c.json({ error: 'Пункт плана не найден' }, 404);
    const cur = existing[0];

    const title = body.title !== undefined ? String(body.title).trim() : cur.title;
    if (!title || title.length > 160) return c.json({ error: 'Укажите название пункта до 160 символов' }, 400);
    const due = body.dueAt !== undefined ? parseOptionalDate(body.dueAt) : { ok: true, value: cur.due_at };
    if (!due.ok) return c.json({ error: 'Некорректная дата dueAt' }, 400);
    const sortOrder = body.sortOrder !== undefined && Number.isInteger(body.sortOrder) ? body.sortOrder : cur.sort_order;
    const status = body.status !== undefined && ['todo', 'in_progress', 'submitted', 'done'].includes(body.status) ? body.status : cur.status;

    const rows = await sql`
      UPDATE plan_items
      SET title = ${title}, due_at = ${due.value}::timestamptz, sort_order = ${sortOrder}, status = ${status}
      WHERE id = ${itemId} AND plan_id = ${planId}
      RETURNING *
    `;
    return c.json({ item: formatPlanItem(rows[0]) });
  }
  app.put('/api/teacher/plans/:planId/items/:itemId', requireRole('teacher', 'admin'), updatePlanItemHandler);
  app.put('/api/teacher/plans/:planId/items', requireRole('teacher', 'admin'), updatePlanItemHandler);

  async function deletePlanItemHandler(c) {
    const planId = c.req.param('planId');
    const planRows = await sql`SELECT * FROM study_plans WHERE id = ${planId} LIMIT 1`;
    if (!planRows.length) return c.json({ error: 'План не найден' }, 404);

    const allowed = await canAccessStudent(sql, c.get('user'), planRows[0].student_id, {
      isAdminSecret: Boolean(c.get('isAdminSecret')),
    });
    if (!allowed) return c.json({ error: 'Нет доступа к этому плану' }, 403);

    const body = c.req.param('itemId') ? null : await readJsonBody(c);
    const itemId = (c.req.param('itemId') || c.req.query('itemId') || c.req.query('id') || body?.itemId || body?.id || '').trim();
    if (!itemId) return c.json({ error: 'Пункт плана не найден' }, 404);

    const rows = await sql`DELETE FROM plan_items WHERE id = ${itemId} AND plan_id = ${planId} RETURNING id`;
    if (!rows.length) return c.json({ error: 'Пункт плана не найден' }, 404);
    return c.json({ ok: true });
  }
  app.delete('/api/teacher/plans/:planId/items/:itemId', requireRole('teacher', 'admin'), deletePlanItemHandler);
  app.delete('/api/teacher/plans/:planId/items', requireRole('teacher', 'admin'), deletePlanItemHandler);

  // ---------------------------------------------------------------------------
  // Assignments
  // ---------------------------------------------------------------------------

  app.get('/api/me/assignments', requireUser, async (c) => {
    const user = c.get('user');
    const rows = await sql`
      SELECT a.*,
        h.title AS homework_title,
        h.data AS homework_data,
        h.grading_mode,
        h.allow_attachments,
        (SELECT COUNT(*)::int FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ${user.id}) AS attempts_used,
        (SELECT s.id FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ${user.id} ORDER BY s.attempt_no DESC, s.created_at DESC LIMIT 1) AS last_submission_id,
        (SELECT s.status FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ${user.id} ORDER BY s.attempt_no DESC, s.created_at DESC LIMIT 1) AS last_submission_status,
        (SELECT d.updated_at FROM drafts d WHERE d.assignment_id = a.id AND d.student_id = ${user.id} LIMIT 1) AS draft_updated_at
      FROM assignments a
      JOIN homework h ON h.id = a.homework_id
      WHERE a.student_id = ${user.id}
      ORDER BY
        CASE WHEN a.due_at IS NULL THEN 1 ELSE 0 END ASC,
        a.due_at ASC,
        a.created_at DESC
      LIMIT 100
    `;

    return c.json({
      assignments: rows.map((row) => ({
        ...formatAssignment(row),
        questionCount: Array.isArray(row.homework_data?.questions) ? row.homework_data.questions.length : 0,
        description: typeof row.homework_data?.description === 'string' ? row.homework_data.description : '',
        lastSubmissionId: row.last_submission_id || null,
        lastSubmissionStatus: row.last_submission_status || null,
        draftUpdatedAt: row.draft_updated_at || null,
      })),
    });
  });

  app.get('/api/assignments/:id', requireUser, async (c) => {
    const user = c.get('user');
    const id = c.req.param('id');
    const rows = await sql`
      SELECT a.*, h.title AS homework_title, h.data AS homework_data, h.grading_mode, h.allow_attachments
      FROM assignments a
      JOIN homework h ON h.id = a.homework_id
      WHERE a.id = ${id}
      LIMIT 1
    `;
    if (!rows.length) return c.json({ error: 'Назначение не найдено' }, 404);
    const row = rows[0];

    const allowed = await canAccessStudent(sql, user, row.student_id, {
      isAdminSecret: Boolean(c.get('isAdminSecret')),
    });
    if (!allowed) return c.json({ error: 'Нет доступа к этому заданию' }, 403);

    const [draftRows, attRows, subRows] = await Promise.all([
      sql`SELECT payload, updated_at FROM drafts WHERE assignment_id = ${id} AND student_id = ${row.student_id} LIMIT 1`,
      sql`
        SELECT * FROM submission_attachments
        WHERE assignment_id = ${id} AND submission_id IS NULL
        ORDER BY question_id ASC, page_order ASC, created_at ASC
      `,
      sql`
        SELECT id, attempt_no, status, manual_score, max_score, created_at, reviewed_at
        FROM submissions
        WHERE assignment_id = ${id} AND student_id = ${row.student_id}
        ORDER BY attempt_no DESC, created_at DESC
      `,
    ]);

    const isStaff = user.role === 'teacher' || user.role === 'admin';
    const homework = isStaff
      ? { ...row.homework_data, id: row.homework_id }
      : { ...sanitizeHomework(row.homework_data), id: row.homework_id };

    return c.json({
      assignment: {
        ...formatAssignment(row),
        attemptsUsed: subRows.length,
      },
      homework,
      draft: draftRows.length ? { payload: draftRows[0].payload, updatedAt: draftRows[0].updated_at } : { payload: {}, updatedAt: null },
      attachments: attRows.map((att) => ({
        id: att.id,
        questionId: att.question_id,
        originalName: att.original_name,
        mimeType: att.mime_type,
        sizeBytes: att.size_bytes,
        width: att.width,
        height: att.height,
        pageOrder: att.page_order,
        url: storage.signDownloadUrl(att.id),
        createdAt: att.created_at,
      })),
      submissions: subRows.map((s) => ({
        id: s.id,
        attemptNo: s.attempt_no,
        status: s.status,
        manualScore: s.manual_score !== null ? Number(s.manual_score) : null,
        maxScore: s.max_score !== null ? Number(s.max_score) : null,
        createdAt: s.created_at,
        reviewedAt: s.reviewed_at,
      })),
    });
  });

  app.get('/api/teacher/assignments', requireRole('teacher', 'admin'), async (c) => {
    const user = c.get('user');
    const isAdminSecret = Boolean(c.get('isAdminSecret'));
    const isAdmin = isAdminSecret || user?.role === 'admin';
    const studentId = (c.req.query('studentId') || '').trim();

    if (studentId) {
      const allowed = await canAccessStudent(sql, user, studentId, { isAdminSecret });
      if (!allowed) return c.json({ error: 'Нет доступа к этому ученику' }, 403);
      const rows = await sql`
        SELECT a.*, h.title AS homework_title, h.grading_mode, h.allow_attachments, u.full_name AS student_name
        FROM assignments a
        JOIN homework h ON h.id = a.homework_id
        JOIN users u ON u.id = a.student_id
        WHERE a.student_id = ${studentId}
        ORDER BY a.created_at DESC
        LIMIT 200
      `;
      return c.json({ assignments: rows.map((r) => ({ ...formatAssignment(r), studentName: r.student_name })) });
    }

    const rows = isAdmin
      ? await sql`
          SELECT a.*, h.title AS homework_title, h.grading_mode, h.allow_attachments, u.full_name AS student_name
          FROM assignments a
          JOIN homework h ON h.id = a.homework_id
          JOIN users u ON u.id = a.student_id
          ORDER BY a.created_at DESC
          LIMIT 200
        `
      : await sql`
          SELECT a.*, h.title AS homework_title, h.grading_mode, h.allow_attachments, u.full_name AS student_name
          FROM assignments a
          JOIN teacher_students ts ON ts.student_id = a.student_id AND ts.teacher_id = ${user.id}
          JOIN homework h ON h.id = a.homework_id
          JOIN users u ON u.id = a.student_id
          ORDER BY a.created_at DESC
          LIMIT 200
        `;
    return c.json({ assignments: rows.map((r) => ({ ...formatAssignment(r), studentName: r.student_name })) });
  });

  app.post('/api/teacher/assignments', requireRole('teacher', 'admin'), async (c) => {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    const user = c.get('user');
    const isAdminSecret = Boolean(c.get('isAdminSecret'));
    const studentId = typeof body.studentId === 'string' ? body.studentId.trim() : '';
    const homeworkId = typeof body.homeworkId === 'string' ? body.homeworkId.trim() : '';
    if (!studentId || !homeworkId) {
      return c.json({ error: 'Укажите studentId и homeworkId' }, 400);
    }

    const allowed = await canAccessStudent(sql, user, studentId, { isAdminSecret });
    if (!allowed) return c.json({ error: 'Нет доступа к этому ученику' }, 403);

    const [studentRows, hwRows] = await Promise.all([
      sql`SELECT id FROM users WHERE id = ${studentId} AND role = 'student' LIMIT 1`,
      sql`SELECT id, title, grading_mode, allow_attachments FROM homework WHERE id = ${homeworkId} LIMIT 1`,
    ]);
    if (!studentRows.length) return c.json({ error: 'Ученик не найден' }, 404);
    if (!hwRows.length) return c.json({ error: 'Домашнее задание не найдено' }, 404);

    const due = parseOptionalDate(body.dueAt);
    if (!due.ok) return c.json({ error: 'Некорректная дата dueAt' }, 400);

    const maxAttempts = body.maxAttempts === undefined ? 3 : Number(body.maxAttempts);
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 50) {
      return c.json({ error: 'maxAttempts должен быть целым числом от 1 до 50' }, 400);
    }

    const titleOverride = typeof body.titleOverride === 'string' ? body.titleOverride.trim().slice(0, 160) : '';
    const showAnswersAfterReview = body.showAnswersAfterReview !== undefined ? Boolean(body.showAnswersAfterReview) : true;
    const id = randomUUID();

    const rows = await sql`
      INSERT INTO assignments (id, student_id, homework_id, teacher_id, title_override, due_at, max_attempts, status, show_answers_after_review)
      VALUES (${id}, ${studentId}, ${homeworkId}, ${user?.id || null}, ${titleOverride}, ${due.value}::timestamptz, ${maxAttempts}, 'todo', ${showAnswersAfterReview})
      RETURNING *
    `;

    const displayTitle = titleOverride || hwRows[0].title;
    await sql`
      INSERT INTO notifications (id, user_id, kind, title, body, link, payload)
      VALUES (
        ${randomUUID()},
        ${studentId},
        'assignment_assigned',
        'Новое задание',
        ${displayTitle},
        ${`/assignments/${id}`},
        ${JSON.stringify({ assignmentId: id, homeworkId })}::jsonb
      )
    `;

    await writeAuditLog(sql, {
      actorId: user?.id || null,
      action: 'assignment.create',
      entityType: 'assignment',
      entityId: id,
      meta: { studentId, homeworkId },
    });

    return c.json(
      {
        assignment: formatAssignment({
          ...rows[0],
          homework_title: hwRows[0].title,
          grading_mode: hwRows[0].grading_mode,
          allow_attachments: hwRows[0].allow_attachments,
        }),
      },
      201,
    );
  });

  async function updateAssignmentHandler(c) {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);
    const id = (c.req.param('id') || body.id || '').trim();
    if (!id) return c.json({ error: 'Назначение не найдено' }, 404);

    const existing = await sql`SELECT * FROM assignments WHERE id = ${id} LIMIT 1`;
    if (!existing.length) return c.json({ error: 'Назначение не найдено' }, 404);

    const allowed = await canAccessStudent(sql, c.get('user'), existing[0].student_id, {
      isAdminSecret: Boolean(c.get('isAdminSecret')),
    });
    if (!allowed) return c.json({ error: 'Нет доступа к этому назначению' }, 403);

    const cur = existing[0];
    const titleOverride = body.titleOverride !== undefined ? String(body.titleOverride).trim().slice(0, 160) : cur.title_override;
    const due = body.dueAt !== undefined ? parseOptionalDate(body.dueAt) : { ok: true, value: cur.due_at };
    if (!due.ok) return c.json({ error: 'Некорректная дата dueAt' }, 400);
    const maxAttempts = body.maxAttempts !== undefined ? Number(body.maxAttempts) : cur.max_attempts;
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 50) {
      return c.json({ error: 'maxAttempts должен быть целым числом от 1 до 50' }, 400);
    }
    const status = body.status !== undefined && ['todo', 'in_progress', 'submitted', 'reviewed', 'revision'].includes(body.status)
      ? body.status
      : cur.status;
    const showAnswersAfterReview = body.showAnswersAfterReview !== undefined
      ? Boolean(body.showAnswersAfterReview)
      : cur.show_answers_after_review;

    const rows = await sql`
      UPDATE assignments
      SET title_override = ${titleOverride}, due_at = ${due.value}::timestamptz, max_attempts = ${maxAttempts}, status = ${status}, show_answers_after_review = ${showAnswersAfterReview}
      WHERE id = ${id}
      RETURNING *
    `;
    return c.json({ assignment: formatAssignment(rows[0]) });
  }
  app.put('/api/teacher/assignments/:id', requireRole('teacher', 'admin'), updateAssignmentHandler);
  app.put('/api/teacher/assignments', requireRole('teacher', 'admin'), updateAssignmentHandler);

  async function deleteAssignmentHandler(c) {
    const body = c.req.param('id') ? null : await readJsonBody(c);
    const id = (c.req.param('id') || c.req.query('id') || body?.id || '').trim();
    if (!id) return c.json({ error: 'Назначение не найдено' }, 404);

    const existing = await sql`SELECT * FROM assignments WHERE id = ${id} LIMIT 1`;
    if (!existing.length) return c.json({ error: 'Назначение не найдено' }, 404);

    const allowed = await canAccessStudent(sql, c.get('user'), existing[0].student_id, {
      isAdminSecret: Boolean(c.get('isAdminSecret')),
    });
    if (!allowed) return c.json({ error: 'Нет доступа к этому назначению' }, 403);

    await sql`DELETE FROM assignments WHERE id = ${id}`;
    return c.json({ ok: true });
  }
  app.delete('/api/teacher/assignments/:id', requireRole('teacher', 'admin'), deleteAssignmentHandler);
  app.delete('/api/teacher/assignments', requireRole('teacher', 'admin'), deleteAssignmentHandler);

  // ---------------------------------------------------------------------------
  // Server-side Drafts
  // ---------------------------------------------------------------------------

  app.get('/api/assignments/:id/draft', requireUser, async (c) => {
    const user = c.get('user');
    const assignmentId = c.req.param('id');

    const rows = await sql`SELECT * FROM assignments WHERE id = ${assignmentId} LIMIT 1`;
    if (!rows.length) return c.json({ error: 'Назначение не найдено' }, 404);

    const allowed = await canAccessStudent(sql, user, rows[0].student_id, {
      isAdminSecret: Boolean(c.get('isAdminSecret')),
    });
    if (!allowed) return c.json({ error: 'Нет доступа к черновику' }, 403);

    const draftRows = await sql`
      SELECT payload, updated_at FROM drafts
      WHERE assignment_id = ${assignmentId} AND student_id = ${rows[0].student_id}
      LIMIT 1
    `;
    return c.json({
      draft: draftRows.length
        ? { payload: draftRows[0].payload, updatedAt: draftRows[0].updated_at }
        : { payload: {}, updatedAt: null },
    });
  });

  app.put('/api/assignments/:id/draft', requireUser, async (c) => {
    const user = c.get('user');
    const assignmentId = c.req.param('id');

    const rows = await sql`SELECT * FROM assignments WHERE id = ${assignmentId} LIMIT 1`;
    if (!rows.length) return c.json({ error: 'Назначение не найдено' }, 404);

    // Strictly only the assigned student can write their own draft
    if (rows[0].student_id !== user.id) {
      return c.json({ error: 'Нет доступа к черновику' }, 403);
    }

    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    const payload = body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload)
      ? body.payload
      : body;
    const serialized = JSON.stringify(payload);
    if (serialized.length > 200_000) {
      return c.json({ error: 'Черновик слишком большой' }, 400);
    }

    const saved = await sql`
      INSERT INTO drafts (assignment_id, student_id, payload, updated_at)
      VALUES (${assignmentId}, ${user.id}, ${serialized}::jsonb, now())
      ON CONFLICT (assignment_id, student_id)
      DO UPDATE SET payload = EXCLUDED.payload, updated_at = now()
      RETURNING payload, updated_at
    `;

    if (rows[0].status === 'todo') {
      await sql`UPDATE assignments SET status = 'in_progress' WHERE id = ${assignmentId} AND status = 'todo'`;
    }

    return c.json({
      draft: { payload: saved[0].payload, updatedAt: saved[0].updated_at },
    });
  });

  // ---------------------------------------------------------------------------
  // Assignment Submit
  // ---------------------------------------------------------------------------

  app.post('/api/assignments/:id/submit', requireUser, async (c) => {
    const user = c.get('user');
    const assignmentId = c.req.param('id');

    const rows = await sql`
      SELECT a.*, h.title AS homework_title, h.data AS homework_data, h.grading_mode
      FROM assignments a
      JOIN homework h ON h.id = a.homework_id
      WHERE a.id = ${assignmentId}
      LIMIT 1
    `;
    if (!rows.length) return c.json({ error: 'Назначение не найдено' }, 404);
    const assignment = rows[0];

    if (assignment.student_id !== user.id) {
      return c.json({ error: 'Нельзя сдать чужое задание' }, 403);
    }

    const attemptRows = await sql`
      SELECT COUNT(*)::int AS cnt FROM submissions
      WHERE assignment_id = ${assignmentId} AND student_id = ${user.id}
    `;
    const attemptsUsed = Number(attemptRows[0]?.cnt || 0);
    if (attemptsUsed >= assignment.max_attempts) {
      return c.json({ error: 'Превышено максимальное число попыток' }, 400);
    }

    const body = await readJsonBody(c);
    if (!body || !body.answers || typeof body.answers !== 'object' || Array.isArray(body.answers)) {
      return c.json({ error: 'Некорректные данные' }, 400);
    }

    const hw = assignment.homework_data;
    const questions = Array.isArray(hw?.questions) ? hw.questions : [];
    const ids = new Set(questions.map((q) => q.id));

    const skipped = sanitizeIds(body.skipped, ids);
    const hintsOpened = sanitizeIds(body.hintsOpened, ids);
    const selfChecks = sanitizeSelfChecks(body.selfChecks, ids);

    // Resolve optional draft attachments linked to this submission
    const rawAttachmentIds = Array.isArray(body.attachmentIds)
      ? [...new Set(body.attachmentIds.filter((x) => typeof x === 'string' && x.trim()))]
      : [];
    let verifiedAttachments = [];
    if (rawAttachmentIds.length) {
      const existingAtts = await sql`
        SELECT id, question_id FROM submission_attachments
        WHERE assignment_id = ${assignmentId}
          AND uploader_id = ${user.id}
          AND submission_id IS NULL
      `;
      const allowedAttMap = new Map(existingAtts.map((a) => [a.id, a]));
      verifiedAttachments = rawAttachmentIds
        .map((attId) => allowedAttMap.get(attId))
        .filter(Boolean);
    }

    // Allow open questions with uploaded photos to omit text (defaults to "")
    const answersForGrading = { ...body.answers };
    const skipSet = new Set(skipped);
    const attQuestionIds = new Set(verifiedAttachments.map((a) => a.question_id));
    for (const q of questions) {
      if (q.type === 'open' && !skipSet.has(q.id) && answersForGrading[q.id] === undefined && attQuestionIds.has(q.id)) {
        answersForGrading[q.id] = '';
      }
    }

    const graded = grade(hw, answersForGrading, skipped);
    if (graded.error) {
      return c.json({ error: graded.error }, 400);
    }
    if (graded.skipped.length >= questions.length) {
      return c.json({ error: 'Ответьте хотя бы на одно задание перед отправкой' }, 400);
    }

    // Score calculation
    let autoScore = 0;
    let maxScore = 0;
    for (const q of questions) {
      const qMax = Number.isInteger(q.maxPoints) ? q.maxPoints : 1;
      maxScore += qMax;
      if (graded.results[q.id] === true) {
        autoScore += qMax;
      }
    }

    const submissionId = randomUUID();
    const attemptNo = attemptsUsed + 1;
    const status = 'submitted';

    const inserted = await sql`
      INSERT INTO submissions (
        id, homework_id, student_id, assignment_id, attempt_no, status,
        answers, results, skipped, self_checks, hints_opened,
        auto_score, max_score
      )
      VALUES (
        ${submissionId},
        ${assignment.homework_id},
        ${user.id},
        ${assignmentId},
        ${attemptNo},
        ${status},
        ${JSON.stringify(graded.answers)}::jsonb,
        ${JSON.stringify(graded.results)}::jsonb,
        ${JSON.stringify(graded.skipped)}::jsonb,
        ${JSON.stringify(selfChecks)}::jsonb,
        ${JSON.stringify(hintsOpened)}::jsonb,
        ${autoScore},
        ${maxScore}
      )
      RETURNING id, created_at
    `;

    for (const att of verifiedAttachments) {
      await sql`
        UPDATE submission_attachments
        SET submission_id = ${submissionId}
        WHERE id = ${att.id} AND assignment_id = ${assignmentId} AND uploader_id = ${user.id} AND submission_id IS NULL
      `;
    }

    await sql`DELETE FROM drafts WHERE assignment_id = ${assignmentId} AND student_id = ${user.id}`;
    await sql`UPDATE assignments SET status = 'submitted' WHERE id = ${assignmentId}`;
    await sql`UPDATE plan_items SET status = 'submitted' WHERE assignment_id = ${assignmentId}`;

    const masteryOutcomes = [];
    for (const q of questions) {
      const res = graded.results[q.id];
      if (res === true || res === false) {
        masteryOutcomes.push({
          topic: q.topic || 'Без темы',
          correct: res === true,
          selfCheck: selfChecks[q.id],
        });
      }
    }
    if (masteryOutcomes.length) {
      await updateTopicMastery({ sql, studentId: user.id, outcomes: masteryOutcomes });
    }

    // Notify teacher(s)
    const notifyTeachers = new Set();
    if (assignment.teacher_id) notifyTeachers.add(assignment.teacher_id);
    if (notifyTeachers.size === 0) {
      const linked = await sql`SELECT teacher_id FROM teacher_students WHERE student_id = ${user.id}`;
      for (const row of linked) notifyTeachers.add(row.teacher_id);
    }
    const title = assignment.title_override || assignment.homework_title;
    for (const teacherId of notifyTeachers) {
      await sql`
        INSERT INTO notifications (id, user_id, kind, title, body, link, payload)
        VALUES (
          ${randomUUID()},
          ${teacherId},
          'submission_created',
          'Новая работа на проверку',
          ${`${user.full_name}: «${title}» (попытка ${attemptNo})`},
          ${`/teacher/submissions/${submissionId}`},
          ${JSON.stringify({ submissionId, assignmentId, studentId: user.id, attemptNo })}::jsonb
        )
      `;
    }

    return c.json(
      {
        ok: true,
        submission: {
          id: inserted[0].id,
          assignmentId,
          homeworkId: assignment.homework_id,
          attemptNo,
          status,
          createdAt: inserted[0].created_at,
        },
      },
      201,
    );
  });

  // ---------------------------------------------------------------------------
  // Student Submissions & Detailed Submission View
  // ---------------------------------------------------------------------------

  app.get('/api/me/submissions', requireUser, async (c) => {
    const user = c.get('user');
    const rows = await sql`
      SELECT s.id, s.homework_id, s.assignment_id, s.attempt_no, s.status,
             s.auto_score, s.manual_score, s.max_score, s.summary_comment,
             s.created_at, s.reviewed_at,
             h.title AS homework_title,
             a.title_override, a.show_answers_after_review
      FROM submissions s
      JOIN homework h ON h.id = s.homework_id
      LEFT JOIN assignments a ON a.id = s.assignment_id
      WHERE s.student_id = ${user.id}
      ORDER BY s.created_at DESC
      LIMIT 100
    `;

    return c.json({
      submissions: rows.map((row) => {
        const reviewed = row.status === 'reviewed' || Boolean(row.reviewed_at);
        return {
          id: row.id,
          homeworkId: row.homework_id,
          assignmentId: row.assignment_id,
          title: row.title_override || row.homework_title,
          attemptNo: row.attempt_no,
          status: row.status,
          autoScore: reviewed && row.auto_score !== null ? Number(row.auto_score) : null,
          manualScore: reviewed && row.manual_score !== null ? Number(row.manual_score) : null,
          maxScore: row.max_score !== null ? Number(row.max_score) : null,
          summaryComment: reviewed ? row.summary_comment || '' : '',
          createdAt: row.created_at,
          reviewedAt: row.reviewed_at,
        };
      }),
    });
  });

  app.get('/api/submissions/:id', requireUser, async (c) => {
    const user = c.get('user');
    const submissionId = c.req.param('id');

    const rows = await sql`
      SELECT s.*,
             h.title AS homework_title, h.data AS homework_data,
             a.title_override, a.show_answers_after_review
      FROM submissions s
      JOIN homework h ON h.id = s.homework_id
      LEFT JOIN assignments a ON a.id = s.assignment_id
      WHERE s.id = ${submissionId}
      LIMIT 1
    `;
    if (!rows.length) return c.json({ error: 'Работа не найдена' }, 404);
    const sub = rows[0];

    const isStaff = user.role === 'teacher' || user.role === 'admin' || Boolean(c.get('isAdminSecret'));
    if (user.role === 'student') {
      if (sub.student_id !== user.id) {
        return c.json({ error: 'Нет доступа к этой работе' }, 403);
      }
    } else if (user.role === 'teacher') {
      if (!sub.student_id) return c.json({ error: 'Нет доступа к этой работе' }, 403);
      const allowed = await canAccessStudent(sql, user, sub.student_id, {
        isAdminSecret: Boolean(c.get('isAdminSecret')),
      });
      if (!allowed) return c.json({ error: 'Нет доступа к этой работе' }, 403);
    }

    const [reviews, attachments] = await Promise.all([
      sql`SELECT * FROM submission_reviews WHERE submission_id = ${submissionId} ORDER BY created_at ASC`,
      sql`
        SELECT * FROM submission_attachments
        WHERE submission_id = ${submissionId}
        ORDER BY question_id ASC, page_order ASC, created_at ASC
      `,
    ]);

    const annotationsByAttachment = new Map();
    if (attachments.length) {
      const annRows = await sql`
        SELECT aa.*
        FROM attachment_annotations aa
        JOIN submission_attachments sa ON sa.id = aa.attachment_id
        WHERE sa.submission_id = ${submissionId}
        ORDER BY aa.created_at ASC
      `;
      for (const ann of annRows) {
        const list = annotationsByAttachment.get(ann.attachment_id) || [];
        list.push({
          id: ann.id,
          attachmentId: ann.attachment_id,
          authorId: ann.author_id,
          kind: ann.kind,
          geometry: ann.geometry,
          commentMd: ann.comment_md,
          color: ann.color,
          createdAt: ann.created_at,
        });
        annotationsByAttachment.set(ann.attachment_id, list);
      }
    }

    const reviewed = sub.status === 'reviewed' || Boolean(sub.reviewed_at);
    const showAnswersToStudent = reviewed && (sub.show_answers_after_review !== false);
    const canSeeAnswers = isStaff || showAnswersToStudent;

    const hwData = sub.homework_data || { title: sub.homework_title, questions: [] };
    let homeworkPayload;
    if (isStaff) {
      homeworkPayload = { ...hwData, id: sub.homework_id };
    } else if (canSeeAnswers) {
      homeworkPayload = {
        ...sanitizeHomework(hwData),
        id: sub.homework_id,
        questions: (hwData.questions || []).map((q) => ({
          ...sanitizeHomework({ title: hwData.title, questions: [q] }).questions[0],
          ...(q.answer !== undefined ? { answer: q.answer } : {}),
        })),
      };
    } else {
      homeworkPayload = { ...sanitizeHomework(hwData), id: sub.homework_id };
    }

    return c.json({
      submission: {
        id: sub.id,
        homeworkId: sub.homework_id,
        assignmentId: sub.assignment_id,
        studentId: sub.student_id,
        title: sub.title_override || sub.homework_title,
        attemptNo: sub.attempt_no,
        status: sub.status,
        answers: sub.answers,
        results: canSeeAnswers ? sub.results : null,
        skipped: sub.skipped || [],
        selfChecks: sub.self_checks || {},
        hintsOpened: sub.hints_opened || [],
        comments: reviewed || isStaff ? sub.comments || {} : {},
        autoScore: canSeeAnswers && sub.auto_score !== null ? Number(sub.auto_score) : null,
        manualScore: reviewed || isStaff ? (sub.manual_score !== null ? Number(sub.manual_score) : null) : null,
        maxScore: sub.max_score !== null ? Number(sub.max_score) : null,
        summaryComment: reviewed || isStaff ? sub.summary_comment || '' : '',
        createdAt: sub.created_at,
        reviewedAt: sub.reviewed_at,
        answersVisible: canSeeAnswers,
      },
      homework: homeworkPayload,
      reviews: (reviewed || isStaff ? reviews : []).map((r) => ({
        id: r.id,
        questionId: r.question_id,
        reviewerId: r.reviewer_id,
        verdict: r.verdict,
        points: Number(r.points),
        maxPoints: Number(r.max_points),
        commentMd: r.comment_md,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      })),
      attachments: attachments.map((att) => ({
        id: att.id,
        questionId: att.question_id,
        originalName: att.original_name,
        mimeType: att.mime_type,
        sizeBytes: att.size_bytes,
        width: att.width,
        height: att.height,
        pageOrder: att.page_order,
        url: storage.signDownloadUrl(att.id),
        annotations: reviewed || isStaff ? annotationsByAttachment.get(att.id) || [] : [],
        createdAt: att.created_at,
      })),
    });
  });

  // ---------------------------------------------------------------------------
  // Lesson Progress & Bookmarks
  // ---------------------------------------------------------------------------

  app.get('/api/lessons/:id/progress', requireUser, async (c) => {
    const user = c.get('user');
    const lessonId = c.req.param('id');

    const noteRows = await sql`SELECT id FROM notes WHERE id = ${lessonId} LIMIT 1`;
    if (!noteRows.length) return c.json({ error: 'Конспект не найден' }, 404);

    const allowed = await checkAccess({ sql, user, scopeType: 'lesson', scopeId: lessonId });
    if (!allowed) return c.json({ error: 'Нет доступа к конспекту' }, 403);

    const rows = await sql`
      SELECT * FROM lesson_progress
      WHERE user_id = ${user.id} AND lesson_id = ${lessonId}
      LIMIT 1
    `;
    return c.json({
      progress: rows.length
        ? formatProgress(rows[0])
        : {
            userId: user.id,
            lessonId,
            status: 'unread',
            scrollPct: 0,
            bookmarks: [],
            completedAt: null,
            updatedAt: null,
          },
    });
  });

  app.put('/api/lessons/:id/progress', requireUser, async (c) => {
    const user = c.get('user');
    const lessonId = c.req.param('id');

    const noteRows = await sql`SELECT id FROM notes WHERE id = ${lessonId} LIMIT 1`;
    if (!noteRows.length) return c.json({ error: 'Конспект не найден' }, 404);

    const allowed = await checkAccess({ sql, user, scopeType: 'lesson', scopeId: lessonId });
    if (!allowed) return c.json({ error: 'Нет доступа к конспекту' }, 403);

    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    const existing = await sql`
      SELECT * FROM lesson_progress WHERE user_id = ${user.id} AND lesson_id = ${lessonId} LIMIT 1
    `;
    const cur = existing[0] || null;

    const scrollPct = body.scrollPct !== undefined
      ? Math.max(0, Math.min(100, Math.round(Number(body.scrollPct) || 0)))
      : cur
        ? Number(cur.scroll_pct || 0)
        : 0;

    let status = cur?.status || 'reading';
    if (body.status === 'reading' || body.status === 'completed') {
      status = body.status;
    } else if (scrollPct >= 95) {
      status = 'completed';
    }

    let bookmarks = Array.isArray(cur?.bookmarks) ? cur.bookmarks : [];
    if (body.bookmarks !== undefined) {
      if (!Array.isArray(body.bookmarks) || body.bookmarks.length > 50) {
        return c.json({ error: 'Некорректный список закладок' }, 400);
      }
      bookmarks = body.bookmarks;
    }

    const completedAt = status === 'completed' ? cur?.completed_at || new Date().toISOString() : cur?.completed_at || null;

    const rows = await sql`
      INSERT INTO lesson_progress (user_id, lesson_id, status, scroll_pct, bookmarks, completed_at, updated_at)
      VALUES (${user.id}, ${lessonId}, ${status}, ${scrollPct}, ${JSON.stringify(bookmarks)}::jsonb, ${completedAt}::timestamptz, now())
      ON CONFLICT (user_id, lesson_id)
      DO UPDATE SET
        status = EXCLUDED.status,
        scroll_pct = EXCLUDED.scroll_pct,
        bookmarks = EXCLUDED.bookmarks,
        completed_at = COALESCE(lesson_progress.completed_at, EXCLUDED.completed_at),
        updated_at = now()
      RETURNING *
    `;

    if (status === 'completed') {
      await sql`
        UPDATE plan_items
        SET status = 'done'
        WHERE lesson_id = ${lessonId}
          AND kind = 'lesson'
          AND plan_id IN (SELECT id FROM study_plans WHERE student_id = ${user.id})
      `;
    }

    return c.json({ progress: formatProgress(rows[0]) });
  });
}
