import type { Hono } from 'hono';
import type { AppDeps, AppEnv } from '../types.ts';
import { registerAssignmentRoutes } from './assignments.ts';
import { registerCourseRoutes } from './courses.ts';
import { createNotification } from './notifications.ts';
import { registerPlanRoutes } from './plans.ts';
import { registerSubmissionRoutes } from './submissions.ts';

interface PlanItemResponseBody {
  item?: {
    id?: string;
    title?: unknown;
    kind?: string;
  };
}

interface StudyPlanRow {
  id: string;
  student_id: string | null;
  title: string | null;
}

export function registerCurriculumRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, jobs = null, logger = null } = deps;

  app.use('/api/teacher/plans/:planId/items', async (c, next) => {
    await next();
    if (c.req.method !== 'POST' || c.res.status !== 201) return;
    try {
      const planId = (c.req.param('planId') || '').trim();
      const body = (await c.res.clone().json().catch(() => null)) as PlanItemResponseBody | null;
      const item = body?.item;
      if (!planId || !item?.id) return;

      const planRows = await sql<StudyPlanRow>`
        SELECT id, student_id, title
        FROM study_plans
        WHERE id = ${planId}
        LIMIT 1
      `;
      const plan = planRows[0];
      if (!plan?.student_id) return;

      const itemTitle =
        typeof item.title === 'string' && item.title.trim()
          ? item.title.trim()
          : plan.title || 'Новый пункт';

      await createNotification({
        sql,
        jobs,
        logger,
        userId: plan.student_id,
        kind: 'plan_updated',
        title: 'Обновлён учебный план',
        body: itemTitle,
        link: '/plan',
        payload: {
          planId: plan.id,
          itemId: item.id,
          itemKind: item.kind || '',
        },
        enqueueTelegram: true,
      });
    } catch (err) {
      logger?.warn?.('plan_item_notification_failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  registerCourseRoutes(app, deps);
  registerPlanRoutes(app, deps);
  registerAssignmentRoutes(app, deps);
  registerSubmissionRoutes(app, deps);
}
