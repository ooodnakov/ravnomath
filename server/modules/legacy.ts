import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Hono, Next } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import {
  buildHomeworkSnapshot,
  flattenQuestions,
  grade,
  knownHintIds,
  knownQuestionIds,
  normalizeNote,
  resolveSubmissionHomework,
  sanitizeHomework,
  shouldAutoFinalizeSubmission,
  validateHomework,
  validateNote,
  type AnswerValue,
  type HomeworkData,
  type HomeworkLike,
  type NoteInput,
  type QuestionResult,
  type SanitizedHomeworkData,
} from '../../lib.ts';
import {
  toIso,
  type AssertSatisfies,
  type ExtractHonoSchema,
} from '../../shared/contracts/common.ts';
import {
  createAdminHomeworkRoute,
  createTeacherHomeworkRoute,
  deleteAdminHomeworkRoute,
  deleteTeacherHomeworkRoute,
  listAdminHomeworksRoute,
  listTeacherHomeworksRoute,
  updateAdminHomeworkRoute,
  updateTeacherHomeworkRoute,
  type AdminHomeworkData,
  type AdminHomeworkRow,
  type GradingMode,
  type HomeworkRpcApp,
} from '../../shared/contracts/homework.ts';
import {
  createAdminNoteRoute,
  createTeacherNoteRoute,
  deleteAdminNoteRoute,
  deleteTeacherNoteRoute,
  listAdminNotesRoute,
  listTeacherNotesRoute,
  updateAdminNoteRoute,
  updateTeacherNoteRoute,
  type Note,
  type NotesRpcApp,
} from '../../shared/contracts/notes.ts';
import type { NoteTextbookRef } from '../../shared/contracts/textbooks.ts';
import { countMarkdownSections } from '../../src/math/frontmatter.ts';
import { noteContentHash, syncRepoNotes } from '../notes-sync.ts';
import { resolveInitialHomeworkPath } from '../shared/content-paths.ts';
import { getAccessibleLessonIds } from '../shared/entitlements.ts';
import { deleteStorageKeys, readJsonBody, runInTx, sanitizeIds, sanitizeSelfChecks } from '../shared/http.ts';
import { createOpenApiSubApp } from '../shared/openapi.ts';
import { rateLimit } from '../shared/rate-limit.ts';
import type { AppContext, AppDeps, AppEnv, DbRow, SqlClient } from '../types.ts';
import { formatAttachment, type FormattedAttachment } from './media.ts';
import { enqueueSubmissionOcr } from './ocr.ts';
import { getNoteTextbooksMap, replaceNoteTextbooks, syncTextbooks } from './textbooks.ts';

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

export type FormattedNoteRow = Note;
export type FormattedHomeworkRow = AdminHomeworkRow;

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

type PublicSubmitTxResult =
  | { error: string; status: ContentfulStatusCode }
  | {
      error?: undefined;
      replayed?: boolean;
      ok: true;
      submissionId: string;
      attachedCount: number;
      status: 'submitted' | 'reviewed';
      autoGraded: boolean;
      autoScore?: number;
      maxScore?: number;
      results?: Record<string, QuestionResult>;
      answers?: Record<string, AnswerValue>;
      skipped?: string[];
      homework?: SanitizedHomeworkData;
    };

type PublishHomeworkResult =
  | { ok: false; status: 400; error: string }
  | { ok: true; status: 201; id: string; homework: AdminHomeworkRow };

type UpdateHomeworkResult =
  | { ok: false; status: 400 | 403 | 404; error: string }
  | { ok: true; id: string; homework: AdminHomeworkRow };

type DeleteHomeworkResult =
  | { ok: false; status: 403 | 404; error: string }
  | { ok: true; deletedSubmissions: number };

type NoteCreateResult =
  | { ok: false; status: 400; error: string }
  | { ok: true; note: Note };

type NoteMutationResult =
  | { ok: false; status: 400 | 403 | 404; error: string }
  | { ok: true; note: Note };

type AdminNoteUpdateResult =
  | { ok: false; status: 400 | 404; error: string }
  | { ok: true; note: Note };

type NoteDeleteResult =
  | { ok: false; status: 403 | 404; error: string }
  | { ok: true };

type AdminNoteDeleteResult =
  | { ok: false; status: 404; error: string }
  | { ok: true };

function knownIds(hw: HomeworkLike | null | undefined): Set<string> {
  return knownQuestionIds(hw);
}

function resolveExplicitVisibility(body: DbRow): boolean | undefined {
  if (typeof body.isPublic === 'boolean') return body.isPublic;
  if (typeof body.is_public === 'boolean') return body.is_public;
  if (body.visibility === 'public') return true;
  if (body.visibility === 'private') return false;
  return undefined;
}

const MAX_NOTES_LIST = 1000;

function parseRowGrade(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isInteger(n) && n >= 5 && n <= 11 ? n : null;
}

const MIN_ANON_IDEMPOTENCY_KEY_LEN = 24;

function canonicalizeJson(value: unknown, depth = 0): unknown {
  if (depth > 12) return null;
  if (Array.isArray(value)) return value.map((item) => canonicalizeJson(item, depth + 1));
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      out[key] = canonicalizeJson(record[key], depth + 1);
    }
    return out;
  }
  return value;
}

function computeAnonSubmitPayloadHash(body: Record<string, unknown>): string {
  const canonical = canonicalizeJson({
    answers: body.answers,
    skipped: Array.isArray(body.skipped) ? [...body.skipped].sort() : [],
    selfChecks:
      body.selfChecks && typeof body.selfChecks === 'object' && !Array.isArray(body.selfChecks)
        ? body.selfChecks
        : {},
    hintsOpened: Array.isArray(body.hintsOpened) ? [...body.hintsOpened].sort() : [],
  });
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex').slice(0, 32);
}

function noteRow(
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

function formatHomeworkRow(row: DbRow): AdminHomeworkRow {
  const submissionCount = Number(row.submission_count ?? 0);
  const assignmentCount = Number(row.assignment_count ?? 0);
  const gradingMode: GradingMode =
    row.grading_mode === 'mixed' || row.grading_mode === 'manual' ? row.grading_mode : 'auto';
  return {
    id: String(row.id),
    title: String(row.title ?? ''),
    data: row.data as AdminHomeworkData,
    module_id: row.module_id ? String(row.module_id) : null,
    grading_mode: gradingMode,
    allow_attachments: row.allow_attachments !== false,
    is_public: Boolean(row.is_public),
    created_by: row.created_by ? String(row.created_by) : null,
    created_at: toIso(row.created_at),
    submission_count: Number.isFinite(submissionCount) && submissionCount >= 0 ? Math.trunc(submissionCount) : 0,
    assignment_count: Number.isFinite(assignmentCount) && assignmentCount >= 0 ? Math.trunc(assignmentCount) : 0,
  };
}

function resolveGradingMode(hw: DbRow): GradingMode {
  const flatQuestions = flattenQuestions(hw as HomeworkLike);
  const hasOpen = flatQuestions.some((q) => q.type === 'open');
  const hasAuto = flatQuestions.some((q) => q.type !== 'open');
  if (hw.gradingMode === 'manual') return 'manual';
  if (hw.gradingMode === 'mixed') return hasOpen || hasAuto ? 'mixed' : 'auto';
  if (hw.gradingMode === 'auto') {
    return hasOpen ? (hasAuto ? 'mixed' : 'manual') : 'auto';
  }
  return hasOpen && hasAuto ? 'mixed' : hasOpen ? 'manual' : 'auto';
}

export async function seedTopicBackfill(
  sql: SqlClient,
  initialHomework?: InitialHomeworkFile | null,
): Promise<void> {
  const sourceHomework = initialHomework === undefined ? loadInitialHomework() : initialHomework;
  if (!sourceHomework) return;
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

export function registerLegacyRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, storage, jobs, auth, checkAccess, runMigrations } = deps;
  const { requireRole } = auth;
  const publicSubmitLimiter = rateLimit({ windowMs: 5 * 60_000, max: 60 });

  async function requireTutor(c: AppContext, next: Next): Promise<Response | void> {
    if (!c.get('isTutorSecret')) {
      return c.json({ error: 'Нет доступа' }, 401);
    }
    await next();
  }

  async function resultsPayload() {
    const rows = await sql`
      SELECT s.id, s.answers, s.results, s.skipped, s.self_checks, s.hints_opened, s.comments, s.created_at,
             s.student_id, s.assignment_id, s.status, s.auto_score, s.manual_score, s.max_score,
             s.homework_snapshot, h.title, h.data
      FROM submissions s
      JOIN homework h ON h.id = s.homework_id
      ORDER BY s.created_at DESC
      LIMIT 200
    `;
    if (!rows.length) return { submissions: [] };

    const subIds = rows.map((r) => r.id as string);
    const attRows = await sql`
      SELECT *
      FROM submission_attachments
      WHERE submission_id = ANY(${subIds}::text[])
      ORDER BY question_id ASC, page_order ASC, created_at ASC
    `;
    const attBySub = new Map<string, FormattedAttachment[]>();
    for (const att of attRows) {
      const list = attBySub.get(att.submission_id) || [];
      list.push(formatAttachment(att, storage, []));
      attBySub.set(att.submission_id, list);
    }

    return {
      submissions: rows.map((row) => {
        const effectiveHw = resolveSubmissionHomework(row.homework_snapshot, row.data, row.title);
        const { homework_snapshot: _snap, ...restRow } = row;
        return {
          ...restRow,
          title: effectiveHw.title || row.title,
          data: effectiveHw,
          attachments: attBySub.get(row.id) || [],
        };
      }),
    };
  }

  async function homeworkPayload(limit: number) {
    const rows = await sql`
      SELECT
        h.id,
        h.title,
        h.data,
        h.module_id,
        h.grading_mode,
        h.allow_attachments,
        h.is_public,
        h.created_by,
        h.created_at,
        COALESCE((SELECT COUNT(*)::int FROM submissions s WHERE s.homework_id = h.id), 0) AS submission_count,
        COALESCE((SELECT COUNT(*)::int FROM assignments a WHERE a.homework_id = h.id), 0) AS assignment_count
      FROM homework h
      WHERE h.id NOT LIKE 'prac-%'
      ORDER BY h.created_at DESC
      LIMIT ${limit}
    `;
    return { homeworks: rows.map(formatHomeworkRow) };
  }

  async function fetchFormattedHomework(id: string): Promise<FormattedHomeworkRow | null> {
    const rows = await sql`
      SELECT
        h.id,
        h.title,
        h.data,
        h.module_id,
        h.grading_mode,
        h.allow_attachments,
        h.is_public,
        h.created_by,
        h.created_at,
        COALESCE((SELECT COUNT(*)::int FROM submissions s WHERE s.homework_id = h.id), 0) AS submission_count,
        COALESCE((SELECT COUNT(*)::int FROM assignments a WHERE a.homework_id = h.id), 0) AS assignment_count
      FROM homework h
      WHERE h.id = ${id}
        AND h.id NOT LIKE 'prac-%'
      LIMIT 1
    `;
    return rows.length ? formatHomeworkRow(rows[0]) : null;
  }

  async function notesPayload(limit = MAX_NOTES_LIST) {
    const rows = await sql`
      SELECT id, title, topic, summary, content, sort_order, grade, subject, source, module_id, is_public, created_by, created_at, updated_at
      FROM notes
      ORDER BY sort_order ASC, updated_at DESC, created_at DESC
      LIMIT ${limit}
    `;
    const textbooksMap = await getNoteTextbooksMap(
      sql,
      rows.map((row) => String(row.id)),
    );
    return { notes: rows.map((row) => noteRow(row, textbooksMap.get(String(row.id)) ?? [])) };
  }

  async function publishHomework(body: DbRow, createdBy: string | null = null): Promise<PublishHomeworkResult> {
    const { id: _transportId, isPublic: _ip, is_public: _ips, visibility: _vis, ...cleanData } = body;
    const error = validateHomework(cleanData);
    if (error) return { ok: false, status: 400, error };
    const id = randomUUID();
    const gradingMode = resolveGradingMode(cleanData);
    const allowAttachments = cleanData.allowAttachments !== undefined ? Boolean(cleanData.allowAttachments) : true;
    const moduleId = typeof cleanData.moduleId === 'string' && cleanData.moduleId.trim() ? cleanData.moduleId.trim() : null;
    const isPublic = resolveExplicitVisibility(body) ?? false;

    const rows = await sql`
      INSERT INTO homework (id, title, data, module_id, grading_mode, allow_attachments, is_public, created_by)
      VALUES (${id}, ${String(cleanData.title)}, ${JSON.stringify(cleanData)}::jsonb, ${moduleId}, ${gradingMode}, ${allowAttachments}, ${isPublic}, ${createdBy})
      RETURNING id, title, data, module_id, grading_mode, allow_attachments, is_public, created_by, created_at
    `;
    const homework = formatHomeworkRow({ ...rows[0], submission_count: 0, assignment_count: 0 });
    return { ok: true, status: 201, id, homework };
  }

  async function updateHomeworkCore(c: AppContext, rawId: string, body: DbRow): Promise<UpdateHomeworkResult> {
    const id = rawId.trim();
    if (!id) return { ok: false, status: 400, error: 'Некорректные данные' };

    const existingRows = await sql<{
      id: string;
      module_id: string | null;
      allow_attachments: boolean;
      is_public: boolean;
      created_by: string | null;
    }>`
      SELECT id, module_id, allow_attachments, is_public, created_by
      FROM homework
      WHERE id = ${id}
        AND id NOT LIKE 'prac-%'
      LIMIT 1
    `;
    if (!existingRows.length) return { ok: false, status: 404, error: 'Работа не найдена' };
    const existing = existingRows[0];

    const user = c.get('user');
    const isAdmin = Boolean(c.get('isAdminSecret')) || user?.role === 'admin';
    if (!isAdmin && (!user || existing.created_by !== user.id)) {
      return { ok: false, status: 403, error: 'Нет доступа к этой работе' };
    }

    const { id: _transportId, isPublic: _ip, is_public: _ips, visibility: _vis, ...cleanData } = body;
    const error = validateHomework(cleanData);
    if (error) return { ok: false, status: 400, error };

    const gradingMode = resolveGradingMode(cleanData);
    const allowAttachments =
      cleanData.allowAttachments !== undefined
        ? Boolean(cleanData.allowAttachments)
        : existing.allow_attachments !== false;
    const moduleId =
      cleanData.moduleId !== undefined
        ? typeof cleanData.moduleId === 'string' && cleanData.moduleId.trim()
          ? cleanData.moduleId.trim()
          : null
        : existing.module_id || null;
    const isPublic = resolveExplicitVisibility(body) ?? Boolean(existing.is_public);

    await sql`
      UPDATE homework
      SET title = ${String(cleanData.title)},
          data = ${JSON.stringify(cleanData)}::jsonb,
          module_id = ${moduleId},
          grading_mode = ${gradingMode},
          allow_attachments = ${allowAttachments},
          is_public = ${isPublic}
      WHERE id = ${id}
    `;
    const homework = await fetchFormattedHomework(id);
    if (!homework) return { ok: false, status: 404, error: 'Работа не найдена' };
    return { ok: true, id, homework };
  }

  async function deleteHomeworkCore(c: AppContext, rawId: string): Promise<DeleteHomeworkResult> {
    const id = rawId.trim();
    if (!id) return { ok: false, status: 404, error: 'Работа не найдена' };

    const user = c.get('user');
    const isAdmin = Boolean(c.get('isAdminSecret')) || user?.role === 'admin';

    type DeleteHomeworkTxResult =
      | { status: 404 | 403; error: string }
      | { status: 200; deletedSubmissions: number; atts: Array<{ storage_key: string }> };

    const txResult = await runInTx<DeleteHomeworkTxResult>(sql, async (txSql) => {
      const existingRows = await txSql<{ id: string; created_by: string | null }>`
        SELECT id, created_by
        FROM homework
        WHERE id = ${id}
          AND id NOT LIKE 'prac-%'
        LIMIT 1
      `;
      if (!existingRows.length) return { status: 404, error: 'Работа не найдена' };
      const existing = existingRows[0];
      if (!isAdmin && (!user || existing.created_by !== user.id)) {
        return { status: 403, error: 'Нет доступа к этой работе' };
      }

      const atts = await txSql<{ storage_key: string }>`
        SELECT DISTINCT storage_key
        FROM submission_attachments
        WHERE homework_id = ${id}
           OR submission_id IN (SELECT id FROM submissions WHERE homework_id = ${id})
           OR assignment_id IN (SELECT id FROM assignments WHERE homework_id = ${id})
      `;

      await txSql`
        UPDATE plan_items
        SET assignment_id = NULL
        WHERE assignment_id IN (SELECT id FROM assignments WHERE homework_id = ${id})
      `;

      const deletedSubs = await txSql<{ id: string }>`
        DELETE FROM submissions
        WHERE homework_id = ${id}
        RETURNING id
      `;

      const deletedHw = await txSql<{ id: string }>`
        DELETE FROM homework
        WHERE id = ${id}
        RETURNING id
      `;
      if (!deletedHw.length) return { status: 404, error: 'Работа не найдена' };

      if (id === 'initial-homework-01') {
        await txSql`
          INSERT INTO app_meta (key, value)
          VALUES ('deleted_seed_homework:initial-homework-01', '1')
          ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
        `;
      }

      return { status: 200, deletedSubmissions: deletedSubs.length, atts };
    });

    if (txResult.status !== 200) {
      return { ok: false, status: txResult.status, error: txResult.error };
    }
    await deleteStorageKeys(storage, txResult.atts);
    return { ok: true, deletedSubmissions: txResult.deletedSubmissions };
  }

  async function updateHomeworkPathlessHandler(c: AppContext) {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);
    const rawId = typeof body.id === 'string' ? body.id : '';
    const result = await updateHomeworkCore(c, rawId, body);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ ok: true as const, id: result.id, homework: result.homework }, 200);
  }

  async function deleteHomeworkPathlessHandler(c: AppContext) {
    let rawId = c.req.query('id') || '';
    if (!rawId) {
      const body = await readJsonBody(c);
      rawId = body && typeof body.id === 'string' ? body.id : '';
    }
    const result = await deleteHomeworkCore(c, rawId);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ ok: true as const, deletedSubmissions: result.deletedSubmissions }, 200);
  }

  async function createTeacherNoteCore(c: AppContext, body: DbRow): Promise<NoteCreateResult> {
    const error = validateNote(body);
    if (error) return { ok: false, status: 400, error };
    const clean = normalizeNote(body as unknown as NoteInput);
    const id = randomUUID();
    const sortOrder = clean.order ?? 1000;
    const grade = clean.grade ?? null;
    const subject = clean.subject ?? '';
    const hash = noteContentHash({ ...clean, order: sortOrder, grade, subject });
    const moduleId = typeof body.moduleId === 'string' && body.moduleId.trim() ? body.moduleId.trim() : null;
    const explicitVis = resolveExplicitVisibility(body);
    const isPublic = explicitVis !== undefined ? explicitVis : !moduleId;
    const createdBy = c.get('user')?.id || null;

    const rows = await sql`
      INSERT INTO notes (id, title, topic, summary, content, sort_order, grade, subject, source, content_hash, module_id, is_public, created_by)
      VALUES (${id}, ${clean.title}, ${clean.topic}, ${clean.summary}, ${clean.content}, ${sortOrder}, ${grade}, ${subject}, 'db', ${hash}, ${moduleId}, ${isPublic}, ${createdBy})
      RETURNING id, title, topic, summary, content, sort_order, grade, subject, source, module_id, is_public, created_by, created_at, updated_at
    `;
    if (clean.textbooks !== undefined) {
      await replaceNoteTextbooks(sql, id, clean.textbooks);
    }
    const textbooks = (await getNoteTextbooksMap(sql, [id])).get(id) ?? [];
    return { ok: true, note: noteRow(rows[0], textbooks) };
  }

  async function updateTeacherNoteCore(c: AppContext, rawId: string, body: DbRow): Promise<NoteMutationResult> {
    const id = rawId.trim();
    if (!id) return { ok: false, status: 400, error: 'Некорректные данные' };

    const existingRows = await sql<{
      id: string;
      sort_order: number | null;
      grade: number | null;
      subject: string | null;
      is_public: boolean | null;
      created_by: string | null;
    }>`
      SELECT id, sort_order, grade, subject, is_public, created_by
      FROM notes
      WHERE id = ${id}
      LIMIT 1
    `;
    if (!existingRows.length) return { ok: false, status: 404, error: 'Конспект не найден' };
    const existing = existingRows[0];

    const user = c.get('user');
    const isAdmin = Boolean(c.get('isAdminSecret')) || user?.role === 'admin';
    if (!isAdmin && (!user || existing.created_by !== user.id)) {
      return { ok: false, status: 403, error: 'Нет доступа к этому уроку' };
    }

    const error = validateNote(body);
    if (error) return { ok: false, status: 400, error };
    const clean = normalizeNote(body as unknown as NoteInput);
    const source = isAdmin && body.source === 'repo' ? 'repo' : 'db';
    const nextOrder = clean.order !== null ? clean.order : Number(existing.sort_order ?? 1000);
    const nextGrade = clean.grade !== undefined ? clean.grade : parseRowGrade(existing.grade);
    const nextSubject =
      clean.subject !== undefined ? clean.subject : typeof existing.subject === 'string' ? existing.subject : '';
    const nextIsPublic = resolveExplicitVisibility(body) ?? (existing.is_public !== false);
    const hash = noteContentHash({ ...clean, order: nextOrder, grade: nextGrade, subject: nextSubject });

    const rows = await sql`
      UPDATE notes
      SET title = ${clean.title}, topic = ${clean.topic}, summary = ${clean.summary},
          content = ${clean.content}, sort_order = ${nextOrder}, grade = ${nextGrade},
          subject = ${nextSubject}, source = ${source}, is_public = ${nextIsPublic},
          content_hash = ${hash}, updated_at = now()
      WHERE id = ${id}
      RETURNING id, title, topic, summary, content, sort_order, grade, subject, source, module_id, is_public, created_by, created_at, updated_at
    `;
    if (!rows.length) return { ok: false, status: 404, error: 'Конспект не найден' };
    if (clean.textbooks !== undefined) {
      await replaceNoteTextbooks(sql, id, clean.textbooks);
    }
    const textbooks = (await getNoteTextbooksMap(sql, [id])).get(id) ?? [];
    return { ok: true, note: noteRow(rows[0], textbooks) };
  }

  async function deleteTeacherNoteCore(c: AppContext, rawId: string): Promise<NoteDeleteResult> {
    const id = rawId.trim();
    if (!id) return { ok: false, status: 404, error: 'Конспект не найден' };

    const existingRows = await sql<{ id: string; created_by: string | null }>`
      SELECT id, created_by
      FROM notes
      WHERE id = ${id}
      LIMIT 1
    `;
    if (!existingRows.length) return { ok: false, status: 404, error: 'Конспект не найден' };

    const user = c.get('user');
    const isAdmin = Boolean(c.get('isAdminSecret')) || user?.role === 'admin';
    if (!isAdmin && (!user || existingRows[0].created_by !== user.id)) {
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

  async function createAdminNoteCore(c: AppContext, body: DbRow): Promise<NoteCreateResult> {
    const error = validateNote(body);
    if (error) return { ok: false, status: 400, error };
    const clean = normalizeNote(body as unknown as NoteInput);
    const customId =
      typeof body.id === 'string' && body.id.trim() && body.id.trim().length <= 160 ? body.id.trim() : '';
    const id = customId || randomUUID();
    const sortOrder = clean.order ?? 1000;
    const grade = clean.grade ?? null;
    const subject = clean.subject ?? '';
    const source = body.source === 'repo' ? 'repo' : 'db';
    const hash = noteContentHash({ ...clean, order: sortOrder, grade, subject });
    const moduleId = typeof body.moduleId === 'string' && body.moduleId.trim() ? body.moduleId.trim() : null;
    const explicitVis = resolveExplicitVisibility(body);
    const isPublic = explicitVis !== undefined ? explicitVis : !moduleId;
    const createdBy = c.get('user')?.id || null;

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
    return { ok: true, note: noteRow(rows[0], textbooks) };
  }

  async function updateAdminNoteCore(rawId: string, body: DbRow): Promise<AdminNoteUpdateResult> {
    const id = rawId.trim();
    if (!id) return { ok: false, status: 400, error: 'Некорректные данные' };
    const error = validateNote(body);
    if (error) return { ok: false, status: 400, error };
    const clean = normalizeNote(body as unknown as NoteInput);
    const source = body.source === 'repo' ? 'repo' : 'db';
    const existing = await sql<{ sort_order: number | null; grade: number | null; subject: string | null; is_public: boolean | null }>`
      SELECT sort_order, grade, subject, is_public FROM notes WHERE id = ${id} LIMIT 1
    `;
    if (!existing.length) return { ok: false, status: 404, error: 'Конспект не найден' };
    const nextOrder = clean.order !== null ? clean.order : Number(existing[0].sort_order ?? 1000);
    const nextGrade = clean.grade !== undefined ? clean.grade : parseRowGrade(existing[0].grade);
    const nextSubject =
      clean.subject !== undefined ? clean.subject : typeof existing[0].subject === 'string' ? existing[0].subject : '';
    const nextIsPublic = resolveExplicitVisibility(body) ?? (existing[0].is_public !== false);
    const hash = noteContentHash({ ...clean, order: nextOrder, grade: nextGrade, subject: nextSubject });

    const rows = await sql`
      UPDATE notes
      SET title = ${clean.title}, topic = ${clean.topic}, summary = ${clean.summary},
          content = ${clean.content}, sort_order = ${nextOrder}, grade = ${nextGrade},
          subject = ${nextSubject}, source = ${source}, is_public = ${nextIsPublic},
          content_hash = ${hash}, updated_at = now()
      WHERE id = ${id}
      RETURNING id, title, topic, summary, content, sort_order, grade, subject, source, module_id, is_public, created_by, created_at, updated_at
    `;
    if (!rows.length) return { ok: false, status: 404, error: 'Конспект не найден' };
    if (clean.textbooks !== undefined) {
      await replaceNoteTextbooks(sql, id, clean.textbooks);
    }
    const textbooks = (await getNoteTextbooksMap(sql, [id])).get(id) ?? [];
    return { ok: true, note: noteRow(rows[0], textbooks) };
  }

  async function deleteAdminNoteCore(rawId: string): Promise<AdminNoteDeleteResult> {
    const id = rawId.trim();
    if (!id) return { ok: false, status: 404, error: 'Конспект не найден' };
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

  // Public legacy routes
  app.get('/api/homework', async (c) => {
    const rows = await sql`
      SELECT id, title, data, grading_mode, allow_attachments, is_public, created_at
      FROM homework
      WHERE is_public = true
        AND id NOT LIKE 'prac-%'
      ORDER BY created_at DESC
      LIMIT 50
    `;
    return c.json({
      homeworks: rows.map((r) => ({
        ...sanitizeHomework(r.data as HomeworkData),
        id: r.id,
        gradingMode: r.grading_mode || 'auto',
        allowAttachments: r.allow_attachments !== false,
        isPublic: Boolean(r.is_public),
        createdAt: r.created_at,
      })),
    });
  });

  app.get('/api/notes', async (c) => {
    const slim = c.req.query('slim') === '1' || c.req.query('slim') === 'true';
    const rows = slim
      ? await sql`
          WITH base AS (
            SELECT
              id, title, topic, summary, sort_order, grade, subject, source, module_id, is_public, created_by, created_at, updated_at,
              regexp_replace(
                regexp_replace(
                  regexp_replace(
                    replace(COALESCE(content, ''), chr(13), ''),
                    '^[[:blank:]]*\`{3,}[^' || chr(10) || ']*' || chr(10) || '(?:.*?' || chr(10) || ')?[[:blank:]]*\`{3,}[[:blank:]]*$',
                    '',
                    'wg'
                  ),
                  '^[[:blank:]]*~{3,}[^' || chr(10) || ']*' || chr(10) || '(?:.*?' || chr(10) || ')?[[:blank:]]*~{3,}[[:blank:]]*$',
                  '',
                  'wg'
                ),
                '^[[:blank:]]*[$][$][[:blank:]]*' || chr(10) || '(?:.*?' || chr(10) || ')?[[:blank:]]*[$][$][[:blank:]]*$',
                '',
                'wg'
              ) AS stripped_content
            FROM notes
            ORDER BY sort_order ASC, updated_at DESC, created_at DESC
            LIMIT ${MAX_NOTES_LIST}
          )
          SELECT
            id, title, topic, summary, sort_order, grade, subject, source, module_id, is_public, created_by, created_at, updated_at,
            (CASE
              WHEN regexp_count(stripped_content, '^[[:blank:]]*#{1,2}[[:blank:]]+[^[:space:]]', 1, 'n') > 0
                THEN regexp_count(stripped_content, '^[[:blank:]]*#{1,2}[[:blank:]]+[^[:space:]]', 1, 'n')
              ELSE regexp_count(stripped_content, '^[[:blank:]]*#{1,3}[[:blank:]]+[^[:space:]]', 1, 'n')
            END)::int AS section_count
          FROM base
        `
      : await sql`
          SELECT id, title, topic, summary, content, sort_order, grade, subject, source, module_id, is_public, created_by, created_at, updated_at
          FROM notes
          ORDER BY sort_order ASC, updated_at DESC, created_at DESC
          LIMIT ${MAX_NOTES_LIST}
        `;
    const user = c.get('user');
    const isPrivileged = Boolean(
      c.get('isAdminSecret') || c.get('isTutorSecret') || user?.role === 'admin' || user?.role === 'teacher',
    );

    if (isPrivileged) {
      const textbooksMap = await getNoteTextbooksMap(
        sql,
        rows.map((row) => String(row.id)),
      );
      return c.json({
        notes: rows.map((row) => noteRow(row, textbooksMap.get(String(row.id)) ?? [], { slim })),
      });
    }

    const allowedIds = await getAccessibleLessonIds({
      sql,
      user,
      lessons: rows.map((row) => ({
        id: String(row.id),
        moduleId: row.module_id ? String(row.module_id) : null,
        isPublic: row.is_public !== false,
      })),
    });
    const visibleRows = rows.filter((row) => allowedIds.has(String(row.id)));
    const textbooksMap = await getNoteTextbooksMap(
      sql,
      visibleRows.map((row) => String(row.id)),
    );
    return c.json({
      notes: visibleRows.map((row) => noteRow(row, textbooksMap.get(String(row.id)) ?? [], { slim })),
    });
  });

  app.get('/api/notes/:id', async (c) => {
    const id = (c.req.param('id') || '').trim();
    if (!id) return c.json({ error: 'Урок не найден' }, 404);
    const rows = await sql`
      SELECT id, title, topic, summary, content, sort_order, grade, subject, source, module_id, is_public, created_by, created_at, updated_at
      FROM notes
      WHERE id = ${id}
      LIMIT 1
    `;
    if (!rows.length) return c.json({ error: 'Урок не найден' }, 404);

    const row = rows[0];
    const user = c.get('user');
    const isPrivileged = Boolean(
      c.get('isAdminSecret') || c.get('isTutorSecret') || user?.role === 'admin' || user?.role === 'teacher',
    );
    if (!isPrivileged) {
      if (row.module_id || row.is_public === false) {
        const allowed = user
          ? await checkAccess({ sql, user, scopeType: 'lesson', scopeId: String(row.id) })
          : false;
        if (!allowed) {
          return c.json({ error: 'Нет доступа к уроку' }, 403);
        }
      }
    }

    const textbooks = (await getNoteTextbooksMap(sql, [String(row.id)])).get(String(row.id)) ?? [];
    return c.json({ note: noteRow(row, textbooks) });
  });

  app.post('/api/submit', publicSubmitLimiter, async (c) => {
    const body = await readJsonBody(c);
    if (
      !body ||
      typeof body.homeworkId !== 'string' ||
      !body.answers ||
      typeof body.answers !== 'object' ||
      Array.isArray(body.answers)
    ) {
      return c.json({ error: 'Некорректные данные' }, 400);
    }
    const homeworkId = body.homeworkId.trim();
    if (!homeworkId) {
      return c.json({ error: 'Некорректные данные' }, 400);
    }

    const rawIdempotencyKey =
      c.req.header('idempotency-key') ||
      c.req.header('x-idempotency-key') ||
      (typeof body.idempotencyKey === 'string' ? body.idempotencyKey : '') ||
      (typeof body.requestId === 'string' ? body.requestId : '');
    const trimmedIdempotencyKey = rawIdempotencyKey.trim();
    if (trimmedIdempotencyKey.length > 200) {
      return c.json({ error: 'Некорректный ключ идемпотентности' }, 400);
    }
    const idempotencyKey = trimmedIdempotencyKey || null;

    const user = c.get('user') || null;
    const idempotencyScope = idempotencyKey
      ? user
        ? `public:${homeworkId}:${user.id}`
        : idempotencyKey.length >= MIN_ANON_IDEMPOTENCY_KEY_LEN
          ? `public:${homeworkId}:anon:${computeAnonSubmitPayloadHash(body)}`
          : null
      : null;
    const rawAttachmentIds =
      user && Array.isArray(body.attachmentIds)
        ? [
            ...new Set(
              body.attachmentIds
                .filter((x): x is string => typeof x === 'string' && Boolean(x.trim()))
                .map((x) => x.trim()),
            ),
          ]
        : [];

    async function loadReplayedPublicResult(
      txSql: SqlClient,
      existingSub: DbRow,
      fallbackHw: HomeworkData,
      fallbackTitle: string,
      hwGradingMode: string | null,
    ): Promise<PublicSubmitTxResult> {
      const existingHw = resolveSubmissionHomework(existingSub.homework_snapshot, fallbackHw, fallbackTitle);
      const attCountRows = await txSql<{ cnt: number | string }>`
        SELECT COUNT(*)::int AS cnt FROM submission_attachments WHERE submission_id = ${existingSub.id}
      `;
      const attCount = Number(attCountRows[0]?.cnt || 0);
      const existingAutoFinalized =
        existingSub.status === 'reviewed' &&
        shouldAutoFinalizeSubmission({
          hw: existingHw,
          gradingMode:
            typeof existingHw.gradingMode === 'string' ? existingHw.gradingMode : hwGradingMode,
          attachmentCount: attCount,
        });
      if (existingAutoFinalized) {
        return {
          replayed: true,
          ok: true,
          submissionId: String(existingSub.id),
          attachedCount: attCount,
          status: 'reviewed',
          autoGraded: true,
          autoScore: existingSub.auto_score !== null ? Number(existingSub.auto_score) : 0,
          maxScore: existingSub.max_score !== null ? Number(existingSub.max_score) : 0,
          results: (existingSub.results || {}) as Record<string, QuestionResult>,
          answers: (existingSub.answers || {}) as Record<string, AnswerValue>,
          skipped: Array.isArray(existingSub.skipped) ? existingSub.skipped : [],
          homework: sanitizeHomework(existingHw as HomeworkData, { includeAnswers: true }),
        };
      }
      return {
        replayed: true,
        ok: true,
        submissionId: String(existingSub.id),
        attachedCount: attCount,
        status: existingSub.status === 'reviewed' ? 'reviewed' : 'submitted',
        autoGraded: false,
      };
    }

    const txResult = await runInTx<PublicSubmitTxResult>(sql, async (txSql) => {
      const rows = await txSql`
        SELECT title, data, grading_mode, allow_attachments, is_public FROM homework
        WHERE id = ${homeworkId}
          AND is_public = true
          AND id NOT LIKE 'prac-%'
        LIMIT 1
      `;
      if (!rows.length) return { error: 'Задание не найдено', status: 404 };
      const hw = rows[0].data as HomeworkLike;
      const hwTitle = typeof rows[0].title === 'string' ? rows[0].title : '';
      const hwGradingMode = typeof rows[0].grading_mode === 'string' ? rows[0].grading_mode : null;

      if (idempotencyScope && idempotencyKey) {
        const existingRows = await txSql`
          SELECT * FROM submissions
          WHERE idempotency_scope = ${idempotencyScope}
            AND idempotency_key = ${idempotencyKey}
          LIMIT 1
        `;
        if (existingRows.length) {
          return loadReplayedPublicResult(txSql, existingRows[0], hw as HomeworkData, hwTitle, hwGradingMode);
        }
      }

      const questions = flattenQuestions(hw);
      const ids = knownIds(hw);
      const hintIds = knownHintIds(hw);
      const skipped = sanitizeIds(body.skipped, ids);
      const hintsOpened = sanitizeIds(body.hintsOpened, hintIds);
      const selfChecks = sanitizeSelfChecks(body.selfChecks, ids);

      let verifiedAttachments: Array<{ id: string; question_id: string }> = [];
      if (user && rawAttachmentIds.length) {
        const existingAtts = await txSql<{ id: string; question_id: string }>`
          SELECT id, question_id
          FROM submission_attachments
          WHERE homework_id = ${homeworkId}
            AND assignment_id IS NULL
            AND uploader_id = ${user.id}
            AND submission_id IS NULL
        `;
        const allowedAttMap = new Map(existingAtts.map((a) => [a.id, a]));
        verifiedAttachments = rawAttachmentIds
          .map((attId) => allowedAttMap.get(attId))
          .filter((a): a is { id: string; question_id: string } => Boolean(a));
      }

      const answersForGrading: Record<string, unknown> = { ...(body.answers as Record<string, unknown>) };
      const skipSet = new Set(skipped);
      const attQuestionIds = new Set(verifiedAttachments.map((a) => a.question_id));
      const hasWholeWorkAttachment = attQuestionIds.has('');
      for (const q of questions) {
        if (
          q.type === 'open' &&
          !skipSet.has(q.id) &&
          answersForGrading[q.id] === undefined &&
          (attQuestionIds.has(q.id) || hasWholeWorkAttachment)
        ) {
          answersForGrading[q.id] = '';
        }
      }

      const hasAnyAttachment = verifiedAttachments.length > 0;
      const result = grade(hw, answersForGrading, skipped, { allowBlank: hasAnyAttachment });
      if (result.error !== undefined) return { error: result.error, status: 400 };
      if (questions.length > 0 && result.skipped.length >= questions.length && !hasAnyAttachment) {
        return { error: 'Ответьте хотя бы на одно задание перед отправкой', status: 400 };
      }

      let autoScore = 0;
      let maxScore = 0;
      for (const q of questions) {
        const qMax = typeof q.maxPoints === 'number' && Number.isInteger(q.maxPoints) ? q.maxPoints : 1;
        maxScore += qMax;
        if (result.results[q.id] === true) autoScore += qMax;
      }

      const id = randomUUID();
      const studentId = user ? user.id : null;
      const autoFinalized = shouldAutoFinalizeSubmission({
        hw,
        gradingMode: hwGradingMode,
        attachmentCount: verifiedAttachments.length,
      });
      const status: 'submitted' | 'reviewed' = autoFinalized ? 'reviewed' : 'submitted';
      const manualScore = autoFinalized ? autoScore : null;
      const hwSnapshot = buildHomeworkSnapshot(hw, hwTitle, hwGradingMode);

      const inserted = idempotencyScope && idempotencyKey
        ? await txSql<{ id: string }>`
            INSERT INTO submissions (
              id, homework_id, student_id, status, answers, results, skipped, self_checks, hints_opened,
              auto_score, manual_score, max_score, homework_snapshot,
              idempotency_scope, idempotency_key, manual_mastery_recorded_at, reviewed_at
            )
            VALUES (
              ${id},
              ${homeworkId},
              ${studentId},
              ${status},
              ${JSON.stringify(result.answers)}::jsonb,
              ${JSON.stringify(result.results)}::jsonb,
              ${JSON.stringify(result.skipped)}::jsonb,
              ${JSON.stringify(selfChecks)}::jsonb,
              ${JSON.stringify(hintsOpened)}::jsonb,
              ${autoScore},
              ${manualScore},
              ${maxScore},
              ${JSON.stringify(hwSnapshot)}::jsonb,
              ${idempotencyScope},
              ${idempotencyKey},
              CASE WHEN ${autoFinalized} THEN now() ELSE NULL END,
              CASE WHEN ${autoFinalized} THEN now() ELSE NULL END
            )
            ON CONFLICT (idempotency_scope, idempotency_key)
              WHERE idempotency_scope IS NOT NULL AND idempotency_key IS NOT NULL
            DO NOTHING
            RETURNING id
          `
        : await txSql<{ id: string }>`
            INSERT INTO submissions (
              id, homework_id, student_id, status, answers, results, skipped, self_checks, hints_opened,
              auto_score, manual_score, max_score, homework_snapshot, manual_mastery_recorded_at, reviewed_at
            )
            VALUES (
              ${id},
              ${homeworkId},
              ${studentId},
              ${status},
              ${JSON.stringify(result.answers)}::jsonb,
              ${JSON.stringify(result.results)}::jsonb,
              ${JSON.stringify(result.skipped)}::jsonb,
              ${JSON.stringify(selfChecks)}::jsonb,
              ${JSON.stringify(hintsOpened)}::jsonb,
              ${autoScore},
              ${manualScore},
              ${maxScore},
              ${JSON.stringify(hwSnapshot)}::jsonb,
              CASE WHEN ${autoFinalized} THEN now() ELSE NULL END,
              CASE WHEN ${autoFinalized} THEN now() ELSE NULL END
            )
            RETURNING id
          `;

      if (!inserted.length && idempotencyScope && idempotencyKey) {
        const existingRows = await txSql`
          SELECT * FROM submissions
          WHERE idempotency_scope = ${idempotencyScope}
            AND idempotency_key = ${idempotencyKey}
          LIMIT 1
        `;
        if (existingRows.length) {
          return loadReplayedPublicResult(txSql, existingRows[0], hw as HomeworkData, hwTitle, hwGradingMode);
        }
      }

      let attachedCount = 0;
      if (user && verifiedAttachments.length > 0) {
        const verifiedAttachmentIds = verifiedAttachments.map((att) => att.id);
        const updated = await txSql<{ id: string }>`
          UPDATE submission_attachments
          SET submission_id = ${id}
          WHERE id = ANY(${verifiedAttachmentIds}::text[])
            AND homework_id = ${homeworkId}
            AND assignment_id IS NULL
            AND uploader_id = ${user.id}
            AND submission_id IS NULL
          RETURNING id
        `;
        attachedCount = updated.length;
      }

      if (attachedCount > 0) {
        await enqueueSubmissionOcr({ sql: txSql, jobs, submissionId: id });
      }

      if (autoFinalized) {
        return {
          ok: true,
          submissionId: id,
          attachedCount,
          status,
          autoGraded: true,
          autoScore,
          maxScore,
          results: result.results,
          answers: result.answers,
          skipped: result.skipped,
          homework: sanitizeHomework(hw as HomeworkData, { includeAnswers: true }),
        };
      }

      return { ok: true, submissionId: id, attachedCount, status, autoGraded: false };
    });

    if (txResult.error !== undefined) return c.json({ error: txResult.error }, txResult.status);
    if (txResult.replayed) {
      const { replayed: _replayed, ...bodyPayload } = txResult;
      return c.json({ ...bodyPayload, idempotent: true }, 200);
    }
    return c.json(txResult, 201);
  });

  // OpenAPI + Hono RPC typed sub-apps for Homework and Notes CRUD
  const staffOnly = requireRole('teacher', 'admin');
  const adminOnly = requireRole('admin');

  const homeworkRouter = createOpenApiSubApp()
    .openapi({ ...listTeacherHomeworksRoute, middleware: staffOnly }, async (c) => {
      return c.json(await homeworkPayload(100), 200);
    })
    .openapi({ ...createTeacherHomeworkRoute, middleware: staffOnly }, async (c) => {
      const body = c.req.valid('json');
      const result = await publishHomework(body, c.get('user')?.id || null);
      if (!result.ok) return c.json({ error: result.error }, result.status);
      return c.json({ id: result.id, homework: result.homework }, 201);
    })
    .openapi({ ...updateTeacherHomeworkRoute, middleware: staffOnly }, async (c) => {
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');
      const result = await updateHomeworkCore(c, id, body);
      if (!result.ok) {
        if (result.status === 400) return c.json({ error: result.error }, 400);
        if (result.status === 403) return c.json({ error: result.error }, 403);
        return c.json({ error: result.error }, 404);
      }
      return c.json({ ok: true as const, id: result.id, homework: result.homework }, 200);
    })
    .openapi({ ...deleteTeacherHomeworkRoute, middleware: staffOnly }, async (c) => {
      const { id } = c.req.valid('param');
      const result = await deleteHomeworkCore(c, id);
      if (!result.ok) {
        if (result.status === 403) return c.json({ error: result.error }, 403);
        return c.json({ error: result.error }, 404);
      }
      return c.json({ ok: true as const, deletedSubmissions: result.deletedSubmissions }, 200);
    })
    .openapi({ ...listAdminHomeworksRoute, middleware: adminOnly }, async (c) => {
      return c.json(await homeworkPayload(100), 200);
    })
    .openapi({ ...createAdminHomeworkRoute, middleware: adminOnly }, async (c) => {
      const body = c.req.valid('json');
      const result = await publishHomework(body, c.get('user')?.id || null);
      if (!result.ok) return c.json({ error: result.error }, 400);
      return c.json({ id: result.id, homework: result.homework }, 201);
    })
    .openapi({ ...updateAdminHomeworkRoute, middleware: adminOnly }, async (c) => {
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');
      const result = await updateHomeworkCore(c, id, body);
      if (!result.ok) {
        if (result.status === 400) return c.json({ error: result.error }, 400);
        if (result.status === 403) return c.json({ error: result.error }, 403);
        return c.json({ error: result.error }, 404);
      }
      return c.json({ ok: true as const, id: result.id, homework: result.homework }, 200);
    })
    .openapi({ ...deleteAdminHomeworkRoute, middleware: adminOnly }, async (c) => {
      const { id } = c.req.valid('param');
      const result = await deleteHomeworkCore(c, id);
      if (!result.ok) {
        if (result.status === 403) return c.json({ error: result.error }, 403);
        return c.json({ error: result.error }, 404);
      }
      return c.json({ ok: true as const, deletedSubmissions: result.deletedSubmissions }, 200);
    });

  const _verifyHomeworkContract: AssertSatisfies<
    ExtractHonoSchema<typeof homeworkRouter>,
    ExtractHonoSchema<HomeworkRpcApp>
  > = true;
  void _verifyHomeworkContract;

  const notesRouter = createOpenApiSubApp()
    .openapi({ ...listTeacherNotesRoute, middleware: staffOnly }, async (c) => {
      return c.json(await notesPayload(MAX_NOTES_LIST), 200);
    })
    .openapi({ ...createTeacherNoteRoute, middleware: staffOnly }, async (c) => {
      const body = c.req.valid('json');
      const result = await createTeacherNoteCore(c, body);
      if (!result.ok) return c.json({ error: result.error }, 400);
      return c.json({ note: result.note }, 201);
    })
    .openapi({ ...updateTeacherNoteRoute, middleware: staffOnly }, async (c) => {
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');
      const result = await updateTeacherNoteCore(c, id, body);
      if (!result.ok) {
        if (result.status === 400) return c.json({ error: result.error }, 400);
        if (result.status === 403) return c.json({ error: result.error }, 403);
        return c.json({ error: result.error }, 404);
      }
      return c.json({ note: result.note }, 200);
    })
    .openapi({ ...deleteTeacherNoteRoute, middleware: staffOnly }, async (c) => {
      const { id } = c.req.valid('param');
      const result = await deleteTeacherNoteCore(c, id);
      if (!result.ok) {
        if (result.status === 403) return c.json({ error: result.error }, 403);
        return c.json({ error: result.error }, 404);
      }
      return c.json({ ok: true as const }, 200);
    })
    .openapi({ ...listAdminNotesRoute, middleware: adminOnly }, async (c) => {
      return c.json(await notesPayload(MAX_NOTES_LIST), 200);
    })
    .openapi({ ...createAdminNoteRoute, middleware: adminOnly }, async (c) => {
      const body = c.req.valid('json');
      const result = await createAdminNoteCore(c, body);
      if (!result.ok) return c.json({ error: result.error }, 400);
      return c.json({ note: result.note }, 201);
    })
    .openapi({ ...updateAdminNoteRoute, middleware: adminOnly }, async (c) => {
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');
      const result = await updateAdminNoteCore(id, body);
      if (!result.ok) {
        if (result.status === 400) return c.json({ error: result.error }, 400);
        return c.json({ error: result.error }, 404);
      }
      return c.json({ note: result.note }, 200);
    })
    .openapi({ ...deleteAdminNoteRoute, middleware: adminOnly }, async (c) => {
      const { id } = c.req.valid('param');
      const result = await deleteAdminNoteCore(id);
      if (!result.ok) return c.json({ error: result.error }, 404);
      return c.json({ ok: true as const }, 200);
    });

  const _verifyNotesContract: AssertSatisfies<
    ExtractHonoSchema<typeof notesRouter>,
    ExtractHonoSchema<NotesRpcApp>
  > = true;
  void _verifyNotesContract;

  app.route('/', homeworkRouter);
  app.route('/', notesRouter);

  // Legacy pathless aliases (kept outside OpenAPI schema for backward compatibility)
  app.put('/api/teacher/homework', staffOnly, updateHomeworkPathlessHandler);
  app.delete('/api/teacher/homework', staffOnly, deleteHomeworkPathlessHandler);

  app.put('/api/teacher/notes', staffOnly, async (c) => {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);
    const rawId = typeof body.id === 'string' ? body.id : '';
    const result = await updateTeacherNoteCore(c, rawId, body);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ note: result.note });
  });

  app.delete('/api/teacher/notes', staffOnly, async (c) => {
    let rawId = c.req.query('id') || '';
    if (!rawId) {
      const body = await readJsonBody(c);
      rawId = body && typeof body.id === 'string' ? body.id : '';
    }
    const result = await deleteTeacherNoteCore(c, rawId);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ ok: true });
  });

  // Admin legacy routes (ADMIN_SECRET bearer OR admin session)
  app.post('/api/admin/init', adminOnly, async (c) => {
    await runMigrations(sql);
    return c.json({ ok: true });
  });

  app.get('/api/admin/results', adminOnly, async (c) => {
    return c.json(await resultsPayload());
  });

  app.put('/api/admin/homework', adminOnly, updateHomeworkPathlessHandler);
  app.delete('/api/admin/homework', adminOnly, deleteHomeworkPathlessHandler);

  app.post('/api/admin/comment', requireRole('admin'), async (c) => {
    const body = await readJsonBody(c);
    if (
      !body ||
      typeof body.submissionId !== 'string' ||
      typeof body.questionId !== 'string' ||
      typeof body.comment !== 'string'
    ) {
      return c.json({ error: 'Некорректные данные' }, 400);
    }
    const comment = body.comment.trim();
    if (comment.length > 2000) return c.json({ error: 'Комментарий слишком длинный' }, 400);
    const rows = await sql`
      SELECT s.comments, COALESCE(s.homework_snapshot, h.data) AS data
      FROM submissions s
      JOIN homework h ON h.id = s.homework_id
      WHERE s.id = ${body.submissionId}
    `;
    if (!rows.length) return c.json({ error: 'Работа не найдена' }, 404);
    const questions = flattenQuestions(rows[0].data);
    if (!questions.some((q) => q.id === body.questionId)) {
      return c.json({ error: 'Некорректные данные' }, 400);
    }
    const current: Record<string, string> =
      rows[0].comments && typeof rows[0].comments === 'object' && !Array.isArray(rows[0].comments)
        ? rows[0].comments
        : {};
    const comments: Record<string, string> = { ...current };
    if (comment) comments[body.questionId] = comment;
    else delete comments[body.questionId];
    await sql`UPDATE submissions SET comments = ${JSON.stringify(comments)}::jsonb WHERE id = ${body.submissionId}`;
    return c.json({ ok: true });
  });

  async function deleteSubmissionHandler(c: AppContext) {
    const body = c.req.method === 'POST' ? await readJsonBody(c) : null;
    const raw = body && typeof body.id === 'string' ? body.id : c.req.query('id');
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (!id) return c.json({ error: 'Ответы не найдены' }, 404);
    const atts = await sql<{ storage_key: string }>`SELECT storage_key FROM submission_attachments WHERE submission_id = ${id}`;
    const rows = await sql`DELETE FROM submissions WHERE id = ${id} RETURNING id`;
    if (!rows.length) return c.json({ error: 'Ответы не найдены' }, 404);
    await deleteStorageKeys(storage, atts);
    return c.json({ ok: true });
  }
  app.post('/api/admin/delete', requireRole('admin'), deleteSubmissionHandler);
  app.delete('/api/admin/delete', requireRole('admin'), deleteSubmissionHandler);

  app.post('/api/admin/delete-all', requireRole('admin'), async (c) => {
    const body = await readJsonBody(c);
    if (!body || body.confirm !== 'DELETE') {
      return c.json({ error: 'Нужно подтверждение: {"confirm":"DELETE"}' }, 400);
    }
    const atts = await sql<{ storage_key: string }>`SELECT storage_key FROM submission_attachments WHERE submission_id IS NOT NULL`;
    const rows = await sql`DELETE FROM submissions RETURNING id`;
    await deleteStorageKeys(storage, atts);
    return c.json({ deleted: rows.length });
  });

  // Legacy pathless admin note aliases (canonical GET/POST/PUT {id}/DELETE {id} live in notesRouter)
  app.post('/api/admin/notes/sync', adminOnly, async (c) => {
    const result = await syncRepoNotes({ sql, includeBundledNotes: true });
    return c.json({ ok: true, ...result });
  });

  app.put('/api/admin/notes', adminOnly, async (c) => {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);
    const id = typeof body.id === 'string' ? body.id.trim() : '';
    const result = await updateAdminNoteCore(id, body);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ note: result.note });
  });

  app.delete('/api/admin/notes', adminOnly, async (c) => {
    let raw = c.req.query('id');
    if (!raw) {
      const body = await readJsonBody(c);
      raw = body && typeof body.id === 'string' ? body.id : '';
    }
    const id = typeof raw === 'string' ? raw.trim() : '';
    const result = await deleteAdminNoteCore(id);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ ok: true });
  });

  // Tutor legacy routes
  app.get('/api/tutor/results', requireTutor, async (c) => {
    return c.json(await resultsPayload());
  });

  app.get('/api/tutor/homework', requireTutor, async (c) => {
    return c.json(await homeworkPayload(100));
  });

  app.post('/api/tutor/homework', requireTutor, async (c) => {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);
    const hasExplicitVisibility = resolveExplicitVisibility(body) !== undefined;
    const payload = hasExplicitVisibility ? body : { ...body, isPublic: true };
    const result = await publishHomework(payload, null);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ id: result.id, homework: result.homework }, 201);
  });
}
