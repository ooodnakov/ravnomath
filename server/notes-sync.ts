import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { validateNote, normalizeNote, type NormalizedNoteTextbookRef } from '../lib.ts';
import {
  humanizeSlug,
  numericPrefixOf,
  parseNoteMarkdown,
} from '../src/math/frontmatter.ts';
import { replaceNoteTextbooks } from './modules/textbooks.ts';
import { resolveNotesDir } from './shared/content-paths.ts';
import type { SqlClient } from './types.ts';

export interface NoteHashInput {
  title: string;
  topic: string;
  summary: string;
  content: string;
  order: number | null;
  textbooks?: NormalizedNoteTextbookRef[];
}

export interface LoadedMarkdownNote extends NoteHashInput {
  id: string;
  rel: string;
  order: number;
  textbooks: NormalizedNoteTextbookRef[];
  hash: string;
}

export interface SyncRepoNotesInput {
  sql: SqlClient;
  notesDir?: string;
}

export interface SyncRepoNotesResult {
  scanned: number;
  inserted: number;
  updated: number;
}

function walkMarkdownFiles(dir: string, baseDir = dir): Array<{ full: string; rel: string }> {
  if (!existsSync(dir)) return [];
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

export function noteContentHash(note: NoteHashInput): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        title: note.title,
        topic: note.topic,
        summary: note.summary,
        content: note.content,
        order: note.order,
        ...(note.textbooks && note.textbooks.length > 0 ? { textbooks: note.textbooks } : {}),
      }),
    )
    .digest('hex');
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

/**
 * Loads and validates all Markdown study notes from `notesDir` (default `content/notes`).
 */
export function loadMarkdownNotes(notesDir: string): LoadedMarkdownNote[] {
  const files = walkMarkdownFiles(notesDir);
  const loaded: LoadedMarkdownNote[] = [];

  for (const { full, rel } of files) {
    const raw = readFileSync(full, 'utf8');
    const dirName = path.posix.dirname(rel);
    const fileName = path.posix.basename(rel);
    const folder = dirName === '.' ? '' : dirName.split('/').pop() || '';
    const folderOrder = folder ? numericPrefixOf(folder) : null;
    const fileOrder = numericPrefixOf(fileName);
    const fallbackOrder =
      folderOrder !== null
        ? folderOrder * 100 + (fileOrder ?? 50)
        : fileOrder !== null
          ? fileOrder * 10
          : 500;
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
      console.warn(`[notes-sync] Пропущен ${rel}: ${validationError}`);
      continue;
    }

    const clean = normalizeNote(parsed);
    const id = parsed.id || `repo:${rel.replace(/\.md$/i, '')}`;
    const order = clean.order ?? fallbackOrder;
    const textbooks = clean.textbooks ?? [];
    const hash = noteContentHash({ ...clean, order, textbooks });

    loaded.push({
      id,
      rel,
      title: clean.title,
      topic: clean.topic,
      summary: clean.summary,
      content: clean.content,
      order,
      textbooks,
      hash,
    });
  }

  return loaded;
}

/**
 * Idempotently syncs `.md` files from `content/notes` into the `notes` table.
 * - Inserts missing files (unless that exact file hash was deleted via UI/API).
 * - Updates existing `source = 'repo'` rows when `content_hash` changes.
 * - Never overwrites rows manually edited (`source = 'db'`).
 */
export async function syncRepoNotes({
  sql,
  notesDir = resolveNotesDir(),
}: SyncRepoNotesInput): Promise<SyncRepoNotesResult> {
  const files = loadMarkdownNotes(notesDir);
  let inserted = 0;
  let updated = 0;

  for (const note of files) {
    const existing = await sql<{ id: string; source: string; content_hash: string | null }>`
      SELECT id, source, content_hash FROM notes WHERE id=${note.id}
    `;
    if (!existing.length) {
      const deletedKey = `deleted_repo_note:${note.id}`;
      const deleted = await sql<{ value: string }>`SELECT value FROM app_meta WHERE key=${deletedKey}`;
      if (deleted.length && deleted[0].value === note.hash) continue;
      await sql`
        INSERT INTO notes (id, title, topic, summary, content, sort_order, source, content_hash)
        VALUES (${note.id}, ${note.title}, ${note.topic}, ${note.summary}, ${note.content}, ${note.order}, 'repo', ${note.hash})
        ON CONFLICT (id) DO NOTHING
      `;
      if (note.textbooks.length > 0) {
        await replaceNoteTextbooks(sql, note.id, note.textbooks);
      }
      if (deleted.length) {
        await sql`DELETE FROM app_meta WHERE key=${deletedKey}`;
      }
      inserted += 1;
      continue;
    }

    const row = existing[0];
    if (row.source === 'repo' && row.content_hash !== note.hash) {
      await sql`
        UPDATE notes
        SET title=${note.title}, topic=${note.topic}, summary=${note.summary}, content=${note.content}, sort_order=${note.order}, content_hash=${note.hash}, updated_at=now()
        WHERE id=${note.id} AND source='repo'
      `;
      await replaceNoteTextbooks(sql, note.id, note.textbooks);
      updated += 1;
    } else if (row.source === 'repo' && note.textbooks.length > 0) {
      const linked = await sql<{ note_id: string }>`
        SELECT note_id FROM note_textbooks WHERE note_id = ${note.id} LIMIT 1
      `;
      if (!linked.length) {
        await replaceNoteTextbooks(sql, note.id, note.textbooks);
      }
    }
  }

  return { scanned: files.length, inserted, updated };
}
