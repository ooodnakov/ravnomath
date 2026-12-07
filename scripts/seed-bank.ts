#!/usr/bin/env bun
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createPool, createSql } from '../server/db.ts';
import { runMigrations } from '../server/migrate.ts';
import { loadStarterBank, seedStarterBankIfEmpty } from '../server/modules/bank-seed.ts';
import { resolveStarterBankPath } from '../server/shared/content-paths.ts';

function loadEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const file of ['.env.local', '.env']) {
    let raw: string;
    try {
      raw = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const line of raw.split(/\r?\n/)) {
      const match = /^([A-Za-z0-9_]+)=(.*)$/.exec(line.trim());
      if (!match) continue;
      let value = match[2].trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (!(match[1] in env)) env[match[1]] = value;
    }
  }
  return env;
}

const args = process.argv.slice(2);
const help = args.includes('--help') || args.includes('-h');
const force = args.includes('--force');
const dryRun = args.includes('--dry-run');
const positionalPath = args.find((arg) => !arg.startsWith('-'));

if (help) {
  console.log(`Использование:
  bun scripts/seed-bank.ts [путь/к/starter-bank.json] [--force] [--dry-run]

Наполняет таблицу question_bank стартовым набором заданий из JSON-файла
(по умолчанию STARTER_BANK_PATH или <CONTENT_DIR>/bank/starter-bank.json).
По умолчанию вставка выполняется, если в question_bank меньше 10 записей.
Ключ --force добавляет недостающие стартовые задания (ON CONFLICT DO NOTHING).
Переменные окружения (.env.local / .env):
  DATABASE_URL       строка подключения к PostgreSQL
  CONTENT_DIR        корневой каталог внешнего контента (по умолчанию content)
  STARTER_BANK_PATH  прямой путь к JSON-файлу стартового банка`);
  process.exit(0);
}

const env = loadEnv();
const bankPath = positionalPath ? path.resolve(positionalPath) : resolveStarterBankPath(env);
if (!existsSync(bankPath)) {
  console.error(
    `Файл стартового банка не найден: ${bankPath}. Укажите путь аргументом или через STARTER_BANK_PATH / CONTENT_DIR.`,
  );
  process.exit(1);
}

const items = loadStarterBank(bankPath) as Array<{ topic: string }>;
const topics = [...new Set(items.map((item) => item.topic))];
if (dryRun) {
  console.log(
    `[dry-run] Стартовый банк прошёл проверку: ${items.length} заданий, тем: ${topics.length} (${topics.join(', ')}).`,
  );
  process.exit(0);
}

const databaseUrl = env.DATABASE_URL;
if (!databaseUrl) {
  console.error('DATABASE_URL не задан. Укажите его в окружении или в .env.local.');
  process.exit(1);
}

const pool = createPool(databaseUrl);
const sql = createSql(pool);

try {
  await runMigrations(sql);
  const result = await seedStarterBankIfEmpty(sql, { force, bankPath });
  if (!result.seeded) {
    console.log(
      `Пропущено: в question_bank уже ${result.existing} заданий (для дозагрузки используйте --force).`,
    );
  } else {
    console.log(
      `Готово: добавлено ${result.inserted} из ${result.total} стартовых заданий (ранее было ${result.existing}).`,
    );
  }
} finally {
  await pool.end();
}
