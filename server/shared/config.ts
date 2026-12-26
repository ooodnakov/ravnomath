export type EnvRecord = Record<string, string | undefined>;
export type ConfigMode = 'dev' | 'production';

type AnyMathConfig = ReturnType<typeof createDefaults> & Record<string, string>;

export class ConfigValidationError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    const list = [...issues];
    super(`Invalid environment configuration: ${list.join('; ')}`);
    this.name = 'ConfigValidationError';
    this.issues = list;
  }
}

const PORT_MIN = 1;
const PORT_MAX = 65535;
const POOL_MAX_MIN = 1;
const POOL_MAX_MAX = 10_000;
const MIN_SECRET_LENGTH = 32;

const BOOLEAN_TRUE: Record<string, true> = { true: true, '1': true, yes: true, on: true };
const BOOLEAN_FALSE: Record<string, true> = { false: true, '0': true, no: true, off: true };
const LOG_LEVELS: Record<string, true> = { debug: true, info: true, warn: true, error: true, silent: true };
const NODE_ENVS: Record<string, true> = { development: true, production: true, test: true };
const TELEGRAM_BOT_MODES: Record<string, true> = { polling: true, webhook: true };
const HTTP_URL_KEYS = [
  'APP_URL',
  'LANDING_URL',
  'S3_ENDPOINT',
  'TELEGRAM_AI_BASE_URL',
  'OPENROUTER_BASE_URL',
  'VOYAGE_BASE_URL',
  'LOCAL_LLM_BASE_URL',
] as const;
const MIN_LENGTH_SECRET_KEYS = [
  'ADMIN_SECRET',
  'TUTOR_SECRET',
  'MEDIA_SIGNING_SECRET',
  'OCR_WORKER_SECRET',
] as const;
const S3_CORE_KEYS = [
  'S3_ENDPOINT',
  'S3_BUCKET',
  'S3_ACCESS_KEY_ID',
  'S3_SECRET_ACCESS_KEY',
] as const;

function createDefaults(mode: ConfigMode, nodeEnvRaw: string) {
  const nodeEnv = nodeEnvRaw.trim().toLowerCase();
  return {
    NODE_ENV: mode === 'production' ? 'production' : 'development',
    PORT: '8095',
    HOST: '0.0.0.0',
    STATIC_DIR: 'dist',
    UPLOAD_DIR: mode === 'dev' ? '.dev/uploads' : '',
    LOG_LEVEL: 'info',
    DATABASE_URL: '',
    PG_HOST: 'postgres',
    PG_CONTAINER: 'postgres',
    PG_POOL_MAX: '10',

    ANYMATH_DB_PASSWORD: '',
    ADMIN_SECRET: '',
    TUTOR_SECRET: '',
    MEDIA_SIGNING_SECRET: '',
    OCR_WORKER_SECRET: '',

    LANDING_HOST: '',
    LANDING_URL: '',
    APP_URL: '',
    LEGACY_LANDING_HOSTS: '',
    LEGACY_APP_HOSTS: '',
    SUPPORT_EMAIL: '',
    PUBLIC_SIGNUP_ENABLED: 'true',

    TELEGRAM_BOT_TOKEN: '',
    TELEGRAM_BOT_HANDLE: '',
    TELEGRAM_BOT_MODE: 'polling',
    TELEGRAM_WEBHOOK_SECRET: '',
    TELEGRAM_LOGIN_CLIENT_ID: '',
    TELEGRAM_LOGIN_CLIENT_SECRET: '',
    TELEGRAM_AI_BASE_URL: '',
    TELEGRAM_AI_API_KEY: '',
    TELEGRAM_AI_MODEL: '',
    ALERT_TELEGRAM_CHAT_ID: '',
    TELEGRAM_CHAT_NOTIFY_DELAY_SEC: nodeEnv === 'test' ? '0' : '25',

    SMTP_HOST: '',
    SMTP_PORT: '465',
    SMTP_USER: '',
    SMTP_PASS: '',
    MAIL_PASSWORD: '',
    SMTP_FROM: '',

    S3_ENDPOINT: '',
    S3_BUCKET: '',
    S3_ACCESS_KEY_ID: '',
    S3_SECRET_ACCESS_KEY: '',
    S3_REGION: 'us-east-1',
    S3_PREFIX: '',
    S3_VIRTUAL_HOSTED_STYLE: 'false',

    VAPID_PUBLIC_KEY: '',
    VAPID_PRIVATE_KEY: '',
    VAPID_SUBJECT: '',

    CONTENT_HOST_DIR: '',
    CONTENT_DIR: 'content',
    NOTES_DIR: '',
    STARTER_BANK_PATH: '',
    INITIAL_HOMEWORK_PATH: '',
    TEXTBOOKS_PATH: '',

    ANYMATH_DEV_DIR: '.dev',
    DEV_EXTERNAL_DELIVERY: 'false',

    OPENROUTER_API_KEY: '',
    OPENROUTER_BASE_URL: '',
    VOYAGE_API_KEY: '',
    VOYAGE_BASE_URL: '',
    VOYAGE_EMBED_MODEL: '',
    VOYAGE_RERANK_MODEL: '',
    LOCAL_LLM_BASE_URL: '',
    LOCAL_LLM_API_KEY: '',
    LESSON_LLM_MODEL: '',
    ANYMATH_PYTHON: '',
    ANYMATH_LIBRARY_DIR: '',
  };
}

function collectProvided(env: EnvRecord): Record<string, string> {
  const provided: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [key, value] of Object.entries(env)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    if (typeof value === 'string') {
      provided[key] = value.trim();
    }
  }
  return provided;
}

function validateInteger(
  config: AnyMathConfig,
  provided: Record<string, string>,
  name: string,
  min: number,
  max: number,
  issues: string[],
): void {
  const raw = provided[name];
  if (raw === undefined || raw === '') return;
  if (!/^\d+$/.test(raw)) {
    issues.push(`${name} must be an integer between ${min} and ${max}`);
    return;
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    issues.push(`${name} must be an integer between ${min} and ${max}`);
    return;
  }
  config[name] = String(value);
}

function validateNonNegativeNumber(
  config: AnyMathConfig,
  provided: Record<string, string>,
  name: string,
  issues: string[],
): void {
  const raw = provided[name];
  if (raw === undefined || raw === '') return;
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(raw)) {
    issues.push(`${name} must be a non-negative finite number`);
    return;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    issues.push(`${name} must be a non-negative finite number`);
    return;
  }
  config[name] = String(value);
}

function validateBoolean(
  config: AnyMathConfig,
  provided: Record<string, string>,
  name: string,
  issues: string[],
): void {
  const raw = provided[name];
  if (raw === undefined || raw === '') return;
  const lower = raw.toLowerCase();
  if (BOOLEAN_TRUE[lower] === true) {
    config[name] = 'true';
    return;
  }
  if (BOOLEAN_FALSE[lower] === true) {
    config[name] = 'false';
    return;
  }
  issues.push(`${name} must be true or false`);
}

function validateEnum(
  config: AnyMathConfig,
  provided: Record<string, string>,
  name: string,
  allowed: Readonly<Record<string, true>>,
  issues: string[],
): void {
  const raw = provided[name];
  if (raw === undefined || raw === '') return;
  const lower = raw.toLowerCase();
  if (allowed[lower] !== true) {
    issues.push(`${name} must be one of: ${Object.keys(allowed).join(', ')}`);
    return;
  }
  config[name] = lower;
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function isVapidSubject(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:') return Boolean(url.hostname);
    if (url.protocol === 'mailto:') return value.includes('@');
    return false;
  } catch {
    return false;
  }
}

/**
 * Validates environment values and returns a normalized string-valued config.
 *
 * Optional integrations (SMTP, S3, Telegram login/AI, VAPID, OCR worker) stay
 * completely optional; only partially configured integrations are rejected.
 * Errors list variable names and expectations and never echo raw values.
 */
export function readConfig(
  env: EnvRecord = process.env,
  mode: ConfigMode = 'production',
): AnyMathConfig {
  const provided = collectProvided(env);
  const config: AnyMathConfig = createDefaults(mode, provided.NODE_ENV ?? '');
  for (const [key, value] of Object.entries(provided)) {
    if (value !== '' || !(key in config)) config[key] = value;
  }

  if (mode === 'dev' && !provided.UPLOAD_DIR) config.UPLOAD_DIR = config.ANYMATH_DEV_DIR + '/uploads';
  const issues: string[] = [];

  validateInteger(config, provided, 'PORT', PORT_MIN, PORT_MAX, issues);
  validateInteger(config, provided, 'SMTP_PORT', PORT_MIN, PORT_MAX, issues);
  validateInteger(config, provided, 'PG_POOL_MAX', POOL_MAX_MIN, POOL_MAX_MAX, issues);
  validateNonNegativeNumber(config, provided, 'TELEGRAM_CHAT_NOTIFY_DELAY_SEC', issues);

  validateBoolean(config, provided, 'PUBLIC_SIGNUP_ENABLED', issues);
  validateBoolean(config, provided, 'S3_VIRTUAL_HOSTED_STYLE', issues);
  validateBoolean(config, provided, 'DEV_EXTERNAL_DELIVERY', issues);

  validateEnum(config, provided, 'LOG_LEVEL', LOG_LEVELS, issues);
  validateEnum(config, provided, 'NODE_ENV', NODE_ENVS, issues);
  validateEnum(config, provided, 'TELEGRAM_BOT_MODE', TELEGRAM_BOT_MODES, issues);

  for (const key of HTTP_URL_KEYS) {
    if (config[key] && !isHttpUrl(config[key])) {
      issues.push(`${key} must be a valid http(s) URL`);
    }
  }

  if (config.VAPID_SUBJECT && !isVapidSubject(config.VAPID_SUBJECT)) {
    issues.push('VAPID_SUBJECT must be a mailto: or https: URL');
  }

  for (const key of MIN_LENGTH_SECRET_KEYS) {
    if (config[key] && config[key].length < MIN_SECRET_LENGTH) {
      issues.push(`${key} must be at least ${MIN_SECRET_LENGTH} characters when set`);
    }
  }

  if (/[\0\r\n]/.test(config.ANYMATH_DEV_DIR)) {
    issues.push('ANYMATH_DEV_DIR must be a single-line filesystem path');
  }

  if (mode === 'production' && config.DEV_EXTERNAL_DELIVERY === 'true') {
    issues.push('DEV_EXTERNAL_DELIVERY is only allowed in dev mode');
  }

  if (Boolean(config.VAPID_PUBLIC_KEY) !== Boolean(config.VAPID_PRIVATE_KEY)) {
    issues.push('VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY must be set together or both omitted');
  }

  const s3Configured = S3_CORE_KEYS.filter((key) => Boolean(config[key]));
  if (s3Configured.length > 0 && s3Configured.length < S3_CORE_KEYS.length) {
    issues.push(`S3 storage is partially configured; set ${S3_CORE_KEYS.join(', ')} together or leave all unset`);
  }

  if (
    Boolean(config.TELEGRAM_LOGIN_CLIENT_ID) !== Boolean(config.TELEGRAM_LOGIN_CLIENT_SECRET)
  ) {
    issues.push('TELEGRAM_LOGIN_CLIENT_ID and TELEGRAM_LOGIN_CLIENT_SECRET must be set together or both omitted');
  }

  if (
    config.TELEGRAM_AI_BASE_URL ||
    config.TELEGRAM_AI_API_KEY ||
    config.TELEGRAM_AI_MODEL
  ) {
    if (!config.TELEGRAM_AI_BASE_URL || !config.TELEGRAM_AI_MODEL) {
      issues.push(
        'TELEGRAM_AI_BASE_URL and TELEGRAM_AI_MODEL must be set together (TELEGRAM_AI_API_KEY is optional)',
      );
    }
  }

  if (config.SMTP_HOST || config.SMTP_USER || config.SMTP_PASS) {
    const missing: string[] = [];
    if (!config.SMTP_HOST) missing.push('SMTP_HOST');
    if (!config.SMTP_USER) missing.push('SMTP_USER');
    if (!config.SMTP_PASS && !config.MAIL_PASSWORD) missing.push('SMTP_PASS');
    if (missing.length > 0) {
      issues.push(
        `SMTP is partially configured; set ${missing.join(', ')} (or MAIL_PASSWORD) together or leave SMTP unset`,
      );
    }
  }

  if (issues.length > 0) {
    throw new ConfigValidationError(issues);
  }

  return config;
}
