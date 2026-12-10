import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import {
  toIso,
  type AssertSatisfies,
  type ExtractHonoSchema,
} from '../../shared/contracts/common.ts';
import {
  createCourseModuleRoute,
  createCourseRoute,
  deleteCourseModuleRoute,
  deleteCourseRoute,
  getCourseRoute,
  listCoursesRoute,
  updateCourseModuleRoute,
  updateCourseRoute,
  type Course,
  type CourseDetail,
  type CourseModule,
  type CourseModuleNote,
  type CourseModuleWithNotes,
  type CourseStatus,
  type CoursesRpcApp,
} from '../../shared/contracts/courses.ts';
import { readJsonBody, runInTx } from '../shared/http.ts';
import { createOpenApiSubApp } from '../shared/openapi.ts';
import type { AppContext, AppDeps, AppEnv, DbRow } from '../types.ts';

export type FormattedModule = CourseModule;
export type FormattedModuleWithNotes = CourseModuleWithNotes;
export type { CourseModuleNote };
export type FormattedCourse<TModule extends CourseModule = CourseModule> = Omit<Course, 'modules'> & {
  modules: TModule[];
};

function slugifyCourse(title: unknown): string {
  const base = String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9а-яё]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `${base || 'course'}-${randomUUID().slice(0, 6)}`;
}

function normalizeCourseStatus(raw: unknown): CourseStatus {
  return raw === 'archived' || raw === 'draft' ? raw : 'active';
}

function formatCourse<TModule extends CourseModule = CourseModule>(
  row: DbRow,
  modules: TModule[] = [],
): FormattedCourse<TModule> {
  return {
    id: String(row.id),
    slug: String(row.slug),
    title: String(row.title),
    description: typeof row.description === 'string' ? row.description : '',
    gradeRange: typeof row.grade_range === 'string' ? row.grade_range : '',
    status: normalizeCourseStatus(row.status),
    ownerId: row.owner_id ? String(row.owner_id) : null,
    createdAt: toIso(row.created_at),
    modules,
  };
}

function formatModule(row: DbRow): CourseModule {
  return {
    id: String(row.id),
    courseId: String(row.course_id),
    title: String(row.title),
    topic: typeof row.topic === 'string' ? row.topic : '',
    sortOrder: Number(row.sort_order ?? 100),
    createdAt: toIso(row.created_at),
  };
}

type UpdateCourseResult =
  | { ok: false; status: 400 | 403 | 404; error: string }
  | { ok: true; course: Course };

type DeleteResult =
  | { ok: false; status: 403 | 404; error: string }
  | { ok: true };

export function registerCourseRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, auth, checkAccess } = deps;
  const { requireUser, requireRole } = auth;
  const staffOnly = requireRole('teacher', 'admin');

  async function updateCourseCore(c: AppContext, id: string, body: DbRow): Promise<UpdateCourseResult> {
    if (!id) return { ok: false, status: 404, error: 'Курс не найден' };

    const existing = await sql`SELECT * FROM courses WHERE id = ${id} LIMIT 1`;
    if (!existing.length) return { ok: false, status: 404, error: 'Курс не найден' };

    const user = c.get('user');
    const isAdmin = Boolean(c.get('isAdminSecret')) || user?.role === 'admin';
    if (!isAdmin && (!user || existing[0].owner_id !== user.id)) {
      return { ok: false, status: 403, error: 'Нет доступа к этому курсу' };
    }

    const cur = existing[0];
    const title = body.title !== undefined ? String(body.title).trim() : String(cur.title);
    if (!title || title.length > 160) {
      return { ok: false, status: 400, error: 'Укажите название курса до 160 символов' };
    }
    const description =
      body.description !== undefined ? String(body.description).trim().slice(0, 2000) : String(cur.description ?? '');
    const gradeRange =
      body.gradeRange !== undefined ? String(body.gradeRange).trim().slice(0, 40) : String(cur.grade_range ?? '');
    const status =
      typeof body.status === 'string' && ['active', 'draft', 'archived'].includes(body.status)
        ? body.status
        : normalizeCourseStatus(cur.status);

    const rows = await sql`
      UPDATE courses
      SET title = ${title}, description = ${description}, grade_range = ${gradeRange}, status = ${status}
      WHERE id = ${id}
      RETURNING *
    `;
    const modules = await sql`SELECT * FROM modules WHERE course_id = ${id} ORDER BY sort_order ASC, created_at ASC`;
    return { ok: true, course: formatCourse(rows[0], modules.map(formatModule)) };
  }

  async function deleteCourseCore(c: AppContext, id: string): Promise<DeleteResult> {
    if (!id) return { ok: false, status: 404, error: 'Курс не найден' };

    const existing = await sql`SELECT * FROM courses WHERE id = ${id} LIMIT 1`;
    if (!existing.length) return { ok: false, status: 404, error: 'Курс не найден' };

    const user = c.get('user');
    const isAdmin = Boolean(c.get('isAdminSecret')) || user?.role === 'admin';
    if (!isAdmin && (!user || existing[0].owner_id !== user.id)) {
      return { ok: false, status: 403, error: 'Нет доступа к этому курсу' };
    }

    await runInTx(sql, async (txSql) => {
      await txSql`
        UPDATE notes
        SET is_public = false, module_id = NULL
        WHERE module_id IN (SELECT id FROM modules WHERE course_id = ${id})
      `;
      await txSql`DELETE FROM courses WHERE id = ${id}`;
    });
    return { ok: true };
  }

  async function deleteModuleCore(c: AppContext, courseId: string, moduleId: string): Promise<DeleteResult> {
    const courseRows = await sql`SELECT * FROM courses WHERE id = ${courseId} LIMIT 1`;
    if (!courseRows.length) return { ok: false, status: 404, error: 'Курс не найден' };

    const user = c.get('user');
    const isAdmin = Boolean(c.get('isAdminSecret')) || user?.role === 'admin';
    if (!isAdmin && (!user || courseRows[0].owner_id !== user.id)) {
      return { ok: false, status: 403, error: 'Нет доступа к этому курсу' };
    }

    if (!moduleId) return { ok: false, status: 404, error: 'Модуль не найден' };

    const deleted = await runInTx(sql, async (txSql) => {
      await txSql`
        UPDATE notes
        SET is_public = false, module_id = NULL
        WHERE module_id = ${moduleId}
          AND module_id IN (SELECT id FROM modules WHERE course_id = ${courseId})
      `;
      const rows = await txSql`
        DELETE FROM modules WHERE id = ${moduleId} AND course_id = ${courseId} RETURNING id
      `;
      return rows.length > 0;
    });
    if (!deleted) return { ok: false, status: 404, error: 'Модуль не найден' };
    return { ok: true };
  }

  const coursesRouter = createOpenApiSubApp()
    .openapi({ ...listCoursesRoute, middleware: requireUser }, async (c) => {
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

      if (!courses.length) return c.json({ courses: [] as Course[] }, 200);

      const courseIds = courses.map((course) => String(course.id));
      const allModules = await sql`
        SELECT * FROM modules
        WHERE course_id = ANY(${courseIds}::text[])
        ORDER BY sort_order ASC, created_at ASC
      `;
      const moduleIds = allModules.map((mod) => String(mod.id));
      const notesByModule = new Map<string, CourseModuleNote[]>();
      if (moduleIds.length) {
        const noteRows = await sql`
          SELECT id, title, topic, summary, module_id, sort_order
          FROM notes
          WHERE module_id = ANY(${moduleIds}::text[])
          ORDER BY sort_order ASC, created_at ASC
        `;
        for (const n of noteRows) {
          const mid = String(n.module_id);
          const list = notesByModule.get(mid) || [];
          list.push({
            id: String(n.id),
            title: String(n.title),
            topic: typeof n.topic === 'string' ? n.topic : '',
            summary: typeof n.summary === 'string' ? n.summary : '',
            order: Number(n.sort_order ?? 1000),
          });
          notesByModule.set(mid, list);
        }
      }
      const byCourse = new Map<string, CourseModule[]>();
      for (const mod of allModules) {
        const list = byCourse.get(mod.course_id) || [];
        list.push({
          ...formatModule(mod),
          notes: notesByModule.get(String(mod.id)) || [],
        });
        byCourse.set(mod.course_id, list);
      }

      return c.json(
        {
          courses: courses.map((course) => formatCourse(course, byCourse.get(course.id) || [])),
        },
        200,
      );
    })
    .openapi({ ...getCourseRoute, middleware: requireUser }, async (c) => {
      const user = c.get('user');
      if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
      const { id: courseId } = c.req.valid('param');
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
        list.push({
          id: String(n.id),
          title: String(n.title),
          topic: typeof n.topic === 'string' ? n.topic : '',
          summary: typeof n.summary === 'string' ? n.summary : '',
          order: Number(n.sort_order ?? 1000),
        });
        notesByModule.set(n.module_id, list);
      }

      const courseDetail: CourseDetail = formatCourse<CourseModuleWithNotes>(
        rows[0],
        modules.map((m) => ({ ...formatModule(m), notes: notesByModule.get(m.id) || [] })),
      );
      return c.json({ course: courseDetail }, 200);
    })
    .openapi({ ...createCourseRoute, middleware: staffOnly }, async (c) => {
      const body = c.req.valid('json');
      const title = body.title.trim();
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
    })
    .openapi({ ...updateCourseRoute, middleware: staffOnly }, async (c) => {
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');
      const result = await updateCourseCore(c, id, body);
      if (!result.ok) {
        if (result.status === 400) return c.json({ error: result.error }, 400);
        if (result.status === 403) return c.json({ error: result.error }, 403);
        return c.json({ error: result.error }, 404);
      }
      return c.json({ course: result.course }, 200);
    })
    .openapi({ ...deleteCourseRoute, middleware: staffOnly }, async (c) => {
      const { id } = c.req.valid('param');
      const result = await deleteCourseCore(c, id);
      if (!result.ok) {
        if (result.status === 403) return c.json({ error: result.error }, 403);
        return c.json({ error: result.error }, 404);
      }
      return c.json({ ok: true as const }, 200);
    })
    .openapi({ ...createCourseModuleRoute, middleware: staffOnly }, async (c) => {
      const { id: courseId } = c.req.valid('param');
      const body = c.req.valid('json');

      const courseRows = await sql`SELECT * FROM courses WHERE id = ${courseId} LIMIT 1`;
      if (!courseRows.length) return c.json({ error: 'Курс не найден' }, 404);

      const user = c.get('user');
      const isAdmin = Boolean(c.get('isAdminSecret')) || user?.role === 'admin';
      if (!isAdmin && (!user || courseRows[0].owner_id !== user.id)) {
        return c.json({ error: 'Нет доступа к этому курсу' }, 403);
      }

      const title = body.title.trim();
      if (!title || title.length > 160) {
        return c.json({ error: 'Укажите название модуля до 160 символов' }, 400);
      }
      const topic = typeof body.topic === 'string' ? body.topic.trim().slice(0, 60) : '';
      const sortOrder = typeof body.sortOrder === 'number' && Number.isInteger(body.sortOrder) ? body.sortOrder : 100;
      const id = randomUUID();

      const rows = await sql`
        INSERT INTO modules (id, course_id, title, topic, sort_order)
        VALUES (${id}, ${courseId}, ${title}, ${topic}, ${sortOrder})
        RETURNING *
      `;
      return c.json({ module: formatModule(rows[0]) }, 201);
    })
    .openapi({ ...updateCourseModuleRoute, middleware: staffOnly }, async (c) => {
      const { id: courseId, moduleId } = c.req.valid('param');
      const body = c.req.valid('json');

      const courseRows = await sql`SELECT * FROM courses WHERE id = ${courseId} LIMIT 1`;
      if (!courseRows.length) return c.json({ error: 'Курс не найден' }, 404);

      const user = c.get('user');
      const isAdmin = Boolean(c.get('isAdminSecret')) || user?.role === 'admin';
      if (!isAdmin && (!user || courseRows[0].owner_id !== user.id)) {
        return c.json({ error: 'Нет доступа к этому курсу' }, 403);
      }

      const existingModRows = await sql`
        SELECT * FROM modules WHERE id = ${moduleId} AND course_id = ${courseId} LIMIT 1
      `;
      if (!existingModRows.length) return c.json({ error: 'Модуль не найден' }, 404);

      const cur = existingModRows[0];
      const title = body.title !== undefined ? body.title.trim() : String(cur.title);
      if (!title || title.length > 160) {
        return c.json({ error: 'Укажите название модуля до 160 символов' }, 400);
      }
      const topic =
        body.topic !== undefined
          ? body.topic.trim()
          : typeof cur.topic === 'string'
            ? cur.topic
            : '';
      if (topic.length > 60) {
        return c.json({ error: 'Тема модуля должна быть строкой до 60 символов' }, 400);
      }
      let sortOrder = Number(cur.sort_order ?? 100);
      if (body.sortOrder !== undefined) {
        if (!Number.isFinite(body.sortOrder) || !Number.isInteger(body.sortOrder)) {
          return c.json({ error: 'Порядок сортировки должен быть целым числом' }, 400);
        }
        sortOrder = body.sortOrder;
      }

      const rows = await sql`
        UPDATE modules
        SET title = ${title}, topic = ${topic}, sort_order = ${sortOrder}
        WHERE id = ${moduleId} AND course_id = ${courseId}
        RETURNING *
      `;
      if (!rows.length) return c.json({ error: 'Модуль не найден' }, 404);
      return c.json({ module: formatModule(rows[0]) }, 200);
    })
    .openapi({ ...deleteCourseModuleRoute, middleware: staffOnly }, async (c) => {
      const { id: courseId, moduleId } = c.req.valid('param');
      const result = await deleteModuleCore(c, courseId, moduleId);
      if (!result.ok) {
        if (result.status === 403) return c.json({ error: result.error }, 403);
        return c.json({ error: result.error }, 404);
      }
      return c.json({ ok: true as const }, 200);
    });

  const _verifyCoursesContract: AssertSatisfies<
    ExtractHonoSchema<typeof coursesRouter>,
    ExtractHonoSchema<CoursesRpcApp>
  > = true;
  void _verifyCoursesContract;

  // Student-facing active course catalog & self-enrollment (registered before /api/courses/:id)
  app.get('/api/courses/catalog', requireUser, async (c) => {
    const user = c.get('user');
    if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
    const isStaff = user.role === 'admin' || user.role === 'teacher';

    const courses = await sql`
      SELECT * FROM courses
      WHERE status = 'active'
      ORDER BY created_at DESC
      LIMIT 100
    `;
    if (!courses.length) return c.json({ courses: [] });

    const courseIds = courses.map((course) => String(course.id));
    const [allModules, enrollments, completedRows] = await Promise.all([
      sql`
        SELECT * FROM modules
        WHERE course_id = ANY(${courseIds}::text[])
        ORDER BY sort_order ASC, created_at ASC
      `,
      sql<{ course_id: string }>`
        SELECT course_id FROM enrollments
        WHERE user_id = ${user.id} AND status = 'active'
      `,
      sql<{ lesson_id: string }>`
        SELECT lesson_id FROM lesson_progress
        WHERE user_id = ${user.id} AND status = 'completed'
      `,
    ]);

    const enrolledSet = new Set(enrollments.map((row) => String(row.course_id)));
    const completedSet = new Set(completedRows.map((row) => String(row.lesson_id)));
    const moduleIds = allModules.map((mod) => String(mod.id));

    const notesByModule = new Map<
      string,
      Array<CourseModuleNote & { completed: boolean }>
    >();
    if (moduleIds.length) {
      const noteRows = await sql`
        SELECT id, title, topic, summary, module_id, sort_order
        FROM notes
        WHERE module_id = ANY(${moduleIds}::text[])
        ORDER BY sort_order ASC, created_at ASC
      `;
      for (const n of noteRows) {
        const mid = String(n.module_id);
        const list = notesByModule.get(mid) || [];
        const noteId = String(n.id);
        list.push({
          id: noteId,
          title: String(n.title),
          topic: typeof n.topic === 'string' ? n.topic : '',
          summary: typeof n.summary === 'string' ? n.summary : '',
          order: Number(n.sort_order ?? 1000),
          completed: completedSet.has(noteId),
        });
        notesByModule.set(mid, list);
      }
    }

    const modulesByCourse = new Map<
      string,
      Array<CourseModule & { notes: Array<CourseModuleNote & { completed: boolean }> }>
    >();
    for (const mod of allModules) {
      const cid = String(mod.course_id);
      const list = modulesByCourse.get(cid) || [];
      list.push({
        ...formatModule(mod),
        notes: notesByModule.get(String(mod.id)) || [],
      });
      modulesByCourse.set(cid, list);
    }

    return c.json({
      courses: courses.map((course) => {
        const cid = String(course.id);
        const mods = modulesByCourse.get(cid) || [];
        let totalLessonCount = 0;
        let completedLessonCount = 0;
        for (const m of mods) {
          totalLessonCount += m.notes.length;
          for (const n of m.notes) {
            if (n.completed) completedLessonCount += 1;
          }
        }
        const selfEnrolled = enrolledSet.has(cid);
        return {
          ...formatCourse(course, mods),
          enrolled: isStaff || selfEnrolled,
          selfEnrolled,
          totalLessonCount,
          completedLessonCount,
        };
      }),
    });
  });

  app.post('/api/courses/:id/enroll', requireUser, async (c) => {
    const user = c.get('user');
    if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
    const courseId = (c.req.param('id') || '').trim();
    if (!courseId) return c.json({ error: 'Курс не найден' }, 404);

    const rows = await sql<{ id: string; status: string }>`
      SELECT id, status FROM courses WHERE id = ${courseId} LIMIT 1
    `;
    if (!rows.length) return c.json({ error: 'Курс не найден' }, 404);
    if (rows[0].status !== 'active') {
      return c.json({ error: 'Запись на этот курс сейчас закрыта' }, 400);
    }

    await sql`
      INSERT INTO enrollments (id, user_id, course_id, teacher_id, status)
      VALUES (${randomUUID()}, ${user.id}, ${courseId}, NULL, 'active')
      ON CONFLICT (user_id, course_id)
      DO UPDATE SET status = 'active'
    `;
    return c.json({ ok: true, enrolled: true, courseId }, 201);
  });

  app.delete('/api/courses/:id/enroll', requireUser, async (c) => {
    const user = c.get('user');
    if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
    const courseId = (c.req.param('id') || '').trim();
    if (!courseId) return c.json({ error: 'Курс не найден' }, 404);

    await sql`
      DELETE FROM enrollments
      WHERE user_id = ${user.id} AND course_id = ${courseId}
    `;
    return c.json({ ok: true, enrolled: false, courseId }, 200);
  });

  app.route('/', coursesRouter);

  // Legacy pathless aliases (kept outside OpenAPI schema for backward compatibility)
  app.put('/api/courses', staffOnly, async (c) => {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);
    const id = String(body.id || '').trim();
    const result = await updateCourseCore(c, id, body);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ course: result.course });
  });

  app.delete('/api/courses', staffOnly, async (c) => {
    const body = await readJsonBody(c);
    const id = String(c.req.query('id') || body?.id || '').trim();
    const result = await deleteCourseCore(c, id);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ ok: true });
  });

  app.delete('/api/courses/:id/modules', staffOnly, async (c) => {
    const courseId = (c.req.param('id') || '').trim();
    const body = await readJsonBody(c);
    const moduleId = String(c.req.query('moduleId') || c.req.query('id') || body?.moduleId || body?.id || '').trim();
    const result = await deleteModuleCore(c, courseId, moduleId);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ ok: true });
  });
}
