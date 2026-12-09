#!/usr/bin/env bun
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { createPgliteSql, createPool, createSql, type PgliteLike } from '../server/db.ts';
import { runMigrations } from '../server/migrate.ts';
import type { ManagedSqlClient, SqlClient } from '../server/types.ts';
import { loadLessonEnv } from './lessons/env.ts';

export const MIN_GRADE = 5;
export const MAX_GRADE = 11;

const EMOJI_RE = /[\p{Extended_Pictographic}\u2600-\u27BF\uFE0F\u200D]/gu;
const OGE_WORD_RE = /(^|[^\p{L}\p{N}])ОГЭ($|[^\p{L}\p{N}])/iu;
const EGE_WORD_RE = /(^|[^\p{L}\p{N}])ЕГЭ($|[^\p{L}\p{N}])/iu;

const SHORT_SUBJECT_MAP: Record<string, string> = {
  'Алгебра и начала математического анализа': 'Алгебра и анализ',
  'Вероятность и статистика': 'Вероятность',
  'Подготовка к ОГЭ': 'ОГЭ',
  'Подготовка к ЕГЭ': 'ЕГЭ',
  'Алгебра': 'Алгебра',
  'Геометрия': 'Геометрия',
  'Математика': 'Математика',
};

const CYRILLIC_TO_LATIN: Record<string, string> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  ё: 'e',
  ж: 'zh',
  з: 'z',
  и: 'i',
  й: 'y',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'kh',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'shch',
  ъ: '',
  ы: 'y',
  ь: '',
  э: 'e',
  ю: 'yu',
  я: 'ya',
};

const VALUE_FLAGS = new Set(['owner-id', 'grades', 'pglite', 'db', 'env-file']);
const BOOLEAN_FLAGS = new Set(['dry-run', 'relink', 'help']);

export interface SeedGradeCoursesOptions {
  dryRun?: boolean;
  ownerId?: string | null;
  relink?: boolean;
  grades?: string | ReadonlySet<number> | readonly number[];
  baseTime?: Date | number;
}

export interface GradeSeedSummary {
  grade: number;
  courseId: string;
  slug: string;
  title: string;
  description: string;
  courseAction: 'created' | 'updated' | 'unchanged';
  subjects: string[];
  moduleCount: number;
  modulesCreated: number;
  modulesUpdated: number;
  modulesUnchanged: number;
  lessonCount: number;
  lessonsLinked: number;
  lessonsAlreadyLinked: number;
  lessonsPreserved: number;
}

export interface SeedGradeCoursesResult {
  dryRun: boolean;
  relink: boolean;
  ownerId: string | null;
  ownerResolvedAutomatically: boolean;
  gradesFilter: number[] | null;
  coursesCreated: number;
  coursesUpdated: number;
  coursesUnchanged: number;
  modulesCreated: number;
  modulesUpdated: number;
  modulesUnchanged: number;
  lessonsTotal: number;
  lessonsLinked: number;
  lessonsAlreadyLinked: number;
  lessonsPreserved: number;
  grades: GradeSeedSummary[];
  elapsedMs: number;
}

interface GradedNoteRow {
  id: string;
  title: string;
  topic: string;
  subject: string;
  grade: number;
  sort_order: number;
  module_id: string | null;
  created_at: string | Date;
}

interface ExistingCourseRow {
  id: string;
  slug: string;
  title: string;
  description: string;
  grade_range: string;
  status: string;
  owner_id: string | null;
  created_at: string | Date;
}

interface ExistingModuleRow {
  id: string;
  course_id: string;
  title: string;
  topic: string;
  sort_order: number;
}

interface PlannedModule {
  id: string;
  courseId: string;
  subject: string;
  title: string;
  topic: string;
  sortOrder: number;
  noteIds: string[];
  action: 'created' | 'updated' | 'unchanged';
  plannedLessonsLinked: number;
  plannedLessonsAlreadyLinked: number;
  plannedLessonsPreserved: number;
}

interface PlannedCourse {
  grade: number;
  id: string;
  slug: string;
  title: string;
  description: string;
  gradeRange: string;
  status: 'active';
  ownerId: string | null;
  createdAt: string;
  subjects: string[];
  lessonCount: number;
  action: 'created' | 'updated' | 'unchanged';
  modules: PlannedModule[];
}

function sanitizeEditorialText(raw: string): string {
  return raw.replace(EMOJI_RE, '').replace(/!/g, '').replace(/\s+/g, ' ').trim();
}

export function pluralizeLessons(count: number): string {
  const abs = Math.abs(Math.trunc(count));
  const mod100 = abs % 100;
  const mod10 = abs % 10;
  if (mod100 >= 11 && mod100 <= 14) return `${abs} уроков`;
  if (mod10 === 1) return `${abs} урок`;
  if (mod10 >= 2 && mod10 <= 4) return `${abs} урока`;
  return `${abs} уроков`;
}

/**
 * Parses a grade specification such as `"5-11"`, `"7,8"`, or `"5-6,10-11"` into valid grades (5..11).
 */
export function parseGradesSpec(spec: string): Set<number> {
  const trimmed = spec.trim();
  if (!trimmed) {
    throw new Error('Флаг --grades не может быть пустым. Пример: 5-11 или 7,8.');
  }

  const out = new Set<number>();
  for (const partRaw of trimmed.split(',')) {
    const part = partRaw.trim();
    if (!part) continue;

    const rangeMatch = /^(\d+)\s*[-–]\s*(\d+)$/.exec(part);
    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      if (
        !Number.isInteger(start) ||
        !Number.isInteger(end) ||
        start < MIN_GRADE ||
        end > MAX_GRADE ||
        start > end
      ) {
        throw new Error(
          `Некорректный диапазон классов в --grades: «${part}». Допустимы целые классы от ${MIN_GRADE} до ${MAX_GRADE}.`,
        );
      }
      for (let g = start; g <= end; g += 1) {
        out.add(g);
      }
      continue;
    }

    if (/^\d+$/.test(part)) {
      const g = Number(part);
      if (!Number.isInteger(g) || g < MIN_GRADE || g > MAX_GRADE) {
        throw new Error(
          `Некорректный класс в --grades: «${part}». Допустимы целые классы от ${MIN_GRADE} до ${MAX_GRADE}.`,
        );
      }
      out.add(g);
      continue;
    }

    throw new Error(
      `Некорректный формат --grades: «${spec}». Используйте диапазон или список, например 5-11 или 7,8.`,
    );
  }

  if (out.size === 0) {
    throw new Error(`Не удалось разобрать ни одного класса из --grades: «${spec}».`);
  }

  return out;
}

function resolveGradesFilter(grades: SeedGradeCoursesOptions['grades']): Set<number> | null {
  if (!grades) return null;
  if (typeof grades === 'string') {
    return parseGradesSpec(grades);
  }
  const out = new Set<number>();
  for (const g of grades) {
    if (!Number.isInteger(g) || g < MIN_GRADE || g > MAX_GRADE) {
      throw new Error(
        `Некорректный класс в фильтре grades: ${String(g)}. Допустимы целые классы ${MIN_GRADE}–${MAX_GRADE}.`,
      );
    }
    out.add(g);
  }
  return out.size > 0 ? out : null;
}

export function buildCourseId(grade: number): string {
  return `course-grade-${grade}`;
}

export function buildCourseSlug(grade: number): string {
  return `matematika-${grade}`;
}

export function buildCourseTitle(grade: number): string {
  return `Математика · ${grade} класс`;
}

function formatSubjectForDescription(subject: string): string {
  const clean = sanitizeEditorialText(subject);
  if (!clean) return '';
  return clean[0].toLowerCase() + clean.slice(1);
}

export function buildCourseDescription(
  grade: number,
  subjects: readonly string[],
  lessonCount: number,
): string {
  const formattedSubjects = subjects.map(formatSubjectForDescription).filter(Boolean);
  const lessonsLabel = pluralizeLessons(lessonCount);
  const text =
    formattedSubjects.length > 0
      ? `Полный курс ${grade} класса: ${formattedSubjects.join(', ')} (${lessonsLabel}).`
      : `Полный курс ${grade} класса (${lessonsLabel}).`;
  return sanitizeEditorialText(text).slice(0, 2000);
}

export function shortenSubject(subject: string): string {
  const clean = sanitizeEditorialText(subject);
  if (!clean) return '';
  return SHORT_SUBJECT_MAP[clean] ?? clean;
}

export function buildModuleTitle(grade: number, subject: string, topic: string): string {
  const cleanTopic = sanitizeEditorialText(topic) || 'Общие темы';
  const shortSubject = shortenSubject(subject);

  if (!shortSubject || (grade <= 6 && shortSubject === 'Математика')) {
    return cleanTopic.slice(0, 160);
  }

  if (shortSubject === 'ОГЭ' && OGE_WORD_RE.test(cleanTopic)) {
    return cleanTopic.slice(0, 160);
  }
  if (shortSubject === 'ЕГЭ' && EGE_WORD_RE.test(cleanTopic)) {
    return cleanTopic.slice(0, 160);
  }
  if (cleanTopic.toLowerCase().startsWith(`${shortSubject.toLowerCase()} ·`)) {
    return cleanTopic.slice(0, 160);
  }

  return `${shortSubject} · ${cleanTopic}`.slice(0, 160);
}

function transliterateSlug(text: string): string {
  let out = '';
  for (const ch of text.toLowerCase()) {
    if (ch in CYRILLIC_TO_LATIN) {
      out += CYRILLIC_TO_LATIN[ch];
    } else if (/[a-z0-9]/.test(ch)) {
      out += ch;
    } else {
      out += '-';
    }
  }
  return out.replace(/-+/g, '-').replace(/^-+|-+$/g, '');
}

/**
 * Produces a deterministic, collision-free ASCII module ID <= 80 chars for a `(grade, subject, topic)` tuple.
 */
export function buildModuleId(grade: number, subject: string, topic: string): string {
  const prefix = `mod-g${grade}-`;
  const hash = createHash('sha256')
    .update(`${grade}\u0000${subject.trim()}\u0000${topic.trim()}`)
    .digest('hex')
    .slice(0, 6);
  const maxSlugLen = 80 - prefix.length - 1 - hash.length;
  const rawSlug = transliterateSlug(topic) || transliterateSlug(subject) || 'topic';
  const trimmedSlug = rawSlug.slice(0, maxSlugLen).replace(/-+$/g, '') || 'topic';
  return `${prefix}${trimmedSlug}-${hash}`;
}

function isMissingRelationError(err: unknown): boolean {
  const code = (err as { code?: string })?.code;
  if (code === '42P01') return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /relation\s+"?[^"]+"?\s+does not exist/i.test(msg);
}

async function resolveDefaultOwnerId(
  sql: SqlClient,
  allowMissingTable: boolean,
): Promise<string | null> {
  try {
    const rows = await sql<{ id: string }>`
      SELECT id
      FROM users
      WHERE role IN ('admin', 'teacher')
      ORDER BY active DESC, CASE WHEN role = 'admin' THEN 0 ELSE 1 END ASC, created_at ASC, id ASC
      LIMIT 1
    `;
    return rows[0]?.id ?? null;
  } catch (err) {
    if (allowMissingTable && isMissingRelationError(err)) {
      return null;
    }
    throw err;
  }
}

async function readGradedNotes(
  sql: SqlClient,
  allowMissingTable: boolean,
): Promise<GradedNoteRow[]> {
  try {
    return await sql<GradedNoteRow>`
      SELECT id, title, topic, subject, grade, sort_order, module_id, created_at
      FROM notes
      WHERE grade BETWEEN 5 AND 11
      ORDER BY grade ASC, sort_order ASC, created_at ASC, id ASC
    `;
  } catch (err) {
    if (allowMissingTable && isMissingRelationError(err)) {
      return [];
    }
    throw err;
  }
}

async function readExistingCourses(
  sql: SqlClient,
  allowMissingTable: boolean,
): Promise<Map<string, ExistingCourseRow>> {
  try {
    const rows = await sql<ExistingCourseRow>`
      SELECT id, slug, title, description, grade_range, status, owner_id, created_at
      FROM courses
    `;
    return new Map(rows.map((row) => [row.id, row]));
  } catch (err) {
    if (allowMissingTable && isMissingRelationError(err)) {
      return new Map();
    }
    throw err;
  }
}

async function readExistingModules(
  sql: SqlClient,
  allowMissingTable: boolean,
): Promise<Map<string, ExistingModuleRow>> {
  try {
    const rows = await sql<ExistingModuleRow>`
      SELECT id, course_id, title, topic, sort_order
      FROM modules
    `;
    return new Map(rows.map((row) => [row.id, row]));
  } catch (err) {
    if (allowMissingTable && isMissingRelationError(err)) {
      return new Map();
    }
    throw err;
  }
}

function computeAnchorTimeMs(
  existingCourses: ReadonlyMap<string, ExistingCourseRow>,
  baseTime?: Date | number,
): number {
  if (baseTime !== undefined) {
    const ms = baseTime instanceof Date ? baseTime.getTime() : Number(baseTime);
    if (Number.isFinite(ms)) return ms;
  }

  let anchored: number | null = null;
  for (let grade = MIN_GRADE; grade <= MAX_GRADE; grade += 1) {
    const row = existingCourses.get(buildCourseId(grade));
    if (!row?.created_at) continue;
    const ms =
      row.created_at instanceof Date ? row.created_at.getTime() : Date.parse(String(row.created_at));
    if (!Number.isFinite(ms)) continue;
    const impliedBase = ms + (grade - MIN_GRADE) * 1000;
    if (anchored === null || impliedBase < anchored) {
      anchored = impliedBase;
    }
  }

  return anchored ?? Date.now();
}

/**
 * Idempotently seeds grade 5–11 courses and `(subject, topic)` modules from graded `notes`
 * and links lessons to their corresponding modules. Compatible with PostgreSQL 16 and PGlite.
 */
export async function seedGradeCourses(
  sql: SqlClient,
  options: SeedGradeCoursesOptions = {},
): Promise<SeedGradeCoursesResult> {
  const startedAt = Date.now();
  const dryRun = Boolean(options.dryRun);
  const relink = Boolean(options.relink);
  const gradesSet = resolveGradesFilter(options.grades);
  const gradesFilter = gradesSet ? [...gradesSet].sort((a, b) => a - b) : null;

  if (!dryRun) {
    await runMigrations(sql);
  }

  let resolvedOwnerId: string | null = null;
  let ownerResolvedAutomatically = false;
  if (options.ownerId === null) {
    resolvedOwnerId = null;
  } else if (typeof options.ownerId === 'string' && options.ownerId.trim()) {
    resolvedOwnerId = options.ownerId.trim();
  } else {
    resolvedOwnerId = await resolveDefaultOwnerId(sql, dryRun);
    ownerResolvedAutomatically = true;
  }

  const [allGradedNotes, existingCourses, existingModules] = await Promise.all([
    readGradedNotes(sql, dryRun),
    readExistingCourses(sql, dryRun),
    readExistingModules(sql, dryRun),
  ]);

  const notesByGrade = new Map<number, GradedNoteRow[]>();
  for (const row of allGradedNotes) {
    const grade = Number(row.grade);
    if (!Number.isInteger(grade) || grade < MIN_GRADE || grade > MAX_GRADE) continue;
    if (gradesSet && !gradesSet.has(grade)) continue;
    const list = notesByGrade.get(grade) ?? [];
    list.push(row);
    notesByGrade.set(grade, list);
  }

  const anchorMs = computeAnchorTimeMs(existingCourses, options.baseTime);
  const sortedGrades = [...notesByGrade.keys()].sort((a, b) => a - b);
  const plannedCourses: PlannedCourse[] = [];

  for (const grade of sortedGrades) {
    const gradeNotes = notesByGrade.get(grade) ?? [];
    if (gradeNotes.length === 0) continue;

    const courseId = buildCourseId(grade);
    const slug = buildCourseSlug(grade);
    const title = buildCourseTitle(grade);
    const gradeRange = `${grade} класс`;
    const createdAt = new Date(anchorMs - (grade - MIN_GRADE) * 1000).toISOString();

    const subjectsOrdered: string[] = [];
    const seenSubjects = new Set<string>();
    const groupMap = new Map<
      string,
      {
        subject: string;
        topic: string;
        minOrder: number;
        notes: GradedNoteRow[];
      }
    >();

    for (const note of gradeNotes) {
      const subject = sanitizeEditorialText(note.subject || '') || (grade <= 6 ? 'Математика' : '');
      const topic = sanitizeEditorialText(note.topic || '') || 'Общие темы';
      const sortOrder = Number.isFinite(Number(note.sort_order))
        ? Math.trunc(Number(note.sort_order))
        : 1000;

      if (subject && !seenSubjects.has(subject)) {
        seenSubjects.add(subject);
        subjectsOrdered.push(subject);
      }

      const key = `${subject}\u0000${topic}`;
      const existingGroup = groupMap.get(key);
      if (existingGroup) {
        existingGroup.notes.push(note);
        if (sortOrder < existingGroup.minOrder) {
          existingGroup.minOrder = sortOrder;
        }
      } else {
        groupMap.set(key, {
          subject,
          topic,
          minOrder: sortOrder,
          notes: [note],
        });
      }
    }

    const description = buildCourseDescription(grade, subjectsOrdered, gradeNotes.length);
    const existingCourse = existingCourses.get(courseId);
    let courseAction: 'created' | 'updated' | 'unchanged' = 'created';
    if (existingCourse) {
      const nextOwnerId = existingCourse.owner_id ?? resolvedOwnerId;
      const changed =
        existingCourse.title !== title ||
        (existingCourse.description ?? '') !== description ||
        (existingCourse.grade_range ?? '') !== gradeRange ||
        existingCourse.status !== 'active' ||
        (existingCourse.owner_id ?? null) !== nextOwnerId;
      courseAction = changed ? 'updated' : 'unchanged';
    }

    const sortedGroups = [...groupMap.values()].sort((a, b) => {
      if (a.minOrder !== b.minOrder) return a.minOrder - b.minOrder;
      const subjCmp = a.subject.localeCompare(b.subject, 'ru');
      if (subjCmp !== 0) return subjCmp;
      return a.topic.localeCompare(b.topic, 'ru');
    });

    const plannedModules: PlannedModule[] = sortedGroups.map((group) => {
      const modId = buildModuleId(grade, group.subject, group.topic);
      const modTitle = buildModuleTitle(grade, group.subject, group.topic);
      const canonicalTopic = group.topic.slice(0, 60);
      const existingMod = existingModules.get(modId);

      let modAction: 'created' | 'updated' | 'unchanged' = 'created';
      if (existingMod) {
        const changed =
          existingMod.title !== modTitle ||
          (existingMod.topic ?? '') !== canonicalTopic ||
          Number(existingMod.sort_order) !== group.minOrder;
        modAction = changed ? 'updated' : 'unchanged';
      }

      let plannedLinked = 0;
      let plannedAlready = 0;
      let plannedPreserved = 0;
      for (const note of group.notes) {
        if (note.module_id === modId) {
          plannedAlready += 1;
        } else if (note.module_id === null || note.module_id === '') {
          plannedLinked += 1;
        } else if (relink) {
          plannedLinked += 1;
        } else {
          plannedPreserved += 1;
        }
      }

      return {
        id: modId,
        courseId,
        subject: group.subject,
        title: modTitle,
        topic: canonicalTopic,
        sortOrder: group.minOrder,
        noteIds: group.notes.map((n) => n.id),
        action: modAction,
        plannedLessonsLinked: plannedLinked,
        plannedLessonsAlreadyLinked: plannedAlready,
        plannedLessonsPreserved: plannedPreserved,
      };
    });

    plannedCourses.push({
      grade,
      id: courseId,
      slug,
      title,
      description,
      gradeRange,
      status: 'active',
      ownerId: resolvedOwnerId,
      createdAt,
      subjects: subjectsOrdered,
      lessonCount: gradeNotes.length,
      action: courseAction,
      modules: plannedModules,
    });
  }

  let coursesCreated = 0;
  let coursesUpdated = 0;
  let coursesUnchanged = 0;
  let modulesCreated = 0;
  let modulesUpdated = 0;
  let modulesUnchanged = 0;
  let lessonsTotal = 0;
  let lessonsLinked = 0;
  let lessonsAlreadyLinked = 0;
  let lessonsPreserved = 0;
  const gradeSummaries: GradeSeedSummary[] = [];

  if (dryRun) {
    for (const course of plannedCourses) {
      if (course.action === 'created') coursesCreated += 1;
      else if (course.action === 'updated') coursesUpdated += 1;
      else coursesUnchanged += 1;

      let gModCreated = 0;
      let gModUpdated = 0;
      let gModUnchanged = 0;
      let gLinked = 0;
      let gAlready = 0;
      let gPreserved = 0;

      for (const mod of course.modules) {
        if (mod.action === 'created') gModCreated += 1;
        else if (mod.action === 'updated') gModUpdated += 1;
        else gModUnchanged += 1;
        gLinked += mod.plannedLessonsLinked;
        gAlready += mod.plannedLessonsAlreadyLinked;
        gPreserved += mod.plannedLessonsPreserved;
      }

      modulesCreated += gModCreated;
      modulesUpdated += gModUpdated;
      modulesUnchanged += gModUnchanged;
      lessonsTotal += course.lessonCount;
      lessonsLinked += gLinked;
      lessonsAlreadyLinked += gAlready;
      lessonsPreserved += gPreserved;

      gradeSummaries.push({
        grade: course.grade,
        courseId: course.id,
        slug: course.slug,
        title: course.title,
        description: course.description,
        courseAction: course.action,
        subjects: course.subjects,
        moduleCount: course.modules.length,
        modulesCreated: gModCreated,
        modulesUpdated: gModUpdated,
        modulesUnchanged: gModUnchanged,
        lessonCount: course.lessonCount,
        lessonsLinked: gLinked,
        lessonsAlreadyLinked: gAlready,
        lessonsPreserved: gPreserved,
      });
    }

    return {
      dryRun: true,
      relink,
      ownerId: resolvedOwnerId,
      ownerResolvedAutomatically,
      gradesFilter,
      coursesCreated,
      coursesUpdated,
      coursesUnchanged,
      modulesCreated,
      modulesUpdated,
      modulesUnchanged,
      lessonsTotal,
      lessonsLinked,
      lessonsAlreadyLinked,
      lessonsPreserved,
      grades: gradeSummaries,
      elapsedMs: Date.now() - startedAt,
    };
  }

  const executeWrites = async (txSql: SqlClient): Promise<void> => {
    for (const course of plannedCourses) {
      const courseRows = await txSql<{ id: string }>`
        INSERT INTO courses (id, slug, title, description, grade_range, status, owner_id, created_at)
        VALUES (
          ${course.id},
          ${course.slug},
          ${course.title},
          ${course.description},
          ${course.gradeRange},
          ${course.status},
          ${course.ownerId},
          ${course.createdAt}::timestamptz
        )
        ON CONFLICT (id) DO UPDATE SET
          title = EXCLUDED.title,
          description = EXCLUDED.description,
          grade_range = EXCLUDED.grade_range,
          status = EXCLUDED.status,
          owner_id = COALESCE(courses.owner_id, EXCLUDED.owner_id)
        WHERE
          courses.title IS DISTINCT FROM EXCLUDED.title
          OR courses.description IS DISTINCT FROM EXCLUDED.description
          OR courses.grade_range IS DISTINCT FROM EXCLUDED.grade_range
          OR courses.status IS DISTINCT FROM EXCLUDED.status
          OR courses.owner_id IS DISTINCT FROM COALESCE(courses.owner_id, EXCLUDED.owner_id)
        RETURNING id
      `;

      const effectiveCourseAction: 'created' | 'updated' | 'unchanged' =
        courseRows.length === 0
          ? 'unchanged'
          : course.action === 'created'
            ? 'created'
            : 'updated';

      if (effectiveCourseAction === 'created') coursesCreated += 1;
      else if (effectiveCourseAction === 'updated') coursesUpdated += 1;
      else coursesUnchanged += 1;

      let gModCreated = 0;
      let gModUpdated = 0;
      let gModUnchanged = 0;
      let gLinked = 0;
      let gAlready = 0;
      let gPreserved = 0;

      for (const mod of course.modules) {
        const modRows = await txSql<{ id: string }>`
          INSERT INTO modules (id, course_id, title, topic, sort_order)
          VALUES (
            ${mod.id},
            ${mod.courseId},
            ${mod.title},
            ${mod.topic},
            ${mod.sortOrder}
          )
          ON CONFLICT (id) DO UPDATE SET
            title = EXCLUDED.title,
            topic = EXCLUDED.topic,
            sort_order = EXCLUDED.sort_order
          WHERE
            modules.title IS DISTINCT FROM EXCLUDED.title
            OR modules.topic IS DISTINCT FROM EXCLUDED.topic
            OR modules.sort_order IS DISTINCT FROM EXCLUDED.sort_order
          RETURNING id
        `;

        const effectiveModAction: 'created' | 'updated' | 'unchanged' =
          modRows.length === 0
            ? 'unchanged'
            : mod.action === 'created'
              ? 'created'
              : 'updated';

        if (effectiveModAction === 'created') gModCreated += 1;
        else if (effectiveModAction === 'updated') gModUpdated += 1;
        else gModUnchanged += 1;

        if (mod.noteIds.length > 0) {
          const linkedRows = await txSql<{ id: string }>`
            UPDATE notes
            SET module_id = ${mod.id}
            WHERE id = ANY(${mod.noteIds}::text[])
              AND ((${relink}::boolean AND module_id IS DISTINCT FROM ${mod.id}) OR module_id IS NULL)
            RETURNING id
          `;
          gLinked += linkedRows.length;
        }
        gAlready += mod.plannedLessonsAlreadyLinked;
        gPreserved += mod.plannedLessonsPreserved;
      }

      modulesCreated += gModCreated;
      modulesUpdated += gModUpdated;
      modulesUnchanged += gModUnchanged;
      lessonsTotal += course.lessonCount;
      lessonsLinked += gLinked;
      lessonsAlreadyLinked += gAlready;
      lessonsPreserved += gPreserved;

      gradeSummaries.push({
        grade: course.grade,
        courseId: course.id,
        slug: course.slug,
        title: course.title,
        description: course.description,
        courseAction: effectiveCourseAction,
        subjects: course.subjects,
        moduleCount: course.modules.length,
        modulesCreated: gModCreated,
        modulesUpdated: gModUpdated,
        modulesUnchanged: gModUnchanged,
        lessonCount: course.lessonCount,
        lessonsLinked: gLinked,
        lessonsAlreadyLinked: gAlready,
        lessonsPreserved: gPreserved,
      });
    }
  };

  if (typeof sql.transaction === 'function') {
    await sql.transaction(executeWrites);
  } else {
    await executeWrites(sql);
  }

  return {
    dryRun: false,
    relink,
    ownerId: resolvedOwnerId,
    ownerResolvedAutomatically,
    gradesFilter,
    coursesCreated,
    coursesUpdated,
    coursesUnchanged,
    modulesCreated,
    modulesUpdated,
    modulesUnchanged,
    lessonsTotal,
    lessonsLinked,
    lessonsAlreadyLinked,
    lessonsPreserved,
    grades: gradeSummaries,
    elapsedMs: Date.now() - startedAt,
  };
}

interface ParsedSeedArgs {
  flags: Record<string, string | boolean>;
  positional: string[];
}

export function parseSeedCoursesArgs(argv: string[]): ParsedSeedArgs {
  const flags: Record<string, string | boolean> = {};
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      flags.help = true;
      continue;
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq !== -1) {
        const key = arg.slice(2, eq);
        const value = arg.slice(eq + 1);
        if (!VALUE_FLAGS.has(key) && !BOOLEAN_FLAGS.has(key)) {
          throw new Error(`Неизвестный флаг: --${key}. Используйте --help для справки.`);
        }
        if (BOOLEAN_FLAGS.has(key)) {
          throw new Error(`Флаг --${key} не принимает значение.`);
        }
        flags[key] = value;
        continue;
      }

      const key = arg.slice(2);
      if (BOOLEAN_FLAGS.has(key)) {
        flags[key] = true;
        continue;
      }
      if (VALUE_FLAGS.has(key)) {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--')) {
          throw new Error(`Для флага --${key} требуется значение.`);
        }
        flags[key] = next;
        i += 1;
        continue;
      }
      throw new Error(`Неизвестный флаг: --${key}. Используйте --help для справки.`);
    }
    positional.push(arg);
  }

  return { flags, positional };
}

function getStringFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const value = flags[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function printSeedCoursesHelp(): void {
  console.log(`Сидирование школьных курсов и модулей (5–11 классы) из таблицы notes

Использование:
  bun scripts/seed-courses.ts [опции]
  bun run courses:seed -- [опции]

Опции:
  --dry-run            Показать план без записи в БД
  --owner-id <userId>  Назначить владельца курсов (по умолчанию первый admin, затем teacher или null)
  --relink             Перепривязать все уроки 5–11 классов (по умолчанию только с module_id IS NULL)
  --grades <spec>      Ограничить классы, например 5-11 или 7,8
  --pglite <dir>       Локальный каталог PGlite (например .dev/pgdata) вместо PostgreSQL
  --db <url>           Переопределить DATABASE_URL
  --env-file <file>    Дополнительный .env-файл для чтения DATABASE_URL
  -h, --help           Показать эту справку`);
}

async function openPgliteClient(dirPath: string): Promise<ManagedSqlClient> {
  const resolved = path.resolve(dirPath);
  mkdirSync(resolved, { recursive: true });
  const mod = (await import('@electric-sql/pglite')) as {
    PGlite: new (dataDir: string) => PgliteLike & { waitReady: Promise<void> };
  };
  const db = new mod.PGlite(resolved);
  await db.waitReady;
  return createPgliteSql(db);
}

function formatCourseActionRu(action: 'created' | 'updated' | 'unchanged', dryRun: boolean): string {
  if (action === 'created') return dryRun ? 'к созданию' : 'создан';
  if (action === 'updated') return dryRun ? 'к обновлению' : 'обновлён';
  return 'без изменений';
}

export function formatSeedSummary(result: SeedGradeCoursesResult): string {
  const lines: string[] = [];
  const header = result.dryRun
    ? '[dry-run] План сидирования курсов (5–11 классы)'
    : 'Сидирование курсов завершено';

  if (result.grades.length === 0) {
    lines.push(
      `${header}: уроки для выбранных классов не найдены, изменений нет (время: ${result.elapsedMs} мс).`,
    );
    return lines.join('\n');
  }

  lines.push(`${header}:`);
  const ownerLabel = result.ownerId
    ? `${result.ownerId}${result.ownerResolvedAutomatically ? ' (автовыбор)' : ''}`
    : 'не задан (null)';
  lines.push(`  Владелец курсов: ${ownerLabel}`);
  if (result.gradesFilter) {
    lines.push(`  Фильтр классов: ${result.gradesFilter.join(', ')}`);
  }

  if (result.dryRun) {
    lines.push(
      `  Курсы: к созданию=${result.coursesCreated}, к обновлению=${result.coursesUpdated}, без изменений=${result.coursesUnchanged}`,
    );
    lines.push(
      `  Модули: к созданию=${result.modulesCreated}, к обновлению=${result.modulesUpdated}, без изменений=${result.modulesUnchanged}`,
    );
    lines.push(
      `  Уроки: всего=${result.lessonsTotal}, к привязке=${result.lessonsLinked}, уже привязано=${result.lessonsAlreadyLinked}, сохранено ручных=${result.lessonsPreserved} (relink=${result.relink ? 'да' : 'нет'})`,
    );
  } else {
    lines.push(
      `  Курсы: создано=${result.coursesCreated}, обновлено=${result.coursesUpdated}, без изменений=${result.coursesUnchanged}`,
    );
    lines.push(
      `  Модули: создано=${result.modulesCreated}, обновлено=${result.modulesUpdated}, без изменений=${result.modulesUnchanged}`,
    );
    lines.push(
      `  Уроки: всего=${result.lessonsTotal}, привязано=${result.lessonsLinked}, уже привязано=${result.lessonsAlreadyLinked}, сохранено ручных=${result.lessonsPreserved} (relink=${result.relink ? 'да' : 'нет'})`,
    );
  }

  lines.push('  По классам:');
  for (const g of result.grades) {
    const courseState = formatCourseActionRu(g.courseAction, result.dryRun);
    const linkLabel = result.dryRun ? `к привязке ${g.lessonsLinked}` : `привязано ${g.lessonsLinked}`;
    lines.push(
      `    ${g.grade} класс (${g.courseId}): ${g.moduleCount} мод., ${pluralizeLessons(g.lessonCount)}, курс ${courseState}, ${linkLabel}`,
    );
  }

  lines.push(`  Время: ${result.elapsedMs} мс.`);
  return lines.join('\n');
}

export async function runSeedCoursesCli(argv: string[] = process.argv.slice(2)): Promise<number> {
  const { flags } = parseSeedCoursesArgs(argv);

  if (flags.help) {
    printSeedCoursesHelp();
    return 0;
  }

  const dryRun = Boolean(flags['dry-run']);
  const relink = Boolean(flags.relink);
  const ownerId = getStringFlag(flags, 'owner-id');
  const grades = getStringFlag(flags, 'grades');
  const pgliteDir = getStringFlag(flags, 'pglite');
  const explicitDbUrl = getStringFlag(flags, 'db');
  const env = loadLessonEnv({ envFile: getStringFlag(flags, 'env-file') });

  // Validate --grades early before opening any DB connection
  if (grades !== undefined) {
    parseGradesSpec(grades);
  }

  let sql: ManagedSqlClient;
  if (pgliteDir) {
    sql = await openPgliteClient(pgliteDir);
  } else {
    const databaseUrl = explicitDbUrl || env.DATABASE_URL?.trim();
    if (!databaseUrl) {
      console.error(
        'DATABASE_URL не задан. Укажите его в окружении/.env.local, передайте --db <url> или используйте --pglite <dir>.',
      );
      return 1;
    }
    const pool = createPool(databaseUrl);
    sql = createSql(pool);
  }

  try {
    const result = await seedGradeCourses(sql, {
      dryRun,
      ownerId,
      relink,
      grades,
    });
    console.log(formatSeedSummary(result));
    return 0;
  } finally {
    await sql.end();
  }
}

if (import.meta.main) {
  runSeedCoursesCli()
    .then((code) => {
      process.exit(code);
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
