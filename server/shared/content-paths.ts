import path from 'node:path';

export type EnvLike = Record<string, string | undefined>;

function readTrimmedEnv(env: EnvLike, key: string): string {
  const value = env[key];
  return typeof value === 'string' ? value.trim() : '';
}

export function resolveContentDir(env: EnvLike = process.env, cwd = process.cwd()): string {
  const configured = readTrimmedEnv(env, 'CONTENT_DIR');
  return path.resolve(cwd, configured || 'content');
}

export function resolveNotesDir(env: EnvLike = process.env, cwd = process.cwd()): string {
  const configured = readTrimmedEnv(env, 'NOTES_DIR');
  if (configured) return path.resolve(cwd, configured);
  return path.join(resolveContentDir(env, cwd), 'notes');
}

export function resolveStarterBankPath(env: EnvLike = process.env, cwd = process.cwd()): string {
  const configured = readTrimmedEnv(env, 'STARTER_BANK_PATH');
  if (configured) return path.resolve(cwd, configured);
  return path.join(resolveContentDir(env, cwd), 'bank', 'starter-bank.json');
}

export function resolveInitialHomeworkPath(env: EnvLike = process.env, cwd = process.cwd()): string {
  const configured = readTrimmedEnv(env, 'INITIAL_HOMEWORK_PATH');
  if (configured) return path.resolve(cwd, configured);
  return path.join(resolveContentDir(env, cwd), 'homeworks', 'homework-01.json');
}

export function resolveTextbooksPath(env: EnvLike = process.env, cwd = process.cwd()): string {
  const configured = readTrimmedEnv(env, 'TEXTBOOKS_PATH');
  if (configured) return path.resolve(cwd, configured);
  return path.join(resolveContentDir(env, cwd), 'textbooks.json');
}
