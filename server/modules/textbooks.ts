import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Hono } from 'hono';
import {
  toIso,
  type AssertSatisfies,
  type ExtractHonoSchema,
} from '../../shared/contracts/common.ts';
import {
  TEXTBOOK_ID_RE,
  createAdminTextbookRoute,
  createTeacherTextbookRoute,
  deleteAdminTextbookRoute,
  listPublicTextbooksRoute,
  listTeacherTextbooksRoute,
  updateAdminTextbookRoute,
  type NoteTextbookRef,
  type NoteTextbookRefInput,
  type TextbookLessonLink,
  type TextbookWithLessons,
  type TextbookWriteBody,
  type TextbooksRpcApp,
} from '../../shared/contracts/textbooks.ts';
import { slugifyFilename } from '../../src/math/frontmatter.ts';
import { resolveTextbooksPath } from '../shared/content-paths.ts';
import { getAccessibleLessonIds, type LessonAccessCandidate } from '../shared/entitlements.ts';
import { runInTx } from '../shared/http.ts';
import { createOpenApiSubApp } from '../shared/openapi.ts';
import type { AppDeps, AppEnv, DbRow, SqlClient } from '../types.ts';

export interface TextbookCatalogEntry {
  id: string;
  title: string;
  authors: string;
  grade: string;
  year: number | null;
  subject: string;
  publisher: string;
  url: string;
  sortOrder: number;
}

export interface SyncTextbooksInput {
  sql: SqlClient;
  textbooksPath?: string;
}

export interface SyncTextbooksResult {
  scanned: number;
  upserted: number;
}

export interface ListTextbooksOptions {
  filterLesson?: (lesson: { id: string; moduleId: string | null; isPublic: boolean }) => Promise<boolean> | boolean;
  filterLessons?: (lessons: ReadonlyArray<LessonAccessCandidate>) => Promise<Set<string>> | Set<string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function cleanString(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

function parseOptionalYear(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const num = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : Number.NaN;
  if (!Number.isFinite(num)) return null;
  const year = Math.trunc(num);
  if (year < 1800 || year > 2100) return null;
  return year;
}

function parseOptionalSortOrder(value: unknown, fallback = 100): number {
  if (value === undefined || value === null || value === '') return fallback;
  const num = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : Number.NaN;
  if (!Number.isFinite(num)) return fallback;
  const order = Math.trunc(num);
  if (Math.abs(order) > 100000) return fallback;
  return order;
}

function sanitizeSafeUrl(value: unknown): string {
  const raw = cleanString(value, 500);
  if (!raw) return '';
  return /^https?:\/\//i.test(raw) ? raw : '';
}

function formatTextbookRow(
  row: DbRow,
  lessons: TextbookLessonLink[] = [],
  questionCount = 0,
): TextbookWithLessons {
  return {
    id: String(row.id),
    title: String(row.title),
    authors: typeof row.authors === 'string' ? row.authors : '',
    grade: typeof row.grade === 'string' ? row.grade : '',
    year:
      typeof row.year === 'number'
        ? row.year
        : row.year !== null && row.year !== undefined && Number.isFinite(Number(row.year))
          ? Math.trunc(Number(row.year))
          : null,
    subject: typeof row.subject === 'string' && row.subject.trim() ? row.subject : 'Математика',
    publisher: typeof row.publisher === 'string' ? row.publisher : '',
    url: typeof row.url === 'string' ? row.url : '',
    sortOrder: typeof row.sort_order === 'number' ? row.sort_order : Number(row.sort_order ?? 100),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    lessonCount: lessons.length,
    questionCount,
    lessons,
  };
}

async function getTextbookQuestionCountsMap(
  sql: SqlClient,
  textbookIds?: ReadonlyArray<string>,
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (textbookIds && textbookIds.length === 0) return counts;

  const rows = textbookIds
    ? await sql<{ textbook_id: string; cnt: number | string }>`
        SELECT textbook_id, COUNT(*)::int AS cnt
        FROM question_bank
        WHERE textbook_id = ANY(${[...textbookIds]}::text[])
        GROUP BY textbook_id
      `
    : await sql<{ textbook_id: string; cnt: number | string }>`
        SELECT textbook_id, COUNT(*)::int AS cnt
        FROM question_bank
        WHERE textbook_id IS NOT NULL AND textbook_id <> ''
        GROUP BY textbook_id
      `;

  for (const row of rows) {
    const id = typeof row.textbook_id === 'string' ? row.textbook_id.trim() : '';
    if (!id) continue;
    counts.set(id, Number(row.cnt ?? 0));
  }
  return counts;
}

/**
 * Reads an optional external JSON catalog of textbooks (`content/textbooks.json`).
 * Returns `[]` gracefully if the file is absent or unreadable.
 */
export function loadTextbooksCatalog(
  textbooksPath = resolveTextbooksPath(),
): TextbookCatalogEntry[] {
  const resolved = path.resolve(textbooksPath);
  if (!existsSync(resolved)) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(resolved, 'utf8'));
  } catch (error) {
    console.warn(
      `[textbooks-sync] Не удалось прочитать каталог учебников ${resolved}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return [];
  }

  if (!Array.isArray(parsed)) {
    console.warn(`[textbooks-sync] Ожидался JSON-массив в ${resolved}`);
    return [];
  }

  const seen = new Set<string>();
  const entries: TextbookCatalogEntry[] = [];

  for (let idx = 0; idx < parsed.length; idx += 1) {
    const item = parsed[idx];
    if (!isRecord(item)) {
      console.warn(`[textbooks-sync] Пропущена некорректная запись #${idx + 1} в ${resolved}`);
      continue;
    }

    const id = typeof item.id === 'string' ? item.id.trim().toLowerCase() : '';
    const title = cleanString(item.title, 240);
    if (!id || !TEXTBOOK_ID_RE.test(id) || !title) {
      console.warn(`[textbooks-sync] Пропущена запись #${idx + 1} с некорректным id или title в ${resolved}`);
      continue;
    }
    if (seen.has(id)) continue;
    seen.add(id);

    const subject = cleanString(item.subject, 80) || 'Математика';
    entries.push({
      id,
      title,
      authors: cleanString(item.authors, 240),
      grade: cleanString(item.grade, 60),
      year: parseOptionalYear(item.year),
      subject,
      publisher: cleanString(item.publisher, 160),
      url: sanitizeSafeUrl(item.url),
      sortOrder: parseOptionalSortOrder(item.sortOrder ?? item.sort_order, 100),
    });
  }

  return entries;
}

/**
 * Idempotently upserts entries from `textbooks.json` into the `textbooks` table.
 */
export async function syncTextbooks({
  sql,
  textbooksPath = resolveTextbooksPath(),
}: SyncTextbooksInput): Promise<SyncTextbooksResult> {
  const entries = loadTextbooksCatalog(textbooksPath);
  let upserted = 0;

  for (const entry of entries) {
    await sql`
      INSERT INTO textbooks (id, title, authors, grade, year, subject, publisher, url, sort_order)
      VALUES (
        ${entry.id},
        ${entry.title},
        ${entry.authors},
        ${entry.grade},
        ${entry.year},
        ${entry.subject},
        ${entry.publisher},
        ${entry.url},
        ${entry.sortOrder}
      )
      ON CONFLICT (id) DO UPDATE SET
        title = EXCLUDED.title,
        authors = EXCLUDED.authors,
        grade = EXCLUDED.grade,
        year = EXCLUDED.year,
        subject = EXCLUDED.subject,
        publisher = EXCLUDED.publisher,
        url = EXCLUDED.url,
        sort_order = EXCLUDED.sort_order,
        updated_at = now()
    `;
    upserted += 1;
  }

  return { scanned: entries.length, upserted };
}

/**
 * Batch-fetches hydrated textbook references for the given note IDs.
 */
export async function getNoteTextbooksMap(
  sql: SqlClient,
  noteIds: string[],
): Promise<Map<string, NoteTextbookRef[]>> {
  const result = new Map<string, NoteTextbookRef[]>();
  const uniqueIds = [...new Set(noteIds.filter((id) => typeof id === 'string' && id.trim().length > 0))];
  if (!uniqueIds.length) return result;

  const rows = await sql`
    SELECT
      nt.note_id,
      nt.textbook_id,
      nt.section,
      nt.pages,
      t.title,
      t.authors,
      t.grade,
      t.year,
      t.subject,
      t.publisher,
      t.url
    FROM note_textbooks nt
    JOIN textbooks t ON t.id = nt.textbook_id
    WHERE nt.note_id = ANY(${uniqueIds}::text[])
    ORDER BY nt.sort_order ASC, t.sort_order ASC, t.title ASC, nt.section ASC
  `;

  const textbookIds = [...new Set(rows.map((row) => String(row.textbook_id)))];
  const questionCounts = await getTextbookQuestionCountsMap(sql, textbookIds);

  for (const row of rows) {
    const noteId = String(row.note_id);
    const tbId = String(row.textbook_id);
    const list = result.get(noteId) ?? [];
    list.push({
      textbookId: tbId,
      title: String(row.title),
      authors: typeof row.authors === 'string' ? row.authors : '',
      grade: typeof row.grade === 'string' ? row.grade : '',
      year:
        typeof row.year === 'number'
          ? row.year
          : row.year !== null && row.year !== undefined && Number.isFinite(Number(row.year))
            ? Math.trunc(Number(row.year))
            : null,
      subject: typeof row.subject === 'string' && row.subject.trim() ? row.subject : 'Математика',
      publisher: typeof row.publisher === 'string' ? row.publisher : '',
      url: typeof row.url === 'string' ? row.url : '',
      section: typeof row.section === 'string' ? row.section : '',
      pages: typeof row.pages === 'string' ? row.pages : '',
      questionCount: questionCounts.get(tbId) ?? 0,
    });
    result.set(noteId, list);
  }

  return result;
}

/**
 * Replaces all textbook citations for a lesson inside a transaction.
 * Automatically inserts a minimal stub row into `textbooks` (ON CONFLICT DO NOTHING)
 * when a referenced `textbookId` is not yet registered, so sync never fails FK constraints.
 */
export async function replaceNoteTextbooks(
  sql: SqlClient,
  noteId: string,
  refs: ReadonlyArray<NoteTextbookRefInput>,
): Promise<void> {
  const seen = new Set<string>();
  const normalized: Array<{ textbookId: string; section: string; pages: string }> = [];

  for (const ref of refs) {
    if (!ref || typeof ref.textbookId !== 'string') continue;
    const textbookId = ref.textbookId.trim();
    if (!textbookId || !TEXTBOOK_ID_RE.test(textbookId)) continue;
    const section = typeof ref.section === 'string' ? ref.section.trim().slice(0, 200) : '';
    const pages = typeof ref.pages === 'string' ? ref.pages.trim().slice(0, 80) : '';
    const key = `${textbookId}\0${section}`;
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push({ textbookId, section, pages });
  }

  await runInTx(sql, async (tx) => {
    await tx`DELETE FROM note_textbooks WHERE note_id = ${noteId}`;
    for (let idx = 0; idx < normalized.length; idx += 1) {
      const ref = normalized[idx];
      await tx`
        INSERT INTO textbooks (id, title)
        VALUES (${ref.textbookId}, ${ref.textbookId})
        ON CONFLICT (id) DO NOTHING
      `;
      await tx`
        INSERT INTO note_textbooks (note_id, textbook_id, section, pages, sort_order)
        VALUES (${noteId}, ${ref.textbookId}, ${ref.section}, ${ref.pages}, ${idx})
        ON CONFLICT (note_id, textbook_id, section) DO UPDATE SET
          pages = EXCLUDED.pages,
          sort_order = EXCLUDED.sort_order
      `;
    }
  });
}

export async function listTextbooksWithLessons(
  sql: SqlClient,
  options: ListTextbooksOptions = {},
): Promise<TextbookWithLessons[]> {
  const textbookRows = await sql`
    SELECT id, title, authors, grade, year, subject, publisher, url, sort_order, created_at, updated_at
    FROM textbooks
    ORDER BY sort_order ASC, title ASC, id ASC
  `;
  if (!textbookRows.length) return [];

  const linkRows = await sql`
    SELECT
      nt.textbook_id,
      nt.section,
      nt.pages,
      n.id AS note_id,
      n.title AS note_title,
      n.topic AS note_topic,
      n.module_id AS note_module_id,
      n.is_public AS note_is_public
    FROM note_textbooks nt
    JOIN notes n ON n.id = nt.note_id
    ORDER BY n.sort_order ASC, n.title ASC, nt.sort_order ASC, nt.section ASC
  `;

  let allowedSet: Set<string> | null = null;
  if (options.filterLessons) {
    const uniqueCandidates = new Map<string, LessonAccessCandidate>();
    for (const row of linkRows) {
      const noteId = String(row.note_id);
      if (!uniqueCandidates.has(noteId)) {
        uniqueCandidates.set(noteId, {
          id: noteId,
          moduleId: row.note_module_id ? String(row.note_module_id) : null,
          isPublic: row.note_is_public !== false,
        });
      }
    }
    allowedSet = await options.filterLessons([...uniqueCandidates.values()]);
  }

  const accessCache = new Map<string, boolean>();
  const lessonsByTextbook = new Map<string, TextbookLessonLink[]>();

  for (const row of linkRows) {
    const noteId = String(row.note_id);
    if (allowedSet !== null) {
      if (!allowedSet.has(noteId)) continue;
    } else if (options.filterLesson) {
      let allowed = accessCache.get(noteId);
      if (allowed === undefined) {
        allowed = await options.filterLesson({
          id: noteId,
          moduleId: row.note_module_id ? String(row.note_module_id) : null,
          isPublic: row.note_is_public !== false,
        });
        accessCache.set(noteId, allowed);
      }
      if (!allowed) continue;
    }

    const textbookId = String(row.textbook_id);
    const list = lessonsByTextbook.get(textbookId) ?? [];
    list.push({
      id: noteId,
      title: String(row.note_title),
      topic: typeof row.note_topic === 'string' ? row.note_topic : '',
      section: typeof row.section === 'string' ? row.section : '',
      pages: typeof row.pages === 'string' ? row.pages : '',
    });
    lessonsByTextbook.set(textbookId, list);
  }

  const questionCounts = await getTextbookQuestionCountsMap(sql);
  return textbookRows.map((row) => {
    const id = String(row.id);
    return formatTextbookRow(row, lessonsByTextbook.get(id) ?? [], questionCounts.get(id) ?? 0);
  });
}

async function getTextbookWithLessons(
  sql: SqlClient,
  id: string,
): Promise<TextbookWithLessons | null> {
  const textbookRows = await sql`
    SELECT id, title, authors, grade, year, subject, publisher, url, sort_order, created_at, updated_at
    FROM textbooks
    WHERE id = ${id}
    LIMIT 1
  `;
  if (!textbookRows.length) return null;

  const linkRows = await sql`
    SELECT
      nt.section,
      nt.pages,
      n.id AS note_id,
      n.title AS note_title,
      n.topic AS note_topic
    FROM note_textbooks nt
    JOIN notes n ON n.id = nt.note_id
    WHERE nt.textbook_id = ${id}
    ORDER BY n.sort_order ASC, n.title ASC, nt.sort_order ASC, nt.section ASC
  `;

  const lessons: TextbookLessonLink[] = linkRows.map((row) => ({
    id: String(row.note_id),
    title: String(row.note_title),
    topic: typeof row.note_topic === 'string' ? row.note_topic : '',
    section: typeof row.section === 'string' ? row.section : '',
    pages: typeof row.pages === 'string' ? row.pages : '',
  }));

  const questionCounts = await getTextbookQuestionCountsMap(sql, [id]);
  return formatTextbookRow(textbookRows[0], lessons, questionCounts.get(id) ?? 0);
}

async function resolveNewTextbookId(sql: SqlClient, title: string, grade: string): Promise<string> {
  const baseSlug = slugifyFilename([title, grade].filter(Boolean).join(' '), 'textbook')
    .replace(/[^a-z0-9_-]/g, '')
    .replace(/^[^a-z0-9]+/, '')
    .slice(0, 64);
  const base = baseSlug || `tb-${randomUUID().slice(0, 8)}`;
  const existing = await sql<{ id: string }>`
    SELECT id FROM textbooks WHERE id = ${base} OR id LIKE ${`${base}-%`}
  `;
  const used = new Set(existing.map((r) => r.id));
  if (!used.has(base)) return base;
  for (let i = 2; i <= 999; i += 1) {
    const candidate = `${base.slice(0, 75)}-${i}`;
    if (!used.has(candidate)) return candidate;
  }
  return `tb-${randomUUID().slice(0, 12)}`;
}

type CreateTextbookResult =
  | { ok: false; status: 409; error: string }
  | { ok: true; textbook: TextbookWithLessons };

export function registerTextbooksRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, auth } = deps;
  const staffOnly = auth.requireRole('teacher', 'admin');
  const adminOnly = auth.requireRole('admin');

  async function createTextbookCore(body: TextbookWriteBody): Promise<CreateTextbookResult> {
    const requestedId = typeof body.id === 'string' && body.id.trim() ? body.id.trim().toLowerCase() : '';
    const title = body.title.trim();
    const authors = (body.authors ?? '').trim();
    const grade = (body.grade ?? '').trim();
    const year = body.year ?? null;
    const subject = (body.subject ?? '').trim() || 'Математика';
    const publisher = (body.publisher ?? '').trim();
    const url = (body.url ?? '').trim();
    const sortOrder = body.sortOrder ?? 100;

    if (requestedId) {
      const existing = await sql<{ id: string }>`SELECT id FROM textbooks WHERE id = ${requestedId} LIMIT 1`;
      if (existing.length) {
        return { ok: false, status: 409, error: 'Учебник с таким идентификатором уже существует' };
      }
    }

    const id = requestedId || (await resolveNewTextbookId(sql, title, grade));
    const rows = await sql`
      INSERT INTO textbooks (id, title, authors, grade, year, subject, publisher, url, sort_order)
      VALUES (${id}, ${title}, ${authors}, ${grade}, ${year}, ${subject}, ${publisher}, ${url}, ${sortOrder})
      RETURNING id, title, authors, grade, year, subject, publisher, url, sort_order, created_at, updated_at
    `;

    return { ok: true, textbook: formatTextbookRow(rows[0], []) };
  }

  const textbooksRouter = createOpenApiSubApp()
    .openapi(listPublicTextbooksRoute, async (c) => {
      const user = c.get('user');
      const isPrivileged = Boolean(
        c.get('isAdminSecret') ||
          c.get('isTutorSecret') ||
          user?.role === 'admin' ||
          user?.role === 'teacher',
      );
      const textbooks = await listTextbooksWithLessons(
        sql,
        isPrivileged
          ? {}
          : {
              filterLessons: (lessons) => getAccessibleLessonIds({ sql, user, lessons }),
            },
      );
      return c.json({ textbooks }, 200);
    })
    .openapi({ ...listTeacherTextbooksRoute, middleware: staffOnly }, async (c) => {
      const textbooks = await listTextbooksWithLessons(sql);
      return c.json({ textbooks }, 200);
    })
    .openapi({ ...createTeacherTextbookRoute, middleware: staffOnly }, async (c) => {
      const body = c.req.valid('json');
      const result = await createTextbookCore(body);
      if (!result.ok) return c.json({ error: result.error }, result.status);
      return c.json({ textbook: result.textbook }, 201);
    })
    .openapi({ ...createAdminTextbookRoute, middleware: adminOnly }, async (c) => {
      const body = c.req.valid('json');
      const result = await createTextbookCore(body);
      if (!result.ok) return c.json({ error: result.error }, result.status);
      return c.json({ textbook: result.textbook }, 201);
    })
    .openapi({ ...updateAdminTextbookRoute, middleware: adminOnly }, async (c) => {
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');
      const existing = await sql`SELECT id, sort_order FROM textbooks WHERE id = ${id} LIMIT 1`;
      if (!existing.length) return c.json({ error: 'Учебник не найден' }, 404);

      const title = body.title.trim();
      const authors = (body.authors ?? '').trim();
      const grade = (body.grade ?? '').trim();
      const year = body.year ?? null;
      const subject = (body.subject ?? '').trim() || 'Математика';
      const publisher = (body.publisher ?? '').trim();
      const url = (body.url ?? '').trim();
      const sortOrder =
        body.sortOrder !== undefined ? body.sortOrder : Number(existing[0].sort_order ?? 100);

      await sql`
        UPDATE textbooks
        SET
          title = ${title},
          authors = ${authors},
          grade = ${grade},
          year = ${year},
          subject = ${subject},
          publisher = ${publisher},
          url = ${url},
          sort_order = ${sortOrder},
          updated_at = now()
        WHERE id = ${id}
      `;

      const textbook = await getTextbookWithLessons(sql, id);
      if (!textbook) return c.json({ error: 'Учебник не найден' }, 404);
      return c.json({ textbook }, 200);
    })
    .openapi({ ...deleteAdminTextbookRoute, middleware: adminOnly }, async (c) => {
      const { id } = c.req.valid('param');
      const rows = await sql<{ id: string }>`DELETE FROM textbooks WHERE id = ${id} RETURNING id`;
      if (!rows.length) return c.json({ error: 'Учебник не найден' }, 404);
      return c.json({ ok: true as const }, 200);
    });

  const _verifyTextbooksContract: AssertSatisfies<
    ExtractHonoSchema<typeof textbooksRouter>,
    ExtractHonoSchema<TextbooksRpcApp>
  > = true;
  void _verifyTextbooksContract;

  app.route('/', textbooksRouter);
}
