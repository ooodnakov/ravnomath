import { PGlite } from '@electric-sql/pglite';
import { createPgliteSql } from '../../server/db.ts';
import { runMigrations } from '../../server/migrate.ts';

let snapshotPromise: Promise<File | Blob> | null = null;

async function getMigratedSnapshot(): Promise<File | Blob> {
  if (!snapshotPromise) {
    snapshotPromise = (async () => {
      const template = new PGlite();
      try {
        await runMigrations(createPgliteSql(template));
        return await template.dumpDataDir('none');
      } finally {
        await template.close();
      }
    })();
  }
  return snapshotPromise;
}

/**
 * Returns a fresh, isolated PGlite instance pre-loaded with all schema
 * migrations from a per-process snapshot.
 */
export async function createMigratedTestDb() {
  const snapshot = await getMigratedSnapshot();
  const db = new PGlite({ loadDataDir: snapshot });
  await db.waitReady;
  return { db, sql: createPgliteSql(db) };
}
