import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateNote, normalizeNote, type NormalizedNoteTextbookRef } from '../lib.ts';
import {
  humanizeSlug,
  numericPrefixOf,
  parseNoteMarkdown,
} from '../shared/math/frontmatter.ts';
import { replaceNoteTextbooks } from './modules/textbooks.ts';
import { resolveNotesDir } from './shared/content-paths.ts';
import { runInTx } from './shared/http.ts';
import type { SqlClient } from './types.ts';

const SYNC_BATCH_SIZE = 50;
const MAX_FALLBACK_ORDER = 100000;
const BUNDLED_NOTES_DIR = fileURLToPath(new URL('./lessons/', import.meta.url));

export interface NoteHashInput {
  title: string;
  topic: string;
  summary: string;
  content: string;
  order: number | null;
  grade?: number | null;
  subject?: string;
  textbooks?: NormalizedNoteTextbookRef[];
}

export interface LoadedMarkdownNote extends NoteHashInput {
  id: string;
  rel: string;
  order: number;
  grade: number | null;
  subject: string;
  textbooks: NormalizedNoteTextbookRef[];
  hash: string;
}

export interface SyncRepoNotesInput {
  sql: SqlClient;
  notesDir?: string;
  loadNotes?: (notesDir: string) => LoadedMarkdownNote[];
  includeBundledNotes?: boolean;
}

export interface SyncRepoNotesResult {
  scanned: number;
  inserted: number;
  updated: number;
  deleted: number;
}

function walkMarkdownFiles(dir: string, baseDir = dir): Array<{ full: string; rel: string }> {
  // A directory disappearing during traversal must invalidate the scan, not imply deletion.
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name, 'en'),
  );
  const files: Array<{ full: string; rel: string }> = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkMarkdownFiles(full, baseDir));
      continue;
    }
    if (!entry.isFile() || !/\.md$/i.test(entry.name)) continue;
    if (entry.name.toLowerCase() === 'readme.md') continue;
    const rel = path.relative(baseDir, full).split(path.sep).join('/');
    files.push({ full, rel });
  }
  return files;
}

function clampOrder(value: number): number {
  if (!Number.isFinite(value)) return 500;
  const rounded = Math.trunc(value);
  return Math.max(-MAX_FALLBACK_ORDER, Math.min(MAX_FALLBACK_ORDER, rounded));
}

function buildSiblingRankMaps(rels: string[]): {
  dirRanks: Map<string, number>;
  fileRanks: Map<string, number>;
} {
  const dirsByParent = new Map<string, Set<string>>();
  const filesByDir = new Map<string, string[]>();

  for (const rawRel of rels) {
    const rel = rawRel.replace(/\\/g, '/');
    const dirName = path.posix.dirname(rel);
    const list = filesByDir.get(dirName) ?? [];
    list.push(rel);
    filesByDir.set(dirName, list);

    if (dirName !== '.') {
      const segments = dirName.split('/').filter(Boolean);
      let parent = '';
      for (const seg of segments) {
        const set = dirsByParent.get(parent) ?? new Set<string>();
        set.add(seg);
        dirsByParent.set(parent, set);
        parent = parent ? `${parent}/${seg}` : seg;
      }
    }
  }

  const dirRanks = new Map<string, number>();
  for (const [parent, children] of dirsByParent.entries()) {
    const sorted = [...children].sort((a, b) => a.localeCompare(b, 'en'));
    sorted.forEach((seg, idx) => {
      const key = parent ? `${parent}/${seg}` : seg;
      dirRanks.set(key, idx + 1);
    });
  }

  const fileRanks = new Map<string, number>();
  for (const files of filesByDir.values()) {
    const sorted = [...files].sort((a, b) => a.localeCompare(b, 'en'));
    sorted.forEach((rel, idx) => {
      fileRanks.set(rel, idx + 1);
    });
  }

  return { dirRanks, fileRanks };
}

function stableSegmentRank(segment: string, fullKey: string, dirRanks?: Map<string, number>): number {
  const prefixed = numericPrefixOf(segment);
  if (prefixed !== null) return prefixed;
  const ranked = dirRanks?.get(fullKey);
  if (ranked !== undefined) return ranked;
  let hash = 0;
  for (let i = 0; i < segment.length; i += 1) {
    hash = (hash * 31 + segment.charCodeAt(i)) % 47;
  }
  return hash + 1;
}

/**
 * Computes a deterministic, collision-resistant fallback sort order across arbitrary
 * nested path segments (e.g. `05-klass/01-drobi/01-a.md` vs `07-klass/01-algebra/01-a.md`),
 * preserving backward-compatible ordering for top-level and 1-level folders while staying
 * within `[-100000, 100000]`.
 */
export function computeFallbackOrder(
  rawRel: string,
  ranks?: { dirRanks?: Map<string, number>; fileRanks?: Map<string, number> },
): number {
  const rel = rawRel.replace(/\\/g, '/').replace(/^\/+/, '');
  const dirName = path.posix.dirname(rel);
  const fileName = path.posix.basename(rel);
  const dirSegments = dirName === '.' ? [] : dirName.split('/').filter(Boolean);
  const filePrefix = numericPrefixOf(fileName);

  if (dirSegments.length === 0) {
    return clampOrder(filePrefix !== null ? filePrefix * 10 : 500);
  }

  if (dirSegments.length === 1) {
    const folderPrefix = numericPrefixOf(dirSegments[0]);
    if (folderPrefix !== null) {
      return clampOrder(folderPrefix * 100 + (filePrefix ?? 50));
    }
    const folderRank = ranks?.dirRanks?.get(dirSegments[0]);
    if (folderRank !== undefined) {
      const f = filePrefix ?? ranks?.fileRanks?.get(rel) ?? 50;
      return clampOrder(folderRank * 100 + f);
    }
    return clampOrder(filePrefix !== null ? filePrefix * 10 : 500);
  }

  const segNums = dirSegments.map((seg, idx) => {
    const key = dirSegments.slice(0, idx + 1).join('/');
    return stableSegmentRank(seg, key, ranks?.dirRanks);
  });
  const fileNum = filePrefix ?? ranks?.fileRanks?.get(rel) ?? 50;

  if (segNums.length === 2) {
    const [d0, d1] = segNums;
    if (d0 >= 0 && d0 <= 19 && d1 >= 0 && d1 <= 49 && fileNum >= 0 && fileNum <= 99) {
      return d0 * 5000 + d1 * 100 + fileNum;
    }
    const c0 = Math.min(49, Math.max(0, d0));
    const c1 = Math.min(39, Math.max(0, d1));
    const cf = Math.min(49, Math.max(0, fileNum));
    return clampOrder(c0 * 2000 + c1 * 50 + cf);
  }

  // 3+ nested folder levels (e.g. grade / subject / topic / file)
  const d0 = Math.min(18, Math.max(0, segNums[0]));
  const d1 = Math.min(9, Math.max(0, segNums[1]));
  const d2 = Math.min(19, Math.max(0, segNums[2]));
  const deepOffset =
    segNums.length > 3
      ? segNums.slice(3).reduce((acc, val) => (acc * 7 + val) % 10, 0)
      : 0;
  const cf = Math.min(24, Math.max(0, fileNum));
  return clampOrder(d0 * 5000 + d1 * 500 + d2 * 25 + ((cf + deepOffset) % 25));
}

export function noteContentHash(note: NoteHashInput): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        title: note.title,
        topic: note.topic,
        summary: note.summary,
        content: note.content,
        order: note.order,
        ...(note.grade != null ? { grade: note.grade } : {}),
        ...(note.subject ? { subject: note.subject } : {}),
        ...(note.textbooks && note.textbooks.length > 0 ? { textbooks: note.textbooks } : {}),
      }),
    )
    .digest('hex');
}

function isDirectory(dir: string): boolean {
  try {
    return existsSync(dir) && statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function readTopicOverride(dir: string): string {
  const metaPath = path.join(dir, '_topic.txt');
  if (!existsSync(metaPath)) return '';
  try {
    return readFileSync(metaPath, 'utf8').trim();
  } catch {
    return '';
  }
}

export interface ScanMarkdownNotesResult {
  notes: LoadedMarkdownNote[];
  errors: string[];
}

/**
 * Scans and validates all Markdown study notes from `notesDir`, collecting
 * per-file validation/read errors instead of throwing so diagnostics (doctor)
 * and sync can tell a complete scan from a partial/incomplete one.
 */
export function scanMarkdownNotes(notesDir: string): ScanMarkdownNotesResult {
  const errors: string[] = [];
  const notes: LoadedMarkdownNote[] = [];

  if (!isDirectory(notesDir)) {
    errors.push(`Каталог заметок не найден: ${notesDir}`);
    return { notes, errors };
  }

  let files: Array<{ full: string; rel: string }> = [];
  try {
    files = walkMarkdownFiles(notesDir);
  } catch (error) {
    errors.push(
      `Не удалось просканировать ${notesDir}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return { notes, errors };
  }

  const ranks = buildSiblingRankMaps(files.map((f) => f.rel));
  const seenIds = new Set<string>();

  for (const { full, rel } of files) {
    try {
      const raw = readFileSync(full, 'utf8');
      const dirName = path.posix.dirname(rel);
      const fileName = path.posix.basename(rel);
      const folder = dirName === '.' ? '' : dirName.split('/').pop() || '';
      const fallbackOrder = computeFallbackOrder(rel, ranks);
      const topicFromDir = folder
        ? readTopicOverride(path.dirname(full)) || humanizeSlug(folder)
        : '';

      const parsed = parseNoteMarkdown(raw, {
        fallbackTitle: humanizeSlug(fileName),
        fallbackTopic: topicFromDir,
        fallbackOrder,
      });

      const validationError = validateNote(parsed);
      if (validationError) {
        errors.push(`Пропущен ${rel}: ${validationError}`);
        continue;
      }

      const clean = normalizeNote(parsed);
      const id = parsed.id || `repo:${rel.replace(/\.md$/i, '')}`;
      if (seenIds.has(id)) {
        errors.push(`Дубликат id "${id}" в ${rel}`);
      }
      seenIds.add(id);
      const order = clean.order ?? fallbackOrder;
      const grade = clean.grade ?? null;
      const subject = clean.subject ?? '';
      const textbooks = clean.textbooks ?? [];
      const hash = noteContentHash({ ...clean, order, grade, subject, textbooks });

      notes.push({
        id,
        rel,
        title: clean.title,
        topic: clean.topic,
        summary: clean.summary,
        content: clean.content,
        order,
        grade,
        subject,
        textbooks,
        hash,
      });
    } catch (error) {
      errors.push(
        `Не удалось прочитать ${rel}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return { notes, errors };
}

/**
 * Loads and validates all Markdown study notes from `notesDir` (default `content/notes`).
 */
export function loadMarkdownNotes(notesDir: string): LoadedMarkdownNote[] {
  const { notes, errors } = scanMarkdownNotes(notesDir);
  for (const message of errors) {
    if (!message.startsWith('Каталог заметок не найден:')) {
      console.warn(`[notes-sync] ${message}`);
    }
  }
  return notes;
}

function serializeSyncBatch(batch: LoadedMarkdownNote[]): string {
  return JSON.stringify(
    batch.map((note) => ({
      id: note.id,
      title: note.title,
      topic: note.topic,
      summary: note.summary,
      content: note.content,
      sort_order: note.order,
      grade: note.grade,
      subject: note.subject,
      content_hash: note.hash,
    })),
  );
}

async function batchInsertRepoNotes(sql: SqlClient, batch: LoadedMarkdownNote[]): Promise<number> {
  if (!batch.length) return 0;
  const payload = serializeSyncBatch(batch);
  const rows = await sql<{ id: string }>`
    INSERT INTO notes (id, title, topic, summary, content, sort_order, grade, subject, source, content_hash)
    SELECT v.id, v.title, v.topic, v.summary, v.content, v.sort_order, v.grade, v.subject, 'repo', v.content_hash
    FROM jsonb_to_recordset(${payload}::jsonb)
      AS v(id text, title text, topic text, summary text, content text, sort_order int, grade smallint, subject text, content_hash text)
    ON CONFLICT (id) DO NOTHING
    RETURNING id
  `;
  return rows.length;
}

async function batchUpdateRepoNotes(sql: SqlClient, batch: LoadedMarkdownNote[]): Promise<number> {
  if (!batch.length) return 0;
  const payload = serializeSyncBatch(batch);
  const rows = await sql<{ id: string }>`
    UPDATE notes AS n
    SET title = v.title,
        topic = v.topic,
        summary = v.summary,
        content = v.content,
        sort_order = v.sort_order,
        grade = v.grade,
        subject = v.subject,
        content_hash = v.content_hash,
        updated_at = now()
    FROM jsonb_to_recordset(${payload}::jsonb)
      AS v(id text, title text, topic text, summary text, content text, sort_order int, grade smallint, subject text, content_hash text)
    WHERE n.id = v.id
      AND n.source = 'repo'
    RETURNING n.id
  `;
  return rows.length;
}

async function batchDeleteRepoNotes(sql: SqlClient, ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  const rows = await sql<{ id: string }>`
    DELETE FROM notes
    WHERE id = ANY(${ids}::text[])
      AND source = 'repo'
    RETURNING id
  `;
  return rows.length;
}

/**
 * Idempotently syncs `.md` files from `content/notes` into the `notes` table.
 * - Uses 3 bulk prefetch queries + batched inserts/updates/deletes instead of per-file SQL loops.
 * - Inserts missing files (unless that exact file hash was deleted via UI/API).
 * - Updates existing `source = 'repo'` rows when `content_hash` changes.
 * - Removes stale `source = 'repo'` rows whose Markdown files were deleted after a complete,
 *   error-free directory scan. Incomplete scans (validation/read errors, duplicate ids, a
 *   missing external notes directory, or failed directory scan) suppress deletes entirely so
 *   partial scans never cascade away notes, progress, annotations, or links.
 * - Runs all database mutations (including textbook links) in a single atomic transaction.
 * - Never overwrites or removes rows manually created/edited (`source = 'db'`).
 */
export async function syncRepoNotes({
  sql,
  notesDir = resolveNotesDir(),
  loadNotes,
  includeBundledNotes = false,
}: SyncRepoNotesInput): Promise<SyncRepoNotesResult> {
  const hasNotesDir = isDirectory(notesDir);
  const hasBundledDir = includeBundledNotes && isDirectory(BUNDLED_NOTES_DIR);

  if (!hasNotesDir && !hasBundledDir) {
    return { scanned: 0, inserted: 0, updated: 0, deleted: 0 };
  }

  let incomplete = false;
  const scanErrors: string[] = [];
  const rawFiles: LoadedMarkdownNote[] = [];

  if (hasNotesDir) {
    if (loadNotes) {
      rawFiles.push(...loadNotes(notesDir));
    } else {
      const scan = scanMarkdownNotes(notesDir);
      rawFiles.push(...scan.notes);
      if (scan.errors.length > 0) {
        incomplete = true;
        scanErrors.push(...scan.errors);
      }
    }
  } else {
    // External notes dir is missing even though bundled notes keep the sync alive.
    incomplete = true;
  }

  if (includeBundledNotes) {
    if (!hasBundledDir) {
      incomplete = true;
    } else {
      const externalIds = new Set(rawFiles.map((note) => note.id));
      if (loadNotes) {
        rawFiles.push(
          ...loadNotes(BUNDLED_NOTES_DIR).filter((note) => !externalIds.has(note.id)),
        );
      } else {
        const bundledScan = scanMarkdownNotes(BUNDLED_NOTES_DIR);
        if (bundledScan.errors.length > 0) {
          incomplete = true;
          scanErrors.push(...bundledScan.errors);
        }
        rawFiles.push(...bundledScan.notes.filter((note) => !externalIds.has(note.id)));
      }
    }
  }

  for (const message of scanErrors) {
    console.warn(`[notes-sync] ${message}`);
  }

  // Deduplicate by note ID so batch statements never encounter conflicting duplicate keys.
  // Duplicate IDs mean the scan cannot be trusted to represent the full notes set.
  const seenIds = new Set<string>();
  const files: LoadedMarkdownNote[] = [];
  for (const note of rawFiles) {
    if (seenIds.has(note.id)) {
      console.warn(`[notes-sync] Дубликат id "${note.id}" в ${note.rel}, пропущен`);
      incomplete = true;
      continue;
    }
    seenIds.add(note.id);
    files.push(note);
  }

  return runInTx(sql, async (txSql) => {
    if (!files.length) {
      if (incomplete) {
        return { scanned: 0, inserted: 0, updated: 0, deleted: 0 };
      }
      const staleRepoRows = await txSql<{ id: string }>`
        SELECT id
        FROM notes
        WHERE source = 'repo'
      `;
      let deleted = 0;
      const staleIds = staleRepoRows.map((row) => String(row.id));
      for (let i = 0; i < staleIds.length; i += SYNC_BATCH_SIZE) {
        deleted += await batchDeleteRepoNotes(txSql, staleIds.slice(i, i + SYNC_BATCH_SIZE));
      }
      return { scanned: 0, inserted: 0, updated: 0, deleted };
    }

    const ids = files.map((note) => note.id);
    const deletedKeys = ids.map((id) => `deleted_repo_note:${id}`);

    const existingRows = await txSql<{ id: string; source: string; content_hash: string | null }>`
      SELECT id, source, content_hash
      FROM notes
      WHERE id = ANY(${ids}::text[]) OR source = 'repo'
    `;
    const deletedRows = await txSql<{ key: string; value: string }>`
      SELECT key, value
      FROM app_meta
      WHERE key = ANY(${deletedKeys}::text[])
    `;
    const linkedRows = await txSql<{ note_id: string }>`
      SELECT DISTINCT note_id
      FROM note_textbooks
      WHERE note_id = ANY(${ids}::text[])
    `;

    const existingById = new Map(existingRows.map((row) => [String(row.id), row]));
    const deletedByKey = new Map(deletedRows.map((row) => [String(row.key), String(row.value)]));
    const linkedNoteIds = new Set(linkedRows.map((row) => String(row.note_id)));

    const toDeleteIds: string[] = [];
    if (!incomplete) {
      for (const row of existingRows) {
        const rowId = String(row.id);
        if (row.source === 'repo' && !seenIds.has(rowId)) {
          toDeleteIds.push(rowId);
        }
      }
    }

    const toInsert: LoadedMarkdownNote[] = [];
    const toUpdate: LoadedMarkdownNote[] = [];
    const staleDeletedKeys: string[] = [];
    const toSyncTextbooks: LoadedMarkdownNote[] = [];

    for (const note of files) {
      const existing = existingById.get(note.id);
      if (!existing) {
        const deletedKey = `deleted_repo_note:${note.id}`;
        const deletedHash = deletedByKey.get(deletedKey);
        if (deletedHash === note.hash) continue;
        if (deletedHash !== undefined) {
          staleDeletedKeys.push(deletedKey);
        }
        toInsert.push(note);
        if (note.textbooks.length > 0) {
          toSyncTextbooks.push(note);
        }
        continue;
      }

      if (existing.source === 'repo' && existing.content_hash !== note.hash) {
        toUpdate.push(note);
        toSyncTextbooks.push(note);
      } else if (
        existing.source === 'repo' &&
        note.textbooks.length > 0 &&
        !linkedNoteIds.has(note.id)
      ) {
        toSyncTextbooks.push(note);
      }
    }

    let inserted = 0;
    let updated = 0;
    let deleted = 0;

    for (let i = 0; i < toDeleteIds.length; i += SYNC_BATCH_SIZE) {
      deleted += await batchDeleteRepoNotes(txSql, toDeleteIds.slice(i, i + SYNC_BATCH_SIZE));
    }

    for (let i = 0; i < toInsert.length; i += SYNC_BATCH_SIZE) {
      inserted += await batchInsertRepoNotes(txSql, toInsert.slice(i, i + SYNC_BATCH_SIZE));
    }

    if (staleDeletedKeys.length > 0) {
      await txSql`DELETE FROM app_meta WHERE key = ANY(${staleDeletedKeys}::text[])`;
    }

    for (let i = 0; i < toUpdate.length; i += SYNC_BATCH_SIZE) {
      updated += await batchUpdateRepoNotes(txSql, toUpdate.slice(i, i + SYNC_BATCH_SIZE));
    }

    for (const note of toSyncTextbooks) {
      await replaceNoteTextbooks(txSql, note.id, note.textbooks);
    }

    return { scanned: files.length, inserted, updated, deleted };
  });
}
