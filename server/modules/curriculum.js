import { registerCourseRoutes } from './courses.js';
import { registerPlanRoutes } from './plans.js';
import { registerAssignmentRoutes } from './assignments.js';
import { registerSubmissionRoutes } from './submissions.js';

export function registerCurriculumRoutes(app, deps) {
  registerCourseRoutes(app, deps);
  registerPlanRoutes(app, deps);
  registerAssignmentRoutes(app, deps);
  registerSubmissionRoutes(app, deps);
}
