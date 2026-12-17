import path from 'node:path';
import type { Context } from 'hono';
import type { SqlClient, StorageProvider } from '../types.ts';

/**
 * Shared HTTP, transaction, validation, and storage-cleanup utilities for server modules.
 */

export type SelfCheckValue = 'alone' | 'hint' | 'stuck';

export type RequestLike =
  | Request
  | {
      req: {
        url: string;
        header(name: string): string | undefined;
      };
    };

export interface ResolveRequestOriginOptions {
  /** Explicit configured app URL. Pass `undefined` to fall back to `process.env.APP_URL` when `useEnvFallback` is true. */
  appUrl?: string;
  /** When true, ignores `appUrl` and resolves from forwarded/request headers (used in dev mode). */
  isDev?: boolean;
  /** When true and `appUrl` is `undefined`, falls back to `process.env.APP_URL`. */
  useEnvFallback?: boolean;
  /** Fallback origin if URL parsing fails or `requireLocalHostWhenNoAppUrl` rejects a non-local host. */
  fallbackOrigin?: string;
  /** When true and `!isDev` with no configured `appUrl`, only localhost forwarded hosts are accepted. */
  requireLocalHostWhenNoAppUrl?: boolean;
}

export interface OptionalDateResult {
  ok: boolean;
  value: string | null;
}

export interface UploadedFileLike {
  name?: string;
  size?: number;
  stream?: () => ReadableStream<Uint8Array>;
  arrayBuffer: () => Promise<ArrayBuffer>;
}

function getRequestHeader(reqOrCtx: RequestLike, name: string): string {
  if ('headers' in reqOrCtx) {
    return reqOrCtx.headers.get(name) || '';
  }
  return reqOrCtx.req.header(name) || '';
}

function getRequestUrl(reqOrCtx: RequestLike): string {
  return 'headers' in reqOrCtx ? reqOrCtx.url : reqOrCtx.req.url;
}

function isLocalHostHeader(hostHeader: unknown): boolean {
  return /^(localhost|127\.0\.0\.1|\[::1\]|::1)(?::\d+)?$/i.test(String(hostHeader || '').trim());
}

/**
 * Resolves the public origin for a Hono context or Fetch `Request`, honoring
 * configured `appUrl`, proxy forwarding headers (`x-forwarded-proto`/`x-forwarded-host`),
 * and optional localhost/fallback constraints.
 */
export function resolveRequestOrigin(
  reqOrCtx: RequestLike,
  options: ResolveRequestOriginOptions = {},
): string {
  const {
    appUrl,
    isDev = false,
    useEnvFallback = false,
    fallbackOrigin,
    requireLocalHostWhenNoAppUrl = false,
  } = options;

  const rawAppUrl = appUrl !== undefined ? appUrl : useEnvFallback ? process.env.APP_URL : '';
  const cleanAppUrl = String(rawAppUrl || '').trim().replace(/\/+$/, '');

  const forwardedProto = getRequestHeader(reqOrCtx, 'x-forwarded-proto').split(',')[0].trim();
  const forwardedHost = (
    getRequestHeader(reqOrCtx, 'x-forwarded-host') ||
    getRequestHeader(reqOrCtx, 'host')
  )
    .split(',')[0]
    .trim();

  if (!isDev) {
    if (cleanAppUrl) {
      return cleanAppUrl;
    }
    if (requireLocalHostWhenNoAppUrl && (!forwardedHost || !isLocalHostHeader(forwardedHost))) {
      return (fallbackOrigin || 'http://localhost:8095').replace(/\/+$/, '');
    }
  }

  const url = getRequestUrl(reqOrCtx);
  if (forwardedHost) {
    const proto = forwardedProto || (url.startsWith('https://') ? 'https' : 'http');
    return `${proto}://${forwardedHost}`.replace(/\/+$/, '');
  }

  try {
    return (fallbackOrigin ? new URL(url, fallbackOrigin) : new URL(url)).origin;
  } catch {
    if (fallbackOrigin) return fallbackOrigin.replace(/\/+$/, '');
    throw new TypeError(`Invalid request URL: ${url}`);
  }
}

/**
 * Extracts a `Bearer <token>` credential from a header string, Fetch `Request`, or Hono context.
 */
export function extractBearerToken(headerOrReq: string | null | undefined | RequestLike): string {
  let header = '';
  if (typeof headerOrReq === 'string') {
    header = headerOrReq;
  } else if (headerOrReq && typeof headerOrReq === 'object') {
    header = getRequestHeader(headerOrReq, 'authorization');
  }
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : '';
}

/**
 * Returns whether the incoming request should be treated as HTTPS (for `Secure` cookies).
 */
export function isSecureRequest(reqOrCtx: RequestLike, isDev: boolean): boolean {
  if (isDev) return false;
  const proto = getRequestHeader(reqOrCtx, 'x-forwarded-proto');
  if (proto) return proto.split(',')[0].trim() === 'https';
  if (getRequestUrl(reqOrCtx).startsWith('https://')) return true;
  return process.env.NODE_ENV === 'production';
}

/**
 * Parses an optional ISO date/timestamp input into a normalized ISO-8601 string or `null`.
 */
export function parseOptionalIsoDate(value: unknown): OptionalDateResult {
  if (value === undefined || value === null || value === '') return { ok: true, value: null };
  if (typeof value !== 'string' && typeof value !== 'number' && !(value instanceof Date)) {
    return { ok: false, value: null };
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return { ok: false, value: null };
  return { ok: true, value: date.toISOString() };
}

export function isUploadedFile(value: unknown): value is UploadedFileLike {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    typeof (value as UploadedFileLike).arrayBuffer === 'function'
  );
}

/**
 * Reads an uploaded file into a Buffer while enforcing an upper byte limit.
 */
export async function readFileBounded(
  file: UploadedFileLike,
  maxBytes: number,
): Promise<{ tooLarge: true; buffer?: undefined } | { tooLarge?: undefined; buffer: Buffer }> {
  if (typeof file.stream === 'function') {
    const reader = file.stream().getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { tooLarge: true };
      }
      chunks.push(Buffer.from(value));
    }
    return { buffer: Buffer.concat(chunks) };
  }
  const buffer = Buffer.from(await file.arrayBuffer());
  if (buffer.length > maxBytes) return { tooLarge: true };
  return { buffer };
}

/**
 * Strips path segments and unsafe filesystem/header characters from an uploaded filename.
 */
export function sanitizeUploadFilename(
  rawName: unknown,
  ext: string,
  fallbackStem = 'attachment',
): string {
  const base =
    typeof rawName === 'string'
      ? path
          .basename(rawName)
          .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, '')
          .trim()
      : '';
  if (!base) return `${fallbackStem}.${ext}`;
  return base.slice(0, 200);
}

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
