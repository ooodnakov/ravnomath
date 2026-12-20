import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import type { AppDeps, AppEnv, AuthUser, DbRow, SqlClient } from '../types.ts';
import { readJsonBody } from '../shared/http.ts';
import { rateLimit } from '../shared/rate-limit.ts';
import { canAccessStudent, resolveUserFromCookieHeader } from './auth.ts';
import {
  sanitizeSceneData,
  type WhiteboardHub,
  type WhiteboardSceneData,
} from './whiteboards-ws.ts';

export const MAX_WHITEBOARD_SCENE_BYTES = 6 * 1024 * 1024;
const MAX_TITLE_LENGTH = 140;
const GROUP_BOARD_PREFIX = 'group-';

export function extractGroupIdFromBoardId(boardId: string | null | undefined): string | null {
  if (!boardId || !boardId.startsWith(GROUP_BOARD_PREFIX)) return null;
  const groupId = boardId.slice(GROUP_BOARD_PREFIX.length).trim();
  return groupId || null;
}

export interface WhiteboardRow extends DbRow {
  id: string;
  title: string;
  owner_id: string;
  teacher_id: string | null;
  student_id: string | null;
  group_id?: string | null;
  group_name?: string | null;
  scene_data?: unknown;
  version: number;
  updated_by: string | null;
  created_at: string | Date;
  updated_at: string | Date;
  owner_name?: string | null;
  teacher_name?: string | null;
  student_name?: string | null;
  element_count?: number;
}

export interface WhiteboardSummary {
  id: string;
  title: string;
  ownerId: string;
  ownerName: string;
  teacherId: string | null;
  teacherName: string | null;
  studentId: string | null;
  studentName: string | null;
  groupId: string | null;
  groupName: string | null;
  isShared: boolean;
  version: number;
  elementCount: number;
  activeCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface WhiteboardDetail extends WhiteboardSummary {
  sceneData: WhiteboardSceneData;
}

function toIso(value: string | Date | null | undefined): string {
  if (!value) return new Date().toISOString();
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function parseSceneFromRow(raw: unknown): WhiteboardSceneData {
  if (typeof raw === 'string') {
    try {
      return sanitizeSceneData(JSON.parse(raw));
    } catch {
      return { elements: [], appState: {}, files: {} };
    }
  }
  return sanitizeSceneData(raw);
}

function countActiveElements(scene: WhiteboardSceneData): number {
  let count = 0;
  for (const el of scene.elements) {
    if (!el.isDeleted) count += 1;
  }
  return count;
}

function formatSummary(row: WhiteboardRow, hub?: WhiteboardHub): WhiteboardSummary {
  const elementCount =
    typeof row.element_count === 'number'
      ? row.element_count
      : row.scene_data !== undefined
        ? countActiveElements(parseSceneFromRow(row.scene_data))
        : 0;
  const inferredGroupId = row.group_id
    ? String(row.group_id)
    : extractGroupIdFromBoardId(String(row.id));
  return {
    id: String(row.id),
    title: String(row.title || 'Новая доска'),
    ownerId: String(row.owner_id),
    ownerName: String(row.owner_name || ''),
    teacherId: row.teacher_id ? String(row.teacher_id) : null,
    teacherName: row.teacher_name ? String(row.teacher_name) : null,
    studentId: row.student_id ? String(row.student_id) : null,
    studentName: row.student_name ? String(row.student_name) : null,
    groupId: inferredGroupId,
    groupName: row.group_name ? String(row.group_name) : null,
    isShared: Boolean((row.teacher_id && row.student_id) || inferredGroupId),
    version: Number(row.version) || 1,
    elementCount,
    activeCount: hub ? hub.getActiveCount(String(row.id)) : 0,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export async function canAccessWhiteboard(
  sql: SqlClient,
  actor: AuthUser | null | undefined,
  board: Pick<WhiteboardRow, 'id' | 'owner_id' | 'teacher_id' | 'student_id'>,
  isAdminSecret = false,
): Promise<boolean> {
  if (isAdminSecret || actor?.role === 'admin') return true;
  if (!actor) return false;
  if (board.owner_id === actor.id) return true;
  if (board.student_id && board.student_id === actor.id) return true;

  const groupId = extractGroupIdFromBoardId(board.id);
  if (groupId) {
    if (actor.role === 'teacher') {
      if (board.teacher_id && board.teacher_id === actor.id) return true;
      const ownGroup = await sql`
        SELECT 1 FROM student_groups
        WHERE id = ${groupId} AND teacher_id = ${actor.id}
        LIMIT 1
      `;
      return ownGroup.length > 0;
    }
    if (actor.role === 'student') {
      const member = await sql`
        SELECT 1 FROM student_group_members
        WHERE group_id = ${groupId} AND student_id = ${actor.id}
        LIMIT 1
      `;
      return member.length > 0;
    }
    return false;
  }

  if (actor.role === 'teacher') {
    if (board.teacher_id && board.teacher_id === actor.id) return true;
    if (board.student_id) {
      return canAccessStudent(sql, actor, board.student_id);
    }
  }
  return false;
}

export async function canDeleteWhiteboard(
  sql: SqlClient,
  actor: AuthUser | null | undefined,
  board: Pick<WhiteboardRow, 'owner_id' | 'teacher_id' | 'student_id'>,
  isAdminSecret = false,
): Promise<boolean> {
  if (isAdminSecret || actor?.role === 'admin') return true;
  if (!actor) return false;
  if (board.owner_id === actor.id) return true;
  if (actor.role === 'teacher') {
    if (board.teacher_id && board.teacher_id === actor.id) return true;
    if (board.student_id) {
      return canAccessStudent(sql, actor, board.student_id);
    }
  }
  return false;
}

export async function authorizeWhiteboardWsRequest(
  sql: SqlClient,
  boardId: string,
  cookieHeader: string | null | undefined,
): Promise<
  | { ok: false; status: 401 | 403 | 404; error: string }
  | { ok: true; user: AuthUser; board: WhiteboardRow; scene: WhiteboardSceneData; version: number }
> {
  const user = await resolveUserFromCookieHeader(sql, cookieHeader);
  if (!user) {
    return { ok: false, status: 401, error: 'Требуется вход в систему' };
  }

  const rows = await sql<WhiteboardRow>`
    SELECT id, title, owner_id, teacher_id, student_id, scene_data, version, updated_by, created_at, updated_at
    FROM whiteboards
    WHERE id = ${boardId}
    LIMIT 1
  `;
  const board = rows[0];
  if (!board) {
    return { ok: false, status: 404, error: 'Доска не найдена' };
  }

  const allowed = await canAccessWhiteboard(sql, user, board);
  if (!allowed) {
    return { ok: false, status: 403, error: 'Нет доступа к этой доске' };
  }

  return {
    ok: true,
    user,
    board,
    scene: parseSceneFromRow(board.scene_data),
    version: Number(board.version) || 1,
  };
}

export function matchWhiteboardWsPath(pathname: string): string | null {
  const match = /^\/api\/whiteboards\/([^/]+)\/ws\/?$/.exec(pathname);
  if (!match) return null;
  try {
    const id = decodeURIComponent(match[1]).trim();
    return id && id.length <= 128 ? id : null;
  } catch {
    return null;
  }
}

function normalizeTitle(raw: unknown, fallback = 'Новая доска'): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  if (!trimmed) return fallback;
  return trimmed.slice(0, MAX_TITLE_LENGTH);
}

export function registerWhiteboardRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, auth, whiteboardHub } = deps;
  const { requireUser } = auth;

  const createLimiter = rateLimit({ windowMs: 60_000, max: 30 });
  const saveLimiter = rateLimit({ windowMs: 60_000, max: 180 });

  // GET /api/whiteboards
  app.get('/api/whiteboards', requireUser, async (c) => {
    const actor = c.get('user')!;
    const isAdminSecret = Boolean(c.get('isAdminSecret'));
    const studentIdFilter = (c.req.query('studentId') || '').trim();

    if (studentIdFilter) {
      const canSeeStudent = await canAccessStudent(sql, actor, studentIdFilter, { isAdminSecret });
      if (!canSeeStudent) {
        return c.json({ error: 'Нет доступа к доскам этого ученика' }, 403);
      }
    }

    let rows: WhiteboardRow[];
    if (actor.role === 'admin' || isAdminSecret) {
      rows = studentIdFilter
        ? await sql<WhiteboardRow>`
            SELECT w.id, w.title, w.owner_id, w.teacher_id, w.student_id, w.version, w.updated_by,
                   w.created_at, w.updated_at,
                   ou.full_name AS owner_name,
                   tu.full_name AS teacher_name,
                   su.full_name AS student_name,
                   sg.id AS group_id,
                   sg.title AS group_name,
                   COALESCE(
                     (SELECT COUNT(*)::int FROM jsonb_array_elements(COALESCE(w.scene_data->'elements', '[]'::jsonb)) el
                      WHERE COALESCE((el->>'isDeleted')::boolean, false) = false),
                     0
                   ) AS element_count
            FROM whiteboards w
            LEFT JOIN users ou ON ou.id = w.owner_id
            LEFT JOIN users tu ON tu.id = w.teacher_id
            LEFT JOIN users su ON su.id = w.student_id
            LEFT JOIN student_groups sg ON w.id = 'group-' || sg.id
            WHERE w.student_id = ${studentIdFilter}
            ORDER BY w.updated_at DESC
            LIMIT 200
          `
        : await sql<WhiteboardRow>`
            SELECT w.id, w.title, w.owner_id, w.teacher_id, w.student_id, w.version, w.updated_by,
                   w.created_at, w.updated_at,
                   ou.full_name AS owner_name,
                   tu.full_name AS teacher_name,
                   su.full_name AS student_name,
                   sg.id AS group_id,
                   sg.title AS group_name,
                   COALESCE(
                     (SELECT COUNT(*)::int FROM jsonb_array_elements(COALESCE(w.scene_data->'elements', '[]'::jsonb)) el
                      WHERE COALESCE((el->>'isDeleted')::boolean, false) = false),
                     0
                   ) AS element_count
            FROM whiteboards w
            LEFT JOIN users ou ON ou.id = w.owner_id
            LEFT JOIN users tu ON tu.id = w.teacher_id
            LEFT JOIN users su ON su.id = w.student_id
            LEFT JOIN student_groups sg ON w.id = 'group-' || sg.id
            ORDER BY w.updated_at DESC
            LIMIT 200
          `;
    } else if (actor.role === 'teacher') {
      rows = studentIdFilter
        ? await sql<WhiteboardRow>`
            SELECT w.id, w.title, w.owner_id, w.teacher_id, w.student_id, w.version, w.updated_by,
                   w.created_at, w.updated_at,
                   ou.full_name AS owner_name,
                   tu.full_name AS teacher_name,
                   su.full_name AS student_name,
                   sg.id AS group_id,
                   sg.title AS group_name,
                   COALESCE(
                     (SELECT COUNT(*)::int FROM jsonb_array_elements(COALESCE(w.scene_data->'elements', '[]'::jsonb)) el
                      WHERE COALESCE((el->>'isDeleted')::boolean, false) = false),
                     0
                   ) AS element_count
            FROM whiteboards w
            LEFT JOIN users ou ON ou.id = w.owner_id
            LEFT JOIN users tu ON tu.id = w.teacher_id
            LEFT JOIN users su ON su.id = w.student_id
            LEFT JOIN student_groups sg ON w.id = 'group-' || sg.id
            WHERE w.student_id = ${studentIdFilter}
              AND (
                w.owner_id = ${actor.id}
                OR w.teacher_id = ${actor.id}
                OR EXISTS (
                  SELECT 1 FROM teacher_students ts
                  WHERE ts.teacher_id = ${actor.id} AND ts.student_id = w.student_id
                )
              )
            ORDER BY w.updated_at DESC
            LIMIT 200
          `
        : await sql<WhiteboardRow>`
            SELECT w.id, w.title, w.owner_id, w.teacher_id, w.student_id, w.version, w.updated_by,
                   w.created_at, w.updated_at,
                   ou.full_name AS owner_name,
                   tu.full_name AS teacher_name,
                   su.full_name AS student_name,
                   sg.id AS group_id,
                   sg.title AS group_name,
                   COALESCE(
                     (SELECT COUNT(*)::int FROM jsonb_array_elements(COALESCE(w.scene_data->'elements', '[]'::jsonb)) el
                      WHERE COALESCE((el->>'isDeleted')::boolean, false) = false),
                     0
                   ) AS element_count
            FROM whiteboards w
            LEFT JOIN users ou ON ou.id = w.owner_id
            LEFT JOIN users tu ON tu.id = w.teacher_id
            LEFT JOIN users su ON su.id = w.student_id
            LEFT JOIN student_groups sg ON w.id = 'group-' || sg.id
            WHERE w.owner_id = ${actor.id}
               OR w.teacher_id = ${actor.id}
               OR sg.teacher_id = ${actor.id}
               OR EXISTS (
                 SELECT 1 FROM teacher_students ts
                 WHERE ts.teacher_id = ${actor.id} AND ts.student_id = w.student_id
               )
            ORDER BY w.updated_at DESC
            LIMIT 200
          `;
    } else {
      rows = await sql<WhiteboardRow>`
        SELECT w.id, w.title, w.owner_id, w.teacher_id, w.student_id, w.version, w.updated_by,
               w.created_at, w.updated_at,
               ou.full_name AS owner_name,
               tu.full_name AS teacher_name,
               su.full_name AS student_name,
               sg.id AS group_id,
               sg.title AS group_name,
               COALESCE(
                 (SELECT COUNT(*)::int FROM jsonb_array_elements(COALESCE(w.scene_data->'elements', '[]'::jsonb)) el
                  WHERE COALESCE((el->>'isDeleted')::boolean, false) = false),
                 0
               ) AS element_count
        FROM whiteboards w
        LEFT JOIN users ou ON ou.id = w.owner_id
        LEFT JOIN users tu ON tu.id = w.teacher_id
        LEFT JOIN users su ON su.id = w.student_id
        LEFT JOIN student_groups sg ON w.id = 'group-' || sg.id
        WHERE w.owner_id = ${actor.id}
           OR w.student_id = ${actor.id}
           OR (
             sg.id IS NOT NULL
             AND EXISTS (
               SELECT 1 FROM student_group_members sgm
               WHERE sgm.group_id = sg.id AND sgm.student_id = ${actor.id}
             )
           )
        ORDER BY w.updated_at DESC
        LIMIT 200
      `;
    }

    let linkedTeachers: Array<{ id: string; fullName: string }> = [];
    if (actor.role === 'student') {
      const teacherRows = await sql<{ id: string; full_name: string }>`
        SELECT u.id, u.full_name
        FROM teacher_students ts
        JOIN users u ON u.id = ts.teacher_id
        WHERE ts.student_id = ${actor.id} AND u.active = true
        ORDER BY u.full_name ASC
      `;
      linkedTeachers = teacherRows.map((t) => ({ id: String(t.id), fullName: String(t.full_name) }));
    }

    return c.json({
      boards: rows.map((row) => formatSummary(row, whiteboardHub)),
      linkedTeachers,
    });
  });

  // POST /api/whiteboards
  app.post('/api/whiteboards', requireUser, createLimiter, async (c) => {
    const actor = c.get('user')!;
    const isAdminSecret = Boolean(c.get('isAdminSecret'));
    const body = await readJsonBody(c);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return c.json({ error: 'Ожидается JSON-объект' }, 400);
    }

    const title = normalizeTitle(body.title, 'Новая доска');
    const requestedStudentId =
      typeof body.studentId === 'string' && body.studentId.trim() ? body.studentId.trim() : null;
    const requestedTeacherId =
      typeof body.teacherId === 'string' && body.teacherId.trim() ? body.teacherId.trim() : null;
    const shareWithTeacher = body.shareWithTeacher !== false;

    let teacherId: string | null = null;
    let studentId: string | null = null;

    if (actor.role === 'student') {
      if (shareWithTeacher) {
        if (requestedTeacherId) {
          const linked = await sql`
            SELECT 1 FROM teacher_students
            WHERE teacher_id = ${requestedTeacherId} AND student_id = ${actor.id}
            LIMIT 1
          `;
          if (linked.length === 0) {
            return c.json({ error: 'Указанный преподаватель не связан с вашим аккаунтом' }, 403);
          }
          teacherId = requestedTeacherId;
          studentId = actor.id;
        } else {
          const linked = await sql<{ teacher_id: string }>`
            SELECT ts.teacher_id
            FROM teacher_students ts
            JOIN users u ON u.id = ts.teacher_id
            WHERE ts.student_id = ${actor.id} AND u.active = true
            ORDER BY ts.created_at ASC
            LIMIT 1
          `;
          if (linked.length > 0) {
            teacherId = String(linked[0].teacher_id);
            studentId = actor.id;
          }
        }
      }
    } else {
      // teacher or admin
      teacherId = actor.id;
      if (requestedStudentId) {
        const canSee = await canAccessStudent(sql, actor, requestedStudentId, { isAdminSecret });
        if (!canSee) {
          return c.json({ error: 'Нет доступа к выбранному ученику' }, 403);
        }
        studentId = requestedStudentId;
      }
    }

    const id = randomUUID();
    const initialScene = sanitizeSceneData(body.sceneData);

    await sql`
      INSERT INTO whiteboards (id, title, owner_id, teacher_id, student_id, scene_data, version, updated_by)
      VALUES (
        ${id},
        ${title},
        ${actor.id},
        ${teacherId},
        ${studentId},
        ${JSON.stringify(initialScene)}::jsonb,
        1,
        ${actor.id}
      )
    `;

    const rows = await sql<WhiteboardRow>`
      SELECT w.id, w.title, w.owner_id, w.teacher_id, w.student_id, w.scene_data, w.version, w.updated_by,
             w.created_at, w.updated_at,
             ou.full_name AS owner_name,
             tu.full_name AS teacher_name,
             su.full_name AS student_name,
             sg.id AS group_id,
             sg.title AS group_name
      FROM whiteboards w
      LEFT JOIN users ou ON ou.id = w.owner_id
      LEFT JOIN users tu ON tu.id = w.teacher_id
      LEFT JOIN users su ON su.id = w.student_id
      LEFT JOIN student_groups sg ON w.id = 'group-' || sg.id
      WHERE w.id = ${id}
      LIMIT 1
    `;

    const row = rows[0];
    return c.json(
      {
        board: {
          ...formatSummary(row, whiteboardHub),
          sceneData: parseSceneFromRow(row.scene_data),
        },
      },
      201,
    );
  });

  // POST /api/whiteboards/for-chat
  app.post('/api/whiteboards/for-chat', requireUser, createLimiter, async (c) => {
    const actor = c.get('user')!;
    const isAdminSecret = Boolean(c.get('isAdminSecret'));
    const body = await readJsonBody(c);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return c.json({ error: 'Ожидается JSON-объект' }, 400);
    }

    const peerId = typeof body.peerId === 'string' && body.peerId.trim() ? body.peerId.trim() : null;
    const groupId =
      typeof body.groupId === 'string' && body.groupId.trim() ? body.groupId.trim() : null;

    if ((!peerId && !groupId) || (peerId && groupId)) {
      return c.json({ error: 'Укажите либо peerId, либо groupId' }, 400);
    }

    const loadBoardDetailRow = async (targetBoardId: string): Promise<WhiteboardRow | undefined> => {
      const found = await sql<WhiteboardRow>`
        SELECT w.id, w.title, w.owner_id, w.teacher_id, w.student_id, w.scene_data, w.version, w.updated_by,
               w.created_at, w.updated_at,
               ou.full_name AS owner_name,
               tu.full_name AS teacher_name,
               su.full_name AS student_name,
               sg.id AS group_id,
               sg.title AS group_name
        FROM whiteboards w
        LEFT JOIN users ou ON ou.id = w.owner_id
        LEFT JOIN users tu ON tu.id = w.teacher_id
        LEFT JOIN users su ON su.id = w.student_id
        LEFT JOIN student_groups sg ON w.id = 'group-' || sg.id
        WHERE w.id = ${targetBoardId}
        LIMIT 1
      `;
      return found[0];
    };

    if (groupId) {
      const groupRows = await sql<{ id: string; title: string; teacher_id: string }>`
        SELECT id, title, teacher_id
        FROM student_groups
        WHERE id = ${groupId}
        LIMIT 1
      `;
      const group = groupRows[0];
      if (!group) {
        return c.json({ error: 'Группа не найдена' }, 404);
      }

      if (actor.role === 'teacher' && !isAdminSecret) {
        if (String(group.teacher_id) !== actor.id) {
          return c.json({ error: 'Нет доступа к этой группе' }, 403);
        }
      } else if (actor.role === 'student' && !isAdminSecret) {
        const memberRows = await sql`
          SELECT 1
          FROM student_group_members
          WHERE group_id = ${groupId} AND student_id = ${actor.id}
          LIMIT 1
        `;
        if (memberRows.length === 0) {
          return c.json({ error: 'Нет доступа к этой группе' }, 403);
        }
      } else if (actor.role !== 'admin' && !isAdminSecret) {
        return c.json({ error: 'Нет доступа к этой группе' }, 403);
      }

      const groupBoardId = `${GROUP_BOARD_PREFIX}${groupId}`;
      const existing = await loadBoardDetailRow(groupBoardId);
      if (existing) {
        return c.json({
          board: {
            ...formatSummary(existing, whiteboardHub),
            sceneData: parseSceneFromRow(existing.scene_data),
          },
          created: false,
        });
      }

      if (actor.role === 'student' && !isAdminSecret) {
        return c.json({ board: null, created: false });
      }

      const title = normalizeTitle(body.title, `Доска группы «${String(group.title)}»`);
      const initialScene = sanitizeSceneData(undefined);
      await sql`
        INSERT INTO whiteboards (id, title, owner_id, teacher_id, student_id, scene_data, version, updated_by)
        VALUES (
          ${groupBoardId},
          ${title},
          ${actor.id},
          ${String(group.teacher_id)},
          ${null},
          ${JSON.stringify(initialScene)}::jsonb,
          1,
          ${actor.id}
        )
        ON CONFLICT (id) DO NOTHING
      `;

      const createdRow = await loadBoardDetailRow(groupBoardId);
      if (!createdRow) {
        return c.json({ error: 'Не получилось создать доску группы' }, 500);
      }
      return c.json(
        {
          board: {
            ...formatSummary(createdRow, whiteboardHub),
            sceneData: parseSceneFromRow(createdRow.scene_data),
          },
          created: true,
        },
        201,
      );
    }

    // DM peerId branch
    const targetPeerId = peerId!;
    if (actor.role === 'student' && !isAdminSecret) {
      const linked = await sql<{ id: string; full_name: string }>`
        SELECT u.id, u.full_name
        FROM teacher_students ts
        JOIN users u ON u.id = ts.teacher_id
        WHERE ts.teacher_id = ${targetPeerId} AND ts.student_id = ${actor.id} AND u.active = true
        LIMIT 1
      `;
      if (linked.length === 0) {
        return c.json({ error: 'Нет доступа к этому преподавателю' }, 403);
      }

      const existingRows = await sql<WhiteboardRow>`
        SELECT w.id, w.title, w.owner_id, w.teacher_id, w.student_id, w.scene_data, w.version, w.updated_by,
               w.created_at, w.updated_at,
               ou.full_name AS owner_name,
               tu.full_name AS teacher_name,
               su.full_name AS student_name,
               sg.id AS group_id,
               sg.title AS group_name
        FROM whiteboards w
        LEFT JOIN users ou ON ou.id = w.owner_id
        LEFT JOIN users tu ON tu.id = w.teacher_id
        LEFT JOIN users su ON su.id = w.student_id
        LEFT JOIN student_groups sg ON w.id = 'group-' || sg.id
        WHERE w.teacher_id = ${targetPeerId}
          AND w.student_id = ${actor.id}
          AND w.id NOT LIKE 'group-%'
        ORDER BY w.updated_at DESC, w.id DESC
        LIMIT 1
      `;
      const existing = existingRows[0];
      if (!existing) {
        return c.json({ board: null, created: false });
      }
      return c.json({
        board: {
          ...formatSummary(existing, whiteboardHub),
          sceneData: parseSceneFromRow(existing.scene_data),
        },
        created: false,
      });
    }

    // Teacher or admin opening shared board with a student peer
    const targetUsers = await sql<{ id: string; full_name: string; role: string; active: boolean }>`
      SELECT id, full_name, role, active
      FROM users
      WHERE id = ${targetPeerId}
      LIMIT 1
    `;
    const targetUser = targetUsers[0];
    if (!targetUser) {
      return c.json({ error: 'Пользователь не найден' }, 404);
    }

    if (targetUser.role !== 'student') {
      return c.json({ error: 'Общую доску можно открыть только с учеником' }, 403);
    }

    const canSee = await canAccessStudent(sql, actor, targetPeerId, { isAdminSecret });
    if (!canSee) {
      return c.json({ error: 'Нет доступа к этому ученику' }, 403);
    }

    const existingRows =
      actor.role === 'admin' || isAdminSecret
        ? await sql<WhiteboardRow>`
            SELECT w.id, w.title, w.owner_id, w.teacher_id, w.student_id, w.scene_data, w.version, w.updated_by,
                   w.created_at, w.updated_at,
                   ou.full_name AS owner_name,
                   tu.full_name AS teacher_name,
                   su.full_name AS student_name,
                   sg.id AS group_id,
                   sg.title AS group_name
            FROM whiteboards w
            LEFT JOIN users ou ON ou.id = w.owner_id
            LEFT JOIN users tu ON tu.id = w.teacher_id
            LEFT JOIN users su ON su.id = w.student_id
            LEFT JOIN student_groups sg ON w.id = 'group-' || sg.id
            WHERE w.student_id = ${targetPeerId}
              AND w.teacher_id IS NOT NULL
              AND w.id NOT LIKE 'group-%'
            ORDER BY w.updated_at DESC, w.id DESC
            LIMIT 1
          `
        : await sql<WhiteboardRow>`
            SELECT w.id, w.title, w.owner_id, w.teacher_id, w.student_id, w.scene_data, w.version, w.updated_by,
                   w.created_at, w.updated_at,
                   ou.full_name AS owner_name,
                   tu.full_name AS teacher_name,
                   su.full_name AS student_name,
                   sg.id AS group_id,
                   sg.title AS group_name
            FROM whiteboards w
            LEFT JOIN users ou ON ou.id = w.owner_id
            LEFT JOIN users tu ON tu.id = w.teacher_id
            LEFT JOIN users su ON su.id = w.student_id
            LEFT JOIN student_groups sg ON w.id = 'group-' || sg.id
            WHERE w.student_id = ${targetPeerId}
              AND w.teacher_id = ${actor.id}
              AND w.id NOT LIKE 'group-%'
            ORDER BY w.updated_at DESC, w.id DESC
            LIMIT 1
          `;

    const existing = existingRows[0];
    if (existing) {
      return c.json({
        board: {
          ...formatSummary(existing, whiteboardHub),
          sceneData: parseSceneFromRow(existing.scene_data),
        },
        created: false,
      });
    }

    const newBoardId = randomUUID();
    const fallbackTitle = targetUser.full_name
      ? `Доска · ${String(targetUser.full_name)}`
      : 'Общая доска';
    const title = normalizeTitle(body.title, fallbackTitle);
    const initialScene = sanitizeSceneData(undefined);

    await sql`
      INSERT INTO whiteboards (id, title, owner_id, teacher_id, student_id, scene_data, version, updated_by)
      VALUES (
        ${newBoardId},
        ${title},
        ${actor.id},
        ${actor.id},
        ${targetPeerId},
        ${JSON.stringify(initialScene)}::jsonb,
        1,
        ${actor.id}
      )
    `;

    const createdRow = await loadBoardDetailRow(newBoardId);
    if (!createdRow) {
      return c.json({ error: 'Не получилось создать общую доску' }, 500);
    }

    return c.json(
      {
        board: {
          ...formatSummary(createdRow, whiteboardHub),
          sceneData: parseSceneFromRow(createdRow.scene_data),
        },
        created: true,
      },
      201,
    );
  });

  // GET /api/whiteboards/:id
  app.get('/api/whiteboards/:id', requireUser, async (c) => {
    const actor = c.get('user')!;
    const isAdminSecret = Boolean(c.get('isAdminSecret'));
    const boardId = c.req.param('id');

    const rows = await sql<WhiteboardRow>`
      SELECT w.id, w.title, w.owner_id, w.teacher_id, w.student_id, w.scene_data, w.version, w.updated_by,
             w.created_at, w.updated_at,
             ou.full_name AS owner_name,
             tu.full_name AS teacher_name,
             su.full_name AS student_name,
             sg.id AS group_id,
             sg.title AS group_name
      FROM whiteboards w
      LEFT JOIN users ou ON ou.id = w.owner_id
      LEFT JOIN users tu ON tu.id = w.teacher_id
      LEFT JOIN users su ON su.id = w.student_id
      LEFT JOIN student_groups sg ON w.id = 'group-' || sg.id
      WHERE w.id = ${boardId}
      LIMIT 1
    `;

    const row = rows[0];
    if (!row) {
      return c.json({ error: 'Доска не найдена' }, 404);
    }

    const allowed = await canAccessWhiteboard(sql, actor, row, isAdminSecret);
    if (!allowed) {
      return c.json({ error: 'Нет доступа к этой доске' }, 403);
    }

    return c.json({
      board: {
        ...formatSummary(row, whiteboardHub),
        sceneData: parseSceneFromRow(row.scene_data),
        activeUsers: whiteboardHub ? whiteboardHub.getActiveUsers(boardId) : [],
      },
    });
  });

  // PATCH /api/whiteboards/:id
  app.patch('/api/whiteboards/:id', requireUser, async (c) => {
    const actor = c.get('user')!;
    const isAdminSecret = Boolean(c.get('isAdminSecret'));
    const boardId = c.req.param('id');
    const body = await readJsonBody(c);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return c.json({ error: 'Ожидается JSON-объект' }, 400);
    }

    const rows = await sql<WhiteboardRow>`
      SELECT id, title, owner_id, teacher_id, student_id, version, updated_by, created_at, updated_at
      FROM whiteboards
      WHERE id = ${boardId}
      LIMIT 1
    `;
    const board = rows[0];
    if (!board) {
      return c.json({ error: 'Доска не найдена' }, 404);
    }

    const allowed = await canAccessWhiteboard(sql, actor, board, isAdminSecret);
    if (!allowed) {
      return c.json({ error: 'Нет доступа к этой доске' }, 403);
    }

    const nextTitle = normalizeTitle(body.title, '');
    if (!nextTitle) {
      return c.json({ error: 'Укажите название доски' }, 400);
    }

    await sql`
      UPDATE whiteboards
      SET title = ${nextTitle}, updated_by = ${actor.id}, updated_at = now()
      WHERE id = ${boardId}
    `;

    whiteboardHub?.notifyTitleChanged(boardId, nextTitle);

    const updatedRows = await sql<WhiteboardRow>`
      SELECT w.id, w.title, w.owner_id, w.teacher_id, w.student_id, w.version, w.updated_by,
             w.created_at, w.updated_at,
             ou.full_name AS owner_name,
             tu.full_name AS teacher_name,
             su.full_name AS student_name,
             sg.id AS group_id,
             sg.title AS group_name
      FROM whiteboards w
      LEFT JOIN users ou ON ou.id = w.owner_id
      LEFT JOIN users tu ON tu.id = w.teacher_id
      LEFT JOIN users su ON su.id = w.student_id
      LEFT JOIN student_groups sg ON w.id = 'group-' || sg.id
      WHERE w.id = ${boardId}
      LIMIT 1
    `;

    return c.json({ board: formatSummary(updatedRows[0], whiteboardHub) });
  });

  // PUT /api/whiteboards/:id/scene
  app.put('/api/whiteboards/:id/scene', requireUser, saveLimiter, async (c) => {
    const actor = c.get('user')!;
    const isAdminSecret = Boolean(c.get('isAdminSecret'));
    const boardId = c.req.param('id');
    const body = await readJsonBody(c);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return c.json({ error: 'Ожидается JSON-объект сцены' }, 400);
    }

    const rows = await sql<WhiteboardRow>`
      SELECT id, title, owner_id, teacher_id, student_id, version, updated_by, created_at, updated_at
      FROM whiteboards
      WHERE id = ${boardId}
      LIMIT 1
    `;
    const board = rows[0];
    if (!board) {
      return c.json({ error: 'Доска не найдена' }, 404);
    }

    const allowed = await canAccessWhiteboard(sql, actor, board, isAdminSecret);
    if (!allowed) {
      return c.json({ error: 'Нет доступа к этой доске' }, 403);
    }

    const cleanScene = sanitizeSceneData(body.sceneData ?? body);
    const updatedRows = await sql<{ version: number; updated_at: string | Date }>`
      UPDATE whiteboards
      SET scene_data = ${JSON.stringify(cleanScene)}::jsonb,
          version = version + 1,
          updated_by = ${actor.id},
          updated_at = now()
      WHERE id = ${boardId}
      RETURNING version, updated_at
    `;

    const nextVersion = Number(updatedRows[0]?.version) || Number(board.version) + 1;
    whiteboardHub?.syncSceneFromRest(boardId, cleanScene, nextVersion, actor.id);

    return c.json({
      ok: true,
      version: nextVersion,
      updatedAt: toIso(updatedRows[0]?.updated_at),
    });
  });

  // DELETE /api/whiteboards/:id
  app.delete('/api/whiteboards/:id', requireUser, async (c) => {
    const actor = c.get('user')!;
    const isAdminSecret = Boolean(c.get('isAdminSecret'));
    const boardId = c.req.param('id');

    const rows = await sql<WhiteboardRow>`
      SELECT id, title, owner_id, teacher_id, student_id
      FROM whiteboards
      WHERE id = ${boardId}
      LIMIT 1
    `;
    const board = rows[0];
    if (!board) {
      return c.json({ error: 'Доска не найдена' }, 404);
    }

    const allowed = await canDeleteWhiteboard(sql, actor, board, isAdminSecret);
    if (!allowed) {
      return c.json({ error: 'Недостаточно прав для удаления доски' }, 403);
    }

    whiteboardHub?.notifyBoardDeleted(boardId);
    await sql`DELETE FROM whiteboards WHERE id = ${boardId}`;

    return c.json({ ok: true });
  });
}
