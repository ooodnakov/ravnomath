#!/usr/bin/env bun
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isQuestionGroup, type HomeworkQuestion } from '../../lib.ts';
import { loadLessonEnv, type EnvRecord } from '../lessons/env.ts';
import { runImportCli } from './import.ts';
import {
  LLM_PROVIDER_PRESETS,
  normalizeCandidates,
  type BankLlmProviderName,
} from './normalize.ts';
import {
  isEnrichedBankRecord,
  type BankOutputItem,
  type EnrichedBankRecord,
  type RejectedBankRecord,
  type StagedCandidate,
} from './schema.ts';
import { validateBankBatch } from './validate.ts';

interface ParsedCliArgs {
  command: string;
  positional: string[];
  flags: Record<string, string | boolean>;
  rawSubArgs: string[];
}

const VALUE_FLAGS = new Set([
  'in',
  'input',
  'out',
  'out-dir',
  'library-dir',
  'figures',
  'cleanup-overrides',
  'provider',
  'base-url',
  'api-key',
  'model',
  'batch-size',
  'concurrency',
  'limit',
  'checkpoint',
  'env-file',
  'curriculum',
  'starter-bank',
  'temperature',
  'max-retries',
]);

export function parseBankCliArgs(argv: string[]): ParsedCliArgs {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  let command = '';
  let commandIndex = -1;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!command && !arg.startsWith('-')) {
      command = arg;
      commandIndex = i;
      break;
    }
    if (arg === '-h' || arg === '--help') {
      flags.help = true;
    }
  }

  const rawSubArgs = commandIndex >= 0 ? argv.slice(commandIndex + 1) : [];

  for (let i = 0; i < rawSubArgs.length; i += 1) {
    const arg = rawSubArgs[i];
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
      if (VALUE_FLAGS.has(key) && rawSubArgs[i + 1] !== undefined && !rawSubArgs[i + 1].startsWith('--')) {
        flags[key] = rawSubArgs[++i];
      } else {
        flags[key] = true;
      }
      continue;
    }
    positional.push(arg);
  }

  return { command, positional, flags, rawSubArgs };
}

function getStringFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const v = flags[key];
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function getIntFlag(flags: Record<string, string | boolean>, key: string): number | undefined {
  const s = getStringFlag(flags, key);
  if (s === undefined) return undefined;
  const n = Number(s);
  if (!Number.isInteger(n)) {
    throw new Error(`Флаг --${key} должен быть целым числом (получено: ${s}).`);
  }
  return n;
}

function getNumberFlag(flags: Record<string, string | boolean>, key: string): number | undefined {
  const s = getStringFlag(flags, key);
  if (s === undefined) return undefined;
  const n = Number(s);
  if (!Number.isFinite(n)) {
    throw new Error(`Флаг --${key} должен быть числом (получено: ${s}).`);
  }
  return n;
}

export function resolvePythonExecutable(cwd = process.cwd(), env: EnvRecord = process.env): string {
  const configured = env.ANYMATH_PYTHON?.trim();
  if (configured && existsSync(path.resolve(cwd, configured))) {
    return path.resolve(cwd, configured);
  }

  const candidates = [
    path.resolve(cwd, '.venv', 'Scripts', 'python.exe'),
    path.resolve(cwd, '.venv', 'bin', 'python'),
    path.resolve(cwd, '..', 'anymath', '.venv', 'Scripts', 'python.exe'),
    path.resolve(cwd, '..', 'anymath', '.venv', 'bin', 'python'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return process.platform === 'win32' ? 'python' : 'python3';
}

function resolveLibraryDir(flags: Record<string, string | boolean>, env: EnvRecord): string {
  const explicit = getStringFlag(flags, 'library-dir') || env.ANYMATH_LIBRARY_DIR?.trim();
  return path.resolve(explicit || 'library');
}

function printHelp(): void {
  console.log(`Конвейер банка заданий AnyMath (5–11 классы)

Использование:
  bun scripts/bank/cli.ts <команда> [опции]

Команды:
  extract   Запустить scripts/bank/extract_candidates.py (все флаги передаются напрямую)
  verify    Запустить scripts/bank/verify_sympy.py (все флаги передаются напрямую)
  normalize Нормализовать и провалидировать verified.jsonl (детерминированно или через LLM)
  validate  Проверить любой JSON/JSONL-файл банка заданий строгим шлюзом AnyMath
  stats     Показать статистику по источникам, классам, предметам, темам, типам, иллюстрациям и сложности
  import    Загрузить валидный JSON банка заданий в PostgreSQL или PGlite батчами

Опции normalize:
  --in <file>               Входной verified.jsonl (по умолчанию <lib>/bank-staging/verified.jsonl)
  --out <file>              Путь к выходному valid-bank.json (соседние файлы пишутся рядом)
  --out-dir <dir>           Каталог вывода (по умолчанию <lib>/bank-staging)
  --library-dir <dir>       Каталог library/ (или переменная ANYMATH_LIBRARY_DIR)
  --figures <file>          Путь к figures-converted.jsonl (автозагрузка из <lib>/bank-staging/figures-converted.jsonl, если файл существует)
  --no-figures              Отключить автозагрузку figures-converted.jsonl
  --cleanup-overrides <f>   Путь к llm-cleanup-overrides.jsonl (автозагрузка из <lib>/bank-staging/llm-cleanup-overrides.jsonl)
  --no-cleanup-overrides    Отключить автозагрузку llm-cleanup-overrides.jsonl
  --deterministic-only      Собрать банк без вызовов LLM-API
  --include-needs-cleanup   (с --deterministic-only) Включить кандидатов с needs_llm_math_cleanup
  --provider <name>         Провайдер: ${Object.keys(LLM_PROVIDER_PRESETS).join(', ')}
  --base-url <url>          Переопределение URL OpenAI-совместимого API (или LLM_BASE_URL)
  --api-key <key>           API-ключ (или LLM_API_KEY / ключ провайдера в .env)
  --model <id>              Модель (или LLM_MODEL)
  --batch-size <N>          Размер батча LLM (по умолчанию 8)
  --concurrency <N>         Параллелизм запросов LLM (по умолчанию 2)
  --limit <N>               Ограничить количество обрабатываемых кандидатов
  --resume                  Продолжить с checkpoint JSONL
  --checkpoint <file>       Путь к checkpoint JSONL (по умолчанию <out-dir>/normalize-checkpoint.jsonl)
  --dry-run                 Оценить токены и стоимость в USD/RUB без вызовов API
  --env-file <file>         Дополнительный .env-файл`);
}

function runPythonStage(scriptRelPath: string, forwardedArgs: string[], env: EnvRecord): number {
  const scriptAbs = path.resolve(scriptRelPath);
  if (!existsSync(scriptAbs)) {
    console.error(`Скрипт Python не найден: ${scriptAbs}`);
    return 1;
  }
  const pythonExe = resolvePythonExecutable(process.cwd(), env);
  const mergedEnv: NodeJS.ProcessEnv = { ...process.env };
  for (const [key, val] of Object.entries(env)) {
    if (val !== undefined) mergedEnv[key] = val;
  }
  const proc = spawnSync(pythonExe, [scriptAbs, ...forwardedArgs], {
    stdio: 'inherit',
    env: mergedEnv,
  });
  if (proc.error) {
    console.error(`Не удалось запустить ${pythonExe}: ${proc.error.message}`);
    return 1;
  }
  return proc.status ?? 1;
}

export function readJsonlLines<T = unknown>(filePath: string): T[] {
  const raw = readFileSync(filePath, 'utf8');
  const out: T[] = [];
  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    try {
      out.push(JSON.parse(trimmed) as T);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Ошибка разбора JSONL в ${filePath}:${i + 1}: ${msg}`);
    }
  }
  return out;
}

function loadBankRecordsFromFile(filePath: string): unknown[] {
  const resolved = path.resolve(filePath);
  if (!existsSync(resolved)) {
    throw new Error(`Файл не найден: ${resolved}`);
  }
  if (/\.jsonl$/i.test(resolved)) {
    return readJsonlLines(resolved);
  }
  const raw = readFileSync(resolved, 'utf8');
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error(`Файл ${resolved} должен содержать JSON-массив заданий или иметь расширение .jsonl.`);
  }
  return parsed;
}

function formatBreakdown(title: string, map: Record<string, number>, maxEntries = 30): string[] {
  const entries = Object.entries(map).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ru'));
  if (entries.length === 0) return [];
  const lines = [`${title}:`];
  const shown = entries.slice(0, maxEntries);
  for (const [key, count] of shown) {
    lines.push(`  - ${key}: ${count}`);
  }
  if (entries.length > shown.length) {
    lines.push(`  ... и ещё ${entries.length - shown.length}`);
  }
  return lines;
}

function collectQuestionVisualKinds(question: HomeworkQuestion | undefined): string[] {
  if (!question || typeof question !== 'object') return [];
  const kinds: string[] = [];
  if (question.visual && typeof question.visual.kind === 'string' && question.visual.kind.trim()) {
    kinds.push(question.visual.kind.trim());
  }
  if (isQuestionGroup(question) && Array.isArray(question.subquestions)) {
    for (const sub of question.subquestions) {
      if (sub?.visual && typeof sub.visual.kind === 'string' && sub.visual.kind.trim()) {
        kinds.push(sub.visual.kind.trim());
      }
    }
  }
  return kinds;
}

function computeVisualStats(items: readonly BankOutputItem[]): {
  withVisual: number;
  byVisualKind: Record<string, number>;
} {
  let withVisual = 0;
  const byVisualKind: Record<string, number> = {};
  for (const item of items) {
    const kinds = collectQuestionVisualKinds(item.question);
    if (kinds.length > 0) {
      withVisual += 1;
      for (const kind of kinds) {
        bump(byVisualKind, kind);
      }
    }
  }
  return { withVisual, byVisualKind };
}

async function runNormalizeCommand(
  positional: string[],
  flags: Record<string, string | boolean>,
  env: EnvRecord,
): Promise<number> {
  const libraryDir = resolveLibraryDir(flags, env);
  const inputFile = path.resolve(
    getStringFlag(flags, 'in') ||
      getStringFlag(flags, 'input') ||
      positional[0] ||
      path.join(libraryDir, 'bank-staging', 'verified.jsonl'),
  );
  const outFileFlag = getStringFlag(flags, 'out');
  const outDir = path.resolve(
    getStringFlag(flags, 'out-dir') ||
      (outFileFlag ? path.dirname(path.resolve(outFileFlag)) : path.join(libraryDir, 'bank-staging')),
  );
  const validBankPath = outFileFlag ? path.resolve(outFileFlag) : path.join(outDir, 'valid-bank.json');

  if (!existsSync(inputFile)) {
    console.error(`Входной файл кандидатов не найден: ${inputFile}`);
    return 1;
  }

  const noFigures = Boolean(flags['no-figures']);
  const explicitFigures = getStringFlag(flags, 'figures');
  const defaultFiguresPath = path.join(libraryDir, 'bank-staging', 'figures-converted.jsonl');
  let figuresPath: string | undefined;
  if (!noFigures) {
    if (explicitFigures) {
      const resolvedFigures = path.resolve(explicitFigures);
      if (!existsSync(resolvedFigures)) {
        console.error(`Файл конвертированных рисунков не найден: ${resolvedFigures}`);
        return 1;
      }
      figuresPath = resolvedFigures;
    } else if (existsSync(defaultFiguresPath)) {
      figuresPath = defaultFiguresPath;
    }
  }

  const noCleanupOverrides = Boolean(flags['no-cleanup-overrides']);
  const explicitCleanupOverrides = getStringFlag(flags, 'cleanup-overrides');
  const defaultCleanupOverridesPath = path.join(
    libraryDir,
    'bank-staging',
    'llm-cleanup-overrides.jsonl',
  );
  let cleanupOverridesPath: string | undefined;
  if (!noCleanupOverrides) {
    if (explicitCleanupOverrides) {
      const resolvedOverrides = path.resolve(explicitCleanupOverrides);
      if (!existsSync(resolvedOverrides)) {
        console.error(`Файл исправлений LLM-очистки не найден: ${resolvedOverrides}`);
        return 1;
      }
      cleanupOverridesPath = resolvedOverrides;
    } else if (existsSync(defaultCleanupOverridesPath)) {
      cleanupOverridesPath = defaultCleanupOverridesPath;
    }
  }

  const candidates = readJsonlLines<StagedCandidate>(inputFile);
  const deterministicOnly = Boolean(flags['deterministic-only']);
  const includeNeedsCleanup = Boolean(flags['include-needs-cleanup']);
  const dryRun = Boolean(flags['dry-run']);
  const resume = Boolean(flags.resume);
  const checkpointPath =
    getStringFlag(flags, 'checkpoint') || path.join(outDir, 'normalize-checkpoint.jsonl');

  const providerRaw = getStringFlag(flags, 'provider') as BankLlmProviderName | undefined;
  const result = await normalizeCandidates(candidates, {
    deterministicOnly,
    includeNeedsCleanup,
    figuresPath,
    cleanupOverridesPath,
    provider: providerRaw,
    baseUrl: getStringFlag(flags, 'base-url'),
    apiKey: getStringFlag(flags, 'api-key'),
    model: getStringFlag(flags, 'model'),
    envFile: getStringFlag(flags, 'env-file'),
    env,
    batchSize: getIntFlag(flags, 'batch-size'),
    concurrency: getIntFlag(flags, 'concurrency'),
    limit: getIntFlag(flags, 'limit'),
    resume,
    checkpointPath: resume || !deterministicOnly ? checkpointPath : undefined,
    dryRun,
    maxRetries: getIntFlag(flags, 'max-retries'),
    temperature: getNumberFlag(flags, 'temperature'),
    curriculumPath: getStringFlag(flags, 'curriculum'),
    starterBankPath: getStringFlag(flags, 'starter-bank'),
    onBatchComplete(info) {
      console.log(
        `[батч ${info.batchIndex + 1}/${info.totalBatches}] готово: ${info.produced} (токены: prompt=${info.promptTokens}, completion=${info.completionTokens})`,
      );
    },
  });

  if (dryRun && result.dryRunEstimate) {
    const est = result.dryRunEstimate;
    console.log(`Оценка dry-run (без вызовов API):`);
    console.log(`  Провайдер: ${est.provider} (${est.baseUrl})`);
    console.log(`  Модель: ${est.model}`);
    console.log(
      `  Кандидатов после фильтра: ${est.candidateCount} (из кэша: ${est.alreadyCheckpointed}, к отправке: ${est.pendingCount}, батчей по ${est.batchSize}: ${est.batchCount})`,
    );
    console.log(
      `  Оценка токенов: prompt ~ ${est.estimatedPromptTokens.toLocaleString('ru-RU')}, completion ~ ${est.estimatedCompletionTokens.toLocaleString('ru-RU')}`,
    );
    console.log(
      `  Оценка стоимости: ~$${est.estimatedUsd.toFixed(4)} (~${est.estimatedRub.toFixed(2)} руб.)`,
    );
    return 0;
  }

  const validation = validateBankBatch(result.records);
  mkdirSync(outDir, { recursive: true });

  const filteredRejected: RejectedBankRecord[] = result.filtered.map((f) => ({
    candidate_id: f.candidate_id,
    id: f.candidate_id,
    reasons: [
      {
        code: `prefilter_${f.reason}`,
        message: `Отфильтрован до нормализации: ${f.reason}.`,
      },
    ],
  }));
  const allRejected: RejectedBankRecord[] = [...filteredRejected, ...validation.rejected];

  const validEnrichedPath = path.join(outDir, 'valid-enriched.jsonl');
  const rejectedPath = path.join(outDir, 'rejected.jsonl');
  const statsPath = path.join(outDir, 'bank-stats.json');

  mkdirSync(path.dirname(validBankPath), { recursive: true });
  writeFileSync(validBankPath, `${JSON.stringify(validation.valid, null, 2)}\n`, 'utf8');
  writeFileSync(
    validEnrichedPath,
    validation.enrichedValid.map((r) => JSON.stringify(r)).join('\n') +
      (validation.enrichedValid.length > 0 ? '\n' : ''),
    'utf8',
  );
  writeFileSync(
    rejectedPath,
    allRejected.map((r) => JSON.stringify(r)).join('\n') + (allRejected.length > 0 ? '\n' : ''),
    'utf8',
  );

  const filteredByReason: Record<string, number> = {};
  for (const f of result.filtered) {
    filteredByReason[f.reason] = (filteredByReason[f.reason] ?? 0) + 1;
  }

  const visualStats = computeVisualStats(validation.valid);

  const bankStats = {
    generatedAt: new Date().toISOString(),
    mode: result.mode,
    inputFile,
    ...(figuresPath ? { figuresFile: figuresPath } : {}),
    inputCandidates: candidates.length,
    filteredOut: result.filtered.length,
    filteredByReason,
    resumedFromCheckpoint: result.resumedCount,
    normalized: result.records.length,
    valid: validation.summary.valid,
    withVisual: visualStats.withVisual,
    byVisualKind: visualStats.byVisualKind,
    rejectedByGate: validation.summary.rejected,
    totalRejected: allRejected.length,
    promptTokens: result.promptTokens,
    completionTokens: result.completionTokens,
    errors: result.errors,
    summary: {
      ...validation.summary,
      withVisual: visualStats.withVisual,
      byVisualKind: visualStats.byVisualKind,
    },
  };
  writeFileSync(statsPath, `${JSON.stringify(bankStats, null, 2)}\n`, 'utf8');

  console.log(
    `Нормализация (${result.mode}) завершена: вход=${candidates.length}, отфильтровано=${result.filtered.length}, валидно=${validation.summary.valid} (verified=${validation.summary.verified}, с иллюстрациями=${visualStats.withVisual}), отклонено шлюзом=${validation.summary.rejected}.`,
  );
  for (const line of formatBreakdown('По типам', validation.summary.byType)) console.log(line);
  for (const line of formatBreakdown('По видам иллюстраций', visualStats.byVisualKind)) {
    console.log(line);
  }
  if (result.promptTokens > 0 || result.completionTokens > 0) {
    console.log(`Токены LLM: prompt=${result.promptTokens}, completion=${result.completionTokens}.`);
  }
  console.log(`Файлы записаны: ${validBankPath}, valid-enriched.jsonl, rejected.jsonl, bank-stats.json.`);

  if (result.errors.length > 0) {
    console.error(`Ошибки батчей (${result.errors.length}):`);
    for (const err of result.errors.slice(0, 10)) {
      console.error(`  - ${err}`);
    }
  }

  return validation.summary.valid === 0 && result.errors.length > 0 ? 1 : 0;
}

function runValidateCommand(positional: string[], flags: Record<string, string | boolean>, env: EnvRecord): number {
  const libraryDir = resolveLibraryDir(flags, env);
  const target =
    positional[0] ||
    getStringFlag(flags, 'in') ||
    path.join(libraryDir, 'bank-staging', 'valid-bank.json');

  const records = loadBankRecordsFromFile(target);
  const result = validateBankBatch(records);
  const visualStats = computeVisualStats(result.valid);

  console.log(
    `Проверка ${path.relative(process.cwd(), path.resolve(target)) || target}: всего=${result.summary.total}, валидно=${result.summary.valid} (verified=${result.summary.verified}, с иллюстрациями=${visualStats.withVisual}), отклонено=${result.summary.rejected}.`,
  );
  for (const line of formatBreakdown('По типам', result.summary.byType)) console.log(line);
  for (const line of formatBreakdown('По видам иллюстраций', visualStats.byVisualKind)) {
    console.log(line);
  }
  for (const line of formatBreakdown('По сложности', result.summary.byDifficulty as Record<string, number>)) {
    console.log(line);
  }

  if (result.rejected.length > 0) {
    for (const line of formatBreakdown('Причины отклонения', result.summary.byReason)) {
      console.error(line);
    }
    console.error(`Примеры отклонённых заданий (первые ${Math.min(20, result.rejected.length)}):`);
    for (const rej of result.rejected.slice(0, 20)) {
      const details = rej.reasons.map((r) => `[${r.code}] ${r.message}`).join('; ');
      console.error(`  - ${rej.id}: ${details}`);
    }
    return 1;
  }

  return 0;
}

interface StatsBuckets {
  total: number;
  verified: number;
  withVisual: number;
  byVisualKind: Record<string, number>;
  bySource: Record<string, number>;
  byGrade: Record<string, number>;
  bySubject: Record<string, number>;
  byTopic: Record<string, number>;
  byType: Record<string, number>;
  byDifficulty: Record<string, number>;
  byTag: Record<string, number>;
}

function bump(map: Record<string, number>, key: string): void {
  map[key] = (map[key] ?? 0) + 1;
}

function computeStatsFromRecords(records: readonly unknown[]): StatsBuckets {
  const buckets: StatsBuckets = {
    total: records.length,
    verified: 0,
    withVisual: 0,
    byVisualKind: {},
    bySource: {},
    byGrade: {},
    bySubject: {},
    byTopic: {},
    byType: {},
    byDifficulty: {},
    byTag: {},
  };

  for (const entry of records) {
    if (isEnrichedBankRecord(entry)) {
      const rec = entry as EnrichedBankRecord;
      if (rec.item.verified || rec.meta.sympy_status === 'verified') buckets.verified += 1;
      const visualKinds = collectQuestionVisualKinds(rec.item.question);
      if (visualKinds.length > 0) {
        buckets.withVisual += 1;
        for (const kind of visualKinds) bump(buckets.byVisualKind, kind);
      }
      bump(buckets.bySource, rec.item.source || rec.meta.source || 'unknown');
      const g =
        rec.item.grade !== null && rec.item.grade !== undefined
          ? String(rec.item.grade)
          : rec.meta.grade !== null && rec.meta.grade !== undefined
            ? String(rec.meta.grade)
            : rec.meta.grades.length > 0
              ? rec.meta.grades.join(',')
              : 'unknown';
      bump(buckets.byGrade, g);
      bump(buckets.bySubject, rec.item.subject || rec.meta.subject || 'unknown');
      bump(buckets.byTopic, rec.item.topic || 'unknown');
      const qType = isQuestionGroup(rec.item.question) ? 'group' : rec.item.question?.type || 'unknown';
      bump(buckets.byType, qType);
      bump(buckets.byDifficulty, String(rec.item.difficulty ?? 'unknown'));
      for (const tag of rec.item.tags ?? []) bump(buckets.byTag, tag);
      continue;
    }

    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const obj = entry as Record<string, unknown>;
      if (obj.question && typeof obj.question === 'object') {
        const item = obj as unknown as BankOutputItem;
        if (item.verified) buckets.verified += 1;
        const visualKinds = collectQuestionVisualKinds(item.question);
        if (visualKinds.length > 0) {
          buckets.withVisual += 1;
          for (const kind of visualKinds) bump(buckets.byVisualKind, kind);
        }
        bump(buckets.bySource, item.source || 'bank_json');
        bump(buckets.byGrade, typeof item.grade === 'number' ? String(item.grade) : 'unknown');
        bump(buckets.bySubject, item.subject || 'unknown');
        bump(buckets.byTopic, item.topic || 'unknown');
        const qType = isQuestionGroup(item.question) ? 'group' : item.question.type || 'unknown';
        bump(buckets.byType, qType);
        bump(buckets.byDifficulty, String(item.difficulty ?? 'unknown'));
        for (const tag of item.tags ?? []) bump(buckets.byTag, tag);
        continue;
      }
      // StagedCandidate JSONL fallback
      const cand = obj as unknown as Partial<StagedCandidate>;
      if (cand.sympy_status === 'verified') buckets.verified += 1;
      if (cand.visual && typeof cand.visual.kind === 'string' && cand.visual.kind.trim()) {
        buckets.withVisual += 1;
        bump(buckets.byVisualKind, cand.visual.kind.trim());
      }
      bump(buckets.bySource, String(cand.source || 'unknown'));
      const g =
        typeof cand.grade === 'number'
          ? String(cand.grade)
          : Array.isArray(cand.grades) && cand.grades.length > 0
            ? cand.grades.join(',')
            : 'unknown';
      bump(buckets.byGrade, g);
      bump(buckets.bySubject, String(cand.subject || 'unknown'));
      bump(buckets.byTopic, String(cand.topic_hint || 'unknown'));
      bump(buckets.byType, String(cand.inferred_type || 'unknown'));
      bump(buckets.byDifficulty, String(cand.difficulty_hint ?? 'unknown'));
    }
  }

  return buckets;
}

function runStatsCommand(positional: string[], flags: Record<string, string | boolean>, env: EnvRecord): number {
  const libraryDir = resolveLibraryDir(flags, env);
  const candidates = [
    positional[0],
    getStringFlag(flags, 'in'),
    path.join(libraryDir, 'bank-staging', 'valid-enriched.jsonl'),
    path.join(libraryDir, 'bank-staging', 'valid-bank.json'),
    path.join(libraryDir, 'bank-staging', 'bank-stats.json'),
  ].filter((p): p is string => Boolean(p));

  const target = candidates.find((p) => existsSync(path.resolve(p)));
  if (!target) {
    console.error(`Файл для статистики не найден. Проверены: ${candidates.join(', ')}`);
    return 1;
  }

  const resolved = path.resolve(target);
  let stats: StatsBuckets;

  if (/\.jsonl$/i.test(resolved)) {
    stats = computeStatsFromRecords(readJsonlLines(resolved));
  } else {
    const parsed: unknown = JSON.parse(readFileSync(resolved, 'utf8'));
    if (Array.isArray(parsed)) {
      stats = computeStatsFromRecords(parsed);
    } else if (
      parsed &&
      typeof parsed === 'object' &&
      'summary' in parsed &&
      parsed.summary &&
      typeof parsed.summary === 'object'
    ) {
      const root = parsed as Record<string, unknown>;
      const s = root.summary as Record<string, unknown>;
      stats = {
        total: Number(s.valid ?? s.total ?? 0),
        verified: Number(s.verified ?? 0),
        withVisual: Number(s.withVisual ?? root.withVisual ?? 0),
        byVisualKind:
          ((s.byVisualKind ?? root.byVisualKind) as Record<string, number>) ?? {},
        bySource: (s.bySource as Record<string, number>) ?? {},
        byGrade: (s.byGrade as Record<string, number>) ?? {},
        bySubject: (s.bySubject as Record<string, number>) ?? {},
        byTopic: (s.byTopic as Record<string, number>) ?? {},
        byType: (s.byType as Record<string, number>) ?? {},
        byDifficulty: (s.byDifficulty as Record<string, number>) ?? {},
        byTag: (s.byTag as Record<string, number>) ?? {},
      };
    } else {
      console.error(`Неизвестный формат файла статистики: ${resolved}`);
      return 1;
    }
  }

  if (flags.json) {
    console.log(JSON.stringify(stats, null, 2));
    return 0;
  }

  const maxTopics = flags['all-topics'] ? 1000 : 30;
  console.log(
    `Статистика банка (${path.relative(process.cwd(), resolved) || resolved}): всего заданий ${stats.total} (verified=${stats.verified}, с иллюстрациями=${stats.withVisual})`,
  );
  for (const block of [
    formatBreakdown('По источникам', stats.bySource),
    formatBreakdown('По классам', stats.byGrade),
    formatBreakdown('По предметам', stats.bySubject),
    formatBreakdown('По тегам', stats.byTag),
    formatBreakdown('По типам', stats.byType),
    formatBreakdown('По видам иллюстраций', stats.byVisualKind),
    formatBreakdown('По сложности', stats.byDifficulty),
    formatBreakdown('По темам', stats.byTopic, maxTopics),
  ]) {
    for (const line of block) console.log(line);
  }

  return 0;
}

export async function runBankCli(argv: string[] = process.argv.slice(2)): Promise<number> {
  const { command, positional, flags, rawSubArgs } = parseBankCliArgs(argv);

  if (
    !command ||
    (flags.help && command !== 'extract' && command !== 'verify' && command !== 'import')
  ) {
    printHelp();
    return 0;
  }

  if (command === 'import') {
    return runImportCli(rawSubArgs);
  }

  const env = loadLessonEnv({ envFile: getStringFlag(flags, 'env-file') });

  if (command === 'extract') {
    return runPythonStage(path.join('scripts', 'bank', 'extract_candidates.py'), rawSubArgs, env);
  }

  if (command === 'verify') {
    return runPythonStage(path.join('scripts', 'bank', 'verify_sympy.py'), rawSubArgs, env);
  }

  if (command === 'normalize') {
    return runNormalizeCommand(positional, flags, env);
  }

  if (command === 'validate') {
    return runValidateCommand(positional, flags, env);
  }

  if (command === 'stats') {
    return runStatsCommand(positional, flags, env);
  }

  console.error(`Неизвестная команда: ${command}. Запустите с --help для справки.`);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runBankCli()
    .then((code) => {
      process.exit(code);
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
