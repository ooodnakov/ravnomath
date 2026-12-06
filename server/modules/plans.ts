import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import { readJsonBody } from '../shared/http.ts';
import type { AppContext, AppDeps, AppEnv, DbRow } from '../types.ts';
import { canAccessStudent } from './auth.ts';

const VALID_PLAN_ITEM_STATUSES = new Set(['todo', 'in_progress', 'submitted', 'needs_revision', 'done']);

interface OptionalDateResult {
  ok: boolean;
  value: string | null;
}

export interface FormattedPlanItem {
  id: string;
  planId: string;
  kind: string;
  lessonId: string | null;
  assignmentId: string | null;
  title: string;
  dueAt: string | Date | null;
  sortOrder: number;
  status: string;
  createdAt: string | Date;
  lessonTitle?: string;
  lessonTopic?: string;
  assignmentStatus?: string;
  homeworkTitle?: string;
}

export interface FormattedPlan {
  id: string;
  studentId: string;
  teacherId: string | null;
  title: string;
  active: boolean;
  createdAt: string | Date;
  items: FormattedPlanItem[];
}

export interface FormattedLessonProgress {
  userId: string;
  lessonId: string;
  status: string;
  scrollPct: number;
  bookmarks: unknown[];
  completedAt: string | Date | null;
  updatedAt: string | Date | null;
}

interface ValidatedPlanItemInput {
  kind: string;
  lessonId: string | null;
  assignmentId: string | null;
  title: string;
  dueAt: string | null;
  sortOrder: number;
  status: string;
}

function parseOptionalDate(value: unknown): OptionalDateResult {
  if (value === undefined || value === null || value === '') return { ok: true, value: null };
  if (typeof value !== 'string' && typeof value !== 'number' && !(value instanceof Date)) {
    return { ok: false, value: null };
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return { ok: false, value: null };
  return { ok: true, value: date.toISOString() };
}

function formatPlan(row: DbRow, items: FormattedPlanItem[] = []): FormattedPlan {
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

function formatPlanItem(row: DbRow): FormattedPlanItem {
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

function formatProgress(row: DbRow): FormattedLessonProgress {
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

export function registerPlanRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, auth, checkAccess } = deps;
  const { requireUser, requireRole } = auth;

  async function hydratePlans(planRows: DbRow[]): Promise<FormattedPlan[]> {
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
    const byPlan = new Map<string, FormattedPlanItem[]>();
    for (const item of items) {
      const list = byPlan.get(item.plan_id) || [];
      list.push({
        ...formatPlanItem(item),
        ...(item.lesson_title ? { lessonTitle: item.lesson_title, lessonTopic: item.lesson_topic || '' } : {}),
        ...(item.assignment_status
          ? { assignmentStatus: item.assignment_status, homeworkTitle: item.homework_title || '' }
          : {}),
      });
      byPlan.set(item.plan_id, list);
    }
    return planRows.map((p) => formatPlan(p, byPlan.get(p.id) || []));
  }

  app.get('/api/me/plan', requireUser, async (c) => {
    const user = c.get('user');
    if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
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

    if (!isAdmin && !user) return c.json({ error: 'Нет доступа' }, 403);
    const rows = isAdmin
      ? await sql`SELECT * FROM study_plans ORDER BY created_at DESC LIMIT 200`
      : await sql`
          SELECT sp.* FROM study_plans sp
          JOIN teacher_students ts ON ts.student_id = sp.student_id
          WHERE ts.teacher_id = ${user!.id}
          ORDER BY sp.created_at DESC
          LIMIT 200
        `;
    return c.json({ plans: await hydratePlans(rows) });
  });

  async function validatePlanItemLinks(
    studentId: string,
    lessonId: string | null,
    assignmentId: string | null,
  ): Promise<string | null> {
    if (lessonId) {
      const lessonRows = await sql`SELECT id FROM notes WHERE id = ${lessonId} LIMIT 1`;
      if (!lessonRows.length) return 'Указанный урок не найден';
    }
    if (assignmentId) {
      const assignRows = await sql`
        SELECT id FROM assignments WHERE id = ${assignmentId} AND student_id = ${studentId} LIMIT 1
      `;
      if (!assignRows.length) return 'Указанное назначение не найдено у этого ученика';
    }
    return null;
  }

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

    const validatedItems: ValidatedPlanItemInput[] = [];
    if (Array.isArray(body.items)) {
      for (let i = 0; i < Math.min(body.items.length, 100); i += 1) {
        const it = body.items[i] as DbRow | null | undefined;
        if (!it || typeof it.kind !== 'string' || !['lesson', 'assignment', 'milestone'].includes(it.kind)) continue;
        const itemTitle = typeof it.title === 'string' ? it.title.trim().slice(0, 160) : '';
        if (!itemTitle) continue;
        const due = parseOptionalDate(it.dueAt);
        const lessonId = typeof it.lessonId === 'string' && it.lessonId.trim() ? it.lessonId.trim() : null;
        const assignmentId = typeof it.assignmentId === 'string' && it.assignmentId.trim() ? it.assignmentId.trim() : null;
        const linkErr = await validatePlanItemLinks(studentId, lessonId, assignmentId);
        if (linkErr) return c.json({ error: linkErr }, 400);
        const itemStatus = typeof it.status === 'string' && VALID_PLAN_ITEM_STATUSES.has(it.status) ? it.status : 'todo';
        validatedItems.push({
          kind: it.kind,
          lessonId,
          assignmentId,
          title: itemTitle,
          dueAt: due.ok ? due.value : null,
          sortOrder: Number.isInteger(it.sortOrder) ? (it.sortOrder as number) : (i + 1) * 10,
          status: itemStatus,
        });
      }
    }

    const id = randomUUID();
    const rows = await sql`
      INSERT INTO study_plans (id, student_id, teacher_id, title, active)
      VALUES (${id}, ${studentId}, ${user?.id || null}, ${title}, ${active})
      RETURNING *
    `;

    const createdItems: FormattedPlanItem[] = [];
    for (const it of validatedItems) {
      const itemRows = await sql`
        INSERT INTO plan_items (id, plan_id, kind, lesson_id, assignment_id, title, due_at, sort_order, status)
        VALUES (${randomUUID()}, ${id}, ${it.kind}, ${it.lessonId}, ${it.assignmentId}, ${it.title}, ${it.dueAt}::timestamptz, ${it.sortOrder}, ${it.status})
        RETURNING *
      `;
      createdItems.push(formatPlanItem(itemRows[0]));
    }

    return c.json({ plan: formatPlan(rows[0], createdItems) }, 201);
  });

  async function updatePlanHandler(c: AppContext) {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);
    const id = String(c.req.param('id') || body.id || '').trim();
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

  async function deletePlanHandler(c: AppContext) {
    const body = c.req.param('id') ? null : await readJsonBody(c);
    const id = String(c.req.param('id') || c.req.query('id') || body?.id || '').trim();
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

    const kind = typeof body.kind === 'string' ? body.kind : '';
    if (!['lesson', 'assignment', 'milestone'].includes(kind)) {
      return c.json({ error: 'kind должен быть lesson, assignment или milestone' }, 400);
    }
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (!title || title.length > 160) return c.json({ error: 'Укажите название пункта до 160 символов' }, 400);

    const due = parseOptionalDate(body.dueAt);
    if (!due.ok) return c.json({ error: 'Некорректная дата dueAt' }, 400);

    const lessonId = typeof body.lessonId === 'string' && body.lessonId.trim() ? body.lessonId.trim() : null;
    const assignmentId = typeof body.assignmentId === 'string' && body.assignmentId.trim() ? body.assignmentId.trim() : null;
    const linkErr = await validatePlanItemLinks(planRows[0].student_id, lessonId, assignmentId);
    if (linkErr) return c.json({ error: linkErr }, 400);

    const sortOrder = Number.isInteger(body.sortOrder) ? (body.sortOrder as number) : 100;
    const status = typeof body.status === 'string' && VALID_PLAN_ITEM_STATUSES.has(body.status) ? body.status : 'todo';

    const rows = await sql`
      INSERT INTO plan_items (id, plan_id, kind, lesson_id, assignment_id, title, due_at, sort_order, status)
      VALUES (${randomUUID()}, ${planId}, ${kind}, ${lessonId}, ${assignmentId}, ${title}, ${due.value}::timestamptz, ${sortOrder}, ${status})
      RETURNING *
    `;
    return c.json({ item: formatPlanItem(rows[0]) }, 201);
  });

  async function updatePlanItemHandler(c: AppContext) {
    const planId = c.req.param('planId') || '';
    const planRows = await sql`SELECT * FROM study_plans WHERE id = ${planId} LIMIT 1`;
    if (!planRows.length) return c.json({ error: 'План не найден' }, 404);

    const allowed = await canAccessStudent(sql, c.get('user'), planRows[0].student_id, {
      isAdminSecret: Boolean(c.get('isAdminSecret')),
    });
    if (!allowed) return c.json({ error: 'Нет доступа к этому плану' }, 403);

    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);
    const itemId = String(c.req.param('itemId') || body.id || body.itemId || '').trim();
    if (!itemId) return c.json({ error: 'Пункт плана не найден' }, 404);

    const existing = await sql`SELECT * FROM plan_items WHERE id = ${itemId} AND plan_id = ${planId} LIMIT 1`;
    if (!existing.length) return c.json({ error: 'Пункт плана не найден' }, 404);
    const cur = existing[0];

    const title = body.title !== undefined ? String(body.title).trim() : cur.title;
    if (!title || title.length > 160) return c.json({ error: 'Укажите название пункта до 160 символов' }, 400);
    const due = body.dueAt !== undefined ? parseOptionalDate(body.dueAt) : { ok: true, value: cur.due_at };
    if (!due.ok) return c.json({ error: 'Некорректная дата dueAt' }, 400);
    const sortOrder = body.sortOrder !== undefined && Number.isInteger(body.sortOrder) ? (body.sortOrder as number) : cur.sort_order;
    const status =
      typeof body.status === 'string' && VALID_PLAN_ITEM_STATUSES.has(body.status) ? body.status : cur.status;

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

  async function deletePlanItemHandler(c: AppContext) {
    const planId = c.req.param('planId') || '';
    const planRows = await sql`SELECT * FROM study_plans WHERE id = ${planId} LIMIT 1`;
    if (!planRows.length) return c.json({ error: 'План не найден' }, 404);

    const allowed = await canAccessStudent(sql, c.get('user'), planRows[0].student_id, {
      isAdminSecret: Boolean(c.get('isAdminSecret')),
    });
    if (!allowed) return c.json({ error: 'Нет доступа к этому плану' }, 403);

    const body = c.req.param('itemId') ? null : await readJsonBody(c);
    const itemId = String(
      c.req.param('itemId') || c.req.query('itemId') || c.req.query('id') || body?.itemId || body?.id || '',
    ).trim();
    if (!itemId) return c.json({ error: 'Пункт плана не найден' }, 404);

    const rows = await sql`DELETE FROM plan_items WHERE id = ${itemId} AND plan_id = ${planId} RETURNING id`;
    if (!rows.length) return c.json({ error: 'Пункт плана не найден' }, 404);
    return c.json({ ok: true });
  }
  app.delete('/api/teacher/plans/:planId/items/:itemId', requireRole('teacher', 'admin'), deletePlanItemHandler);
  app.delete('/api/teacher/plans/:planId/items', requireRole('teacher', 'admin'), deletePlanItemHandler);

  // Lesson Progress & Bookmarks
  app.get('/api/lessons/:id/progress', requireUser, async (c) => {
    const user = c.get('user');
    if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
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
    if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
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

    const scrollPct =
      body.scrollPct !== undefined
        ? Math.max(0, Math.min(100, Math.round(Number(body.scrollPct) || 0)))
        : cur
          ? Number(cur.scroll_pct || 0)
          : 0;

    let status: string = cur?.status || 'reading';
    if (body.status === 'reading' || body.status === 'completed') {
      status = body.status;
    } else if (scrollPct >= 95) {
      status = 'completed';
    }

    let bookmarks: unknown[] = Array.isArray(cur?.bookmarks) ? cur.bookmarks : [];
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
