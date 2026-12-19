#!/usr/bin/env bun
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isQuestionGroup, type HomeworkQuestion } from '../../lib.ts';
import { createPgliteSql, createPool, createSql, type PgliteLike } from '../../server/db.ts';
import { runMigrations } from '../../server/migrate.ts';
import { loadStarterBank, type StarterBankItem } from '../../server/modules/bank-seed.ts';
import type { ManagedSqlClient, SqlClient } from '../../server/types.ts';
import { loadLessonEnv, type EnvRecord } from '../lessons/env.ts';

export const DEFAULT_IMPORT_BATCH_SIZE = 200;
export const MIN_IMPORT_BATCH_SIZE = 1;
export const MAX_IMPORT_BATCH_SIZE = 500;

export interface BankImportFilterOptions {
  verifiedOnly?: boolean;
  autoOnly?: boolean;
  withVisual?: boolean;
  grades?: string | ReadonlySet<number> | readonly number[];
  source?: string | readonly string[];
  limit?: number;
}

export interface ImportBankOptions extends BankImportFilterOptions {
  batchSize?: number;
  upsert?: boolean;
  dryRun?: boolean;
  ownerId?: string | null;
}

export interface ImportBankResult {
  readCount: number;
  filteredCount: number;
  inserted: number;
  updated: number;
  updatedByFingerprint: number;
  skippedId: number;
  skippedFingerprint: number;
  totalInDb: number;
  chunksExecuted: number;
  batchSize: number;
  dryRun: boolean;
  elapsedMs: number;
  warnings: string[];
}

export type ImportableBankItem = StarterBankItem & {
  textbookId?: string | null;
  sectionRef?: string | null;
  exerciseNumber?: string | null;
};

interface PlannedWrite {
  item: ImportableBankItem;
  targetId: string;
  fingerprint: string | null;
  isUpdate: boolean;
  matchedByFingerprint: boolean;
}

const VALUE_FLAGS = new Set([
  'file',
  'in',
  'grades',
  'source',
  'limit',
  'batch-size',
  'pglite',
  'env-file',
  'library-dir',
]);

function normalizeNullableText(raw: string | null | undefined, maxLen: number, lowercase = false): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const normalized = lowercase ? trimmed.toLowerCase() : trimmed;
  return normalized.slice(0, maxLen).trim() || null;
}

async function hasTextbookAttributionColumns(sql: SqlClient): Promise<boolean> {
  try {
    const rows = await sql<{ column_name: string }>`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_name = 'question_bank'
        AND column_name IN ('textbook_id', 'section_ref', 'exercise_number')
    `;
    const names = new Set(rows.map((r) => r.column_name));
    return names.has('textbook_id') && names.has('section_ref') && names.has('exercise_number');
  } catch {
    return false;
  }
}

function normalizeFingerprint(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed ? trimmed : null;
}

export function clampBatchSize(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw)) return DEFAULT_IMPORT_BATCH_SIZE;
  return Math.max(MIN_IMPORT_BATCH_SIZE, Math.min(MAX_IMPORT_BATCH_SIZE, Math.trunc(raw)));
}

/**
 * Parses a grade specification such as `"5-11"`, `"7,8,9"`, or `"5-7,10"` into a set of valid grades (5..11).
 */
export function parseGradesSpec(spec: string): Set<number> {
  const trimmed = spec.trim();
  if (!trimmed) {
    throw new Error('Флаг --grades не может быть пустым. Пример: 5-11 или 7,8,9.');
  }

  const out = new Set<number>();
  for (const partRaw of trimmed.split(',')) {
    const part = partRaw.trim();
    if (!part) continue;

    const rangeMatch = /^(\d+)\s*-\s*(\d+)$/.exec(part);
    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      if (
        !Number.isInteger(start) ||
        !Number.isInteger(end) ||
        start < 5 ||
        end > 11 ||
        start > end
      ) {
        throw new Error(
          `Некорректный диапазон классов в --grades: «${part}». Допустимы целые классы от 5 до 11.`,
        );
      }
      for (let g = start; g <= end; g += 1) {
        out.add(g);
      }
      continue;
    }

    if (/^\d+$/.test(part)) {
      const g = Number(part);
      if (!Number.isInteger(g) || g < 5 || g > 11) {
        throw new Error(
          `Некорректный класс в --grades: «${part}». Допустимы целые классы от 5 до 11.`,
        );
      }
      out.add(g);
      continue;
    }

    throw new Error(
      `Некорректный формат --grades: «${spec}». Используйте диапазон или список, например 5-11 или 7,8,9.`,
    );
  }

  if (out.size === 0) {
    throw new Error(`Не удалось разобрать ни одного класса из --grades: «${spec}».`);
  }

  return out;
}

function resolveGradesSet(
  grades: BankImportFilterOptions['grades'],
): Set<number> | null {
  if (!grades) return null;
  if (typeof grades === 'string') {
    return parseGradesSpec(grades);
  }
  const out = new Set<number>();
  for (const g of grades) {
    if (!Number.isInteger(g) || g < 5 || g > 11) {
      throw new Error(`Некорректный класс в фильтре grades: ${String(g)}. Допустимы 5..11.`);
    }
    out.add(g);
  }
  return out.size > 0 ? out : null;
}

function resolveSourcesSet(
  source: BankImportFilterOptions['source'],
): Set<string> | null {
  if (!source) return null;
  const rawList = typeof source === 'string' ? source.split(',') : source;
  const out = new Set<string>();
  for (const entry of rawList) {
    const clean = entry.trim().toLowerCase();
    if (clean) out.add(clean);
  }
  return out.size > 0 ? out : null;
}

export function isOpenQuestionItem(question: HomeworkQuestion): boolean {
  if (isQuestionGroup(question)) {
    return question.subquestions.some((sub) => sub.type === 'open');
  }
  return question.type === 'open';
}

export function hasVisualInQuestion(question: HomeworkQuestion): boolean {
  if (question.visual) return true;
  if (isQuestionGroup(question)) {
    return question.subquestions.some((sub) => Boolean(sub.visual));
  }
  return false;
}

/**
 * Filters validated bank items according to CLI/API filter options.
 */
export function filterBankItems(
  items: readonly ImportableBankItem[],
  options: BankImportFilterOptions = {},
): ImportableBankItem[] {
  const gradesSet = resolveGradesSet(options.grades);
  const sourcesSet = resolveSourcesSet(options.source);
  const verifiedOnly = Boolean(options.verifiedOnly);
  const autoOnly = Boolean(options.autoOnly);
  const withVisual = Boolean(options.withVisual);

  const filtered: ImportableBankItem[] = [];
  for (const item of items) {
    if (verifiedOnly && item.verified !== true) continue;
    if (autoOnly && isOpenQuestionItem(item.question)) continue;
    if (withVisual && !hasVisualInQuestion(item.question)) continue;
    if (gradesSet && (typeof item.grade !== 'number' || !gradesSet.has(item.grade))) continue;
    if (sourcesSet && !sourcesSet.has((item.source ?? '').trim().toLowerCase())) continue;
    filtered.push(item);
  }

  if (typeof options.limit === 'number' && Number.isFinite(options.limit)) {
    const limit = Math.trunc(options.limit);
    if (limit <= 0) return [];
    return filtered.slice(0, limit);
  }

  return filtered;
}

async function readExistingBankRows(
  sql: SqlClient,
  allowMissingTable: boolean,
): Promise<Array<{ id: string; fingerprint: string | null }>> {
  try {
    return await sql<{ id: string; fingerprint: string | null }>`
      SELECT id, fingerprint FROM question_bank
    `;
  } catch (err) {
    if (allowMissingTable) {
      const code = (err as { code?: string })?.code;
      const msg = err instanceof Error ? err.message : String(err);
      if (code === '42P01' || /relation\s+"?question_bank"?\s+does not exist/i.test(msg)) {
        return [];
      }
    }
    throw err;
  }
}

async function readTotalCount(sql: SqlClient, allowMissingTable: boolean): Promise<number> {
  try {
    const rows = await sql<{ cnt: number | string }>`SELECT COUNT(*)::int AS cnt FROM question_bank`;
    return Number(rows[0]?.cnt ?? 0);
  } catch (err) {
    if (allowMissingTable) {
      const code = (err as { code?: string })?.code;
      const msg = err instanceof Error ? err.message : String(err);
      if (code === '42P01' || /relation\s+"?question_bank"?\s+does not exist/i.test(msg)) {
        return 0;
      }
    }
    throw err;
  }
}

/**
 * Imports validated `StarterBankItem[]` into `question_bank` in parameterized multi-row chunks.
 * Automatically runs migrations (unless `dryRun: true`) and enforces idempotency on both
 * `id` and the partial unique index `fingerprint` across PostgreSQL 16 and PGlite.
 */
export async function importBankItems(
  sql: SqlClient,
  items: readonly ImportableBankItem[],
  options: ImportBankOptions = {},
): Promise<ImportBankResult> {
  const startedAt = Date.now();
  const batchSize = clampBatchSize(options.batchSize);
  const upsert = Boolean(options.upsert);
  const dryRun = Boolean(options.dryRun);
  const ownerId = options.ownerId ?? null;

  const filtered = filterBankItems(items, options);

  if (!dryRun) {
    await runMigrations(sql);
  }

  const existingRows = await readExistingBankRows(sql, dryRun);
  const existingIds = new Map<string, string | null>();
  const existingByFingerprint = new Map<string, string>();
  for (const row of existingRows) {
    const fp = normalizeFingerprint(row.fingerprint);
    existingIds.set(row.id, fp);
    if (fp && !existingByFingerprint.has(fp)) {
      existingByFingerprint.set(fp, row.id);
    }
  }

  const seenTargetIds = new Set<string>();
  const seenBatchFingerprints = new Map<string, string>();
  const planned: PlannedWrite[] = [];
  const warnings: string[] = [];

  let skippedId = 0;
  let skippedFingerprint = 0;

  for (const item of filtered) {
    const id = item.id.trim();
    const fp = normalizeFingerprint(item.fingerprint);

    // 1. Deduplicate within the incoming batch itself
    if (seenTargetIds.has(id)) {
      skippedId += 1;
      continue;
    }
    if (fp && seenBatchFingerprints.has(fp)) {
      skippedFingerprint += 1;
      continue;
    }

    const idExistsInDb = existingIds.has(id);
    const fpOwnerInDb = fp ? existingByFingerprint.get(fp) : undefined;

    if (!upsert) {
      if (idExistsInDb) {
        skippedId += 1;
        continue;
      }
      if (fpOwnerInDb) {
        skippedFingerprint += 1;
        continue;
      }

      seenTargetIds.add(id);
      if (fp) seenBatchFingerprints.set(fp, id);
      planned.push({
        item,
        targetId: id,
        fingerprint: fp,
        isUpdate: false,
        matchedByFingerprint: false,
      });
      continue;
    }

    // Upsert mode
    if (idExistsInDb) {
      if (fpOwnerInDb && fpOwnerInDb !== id) {
        skippedFingerprint += 1;
        warnings.push(
          `Пропуск ${id}: отпечаток ${fp} уже принадлежит другой записи ${fpOwnerInDb}.`,
        );
        continue;
      }
      seenTargetIds.add(id);
      if (fp) seenBatchFingerprints.set(fp, id);
      planned.push({
        item,
        targetId: id,
        fingerprint: fp,
        isUpdate: true,
        matchedByFingerprint: false,
      });
      continue;
    }

    if (fpOwnerInDb) {
      // Same fingerprint already exists in DB under a different ID: update that row cleanly without 23505
      if (seenTargetIds.has(fpOwnerInDb)) {
        skippedFingerprint += 1;
        warnings.push(
          `Пропуск ${id}: запись ${fpOwnerInDb} с тем же отпечатком уже обновляется в этом батче.`,
        );
        continue;
      }
      seenTargetIds.add(fpOwnerInDb);
      if (fp) seenBatchFingerprints.set(fp, fpOwnerInDb);
      planned.push({
        item,
        targetId: fpOwnerInDb,
        fingerprint: fp,
        isUpdate: true,
        matchedByFingerprint: true,
      });
      continue;
    }

    // Brand new row in upsert mode
    seenTargetIds.add(id);
    if (fp) seenBatchFingerprints.set(fp, id);
    planned.push({
      item,
      targetId: id,
      fingerprint: fp,
      isUpdate: false,
      matchedByFingerprint: false,
    });
  }

  if (dryRun) {
    let wouldInsert = 0;
    let wouldUpdate = 0;
    let updatedByFingerprint = 0;
    for (const entry of planned) {
      if (entry.isUpdate) {
        wouldUpdate += 1;
        if (entry.matchedByFingerprint) updatedByFingerprint += 1;
      } else {
        wouldInsert += 1;
      }
    }
    const totalInDb = await readTotalCount(sql, true);
    return {
      readCount: items.length,
      filteredCount: filtered.length,
      inserted: wouldInsert,
      updated: wouldUpdate,
      updatedByFingerprint,
      skippedId,
      skippedFingerprint,
      totalInDb,
      chunksExecuted: 0,
      batchSize,
      dryRun: true,
      elapsedMs: Date.now() - startedAt,
      warnings,
    };
  }

  const rawExec = sql.unsafe ?? sql.query;
  if (typeof rawExec !== 'function') {
    throw new Error('SQL-клиент не поддерживает параметризованные запросы (sql.unsafe / sql.query).');
  }

  const supportsTextbookCols = await hasTextbookAttributionColumns(sql);
  const COLS_PER_ROW = supportsTextbookCols ? 14 : 11;
  let inserted = 0;
  let updated = 0;
  let updatedByFingerprint = 0;
  let chunksExecuted = 0;

  for (let offset = 0; offset < planned.length; offset += batchSize) {
    const chunk = planned.slice(offset, offset + batchSize);
    const placeholders: string[] = [];
    const params: unknown[] = [];

    for (let i = 0; i < chunk.length; i += 1) {
      const entry = chunk[i];
      const item = entry.item;
      const base = i * COLS_PER_ROW;
      placeholders.push(
        supportsTextbookCols
          ? `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}::jsonb, $${base + 5}::smallint, $${base + 6}, $${base + 7}::jsonb, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11}, $${base + 12}, $${base + 13}, $${base + 14})`
          : `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}::jsonb, $${base + 5}::smallint, $${base + 6}, $${base + 7}::jsonb, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11})`,
      );
      const questionPayload: HomeworkQuestion =
        entry.targetId !== item.question.id
          ? { ...item.question, id: entry.targetId }
          : item.question;

      params.push(
        entry.targetId,
        item.topic,
        item.difficulty,
        JSON.stringify(questionPayload),
        item.grade ?? null,
        item.subject ?? '',
        JSON.stringify(item.tags ?? []),
        item.source ?? '',
        entry.fingerprint,
        Boolean(item.verified),
        ownerId,
      );
      if (supportsTextbookCols) {
        params.push(
          normalizeNullableText(item.textbookId, 80, true),
          normalizeNullableText(item.sectionRef, 200),
          normalizeNullableText(item.exerciseNumber, 60),
        );
      }
    }

    const colList = supportsTextbookCols
      ? 'id, topic, difficulty, question, grade, subject, tags, source, fingerprint, verified, created_by, textbook_id, section_ref, exercise_number'
      : 'id, topic, difficulty, question, grade, subject, tags, source, fingerprint, verified, created_by';
    const updateCols = supportsTextbookCols
      ? `  topic = EXCLUDED.topic,
  difficulty = EXCLUDED.difficulty,
  question = EXCLUDED.question,
  grade = EXCLUDED.grade,
  subject = EXCLUDED.subject,
  tags = EXCLUDED.tags,
  source = EXCLUDED.source,
  fingerprint = EXCLUDED.fingerprint,
  verified = EXCLUDED.verified,
  textbook_id = EXCLUDED.textbook_id,
  section_ref = EXCLUDED.section_ref,
  exercise_number = EXCLUDED.exercise_number,
  updated_at = now()`
      : `  topic = EXCLUDED.topic,
  difficulty = EXCLUDED.difficulty,
  question = EXCLUDED.question,
  grade = EXCLUDED.grade,
  subject = EXCLUDED.subject,
  tags = EXCLUDED.tags,
  source = EXCLUDED.source,
  fingerprint = EXCLUDED.fingerprint,
  verified = EXCLUDED.verified,
  updated_at = now()`;

    const queryText = upsert
      ? `INSERT INTO question_bank (${colList})
VALUES ${placeholders.join(', ')}
ON CONFLICT (id) DO UPDATE SET
${updateCols}
RETURNING id`
      : `INSERT INTO question_bank (${colList})
VALUES ${placeholders.join(', ')}
ON CONFLICT DO NOTHING
RETURNING id`;

    const returned = await rawExec<{ id: string }>(queryText, params);
    chunksExecuted += 1;

    if (upsert) {
      const returnedSet = new Set(returned.map((r) => r.id));
      for (const entry of chunk) {
        if (!returnedSet.has(entry.targetId)) continue;
        if (entry.isUpdate) {
          updated += 1;
          if (entry.matchedByFingerprint) updatedByFingerprint += 1;
        } else {
          inserted += 1;
        }
      }
    } else {
      inserted += returned.length;
      const concurrentSkips = chunk.length - returned.length;
      if (concurrentSkips > 0) {
        skippedId += concurrentSkips;
      }
    }
  }

  const totalInDb = await readTotalCount(sql, false);

  return {
    readCount: items.length,
    filteredCount: filtered.length,
    inserted,
    updated,
    updatedByFingerprint,
    skippedId,
    skippedFingerprint,
    totalInDb,
    chunksExecuted,
    batchSize,
    dryRun: false,
    elapsedMs: Date.now() - startedAt,
    warnings,
  };
}

interface ParsedImportArgs {
  positional: string[];
  flags: Record<string, string | boolean>;
}

export function parseImportCliArgs(argv: string[]): ParsedImportArgs {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      flags.help = true;
      continue;
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
        continue;
      }
      const key = arg.slice(2);
      if (key === 'db') {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('-')) {
          flags.db = next;
          i += 1;
        } else {
          flags.db = true;
        }
        continue;
      }
      if (VALUE_FLAGS.has(key) && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) {
        flags[key] = argv[++i];
      } else {
        flags[key] = true;
      }
      continue;
    }
    positional.push(arg);
  }

  return { positional, flags };
}

function getStringFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const value = flags[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function getPositiveIntFlag(
  flags: Record<string, string | boolean>,
  key: string,
): number | undefined {
  const raw = getStringFlag(flags, key);
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`Флаг --${key} должен быть положительным целым числом (получено: ${raw}).`);
  }
  return parsed;
}

function printImportHelp(): void {
  console.log(`Импорт банка заданий AnyMath в PostgreSQL или PGlite

Использование:
  bun scripts/bank/import.ts [путь/к/valid-bank.json] [опции]
  bun scripts/bank/cli.ts import [путь/к/valid-bank.json] [опции]

Опции:
  --file <path>        Путь к JSON-файлу банка (по умолчанию library/bank-staging/valid-bank.json)
  --library-dir <dir>  Каталог library/ (или переменная ANYMATH_LIBRARY_DIR)
  --verified-only      Импортировать только задания с verified: true
  --auto-only          Исключить задания типа open
  --with-visual        Импортировать только задания с полем question.visual
  --grades <spec>      Фильтр по классам (например 5-11 или 7,8,9)
  --source <name>      Фильтр по источнику (например sdamgia, textbook_ocr, problems_ru)
  --limit <N>          Ограничить число импортируемых заданий после фильтрации
  --batch-size <N>     Размер батча INSERT (по умолчанию 200, диапазон 1..500)
  --upsert             Обновлять существующие записи (по умолчанию пропуск по id и fingerprint)
  --dry-run            Проверить файл и фильтры без записи в БД (с --db или --pglite покажет план вставки)
  --db [url]           Проверить план в БД при --dry-run или переопределить DATABASE_URL
  --pglite <dir>       Локальный каталог PGlite (например .dev/pgdata) вместо PostgreSQL
  --env-file <file>    Дополнительный .env-файл для чтения DATABASE_URL`);
}

async function openPgliteClient(dirPath: string): Promise<ManagedSqlClient> {
  const resolved = path.resolve(dirPath);
  mkdirSync(resolved, { recursive: true });
  const mod = (await import('@electric-sql/pglite')) as {
    PGlite: new (dataDir: string) => PgliteLike & { waitReady: Promise<void> };
  };
  const db = new mod.PGlite(resolved);
  await db.waitReady;
  return createPgliteSql(db);
}

function resolveInputFilePath(
  positional: string[],
  flags: Record<string, string | boolean>,
  env: EnvRecord,
): string {
  const explicit = getStringFlag(flags, 'file') || getStringFlag(flags, 'in') || positional[0];
  if (explicit) return path.resolve(explicit);
  const libDir = getStringFlag(flags, 'library-dir') || env.ANYMATH_LIBRARY_DIR?.trim() || 'library';
  return path.resolve(libDir, 'bank-staging', 'valid-bank.json');
}

export async function runImportCli(argv: string[] = process.argv.slice(2)): Promise<number> {
  const startedAt = Date.now();
  const { positional, flags } = parseImportCliArgs(argv);

  if (flags.help) {
    printImportHelp();
    return 0;
  }

  const env = loadLessonEnv({ envFile: getStringFlag(flags, 'env-file') });
  const filePath = resolveInputFilePath(positional, flags, env);

  if (!existsSync(filePath)) {
    console.error(`Файл банка заданий не найден: ${filePath}`);
    return 1;
  }

  const items = loadStarterBank(filePath);
  const verifiedOnly = Boolean(flags['verified-only']);
  const autoOnly = Boolean(flags['auto-only']);
  const withVisual = Boolean(flags['with-visual']);
  const grades = getStringFlag(flags, 'grades');
  const source = getStringFlag(flags, 'source');
  const limit = getPositiveIntFlag(flags, 'limit');
  const batchSize = clampBatchSize(getPositiveIntFlag(flags, 'batch-size'));
  const upsert = Boolean(flags.upsert);
  const dryRun = Boolean(flags['dry-run']);
  const pgliteDir = getStringFlag(flags, 'pglite');
  const dbFlag = flags.db;
  const explicitDbUrl = typeof dbFlag === 'string' && dbFlag.trim() ? dbFlag.trim() : undefined;

  const filterOpts: BankImportFilterOptions = {
    verifiedOnly,
    autoOnly,
    withVisual,
    grades,
    source,
    limit,
  };

  // Pure offline dry-run when neither --pglite nor --db is specified
  if (dryRun && !pgliteDir && !dbFlag) {
    const filtered = filterBankItems(items, filterOpts);
    const verifiedCount = filtered.filter((item) => item.verified === true).length;
    const visualCount = filtered.filter((item) => hasVisualInQuestion(item.question)).length;
    const autoCount = filtered.filter((item) => !isOpenQuestionItem(item.question)).length;
    const plannedChunks = filtered.length === 0 ? 0 : Math.ceil(filtered.length / batchSize);
    const elapsedMs = Date.now() - startedAt;

    console.log(
      `[dry-run] Проверка банка (${path.relative(process.cwd(), filePath) || filePath}) без подключения к БД:`,
    );
    console.log(
      `  Прочитано: ${items.length}, после фильтров: ${filtered.length} (verified=${verifiedCount}, автопроверка=${autoCount}, с иллюстрациями=${visualCount}).`,
    );
    console.log(
      `  Режим: ${upsert ? 'upsert' : 'insert (пропуск существующих)'}, размер батча: ${batchSize}, батчей: ${plannedChunks}, время: ${elapsedMs} мс.`,
    );
    return 0;
  }

  let sql: ManagedSqlClient;
  if (pgliteDir) {
    sql = await openPgliteClient(pgliteDir);
  } else {
    const databaseUrl = explicitDbUrl || env.DATABASE_URL?.trim();
    if (!databaseUrl) {
      console.error(
        'DATABASE_URL не задан. Укажите его в окружении/.env.local, передайте --db <url> или используйте --pglite <dir>.',
      );
      return 1;
    }
    const pool = createPool(databaseUrl);
    sql = createSql(pool);
  }

  try {
    const result = await importBankItems(sql, items, {
      ...filterOpts,
      batchSize,
      upsert,
      dryRun,
    });

    const prefix = result.dryRun ? '[dry-run] План импорта банка' : 'Импорт банка завершён';
    const actionLabel = result.dryRun
      ? `к вставке=${result.inserted}, к обновлению=${result.updated}`
      : `добавлено=${result.inserted}, обновлено=${result.updated}`;
    const fpMatchSuffix =
      result.updatedByFingerprint > 0
        ? ` (из них по fingerprint=${result.updatedByFingerprint})`
        : '';

    console.log(
      `${prefix} (${path.relative(process.cwd(), filePath) || filePath}): прочитано=${result.readCount}, после фильтров=${result.filteredCount}, ${actionLabel}${fpMatchSuffix}, пропущено по id=${result.skippedId}, пропущено по fingerprint=${result.skippedFingerprint}, всего в БД=${result.totalInDb}, время=${result.elapsedMs} мс.`,
    );

    if (result.warnings.length > 0) {
      console.warn(`Предупреждения (${result.warnings.length}):`);
      for (const warning of result.warnings.slice(0, 20)) {
        console.warn(`  - ${warning}`);
      }
      if (result.warnings.length > 20) {
        console.warn(`  ... и ещё ${result.warnings.length - 20}`);
      }
    }

    return 0;
  } finally {
    await sql.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runImportCli()
    .then((code) => {
      process.exit(code);
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
