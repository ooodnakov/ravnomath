import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { validateNote } from '../../lib.ts';
import { parseNoteMarkdown } from '../../shared/math/frontmatter.ts';
import type { CurriculumLesson } from './curriculum.ts';

export interface CurriculumMetaFields {
  topic: string;
  grade: number;
  subject: string;
  order: number;
}

export interface PatchFrontmatterResult {
  updatedRaw: string;
  changed: boolean;
  previous?: {
    topic: string;
    grade: number | null;
    subject: string;
    order: number | null;
  };
  error?: string;
}

export interface SyncMetaItemResult {
  lessonId: string;
  status: 'updated' | 'dry_run' | 'unchanged' | 'missing' | 'failed';
  filePath: string | null;
  relPath: string | null;
  matchedBy?: 'existingNotePath' | 'targetPath';
  previous?: {
    topic: string;
    grade: number | null;
    subject: string;
    order: number | null;
  };
  next: CurriculumMetaFields;
  error?: string;
}

export interface SyncMetaOptions {
  lessons: readonly CurriculumLesson[];
  notesDir: string;
  dryRun?: boolean;
  onItem?: (item: SyncMetaItemResult) => void;
}

export interface SyncMetaSummary {
  total: number;
  matched: number;
  updated: number;
  dryRun: number;
  unchanged: number;
  missing: number;
  failed: number;
  items: SyncMetaItemResult[];
}

const FRONTMATTER_BLOCK_RE = /^(\uFEFF)?---(\r?\n)([\s\S]*?)\r?\n---(?=\r?\n|$)/;
const MANAGED_KEYS = ['topic', 'grade', 'subject', 'order'] as const;
type ManagedKey = (typeof MANAGED_KEYS)[number];
const MANAGED_KEY_SET = new Set<string>(MANAGED_KEYS);

function formatYamlScalar(value: string): string {
  const clean = String(value).replace(/\r?\n/g, ' ').trim();
  if (!clean) return '""';
  if (/[:#[\]{}&*!|>'"%@`]|^\s|\s$/.test(clean)) {
    return JSON.stringify(clean);
  }
  return clean;
}

function isTopLevelKeyLine(line: string): { key: string; lowerKey: string } | null {
  if (!line || /^\s/.test(line) || line.startsWith('#') || line.startsWith('-')) {
    return null;
  }
  const match = /^([A-Za-z0-9_-]+)\s*:/.exec(line);
  if (!match) return null;
  return { key: match[1], lowerKey: match[1].toLowerCase() };
}

/**
 * Surgically updates ONLY `topic`, `grade`, `subject`, and `order` in a note's YAML frontmatter,
 * preserving `id`, `title`, `summary`, `textbooks`, unknown frontmatter keys, and the exact
 * Markdown body (including KaTeX, diagrams, and Brilliant interactive blocks) byte-for-byte.
 */
export function patchNoteCurriculumFrontmatter(
  raw: string,
  meta: CurriculumMetaFields,
): PatchFrontmatterResult {
  const fmMatch = FRONTMATTER_BLOCK_RE.exec(raw);
  if (!fmMatch) {
    return {
      updatedRaw: raw,
      changed: false,
      error: 'Отсутствует YAML frontmatter (блок --- ... --- в начале файла).',
    };
  }

  const bom = fmMatch[1] ?? '';
  const eol = fmMatch[2];
  const fmBody = fmMatch[3];
  const tail = raw.slice(fmMatch[0].length);

  const origParsed = parseNoteMarkdown(raw);
  const previous = {
    topic: origParsed.topic,
    grade: origParsed.grade ?? null,
    subject: origParsed.subject ?? '',
    order: origParsed.order,
  };

  const formattedValues: Record<ManagedKey, string> = {
    topic: `topic: ${formatYamlScalar(meta.topic)}`,
    grade: `grade: ${Math.trunc(meta.grade)}`,
    subject: `subject: ${formatYamlScalar(meta.subject)}`,
    order: `order: ${Math.trunc(meta.order)}`,
  };

  const origLines = fmBody.split(/\r?\n/);
  const outLines: string[] = [];
  const seenManaged = new Set<ManagedKey>();
  let skippingDuplicateBlock = false;

  for (const line of origLines) {
    const topKey = isTopLevelKeyLine(line);
    if (topKey) {
      skippingDuplicateBlock = false;
      if (MANAGED_KEY_SET.has(topKey.lowerKey)) {
        const managedKey = topKey.lowerKey as ManagedKey;
        if (!seenManaged.has(managedKey)) {
          seenManaged.add(managedKey);
          outLines.push(formattedValues[managedKey]);
        } else {
          skippingDuplicateBlock = true;
        }
        continue;
      }
      outLines.push(line);
      continue;
    }

    if (skippingDuplicateBlock && /^\s/.test(line)) {
      continue;
    }
    skippingDuplicateBlock = false;
    outLines.push(line);
  }

  const missingKeys = MANAGED_KEYS.filter((k) => !seenManaged.has(k));
  if (missingKeys.length > 0) {
    const linesToInsert = missingKeys.map((k) => formattedValues[k]);

    // Insert missing curriculum fields right after the last of title/topic/grade/subject/order
    let anchorIdx = -1;
    let textbooksIdx = -1;
    for (let i = 0; i < outLines.length; i += 1) {
      const topKey = isTopLevelKeyLine(outLines[i]);
      if (!topKey) continue;
      if (
        topKey.lowerKey === 'title' ||
        topKey.lowerKey === 'topic' ||
        topKey.lowerKey === 'grade' ||
        topKey.lowerKey === 'subject' ||
        topKey.lowerKey === 'order'
      ) {
        anchorIdx = i;
      }
      if (topKey.lowerKey === 'textbooks' && textbooksIdx === -1) {
        textbooksIdx = i;
      }
    }

    if (anchorIdx !== -1) {
      outLines.splice(anchorIdx + 1, 0, ...linesToInsert);
    } else if (textbooksIdx !== -1) {
      outLines.splice(textbooksIdx, 0, ...linesToInsert);
    } else {
      outLines.push(...linesToInsert);
    }
  }

  const updatedRaw = `${bom}---${eol}${outLines.join(eol)}${eol}---${tail}`;
  const updatedParsed = parseNoteMarkdown(updatedRaw);

  const validationError = validateNote(updatedParsed);
  if (validationError) {
    return {
      updatedRaw: raw,
      changed: false,
      previous,
      error: `Ошибка валидации validateNote: ${validationError}`,
    };
  }

  if (
    updatedParsed.topic !== meta.topic ||
    updatedParsed.grade !== Math.trunc(meta.grade) ||
    updatedParsed.subject !== meta.subject ||
    updatedParsed.order !== Math.trunc(meta.order)
  ) {
    return {
      updatedRaw: raw,
      changed: false,
      previous,
      error: 'После обновления frontmatter значения topic/grade/subject/order не совпадают с учебным планом.',
    };
  }

  // Strict safety check: id, title, summary, textbooks, and content must remain untouched
  if (
    updatedParsed.id !== origParsed.id ||
    updatedParsed.title !== origParsed.title ||
    updatedParsed.summary !== origParsed.summary ||
    updatedParsed.content !== origParsed.content ||
    JSON.stringify(updatedParsed.textbooks ?? []) !== JSON.stringify(origParsed.textbooks ?? [])
  ) {
    return {
      updatedRaw: raw,
      changed: false,
      previous,
      error: 'Обновление затронуло защищённые поля (id, title, summary, textbooks или тело урока); запись отменена.',
    };
  }

  return {
    updatedRaw,
    changed: updatedRaw !== raw,
    previous,
  };
}

function writeFileAtomic(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  const tmpPath = path.join(
    dir,
    `.${base}.sync-meta.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`,
  );
  try {
    writeFileSync(tmpPath, content, 'utf8');
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

export function resolveLessonNoteFile(
  lesson: CurriculumLesson,
  notesDir: string,
): { filePath: string; relPath: string; matchedBy: 'existingNotePath' | 'targetPath' } | null {
  const root = path.resolve(notesDir);
  if (lesson.existingNotePath) {
    const existingAbs = path.join(root, ...lesson.existingNotePath.split('/'));
    if (existsSync(existingAbs)) {
      return {
        filePath: existingAbs,
        relPath: lesson.existingNotePath,
        matchedBy: 'existingNotePath',
      };
    }
  }
  const targetAbs = path.join(root, ...lesson.targetPath.split('/'));
  if (existsSync(targetAbs)) {
    return {
      filePath: targetAbs,
      relPath: lesson.targetPath,
      matchedBy: 'targetPath',
    };
  }
  return null;
}

/**
 * Synchronizes YAML frontmatter curriculum fields (`topic`, `grade`, `subject`, `order`)
 * from `curriculum-5-11.json` into matching `.md` files in `notesDir`.
 */
export function syncCurriculumMetadata(options: SyncMetaOptions): SyncMetaSummary {
  const notesDir = path.resolve(options.notesDir);
  const dryRun = Boolean(options.dryRun);
  const visitedPaths = new Set<string>();

  const summary: SyncMetaSummary = {
    total: options.lessons.length,
    matched: 0,
    updated: 0,
    dryRun: 0,
    unchanged: 0,
    missing: 0,
    failed: 0,
    items: [],
  };

  for (const lesson of options.lessons) {
    const next: CurriculumMetaFields = {
      topic: lesson.topic,
      grade: lesson.grade,
      subject: lesson.subject,
      order: lesson.order,
    };

    const resolved = resolveLessonNoteFile(lesson, notesDir);
    if (!resolved) {
      const item: SyncMetaItemResult = {
        lessonId: lesson.id,
        status: 'missing',
        filePath: null,
        relPath: null,
        next,
      };
      summary.missing += 1;
      summary.items.push(item);
      options.onItem?.(item);
      continue;
    }

    const canonicalKey = path.resolve(resolved.filePath).toLowerCase();
    if (visitedPaths.has(canonicalKey)) {
      const item: SyncMetaItemResult = {
        lessonId: lesson.id,
        status: 'failed',
        filePath: resolved.filePath,
        relPath: resolved.relPath,
        matchedBy: resolved.matchedBy,
        next,
        error: `Конфликт: файл ${resolved.relPath} уже сопоставлен другому уроку.`,
      };
      summary.matched += 1;
      summary.failed += 1;
      summary.items.push(item);
      options.onItem?.(item);
      continue;
    }
    visitedPaths.add(canonicalKey);
    summary.matched += 1;

    try {
      const raw = readFileSync(resolved.filePath, 'utf8');
      const patched = patchNoteCurriculumFrontmatter(raw, next);
      if (patched.error) {
        const item: SyncMetaItemResult = {
          lessonId: lesson.id,
          status: 'failed',
          filePath: resolved.filePath,
          relPath: resolved.relPath,
          matchedBy: resolved.matchedBy,
          previous: patched.previous,
          next,
          error: patched.error,
        };
        summary.failed += 1;
        summary.items.push(item);
        options.onItem?.(item);
        continue;
      }

      if (!patched.changed) {
        const item: SyncMetaItemResult = {
          lessonId: lesson.id,
          status: 'unchanged',
          filePath: resolved.filePath,
          relPath: resolved.relPath,
          matchedBy: resolved.matchedBy,
          previous: patched.previous,
          next,
        };
        summary.unchanged += 1;
        summary.items.push(item);
        options.onItem?.(item);
        continue;
      }

      if (dryRun) {
        const item: SyncMetaItemResult = {
          lessonId: lesson.id,
          status: 'dry_run',
          filePath: resolved.filePath,
          relPath: resolved.relPath,
          matchedBy: resolved.matchedBy,
          previous: patched.previous,
          next,
        };
        summary.dryRun += 1;
        summary.items.push(item);
        options.onItem?.(item);
        continue;
      }

      writeFileAtomic(resolved.filePath, patched.updatedRaw);
      const item: SyncMetaItemResult = {
        lessonId: lesson.id,
        status: 'updated',
        filePath: resolved.filePath,
        relPath: resolved.relPath,
        matchedBy: resolved.matchedBy,
        previous: patched.previous,
        next,
      };
      summary.updated += 1;
      summary.items.push(item);
      options.onItem?.(item);
    } catch (err) {
      const item: SyncMetaItemResult = {
        lessonId: lesson.id,
        status: 'failed',
        filePath: resolved.filePath,
        relPath: resolved.relPath,
        matchedBy: resolved.matchedBy,
        next,
        error: err instanceof Error ? err.message : String(err),
      };
      summary.failed += 1;
      summary.items.push(item);
      options.onItem?.(item);
    }
  }

  return summary;
}
