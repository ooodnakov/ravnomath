import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const TEST_ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
export const TEST_TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';
export const TEST_OCR_SECRET = 'test-ocr-worker-secret-0123456789abcdef01';
export const TEST_MEDIA_SECRET = 'test-media-secret-0123456789abcdef0123';

const trackedTempDirs = new Set<string>();
let sharedRootDir: string | null = null;
let exitHandlerInstalled = false;

function installExitCleanup(): void {
  if (exitHandlerInstalled) return;
  exitHandlerInstalled = true;
  process.on('exit', () => {
    for (const dir of [...trackedTempDirs]) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup during process exit.
      }
      trackedTempDirs.delete(dir);
    }
  });
}

/** Creates a temp directory that is removed on explicit cleanup or process exit. */
export function createTempDir(prefix = 'anymath-test-'): string {
  installExitCleanup();
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  trackedTempDirs.add(dir);
  return dir;
}

/** Removes a directory created by createTempDir (safe to call with any temp path). */
export function removeTempDir(dir: string | null | undefined): void {
  if (!dir || !trackedTempDirs.has(dir)) return;
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Best-effort cleanup.
  }
  trackedTempDirs.delete(dir);
}

/** Empty content fixture root shared by the preload isolation, never real repo content. */
export function getTestRootDir(): string {
  if (!sharedRootDir) {
    sharedRootDir = createTempDir('anymath-test-root-');
  }
  return sharedRootDir;
}

export interface EmptyContentPaths {
  rootDir: string;
  notesDir: string;
  starterBankPath: string;
  initialHomeworkPath: string;
  textbooksPath: string;
  uploadDir: string;
}

/** Returns paths under the per-process empty content root. */
export function getEmptyContentPaths(): EmptyContentPaths {
  const rootDir = getTestRootDir();
  const contentDir = path.join(rootDir, 'content');
  const paths: EmptyContentPaths = {
    rootDir,
    notesDir: path.join(contentDir, 'notes'),
    starterBankPath: path.join(contentDir, 'bank', 'starter-bank.json'),
    initialHomeworkPath: path.join(contentDir, 'homeworks', 'homework-01.json'),
    textbooksPath: path.join(contentDir, 'textbooks.json'),
    uploadDir: path.join(rootDir, 'uploads'),
  };
  mkdirSync(paths.notesDir, { recursive: true });
  mkdirSync(path.dirname(paths.starterBankPath), { recursive: true });
  mkdirSync(path.dirname(paths.initialHomeworkPath), { recursive: true });
  mkdirSync(paths.uploadDir, { recursive: true });
  return paths;
}

/**
 * Force deterministic test configuration and isolate every content/storage path
 * away from real repository content or developer .env files.
 */
export function applyIsolatedTestEnvironment(env: NodeJS.ProcessEnv = process.env): EmptyContentPaths {
  const paths = getEmptyContentPaths();

  env.NODE_ENV = 'test';
  env.CONTENT_DIR = path.join(paths.rootDir, 'content');
  env.NOTES_DIR = paths.notesDir;
  env.STARTER_BANK_PATH = paths.starterBankPath;
  env.INITIAL_HOMEWORK_PATH = paths.initialHomeworkPath;
  env.TEXTBOOKS_PATH = paths.textbooksPath;
  env.UPLOAD_DIR = paths.uploadDir;

  env.ADMIN_SECRET = TEST_ADMIN_SECRET;
  env.TUTOR_SECRET = TEST_TUTOR_SECRET;
  env.OCR_WORKER_SECRET = TEST_OCR_SECRET;
  env.MEDIA_SIGNING_SECRET = TEST_MEDIA_SECRET;
  env.APP_URL = '';

  for (const key of [
    'DEV_EXTERNAL_DELIVERY',
    'ANYMATH_DEV_DIR',
    'DATABASE_URL',
    'PGHOST',
    'PGPORT',
    'PGUSER',
    'PGPASSWORD',
    'PGDATABASE',
    'LANDING_HOST',
    'LANDING_URL',
    'LEGACY_LANDING_HOSTS',
    'LEGACY_APP_HOSTS',
    'SUPPORT_EMAIL',
    'SMTP_HOST',
    'SMTP_PORT',
    'SMTP_USER',
    'SMTP_PASS',
    'SMTP_FROM',
    'SMTP_TO',
    'MAIL_PASSWORD',
    'S3_ENDPOINT',
    'S3_BUCKET',
    'S3_ACCESS_KEY_ID',
    'S3_SECRET_ACCESS_KEY',
    'S3_REGION',
    'S3_PREFIX',
    'S3_VIRTUAL_HOSTED_STYLE',
    'TELEGRAM_BOT_TOKEN',
    'TELEGRAM_BOT_HANDLE',
    'TELEGRAM_WEBHOOK_SECRET',
    'TELEGRAM_AI_BASE_URL',
    'TELEGRAM_AI_API_KEY',
    'TELEGRAM_AI_MODEL',
    'TELEGRAM_LOGIN_CLIENT_ID',
    'TELEGRAM_LOGIN_CLIENT_SECRET',
    'TELEGRAM_CHAT_NOTIFY_DELAY_SEC',
    'PUBLIC_SIGNUP_ENABLED',
    'VAPID_PUBLIC_KEY',
    'VAPID_PRIVATE_KEY',
    'VAPID_SUBJECT',
    'ALERT_TELEGRAM_CHAT_ID',
    'OPENROUTER_API_KEY',
    'VOYAGE_API_KEY',
    'VOYAGE_BASE_URL',
    'LOCAL_LLM_BASE_URL',
    'LESSON_LLM_MODEL',
  ]) {
    delete env[key];
  }

  return paths;
}
