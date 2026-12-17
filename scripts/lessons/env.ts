import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export type EnvRecord = Record<string, string | undefined>;

export interface LoadEnvOptions {
  cwd?: string;
  envFile?: string;
  baseEnv?: EnvRecord;
}

/**
 * Loads `.env.local` and `.env` (plus an optional explicit `envFile`) without
 * mutating `process.env` and without overwriting variables already set in the environment.
 */
export function loadLessonEnv(options: LoadEnvOptions = {}): EnvRecord {
  const env: EnvRecord = { ...(options.baseEnv ?? process.env) };
  const cwd = options.cwd ?? process.cwd();
  const candidates: string[] = [];

  if (options.envFile && options.envFile.trim()) {
    candidates.push(path.resolve(cwd, options.envFile.trim()));
  }
  candidates.push(path.join(cwd, '.env.local'));
  candidates.push(path.join(cwd, '.env'));

  const seen = new Set<string>();
  for (const file of candidates) {
    const resolved = path.resolve(file);
    if (seen.has(resolved) || !existsSync(resolved)) continue;
    seen.add(resolved);

    let raw: string;
    try {
      raw = readFileSync(resolved, 'utf8');
    } catch {
      continue;
    }

    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(trimmed);
      if (!match) continue;
      const key = match[1];
      if (env[key] !== undefined && env[key] !== '') continue;

      let value = match[2].trim();
      if (
        (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
        (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
      ) {
        value = value.slice(1, -1);
      }
      env[key] = value;
    }
  }

  return env;
}

export const loadEnv = loadLessonEnv;
