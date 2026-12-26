import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { EnvRecord } from '../../server/shared/config.ts';

export type { EnvRecord } from '../../server/shared/config.ts';

export interface LoadEnvOptions {
  cwd?: string;
  envFile?: string;
  baseEnv?: EnvRecord;
}

/**
 * Loads environment variables from files without mutating `process.env`.
 *
 * Precedence (first value wins):
 *   1. `baseEnv` values that are defined and non-empty (default: `process.env`)
 *   2. explicit `envFile` (resolved relative to `cwd`)
 *   3. `.env.local`
 *   4. `.env`
 *
 * This is the single precedence used by both `loadLessonEnv` and its `loadEnv`
 * alias so server, dev and CLI callers agree on which value they receive.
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

    for (const line of raw.replace(/^\uFEFF/, '').split(/\r?\n/)) {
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
