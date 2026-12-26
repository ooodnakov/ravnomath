import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { HomeworkQuestion } from '../lib.ts';
import { runBankCli } from '../scripts/bank/cli.ts';
import {
  filterBankItems,
  importBankItems,
  parseGradesSpec,
  runImportCli,
} from '../scripts/bank/import.ts';
import {
  normalizeCandidates,
  type ConvertedFigureRecord,
} from '../scripts/bank/normalize.ts';
import {
  computePromptFingerprint,
  type BankOutputItem,
  type StagedCandidate,
} from '../scripts/bank/schema.ts';
import { validateBankBatch } from '../scripts/bank/validate.ts';
import type { StarterBankItem } from '../server/modules/bank-seed.ts';
import { resolveDisposableSmokeConfig } from '../scripts/postgres-smoke.ts';
import { createMigratedTestDb } from './helpers/db.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '..');
const tempDirs: string[] = [];

function makeTempDir(prefix = 'anymath-bank-import-'): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function makeBankItem(index: number, overrides: Partial<StarterBankItem> = {}): StarterBankItem {
  const id = overrides.id ?? `qb-synth-${String(index).padStart(4, '0')}`;
  const topic = overrides.topic ?? 'Выражения и линейные уравнения';
  const defaultQuestion: HomeworkQuestion = {
    id,
    type: 'number',
    topic,
    prompt: `Решите уравнение $2x + ${index} = ${index + 8}$.`,
    answer: 4,
    hint: 'Перенесите свободный член в правую часть и разделите на $2$.',
    solution: `Вычтем $${index}$ из обеих частей: $2x = 8$, откуда $x = 4$.`,
  };
  return {
    id,
    topic,
    difficulty: overrides.difficulty ?? ((index % 5) + 1),
    grade: overrides.grade === undefined ? (5 + (index % 7)) : overrides.grade,
    subject: overrides.subject ?? (index % 2 === 0 ? 'Алгебра' : 'Геометрия'),
    tags: overrides.tags ?? (index % 3 === 0 ? ['ОГЭ'] : ['ВПР 7']),
    source: overrides.source ?? (index % 2 === 0 ? 'sdamgia' : 'textbook_ocr'),
    fingerprint: overrides.fingerprint === undefined ? `fp-synth-${String(index).padStart(4, '0')}` : overrides.fingerprint,
    verified: overrides.verified ?? (index % 2 === 0),
    question: overrides.question ?? defaultQuestion,
  };
}

function makeCandidate(overrides: Partial<StagedCandidate> = {}): StagedCandidate {
  const prompt = overrides.prompt ?? 'Решите уравнение $2x + 6 = 14$.';
  return {
    candidate_id: overrides.candidate_id ?? 'cand-fig-1',
    fingerprint: overrides.fingerprint ?? computePromptFingerprint(prompt),
    source: overrides.source ?? 'sdamgia',
    source_id: overrides.source_id ?? 'sdamgia-oge',
    source_ref: overrides.source_ref ?? 'Тип 15 № 1001',
    url: overrides.url ?? null,
    grade: overrides.grade === undefined ? 9 : overrides.grade,
    grades: overrides.grades ?? [9],
    subject: overrides.subject ?? 'Геометрия',
    exam: overrides.exam ?? 'oge',
    topic_hint: overrides.topic_hint ?? 'Треугольники',
    difficulty_hint: overrides.difficulty_hint ?? 2,
    exercise_number: overrides.exercise_number ?? '1001',
    sub_label: overrides.sub_label ?? null,
    parent_prompt: overrides.parent_prompt ?? null,
    prompt,
    raw_answer: overrides.raw_answer ?? '6',
    options: overrides.options ?? null,
    hint: overrides.hint ?? null,
    solution: overrides.solution ?? null,
    has_figure: overrides.has_figure ?? true,
    has_dirty_ocr: overrides.has_dirty_ocr ?? false,
    needs_llm_math_cleanup: overrides.needs_llm_math_cleanup ?? false,
    inferred_type: overrides.inferred_type === undefined ? 'number' : overrides.inferred_type,
    normalized_answer: overrides.normalized_answer === undefined ? 6 : overrides.normalized_answer,
    variables: overrides.variables ?? [],
    sympy_status: overrides.sympy_status ?? 'verified',
    sympy_note: overrides.sympy_note ?? null,
    sympy_computed: overrides.sympy_computed ?? '6',
  };
}

function captureConsoleLogs(): { logs: string[]; restore: () => void } {
  const logs: string[] = [];
  const origLog = console.log;
  const origWarn = console.warn;
  console.log = (...args: unknown[]) => {
    logs.push(args.map((a) => String(a)).join(' '));
  };
  console.warn = (...args: unknown[]) => {
    logs.push(args.map((a) => String(a)).join(' '));
  };
  return {
    logs,
    restore: () => {
      console.log = origLog;
      console.warn = origWarn;
    },
  };
}

function stripPathsFromLog(output: string, rawPaths: string[]): string {
  const candidates = new Set<string>();
  for (const raw of rawPaths) {
    if (!raw) continue;
    const resolved = path.resolve(raw);
    const relative = path.relative(process.cwd(), resolved);
    for (const variant of [raw, resolved, relative]) {
      if (variant) {
        candidates.add(variant);
        candidates.add(variant.replace(/\\/g, '/'));
      }
    }
  }
  let sanitized = output;
  for (const needle of [...candidates].sort((a, b) => b.length - a.length)) {
    sanitized = sanitized.split(needle).join('<tmp-path>');
  }
  return sanitized;
}

describe('batched question bank importer (PGlite)', () => {
  test('imports 460 synthetic items in chunks, persists all rich metadata/visual/solution columns, and is idempotent on re-run', async () => {
    const { db, sql } = await createMigratedTestDb();
    try {
      const items: StarterBankItem[] = Array.from({ length: 460 }, (_, idx) => {
        const i = idx + 1;
        if (i === 1) {
          return makeBankItem(i, {
            id: 'qb-visual-0001',
            grade: 8,
            subject: 'Геометрия',
            tags: ['ОГЭ', 'Треугольники'],
            source: 'sdamgia',
            fingerprint: 'fp-visual-0001',
            verified: true,
            question: {
              id: 'qb-visual-0001',
              type: 'number',
              topic: 'Треугольники',
              prompt: 'Найдите площадь треугольника $ABC$, изображённого на рисунке.',
              answer: 6,
              hint: 'Используйте формулу половины произведения основания на высоту.',
              solution: 'Основание равно $4$, высота равна $3$, поэтому $S = \\frac{1}{2} \\cdot 4 \\cdot 3 = 6$.',
              visual: {
                kind: 'geometry',
                spec: 'point: A 0 0\npoint: B 4 0\npoint: C 2 3\npolygon: A B C fill',
                alt: 'Треугольник ABC',
                caption: 'Чертёж треугольника $ABC$',
              },
            },
          });
        }
        if (i === 2) {
          return makeBankItem(i, {
            id: 'qb-null-grade-0002',
            grade: null,
            fingerprint: null,
            verified: false,
            source: 'problems_ru',
          });
        }
        return makeBankItem(i);
      });

      const first = await importBankItems(sql, items, { batchSize: 200 });
      expect(first.readCount).toBe(460);
      expect(first.filteredCount).toBe(460);
      expect(first.inserted).toBe(460);
      expect(first.updated).toBe(0);
      expect(first.skippedId).toBe(0);
      expect(first.skippedFingerprint).toBe(0);
      expect(first.chunksExecuted).toBe(3); // 200 + 200 + 60
      expect(first.totalInDb).toBe(460);
      expect(first.warnings).toEqual([]);

      // Verify all columns persisted accurately on the visual + solution row
      const visualRows = await sql<{
        id: string;
        topic: string;
        difficulty: number;
        grade: number | null;
        subject: string;
        tags: string[];
        source: string;
        fingerprint: string | null;
        verified: boolean;
        question: HomeworkQuestion;
      }>`
        SELECT id, topic, difficulty, grade, subject, tags, source, fingerprint, verified, question
        FROM question_bank
        WHERE id = 'qb-visual-0001'
      `;
      expect(visualRows).toHaveLength(1);
      const row = visualRows[0];
      expect(row.grade).toBe(8);
      expect(row.subject).toBe('Геометрия');
      expect(row.tags).toEqual(['ОГЭ', 'Треугольники']);
      expect(row.source).toBe('sdamgia');
      expect(row.fingerprint).toBe('fp-visual-0001');
      expect(row.verified).toBe(true);
      expect(row.question.visual?.kind).toBe('geometry');
      expect(row.question.visual?.caption).toBe('Чертёж треугольника $ABC$');
      expect(row.question.solution).toContain('S = \\frac{1}{2}');

      // Verify nullable grade and fingerprint row persisted cleanly
      const nullRows = await sql<{ grade: number | null; fingerprint: string | null; verified: boolean }>`
        SELECT grade, fingerprint, verified FROM question_bank WHERE id = 'qb-null-grade-0002'
      `;
      expect(nullRows).toHaveLength(1);
      expect(nullRows[0].grade).toBeNull();
      expect(nullRows[0].fingerprint).toBeNull();
      expect(nullRows[0].verified).toBe(false);

      // Idempotent re-run without upsert inserts 0 rows
      const second = await importBankItems(sql, items, { batchSize: 200 });
      expect(second.inserted).toBe(0);
      expect(second.updated).toBe(0);
      expect(second.skippedId).toBe(460);
      expect(second.skippedFingerprint).toBe(0);
      expect(second.chunksExecuted).toBe(0);
      expect(second.totalInDb).toBe(460);
    } finally {
      await db.close();
    }
  });

  test('supports --upsert row updates and handles duplicate fingerprints across IDs and within batches without 23505 errors', async () => {
    const { db, sql } = await createMigratedTestDb();
    try {
      const initial: StarterBankItem[] = [
        makeBankItem(1, {
          id: 'qb-orig-1',
          topic: 'Функции и графики',
          difficulty: 2,
          grade: 9,
          fingerprint: 'fp-shared-001',
          verified: false,
          tags: ['ОГЭ'],
        }),
        makeBankItem(2, {
          id: 'qb-orig-2',
          topic: 'Квадратные уравнения',
          difficulty: 3,
          grade: 8,
          fingerprint: 'fp-owned-by-2',
          verified: false,
        }),
      ];

      const r1 = await importBankItems(sql, initial);
      expect(r1.inserted).toBe(2);
      expect(r1.totalInDb).toBe(2);

      // 1. Without --upsert, incoming item with DIFFERENT id but SAME fingerprint is skipped cleanly
      const dupFpDifferentId = makeBankItem(99, {
        id: 'qb-renamed-1',
        topic: 'Функции и графики',
        fingerprint: 'fp-shared-001',
        verified: true,
        question: {
          id: 'qb-renamed-1',
          type: 'number',
          topic: 'Функции и графики',
          prompt: 'Найдите значение функции $y = x^2$ при $x = 3$.',
          answer: 9,
          visual: {
            kind: 'plot',
            spec: 'x: -4..4\ny: -1..10\nfn: x^2 "y = x^2"',
            alt: 'Парабола y = x^2',
          },
        },
      });
      const rSkip = await importBankItems(sql, [dupFpDifferentId], { upsert: false });
      expect(rSkip.inserted).toBe(0);
      expect(rSkip.updated).toBe(0);
      expect(rSkip.skippedFingerprint).toBe(1);
      expect(rSkip.totalInDb).toBe(2);

      // 2. Dry-run with --upsert computes exact plan without mutating DB
      const dryPlan = await importBankItems(sql, [dupFpDifferentId], { upsert: true, dryRun: true });
      expect(dryPlan.dryRun).toBe(true);
      expect(dryPlan.inserted).toBe(0);
      expect(dryPlan.updated).toBe(1);
      expect(dryPlan.updatedByFingerprint).toBe(1);
      expect(dryPlan.totalInDb).toBe(2);

      const beforeUpsert = await sql<{ verified: boolean; question: HomeworkQuestion }>`
        SELECT verified, question FROM question_bank WHERE id = 'qb-orig-1'
      `;
      expect(beforeUpsert[0].verified).toBe(false);
      expect(beforeUpsert[0].question.visual).toBeUndefined();

      // 3. Live --upsert updates existing row by matched fingerprint cleanly (zero 23505)
      //    AND also updates qb-orig-2 by matching id,
      //    AND safely skips an in-batch duplicate fingerprint AND a cross-row fingerprint collision!
      const upsertBatch: StarterBankItem[] = [
        dupFpDifferentId,
        makeBankItem(2, {
          id: 'qb-orig-2',
          topic: 'Квадратные уравнения',
          difficulty: 4,
          grade: 8,
          fingerprint: 'fp-owned-by-2',
          verified: true,
          tags: ['ОГЭ', 'Алгебра'],
        }),
        // In-batch duplicate of a brand-new fingerprint: first inserts, second skips cleanly
        makeBankItem(3, { id: 'qb-new-3a', fingerprint: 'fp-batch-dup' }),
        makeBankItem(4, { id: 'qb-new-3b', fingerprint: 'fp-batch-dup' }),
      ];

      const rUpsert = await importBankItems(sql, upsertBatch, { upsert: true, batchSize: 10 });
      expect(rUpsert.inserted).toBe(1);
      expect(rUpsert.updated).toBe(2);
      expect(rUpsert.updatedByFingerprint).toBe(1);
      expect(rUpsert.skippedFingerprint).toBe(1);
      expect(rUpsert.totalInDb).toBe(3);

      const updated1 = await sql<{
        id: string;
        verified: boolean;
        fingerprint: string;
        question: HomeworkQuestion;
      }>`
        SELECT id, verified, fingerprint, question FROM question_bank WHERE id = 'qb-orig-1'
      `;
      expect(updated1).toHaveLength(1);
      expect(updated1[0].verified).toBe(true);
      expect(updated1[0].question.id).toBe('qb-orig-1');
      expect(updated1[0].question.visual?.kind).toBe('plot');

      const updated2 = await sql<{ difficulty: number; verified: boolean; tags: string[] }>`
        SELECT difficulty, verified, tags FROM question_bank WHERE id = 'qb-orig-2'
      `;
      expect(updated2[0].difficulty).toBe(4);
      expect(updated2[0].verified).toBe(true);
      expect(updated2[0].tags).toEqual(['ОГЭ', 'Алгебра']);

      // 4. Attempting to update qb-orig-1 with a fingerprint owned by qb-orig-2 skips with warning (zero 23505)
      const conflictingUpdate = makeBankItem(1, {
        id: 'qb-orig-1',
        fingerprint: 'fp-owned-by-2',
      });
      const rConflict = await importBankItems(sql, [conflictingUpdate], { upsert: true });
      expect(rConflict.updated).toBe(0);
      expect(rConflict.skippedFingerprint).toBe(1);
      expect(rConflict.warnings.length).toBe(1);
      expect(rConflict.totalInDb).toBe(3);
    } finally {
      await db.close();
    }
  });

  test('filters by --verified-only, --auto-only, --with-visual, --grades, --source, and --limit (API + CLI)', async () => {
    expect([...parseGradesSpec('5-11')]).toEqual([5, 6, 7, 8, 9, 10, 11]);
    expect([...parseGradesSpec('7,8,9')]).toEqual([7, 8, 9]);
    expect([...parseGradesSpec('5-6, 10-11')]).toEqual([5, 6, 10, 11]);
    expect(() => parseGradesSpec('4-7')).toThrow();
    expect(() => parseGradesSpec('9-7')).toThrow();
    expect(() => parseGradesSpec('abc')).toThrow();

    const pool: StarterBankItem[] = [
      makeBankItem(1, {
        id: 'qb-f-1',
        grade: 7,
        source: 'sdamgia',
        verified: true,
        question: {
          id: 'qb-f-1',
          type: 'number',
          topic: 'Треугольники',
          prompt: 'Найдите длину отрезка $AB$ на рисунке.',
          answer: 5,
          visual: {
            kind: 'geometry',
            spec: 'point: A 0 0\npoint: B 5 0\nsegment: A B',
          },
        },
      }),
      makeBankItem(2, {
        id: 'qb-f-2',
        grade: 8,
        source: 'sdamgia',
        verified: true,
        question: {
          id: 'qb-f-2',
          type: 'open',
          topic: 'Треугольники',
          prompt: 'Докажите равенство треугольников на рисунке.',
          rubric: '2 балла за полное доказательство.',
          maxPoints: 2,
          visual: {
            kind: 'geometry',
            spec: 'point: A 0 0\npoint: B 4 0\npoint: C 2 3\npolygon: A B C',
          },
        },
      }),
      makeBankItem(3, {
        id: 'qb-f-3',
        grade: 9,
        source: 'textbook_ocr',
        verified: false,
        question: {
          id: 'qb-f-3',
          type: 'number',
          topic: 'Неравенства',
          prompt: 'Найдите наименьшее целое решение $x > 2$.',
          answer: 3,
          visual: {
            kind: 'numberline',
            spec: 'range: -2..6\ninterval: (2..+inf)',
          },
        },
      }),
      makeBankItem(4, {
        id: 'qb-f-4',
        grade: 10,
        source: 'problems_ru',
        verified: true,
        question: {
          id: 'qb-f-4',
          type: 'fraction',
          topic: 'Вероятность',
          prompt: 'Найдите вероятность события.',
          answer: '1/4',
        },
      }),
      makeBankItem(5, {
        id: 'qb-f-5',
        grade: 7,
        source: 'sdamgia',
        verified: true,
        question: {
          id: 'qb-f-5',
          type: 'group',
          topic: 'Уравнения',
          prompt: 'Решите подзадания:',
          subquestions: [
            { id: 'qb-f-5-a', type: 'number', prompt: 'Найдите $2+2$.', answer: 4 },
            { id: 'qb-f-5-b', type: 'open', prompt: 'Обоснуйте ответ.', rubric: '1 балл.' },
          ],
        },
      }),
    ];

    expect(filterBankItems(pool, { verifiedOnly: true }).map((i) => i.id)).toEqual([
      'qb-f-1',
      'qb-f-2',
      'qb-f-4',
      'qb-f-5',
    ]);
    expect(filterBankItems(pool, { autoOnly: true }).map((i) => i.id)).toEqual([
      'qb-f-1',
      'qb-f-3',
      'qb-f-4',
    ]);
    expect(filterBankItems(pool, { withVisual: true }).map((i) => i.id)).toEqual([
      'qb-f-1',
      'qb-f-2',
      'qb-f-3',
    ]);
    expect(filterBankItems(pool, { grades: '7,8,9' }).map((i) => i.id)).toEqual([
      'qb-f-1',
      'qb-f-2',
      'qb-f-3',
      'qb-f-5',
    ]);
    expect(filterBankItems(pool, { source: 'sdamgia' }).map((i) => i.id)).toEqual([
      'qb-f-1',
      'qb-f-2',
      'qb-f-5',
    ]);
    expect(
      filterBankItems(pool, {
        verifiedOnly: true,
        autoOnly: true,
        withVisual: true,
        grades: '7-9',
        source: 'sdamgia',
      }).map((i) => i.id),
    ).toEqual(['qb-f-1']);
    expect(filterBankItems(pool, { verifiedOnly: true, limit: 2 }).map((i) => i.id)).toEqual([
      'qb-f-1',
      'qb-f-2',
    ]);

    // End-to-end CLI test: offline --dry-run + live --pglite via `runBankCli(['import', ...])`
    const tmp = makeTempDir();
    const jsonPath = path.join(tmp, 'bank.json');
    const pgliteDir = path.join(tmp, 'pgdata');
    writeFileSync(jsonPath, `${JSON.stringify(pool, null, 2)}\n`, 'utf8');

    const cap1 = captureConsoleLogs();
    let dryCode = -1;
    try {
      dryCode = await runImportCli([
        '--file',
        jsonPath,
        '--verified-only',
        '--auto-only',
        '--grades',
        '7-10',
        '--dry-run',
      ]);
    } finally {
      cap1.restore();
    }
    expect(dryCode).toBe(0);
    const dryOut = cap1.logs.join('\n');
    expect(dryOut).toContain('Прочитано: 5, после фильтров: 2');
    expect(stripPathsFromLog(dryOut, [jsonPath, tmp])).not.toContain('!');

    const cap2 = captureConsoleLogs();
    let liveCode = -1;
    try {
      liveCode = await runBankCli([
        'import',
        '--file',
        jsonPath,
        '--pglite',
        pgliteDir,
        '--verified-only',
        '--auto-only',
        '--with-visual',
        '--grades',
        '7-9',
        '--source',
        'sdamgia',
        '--limit',
        '5',
      ]);
    } finally {
      cap2.restore();
    }
    expect(liveCode).toBe(0);
    const liveOut = cap2.logs.join('\n');
    expect(liveOut).toContain('добавлено=1');
    expect(liveOut).toContain('всего в БД=1');
    expect(stripPathsFromLog(liveOut, [jsonPath, pgliteDir, tmp])).not.toContain('!');
  });

  test('CLI import log punctuation check ignores "!" in temp directory paths', async () => {
    const tmp = makeTempDir('anymath-!bang!-');
    const jsonPath = path.join(tmp, 'bank!file.json');
    const items = [makeBankItem(1, { id: 'qb-bang-1', verified: true })];
    writeFileSync(jsonPath, `${JSON.stringify(items, null, 2)}\n`, 'utf8');

    const cap = captureConsoleLogs();
    let code = -1;
    try {
      code = await runImportCli(['--file', jsonPath, '--dry-run']);
    } finally {
      cap.restore();
    }
    expect(code).toBe(0);
    const out = cap.logs.join('\n');
    expect(out).toContain('Прочитано: 1, после фильтров: 1');
    expect(stripPathsFromLog(out, [jsonPath, tmp])).not.toContain('!');
  });
});

describe('normalizeCandidates and CLI --figures merge', () => {
  test('attaches valid diagram_dsl visuals, rescues clean formula_katex, and rejects complex_raster or invalid DSL', async () => {
    const candidates: StagedCandidate[] = [
      makeCandidate({
        candidate_id: 'fig-geom-ok',
        has_figure: true,
        prompt: 'Найдите площадь треугольника $ABC$, изображённого на рисунке. ![треугольник](images/tri.svg)',
        normalized_answer: 6,
        raw_answer: '6',
      }),
      makeCandidate({
        candidate_id: 'fig-plot-ok',
        has_figure: true,
        subject: 'Алгебра',
        topic_hint: 'Функции и графики',
        prompt: 'По графику функции на рисунке определите $f(1)$.',
        normalized_answer: 2,
        raw_answer: '2',
      }),
      makeCandidate({
        candidate_id: 'fig-katex-ok',
        has_figure: true,
        subject: 'Алгебра',
        topic_hint: 'Обыкновенные дроби',
        prompt: 'Вычислите значение выражения ![формула](images/f1.png).',
        inferred_type: 'fraction',
        normalized_answer: '5/6',
        raw_answer: '5/6',
      }),
      makeCandidate({
        candidate_id: 'fig-katex-orphan-ref',
        has_figure: true,
        subject: 'Геометрия',
        prompt: 'Найдите угол на рисунке.',
        normalized_answer: 45,
        raw_answer: '45',
      }),
      makeCandidate({
        candidate_id: 'fig-complex-raster',
        has_figure: true,
        prompt: 'По плану деревни на рисунке найдите расстояние между пунктами.',
        normalized_answer: 12,
        raw_answer: '12',
      }),
      makeCandidate({
        candidate_id: 'fig-dsl-invalid-flag',
        has_figure: true,
        prompt: 'Найдите угол на чертеже.',
        normalized_answer: 30,
        raw_answer: '30',
      }),
      makeCandidate({
        candidate_id: 'fig-dsl-broken-spec',
        has_figure: true,
        prompt: 'Определите коэффициент $a$ по графику на рисунке.',
        normalized_answer: 1,
        raw_answer: '1',
      }),
      makeCandidate({
        candidate_id: 'no-fig-plain',
        has_figure: false,
        subject: 'Алгебра',
        topic_hint: 'Линейные уравнения',
        prompt: 'Решите уравнение $3x = 15$.',
        normalized_answer: 5,
        raw_answer: '5',
      }),
    ];

    const figuresMap = new Map<string, ConvertedFigureRecord>([
      [
        'fig-geom-ok',
        {
          candidate_id: 'fig-geom-ok',
          category: 'diagram_dsl',
          dsl_valid: true,
          visual: {
            kind: 'geometry',
            spec: 'grid: 1\npoint: A 0 0\npoint: B 4 0\npoint: C 2 3\npolygon: A B C fill',
            alt: 'Треугольник ABC на сетке',
            caption: 'Треугольник $ABC$',
          },
        },
      ],
      [
        'fig-plot-ok',
        {
          candidate_id: 'fig-plot-ok',
          category: 'diagram_dsl',
          dsl_valid: true,
          visual: {
            kind: 'plot',
            spec: 'x: -3..3\ny: -2..6\nfn: x^2 + 1 "y = f(x)"\npoint: (1, 2) "A"',
            alt: 'График квадратичной функции',
          },
        },
      ],
      [
        'fig-katex-ok',
        {
          candidate_id: 'fig-katex-ok',
          category: 'formula_katex',
          dsl_valid: false,
          extracted_latex: '$\\frac{1}{2} + \\frac{1}{3}$',
        },
      ],
      [
        'fig-katex-orphan-ref',
        {
          candidate_id: 'fig-katex-orphan-ref',
          category: 'formula_katex',
          dsl_valid: false,
          extracted_latex: '$45^\\circ$',
        },
      ],
      [
        'fig-complex-raster',
        {
          candidate_id: 'fig-complex-raster',
          category: 'complex_raster',
          fallback: 'webp',
          dsl_valid: false,
          reason: 'План местности ОГЭ',
        },
      ],
      [
        'fig-dsl-invalid-flag',
        {
          candidate_id: 'fig-dsl-invalid-flag',
          category: 'diagram_dsl',
          dsl_valid: false,
          visual: {
            kind: 'geometry',
            spec: 'point: A 0 0\npoint: B 3 0\nsegment: A B',
          },
        },
      ],
      [
        'fig-dsl-broken-spec',
        {
          candidate_id: 'fig-dsl-broken-spec',
          category: 'diagram_dsl',
          dsl_valid: true,
          visual: {
            kind: 'plot',
            spec: 'x: 5..1\ny: -2..2\nfn: x^2', // Inverted range rejected by parseDiagram
          },
        },
      ],
    ]);

    const res = await normalizeCandidates(candidates, {
      deterministicOnly: true,
      figuresMap,
      starterBankPath: null,
    });

    expect(res.records.map((r) => r.meta.candidate_id)).toEqual([
      'fig-geom-ok',
      'fig-plot-ok',
      'fig-katex-ok',
      'no-fig-plain',
    ]);
    expect(res.filtered.map((f) => `${f.candidate_id}:${f.reason}`)).toEqual([
      'fig-katex-orphan-ref:has_figure',
      'fig-complex-raster:has_figure',
      'fig-dsl-invalid-flag:has_figure',
      'fig-dsl-broken-spec:has_figure',
    ]);

    const geomRec = res.records.find((r) => r.meta.candidate_id === 'fig-geom-ok')!;
    expect(geomRec.item.question.visual?.kind).toBe('geometry');
    expect(geomRec.item.question.prompt).not.toContain('![');

    const plotRec = res.records.find((r) => r.meta.candidate_id === 'fig-plot-ok')!;
    expect(plotRec.item.question.visual?.kind).toBe('plot');

    const katexRec = res.records.find((r) => r.meta.candidate_id === 'fig-katex-ok')!;
    expect(katexRec.item.question.visual).toBeUndefined();
    expect(katexRec.item.question.prompt).toContain('$\\frac{1}{2} + \\frac{1}{3}$');

    // Every produced record must pass the authoritative AnyMath validation gate
    const gate = validateBankBatch(res.records);
    expect(gate.rejected).toEqual([]);
    expect(gate.valid).toHaveLength(4);
  });

  test('CLI auto-loads figures-converted.jsonl, respects --no-figures, and reports withVisual / byVisualKind in normalize, validate, and stats', async () => {
    const tmp = makeTempDir();
    const stagingDir = path.join(tmp, 'bank-staging');
    mkdirSync(stagingDir, { recursive: true });

    const verifiedPath = path.join(stagingDir, 'verified.jsonl');
    const figuresPath = path.join(stagingDir, 'figures-converted.jsonl');

    const cands: StagedCandidate[] = [
      makeCandidate({
        candidate_id: 'cli-fig-geom',
        has_figure: true,
        prompt: 'Найдите площадь треугольника на рисунке.',
        normalized_answer: 6,
        raw_answer: '6',
      }),
      makeCandidate({
        candidate_id: 'cli-fig-complex',
        has_figure: true,
        prompt: 'Найдите длину пути на карте на рисунке.',
        normalized_answer: 10,
        raw_answer: '10',
      }),
      makeCandidate({
        candidate_id: 'cli-plain',
        has_figure: false,
        prompt: 'Вычислите $7 \\cdot 8$.',
        normalized_answer: 56,
        raw_answer: '56',
      }),
    ];
    writeFileSync(verifiedPath, `${cands.map((c) => JSON.stringify(c)).join('\n')}\n`, 'utf8');

    const figLines: ConvertedFigureRecord[] = [
      {
        candidate_id: 'cli-fig-geom',
        category: 'diagram_dsl',
        dsl_valid: true,
        visual: {
          kind: 'geometry',
          spec: 'point: A 0 0\npoint: B 4 0\npoint: C 2 3\npolygon: A B C fill',
          alt: 'Треугольник ABC',
        },
      },
      {
        candidate_id: 'cli-fig-complex',
        category: 'complex_raster',
        dsl_valid: false,
        fallback: 'webp',
      },
    ];
    writeFileSync(figuresPath, `${figLines.map((f) => JSON.stringify(f)).join('\n')}\n`, 'utf8');

    // 1. Auto-load figures-converted.jsonl from <library-dir>/bank-staging
    const capNorm = captureConsoleLogs();
    let normCode = -1;
    try {
      normCode = await runBankCli([
        'normalize',
        '--deterministic-only',
        '--library-dir',
        tmp,
      ]);
    } finally {
      capNorm.restore();
    }
    expect(normCode).toBe(0);
    expect(capNorm.logs.join('\n')).toContain('с иллюстрациями=1');
    expect(capNorm.logs.join('\n')).toContain('geometry: 1');

    const validBankPath = path.join(stagingDir, 'valid-bank.json');
    const statsJsonPath = path.join(stagingDir, 'bank-stats.json');
    const validItems = JSON.parse(readFileSync(validBankPath, 'utf8')) as BankOutputItem[];
    expect(validItems).toHaveLength(2);
    expect(validItems.filter((item) => Boolean(item.question.visual))).toHaveLength(1);

    const bankStats = JSON.parse(readFileSync(statsJsonPath, 'utf8')) as {
      withVisual: number;
      byVisualKind: Record<string, number>;
    };
    expect(bankStats.withVisual).toBe(1);
    expect(bankStats.byVisualKind).toEqual({ geometry: 1 });

    // 2. validate reports visual breakdown
    const capVal = captureConsoleLogs();
    let valCode = -1;
    try {
      valCode = await runBankCli(['validate', validBankPath]);
    } finally {
      capVal.restore();
    }
    expect(valCode).toBe(0);
    expect(capVal.logs.join('\n')).toContain('с иллюстрациями=1');
    expect(capVal.logs.join('\n')).toContain('geometry: 1');

    // 3. stats --json reports withVisual and byVisualKind
    const capStats = captureConsoleLogs();
    let statsCode = -1;
    try {
      statsCode = await runBankCli(['stats', validBankPath, '--json']);
    } finally {
      capStats.restore();
    }
    expect(statsCode).toBe(0);
    const parsedStats = JSON.parse(capStats.logs.join('\n')) as {
      total: number;
      withVisual: number;
      byVisualKind: Record<string, number>;
    };
    expect(parsedStats.total).toBe(2);
    expect(parsedStats.withVisual).toBe(1);
    expect(parsedStats.byVisualKind).toEqual({ geometry: 1 });

    // 4. --no-figures disables auto-load, dropping cli-fig-geom
    const noFigOut = path.join(tmp, 'no-fig', 'valid-bank.json');
    const capNoFig = captureConsoleLogs();
    let noFigCode = -1;
    try {
      noFigCode = await runBankCli([
        'normalize',
        '--deterministic-only',
        '--library-dir',
        tmp,
        '--no-figures',
        '--out',
        noFigOut,
      ]);
    } finally {
      capNoFig.restore();
    }
    expect(noFigCode).toBe(0);
    const noFigItems = JSON.parse(readFileSync(noFigOut, 'utf8')) as BankOutputItem[];
    expect(noFigItems).toHaveLength(1);
    expect(noFigItems[0].question.visual).toBeUndefined();
  });
});

describe('Dockerfile runtime stage import completeness', () => {
  function extractRuntimeCopySources(dockerfileText: string): string[] {
    const lines = dockerfileText.split(/\r?\n/);
    let inRuntime = false;
    const sources: string[] = [];

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      if (/^FROM\s+/i.test(line)) {
        inRuntime = /\bAS\s+runtime\b/i.test(line);
        continue;
      }
      if (!inRuntime) continue;
      if (!/^COPY\s+/i.test(line)) continue;

      const tokens = line.slice(4).trim().split(/\s+/);
      // Skip multi-stage copies such as `COPY --from=deps ...`
      if (tokens.some((tok) => tok.startsWith('--from='))) continue;
      const nonFlags = tokens.filter((tok) => !tok.startsWith('--'));
      if (nonFlags.length < 2) continue;
      // Everything before the last token (destination) is a build-context source path
      for (const src of nonFlags.slice(0, -1)) {
        sources.push(src.replace(/^\.\//, '').replace(/\/+$/, ''));
      }
    }
    return sources;
  }

  function collectReachableLocalImports(entrypoints: readonly string[]): {
    files: Set<string>;
    staticBarePackages: Map<string, string[]>;
  } {
    const visited = new Set<string>();
    const staticBarePackages = new Map<string, string[]>();
    const importExportRe =
      /(?:^|\n)\s*(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
    const dynamicLocalImportRe = /import\(\s*['"](\.\.?\/[^'"]+)['"]\s*\)/g;

    const visit = (relPath: string): void => {
      const norm = relPath.replace(/\\/g, '/');
      if (visited.has(norm)) return;
      const abs = path.resolve(REPO_ROOT, norm);
      expect(existsSync(abs)).toBe(true);
      visited.add(norm);

      const src = readFileSync(abs, 'utf8');
      for (const match of src.matchAll(importExportRe)) {
        const spec = match[1];
        if (!spec) continue;
        if (spec.startsWith('./') || spec.startsWith('../')) {
          let target = path.relative(REPO_ROOT, path.resolve(path.dirname(abs), spec)).replace(/\\/g, '/');
          if (!existsSync(path.resolve(REPO_ROOT, target))) {
            if (existsSync(path.resolve(REPO_ROOT, `${target}.ts`))) {
              target = `${target}.ts`;
            } else if (existsSync(path.resolve(REPO_ROOT, `${target}/index.ts`))) {
              target = `${target}/index.ts`;
            }
          }
          visit(target);
        } else if (!spec.startsWith('node:') && !/^\s*(?:import|export)\s+type\b/.test(match[0])) {
          const pkgName = spec.startsWith('@')
            ? spec.split('/').slice(0, 2).join('/')
            : spec.split('/')[0];
          const existing = staticBarePackages.get(pkgName) ?? [];
          existing.push(norm);
          staticBarePackages.set(pkgName, existing);
        }
      }

      for (const match of src.matchAll(dynamicLocalImportRe)) {
        const spec = match[1];
        if (!spec) continue;
        let target = path.relative(REPO_ROOT, path.resolve(path.dirname(abs), spec)).replace(/\\/g, '/');
        if (!existsSync(path.resolve(REPO_ROOT, target))) {
          if (existsSync(path.resolve(REPO_ROOT, `${target}.ts`))) {
            target = `${target}.ts`;
          } else if (existsSync(path.resolve(REPO_ROOT, `${target}/index.ts`))) {
            target = `${target}/index.ts`;
          }
        }
        visit(target);
      }
    };

    for (const entry of entrypoints) {
      visit(entry);
    }

    return { files: visited, staticBarePackages };
  }

  test('copies every local .ts import reachable from server/app.ts, scripts/seed-bank.ts, scripts/seed-courses.ts, scripts/s3-smoke.ts, and scripts/bank/import.ts', () => {
    const dockerfile = readFileSync(path.join(REPO_ROOT, 'Dockerfile'), 'utf8');
    const copiedSources = extractRuntimeCopySources(dockerfile);
    expect(copiedSources.length).toBeGreaterThan(0);

    const isCoveredByRuntimeCopy = (relFile: string): boolean => {
      const normalized = relFile.replace(/\\/g, '/');
      return copiedSources.some(
        (src) => normalized === src || normalized.startsWith(`${src}/`),
      );
    };

    const { files, staticBarePackages } = collectReachableLocalImports([
      'server/app.ts',
      'scripts/seed-bank.ts',
      'scripts/seed-courses.ts',
      'scripts/s3-smoke.ts',
      'scripts/bank/import.ts',
    ]);

    const missingInDockerfile = [...files].filter((file) => !isCoveredByRuntimeCopy(file)).sort();
    expect(missingInDockerfile).toEqual([]);

    // Also verify none of the runtime entrypoints statically import a devDependency (e.g. @electric-sql/pglite)
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const devOnlyPackages = Object.keys(pkg.devDependencies ?? {}).filter(
      (name) => !(name in (pkg.dependencies ?? {})),
    );
    const leakedDevImports: string[] = [];
    for (const devPkg of devOnlyPackages) {
      const importers = staticBarePackages.get(devPkg);
      if (importers && importers.length > 0) {
        leakedDevImports.push(`${devPkg} <- ${importers.join(', ')}`);
      }
    }
    expect(leakedDevImports).toEqual([]);
  });

  function parseDockerignore(raw: string): string[] {
    return raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'));
  }

  function dockerignorePatternToRegex(pattern: string): RegExp {
    let regex = '^';
    for (let index = 0; index < pattern.length; index += 1) {
      const char = pattern[index];
      if (char === '*') {
        if (pattern[index + 1] === '*') {
          index += 1;
          if (pattern[index + 1] === '/') {
            index += 1;
            regex += '(?:[^/]+/)*';
          } else {
            regex += '.*';
          }
        } else {
          regex += '[^/]*';
        }
      } else if (char === '?') {
        regex += '[^/]';
      } else {
        regex += char.replace(/[.+^${}()|[\]\\|]/g, '\\$&');
      }
    }
    regex += '$';
    return new RegExp(regex);
  }

  function dockerignoreExcludes(patterns: string[], relPath: string): boolean {
    const normalized = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
    const candidates = [normalized];
    const segments = normalized.split('/');
    for (let index = 1; index < segments.length; index += 1) {
      candidates.push(segments.slice(0, index).join('/'));
    }
    let excluded = false;
    for (const rawPattern of patterns) {
      let pattern = rawPattern;
      const negated = pattern.startsWith('!');
      if (negated) pattern = pattern.slice(1);
      pattern = pattern.replace(/^\//, '').replace(/\/+$/, '');
      if (!pattern) continue;
      const matcher = dockerignorePatternToRegex(pattern);
      if (candidates.some((candidate) => matcher.test(candidate))) {
        excluded = !negated;
      }
    }
    return excluded;
  }

  test('bundled server lesson survives .dockerignore and Docker runtime copies', () => {
    const lessonRel = 'server/lessons/triangle-altitudes.md';
    const lessonPath = path.join(REPO_ROOT, lessonRel);
    expect(existsSync(lessonPath)).toBe(true);
    const lessonSource = readFileSync(lessonPath, 'utf8');
    expect(lessonSource).toContain('id: repo:examples/triangle-altitudes');

    const dockerfile = readFileSync(path.join(REPO_ROOT, 'Dockerfile'), 'utf8');
    const copiedSources = extractRuntimeCopySources(dockerfile);
    const covered = copiedSources.some(
      (src) => lessonRel === src || lessonRel.startsWith(`${src}/`),
    );
    expect(covered).toBe(true);

    const dockerignore = parseDockerignore(readFileSync(path.join(REPO_ROOT, '.dockerignore'), 'utf8'));
    expect(dockerignoreExcludes(dockerignore, lessonRel)).toBe(false);
  });

  test('.dockerignore keeps production build inputs and lessons while excluding local/site artifacts', () => {
    const patterns = parseDockerignore(readFileSync(path.join(REPO_ROOT, '.dockerignore'), 'utf8'));
    const required = [
      '.dockerignore',
      'Dockerfile',
      'package.json',
      'bun.lock',
      'index.html',
      'vite.config.ts',
      'lib.ts',
      'tsconfig.json',
      'tsconfig.server.json',
      'server/app.ts',
      'server/lessons/triangle-altitudes.md',
      'server/lessons/deep/nested-lesson.md',
      'scripts/schema.sql',
      'scripts/seed-bank.ts',
      'scripts/postgres-smoke.ts',
      'shared/math/frontmatter.ts',
      'shared/homework/types.ts',
      'dev/dev-api.ts',
      'public/sw.js',
      'README.md',
      'AGENTS.md',
    ];
    for (const rel of required) {
      expect(dockerignoreExcludes(patterns, rel)).toBe(false);
    }

    const excluded = [
      '.env.local',
      '.env.production',
      '.git/config',
      'node_modules/pg/package.json',
      'dist/index.html',
      'site/index.md',
      'site/.vitepress/cache/data.json',
      '.playwright-cli/trace.zip',
      'docs/architecture.md',
      'deploy/health-check.sh',
      'content/notes/lesson.md',
      'library/book.pdf',
      'tests/bank-import.test.ts',
      'scripts/ocr-worker/worker.py',
      'coverage/lcov.info',
      'debug.log',
      'tsconfig.tsbuildinfo',
      'DESIGN.md',
      '.agents/plugins/x.md',
      '.config/wt.toml',
      '.github/workflows/runtime.yml',
    ];
    for (const rel of excluded) {
      expect(dockerignoreExcludes(patterns, rel)).toBe(true);
    }
  });

  test('postgres smoke test refuses to run without disposable loopback configuration', () => {
    const validUrl = 'postgresql://ci:pass@127.0.0.1:5432/postgres';

    expect(() => resolveDisposableSmokeConfig({ POSTGRES_SMOKE_ADMIN_URL: validUrl })).toThrow(
      /POSTGRES_SMOKE_ALLOW_DISPOSABLE/,
    );
    expect(() =>
      resolveDisposableSmokeConfig({ POSTGRES_SMOKE_ALLOW_DISPOSABLE: '1' }),
    ).toThrow(/POSTGRES_SMOKE_ADMIN_URL/);
    expect(() =>
      resolveDisposableSmokeConfig({
        POSTGRES_SMOKE_ALLOW_DISPOSABLE: '1',
        POSTGRES_SMOKE_ADMIN_URL: 'postgresql://ci:pass@db.prod.example.com:5432/postgres',
      }),
    ).toThrow(/non-loopback/);
    expect(() =>
      resolveDisposableSmokeConfig({
        POSTGRES_SMOKE_ALLOW_DISPOSABLE: '1',
        POSTGRES_SMOKE_ADMIN_URL: 'mysql://ci:pass@127.0.0.1:3306/postgres',
      }),
    ).toThrow(/postgres:\/\/ or postgresql:\/\//);

    const config = resolveDisposableSmokeConfig({
      POSTGRES_SMOKE_ALLOW_DISPOSABLE: '1',
      POSTGRES_SMOKE_ADMIN_URL: validUrl,
    });
    expect(config.adminUrl.hostname).toBe('127.0.0.1');
    expect(config.adminUrl.pathname).toBe('/postgres');

    const localhostConfig = resolveDisposableSmokeConfig({
      POSTGRES_SMOKE_ALLOW_DISPOSABLE: '1',
      POSTGRES_SMOKE_ADMIN_URL: 'postgres://ci:pass@localhost:5432/postgres',
    });
    expect(localhostConfig.adminUrl.port).toBe('5432');
  });
});
