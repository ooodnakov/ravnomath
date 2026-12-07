import { OpenAPIHono, type Hook } from '@hono/zod-openapi';
import { Scalar } from '@scalar/hono-api-reference';
import type { AppDeps, AppEnv } from '../types.ts';

function formatValidationIssue(message: string | undefined): string {
  const clean = (message || '').trim();
  if (!clean) return 'Некорректные данные';
  // Preserve authored Russian messages (containing Cyrillic); normalize Zod default English messages.
  if (!/[А-Яа-яЁё]/.test(clean)) return 'Некорректные данные';
  return clean;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const openApiDefaultHook: Hook<any, AppEnv, any, any> = (result, c) => {
  if (!result.success) {
    const firstIssue = result.error.issues[0];
    return c.json({ error: formatValidationIssue(firstIssue?.message) }, 400);
  }
};

export function createOpenApiSubApp(): OpenAPIHono<AppEnv> {
  return new OpenAPIHono<AppEnv>({ defaultHook: openApiDefaultHook });
}

export function registerOpenApiDocs(app: OpenAPIHono<AppEnv>, deps: AppDeps): void {
  app.openAPIRegistry.registerComponent('securitySchemes', 'cookieAuth', {
    type: 'apiKey',
    in: 'cookie',
    name: 'math_session',
    description: 'HttpOnly cookie сессии пользователя (устанавливается через /api/auth/login).',
  });

  app.openAPIRegistry.registerComponent('securitySchemes', 'bearerAuth', {
    type: 'http',
    scheme: 'bearer',
    description: 'Токен администратора (ADMIN_SECRET) в заголовке Authorization: Bearer <token>.',
  });

  if (!deps.isDev) {
    const guard = deps.auth.requireRole('teacher', 'admin');
    app.use('/api/openapi.json', guard);
    app.use('/api/docs', guard);
  }

  app.doc31('/api/openapi.json', {
    openapi: '3.1.0',
    info: {
      title: 'AnyMath API',
      version: '1.1.0',
      description:
        'Типизированное HTTP API платформы AnyMath (домашние работы, уроки, банк заданий, курсы, группы, учебные планы, назначения, проверка и пользователи).',
    },
    servers: [{ url: '/' }],
  });

  app.get(
    '/api/docs',
    Scalar<AppEnv>({
      url: '/api/openapi.json',
      pageTitle: 'AnyMath API',
    }),
  );
}
