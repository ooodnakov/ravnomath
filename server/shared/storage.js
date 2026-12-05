import { createHmac, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { readFile, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

export function normalizeStorageKey(rawKey) {
  if (typeof rawKey !== 'string') throw new Error('Invalid storage key');
  const cleaned = rawKey.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('\0') || cleaned.split('/').some((seg) => !seg || seg === '.' || seg === '..')) {
    throw new Error('Unsafe storage key');
  }
  return cleaned;
}

function createSigner(signingSecret) {
  const secret = signingSecret || 'dev-media-signing-secret-change-in-production';

  function sign(attachmentId, exp) {
    return createHmac('sha256', secret).update(`${attachmentId}:${exp}`).digest('hex');
  }

  function signDownloadUrl(attachmentId, { expiresInSec = 900, basePath = '/api/media' } = {}) {
    const exp = Math.floor(Date.now() / 1000) + expiresInSec;
    const sig = sign(attachmentId, exp);
    return `${basePath}/${encodeURIComponent(attachmentId)}/file?exp=${exp}&sig=${sig}`;
  }

  function verifyDownloadSignature(attachmentId, expRaw, sigRaw) {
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

function createLocalStorage({ uploadDir, signingSecret }) {
  const rootDir = path.resolve(uploadDir || path.join(process.cwd(), '.dev/uploads'));
  const signer = createSigner(signingSecret);

  function resolvePath(key) {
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

    async put(key, data) {
      const { safeKey, full } = resolvePath(key);
      mkdirSync(path.dirname(full), { recursive: true });
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
      await writeFile(full, buf);
      return { key: safeKey, size: buf.length };
    },

    async get(key) {
      const { full } = resolvePath(key);
      if (!existsSync(full)) return null;
      const buf = await readFile(full);
      return { buffer: buf, size: buf.length };
    },

    async delete(key) {
      const { full } = resolvePath(key);
      if (!existsSync(full)) return false;
      await unlink(full);
      return true;
    },

    async exists(key) {
      const { full } = resolvePath(key);
      try {
        const s = await stat(full);
        return s.isFile();
      } catch {
        return false;
      }
    },

    async checkHealth() {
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
        return { ok: false, driver: 'local', error: error.message };
      }
    },
  };
}

function createS3Storage({ endpoint, bucket, accessKeyId, secretAccessKey, region = 'us-east-1', signingSecret }) {
  const signer = createSigner(signingSecret);
  const client = globalThis.Bun?.S3Client
    ? new globalThis.Bun.S3Client({
        endpoint,
        bucket,
        accessKeyId,
        secretAccessKey,
        region,
      })
    : null;

  function requireClient() {
    if (!client) {
      throw new Error('S3 storage adapter requires Bun runtime (Bun.S3Client)');
    }
    return client;
  }

  return {
    driver: 's3',
    bucket,
    endpoint,
    ...signer,

    async put(key, data, { contentType = 'application/octet-stream' } = {}) {
      const safeKey = normalizeStorageKey(key);
      const s3 = requireClient();
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
      await s3.file(safeKey).write(buf, { type: contentType });
      return { key: safeKey, size: buf.length };
    },

    async get(key) {
      const safeKey = normalizeStorageKey(key);
      const s3 = requireClient();
      const file = s3.file(safeKey);
      if (!(await file.exists())) return null;
      const arr = await file.arrayBuffer();
      const buffer = Buffer.from(arr);
      return { buffer, size: buffer.length };
    },

    async delete(key) {
      const safeKey = normalizeStorageKey(key);
      const s3 = requireClient();
      const file = s3.file(safeKey);
      if (!(await file.exists())) return false;
      await file.delete();
      return true;
    },

    async exists(key) {
      const safeKey = normalizeStorageKey(key);
      const s3 = requireClient();
      return s3.file(safeKey).exists();
    },

    async checkHealth() {
      if (!client) {
        return { ok: false, driver: 's3', error: 'Bun.S3Client unavailable in Node runtime' };
      }
      return { ok: true, driver: 's3', bucket };
    },
  };
}

export function createStorage(options = {}) {
  const endpoint = options.s3Endpoint ?? process.env.S3_ENDPOINT;
  const bucket = options.s3Bucket ?? process.env.S3_BUCKET;
  const accessKeyId = options.s3AccessKeyId ?? process.env.S3_ACCESS_KEY_ID;
  const secretAccessKey = options.s3SecretAccessKey ?? process.env.S3_SECRET_ACCESS_KEY;
  const signingSecret =
    options.signingSecret ??
    process.env.MEDIA_SIGNING_SECRET ??
    process.env.ADMIN_SECRET ??
    process.env.TUTOR_SECRET;

  if (endpoint && bucket && accessKeyId && secretAccessKey) {
    return createS3Storage({
      endpoint,
      bucket,
      accessKeyId,
      secretAccessKey,
      region: options.s3Region ?? process.env.S3_REGION ?? 'us-east-1',
      signingSecret,
    });
  }

  return createLocalStorage({
    uploadDir: options.uploadDir ?? process.env.UPLOAD_DIR,
    signingSecret,
  });
}
