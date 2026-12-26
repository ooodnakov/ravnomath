#!/usr/bin/env bun
import { randomUUID } from 'node:crypto';
import { redactSecrets, displayEndpoint } from './smoke-output.ts';
import path from 'node:path';
import { createStorage } from '../server/shared/storage.ts';
import type { CreateStorageOptions } from '../server/shared/storage.ts';
import { loadEnv, type EnvRecord } from './lessons/env.ts';

export interface S3SmokeCliArgs {
  write: boolean;
  help: boolean;
}

export interface RunS3SmokeOptions {
  env?: EnvRecord;
  write?: boolean;
  forceFetchClient?: boolean;
  log?: (line: string) => void;
}

export interface S3SmokeResult {
  driver: string;
  engine?: string;
  healthOk: boolean;
  wrote: boolean;
}

export const S3_SMOKE_USAGE = `Использование: bun scripts/s3-smoke.ts [опции]

По умолчанию выполняется только немутирующая (для S3) проверка конфигурации и checkHealth.
Для локального хранилища checkHealth создаёт и сразу удаляет служебный пробный файл.

Опции:
  --write   Разрешить одноразовый цикл put -> exists -> get -> delete в ключе _smoke/<uuid>.txt
  -h, --help  Показать эту справку

Переменные окружения: S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY,
S3_REGION, S3_PREFIX, S3_VIRTUAL_HOSTED_STYLE, UPLOAD_DIR (локальный fallback).
`;

function displayLocalDir(rootDir: string): string {
  const relative = path.relative(process.cwd(), rootDir);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return '(вне текущей папки)';
  return relative;
}

function envSecrets(env: EnvRecord): string[] {
  return [
    env.S3_SECRET_ACCESS_KEY,
    env.S3_ACCESS_KEY_ID,
    env.MEDIA_SIGNING_SECRET,
    env.ADMIN_SECRET,
    env.TUTOR_SECRET,
  ].filter((value): value is string => typeof value === 'string' && value.length > 0);
}

export function parseS3SmokeArgs(argv: readonly string[]): S3SmokeCliArgs {
  const args: S3SmokeCliArgs = { write: false, help: false };
  for (const token of argv) {
    if (token === '--write') {
      args.write = true;
    } else if (token === '--help' || token === '-h') {
      args.help = true;
    } else {
      throw new Error(`Неизвестный аргумент: ${token}`);
    }
  }
  return args;
}

function storageOptionsFromEnv(env: EnvRecord, forceFetchClient?: boolean): CreateStorageOptions {
  return {
    uploadDir: env.UPLOAD_DIR || undefined,
    s3Endpoint: env.S3_ENDPOINT || undefined,
    s3Bucket: env.S3_BUCKET || undefined,
    s3AccessKeyId: env.S3_ACCESS_KEY_ID || undefined,
    s3SecretAccessKey: env.S3_SECRET_ACCESS_KEY || undefined,
    s3Region: env.S3_REGION || undefined,
    s3Prefix: env.S3_PREFIX ?? '',
    s3VirtualHostedStyle: env.S3_VIRTUAL_HOSTED_STYLE === 'true',
    signingSecret: env.MEDIA_SIGNING_SECRET || env.ADMIN_SECRET || env.TUTOR_SECRET || undefined,
    requireSigningSecret: env.NODE_ENV === 'production',
    forceFetchClient: Boolean(forceFetchClient),
  };
}

export async function runS3Smoke(options: RunS3SmokeOptions = {}): Promise<S3SmokeResult> {
  const env = options.env ?? loadEnv();
  const rawLog = options.log ?? ((line: string) => console.log(line));
  const log = (line: string) => rawLog(redactSecrets(line, envSecrets(env)));

  const storage = createStorage(storageOptionsFromEnv(env, options.forceFetchClient));
  log(`Storage driver: ${storage.driver}${storage.engine ? ` (${storage.engine})` : ''}`);
  if (storage.driver === 's3') {
    log(
      `Endpoint: ${displayEndpoint(storage.endpoint ?? '')}, bucket: ${storage.bucket ?? ''}${
        storage.prefix ? `, prefix: ${storage.prefix}` : ''
      }`,
    );
  } else {
    log(`Local directory: ${displayLocalDir(storage.rootDir ?? '')}`);
  }

  const health = await storage.checkHealth();
  log(`Health: ${health.ok ? 'ok' : 'error'}${health.error ? ` (${health.error})` : ''}`);
  if (!health.ok) {
    throw new Error('Storage health check failed.');
  }

  if (!options.write) {
    log('Read-only проверка завершена.');
    return { driver: storage.driver, engine: storage.engine, healthOk: true, wrote: false };
  }

  const key = `_smoke/${randomUUID()}.txt`;
  const payload = Buffer.from(`anymath-s3-smoke-${Date.now()}`, 'utf8');
  let pendingKey: string | null = key;
  let primaryError: unknown = null;
  let cleanupError: Error | null = null;

  try {
    const putResult = await storage.put(key, payload, { contentType: 'text/plain; charset=utf-8' });
    if (putResult.key !== key || putResult.size !== payload.length) {
      throw new Error('put() вернул неожиданные key или size');
    }

    const existsBefore = await storage.exists(key);
    if (!existsBefore) throw new Error('exists() returned false after put()');

    const loaded = await storage.get(key);
    if (!loaded || !loaded.buffer.equals(payload)) {
      throw new Error('get() payload mismatch after put()');
    }

    const deleted = await storage.delete(key);
    if (!deleted) throw new Error('delete() returned false');

    const existsAfter = await storage.exists(key);
    if (existsAfter) throw new Error('exists() still true after delete()');

    pendingKey = null;
    log(`Smoke check passed (put -> exists -> get -> delete on ${key}).`);
  } catch (error) {
    primaryError = error;
  } finally {
    if (pendingKey) {
      try {
        await storage.delete(pendingKey);
        log(`Cleanup: попытка удалить ${pendingKey} после ошибки.`);
      } catch (error) {
        cleanupError = error instanceof Error ? error : new Error(String(error));
      }
    }
  }

  if (cleanupError && !primaryError) {
    primaryError = new Error(`Не удалось очистить ${pendingKey ?? key}: ${cleanupError.message}`);
  }
  if (cleanupError && primaryError && primaryError !== cleanupError) {
    try {
      log(`Cleanup error: ${cleanupError.message}`);
    } catch {
      // исходная ошибка важнее сбоя журналирования
    }
  }
  if (primaryError) throw primaryError;
  return { driver: storage.driver, engine: storage.engine, healthOk: true, wrote: true };
}

async function main(): Promise<void> {
  const env = loadEnv();
  const secrets = envSecrets(env);
  try {
    const args = parseS3SmokeArgs(process.argv.slice(2));
    if (args.help) {
      console.log(S3_SMOKE_USAGE);
      return;
    }
    await runS3Smoke({
      env,
      write: args.write,
      log: (line) => console.log(redactSecrets(line, secrets)),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(redactSecrets(`Storage smoke failed: ${message}`, secrets));
    process.exitCode = 1;
  }
}

if (import.meta.main) {
  await main();
}
