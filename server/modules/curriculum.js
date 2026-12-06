import { registerCourseRoutes } from './courses.js';
import { registerPlanRoutes } from './plans.js';
import { registerAssignmentRoutes } from './assignments.js';
import { registerSubmissionRoutes } from './submissions.js';
import { createNotification } from './notifications.js';

export function registerCurriculumRoutes(app, deps) {
  const { sql, jobs = null, logger = null } = deps;

  app.use('/api/teacher/plans/:planId/items', async (c, next) => {
    await next();
    if (c.req.method !== 'POST' || c.res.status !== 201) return;
    try {
      const planId = (c.req.param('planId') || '').trim();
      const body = await c.res.clone().json().catch(() => null);
      const item = body?.item;
      if (!planId || !item?.id) return;

      const planRows = await sql`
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
