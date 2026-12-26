import { PGlite } from '@electric-sql/pglite';
import { createApp, type CreateAppOptions } from '../../server/app-hono.ts';
import { createPgliteSql } from '../../server/db.ts';
import type { AnyMathApp, ManagedSqlClient } from '../../server/types.ts';
import { createMigratedTestDb } from './db.ts';
import {
  TEST_ADMIN_SECRET,
  TEST_OCR_SECRET,
  TEST_TUTOR_SECRET,
  createTempDir,
  removeTempDir,
} from './env.ts';
import { createTestContentFixtures, type TestContentFixtures } from './fixtures.ts';
import { createRequester, type CreateRequesterOptions } from './http.ts';
import type { TestRequester } from './http-types.ts';

export interface CreateTestEnvironmentOptions {
  prefix?: string;
  fixturesPrefix?: string;
  freshDb?: boolean;
  isDev?: boolean;
  /** Use synthetic temp fixtures for notes/homeworks/bank/textbooks. */
  withContentFixtures?: boolean;
  appOptions?: Partial<Omit<CreateAppOptions, 'sql'>>;
  requesterOptions?: CreateRequesterOptions;
}

export interface TestEnvironment {
  db: PGlite;
  sql: ManagedSqlClient;
  app: AnyMathApp;
  uploadDir: string;
  fixtures: TestContentFixtures | null;
  req: TestRequester;
  cleanup(): Promise<void>;
}

/** Creates an isolated migrated PGlite DB, temp upload/fixture dirs, app and requester. */
export async function createTestEnvironment(
  options: CreateTestEnvironmentOptions = {},
): Promise<TestEnvironment> {
  const { db, sql }: { db: PGlite; sql: ManagedSqlClient } = options.freshDb
    ? await (async () => {
        const fresh = new PGlite();
        await fresh.waitReady;
        return { db: fresh, sql: createPgliteSql(fresh) };
      })()
    : await createMigratedTestDb();
  const uploadDir = createTempDir(options.prefix ?? 'anymath-test-env-');
  const fixtures = options.withContentFixtures
    ? createTestContentFixtures(options.fixturesPrefix)
    : null;
  const app = createApp({
    sql,
    adminSecret: TEST_ADMIN_SECRET,
    tutorSecret: TEST_TUTOR_SECRET,
    ocrWorkerSecret: TEST_OCR_SECRET,
    uploadDir,
    ...(fixtures
      ? {
          notesDir: fixtures.notesDir,
          initialHomeworkPath: fixtures.initialHomeworkPath,
          starterBankPath: fixtures.starterBankPath,
          textbooksPath: fixtures.textbooksPath,
        }
      : {}),
    isDev: options.isDev ?? false,
    ...options.appOptions,
  });
  const req = createRequester(app, options.requesterOptions);

  return {
    db,
    sql,
    app,
    uploadDir,
    fixtures,
    req,
    cleanup: async () => {
      await db.close();
      fixtures?.cleanup();
      removeTempDir(uploadDir);
    },
  };
}
