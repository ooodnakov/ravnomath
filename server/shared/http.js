/**
 * Shared HTTP, transaction, validation, and storage-cleanup utilities for server modules.
 */

export async function readJsonBody(c) {
  try {
    const body = await c.req.json();
    return body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  } catch {
    return null;
  }
}

export function sanitizeIds(value, ids) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((id) => typeof id === 'string' && ids.has(id)))];
}

export function sanitizeSelfChecks(value, ids) {
  const clean = {};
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
export async function runInTx(sql, fn) {
  if (typeof sql.transaction === 'function') {
    return sql.transaction(fn);
  }
  return fn(sql);
}

/**
 * Best-effort deletes unique `storage_key` entries from storage without throwing.
 */
export async function deleteStorageKeys(storage, rows) {
  if (!storage || typeof storage.delete !== 'function' || !Array.isArray(rows) || rows.length === 0) {
    return 0;
  }
  const seen = new Set();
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
