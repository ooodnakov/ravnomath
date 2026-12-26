import { randomUUID } from 'node:crypto';
import { normalizeNote, validateNote, type NoteInput } from '../../lib.ts';
import { toIso } from '../../shared/contracts/common.ts';
import type { Note } from '../../shared/contracts/notes.ts';
import type { NoteTextbookRef } from '../../shared/contracts/textbooks.ts';
import { countMarkdownSections } from '../../shared/math/frontmatter.ts';
import { noteContentHash } from '../notes-sync.ts';
import { validateNoteMarkup, type NoteMarkupIssue } from '../shared/note-validator.ts';
import type { DbRow, SqlClient } from '../types.ts';
import { resolveExplicitVisibility } from './homework-service.ts';
import { getNoteTextbooksMap, replaceNoteTextbooks } from './textbooks.ts';

export interface NoteWriteActor {
  id: string | null;
  isAdmin: boolean;
}

export type NoteCreateResult =
  | { ok: false; status: 400; error: string }
  | { ok: true; note: Note; warnings: NoteMarkupIssue[] };

export type NoteMutationResult =
  | { ok: false; status: 400 | 403 | 404; error: string }
  | { ok: true; note: Note; warnings: NoteMarkupIssue[] };

export type NoteDeleteResult =
  | { ok: false; status: 403 | 404; error: string }
  | { ok: true };

export interface CreateNoteCoreInput {
  sql: SqlClient;
  body: Record<string, unknown>;
  actor: NoteWriteActor;
  /** Admin-only legacy create semantics: custom id, upsert and repo source provenance. */
  adminOptions?: boolean;
}

export interface UpdateNoteCoreInput {
  sql: SqlClient;
  id: string;
  body: Record<string, unknown>;
  actor: NoteWriteActor;
}

export interface DeleteNoteCoreInput {
  sql: SqlClient;
  id: string;
  actor: NoteWriteActor;
}

function parseRowGrade(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isInteger(n) && n >= 5 && n <= 11 ? n : null;
}

export function formatNoteRow(
  row: DbRow,
  textbooks: NoteTextbookRef[] = [],
  options: { slim?: boolean } = {},
): Note {
  const rawContent = typeof row.content === 'string' ? row.content : String(row.content ?? '');
  const sectionCount =
    row.section_count !== undefined &&
    row.section_count !== null &&
    Number.isFinite(Number(row.section_count))
      ? Math.max(0, Math.trunc(Number(row.section_count)))
      : countMarkdownSections(rawContent);
  return {
    id: String(row.id),
    title: String(row.title),
    topic: typeof row.topic === 'string' ? row.topic : '',
    summary: typeof row.summary === 'string' ? row.summary : '',
    content: options.slim ? '' : rawContent,
    order: typeof row.sort_order === 'number' ? row.sort_order : Number(row.sort_order ?? 1000),
    grade: parseRowGrade(row.grade),
    subject: typeof row.subject === 'string' ? row.subject : '',
    sectionCount,
    source: row.source === 'repo' ? 'repo' : 'db',
    moduleId: row.module_id ? String(row.module_id) : null,
    isPublic: row.is_public !== false,
    createdBy: row.created_by ? String(row.created_by) : null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    textbooks,
  };
}

function validateNoteWrite(
  body: Record<string, unknown>,
): { ok: true; warnings: NoteMarkupIssue[] } | { ok: false; error: string } {
  const error = validateNote(body);
  if (error) return { ok: false, error };
  const markup = validateNoteMarkup({
    title: typeof body.title === 'string' ? body.title : undefined,
    topic: typeof body.topic === 'string' ? body.topic : undefined,
    summary: typeof body.summary === 'string' ? body.summary : undefined,
    content: typeof body.content === 'string' ? body.content : '',
    strictEditorial: false,
  });
  if (!markup.ok) {
    const details = markup.errors.slice(0, 6).map((item) => `- ${item.message}`).join('\n');
    return {
      ok: false,
      error: `Ошибки в разметке урока (проверьте схему anymath://schema/lesson):\n${details}`,
    };
  }
  return { ok: true, warnings: markup.warnings };
}

export async function createNoteCore({
  sql,
  body,
  actor,
  adminOptions = false,
}: CreateNoteCoreInput): Promise<NoteCreateResult> {
  const validation = validateNoteWrite(body);
  if (!validation.ok) return { ok: false, status: 400, error: validation.error };

  const clean = normalizeNote(body as unknown as NoteInput);
  const customId =
    adminOptions && actor.isAdmin && typeof body.id === 'string' && body.id.trim() && body.id.trim().length <= 160
      ? body.id.trim()
      : '';
  const id = customId || randomUUID();
  const sortOrder = clean.order ?? 1000;
  const grade = clean.grade ?? null;
  const subject = clean.subject ?? '';
  const source = adminOptions && actor.isAdmin && body.source === 'repo' ? 'repo' : 'db';
  const hash = noteContentHash({ ...clean, order: sortOrder, grade, subject });
  const moduleId =
    body.moduleId === undefined
      ? null
      : typeof body.moduleId === 'string' && body.moduleId.trim()
        ? body.moduleId.trim()
        : null;
  const explicitVis = resolveExplicitVisibility(body);
  const isPublic = explicitVis !== undefined ? explicitVis : !moduleId;
  const createdBy = actor.id;

  const rows =
    customId && body.upsert
      ? await sql`
          INSERT INTO notes (id, title, topic, summary, content, sort_order, grade, subject, source, content_hash, module_id, is_public, created_by)
          VALUES (${id}, ${clean.title}, ${clean.topic}, ${clean.summary}, ${clean.content}, ${sortOrder}, ${grade}, ${subject}, ${source}, ${hash}, ${moduleId}, ${isPublic}, ${createdBy})
          ON CONFLICT (id) DO UPDATE SET
            title = EXCLUDED.title,
            topic = EXCLUDED.topic,
            summary = EXCLUDED.summary,
            content = EXCLUDED.content,
            sort_order = EXCLUDED.sort_order,
            grade = EXCLUDED.grade,
            subject = EXCLUDED.subject,
            source = EXCLUDED.source,
            content_hash = EXCLUDED.content_hash,
            module_id = COALESCE(EXCLUDED.module_id, notes.module_id),
            is_public = CASE
              WHEN ${explicitVis !== undefined} THEN EXCLUDED.is_public
              WHEN EXCLUDED.module_id IS NOT NULL THEN false
              ELSE notes.is_public
            END,
            updated_at = now()
          RETURNING id, title, topic, summary, content, sort_order, grade, subject, source, module_id, is_public, created_by, created_at, updated_at
        `
      : await sql`
          INSERT INTO notes (id, title, topic, summary, content, sort_order, grade, subject, source, content_hash, module_id, is_public, created_by)
          VALUES (${id}, ${clean.title}, ${clean.topic}, ${clean.summary}, ${clean.content}, ${sortOrder}, ${grade}, ${subject}, ${source}, ${hash}, ${moduleId}, ${isPublic}, ${createdBy})
          RETURNING id, title, topic, summary, content, sort_order, grade, subject, source, module_id, is_public, created_by, created_at, updated_at
        `;
  if (clean.textbooks !== undefined) {
    await replaceNoteTextbooks(sql, id, clean.textbooks);
  }
  const textbooks = (await getNoteTextbooksMap(sql, [id])).get(id) ?? [];
  return { ok: true, note: formatNoteRow(rows[0], textbooks), warnings: validation.warnings };
}

export async function updateNoteCore({
  sql,
  id: rawId,
  body,
  actor,
}: UpdateNoteCoreInput): Promise<NoteMutationResult> {
  const id = rawId.trim();
  if (!id) return { ok: false, status: 400, error: 'Некорректные данные' };

  const validation = validateNoteWrite(body);
  if (!validation.ok) return { ok: false, status: 400, error: validation.error };

  const existingRows = await sql<{
    id: string;
    sort_order: number | null;
    grade: number | null;
    subject: string | null;
    module_id: string | null;
    is_public: boolean | null;
    created_by: string | null;
  }>`
    SELECT id, sort_order, grade, subject, module_id, is_public, created_by
    FROM notes
    WHERE id = ${id}
    LIMIT 1
  `;
  if (!existingRows.length) return { ok: false, status: 404, error: 'Конспект не найден' };
  const existing = existingRows[0];
  if (!actor.isAdmin && (!actor.id || existing.created_by !== actor.id)) {
    return { ok: false, status: 403, error: 'Нет доступа к этому уроку' };
  }

  const clean = normalizeNote(body as unknown as NoteInput);
  const source = actor.isAdmin && body.source === 'repo' ? 'repo' : 'db';
  const nextOrder = clean.order !== null ? clean.order : Number(existing.sort_order ?? 1000);
  const nextGrade = clean.grade !== undefined ? clean.grade : parseRowGrade(existing.grade);
  const nextSubject =
    clean.subject !== undefined ? clean.subject : typeof existing.subject === 'string' ? existing.subject : '';
  const nextModuleId =
    body.moduleId === undefined
      ? existing.module_id || null
      : typeof body.moduleId === 'string' && body.moduleId.trim()
        ? body.moduleId.trim()
        : null;
  const nextIsPublic = resolveExplicitVisibility(body) ?? (existing.is_public !== false);
  const hash = noteContentHash({ ...clean, order: nextOrder, grade: nextGrade, subject: nextSubject });

  const rows = await sql`
    UPDATE notes
    SET title = ${clean.title},
        topic = ${clean.topic},
        summary = ${clean.summary},
        content = ${clean.content},
        sort_order = ${nextOrder},
        grade = ${nextGrade},
        subject = ${nextSubject},
        source = ${source},
        module_id = ${nextModuleId},
        is_public = ${nextIsPublic},
        content_hash = ${hash},
        updated_at = now()
    WHERE id = ${id}
    RETURNING id, title, topic, summary, content, sort_order, grade, subject, source, module_id, is_public, created_by, created_at, updated_at
  `;
  if (!rows.length) return { ok: false, status: 404, error: 'Конспект не найден' };
  if (clean.textbooks !== undefined) {
    await replaceNoteTextbooks(sql, id, clean.textbooks);
  }
  const textbooks = (await getNoteTextbooksMap(sql, [id])).get(id) ?? [];
  return { ok: true, note: formatNoteRow(rows[0], textbooks), warnings: validation.warnings };
}

export async function deleteNoteCore({
  sql,
  id: rawId,
  actor,
}: DeleteNoteCoreInput): Promise<NoteDeleteResult> {
  const id = rawId.trim();
  if (!id) return { ok: false, status: 404, error: 'Конспект не найден' };

  const existingRows = await sql<{ id: string; created_by: string | null }>`
    SELECT id, created_by
    FROM notes
    WHERE id = ${id}
    LIMIT 1
  `;
  if (!existingRows.length) return { ok: false, status: 404, error: 'Конспект не найден' };
  if (!actor.isAdmin && (!actor.id || existingRows[0].created_by !== actor.id)) {
    return { ok: false, status: 403, error: 'Нет доступа к этому уроку' };
  }

  const rows = await sql<{ id: string; source: string; content_hash: string | null }>`
    DELETE FROM notes WHERE id = ${id} RETURNING id, source, content_hash
  `;
  if (!rows.length) return { ok: false, status: 404, error: 'Конспект не найден' };
  if (rows[0].source === 'repo' && rows[0].content_hash) {
    const deletedKey = `deleted_repo_note:${id}`;
    await sql`
      INSERT INTO app_meta (key, value)
      VALUES (${deletedKey}, ${rows[0].content_hash})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
    `;
  }
  return { ok: true };
}
