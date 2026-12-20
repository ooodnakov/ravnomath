import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AuthRole, AuthUser, DbRow, SqlClient } from '../../types.ts';
import {
  hydrateMessages,
  listGroupThreads,
  listThreads,
  resolveChatPair,
  resolveGroupChatAccess,
  type ChatContextRef,
  type ChatMessage,
} from './service.ts';

export type ComposerEntityFilterType = 'all' | 'lesson' | 'assignment' | 'exam_variant' | 'whiteboard';

export type ComposerEntityItem = ChatContextRef & {
  subtitle?: string;
};

export interface MentionCandidate {
  id: string;
  fullName: string;
  role: AuthRole;
  grade: string;
  inCurrentChat: boolean;
}

const EXAM_TYPE_LABELS: Record<string, string> = {
  oge: 'ОГЭ',
  ege_base: 'ЕГЭ база',
  ege_prof: 'ЕГЭ профиль',
  vpr: 'ВПР',
};

const ASSIGNMENT_STATUS_LABELS: Record<string, string> = {
  todo: 'К выполнению',
  in_progress: 'В работе',
  submitted: 'На проверке',
  needs_revision: 'На доработке',
  reviewed: 'Проверено',
};

function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, '\\$&');
}

function normalizeFilterType(raw: string | undefined): ComposerEntityFilterType {
  const val = (raw || '').trim().toLowerCase();
  if (val === 'lesson' || val === 'assignment' || val === 'exam_variant' || val === 'whiteboard') {
    return val;
  }
  return 'all';
}

function clampInt(raw: string | number | undefined, fallback: number, min: number, max: number): number {
  const n = typeof raw === 'number' ? raw : Number.parseInt(String(raw ?? '').trim(), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

export async function listComposerEntities(
  sql: SqlClient,
  user: AuthUser,
  options: {
    q?: string;
    type?: string;
    peerId?: string;
    groupId?: string;
    limit?: string | number;
  },
): Promise<{ items: ComposerEntityItem[] }> {
  const q = typeof options.q === 'string' ? options.q.trim() : '';
  const filterType = normalizeFilterType(options.type);
  const limit = clampInt(options.limit, 12, 1, 30);
  const pattern = q ? `%${escapeLike(q)}%` : '';
  const hasQuery = pattern.length > 0;

  let contextStudentId: string | null = user.role === 'student' ? user.id : null;
  let scopedStudentIds: string[] | null = user.role === 'student' ? [user.id] : null;

  const cleanPeerId = typeof options.peerId === 'string' ? options.peerId.trim() : '';
  const cleanGroupId = typeof options.groupId === 'string' ? options.groupId.trim() : '';

  if (user.role === 'teacher' || user.role === 'admin') {
    if (cleanPeerId) {
      const pair = await resolveChatPair(sql, user, cleanPeerId);
      if (pair.ok) {
        contextStudentId = pair.studentId;
        scopedStudentIds = [pair.studentId];
      }
    } else if (cleanGroupId) {
      const access = await resolveGroupChatAccess(sql, user, cleanGroupId);
      if (access.ok) {
        scopedStudentIds = access.group.members.map((m) => m.id);
      }
    }
  }

  const perCategoryLimit = filterType === 'all' ? Math.max(3, Math.ceil(limit / 2)) : limit;

  const [lessons, assignments, examVariants, whiteboards] = await Promise.all([
    filterType === 'all' || filterType === 'lesson'
      ? fetchLessons(sql, user, pattern, hasQuery, perCategoryLimit)
      : Promise.resolve([] as ComposerEntityItem[]),
    filterType === 'all' || filterType === 'assignment'
      ? fetchAssignments(sql, user, scopedStudentIds, pattern, hasQuery, perCategoryLimit, false)
      : Promise.resolve([] as ComposerEntityItem[]),
    filterType === 'all' || filterType === 'exam_variant'
      ? fetchAssignments(sql, user, scopedStudentIds, pattern, hasQuery, perCategoryLimit, true)
      : Promise.resolve([] as ComposerEntityItem[]),
    filterType === 'all' || filterType === 'whiteboard'
      ? fetchWhiteboards(sql, user, contextStudentId, pattern, hasQuery, perCategoryLimit)
      : Promise.resolve([] as ComposerEntityItem[]),
  ]);

  if (filterType !== 'all') {
    const single =
      filterType === 'lesson'
        ? lessons
        : filterType === 'assignment'
          ? assignments
          : filterType === 'exam_variant'
            ? examVariants
            : whiteboards;
    return { items: single.slice(0, limit) };
  }

  // Round-robin interleave so every available entity type surfaces in the picker
  const buckets = [assignments, lessons, whiteboards, examVariants];
  const combined: ComposerEntityItem[] = [];
  let idx = 0;
  while (combined.length < limit) {
    let added = false;
    for (const bucket of buckets) {
      if (idx < bucket.length && combined.length < limit) {
        combined.push(bucket[idx]);
        added = true;
      }
    }
    if (!added) break;
    idx += 1;
  }

  return { items: combined };
}

async function fetchLessons(
  sql: SqlClient,
  user: AuthUser,
  pattern: string,
  hasQuery: boolean,
  limit: number,
): Promise<ComposerEntityItem[]> {
  let rows: DbRow[];
  if (user.role === 'admin') {
    rows = hasQuery
      ? await sql`
          SELECT id, title, topic, grade
          FROM notes
          WHERE (
            title ILIKE ${pattern} ESCAPE '\'
            OR topic ILIKE ${pattern} ESCAPE '\'
            OR id ILIKE ${pattern} ESCAPE '\'
          )
          ORDER BY sort_order ASC, updated_at DESC, id ASC
          LIMIT ${limit}
        `
      : await sql`
          SELECT id, title, topic, grade
          FROM notes
          ORDER BY sort_order ASC, updated_at DESC, id ASC
          LIMIT ${limit}
        `;
  } else if (user.role === 'teacher') {
    rows = hasQuery
      ? await sql`
          SELECT id, title, topic, grade
          FROM notes
          WHERE (is_public = true OR created_by = ${user.id})
            AND (
              title ILIKE ${pattern} ESCAPE '\'
              OR topic ILIKE ${pattern} ESCAPE '\'
              OR id ILIKE ${pattern} ESCAPE '\'
            )
          ORDER BY sort_order ASC, updated_at DESC, id ASC
          LIMIT ${limit}
        `
      : await sql`
          SELECT id, title, topic, grade
          FROM notes
          WHERE is_public = true OR created_by = ${user.id}
          ORDER BY sort_order ASC, updated_at DESC, id ASC
          LIMIT ${limit}
        `;
  } else {
    rows = hasQuery
      ? await sql`
          SELECT n.id, n.title, n.topic, n.grade
          FROM notes n
          WHERE (
            n.is_public = true
            OR EXISTS (
              SELECT 1
              FROM plan_items pi
              JOIN study_plans sp ON sp.id = pi.plan_id
              WHERE pi.lesson_id = n.id AND sp.student_id = ${user.id}
            )
          )
          AND (
            n.title ILIKE ${pattern} ESCAPE '\'
            OR n.topic ILIKE ${pattern} ESCAPE '\'
            OR n.id ILIKE ${pattern} ESCAPE '\'
          )
          ORDER BY n.sort_order ASC, n.updated_at DESC, n.id ASC
          LIMIT ${limit}
        `
      : await sql`
          SELECT n.id, n.title, n.topic, n.grade
          FROM notes n
          WHERE n.is_public = true
            OR EXISTS (
              SELECT 1
              FROM plan_items pi
              JOIN study_plans sp ON sp.id = pi.plan_id
              WHERE pi.lesson_id = n.id AND sp.student_id = ${user.id}
            )
          ORDER BY n.sort_order ASC, n.updated_at DESC, n.id ASC
          LIMIT ${limit}
        `;
  }

  return rows.map((row) => {
    const id = String(row.id);
    const title = String(row.title ?? '');
    const topic = typeof row.topic === 'string' && row.topic.trim() ? row.topic.trim() : undefined;
    const grade = row.grade ? `${row.grade} класс` : '';
    return {
      type: 'lesson' as const,
      id,
      slug: id,
      title,
      ...(topic ? { topic } : {}),
      url: `/notes/${encodeURIComponent(id)}`,
      subtitle: topic || grade || 'Урок',
    };
  });
}

async function fetchAssignments(
  sql: SqlClient,
  user: AuthUser,
  scopedStudentIds: string[] | null,
  pattern: string,
  hasQuery: boolean,
  limit: number,
  examOnly: boolean,
): Promise<ComposerEntityItem[]> {
  if (scopedStudentIds && scopedStudentIds.length === 0) {
    return [];
  }

  let rows: DbRow[];
  if (user.role === 'student') {
    rows = hasQuery
      ? await sql`
          SELECT
            a.id,
            a.homework_id,
            a.title_override,
            a.status,
            h.title AS homework_title,
            h.data->'examMeta'->>'exam' AS exam_type
          FROM assignments a
          JOIN homework h ON h.id = a.homework_id
          WHERE a.student_id = ${user.id}
            AND a.archived_at IS NULL
            AND (
              (${examOnly} AND (h.data->'examMeta' IS NOT NULL OR h.id LIKE 'prac-exam-%'))
              OR (${!examOnly} AND h.data->'examMeta' IS NULL AND h.id NOT LIKE 'prac-exam-%')
            )
            AND COALESCE(NULLIF(a.title_override, ''), h.title) ILIKE ${pattern} ESCAPE '\'
          ORDER BY a.created_at DESC, a.id DESC
          LIMIT ${limit}
        `
      : await sql`
          SELECT
            a.id,
            a.homework_id,
            a.title_override,
            a.status,
            h.title AS homework_title,
            h.data->'examMeta'->>'exam' AS exam_type
          FROM assignments a
          JOIN homework h ON h.id = a.homework_id
          WHERE a.student_id = ${user.id}
            AND a.archived_at IS NULL
            AND (
              (${examOnly} AND (h.data->'examMeta' IS NOT NULL OR h.id LIKE 'prac-exam-%'))
              OR (${!examOnly} AND h.data->'examMeta' IS NULL AND h.id NOT LIKE 'prac-exam-%')
            )
          ORDER BY a.created_at DESC, a.id DESC
          LIMIT ${limit}
        `;
  } else if (user.role === 'teacher') {
    rows = scopedStudentIds
      ? hasQuery
        ? await sql`
            SELECT
              a.id,
              a.homework_id,
              a.title_override,
              a.status,
              h.title AS homework_title,
              h.data->'examMeta'->>'exam' AS exam_type,
              u.full_name AS student_name
            FROM assignments a
            JOIN homework h ON h.id = a.homework_id
            JOIN users u ON u.id = a.student_id
            WHERE a.archived_at IS NULL
              AND a.student_id = ANY(${scopedStudentIds}::text[])
              AND (
                a.teacher_id = ${user.id}
                OR EXISTS (
                  SELECT 1 FROM teacher_students ts
                  WHERE ts.teacher_id = ${user.id} AND ts.student_id = a.student_id
                )
              )
              AND (
                (${examOnly} AND (h.data->'examMeta' IS NOT NULL OR h.id LIKE 'prac-exam-%'))
                OR (${!examOnly} AND h.data->'examMeta' IS NULL AND h.id NOT LIKE 'prac-exam-%')
              )
              AND (
                COALESCE(NULLIF(a.title_override, ''), h.title) ILIKE ${pattern} ESCAPE '\'
                OR u.full_name ILIKE ${pattern} ESCAPE '\'
              )
            ORDER BY a.created_at DESC, a.id DESC
            LIMIT ${limit}
          `
        : await sql`
            SELECT
              a.id,
              a.homework_id,
              a.title_override,
              a.status,
              h.title AS homework_title,
              h.data->'examMeta'->>'exam' AS exam_type,
              u.full_name AS student_name
            FROM assignments a
            JOIN homework h ON h.id = a.homework_id
            JOIN users u ON u.id = a.student_id
            WHERE a.archived_at IS NULL
              AND a.student_id = ANY(${scopedStudentIds}::text[])
              AND (
                a.teacher_id = ${user.id}
                OR EXISTS (
                  SELECT 1 FROM teacher_students ts
                  WHERE ts.teacher_id = ${user.id} AND ts.student_id = a.student_id
                )
              )
              AND (
                (${examOnly} AND (h.data->'examMeta' IS NOT NULL OR h.id LIKE 'prac-exam-%'))
                OR (${!examOnly} AND h.data->'examMeta' IS NULL AND h.id NOT LIKE 'prac-exam-%')
              )
            ORDER BY a.created_at DESC, a.id DESC
            LIMIT ${limit}
          `
      : hasQuery
        ? await sql`
            SELECT
              a.id,
              a.homework_id,
              a.title_override,
              a.status,
              h.title AS homework_title,
              h.data->'examMeta'->>'exam' AS exam_type,
              u.full_name AS student_name
            FROM assignments a
            JOIN homework h ON h.id = a.homework_id
            JOIN users u ON u.id = a.student_id
            WHERE a.archived_at IS NULL
              AND (
                a.teacher_id = ${user.id}
                OR EXISTS (
                  SELECT 1 FROM teacher_students ts
                  WHERE ts.teacher_id = ${user.id} AND ts.student_id = a.student_id
                )
              )
              AND (
                (${examOnly} AND (h.data->'examMeta' IS NOT NULL OR h.id LIKE 'prac-exam-%'))
                OR (${!examOnly} AND h.data->'examMeta' IS NULL AND h.id NOT LIKE 'prac-exam-%')
              )
              AND (
                COALESCE(NULLIF(a.title_override, ''), h.title) ILIKE ${pattern} ESCAPE '\'
                OR u.full_name ILIKE ${pattern} ESCAPE '\'
              )
            ORDER BY a.created_at DESC, a.id DESC
            LIMIT ${limit}
          `
        : await sql`
            SELECT
              a.id,
              a.homework_id,
              a.title_override,
              a.status,
              h.title AS homework_title,
              h.data->'examMeta'->>'exam' AS exam_type,
              u.full_name AS student_name
            FROM assignments a
            JOIN homework h ON h.id = a.homework_id
            JOIN users u ON u.id = a.student_id
            WHERE a.archived_at IS NULL
              AND (
                a.teacher_id = ${user.id}
                OR EXISTS (
                  SELECT 1 FROM teacher_students ts
                  WHERE ts.teacher_id = ${user.id} AND ts.student_id = a.student_id
                )
              )
              AND (
                (${examOnly} AND (h.data->'examMeta' IS NOT NULL OR h.id LIKE 'prac-exam-%'))
                OR (${!examOnly} AND h.data->'examMeta' IS NULL AND h.id NOT LIKE 'prac-exam-%')
              )
            ORDER BY a.created_at DESC, a.id DESC
            LIMIT ${limit}
          `;
  } else {
    // Admin
    rows = scopedStudentIds
      ? hasQuery
        ? await sql`
            SELECT
              a.id,
              a.homework_id,
              a.title_override,
              a.status,
              h.title AS homework_title,
              h.data->'examMeta'->>'exam' AS exam_type,
              u.full_name AS student_name
            FROM assignments a
            JOIN homework h ON h.id = a.homework_id
            JOIN users u ON u.id = a.student_id
            WHERE a.archived_at IS NULL
              AND a.student_id = ANY(${scopedStudentIds}::text[])
              AND (
                (${examOnly} AND (h.data->'examMeta' IS NOT NULL OR h.id LIKE 'prac-exam-%'))
                OR (${!examOnly} AND h.data->'examMeta' IS NULL AND h.id NOT LIKE 'prac-exam-%')
              )
              AND (
                COALESCE(NULLIF(a.title_override, ''), h.title) ILIKE ${pattern} ESCAPE '\'
                OR u.full_name ILIKE ${pattern} ESCAPE '\'
              )
            ORDER BY a.created_at DESC, a.id DESC
            LIMIT ${limit}
          `
        : await sql`
            SELECT
              a.id,
              a.homework_id,
              a.title_override,
              a.status,
              h.title AS homework_title,
              h.data->'examMeta'->>'exam' AS exam_type,
              u.full_name AS student_name
            FROM assignments a
            JOIN homework h ON h.id = a.homework_id
            JOIN users u ON u.id = a.student_id
            WHERE a.archived_at IS NULL
              AND a.student_id = ANY(${scopedStudentIds}::text[])
              AND (
                (${examOnly} AND (h.data->'examMeta' IS NOT NULL OR h.id LIKE 'prac-exam-%'))
                OR (${!examOnly} AND h.data->'examMeta' IS NULL AND h.id NOT LIKE 'prac-exam-%')
              )
            ORDER BY a.created_at DESC, a.id DESC
            LIMIT ${limit}
          `
      : hasQuery
        ? await sql`
            SELECT
              a.id,
              a.homework_id,
              a.title_override,
              a.status,
              h.title AS homework_title,
              h.data->'examMeta'->>'exam' AS exam_type,
              u.full_name AS student_name
            FROM assignments a
            JOIN homework h ON h.id = a.homework_id
            JOIN users u ON u.id = a.student_id
            WHERE a.archived_at IS NULL
              AND (
                (${examOnly} AND (h.data->'examMeta' IS NOT NULL OR h.id LIKE 'prac-exam-%'))
                OR (${!examOnly} AND h.data->'examMeta' IS NULL AND h.id NOT LIKE 'prac-exam-%')
              )
              AND (
                COALESCE(NULLIF(a.title_override, ''), h.title) ILIKE ${pattern} ESCAPE '\'
                OR u.full_name ILIKE ${pattern} ESCAPE '\'
              )
            ORDER BY a.created_at DESC, a.id DESC
            LIMIT ${limit}
          `
        : await sql`
            SELECT
              a.id,
              a.homework_id,
              a.title_override,
              a.status,
              h.title AS homework_title,
              h.data->'examMeta'->>'exam' AS exam_type,
              u.full_name AS student_name
            FROM assignments a
            JOIN homework h ON h.id = a.homework_id
            JOIN users u ON u.id = a.student_id
            WHERE a.archived_at IS NULL
              AND (
                (${examOnly} AND (h.data->'examMeta' IS NOT NULL OR h.id LIKE 'prac-exam-%'))
                OR (${!examOnly} AND h.data->'examMeta' IS NULL AND h.id NOT LIKE 'prac-exam-%')
              )
            ORDER BY a.created_at DESC, a.id DESC
            LIMIT ${limit}
          `;
  }

  return rows.map((row) => {
    const id = String(row.id);
    const titleOverride = typeof row.title_override === 'string' ? row.title_override.trim() : '';
    const title = titleOverride || String(row.homework_title ?? 'Задание');
    const studentName = typeof row.student_name === 'string' ? row.student_name.trim() : '';
    const statusLabel = ASSIGNMENT_STATUS_LABELS[String(row.status || '')] || '';

    if (examOnly) {
      const examType = typeof row.exam_type === 'string' && row.exam_type.trim() ? row.exam_type.trim() : undefined;
      const examLabel = (examType && EXAM_TYPE_LABELS[examType]) || 'Вариант';
      const subtitle = studentName ? `${examLabel} · ${studentName}` : examLabel;
      return {
        type: 'exam_variant' as const,
        id,
        ...(examType ? { examType } : {}),
        title,
        url: `/assignment/${encodeURIComponent(id)}`,
        subtitle,
      };
    }

    const subtitle = studentName
      ? statusLabel
        ? `${studentName} · ${statusLabel}`
        : studentName
      : statusLabel || 'Задание';

    return {
      type: 'assignment' as const,
      id,
      homeworkId: String(row.homework_id),
      title,
      url: `/assignment/${encodeURIComponent(id)}`,
      subtitle,
    };
  });
}

async function fetchWhiteboards(
  sql: SqlClient,
  user: AuthUser,
  contextStudentId: string | null,
  pattern: string,
  hasQuery: boolean,
  limit: number,
): Promise<ComposerEntityItem[]> {
  let rows: DbRow[];
  if (user.role === 'admin') {
    rows = hasQuery
      ? await sql`
          SELECT w.id, w.title, w.student_id, su.full_name AS student_name
          FROM whiteboards w
          LEFT JOIN users su ON su.id = w.student_id
          WHERE w.title ILIKE ${pattern} ESCAPE '\'
             OR COALESCE(su.full_name, '') ILIKE ${pattern} ESCAPE '\'
          ORDER BY (w.student_id = ${contextStudentId}) DESC NULLS LAST, w.updated_at DESC, w.id DESC
          LIMIT ${limit}
        `
      : await sql`
          SELECT w.id, w.title, w.student_id, su.full_name AS student_name
          FROM whiteboards w
          LEFT JOIN users su ON su.id = w.student_id
          ORDER BY (w.student_id = ${contextStudentId}) DESC NULLS LAST, w.updated_at DESC, w.id DESC
          LIMIT ${limit}
        `;
  } else if (user.role === 'teacher') {
    rows = hasQuery
      ? await sql`
          SELECT w.id, w.title, w.student_id, su.full_name AS student_name
          FROM whiteboards w
          LEFT JOIN users su ON su.id = w.student_id
          WHERE (
            w.owner_id = ${user.id}
            OR w.teacher_id = ${user.id}
            OR (
              w.student_id IS NOT NULL
              AND EXISTS (
                SELECT 1 FROM teacher_students ts
                WHERE ts.teacher_id = ${user.id} AND ts.student_id = w.student_id
              )
            )
            OR (
              w.id LIKE 'group-%'
              AND EXISTS (
                SELECT 1 FROM student_groups g
                WHERE w.id = 'group-' || g.id AND g.teacher_id = ${user.id}
              )
            )
          )
          AND (
            w.title ILIKE ${pattern} ESCAPE '\'
            OR COALESCE(su.full_name, '') ILIKE ${pattern} ESCAPE '\'
          )
          ORDER BY (w.student_id = ${contextStudentId}) DESC NULLS LAST, w.updated_at DESC, w.id DESC
          LIMIT ${limit}
        `
      : await sql`
          SELECT w.id, w.title, w.student_id, su.full_name AS student_name
          FROM whiteboards w
          LEFT JOIN users su ON su.id = w.student_id
          WHERE w.owner_id = ${user.id}
            OR w.teacher_id = ${user.id}
            OR (
              w.student_id IS NOT NULL
              AND EXISTS (
                SELECT 1 FROM teacher_students ts
                WHERE ts.teacher_id = ${user.id} AND ts.student_id = w.student_id
              )
            )
            OR (
              w.id LIKE 'group-%'
              AND EXISTS (
                SELECT 1 FROM student_groups g
                WHERE w.id = 'group-' || g.id AND g.teacher_id = ${user.id}
              )
            )
          ORDER BY (w.student_id = ${contextStudentId}) DESC NULLS LAST, w.updated_at DESC, w.id DESC
          LIMIT ${limit}
        `;
  } else {
    rows = hasQuery
      ? await sql`
          SELECT w.id, w.title, w.student_id, NULL::text AS student_name
          FROM whiteboards w
          WHERE (
            w.owner_id = ${user.id}
            OR w.student_id = ${user.id}
            OR (
              w.id LIKE 'group-%'
              AND EXISTS (
                SELECT 1 FROM student_group_members sgm
                WHERE w.id = 'group-' || sgm.group_id AND sgm.student_id = ${user.id}
              )
            )
          )
            AND w.title ILIKE ${pattern} ESCAPE '\'
          ORDER BY w.updated_at DESC, w.id DESC
          LIMIT ${limit}
        `
      : await sql`
          SELECT w.id, w.title, w.student_id, NULL::text AS student_name
          FROM whiteboards w
          WHERE w.owner_id = ${user.id}
            OR w.student_id = ${user.id}
            OR (
              w.id LIKE 'group-%'
              AND EXISTS (
                SELECT 1 FROM student_group_members sgm
                WHERE w.id = 'group-' || sgm.group_id AND sgm.student_id = ${user.id}
              )
            )
          ORDER BY w.updated_at DESC, w.id DESC
          LIMIT ${limit}
        `;
  }

  const basePath = user.role === 'student' ? '/boards' : '/teacher/boards';
  return rows.map((row) => {
    const id = String(row.id);
    const title = String(row.title ?? 'Доска');
    const studentName = typeof row.student_name === 'string' && row.student_name.trim() ? row.student_name.trim() : '';
    return {
      type: 'whiteboard' as const,
      id,
      title,
      url: `${basePath}/${encodeURIComponent(id)}`,
      subtitle: studentName ? `Доска · ${studentName}` : 'Доска',
    };
  });
}

export async function listMentionCandidates(
  sql: SqlClient,
  user: AuthUser,
  options: { q?: string; peerId?: string; groupId?: string },
): Promise<{ people: MentionCandidate[] }> {
  const q = typeof options.q === 'string' ? options.q.trim().toLowerCase() : '';
  const cleanPeerId = typeof options.peerId === 'string' ? options.peerId.trim() : '';
  const cleanGroupId = typeof options.groupId === 'string' ? options.groupId.trim() : '';

  const currentChatIds = new Set<string>();
  if (cleanGroupId) {
    const access = await resolveGroupChatAccess(sql, user, cleanGroupId);
    if (access.ok) {
      if (access.group.teacherId !== user.id) currentChatIds.add(access.group.teacherId);
      for (const m of access.group.members) {
        if (m.id !== user.id) currentChatIds.add(m.id);
      }
    }
  } else if (cleanPeerId) {
    const pair = await resolveChatPair(sql, user, cleanPeerId);
    if (pair.ok) {
      currentChatIds.add(pair.peer.id);
    }
  }

  const [threads, groupThreads] = await Promise.all([
    listThreads(sql, user),
    listGroupThreads(sql, user),
  ]);

  const byId = new Map<string, MentionCandidate>();
  const addPerson = (p: { id: string; fullName: string; role: AuthRole; grade: string }): void => {
    if (!p.id || p.id === user.id) return;
    if (byId.has(p.id)) return;
    byId.set(p.id, {
      id: p.id,
      fullName: p.fullName,
      role: p.role,
      grade: p.grade,
      inCurrentChat: currentChatIds.has(p.id),
    });
  };

  for (const t of threads) {
    addPerson({ id: t.peerId, fullName: t.peerName, role: t.peerRole, grade: t.peerGrade });
  }
  for (const g of groupThreads) {
    if (g.teacherId !== user.id) {
      addPerson({ id: g.teacherId, fullName: g.teacherName, role: 'teacher', grade: '' });
    }
    for (const m of g.members) {
      addPerson(m);
    }
  }

  let people = Array.from(byId.values());
  if (q) {
    people = people.filter(
      (p) => p.fullName.toLowerCase().includes(q) || p.grade.toLowerCase().includes(q),
    );
  }

  people.sort((a, b) => {
    if (a.inCurrentChat !== b.inCurrentChat) return a.inCurrentChat ? -1 : 1;
    return a.fullName.localeCompare(b.fullName, 'ru');
  });

  return { people: people.slice(0, 30) };
}

export async function searchChatMessages(
  sql: SqlClient,
  user: AuthUser,
  options: {
    q?: string;
    peerId?: string;
    groupId?: string;
    limit?: string | number;
  },
): Promise<
  | { ok: true; messages: ChatMessage[] }
  | { ok: false; status: ContentfulStatusCode; error: string }
> {
  const q = typeof options.q === 'string' ? options.q.trim() : '';
  const cleanPeerId = typeof options.peerId === 'string' ? options.peerId.trim() : '';
  const cleanGroupId = typeof options.groupId === 'string' ? options.groupId.trim() : '';
  const limit = clampInt(options.limit, 30, 1, 50);

  if (cleanPeerId && cleanGroupId) {
    return { ok: false, status: 400, error: 'Укажите либо собеседника, либо группу' };
  }

  if (!q) {
    return { ok: true, messages: [] };
  }

  const pattern = `%${escapeLike(q)}%`;
  let rows: DbRow[];

  if (cleanGroupId) {
    const access = await resolveGroupChatAccess(sql, user, cleanGroupId);
    if (!access.ok) {
      return { ok: false, status: access.status, error: access.error };
    }
    rows = await sql`
      SELECT
        cm.id,
        cm.teacher_id,
        cm.student_id,
        cm.group_id,
        cm.sender_id,
        u.full_name AS sender_name,
        u.role AS sender_role,
        cm.body,
        cm.reply_to_id,
        cm.context_ref,
        cm.mentions,
        cm.edited_at,
        cm.deleted_at,
        cm.read_at,
        cm.created_at
      FROM chat_messages cm
      JOIN users u ON u.id = cm.sender_id
      WHERE cm.group_id = ${access.group.id}
        AND cm.deleted_at IS NULL
        AND (
          cm.body ILIKE ${pattern} ESCAPE '\'
          OR COALESCE(cm.context_ref->>'title', '') ILIKE ${pattern} ESCAPE '\'
        )
      ORDER BY cm.created_at DESC, cm.id DESC
      LIMIT ${limit}
    `;
  } else if (cleanPeerId) {
    const pair = await resolveChatPair(sql, user, cleanPeerId);
    if (!pair.ok) {
      return { ok: false, status: pair.status, error: pair.error };
    }
    rows = await sql`
      SELECT
        cm.id,
        cm.teacher_id,
        cm.student_id,
        cm.group_id,
        cm.sender_id,
        u.full_name AS sender_name,
        u.role AS sender_role,
        cm.body,
        cm.reply_to_id,
        cm.context_ref,
        cm.mentions,
        cm.edited_at,
        cm.deleted_at,
        cm.read_at,
        cm.created_at
      FROM chat_messages cm
      JOIN users u ON u.id = cm.sender_id
      WHERE cm.group_id IS NULL
        AND cm.teacher_id = ${pair.teacherId}
        AND cm.student_id = ${pair.studentId}
        AND cm.deleted_at IS NULL
        AND (
          cm.body ILIKE ${pattern} ESCAPE '\'
          OR COALESCE(cm.context_ref->>'title', '') ILIKE ${pattern} ESCAPE '\'
        )
      ORDER BY cm.created_at DESC, cm.id DESC
      LIMIT ${limit}
    `;
  } else if (user.role === 'student') {
    rows = await sql`
      SELECT
        cm.id,
        cm.teacher_id,
        cm.student_id,
        cm.group_id,
        cm.sender_id,
        u.full_name AS sender_name,
        u.role AS sender_role,
        cm.body,
        cm.reply_to_id,
        cm.context_ref,
        cm.mentions,
        cm.edited_at,
        cm.deleted_at,
        cm.read_at,
        cm.created_at
      FROM chat_messages cm
      JOIN users u ON u.id = cm.sender_id
      WHERE cm.deleted_at IS NULL
        AND (
          cm.body ILIKE ${pattern} ESCAPE '\'
          OR COALESCE(cm.context_ref->>'title', '') ILIKE ${pattern} ESCAPE '\'
        )
        AND (
          (
            cm.group_id IS NULL
            AND cm.student_id = ${user.id}
            AND EXISTS (
              SELECT 1 FROM users peer
              WHERE peer.id = cm.teacher_id
                AND (
                  (peer.role IN ('teacher', 'admin') AND EXISTS (
                    SELECT 1 FROM teacher_students ts
                    WHERE ts.teacher_id = cm.teacher_id AND ts.student_id = ${user.id}
                  ))
                  OR (peer.role = 'admin' AND peer.active = true)
                )
            )
          )
          OR (
            cm.group_id IS NOT NULL
            AND EXISTS (
              SELECT 1 FROM student_group_members sgm
              WHERE sgm.group_id = cm.group_id AND sgm.student_id = ${user.id}
            )
          )
        )
      ORDER BY cm.created_at DESC, cm.id DESC
      LIMIT ${limit}
    `;
  } else if (user.role === 'teacher') {
    rows = await sql`
      SELECT
        cm.id,
        cm.teacher_id,
        cm.student_id,
        cm.group_id,
        cm.sender_id,
        u.full_name AS sender_name,
        u.role AS sender_role,
        cm.body,
        cm.reply_to_id,
        cm.context_ref,
        cm.mentions,
        cm.edited_at,
        cm.deleted_at,
        cm.read_at,
        cm.created_at
      FROM chat_messages cm
      JOIN users u ON u.id = cm.sender_id
      WHERE cm.deleted_at IS NULL
        AND (
          cm.body ILIKE ${pattern} ESCAPE '\'
          OR COALESCE(cm.context_ref->>'title', '') ILIKE ${pattern} ESCAPE '\'
        )
        AND (
          (
            cm.group_id IS NULL
            AND cm.teacher_id = ${user.id}
            AND EXISTS (
              SELECT 1
              FROM teacher_students ts
              JOIN users peer ON peer.id = ts.student_id
              WHERE ts.teacher_id = ${user.id}
                AND ts.student_id = cm.student_id
                AND peer.role = 'student'
            )
          )
          OR (
            cm.group_id IS NOT NULL
            AND EXISTS (
              SELECT 1 FROM student_groups g
              WHERE g.id = cm.group_id AND g.teacher_id = ${user.id}
            )
          )
        )
      ORDER BY cm.created_at DESC, cm.id DESC
      LIMIT ${limit}
    `;
  } else if (user.role === 'admin') {
    rows = await sql`
      SELECT
        cm.id,
        cm.teacher_id,
        cm.student_id,
        cm.group_id,
        cm.sender_id,
        u.full_name AS sender_name,
        u.role AS sender_role,
        cm.body,
        cm.reply_to_id,
        cm.context_ref,
        cm.mentions,
        cm.edited_at,
        cm.deleted_at,
        cm.read_at,
        cm.created_at
      FROM chat_messages cm
      JOIN users u ON u.id = cm.sender_id
      WHERE cm.deleted_at IS NULL
        AND (
          cm.body ILIKE ${pattern} ESCAPE '\'
          OR COALESCE(cm.context_ref->>'title', '') ILIKE ${pattern} ESCAPE '\'
        )
        AND (
          (
            cm.group_id IS NULL
            AND cm.teacher_id = ${user.id}
            AND EXISTS (
              SELECT 1 FROM users peer
              WHERE peer.id = cm.student_id
                AND peer.role = 'student'
                AND (
                  peer.active = true
                  OR EXISTS (
                    SELECT 1 FROM teacher_students ts
                    WHERE ts.teacher_id = ${user.id} AND ts.student_id = cm.student_id
                  )
                )
            )
          )
          OR (
            cm.group_id IS NOT NULL
            AND EXISTS (SELECT 1 FROM student_groups g WHERE g.id = cm.group_id)
          )
        )
      ORDER BY cm.created_at DESC, cm.id DESC
      LIMIT ${limit}
    `;
  } else {
    rows = [];
  }

  const messages = await hydrateMessages(sql, rows, user.id);
  return { ok: true, messages };
}
