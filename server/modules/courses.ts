import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import { readJsonBody } from '../shared/http.ts';
import type { AppContext, AppDeps, AppEnv, DbRow } from '../types.ts';

export interface FormattedModule {
  id: string;
  courseId: string;
  title: string;
  topic: string;
  sortOrder: number;
  createdAt: string | Date;
}

export interface CourseModuleNote {
  id: string;
  title: string;
  topic: string;
  summary: string;
  order: number;
}

export interface FormattedModuleWithNotes extends FormattedModule {
  notes: CourseModuleNote[];
}

export interface FormattedCourse<TModule extends FormattedModule = FormattedModule> {
  id: string;
  slug: string;
  title: string;
  description: string;
  gradeRange: string;
  status: string;
  ownerId: string | null;
  createdAt: string | Date;
  modules: TModule[];
}

function slugifyCourse(title: unknown): string {
  const base = String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9а-яё]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `${base || 'course'}-${randomUUID().slice(0, 6)}`;
}

function formatCourse<TModule extends FormattedModule = FormattedModule>(
  row: DbRow,
  modules: TModule[] = [],
): FormattedCourse<TModule> {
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

function formatModule(row: DbRow): FormattedModule {
  return {
    id: row.id,
    courseId: row.course_id,
    title: row.title,
    topic: row.topic,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
  };
}

export function registerCourseRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, auth, checkAccess } = deps;
  const { requireUser, requireRole } = auth;

  app.get('/api/courses', requireUser, async (c) => {
    const user = c.get('user');
    if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
    const isStaff = user.role === 'admin' || user.role === 'teacher';

    const courses = isStaff
      ? await sql`SELECT * FROM courses ORDER BY created_at DESC LIMIT 100`
      : await sql`
          SELECT DISTINCT c.*
          FROM courses c
          LEFT JOIN enrollments e ON e.course_id = c.id AND e.user_id = ${user.id} AND e.status = 'active'
          LEFT JOIN entitlements ent
            ON ent.user_id = ${user.id}
           AND ent.scope_type = 'course'
           AND (ent.scope_id = c.id OR ent.scope_id = '')
           AND ent.status = 'active'
           AND (ent.starts_at IS NULL OR ent.starts_at <= now())
           AND (ent.ends_at IS NULL OR ent.ends_at > now())
          WHERE c.status = 'active' AND (e.id IS NOT NULL OR ent.id IS NOT NULL)
          ORDER BY c.created_at DESC
          LIMIT 100
        `;

    if (!courses.length) return c.json({ courses: [] });

    const allModules = await sql`SELECT * FROM modules ORDER BY sort_order ASC, created_at ASC`;
    const byCourse = new Map<string, FormattedModule[]>();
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
    if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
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

    const notesByModule = new Map<string, CourseModuleNote[]>();
    for (const n of notes) {
      const list = notesByModule.get(n.module_id) || [];
      list.push({ id: n.id, title: n.title, topic: n.topic, summary: n.summary, order: n.sort_order });
      notesByModule.set(n.module_id, list);
    }

    return c.json({
      course: formatCourse<FormattedModuleWithNotes>(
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
    const slug =
      typeof body.slug === 'string' && body.slug.trim()
        ? body.slug
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, '-')
            .slice(0, 80)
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

  async function updateCourseHandler(c: AppContext) {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);
    const id = String(c.req.param('id') || body.id || '').trim();
    if (!id) return c.json({ error: 'Курс не найден' }, 404);

    const existing = await sql`SELECT * FROM courses WHERE id = ${id} LIMIT 1`;
    if (!existing.length) return c.json({ error: 'Курс не найден' }, 404);

    const user = c.get('user');
    const isAdmin = Boolean(c.get('isAdminSecret')) || user?.role === 'admin';
    if (!isAdmin && (!user || existing[0].owner_id !== user.id)) {
      return c.json({ error: 'Нет доступа к этому курсу' }, 403);
    }

    const cur = existing[0];
    const title = body.title !== undefined ? String(body.title).trim() : cur.title;
    if (!title || title.length > 160) return c.json({ error: 'Укажите название курса до 160 символов' }, 400);
    const description = body.description !== undefined ? String(body.description).trim().slice(0, 2000) : cur.description;
    const gradeRange = body.gradeRange !== undefined ? String(body.gradeRange).trim().slice(0, 40) : cur.grade_range;
    const status =
      typeof body.status === 'string' && ['active', 'draft', 'archived'].includes(body.status)
        ? body.status
        : cur.status;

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

  async function deleteCourseHandler(c: AppContext) {
    const body = c.req.param('id') ? null : await readJsonBody(c);
    const id = String(c.req.param('id') || c.req.query('id') || body?.id || '').trim();
    if (!id) return c.json({ error: 'Курс не найден' }, 404);

    const existing = await sql`SELECT * FROM courses WHERE id = ${id} LIMIT 1`;
    if (!existing.length) return c.json({ error: 'Курс не найден' }, 404);

    const user = c.get('user');
    const isAdmin = Boolean(c.get('isAdminSecret')) || user?.role === 'admin';
    if (!isAdmin && (!user || existing[0].owner_id !== user.id)) {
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
    if (!isAdmin && (!user || courseRows[0].owner_id !== user.id)) {
      return c.json({ error: 'Нет доступа к этому курсу' }, 403);
    }

    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (!title || title.length > 160) {
      return c.json({ error: 'Укажите название модуля до 160 символов' }, 400);
    }
    const topic = typeof body.topic === 'string' ? body.topic.trim().slice(0, 60) : '';
    const sortOrder = Number.isInteger(body.sortOrder) ? (body.sortOrder as number) : 100;
    const id = randomUUID();

    const rows = await sql`
      INSERT INTO modules (id, course_id, title, topic, sort_order)
      VALUES (${id}, ${courseId}, ${title}, ${topic}, ${sortOrder})
      RETURNING *
    `;
    return c.json({ module: formatModule(rows[0]) }, 201);
  });

  async function deleteModuleHandler(c: AppContext) {
    const courseId = c.req.param('id');
    const courseRows = await sql`SELECT * FROM courses WHERE id = ${courseId} LIMIT 1`;
    if (!courseRows.length) return c.json({ error: 'Курс не найден' }, 404);

    const user = c.get('user');
    const isAdmin = Boolean(c.get('isAdminSecret')) || user?.role === 'admin';
    if (!isAdmin && (!user || courseRows[0].owner_id !== user.id)) {
      return c.json({ error: 'Нет доступа к этому курсу' }, 403);
    }

    const body = c.req.param('moduleId') ? null : await readJsonBody(c);
    const moduleId = String(
      c.req.param('moduleId') || c.req.query('moduleId') || c.req.query('id') || body?.moduleId || body?.id || '',
    ).trim();
    if (!moduleId) return c.json({ error: 'Модуль не найден' }, 404);

    const rows = await sql`DELETE FROM modules WHERE id = ${moduleId} AND course_id = ${courseId} RETURNING id`;
    if (!rows.length) return c.json({ error: 'Модуль не найден' }, 404);
    return c.json({ ok: true });
  }
  app.delete('/api/courses/:id/modules/:moduleId', requireRole('teacher', 'admin'), deleteModuleHandler);
  app.delete('/api/courses/:id/modules', requireRole('teacher', 'admin'), deleteModuleHandler);
}
