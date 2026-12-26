import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  ConfigValidationError,
  readConfig,
  type ConfigMode,
  type EnvRecord,
} from '../server/shared/config.ts';
import { loadEnv, loadLessonEnv } from '../scripts/lessons/env.ts';

function captureConfigError(env: EnvRecord, mode: ConfigMode): ConfigValidationError {
  try {
    readConfig(env, mode);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigValidationError);
    return error as ConfigValidationError;
  }
  throw new Error(`Expected readConfig to throw for mode ${mode}`);
}

describe('readConfig defaults and normalization', () => {
  test('returns complete string-valued config with safe defaults in both modes', () => {
    const dev = readConfig({}, 'dev');
    const production = readConfig({}, 'production');

    for (const config of [dev, production]) {
      expect(typeof config.PORT).toBe('string');
      expect(config.PORT).toBe('8095');
      expect(config.HOST).toBe('0.0.0.0');
      expect(config.STATIC_DIR).toBe('dist');
      expect(config.LOG_LEVEL).toBe('info');
      expect(config.PG_HOST).toBe('postgres');
      expect(config.PG_POOL_MAX).toBe('10');
      expect(config.SMTP_PORT).toBe('465');
      expect(config.TELEGRAM_BOT_MODE).toBe('polling');
      expect(config.TELEGRAM_CHAT_NOTIFY_DELAY_SEC).toBe('25');
      expect(config.PUBLIC_SIGNUP_ENABLED).toBe('true');
      expect(config.S3_REGION).toBe('us-east-1');
      expect(config.S3_VIRTUAL_HOSTED_STYLE).toBe('false');
      expect(config.ANYMATH_DEV_DIR).toBe('.dev');
      expect(config.DEV_EXTERNAL_DELIVERY).toBe('false');
      expect(config.CONTENT_DIR).toBe('content');
      expect(config.VAPID_PUBLIC_KEY).toBe('');
      expect(config.VAPID_PRIVATE_KEY).toBe('');
      expect(config.VAPID_SUBJECT).toBe('');
      expect(config.ADMIN_SECRET).toBe('');
      expect(config.S3_ENDPOINT).toBe('');
      expect(config.TELEGRAM_AI_BASE_URL).toBe('');
      expect(config.OPENROUTER_API_KEY).toBe('');
      expect(config.ANYMATH_PYTHON).toBe('');
    }

    expect(dev.NODE_ENV).toBe('development');
    expect(dev.UPLOAD_DIR).toBe('.dev/uploads');
    expect(production.NODE_ENV).toBe('production');
    expect(production.UPLOAD_DIR).toBe('');
  });

  test('accepts a minimal production environment without optional integrations', () => {
    expect(() => readConfig({}, 'production')).not.toThrow();
    expect(() =>
      readConfig(
        {
          SUPPORT_EMAIL: 'support@example.com',
          SMTP_FROM: 'Математика <noreply@example.com>',
          MAIL_PASSWORD: 'not-used-without-smtp-host',
        },
        'production',
      ),
    ).not.toThrow();
  });

  test('trims values, validates scalars, canonicalizes booleans and keeps extra keys', () => {
    const config = readConfig(
      {
        PORT: ' 3000 ',
        HOST: ' 127.0.0.1 ',
        SMTP_PORT: '2525',
        PG_POOL_MAX: '25',
        TELEGRAM_CHAT_NOTIFY_DELAY_SEC: '5.5',
        TELEGRAM_BOT_MODE: 'WEBHOOK',
        PUBLIC_SIGNUP_ENABLED: 'OFF',
        S3_VIRTUAL_HOSTED_STYLE: 'on',
        DEV_EXTERNAL_DELIVERY: 'yes',
        ANYMATH_DEV_DIR: ' .dev-alt ',
        LOG_LEVEL: 'DEBUG',
        APP_URL: 'https://app.example.com',
        VAPID_PUBLIC_KEY: 'public',
        VAPID_PRIVATE_KEY: 'private',
        VAPID_SUBJECT: 'mailto:support@example.com',
        TELEGRAM_AI_BASE_URL: 'http://127.0.0.1:8080/v1',
        TELEGRAM_AI_MODEL: 'local-model',
        S3_ENDPOINT: 'http://s3:9000',
        S3_BUCKET: 'anymath',
        S3_ACCESS_KEY_ID: 'key',
        S3_SECRET_ACCESS_KEY: 'secret',
        SMTP_HOST: 'smtp.example.com',
        SMTP_USER: 'noreply@example.com',
        SMTP_PASS: 'smtp-pass',
        TELEGRAM_LOGIN_CLIENT_ID: 'client',
        TELEGRAM_LOGIN_CLIENT_SECRET: 'client-secret',
        ADMIN_SECRET: 'a'.repeat(32),
        CUSTOM_CLI_FLAG: ' kept value ',
        EMPTY_EXTRA: '',
      },
      'dev',
    );

    expect(config.PORT).toBe('3000');
    expect(config.HOST).toBe('127.0.0.1');
    expect(config.SMTP_PORT).toBe('2525');
    expect(config.PG_POOL_MAX).toBe('25');
    expect(config.TELEGRAM_CHAT_NOTIFY_DELAY_SEC).toBe('5.5');
    expect(config.TELEGRAM_BOT_MODE).toBe('webhook');
    expect(config.PUBLIC_SIGNUP_ENABLED).toBe('false');
    expect(config.S3_VIRTUAL_HOSTED_STYLE).toBe('true');
    expect(config.DEV_EXTERNAL_DELIVERY).toBe('true');
    expect(config.ANYMATH_DEV_DIR).toBe('.dev-alt');
    expect(config.LOG_LEVEL).toBe('debug');
    expect(config.CUSTOM_CLI_FLAG).toBe('kept value');
    expect(config.EMPTY_EXTRA).toBe('');
  });

  test('empty known values fall back to defaults and NODE_ENV=test keeps delay at 0', () => {
    const config = readConfig(
      {
        PORT: '',
        SMTP_PORT: '',
        PG_POOL_MAX: '',
        PUBLIC_SIGNUP_ENABLED: '',
        TELEGRAM_BOT_MODE: '',
        NODE_ENV: 'test',
      },
      'production',
    );
    expect(config.PORT).toBe('8095');
    expect(config.SMTP_PORT).toBe('465');
    expect(config.PG_POOL_MAX).toBe('10');
    expect(config.PUBLIC_SIGNUP_ENABLED).toBe('true');
    expect(config.TELEGRAM_BOT_MODE).toBe('polling');
    expect(config.NODE_ENV).toBe('test');
    expect(config.TELEGRAM_CHAT_NOTIFY_DELAY_SEC).toBe('0');
  });
});

describe('readConfig validation', () => {
  test('rejects invalid ports, pool sizes and notification delays without echoing raw input', () => {
    const cases: Array<[string, string]> = [
      ['PORT', '0'],
      ['PORT', '65536'],
      ['PORT', 'not-a-port'],
      ['PORT', '80.5'],
      ['SMTP_PORT', '-1'],
      ['SMTP_PORT', '70000'],
      ['SMTP_PORT', 'smtp-port-value'],
      ['PG_POOL_MAX', '0'],
      ['PG_POOL_MAX', 'abc'],
      ['PG_POOL_MAX', '1.5'],
      ['PG_POOL_MAX', '10001'],
      ['TELEGRAM_CHAT_NOTIFY_DELAY_SEC', '-5'],
      ['TELEGRAM_CHAT_NOTIFY_DELAY_SEC', 'later'],
      ['TELEGRAM_CHAT_NOTIFY_DELAY_SEC', 'Infinity'],
    ];

    for (const [key, value] of cases) {
      const error = captureConfigError({ [key]: value }, 'production');
      expect(error.name).toBe('ConfigValidationError');
      expect(error.message).toContain(key);
      expect(error.issues.some((issue) => issue.startsWith(key))).toBe(true);
      if (value.length > 1) {
        expect(error.message).not.toContain(value);
      }
    }

    const shortSecret = captureConfigError({ ADMIN_SECRET: 'short-secret-value' }, 'production');
    expect(shortSecret.message).toContain('ADMIN_SECRET');
    expect(shortSecret.message).not.toContain('short-secret-value');
  });

  test('validates enums, booleans, URLs, VAPID subject and secret lengths', () => {
    expect(captureConfigError({ TELEGRAM_BOT_MODE: 'long-polling' }, 'dev').message).toContain(
      'TELEGRAM_BOT_MODE',
    );
    expect(captureConfigError({ LOG_LEVEL: 'verbose' }, 'dev').message).toContain('LOG_LEVEL');
    expect(captureConfigError({ NODE_ENV: 'staging' }, 'dev').message).toContain('NODE_ENV');
    expect(captureConfigError({ PUBLIC_SIGNUP_ENABLED: 'maybe' }, 'dev').message).toContain(
      'PUBLIC_SIGNUP_ENABLED',
    );
    expect(captureConfigError({ S3_VIRTUAL_HOSTED_STYLE: 'enabled' }, 'dev').message).toContain(
      'S3_VIRTUAL_HOSTED_STYLE',
    );
    expect(captureConfigError({ DEV_EXTERNAL_DELIVERY: '2' }, 'dev').message).toContain(
      'DEV_EXTERNAL_DELIVERY',
    );
    expect(captureConfigError({ APP_URL: 'not a url' }, 'production').message).toContain('APP_URL');
    expect(captureConfigError({ APP_URL: 'ftp://example.com' }, 'production').message).toContain(
      'APP_URL',
    );
    expect(captureConfigError({ LANDING_URL: '/relative' }, 'production').message).toContain(
      'LANDING_URL',
    );
    expect(captureConfigError({ S3_ENDPOINT: 's3:9000' }, 'production').message).toContain(
      'S3_ENDPOINT',
    );
    expect(
      captureConfigError({ TELEGRAM_AI_BASE_URL: '://bad' }, 'production').message,
    ).toContain('TELEGRAM_AI_BASE_URL');
    expect(
      captureConfigError({ VAPID_SUBJECT: 'not-a-subject' }, 'production').message,
    ).toContain('VAPID_SUBJECT');
    expect(captureConfigError({ ANYMATH_DEV_DIR: 'bad\ndir' }, 'dev').message).toContain(
      'ANYMATH_DEV_DIR',
    );

    for (const key of ['ADMIN_SECRET', 'TUTOR_SECRET', 'MEDIA_SIGNING_SECRET', 'OCR_WORKER_SECRET']) {
      const error = captureConfigError({ [key]: 'x'.repeat(31) }, 'production');
      expect(error.message).toContain(key);
      expect(error.message).toContain('at least 32');
      expect(() => readConfig({ [key]: 'x'.repeat(32) }, 'production')).not.toThrow();
    }
  });

  test('accepts fully configured optional integrations', () => {
    const config = readConfig(
      {
        ADMIN_SECRET: 'a'.repeat(32),
        TUTOR_SECRET: 't'.repeat(32),
        MEDIA_SIGNING_SECRET: 'm'.repeat(32),
        OCR_WORKER_SECRET: 'o'.repeat(32),
        SMTP_HOST: 'smtp.example.com',
        SMTP_PORT: '465',
        SMTP_USER: 'noreply@example.com',
        MAIL_PASSWORD: 'mail-password',
        S3_ENDPOINT: 'http://s3:9000',
        S3_BUCKET: 'anymath',
        S3_ACCESS_KEY_ID: 'key',
        S3_SECRET_ACCESS_KEY: 'secret',
        VAPID_PUBLIC_KEY: 'public',
        VAPID_PRIVATE_KEY: 'private',
        VAPID_SUBJECT: 'https://example.com',
        TELEGRAM_LOGIN_CLIENT_ID: 'client-id',
        TELEGRAM_LOGIN_CLIENT_SECRET: 'client-secret',
        TELEGRAM_AI_BASE_URL: 'https://ai.example.com/v1',
        TELEGRAM_AI_MODEL: 'model',
      },
      'production',
    );

    expect(config.S3_ENDPOINT).toBe('http://s3:9000');
    expect(config.S3_REGION).toBe('us-east-1');
    expect(config.VAPID_PUBLIC_KEY).toBe('public');
    expect(config.SMTP_HOST).toBe('smtp.example.com');
  });

  test('rejects partially configured or conflicting optional integrations', () => {
    const partialCases: Array<[EnvRecord, string]> = [
      [{ VAPID_PUBLIC_KEY: 'only-public' }, 'VAPID_PUBLIC_KEY'],
      [{ VAPID_PRIVATE_KEY: 'only-private' }, 'VAPID_PRIVATE_KEY'],
      [{ S3_ENDPOINT: 'http://s3:9000' }, 'S3'],
      [{ S3_BUCKET: 'bucket', S3_ACCESS_KEY_ID: 'id' }, 'S3'],
      [{ S3_ACCESS_KEY_ID: 'id', S3_SECRET_ACCESS_KEY: 'secret' }, 'S3'],
      [{ TELEGRAM_LOGIN_CLIENT_ID: 'only-id' }, 'TELEGRAM_LOGIN_CLIENT_ID'],
      [{ TELEGRAM_LOGIN_CLIENT_SECRET: 'only-secret' }, 'TELEGRAM_LOGIN_CLIENT_SECRET'],
      [{ TELEGRAM_AI_BASE_URL: 'http://127.0.0.1:8080/v1' }, 'TELEGRAM_AI_BASE_URL'],
      [{ TELEGRAM_AI_MODEL: 'local-model' }, 'TELEGRAM_AI_MODEL'],
      [{ TELEGRAM_AI_API_KEY: 'key-only' }, 'TELEGRAM_AI_API_KEY'],
      [{ SMTP_HOST: 'smtp.example.com' }, 'SMTP_USER'],
      [{ SMTP_USER: 'noreply@example.com' }, 'SMTP_HOST'],
      [{ SMTP_HOST: 'smtp.example.com', SMTP_USER: 'noreply@example.com' }, 'SMTP_PASS'],
      [{ SMTP_PASS: 'orphan-password' }, 'SMTP_HOST'],
    ];

    for (const [env, expectedVar] of partialCases) {
      const error = captureConfigError(env, 'production');
      expect(error.message).toContain(expectedVar);
    }
  });

  test('rejects DEV_EXTERNAL_DELIVERY in production but allows it in dev', () => {
    const error = captureConfigError({ DEV_EXTERNAL_DELIVERY: 'true' }, 'production');
    expect(error.message).toContain('DEV_EXTERNAL_DELIVERY');
    expect(error.message).toContain('dev mode');

    const dev = readConfig({ DEV_EXTERNAL_DELIVERY: 'true' }, 'dev');
    expect(dev.DEV_EXTERNAL_DELIVERY).toBe('true');
  });

  test('aggregates multiple issues and never includes secret values', () => {
    const error = captureConfigError(
      {
        PORT: '0',
        VAPID_PUBLIC_KEY: 'public-key-material',
        ADMIN_SECRET: 'tiny-admin-secret-material',
      },
      'production',
    );

    expect(error.issues.length).toBeGreaterThanOrEqual(3);
    expect(error.message).toContain('PORT');
    expect(error.message).toContain('VAPID_PUBLIC_KEY');
    expect(error.message).toContain('ADMIN_SECRET');
    expect(error.message).not.toContain('public-key-material');
    expect(error.message).not.toContain('tiny-admin-secret-material');
  });
});

describe('loadLessonEnv precedence', () => {
  test('base env beats explicit env file, which beats .env.local, which beats .env', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'anymath-config-env-'));
    try {
      writeFileSync(
        path.join(dir, '.env'),
        '\uFEFFDOTENV_ONLY=dotenv\r\nSHARED=dotenv\r\nEMPTY_BASE=from-dotenv\r\nexport EXPORTED="from dotenv"\r\nQUOTED_SINGLE=\'single value\'\r\nPORT=9123\r\n',
      );
      writeFileSync(path.join(dir, '.env.local'), 'LOCAL_ONLY=local\nSHARED=local\n');
      writeFileSync(
        path.join(dir, 'custom.env'),
        'FILE_ONLY=file\nexport FILE_EXPORTED="file value"\nSHARED=file\n',
      );

      const baseEnv: EnvRecord = {
        BASE_ONLY: 'base',
        SHARED: 'base',
        EMPTY_BASE: '',
      };
      const loaded = loadLessonEnv({ cwd: dir, envFile: 'custom.env', baseEnv });

      expect(loaded.BASE_ONLY).toBe('base');
      expect(loaded.SHARED).toBe('base');
      expect(loaded.FILE_ONLY).toBe('file');
      expect(loaded.FILE_EXPORTED).toBe('file value');
      expect(loaded.LOCAL_ONLY).toBe('local');
      expect(loaded.DOTENV_ONLY).toBe('dotenv');
      expect(loaded.EXPORTED).toBe('from dotenv');
      expect(loaded.QUOTED_SINGLE).toBe('single value');
      expect(loaded.EMPTY_BASE).toBe('from-dotenv');
      expect(loaded.PORT).toBe('9123');
      expect(baseEnv.LOCAL_ONLY).toBeUndefined();
      expect(baseEnv.SHARED).toBe('base');

      expect(loadEnv).toBe(loadLessonEnv);
      expect(loadEnv({ cwd: dir, envFile: 'custom.env', baseEnv })).toEqual(loaded);

      const explicitOnly = loadLessonEnv({ cwd: dir, envFile: 'custom.env', baseEnv: {} });
      expect(explicitOnly.SHARED).toBe('file');

      const localFirst = loadLessonEnv({ cwd: dir, baseEnv: {} });
      expect(localFirst.SHARED).toBe('local');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('loaded env feeds readConfig and missing files fall back to base env copy', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'anymath-config-env-'));
    try {
      writeFileSync(path.join(dir, '.env'), 'PORT=9123\nANYMATH_DEV_DIR=.dev-test\n');
      const loaded = loadLessonEnv({ cwd: dir, baseEnv: {} });
      const config = readConfig(loaded, 'dev');
      expect(config.PORT).toBe('9123');
      expect(config.ANYMATH_DEV_DIR).toBe('.dev-test');
      expect(config.PG_POOL_MAX).toBe('10');

      const emptyDir = mkdtempSync(path.join(tmpdir(), 'anymath-config-empty-'));
      try {
        const fallback = loadLessonEnv({ cwd: emptyDir, envFile: 'missing.env', baseEnv: { A: '1' } });
        expect(fallback).toEqual({ A: '1' });
      } finally {
        rmSync(emptyDir, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
