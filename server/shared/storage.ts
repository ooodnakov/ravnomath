import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { readFile, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  SignDownloadUrlOptions,
  StorageGetResult,
  StorageHealthResult,
  StorageProvider,
  StoragePutOptions,
  StoragePutResult,
} from '../types.ts';

export interface CreateStorageOptions {
  uploadDir?: string;
  isDev?: boolean;
  s3Endpoint?: string;
  s3Bucket?: string;
  s3AccessKeyId?: string;
  s3SecretAccessKey?: string;
  s3Region?: string;
  s3Prefix?: string;
  s3VirtualHostedStyle?: boolean;
  signingSecret?: string;
  requireSigningSecret?: boolean;
  forceFetchClient?: boolean;
}

export function normalizeStorageKey(rawKey: unknown): string {
  if (typeof rawKey !== 'string') throw new Error('Invalid storage key');
  const cleaned = rawKey.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('\0') || cleaned.split('/').some((seg) => !seg || seg === '.' || seg === '..')) {
    throw new Error('Unsafe storage key');
  }
  return cleaned;
}

function normalizePrefix(rawPrefix: unknown): string {
  if (typeof rawPrefix !== 'string' || !rawPrefix.trim()) return '';
  const cleaned = rawPrefix.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!cleaned) return '';
  return `${normalizeStorageKey(cleaned)}/`;
}

function resolveContentType(optionsOrType: StoragePutOptions | string | undefined): string {
  if (typeof optionsOrType === 'string' && optionsOrType.trim()) return optionsOrType.trim();
  if (optionsOrType && typeof optionsOrType === 'object' && typeof optionsOrType.contentType === 'string' && optionsOrType.contentType.trim()) {
    return optionsOrType.contentType.trim();
  }
  return 'application/octet-stream';
}

function toBuffer(data: Uint8Array | ArrayBuffer | string): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (typeof data === 'string') return Buffer.from(data);
  if (data instanceof Uint8Array) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  return Buffer.from(new Uint8Array(data));
}

function createSigner(
  signingSecret: string | undefined,
  { requireSigningSecret = false }: { requireSigningSecret?: boolean } = {},
) {
  const normalized = typeof signingSecret === 'string' ? signingSecret.trim() : '';
  if (!normalized && requireSigningSecret) {
    throw new Error('MEDIA_SIGNING_SECRET, ADMIN_SECRET, or TUTOR_SECRET must be set in production');
  }
  const secret = normalized || 'dev-media-signing-secret-change-in-production';

  function sign(attachmentId: string, exp: number): string {
    return createHmac('sha256', secret).update(`${attachmentId}:${exp}`).digest('hex');
  }

  function signDownloadUrl(
    attachmentId: string,
    { expiresInSec = 900, basePath = '/api/media' }: SignDownloadUrlOptions = {},
  ): string {
    const exp = Math.floor(Date.now() / 1000) + expiresInSec;
    const sig = sign(attachmentId, exp);
    return `${basePath}/${encodeURIComponent(attachmentId)}/file?exp=${exp}&sig=${sig}`;
  }

  function verifyDownloadSignature(attachmentId: string, expRaw: unknown, sigRaw: unknown): boolean {
    const exp = Number(expRaw);
    if (!Number.isSafeInteger(exp) || exp < Math.floor(Date.now() / 1000)) return false;
    if (typeof sigRaw !== 'string' || !/^[0-9a-f]{64}$/i.test(sigRaw)) return false;
    const expected = Buffer.from(sign(attachmentId, exp), 'hex');
    const actual = Buffer.from(sigRaw, 'hex');
    if (expected.length !== actual.length) return false;
    return timingSafeEqual(expected, actual);
  }

  return { signDownloadUrl, verifyDownloadSignature };
}

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function hmacBuf(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest();
}

function encodeS3UriSegment(segment: string): string {
  return encodeURIComponent(segment).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodeS3Path(rawPath: string): string {
  return rawPath
    .split('/')
    .map((seg) => encodeS3UriSegment(seg))
    .join('/');
}

interface SigV4ClientConfig {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  virtualHostedStyle?: boolean;
}

interface SigV4RequestOptions {
  body?: Uint8Array | ArrayBuffer | string | null;
  contentType?: string | null;
  query?: Record<string, string>;
  timeoutMs?: number;
}

/**
 * Minimal zero-dependency AWS Signature V4 client over `fetch` (path-style by
 * default for RustFS / MinIO / self-hosted S3) used when `Bun.S3Client` is
 * unavailable or explicitly bypassed in tests.
 */
function createSigV4FetchClient({
  endpoint,
  bucket,
  accessKeyId,
  secretAccessKey,
  region,
  virtualHostedStyle = false,
}: SigV4ClientConfig) {
  const baseUrl = new URL(endpoint.replace(/\/+$/, ''));

  function buildUrl(key: string, query: Record<string, string> = {}): URL {
    const url = new URL(baseUrl.toString());
    const basePath = url.pathname.replace(/\/+$/, '');
    const keyPart = key ? `/${encodeS3Path(key)}` : '';
    if (virtualHostedStyle) {
      url.hostname = `${bucket}.${url.hostname}`;
      url.pathname = `${basePath}${keyPart || '/'}`;
    } else {
      url.pathname = `${basePath}/${encodeS3UriSegment(bucket)}${keyPart}`;
    }
    const sortedKeys = Object.keys(query).sort();
    for (const qk of sortedKeys) {
      url.searchParams.append(qk, String(query[qk]));
    }
    return url;
  }

  async function request(
    method: string,
    key: string,
    { body = null, contentType = null, query = {}, timeoutMs = 15000 }: SigV4RequestOptions = {},
  ): Promise<Response> {
    const url = buildUrl(key, query);
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const payload = body ? toBuffer(body) : Buffer.alloc(0);
    const payloadHash = sha256Hex(payload);

    const headers: Record<string, string> = {
      host: url.host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
    };
    if (contentType) headers['content-type'] = contentType;

    const cmpAscii = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
    const canonicalQuery = [...url.searchParams.entries()]
      .sort(([aKey, aVal], [bKey, bVal]) => (aKey === bKey ? cmpAscii(aVal, bVal) : cmpAscii(aKey, bKey)))
      .map(([k, v]) => `${encodeS3UriSegment(k)}=${encodeS3UriSegment(v)}`)
      .join('&');

    const signedHeaderNames = Object.keys(headers).sort();
    const canonicalHeaders = signedHeaderNames.map((name) => `${name}:${headers[name].trim()}\n`).join('');
    const signedHeaders = signedHeaderNames.join(';');

    const canonicalRequest = [
      method,
      url.pathname,
      canonicalQuery,
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join('\n');

    const scope = `${dateStamp}/${region}/s3/aws4_request`;
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');

    const kDate = hmacBuf(`AWS4${secretAccessKey}`, dateStamp);
    const kRegion = hmacBuf(kDate, region);
    const kService = hmacBuf(kRegion, 's3');
    const kSigning = hmacBuf(kService, 'aws4_request');
    const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex');

    const fetchHeaders: Record<string, string> = {
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      Authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    };
    if (contentType) fetchHeaders['content-type'] = contentType;

    return fetch(url.toString(), {
      method,
      headers: fetchHeaders,
      body: body ? new Uint8Array(payload) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  }

  return { request };
}

function createLocalStorage({
  uploadDir,
  signingSecret,
  requireSigningSecret = false,
}: {
  uploadDir?: string;
  signingSecret?: string;
  requireSigningSecret?: boolean;
}): StorageProvider {
  const rootDir = path.resolve(uploadDir || path.join(process.cwd(), '.dev/uploads'));
  const signer = createSigner(signingSecret, { requireSigningSecret });

  function resolvePath(key: string): { safeKey: string; full: string } {
    const safeKey = normalizeStorageKey(key);
    const full = path.resolve(rootDir, safeKey);
    const rel = path.relative(rootDir, full);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error('Storage path traversal blocked');
    }
    return { safeKey, full };
  }

  return {
    driver: 'local',
    rootDir,
    ...signer,

    async put(key: string, data: Uint8Array | ArrayBuffer | string): Promise<StoragePutResult> {
      const { safeKey, full } = resolvePath(key);
      mkdirSync(path.dirname(full), { recursive: true });
      const buf = toBuffer(data);
      await writeFile(full, buf);
      return { key: safeKey, size: buf.length };
    },

    async get(key: string): Promise<StorageGetResult | null> {
      const { full } = resolvePath(key);
      if (!existsSync(full)) return null;
      const buf = await readFile(full);
      return { buffer: buf, size: buf.length };
    },

    async delete(key: string): Promise<boolean> {
      const { full } = resolvePath(key);
      if (!existsSync(full)) return false;
      await unlink(full);
      return true;
    },

    async exists(key: string): Promise<boolean> {
      const { full } = resolvePath(key);
      try {
        const s = await stat(full);
        return s.isFile();
      } catch {
        return false;
      }
    },

    async checkHealth(): Promise<StorageHealthResult> {
      try {
        mkdirSync(rootDir, { recursive: true });
        const probe = path.join(rootDir, `.health-${process.pid}-${Date.now()}`);
        await writeFile(probe, 'ok');
        try {
          unlinkSync(probe);
        } catch {
          // ignore probe cleanup error
        }
        return { ok: true, driver: 'local' };
      } catch (error) {
        return {
          ok: false,
          driver: 'local',
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  };
}

interface CreateS3StorageConfig {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  region?: string;
  prefix?: string;
  virtualHostedStyle?: boolean;
  signingSecret?: string;
  requireSigningSecret?: boolean;
  forceFetchClient?: boolean;
}

function createS3Storage({
  endpoint,
  bucket,
  accessKeyId,
  secretAccessKey,
  region = 'us-east-1',
  prefix = '',
  virtualHostedStyle = false,
  signingSecret,
  requireSigningSecret = false,
  forceFetchClient = false,
}: CreateS3StorageConfig): StorageProvider {
  const cleanEndpoint = String(endpoint).replace(/\/+$/, '');
  const cleanPrefix = normalizePrefix(prefix);
  const signer = createSigner(signingSecret, { requireSigningSecret });

  const bunClient =
    !forceFetchClient && typeof globalThis.Bun?.S3Client === 'function'
      ? new globalThis.Bun.S3Client({
          endpoint: cleanEndpoint,
          bucket,
          accessKeyId,
          secretAccessKey,
          region,
          virtualHostedStyle,
        })
      : null;

  const fetchClient = createSigV4FetchClient({
    endpoint: cleanEndpoint,
    bucket,
    accessKeyId,
    secretAccessKey,
    region,
    virtualHostedStyle,
  });

  function fullKey(rawKey: string): { safeKey: string; remoteKey: string } {
    const safeKey = normalizeStorageKey(rawKey);
    return { safeKey, remoteKey: `${cleanPrefix}${safeKey}` };
  }

  return {
    driver: 's3',
    engine: bunClient ? 'bun-s3' : 'sigv4-fetch',
    bucket,
    endpoint: cleanEndpoint,
    prefix: cleanPrefix,
    ...signer,

    async put(
      key: string,
      data: Uint8Array | ArrayBuffer | string,
      optionsOrType: StoragePutOptions | string = {},
    ): Promise<StoragePutResult> {
      const { safeKey, remoteKey } = fullKey(key);
      const contentType = resolveContentType(optionsOrType);
      const buf = toBuffer(data);

      if (bunClient) {
        await bunClient.file(remoteKey).write(buf, { type: contentType });
        return { key: safeKey, size: buf.length };
      }

      const res = await fetchClient.request('PUT', remoteKey, { body: buf, contentType });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`S3 PUT failed (${res.status}): ${text.slice(0, 200)}`);
      }
      return { key: safeKey, size: buf.length };
    },

    async get(key: string): Promise<StorageGetResult | null> {
      const { remoteKey } = fullKey(key);

      if (bunClient) {
        const file = bunClient.file(remoteKey);
        if (!(await file.exists())) return null;
        const arr = await file.arrayBuffer();
        const buffer = Buffer.from(arr);
        return { buffer, size: buffer.length };
      }

      const res = await fetchClient.request('GET', remoteKey);
      if (res.status === 404) return null;
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`S3 GET failed (${res.status}): ${text.slice(0, 200)}`);
      }
      const buffer = Buffer.from(await res.arrayBuffer());
      return { buffer, size: buffer.length };
    },

    async delete(key: string): Promise<boolean> {
      const { remoteKey } = fullKey(key);

      if (bunClient) {
        const file = bunClient.file(remoteKey);
        if (!(await file.exists())) return false;
        await file.delete();
        return true;
      }

      const existed = await this.exists(key);
      if (!existed) return false;
      const res = await fetchClient.request('DELETE', remoteKey);
      if (res.status === 404) return false;
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`S3 DELETE failed (${res.status}): ${text.slice(0, 200)}`);
      }
      return true;
    },

    async exists(key: string): Promise<boolean> {
      const { remoteKey } = fullKey(key);

      if (bunClient) {
        return bunClient.file(remoteKey).exists();
      }

      const res = await fetchClient.request('HEAD', remoteKey);
      if (res.status === 404) return false;
      if (!res.ok) {
        throw new Error(`S3 HEAD failed (${res.status})`);
      }
      return true;
    },

    async checkHealth(): Promise<StorageHealthResult> {
      try {
        if (bunClient && typeof bunClient.list === 'function') {
          const listPromise = bunClient.list({ maxKeys: 1, prefix: cleanPrefix || undefined });
          listPromise.catch(() => {});
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              listPromise,
              new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error('S3 health check timeout (3000ms)')), 3000);
              }),
            ]);
          } finally {
            clearTimeout(timer);
          }
          return { ok: true, driver: 's3', engine: 'bun-s3', bucket, endpoint: cleanEndpoint };
        }
        const query: Record<string, string> = { 'list-type': '2', 'max-keys': '1' };
        if (cleanPrefix) query.prefix = cleanPrefix;
        const res = await fetchClient.request('GET', '', { query, timeoutMs: 3000 });
        if (!res.ok) {
          return {
            ok: false,
            driver: 's3',
            engine: 'sigv4-fetch',
            bucket,
            endpoint: cleanEndpoint,
            error: `HTTP ${res.status}`,
          };
        }
        return { ok: true, driver: 's3', engine: 'sigv4-fetch', bucket, endpoint: cleanEndpoint };
      } catch (error) {
        return {
          ok: false,
          driver: 's3',
          engine: bunClient ? 'bun-s3' : 'sigv4-fetch',
          bucket,
          endpoint: cleanEndpoint,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  };
}

export function createStorage(options: CreateStorageOptions = {}): StorageProvider {
  const endpoint = options.s3Endpoint ?? process.env.S3_ENDPOINT;
  const bucket = options.s3Bucket ?? process.env.S3_BUCKET;
  const accessKeyId = options.s3AccessKeyId ?? process.env.S3_ACCESS_KEY_ID;
  const secretAccessKey = options.s3SecretAccessKey ?? process.env.S3_SECRET_ACCESS_KEY;
  const prefix = options.s3Prefix ?? process.env.S3_PREFIX ?? '';
  const virtualHostedStyle =
    options.s3VirtualHostedStyle ?? process.env.S3_VIRTUAL_HOSTED_STYLE === 'true';
  const signingSecret =
    options.signingSecret ??
    process.env.MEDIA_SIGNING_SECRET ??
    process.env.ADMIN_SECRET ??
    process.env.TUTOR_SECRET;
  const requireSigningSecret =
    options.requireSigningSecret ?? (options.isDev !== true && process.env.NODE_ENV === 'production');

  if (endpoint && bucket && accessKeyId && secretAccessKey) {
    return createS3Storage({
      endpoint,
      bucket,
      accessKeyId,
      secretAccessKey,
      region: options.s3Region ?? process.env.S3_REGION ?? 'us-east-1',
      prefix,
      virtualHostedStyle,
      signingSecret,
      requireSigningSecret,
      forceFetchClient: Boolean(options.forceFetchClient),
    });
  }

  return createLocalStorage({
    uploadDir: options.uploadDir ?? process.env.UPLOAD_DIR,
    signingSecret,
    requireSigningSecret,
  });
}
