import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { validateHomework } from '../../lib.ts';
import { syncRepoNotes } from '../notes-sync.ts';
import { resolveInitialHomeworkPath } from '../shared/content-paths.ts';
import type { DbRow, SqlClient } from '../types.ts';
import { syncTextbooks } from './textbooks.ts';

interface InitialHomeworkQuestion {
  id: string;
  type: string;
  topic?: string;
  prompt: string;
  options?: string[];
  answer?: string | number;
  hint?: string;
}

interface InitialHomeworkFile {
  title: string;
  description?: string;
  questions: InitialHomeworkQuestion[];
}

export interface SeedInitialContentOptions {
  notesDir?: string;
  includeBundledNotes?: boolean;
  initialHomeworkPath?: string;
  textbooksPath?: string;
}

export function loadInitialHomework(
  homeworkPath = resolveInitialHomeworkPath(),
): InitialHomeworkFile | null {
  const resolved = path.resolve(homeworkPath);
  if (!existsSync(resolved)) return null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(resolved, 'utf8'));
    const validationError = validateHomework(parsed);
    if (validationError) {
      console.warn(`[content-seed] Пропущена стартовая работа ${resolved}: ${validationError}`);
      return null;
    }
    return parsed as InitialHomeworkFile;
  } catch (error) {
    console.warn(
      `[content-seed] Не удалось прочитать стартовую работу ${resolved}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

async function seedTopicBackfill(
  sql: SqlClient,
  sourceHomework: InitialHomeworkFile,
): Promise<void> {
  const rows = await sql`SELECT data FROM homework WHERE id = 'initial-homework-01'`;
  if (!rows.length) return;
  const data = rows[0].data as DbRow | null;
  const questions: DbRow[] = data && Array.isArray(data.questions) ? data.questions : [];
  const sourceQuestions = sourceHomework.questions as InitialHomeworkQuestion[];
  const topics = new Map<string, string | undefined>(sourceQuestions.map((q) => [q.id, q.topic]));
  const canonical = new Map<string, InitialHomeworkQuestion>(sourceQuestions.map((q) => [q.id, q]));
  let changed = false;

  for (const question of questions) {
    if (!question.topic && topics.has(question.id)) {
      question.topic = topics.get(question.id);
      changed = true;
    }
    const source = canonical.get(question.id);
    if (!source) continue;
    if (typeof question.prompt === 'string' && !question.prompt.includes('$') && source.prompt.includes('$')) {
      question.prompt = source.prompt;
      question.hint = source.hint;
      question.answer = source.answer;
      changed = true;
    }
    if (
      Array.isArray(source.options) &&
      Array.isArray(question.options) &&
      source.options.length === question.options.length &&
      source.options.some((option) => option.includes('$')) &&
      !question.options.some((option: unknown) => typeof option === 'string' && option.includes('$'))
    ) {
      const index = question.options.indexOf(question.answer);
      question.options = source.options;
      if (index >= 0) question.answer = source.options[index];
      changed = true;
    }
  }

  if (changed) {
    await sql`UPDATE homework SET data = ${JSON.stringify(data)}::jsonb WHERE id = 'initial-homework-01'`;
  }
}

export async function seedInitialContent(
  sql: SqlClient,
  { notesDir, includeBundledNotes, initialHomeworkPath, textbooksPath }: SeedInitialContentOptions = {},
): Promise<void> {
  const initialHomework = loadInitialHomework(initialHomeworkPath);
  if (initialHomework) {
    const deletedSeed = await sql<{ key: string }>`
      SELECT key
      FROM app_meta
      WHERE key = 'deleted_seed_homework:initial-homework-01'
      LIMIT 1
    `;
    if (!deletedSeed.length) {
      await sql`
        INSERT INTO homework (id, title, data, is_public)
        VALUES ('initial-homework-01', ${initialHomework.title}, ${JSON.stringify(initialHomework)}::jsonb, true)
        ON CONFLICT (id) DO NOTHING
      `;
      await seedTopicBackfill(sql, initialHomework);
    }
  }
  await syncTextbooks({ sql, ...(textbooksPath !== undefined ? { textbooksPath } : {}) });
  await syncRepoNotes({ sql, notesDir, includeBundledNotes });
}
