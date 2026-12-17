import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import {
  toIso,
  toIsoOrNull,
  type AssertSatisfies,
  type ExtractHonoSchema,
} from '../../shared/contracts/common.ts';
import {
  createPlanItemRoute,
  createTeacherPlanRoute,
  deletePlanItemRoute,
  deleteTeacherPlanRoute,
  getLessonProgressRoute,
  getMyPlanRoute,
  listTeacherPlansRoute,
  updateLessonProgressRoute,
  updatePlanItemRoute,
  updateTeacherPlanRoute,
  type LessonProgress,
  type LessonProgressStatus,
  type PlanItem,
  type PlanItemKind,
  type PlanItemStatus,
  type PlansRpcApp,
  type StudyPlan,
} from '../../shared/contracts/plans.ts';
import { readJsonBody, runInTx } from '../shared/http.ts';
import { createOpenApiSubApp } from '../shared/openapi.ts';
import type { AppContext, AppDeps, AppEnv, DbRow } from '../types.ts';
import { canAccessStudent } from './auth.ts';

const VALID_PLAN_ITEM_KINDS = new Set<PlanItemKind>(['lesson', 'assignment', 'milestone']);
const VALID_PLAN_ITEM_STATUSES = new Set<PlanItemStatus>(['todo', 'in_progress', 'submitted', 'needs_revision', 'done']);

interface OptionalDateResult {
  ok: boolean;
  value: string | null;
}

export type FormattedPlanItem = PlanItem;
export type FormattedPlan = StudyPlan;
export type FormattedLessonProgress = LessonProgress;

interface ValidatedPlanItemInput {
  kind: PlanItemKind;
  lessonId: string | null;
  assignmentId: string | null;
  title: string;
  dueAt: string | null;
  sortOrder: number;
  status: PlanItemStatus;
}

type UpdatePlanResult =
  | { ok: false; status: 400 | 403 | 404; error: string }
  | { ok: true; plan: StudyPlan };

type UpdatePlanItemResult =
  | { ok: false; status: 400 | 403 | 404; error: string }
  | { ok: true; item: PlanItem };

type DeleteResult =
  | { ok: false; status: 403 | 404; error: string }
  | { ok: true };

function normalizePlanItemKind(raw: unknown): PlanItemKind {
  return typeof raw === 'string' && VALID_PLAN_ITEM_KINDS.has(raw as PlanItemKind)
    ? (raw as PlanItemKind)
    : 'milestone';
}

function normalizePlanItemStatus(raw: unknown): PlanItemStatus {
  if (raw === 'reviewed') return 'done';
  return typeof raw === 'string' && VALID_PLAN_ITEM_STATUSES.has(raw as PlanItemStatus)
    ? (raw as PlanItemStatus)
    : 'todo';
}

function normalizeLessonProgressStatus(raw: unknown): LessonProgressStatus {
  if (raw === 'unread' || raw === 'reading' || raw === 'completed') return raw;
  return 'reading';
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

function formatPlan(row: DbRow, items: PlanItem[] = []): StudyPlan {
  return {
    id: String(row.id),
    studentId: String(row.student_id),
    teacherId: row.teacher_id ? String(row.teacher_id) : null,
    title: String(row.title),
    active: Boolean(row.active),
    createdAt: toIso(row.created_at),
    items,
  };
}

function formatPlanItem(row: DbRow): PlanItem {
  return {
    id: String(row.id),
    planId: String(row.plan_id),
    kind: normalizePlanItemKind(row.kind),
    lessonId: row.lesson_id ? String(row.lesson_id) : null,
    assignmentId: row.assignment_id ? String(row.assignment_id) : null,
    title: String(row.title),
    dueAt: toIsoOrNull(row.due_at),
    sortOrder: Number(row.sort_order ?? 100),
    status: normalizePlanItemStatus(row.status),
    createdAt: toIso(row.created_at),
  };
}

function formatProgress(row: DbRow): LessonProgress {
  return {
    userId: String(row.user_id),
    lessonId: String(row.lesson_id),
    status: normalizeLessonProgressStatus(row.status),
    scrollPct: Number(row.scroll_pct || 0),
    bookmarks: Array.isArray(row.bookmarks) ? row.bookmarks : [],
    completedAt: toIsoOrNull(row.completed_at),
    updatedAt: toIsoOrNull(row.updated_at),
  };
}

export function registerPlanRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, auth, checkAccess } = deps;
  const { requireUser, requireRole } = auth;
  const staffOnly = requireRole('teacher', 'admin');

  async function hydratePlans(planRows: DbRow[]): Promise<StudyPlan[]> {
    if (!planRows.length) return [];
    const planIds = planRows.map((p) => String(p.id));
    const items = await sql`
      SELECT pi.*,
        n.title AS lesson_title, n.topic AS lesson_topic,
        a.status AS assignment_status, a.due_at AS assignment_due_at, h.title AS homework_title
      FROM plan_items pi
      LEFT JOIN notes n ON n.id = pi.lesson_id
      LEFT JOIN assignments a ON a.id = pi.assignment_id AND a.archived_at IS NULL
      LEFT JOIN homework h ON h.id = a.homework_id
      WHERE pi.plan_id = ANY(${planIds}::text[])
      ORDER BY pi.sort_order ASC, pi.created_at ASC
    `;
    const byPlan = new Map<string, PlanItem[]>();
    for (const item of items) {
      const planId = String(item.plan_id);
      const list = byPlan.get(planId) || [];
      list.push({
        ...formatPlanItem(item),
        ...(item.lesson_title
          ? {
              lessonTitle: String(item.lesson_title),
              lessonTopic: typeof item.lesson_topic === 'string' ? item.lesson_topic : '',
            }
          : {}),
        ...(item.assignment_status
          ? {
              assignmentStatus: String(item.assignment_status),
              homeworkTitle: typeof item.homework_title === 'string' ? item.homework_title : '',
            }
          : {}),
      });
      byPlan.set(planId, list);
    }
    return planRows.map((p) => formatPlan(p, byPlan.get(String(p.id)) || []));
  }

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
        SELECT id FROM assignments
        WHERE id = ${assignmentId}
          AND student_id = ${studentId}
          AND archived_at IS NULL
        LIMIT 1
      `;
      if (!assignRows.length) return 'Указанное назначение не найдено у этого ученика';
    }
    return null;
  }

  async function updatePlanCore(c: AppContext, id: string, body: DbRow): Promise<UpdatePlanResult> {
    if (!id) return { ok: false, status: 404, error: 'План не найден' };

    const existing = await sql`SELECT * FROM study_plans WHERE id = ${id} LIMIT 1`;
    if (!existing.length) return { ok: false, status: 404, error: 'План не найден' };

    const allowed = await canAccessStudent(sql, c.get('user'), existing[0].student_id, {
      isAdminSecret: Boolean(c.get('isAdminSecret')),
    });
    if (!allowed) return { ok: false, status: 403, error: 'Нет доступа к этому плану' };

    const title = body.title !== undefined ? String(body.title).trim() : String(existing[0].title);
    if (!title || title.length > 160) {
      return { ok: false, status: 400, error: 'Укажите название плана до 160 символов' };
    }
    const active = body.active !== undefined ? Boolean(body.active) : Boolean(existing[0].active);

    const rows = await sql`
      UPDATE study_plans SET title = ${title}, active = ${active}
      WHERE id = ${id}
      RETURNING *
    `;
    const hydrated = await hydratePlans(rows);
    return { ok: true, plan: hydrated[0] };
  }

  async function deletePlanCore(c: AppContext, id: string): Promise<DeleteResult> {
    if (!id) return { ok: false, status: 404, error: 'План не найден' };

    const existing = await sql`SELECT * FROM study_plans WHERE id = ${id} LIMIT 1`;
    if (!existing.length) return { ok: false, status: 404, error: 'План не найден' };

    const allowed = await canAccessStudent(sql, c.get('user'), existing[0].student_id, {
      isAdminSecret: Boolean(c.get('isAdminSecret')),
    });
    if (!allowed) return { ok: false, status: 403, error: 'Нет доступа к этому плану' };

    await sql`DELETE FROM study_plans WHERE id = ${id}`;
    return { ok: true };
  }

  async function updatePlanItemCore(
    c: AppContext,
    planId: string,
    itemId: string,
    body: DbRow,
  ): Promise<UpdatePlanItemResult> {
    const planRows = await sql`SELECT * FROM study_plans WHERE id = ${planId} LIMIT 1`;
    if (!planRows.length) return { ok: false, status: 404, error: 'План не найден' };

    const allowed = await canAccessStudent(sql, c.get('user'), planRows[0].student_id, {
      isAdminSecret: Boolean(c.get('isAdminSecret')),
    });
    if (!allowed) return { ok: false, status: 403, error: 'Нет доступа к этому плану' };

    if (!itemId) return { ok: false, status: 404, error: 'Пункт плана не найден' };

    const existing = await sql`SELECT * FROM plan_items WHERE id = ${itemId} AND plan_id = ${planId} LIMIT 1`;
    if (!existing.length) return { ok: false, status: 404, error: 'Пункт плана не найден' };
    const cur = existing[0];

    const title = body.title !== undefined ? String(body.title).trim() : String(cur.title);
    if (!title || title.length > 160) {
      return { ok: false, status: 400, error: 'Укажите название пункта до 160 символов' };
    }
    const due = body.dueAt !== undefined ? parseOptionalDate(body.dueAt) : { ok: true, value: toIsoOrNull(cur.due_at) };
    if (!due.ok) return { ok: false, status: 400, error: 'Некорректная дата dueAt' };
    const sortOrder =
      body.sortOrder !== undefined && Number.isInteger(body.sortOrder)
        ? (body.sortOrder as number)
        : Number(cur.sort_order ?? 100);
    const status =
      typeof body.status === 'string' && VALID_PLAN_ITEM_STATUSES.has(body.status as PlanItemStatus)
        ? (body.status as PlanItemStatus)
        : normalizePlanItemStatus(cur.status);

    const rows = await sql`
      UPDATE plan_items
      SET title = ${title}, due_at = ${due.value}::timestamptz, sort_order = ${sortOrder}, status = ${status}
      WHERE id = ${itemId} AND plan_id = ${planId}
      RETURNING *
    `;
    return { ok: true, item: formatPlanItem(rows[0]) };
  }

  async function deletePlanItemCore(c: AppContext, planId: string, itemId: string): Promise<DeleteResult> {
    const planRows = await sql`SELECT * FROM study_plans WHERE id = ${planId} LIMIT 1`;
    if (!planRows.length) return { ok: false, status: 404, error: 'План не найден' };

    const allowed = await canAccessStudent(sql, c.get('user'), planRows[0].student_id, {
      isAdminSecret: Boolean(c.get('isAdminSecret')),
    });
    if (!allowed) return { ok: false, status: 403, error: 'Нет доступа к этому плану' };

    if (!itemId) return { ok: false, status: 404, error: 'Пункт плана не найден' };

    const rows = await sql`DELETE FROM plan_items WHERE id = ${itemId} AND plan_id = ${planId} RETURNING id`;
    if (!rows.length) return { ok: false, status: 404, error: 'Пункт плана не найден' };
    return { ok: true };
  }

  const plansRouter = createOpenApiSubApp()
    .openapi({ ...getMyPlanRoute, middleware: requireUser }, async (c) => {
      const user = c.get('user');
      if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
      const planRows = await sql`
        SELECT * FROM study_plans
        WHERE student_id = ${user.id}
        ORDER BY active DESC, created_at DESC
      `;
      const plans = await hydratePlans(planRows);
      const activePlan = plans.find((p) => p.active) || plans[0] || null;
      return c.json({ plan: activePlan, plans }, 200);
    })
    .openapi({ ...listTeacherPlansRoute, middleware: staffOnly }, async (c) => {
      const user = c.get('user');
      const isAdminSecret = Boolean(c.get('isAdminSecret'));
      const isAdmin = isAdminSecret || user?.role === 'admin';
      const query = c.req.valid('query');
      const studentId = (query.studentId || '').trim();

      if (studentId) {
        const allowed = await canAccessStudent(sql, user, studentId, { isAdminSecret });
        if (!allowed) return c.json({ error: 'Нет доступа к этому ученику' }, 403);
        const rows = await sql`
          SELECT * FROM study_plans WHERE student_id = ${studentId} ORDER BY active DESC, created_at DESC
        `;
        return c.json({ plans: await hydratePlans(rows) }, 200);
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
      return c.json({ plans: await hydratePlans(rows) }, 200);
    })
    .openapi({ ...createTeacherPlanRoute, middleware: staffOnly }, async (c) => {
      const body = c.req.valid('json');
      const user = c.get('user');
      const isAdminSecret = Boolean(c.get('isAdminSecret'));
      const studentId = body.studentId.trim();
      const title = body.title.trim();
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
          const it = body.items[i];
          if (!it || !VALID_PLAN_ITEM_KINDS.has(it.kind)) continue;
          const itemTitle = it.title.trim().slice(0, 160);
          if (!itemTitle) continue;
          const due = parseOptionalDate(it.dueAt);
          const lessonId = typeof it.lessonId === 'string' && it.lessonId.trim() ? it.lessonId.trim() : null;
          const assignmentId =
            typeof it.assignmentId === 'string' && it.assignmentId.trim() ? it.assignmentId.trim() : null;
          const linkErr = await validatePlanItemLinks(studentId, lessonId, assignmentId);
          if (linkErr) return c.json({ error: linkErr }, 400);
          const itemStatus =
            it.status && VALID_PLAN_ITEM_STATUSES.has(it.status) ? it.status : ('todo' as const);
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
      const createdPlan = await runInTx(sql, async (txSql) => {
        const rows = await txSql`
          INSERT INTO study_plans (id, student_id, teacher_id, title, active)
          VALUES (${id}, ${studentId}, ${user?.id || null}, ${title}, ${active})
          RETURNING *
        `;

        const createdItems: PlanItem[] = [];
        for (const it of validatedItems) {
          const itemRows = await txSql`
            INSERT INTO plan_items (id, plan_id, kind, lesson_id, assignment_id, title, due_at, sort_order, status)
            VALUES (${randomUUID()}, ${id}, ${it.kind}, ${it.lessonId}, ${it.assignmentId}, ${it.title}, ${it.dueAt}::timestamptz, ${it.sortOrder}, ${it.status})
            RETURNING *
          `;
          createdItems.push(formatPlanItem(itemRows[0]));
        }

        return formatPlan(rows[0], createdItems);
      });

      return c.json({ plan: createdPlan }, 201);
    })
    .openapi({ ...updateTeacherPlanRoute, middleware: staffOnly }, async (c) => {
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');
      const result = await updatePlanCore(c, id, body);
      if (!result.ok) {
        if (result.status === 400) return c.json({ error: result.error }, 400);
        if (result.status === 403) return c.json({ error: result.error }, 403);
        return c.json({ error: result.error }, 404);
      }
      return c.json({ plan: result.plan }, 200);
    })
    .openapi({ ...deleteTeacherPlanRoute, middleware: staffOnly }, async (c) => {
      const { id } = c.req.valid('param');
      const result = await deletePlanCore(c, id);
      if (!result.ok) {
        if (result.status === 403) return c.json({ error: result.error }, 403);
        return c.json({ error: result.error }, 404);
      }
      return c.json({ ok: true as const }, 200);
    })
    .openapi({ ...createPlanItemRoute, middleware: staffOnly }, async (c) => {
      const { planId } = c.req.valid('param');
      const body = c.req.valid('json');

      const planRows = await sql`SELECT * FROM study_plans WHERE id = ${planId} LIMIT 1`;
      if (!planRows.length) return c.json({ error: 'План не найден' }, 404);

      const allowed = await canAccessStudent(sql, c.get('user'), planRows[0].student_id, {
        isAdminSecret: Boolean(c.get('isAdminSecret')),
      });
      if (!allowed) return c.json({ error: 'Нет доступа к этому плану' }, 403);

      const kind = body.kind;
      const title = body.title.trim();
      if (!title || title.length > 160) {
        return c.json({ error: 'Укажите название пункта до 160 символов' }, 400);
      }

      const due = parseOptionalDate(body.dueAt);
      if (!due.ok) return c.json({ error: 'Некорректная дата dueAt' }, 400);

      const lessonId = typeof body.lessonId === 'string' && body.lessonId.trim() ? body.lessonId.trim() : null;
      const assignmentId =
        typeof body.assignmentId === 'string' && body.assignmentId.trim() ? body.assignmentId.trim() : null;
      const linkErr = await validatePlanItemLinks(planRows[0].student_id, lessonId, assignmentId);
      if (linkErr) return c.json({ error: linkErr }, 400);

      const sortOrder = Number.isInteger(body.sortOrder) ? (body.sortOrder as number) : 100;
      const status = body.status && VALID_PLAN_ITEM_STATUSES.has(body.status) ? body.status : ('todo' as const);

      const rows = await sql`
        INSERT INTO plan_items (id, plan_id, kind, lesson_id, assignment_id, title, due_at, sort_order, status)
        VALUES (${randomUUID()}, ${planId}, ${kind}, ${lessonId}, ${assignmentId}, ${title}, ${due.value}::timestamptz, ${sortOrder}, ${status})
        RETURNING *
      `;
      return c.json({ item: formatPlanItem(rows[0]) }, 201);
    })
    .openapi({ ...updatePlanItemRoute, middleware: staffOnly }, async (c) => {
      const { planId, itemId } = c.req.valid('param');
      const body = c.req.valid('json');
      const result = await updatePlanItemCore(c, planId, itemId, body);
      if (!result.ok) {
        if (result.status === 400) return c.json({ error: result.error }, 400);
        if (result.status === 403) return c.json({ error: result.error }, 403);
        return c.json({ error: result.error }, 404);
      }
      return c.json({ item: result.item }, 200);
    })
    .openapi({ ...deletePlanItemRoute, middleware: staffOnly }, async (c) => {
      const { planId, itemId } = c.req.valid('param');
      const result = await deletePlanItemCore(c, planId, itemId);
      if (!result.ok) {
        if (result.status === 403) return c.json({ error: result.error }, 403);
        return c.json({ error: result.error }, 404);
      }
      return c.json({ ok: true as const }, 200);
    })
    .openapi({ ...getLessonProgressRoute, middleware: requireUser }, async (c) => {
      const user = c.get('user');
      if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
      const { id: lessonId } = c.req.valid('param');

      const noteRows = await sql`SELECT id FROM notes WHERE id = ${lessonId} LIMIT 1`;
      if (!noteRows.length) return c.json({ error: 'Конспект не найден' }, 404);

      const allowed = await checkAccess({ sql, user, scopeType: 'lesson', scopeId: lessonId });
      if (!allowed) return c.json({ error: 'Нет доступа к конспекту' }, 403);

      const rows = await sql`
        SELECT * FROM lesson_progress
        WHERE user_id = ${user.id} AND lesson_id = ${lessonId}
        LIMIT 1
      `;
      return c.json(
        {
          progress: rows.length
            ? formatProgress(rows[0])
            : {
                userId: user.id,
                lessonId,
                status: 'unread' as const,
                scrollPct: 0,
                bookmarks: [] as unknown[],
                completedAt: null,
                updatedAt: null,
              },
        },
        200,
      );
    })
    .openapi({ ...updateLessonProgressRoute, middleware: requireUser }, async (c) => {
      const user = c.get('user');
      if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
      const { id: lessonId } = c.req.valid('param');
      const body = c.req.valid('json');

      const noteRows = await sql`SELECT id FROM notes WHERE id = ${lessonId} LIMIT 1`;
      if (!noteRows.length) return c.json({ error: 'Конспект не найден' }, 404);

      const allowed = await checkAccess({ sql, user, scopeType: 'lesson', scopeId: lessonId });
      if (!allowed) return c.json({ error: 'Нет доступа к конспекту' }, 403);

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

      let status: LessonProgressStatus = cur?.status ? normalizeLessonProgressStatus(cur.status) : 'reading';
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

      const curCompletedAt = toIsoOrNull(cur?.completed_at);
      const completedAt = status === 'completed' ? curCompletedAt || new Date().toISOString() : curCompletedAt;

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

      return c.json({ progress: formatProgress(rows[0]) }, 200);
    });

  const _verifyPlansContract: AssertSatisfies<
    ExtractHonoSchema<typeof plansRouter>,
    ExtractHonoSchema<PlansRpcApp>
  > = true;
  void _verifyPlansContract;

  app.route('/', plansRouter);

  // Legacy pathless aliases (kept outside OpenAPI schema for backward compatibility)
  app.put('/api/teacher/plans', staffOnly, async (c) => {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);
    const id = String(body.id || '').trim();
    const result = await updatePlanCore(c, id, body);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ plan: result.plan });
  });

  app.delete('/api/teacher/plans', staffOnly, async (c) => {
    const body = await readJsonBody(c);
    const id = String(c.req.query('id') || body?.id || '').trim();
    const result = await deletePlanCore(c, id);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ ok: true });
  });

  app.put('/api/teacher/plans/:planId/items', staffOnly, async (c) => {
    const planId = (c.req.param('planId') || '').trim();
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);
    const itemId = String(body.id || body.itemId || '').trim();
    const result = await updatePlanItemCore(c, planId, itemId, body);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ item: result.item });
  });

  app.delete('/api/teacher/plans/:planId/items', staffOnly, async (c) => {
    const planId = (c.req.param('planId') || '').trim();
    const body = await readJsonBody(c);
    const itemId = String(c.req.query('itemId') || c.req.query('id') || body?.itemId || body?.id || '').trim();
    const result = await deletePlanItemCore(c, planId, itemId);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ ok: true });
  });
}
