#!/usr/bin/env bun
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveNotesDir } from '../../server/shared/content-paths.ts';
import {
  DEFAULT_CURRICULUM_PATH,
  filterCurriculumLessons,
  loadCurriculum,
  parseGradeSpec,
  resolveSuggestedInteractive,
  summarizeCurriculum,
  validateCurriculumIntegrity,
  type CurriculumFilter,
} from './curriculum.ts';
import { loadLessonEnv } from './env.ts';
import { loadBatchState, runGenerationBatch } from './generate.ts';
import {
  createLlmProvider,
  DEFAULT_FREE_MODELS,
  DEFAULT_LOCAL_BASE_URL,
  OpenRouterProvider,
} from './providers.ts';
import {
  DEFAULT_RAG_DB_PATH,
  DEFAULT_VOYAGE_EMBED_MODEL,
  DEFAULT_VOYAGE_RERANK_MODEL,
  LessonRagStore,
  type RagMode,
} from './rag.ts';
import { syncCurriculumMetadata, type SyncMetaItemResult } from './sync-meta.ts';
import { validateLessonMarkdown } from './validate.ts';

const DEFAULT_STATE_PATH = path.join('.dev', 'lesson-pipeline-state.json');

interface ParsedCliArgs {
  command: string;
  positional: string[];
  flags: Record<string, string | boolean>;
}

export function parseCliArgs(argv: string[]): ParsedCliArgs {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  let command = '';

  const valueFlags = new Set([
    'grade',
    'subject',
    'topic',
    'id',
    'limit',
    'concurrency',
    'provider',
    'model',
    'local-url',
    'rag',
    'embed-model',
    'rerank-model',
    'top-k',
    'library-dir',
    'notes-dir',
    'out-dir',
    'out-file',
    'db',
    'state-file',
    'curriculum',
    'env-file',
    'max-repairs',
    'min-words',
    'min-interactive',
    'max-tokens',
    'temperature',
  ]);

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
      if (valueFlags.has(key) && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) {
        flags[key] = argv[++i];
      } else {
        flags[key] = true;
      }
      continue;
    }
    if (!command) {
      command = arg;
    } else {
      positional.push(arg);
    }
  }

  return { command, positional, flags };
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

function buildFilterFromFlags(flags: Record<string, string | boolean>): CurriculumFilter {
  const gradeRaw = getStringFlag(flags, 'grade');
  const idRaw = getStringFlag(flags, 'id');
  return {
    grades: gradeRaw ? parseGradeSpec(gradeRaw) : undefined,
    subject: getStringFlag(flags, 'subject'),
    topic: getStringFlag(flags, 'topic'),
    ids: idRaw ? idRaw.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
    missingOnly: Boolean(flags['missing-only']),
  };
}

function printHelp(): void {
  console.log(`Конвейер генерации школьных уроков 5–11 классов (AnyMath)

Использование:
  bun scripts/lessons/cli.ts <команда> [опции]

Команды:
  plan        Показать учебный план 5–11 классов и отфильтрованные уроки
  index       Проиндексировать локальную библиотеку library/ в SQLite FTS5 (+ опционально --embed для Voyage)
  generate    Сгенерировать и провалидировать уроки в Markdown + KaTeX
  validate    Проверить готовые .md-файлы (KaTeX, plot/geometry, frontmatter, редактура)
  sync-meta   Обновить только topic, grade, subject и order в frontmatter существующих .md-уроков
  status      Показать статистику RAG-индекса, кэша Voyage, батч-статуса и дневной квоты OpenRouter

Общие опции фильтрации (plan, generate, sync-meta):
  --grade <5|7-9|5,6>       Фильтр по классу или диапазону классов (5–11)
  --subject <строка>        Фильтр по предмету (Математика, Алгебра, Геометрия, Вероятность, ОГЭ, ЕГЭ)
  --topic <строка>          Фильтр по теме или ключевому слову
  --id <id1,id2>            Выбор конкретных уроков по ID
  --missing-only            Только уроки, ещё не покрытые в content/notes/ и --out-dir
  --limit <N>               Максимум уроков за запуск

Опции RAG и путей:
  --library-dir <dir>       Путь к локальной библиотеке (по умолчанию ./library)
  --db <file>               Путь к SQLite-кэшу RAG (по умолчанию ${DEFAULT_RAG_DB_PATH})
  --rag <auto|bm25|voyage|hybrid>
                            Режим поиска по учебникам (auto: bm25 без VOYAGE_API_KEY, hybrid с ключом)
  --embed                   (для index) Предварительно рассчитать эмбеддинги Voyage AI в SQLite-кэш
  --embed-model <model>     Модель эмбеддингов Voyage (по умолчанию ${DEFAULT_VOYAGE_EMBED_MODEL})
  --rerank-model <model>    Модель реранкера Voyage (по умолчанию ${DEFAULT_VOYAGE_RERANK_MODEL})
  --notes-dir <dir>         Каталог существующих уроков для sync-meta (по умолчанию NOTES_DIR или content/notes)
  --out-dir <dir>           Каталог вывода уроков (по умолчанию NOTES_DIR или content/notes)
  --out-file <file>         Записать один урок в указанный путь (только для 1 урока)
  --env-file <file>         Дополнительный .env-файл (по умолчанию .env.local / .env)

Опции генерации и валидации:
  --provider <auto|openrouter|local>
                            Провайдер LLM (auto: openrouter при наличии OPENROUTER_API_KEY, иначе local)
  --model <id>              Модель (по умолчанию ${DEFAULT_FREE_MODELS[0]})
  --allow-paid              Разрешить платные модели OpenRouter (по умолчанию СТРОГО заблокированы)
  --local-url <url>         URL локального OpenAI-сервера (по умолчанию ${DEFAULT_LOCAL_BASE_URL})
  --concurrency <N>         Параллелизм батча (по умолчанию 1)
  --max-repairs <N>         Максимум автоисправлений при ошибках валидации (по умолчанию 2)
  --min-interactive <N>     Минимум интерактивных блоков (check/steps/explore/order/match/geometry-interactive)
  --no-interactive          Генерировать статичный конспект без интерактивных блоков
  --dry-run                 Показать план генерации без запросов к LLM и записи файлов
  --force                   Перезаписать уже существующие файлы в --out-dir
  --validate-only           (алиас команды validate) Проверить существующие .md-файлы без генерации`);
}

function collectMarkdownFilesForValidation(targetPath: string): string[] {
  const resolved = path.resolve(targetPath);
  if (!existsSync(resolved)) {
    throw new Error(`Путь для проверки не найден: ${resolved}`);
  }
  const stat = statSync(resolved);
  if (stat.isFile()) return [resolved];

  const out: string[] = [];
  function walk(dir: string): void {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name, 'en'),
    );
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && /\.md$/i.test(entry.name) && entry.name.toLowerCase() !== 'readme.md') {
        out.push(full);
      }
    }
  }
  walk(resolved);
  return out;
}

async function runValidateCommand(
  positional: string[],
  flags: Record<string, string | boolean>,
  defaultNotesDir: string,
): Promise<number> {
  const target = positional[0] || getStringFlag(flags, 'out-file') || getStringFlag(flags, 'out-dir') || defaultNotesDir;
  const minWords = getIntFlag(flags, 'min-words') ?? 70;
  const minInteractive = getIntFlag(flags, 'min-interactive') ?? 0;
  const files = collectMarkdownFilesForValidation(target);

  if (files.length === 0) {
    console.log(`Файлов .md не найдено в ${target}.`);
    return 0;
  }

  let passed = 0;
  let failed = 0;

  for (const file of files) {
    const raw = readFileSync(file, 'utf8');
    const res = validateLessonMarkdown(raw, { minWords, minInteractive });
    const displayPath = path.relative(process.cwd(), file) || file;
    if (res.ok) {
      passed += 1;
      console.log(
        `OK   ${displayPath} (${res.stats.wordCount} сл., формул: ${res.stats.mathCount}, схем: ${res.stats.diagramCount}, интерактивов: ${res.stats.interactiveCount})`,
      );
    } else {
      failed += 1;
      console.error(`FAIL ${displayPath}`);
      for (const err of res.errors) {
        console.error(`     - [${err.code}] ${err.message}`);
      }
    }
  }

  console.log(`\nПроверка завершена: пройдено ${passed}, с ошибками ${failed} из ${files.length}.`);
  return failed > 0 ? 1 : 0;
}

export async function runCli(argv: string[] = process.argv.slice(2)): Promise<number> {
  const { command: rawCommand, positional, flags } = parseCliArgs(argv);

  if (flags.help || (!rawCommand && !flags['validate-only'])) {
    printHelp();
    return 0;
  }

  const command = flags['validate-only'] ? 'validate' : rawCommand;
  const env = loadLessonEnv({ envFile: getStringFlag(flags, 'env-file') });
  const defaultNotesDir = resolveNotesDir(env);
  const outDir = getStringFlag(flags, 'out-dir') || defaultNotesDir;
  const libraryDir = getStringFlag(flags, 'library-dir') || path.resolve('library');
  const dbPath = getStringFlag(flags, 'db') || DEFAULT_RAG_DB_PATH;
  const stateFile = flags['no-state'] ? null : getStringFlag(flags, 'state-file') || DEFAULT_STATE_PATH;
  const curriculumPath = getStringFlag(flags, 'curriculum') || DEFAULT_CURRICULUM_PATH;

  if (command === 'validate') {
    return runValidateCommand(positional, flags, outDir);
  }

  if (command === 'sync-meta') {
    const manifest = loadCurriculum(curriculumPath);
    const integrityErrors = validateCurriculumIntegrity(manifest);
    if (integrityErrors.length > 0) {
      console.error(`Найдены ошибки в curriculum-5-11.json (${integrityErrors.length}):`);
      for (const e of integrityErrors.slice(0, 10)) console.error(`  - ${e}`);
      return 1;
    }

    const notesDir =
      positional[0] || getStringFlag(flags, 'notes-dir') || getStringFlag(flags, 'out-dir') || defaultNotesDir;
    if (!existsSync(path.resolve(notesDir))) {
      console.error(`Каталог уроков не найден: ${path.resolve(notesDir)}`);
      return 1;
    }

    const filter = buildFilterFromFlags(flags);
    let selected = filterCurriculumLessons(manifest.lessons, filter, { outDir: notesDir, notesDir });
    const limit = getIntFlag(flags, 'limit');
    if (limit !== undefined && limit > 0) {
      selected = selected.slice(0, limit);
    }

    const dryRun = Boolean(flags['dry-run']);
    const formatMetaDiff = (item: SyncMetaItemResult): string => {
      const diffs: string[] = [];
      if (item.previous) {
        if (item.previous.topic !== item.next.topic) {
          diffs.push(`topic: «${item.previous.topic}» -> «${item.next.topic}»`);
        }
        if (item.previous.grade !== item.next.grade) {
          diffs.push(`grade: ${item.previous.grade ?? '—'} -> ${item.next.grade}`);
        }
        if (item.previous.subject !== item.next.subject) {
          diffs.push(`subject: «${item.previous.subject}» -> «${item.next.subject}»`);
        }
        if (item.previous.order !== item.next.order) {
          diffs.push(`order: ${item.previous.order ?? '—'} -> ${item.next.order}`);
        }
      }
      return diffs.length > 0 ? diffs.join(', ') : 'форматирование YAML';
    };

    const summary = syncCurriculumMetadata({
      lessons: selected,
      notesDir,
      dryRun,
      onItem(item) {
        if (item.status === 'updated') {
          console.log(`UPD  ${item.relPath} (${formatMetaDiff(item)})`);
        } else if (item.status === 'dry_run') {
          console.log(`DRY  ${item.relPath} (${formatMetaDiff(item)})`);
        } else if (item.status === 'failed') {
          console.error(`FAIL ${item.relPath ?? item.lessonId}: ${item.error}`);
        }
      },
    });

    console.log(
      `\nСинхронизация метаданных (${dryRun ? 'dry-run, без записи' : 'запись выполнена'}): найдено файлов ${summary.matched} из ${summary.total}, ${dryRun ? `к обновлению ${summary.dryRun}` : `обновлено ${summary.updated}`}, без изменений ${summary.unchanged}, ещё не сгенерировано ${summary.missing}, ошибок ${summary.failed}.`,
    );
    return summary.failed > 0 ? 1 : 0;
  }

  if (command === 'plan') {
    const manifest = loadCurriculum(curriculumPath);
    const integrityErrors = validateCurriculumIntegrity(manifest);
    if (integrityErrors.length > 0) {
      console.error(`Найдены ошибки в curriculum-5-11.json (${integrityErrors.length}):`);
      for (const e of integrityErrors.slice(0, 10)) console.error(`  - ${e}`);
      return 1;
    }

    const filter = buildFilterFromFlags(flags);
    let filtered = filterCurriculumLessons(manifest.lessons, filter, { outDir, notesDir: defaultNotesDir });
    const limit = getIntFlag(flags, 'limit');
    if (limit !== undefined && limit > 0) filtered = filtered.slice(0, limit);

    const summary = summarizeCurriculum(filtered, outDir);
    console.log(`Учебный план 5–11 классов (версия ${manifest.schemaVersion}, дата ${manifest.generatedAt})`);
    console.log(
      `Показано уроков: ${summary.total} (покрыто базой: ${summary.existingCovered}, на диске: ${summary.generatedOnDisk}, осталось: ${summary.missing})`,
    );
    console.log(
      `Схемы: без диаграмм — ${summary.byVisual.none}, графики (plot) — ${summary.byVisual.plot}, чертежи (geometry) — ${summary.byVisual.geometry}`,
    );

    const gradeLine = Object.entries(summary.byGrade)
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([g, n]) => `${g} кл: ${n}`)
      .join(', ');
    if (gradeLine) console.log(`По классам: ${gradeLine}`);

    const subjectLine = Object.entries(summary.bySubject)
      .map(([s, n]) => `${s}: ${n}`)
      .join(' | ');
    if (subjectLine) console.log(`По предметам: ${subjectLine}`);

    const showList = Boolean(flags.list) || filtered.length <= 30 || Boolean(filter.grades || filter.subject || filter.topic || filter.ids);
    if (showList) {
      console.log('');
      for (const lesson of filtered) {
        const mark = lesson.existingNotePath ? '[есть]' : '[новый]';
        const vis = lesson.suggestedVisual === 'none' ? '' : ` [${lesson.suggestedVisual}]`;
        const inter = resolveSuggestedInteractive(lesson).join('+');
        console.log(`${mark} ${lesson.grade} кл | ${lesson.id} | ${lesson.title}${vis} {${inter}} -> ${lesson.targetPath}`);
      }
    } else {
      console.log('\nДобавьте --list или фильтры (--grade, --subject, --missing-only) для подробного списка.');
    }
    return 0;
  }

  if (command === 'index') {
    const store = new LessonRagStore(dbPath);
    try {
      const stats = store.indexLibrary({ libraryDir });
      console.log(
        `Индекс RAG обновлён (${dbPath}): просканировано ${stats.filesScanned}, проиндексировано ${stats.filesIndexed}, без изменений ${stats.filesSkippedUnchanged}, удалено ${stats.filesPruned}, всего фрагментов: ${stats.totalChunks}.`,
      );

      if (flags.embed) {
        const voyageKey = env.VOYAGE_API_KEY?.trim();
        if (!voyageKey) {
          console.error('Флаг --embed требует переменную окружения VOYAGE_API_KEY.');
          return 1;
        }
        const embedModel = getStringFlag(flags, 'embed-model') || DEFAULT_VOYAGE_EMBED_MODEL;
        const embedRes = await store.embedIndexedChunks({
          apiKey: voyageKey,
          baseUrl: env.VOYAGE_BASE_URL,
          model: embedModel,
        });
        console.log(
          `Эмбеддинги Voyage (${embedModel}): всего уникальных фрагментов ${embedRes.totalChunks}, новых вычислено ${embedRes.newlyEmbedded}, расход токенов: ${embedRes.usage.totalTokensUsed.toLocaleString('ru-RU')} / ${embedRes.usage.quotaTokens.toLocaleString('ru-RU')}.`,
        );
      }
      return 0;
    } finally {
      store.close();
    }
  }

  if (command === 'status') {
    if (existsSync(dbPath)) {
      const store = new LessonRagStore(dbPath);
      try {
        const chunks = store.getChunkCount();
        const embeds = store.getEmbeddingCount();
        const usage = store.getVoyageUsage();
        console.log(`RAG-индекс (${dbPath}): фрагментов ${chunks}, кэшированных эмбеддингов ${embeds}.`);
        console.log(
          `Voyage AI квота: использовано ${usage.totalTokensUsed.toLocaleString('ru-RU')} токенов (embed: ${usage.embedTokensUsed.toLocaleString('ru-RU')}, rerank: ${usage.rerankTokensUsed.toLocaleString('ru-RU')}), остаток из 200M: ${usage.remainingTokens.toLocaleString('ru-RU')}.`,
        );
      } finally {
        store.close();
      }
    } else {
      console.log(`RAG-индекс (${dbPath}) ещё не создан. Запустите: bun run lessons:index`);
    }

    if (stateFile && existsSync(stateFile)) {
      const state = loadBatchState(stateFile);
      const entries = Object.values(state.lessons);
      const okCount = entries.filter((e) => e.status === 'generated').length;
      const failCount = entries.filter((e) => e.status === 'failed').length;
      console.log(`Состояние генерации (${stateFile}): успешно ${okCount}, с ошибками ${failCount}, обновлено ${state.updatedAt}.`);
    } else {
      console.log('Состояние генерации: запусков пока не было.');
    }

    const openrouterKey = env.OPENROUTER_API_KEY?.trim();
    if (openrouterKey) {
      const orProvider = new OpenRouterProvider({ apiKey: openrouterKey });
      const quota = await orProvider.checkKeyQuota();
      if (quota) {
        console.log(
          `OpenRouter: free-tier=${quota.isFreeTier}, бесплатных запросов сегодня ${quota.freeDailyUsed ?? '?'} / ${quota.freeDailyLimit ?? '?'} (осталось ${quota.freeDailyRemaining ?? '?'}).`,
        );
      }
    } else {
      console.log('OpenRouter: OPENROUTER_API_KEY не задан (доступен локальный провайдер --provider local).');
    }
    return 0;
  }

  if (command === 'generate') {
    const manifest = loadCurriculum(curriculumPath);
    const filter = buildFilterFromFlags(flags);
    let selected = filterCurriculumLessons(manifest.lessons, filter, { outDir, notesDir: defaultNotesDir });

    const limit = getIntFlag(flags, 'limit');
    if (limit !== undefined && limit > 0) {
      selected = selected.slice(0, limit);
    }

    if (selected.length === 0) {
      console.log('По заданным фильтрам уроков для генерации не найдено.');
      return 0;
    }

    const dryRun = Boolean(flags['dry-run']);
    const allowPaid = Boolean(flags['allow-paid']);
    const providerChoice = (getStringFlag(flags, 'provider') || 'auto') as 'auto' | 'openrouter' | 'local';
    if (!['auto', 'openrouter', 'local'].includes(providerChoice)) {
      console.error(`Неизвестный --provider ${providerChoice}. Используйте auto, openrouter или local.`);
      return 1;
    }

    const ragMode = (getStringFlag(flags, 'rag') || 'auto') as RagMode;
    if (!['auto', 'bm25', 'voyage', 'hybrid'].includes(ragMode)) {
      console.error(`Неизвестный --rag ${ragMode}. Используйте auto, bm25, voyage или hybrid.`);
      return 1;
    }

    const outFile = getStringFlag(flags, 'out-file');
    if (outFile && selected.length > 1) {
      console.error('Флаг --out-file применим только к 1 уроку. Передайте --id <id> или --limit 1.');
      return 1;
    }

    let ragStore: LessonRagStore | null = null;
    if (!dryRun && existsSync(libraryDir)) {
      ragStore = new LessonRagStore(dbPath);
      if (ragStore.getChunkCount() === 0) {
        console.log(`Индексация локальной библиотеки ${libraryDir} в ${dbPath}...`);
        const idxStats = ragStore.indexLibrary({ libraryDir });
        console.log(`Проиндексировано файлов: ${idxStats.filesIndexed}, фрагментов: ${idxStats.totalChunks}.`);
      }
    }

    const provider = createLlmProvider({
      provider: providerChoice,
      openrouterApiKey: env.OPENROUTER_API_KEY,
      openrouterBaseUrl: env.OPENROUTER_BASE_URL,
      localBaseUrl: getStringFlag(flags, 'local-url') || env.LOCAL_LLM_BASE_URL,
      localApiKey: env.LOCAL_LLM_API_KEY,
      model: getStringFlag(flags, 'model') || env.LESSON_LLM_MODEL,
      allowPaid,
    });

    try {
      const summary = await runGenerationBatch({
        lessons: selected,
        provider,
        ragStore,
        ragMode,
        voyageApiKey: env.VOYAGE_API_KEY,
        voyageBaseUrl: env.VOYAGE_BASE_URL,
        voyageEmbedModel: getStringFlag(flags, 'embed-model') || env.VOYAGE_EMBED_MODEL,
        voyageRerankModel: getStringFlag(flags, 'rerank-model') || env.VOYAGE_RERANK_MODEL,
        topK: getIntFlag(flags, 'top-k') ?? 8,
        outDir,
        outFile,
        stateFile: outFile ? null : stateFile,
        force: Boolean(flags.force),
        dryRun,
        concurrency: getIntFlag(flags, 'concurrency') ?? 1,
        model: getStringFlag(flags, 'model') || env.LESSON_LLM_MODEL,
        temperature: getNumberFlag(flags, 'temperature'),
        maxTokens: getIntFlag(flags, 'max-tokens'),
        maxRepairPasses: getIntFlag(flags, 'max-repairs') ?? 2,
        minWords: getIntFlag(flags, 'min-words') ?? 160,
        interactive: !Boolean(flags['no-interactive']),
        minInteractive: getIntFlag(flags, 'min-interactive'),
        onProgress(ev) {
          const prefix = `[${ev.index}/${ev.total}]`;
          if (ev.status === 'starting') {
            console.log(`${prefix} Генерация: ${ev.lesson.id} — ${ev.lesson.title}`);
          } else if (ev.status === 'dry_run') {
            console.log(`${prefix} [dry-run] ${ev.lesson.id} -> ${ev.targetPath}`);
          } else if (ev.status === 'skipped') {
            console.log(`${prefix} Пропущен (уже есть): ${ev.lesson.id}`);
          } else if (ev.status === 'generated' && ev.result) {
            console.log(
              `${prefix} Готово: ${ev.lesson.id} (${ev.result.model}, попыток: ${ev.result.attempts}, слов: ${ev.result.validation.stats.wordCount}, формул: ${ev.result.validation.stats.mathCount}, схем: ${ev.result.validation.stats.diagramCount}, интерактивов: ${ev.result.validation.stats.interactiveCount}, стоимость: $${ev.result.cost.toFixed(6)}) -> ${ev.targetPath}`,
            );
          } else if (ev.status === 'failed') {
            console.error(`${prefix} Ошибка ${ev.lesson.id}: ${ev.error}`);
          }
        },
      });

      const sec = (summary.elapsedMs / 1000).toFixed(1);
      console.log(
        `\nИтог (${sec} с): сгенерировано ${summary.generated}, пропущено ${summary.skipped}, ошибок ${summary.failed}${summary.dryRun ? `, dry-run ${summary.dryRun}` : ''}. Токены: prompt=${summary.totalPromptTokens}, completion=${summary.totalCompletionTokens}, reasoning=${summary.totalReasoningTokens}, стоимость=$${summary.totalCost.toFixed(6)}.`,
      );
      return summary.failed > 0 ? 1 : 0;
    } finally {
      ragStore?.close();
    }
  }

  console.error(`Неизвестная команда: ${command}. Запустите с --help для справки.`);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runCli()
    .then((code) => {
      process.exit(code);
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
