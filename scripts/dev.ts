import { accessSync, constants, existsSync, lstatSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { acquireDevDbLock } from '../dev/db-lock.ts';
import { validateHomework } from '../lib.ts';
import { createPgliteSql } from '../server/db.ts';
import { runMigrations } from '../server/migrate.ts';
import { seedDevPlatform } from '../server/modules/auth-dev-seed.ts';
import { loadStarterBank } from '../server/modules/bank-seed.ts';
import { seedInitialContent } from '../server/modules/content-seed.ts';
import { loadTextbooksCatalog } from '../server/modules/textbooks.ts';
import { scanMarkdownNotes } from '../server/notes-sync.ts';
import { readConfig } from '../server/shared/config.ts';
import { resolveInitialHomeworkPath, resolveNotesDir, resolveStarterBankPath, resolveTextbooksPath } from '../server/shared/content-paths.ts';
import { validateNoteMarkup } from '../server/shared/note-validator.ts';
import { loadEnv } from './lessons/env.ts';

const env = loadEnv();
const root = resolve(env.ANYMATH_DEV_DIR || '.dev');
const data = join(root, 'pgdata');
const migrations = resolve('server/migrations');
const files = readdirSync(migrations).filter((name) => /^\d+_.*\.sql$/i.test(name)).sort();
const paths = {
  notesDir: resolveNotesDir(env), textbooksPath: resolveTextbooksPath(env),
  initialHomeworkPath: resolveInitialHomeworkPath(env), starterBankPath: resolveStarterBankPath(env),
};

function problem(message: string) {
  console.error(`Ошибка: ${message}`);
  process.exitCode = 1;
}

function checkContent(full: boolean) {
  const { notesDir, textbooksPath, initialHomeworkPath, starterBankPath } = paths;
  const check = (name: string, file: string, configured: boolean, inspect: () => number) => {
    if (!existsSync(file)) {
      if (configured) problem(`${name}: заданный путь отсутствует`);
      else console.warn(`${name}: не подключено`);
      return;
    }
    try {
      console.log(`${name}: ${inspect()}`);
    } catch {
      problem(`${name}: проверьте доступность и формат файла`);
    }
  };
  check('Уроки', notesDir, Boolean(env.NOTES_DIR || env.CONTENT_DIR), () => {
    const { notes, errors } = scanMarkdownNotes(notesDir);
    for (const error of errors) problem(error);
    for (const note of notes) {
      if (full) {
        const result = validateNoteMarkup({ ...note, strictEditorial: false });
        for (const issue of result.errors) problem(`${note.rel}: ${issue.message}`);
      }
    }
    return notes.length;
  });
  check('Учебники', textbooksPath, Boolean(env.TEXTBOOKS_PATH), () => {
    const input: unknown = JSON.parse(readFileSync(textbooksPath, 'utf8'));
    const entries = loadTextbooksCatalog(textbooksPath);
    if (!Array.isArray(input) || entries.length !== input.length) problem('Учебники: есть пропуски или дубликаты');
    return entries.length;
  });
  check('Стартовая работа', initialHomeworkPath, Boolean(env.INITIAL_HOMEWORK_PATH), () => {
    const error = validateHomework(JSON.parse(readFileSync(initialHomeworkPath, 'utf8')));
    if (error) problem(error);
    return error ? 0 : 1;
  });
  check('Банк заданий', starterBankPath, Boolean(env.STARTER_BANK_PATH), () => loadStarterBank(starterBankPath).length);
}

async function localDb(action: 'status' | 'seed' | 'reset') {
  if (action === 'status' && !existsSync(join(data, 'PG_VERSION'))) {
    console.log(`Локальная БД ещё не создана. Ожидают применения: ${files.length}`);
    return;
  }
  if (action !== 'status' && env.NODE_ENV === 'production') throw new Error('Команды демо-БД отключены в production');
  const release = acquireDevDbLock(root);
  try {
    if (action === 'reset' && existsSync(data)) {
      if (!lstatSync(data).isDirectory() || !existsSync(join(data, 'PG_VERSION'))) {
        throw new Error('Каталог не похож на локальную БД, сброс отменён');
      }
      const backup = `${data}.backup-${Date.now()}`;
      renameSync(data, backup);
      console.log(`Старая БД сохранена: ${backup}`);
    }
    const { PGlite } = await import('@electric-sql/pglite');
    const db = new PGlite(data);
    try {
      await db.waitReady;
      const sql = createPgliteSql(db);
      if (action === 'status') {
        const [table] = await sql`SELECT to_regclass('public.schema_migrations') IS NOT NULL AS present`;
        const applied = new Set(table.present ? (await sql`SELECT version FROM schema_migrations`).map(r => r.version) : []);
        const pending = files.filter(f => !applied.has(f.slice(0, -4)));
        console.log(`Применено: ${applied.size}. Ожидают применения: ${pending.length}`);
        for (const file of pending) console.log(file);
        return;
      }
      await runMigrations(sql);
      await seedInitialContent(sql, { ...paths, includeBundledNotes: true });
      const result = await sql.transaction(tx => seedDevPlatform(tx, { starterBankPath: paths.starterBankPath, restoreDemo: true }));
      console.log(result.seeded ? 'Демо-данные готовы' : 'Пользователи уже существуют');
    } finally {
      await db.close();
    }
  } finally {
    release();
  }
}

async function doctor() {
  const manifest = JSON.parse(readFileSync(resolve(import.meta.dir, '../package.json'), 'utf8'));
  console.log(`Bun: ${Bun.version}, проект: ${manifest.packageManager}`);
  if (!Bun.semver.satisfies(Bun.version, manifest.engines.bun)) problem('Версия Bun не соответствует engines.bun');
  for (const [name, range] of Object.entries<string>({ ...manifest.dependencies, ...manifest.devDependencies })) {
    const file = resolve(import.meta.dir, '../node_modules', name, 'package.json');
    if (!existsSync(file) || !Bun.semver.satisfies(JSON.parse(readFileSync(file, 'utf8')).version, range)) {
      problem(`${name}: требуется ${range}, выполните bun install --frozen-lockfile`);
    }
  }
  try { readConfig(env, 'dev'); } catch (error) { problem((error as Error).message); }
  for (const [name, key] of Object.entries({ S3: 'S3_BUCKET', SMTP: 'SMTP_HOST', Telegram: 'TELEGRAM_BOT_TOKEN', OCR: 'OCR_WORKER_SECRET' })) {
    console.log(`${name}: ${env[key] ? 'настроено' : 'не подключено'}`);
  }
  for (const dir of [data, resolve(env.UPLOAD_DIR || join(root, 'uploads'))]) {
    let parent = dir;
    while (!existsSync(parent) && parent !== dirname(parent)) parent = dirname(parent);
    try { accessSync(parent, constants.R_OK | constants.W_OK); } catch { problem(`Нет доступа: ${dir}`); }
  }
  checkContent(false);
  const response = await fetch('http://localhost:5173/api/health', { signal: AbortSignal.timeout(2000), redirect: 'error' }).catch(() => null);
  if (response) {
    const health = await response.json().catch(() => null) as { ok?: boolean; migrations?: { ready?: boolean } } | null;
    if (response.ok && health?.ok && health.migrations?.ready) console.log('Dev API и миграции готовы');
    else problem('Dev API или миграции не готовы');
  } else {
    console.warn('Dev API не запущен на порту 5173');
    await localDb('status');
  }
}

async function run() {
  const [action, arg] = process.argv.slice(2);
  switch (action) {
    case 'doctor': return doctor();
    case 'content': return checkContent(true);
    case 'new': {
      if (!arg || !/^[a-z][a-z0-9_]*$/.test(arg)) throw new Error('Укажите имя миграции в snake_case');
      const number = Math.max(0, ...files.map(f => Number.parseInt(f, 10))) + 1;
      const file = `${String(number).padStart(4, '0')}_${arg}.sql`;
      writeFileSync(join(migrations, file), `-- ${file}\n`, { flag: 'wx' });
      console.log(`Создан server/migrations/${file}. Синхронизируйте scripts/schema.sql`);
      return;
    }
    case 'reset':
      if (arg !== '--confirm') throw new Error('Остановите dev-сервер и подтвердите сброс: bun run dev:reset --confirm');
      return localDb(action);
    case 'seed':
    case 'status': return localDb(action);
    default: throw new Error('Укажите doctor, content, new, reset, seed или status');
  }
}

run().catch((error: unknown) => problem(error instanceof Error ? error.message : 'Ошибка локальной команды'));
