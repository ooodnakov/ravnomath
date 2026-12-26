import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { acquireDevDbLock } from '../dev/db-lock.ts';

const cli = resolve(import.meta.dir, '../scripts/dev.ts');

test('local DB lock excludes other users and can be reopened after release', () => {
  const root = mkdtempSync(join(tmpdir(), 'anymath-db-lock-'));
  try {
    const release = acquireDevDbLock(root);
    expect(() => acquireDevDbLock(root)).toThrow('БД занята');
    release();
    const next = acquireDevDbLock(root);
    release();
    expect(() => acquireDevDbLock(root)).toThrow('БД занята');
    next();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('CLI refuses unconfirmed reset and refuses a non-database directory, even with confirmation', () => {
  const root = mkdtempSync(join(tmpdir(), 'anymath-reset-'));
  try {
    const data = join(root, 'pgdata');
    mkdirSync(data);
    writeFileSync(join(data, 'keep'), 'personal');
    for (const flags of [[], ['--confirm']]) {
      const result = Bun.spawnSync([process.execPath, cli, 'reset', ...flags], {
        env: { ...process.env, ANYMATH_DEV_DIR: root, NODE_ENV: 'test' },
      });
      expect(result.exitCode).toBe(1);
      expect(result.stderr.toString()).toContain(flags.length ? 'сброс отменён' : '--confirm');
      expect(readFileSync(join(data, 'keep'), 'utf8')).toBe('personal');
      expect(readdirSync(root)).toEqual(['pgdata']);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('db:new advances the last numeric migration and rejects paths outside migrations', () => {
  const root = mkdtempSync(join(tmpdir(), 'anymath-migration-'));
  const dir = join(root, 'server/migrations');
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '0012_original.sql'), 'SELECT 1;');
    const create = (name: string) => Bun.spawnSync([process.execPath, cli, 'new', name], { cwd: root });
    expect(create('../outside').exitCode).toBe(1);
    expect(create('new_index').exitCode).toBe(0);
    expect(existsSync(join(dir, '0013_new_index.sql'))).toBe(true);
    expect(readFileSync(join(dir, '0012_original.sql'), 'utf8')).toBe('SELECT 1;');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
