import type { Context } from 'hono';
import type { SqlClient, StorageProvider } from '../types.ts';

/**
 * Shared HTTP, transaction, validation, and storage-cleanup utilities for server modules.
 */

export type SelfCheckValue = 'alone' | 'hint' | 'stuck';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function readJsonBody<T extends Record<string, any> = Record<string, any>>(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  c: Context<any>,
): Promise<T | null> {
  try {
    const body: unknown = await c.req.json();
    return body && typeof body === 'object' && !Array.isArray(body) ? (body as T) : ({} as T);
  } catch {
    return null;
  }
}

export function sanitizeIds(value: unknown, ids: ReadonlySet<string>): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((id): id is string => typeof id === 'string' && ids.has(id)))];
}

export function sanitizeSelfChecks(
  value: unknown,
  ids: ReadonlySet<string>,
): Record<string, SelfCheckValue> {
  const clean: Record<string, SelfCheckValue> = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return clean;
  for (const [id, check] of Object.entries(value)) {
    if (ids.has(id) && (check === 'alone' || check === 'hint' || check === 'stuck')) {
      clean[id] = check;
    }
  }
  return clean;
}

/**
 * Runs `fn(txSql)` inside a database transaction if `sql.transaction` is available
 * (top-level pool/PGlite sql), or reuses the current `txSql` if already inside a transaction.
 */
export async function runInTx<T>(
  sql: SqlClient,
  fn: (txSql: SqlClient) => Promise<T>,
): Promise<T> {
  if (typeof sql.transaction === 'function') {
    return sql.transaction(fn);
  }
  return fn(sql);
}

/**
 * Best-effort deletes unique `storage_key` entries from storage without throwing.
 */
export async function deleteStorageKeys(
  storage: Pick<StorageProvider, 'delete'> | null | undefined,
  rows: ReadonlyArray<string | { storage_key?: string | null } | null | undefined> | null | undefined,
): Promise<number> {
  if (!storage || typeof storage.delete !== 'function' || !Array.isArray(rows) || rows.length === 0) {
    return 0;
  }
  const seen = new Set<string>();
  let deleted = 0;
  for (const row of rows) {
    const key = typeof row === 'string' ? row : row?.storage_key;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    try {
      await storage.delete(key);
      deleted += 1;
    } catch {
      // best-effort storage cleanup must not fail primary request
    }
  }
  return deleted;
}
