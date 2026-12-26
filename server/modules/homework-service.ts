import { randomUUID } from 'node:crypto';
import { flattenQuestions, validateHomework, type HomeworkLike } from '../../lib.ts';
import { toIso } from '../../shared/contracts/common.ts';
import type {
  AdminHomeworkData,
  AdminHomeworkRow,
  GradingMode,
} from '../../shared/contracts/homework.ts';
import type { DbRow, SqlClient } from '../types.ts';

export interface HomeworkWriteActor {
  id: string | null;
  isAdmin: boolean;
}

export type PublishHomeworkResult =
  | { ok: false; status: 400; error: string }
  | { ok: true; status: 201; id: string; homework: AdminHomeworkRow };

export type UpdateHomeworkResult =
  | { ok: false; status: 400 | 403 | 404; error: string }
  | { ok: true; id: string; homework: AdminHomeworkRow };

export interface PublishHomeworkCoreInput {
  sql: SqlClient;
  body: Record<string, unknown>;
  actor: HomeworkWriteActor;
}

export interface UpdateHomeworkCoreInput {
  sql: SqlClient;
  id: string;
  body: Record<string, unknown>;
  actor: HomeworkWriteActor;
}

export function resolveExplicitVisibility(body: Record<string, unknown>): boolean | undefined {
  if (typeof body.isPublic === 'boolean') return body.isPublic;
  if (typeof body.is_public === 'boolean') return body.is_public;
  if (body.visibility === 'public') return true;
  if (body.visibility === 'private') return false;
  return undefined;
}

export function formatHomeworkRow(row: DbRow): AdminHomeworkRow {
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

export function resolveGradingMode(hw: Record<string, unknown>): GradingMode {
  const flatQuestions = flattenQuestions(hw as unknown as HomeworkLike);
  const hasOpen = flatQuestions.some((q) => q.type === 'open');
  const hasAuto = flatQuestions.some((q) => q.type !== 'open');
  if (hw.gradingMode === 'manual') return 'manual';
  if (hw.gradingMode === 'mixed') return hasOpen || hasAuto ? 'mixed' : 'auto';
  if (hw.gradingMode === 'auto') {
    return hasOpen ? (hasAuto ? 'mixed' : 'manual') : 'auto';
  }
  return hasOpen && hasAuto ? 'mixed' : hasOpen ? 'manual' : 'auto';
}

async function fetchFormattedHomework(sql: SqlClient, id: string): Promise<AdminHomeworkRow | null> {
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

export async function publishHomeworkCore({
  sql,
  body,
  actor,
}: PublishHomeworkCoreInput): Promise<PublishHomeworkResult> {
  const { id: _transportId, isPublic: _ip, is_public: _ips, visibility: _vis, ...cleanData } = body;
  const error = validateHomework(cleanData);
  if (error) return { ok: false, status: 400, error };

  const id = randomUUID();
  const gradingMode = resolveGradingMode(cleanData);
  const allowAttachments = cleanData.allowAttachments !== undefined ? Boolean(cleanData.allowAttachments) : true;
  const moduleId =
    typeof cleanData.moduleId === 'string' && cleanData.moduleId.trim() ? cleanData.moduleId.trim() : null;
  const isPublic = resolveExplicitVisibility(body) ?? false;

  const rows = await sql`
    INSERT INTO homework (id, title, data, module_id, grading_mode, allow_attachments, is_public, created_by)
    VALUES (
      ${id},
      ${String(cleanData.title)},
      ${JSON.stringify(cleanData)}::jsonb,
      ${moduleId},
      ${gradingMode},
      ${allowAttachments},
      ${isPublic},
      ${actor.id}
    )
    RETURNING id, title, data, module_id, grading_mode, allow_attachments, is_public, created_by, created_at
  `;
  const homework = formatHomeworkRow({ ...rows[0], submission_count: 0, assignment_count: 0 });
  return { ok: true, status: 201, id, homework };
}

export async function updateHomeworkCore({
  sql,
  id: rawId,
  body,
  actor,
}: UpdateHomeworkCoreInput): Promise<UpdateHomeworkResult> {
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
  if (!actor.isAdmin && (!actor.id || existing.created_by !== actor.id)) {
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
  const homework = await fetchFormattedHomework(sql, id);
  if (!homework) return { ok: false, status: 404, error: 'Работа не найдена' };
  return { ok: true, id, homework };
}
