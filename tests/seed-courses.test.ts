import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import {
  buildCourseDescription,
  buildCourseId,
  buildModuleId,
  buildModuleTitle,
  parseGradesSpec,
  pluralizeLessons,
  runSeedCoursesCli,
  seedGradeCourses,
} from '../scripts/seed-courses.ts';
import { createApp } from '../server/app-hono.ts';
import { createPgliteSql } from '../server/db.ts';
import type { SqlClient } from '../server/types.ts';
import type { Course, CourseDetail } from '../shared/contracts/courses.ts';
import { createMigratedTestDb } from './helpers/db.ts';
import { createTestContentFixtures } from './helpers/fixtures.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-seed-courses-0123456789';
const TUTOR_SECRET = 'test-tutor-secret-seed-courses-0123456789';
const EMOJI_RE = /[\p{Extended_Pictographic}\u2600-\u27BF\uFE0F\u200D]/u;

const tempDirs: string[] = [];

function makeTempDir(prefix = 'anymath-seed-courses-'): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

interface SampleNoteSpec {
  id: string;
  grade: number | null;
  subject: string;
  topic: string;
  title: string;
  sortOrder: number;
  moduleId?: string | null;
}

const REALISTIC_SAMPLE_NOTES: SampleNoteSpec[] = [
  // Grade 5 — Математика
  {
    id: 'g5-nat-1',
    grade: 5,
    subject: 'Математика',
    topic: 'Натуральные числа и шкалы',
    title: 'Натуральные числа и координатный луч',
    sortOrder: 5001,
  },
  {
    id: 'g5-nat-2',
    grade: 5,
    subject: 'Математика',
    topic: 'Натуральные числа и шкалы',
    title: 'Сравнение натуральных чисел',
    sortOrder: 5002,
  },
  {
    id: 'g5-drobi-1',
    grade: 5,
    subject: 'Математика',
    topic: 'Обыкновенные дроби',
    title: 'Доли и обыкновенные дроби',
    sortOrder: 5020,
  },
  {
    id: 'g5-drobi-2',
    grade: 5,
    subject: 'Математика',
    topic: 'Обыкновенные дроби',
    title: 'Сложение и вычитание дробей с одинаковыми знаменателями',
    sortOrder: 5021,
  },

  // Grade 6 — Математика
  {
    id: 'g6-del-1',
    grade: 6,
    subject: 'Математика',
    topic: 'Делимость, НОД и НОК',
    title: 'Признаки делимости',
    sortOrder: 6001,
  },
  {
    id: 'g6-drobi-1',
    grade: 6,
    subject: 'Математика',
    topic: 'Обыкновенные дроби',
    title: 'Сокращение дробей',
    sortOrder: 6010,
  },
  {
    id: 'g6-rat-1',
    grade: 6,
    subject: 'Математика',
    topic: 'Рациональные числа',
    title: 'Модуль числа',
    sortOrder: 6030,
  },

  // Grade 7 — Алгебра, Геометрия, Вероятность и статистика
  {
    id: 'g7-alg-1',
    grade: 7,
    subject: 'Алгебра',
    topic: 'Выражения и линейные уравнения',
    title: 'Числовые и буквенные выражения',
    sortOrder: 7001,
  },
  {
    id: 'g7-alg-2',
    grade: 7,
    subject: 'Алгебра',
    topic: 'Выражения и линейные уравнения',
    title: 'Линейное уравнение с одной переменной',
    sortOrder: 7002,
  },
  {
    id: 'g7-geom-1',
    grade: 7,
    subject: 'Геометрия',
    topic: 'Треугольники',
    title: 'Первый признак равенства треугольников',
    sortOrder: 7410,
  },
  {
    id: 'g7-geom-2',
    grade: 7,
    subject: 'Геометрия',
    topic: 'Треугольники',
    title: 'Медианы, биссектрисы и высоты',
    sortOrder: 7411,
  },
  {
    id: 'g7-prob-1',
    grade: 7,
    subject: 'Вероятность и статистика',
    topic: 'Таблицы и диаграммы',
    title: 'Таблицы и столбчатые диаграммы',
    sortOrder: 7701,
  },

  // Grade 8 — Алгебра, Геометрия, Вероятность и статистика
  {
    id: 'g8-alg-1',
    grade: 8,
    subject: 'Алгебра',
    topic: 'Квадратные уравнения',
    title: 'Формула корней квадратного уравнения',
    sortOrder: 8020,
  },
  {
    id: 'g8-geom-1',
    grade: 8,
    subject: 'Геометрия',
    topic: 'Четырёхугольники',
    title: 'Параллелограмм и его свойства',
    sortOrder: 8405,
  },
  {
    id: 'g8-prob-1',
    grade: 8,
    subject: 'Вероятность и статистика',
    topic: 'Множества и логика',
    title: 'Операции над множествами',
    sortOrder: 8701,
  },

  // Grade 9 — Алгебра, Геометрия, Вероятность и статистика, Подготовка к ОГЭ
  {
    id: 'g9-alg-1',
    grade: 9,
    subject: 'Алгебра',
    topic: 'Функции и квадратный трёхчлен',
    title: 'Квадратичная функция и её график',
    sortOrder: 9005,
  },
  {
    id: 'g9-geom-1',
    grade: 9,
    subject: 'Геометрия',
    topic: 'Векторы',
    title: 'Понятие вектора и сложение векторов',
    sortOrder: 9401,
  },
  {
    id: 'g9-prob-1',
    grade: 9,
    subject: 'Вероятность и статистика',
    topic: 'Комбинаторика',
    title: 'Перестановки, размещения и сочетания',
    sortOrder: 9701,
  },
  {
    id: 'g9-oge-1',
    grade: 9,
    subject: 'Подготовка к ОГЭ',
    topic: 'Практические задачи ОГЭ (№1–5)',
    title: 'План участка и тарифы',
    sortOrder: 9851,
  },
  {
    id: 'g9-oge-2',
    grade: 9,
    subject: 'Подготовка к ОГЭ',
    topic: 'Алгебра второй части ОГЭ (№20–22)',
    title: 'Уравнения и неравенства повышенной сложности',
    sortOrder: 9860,
  },

  // Grade 10 — Алгебра и начала математического анализа, Геометрия, Вероятность и статистика
  {
    id: 'g10-alg-1',
    grade: 10,
    subject: 'Алгебра и начала математического анализа',
    topic: 'Логарифмы',
    title: 'Определение и свойства логарифмов',
    sortOrder: 10020,
  },
  {
    id: 'g10-alg-2',
    grade: 10,
    subject: 'Алгебра и начала математического анализа',
    topic: 'Логарифмы',
    title: 'Логарифмические уравнения',
    sortOrder: 10021,
  },
  {
    id: 'g10-geom-1',
    grade: 10,
    subject: 'Геометрия',
    topic: 'Введение в стереометрию',
    title: 'Аксиомы стереометрии',
    sortOrder: 10401,
  },
  {
    id: 'g10-prob-1',
    grade: 10,
    subject: 'Вероятность и статистика',
    topic: 'Условная вероятность и формула Байеса',
    title: 'Условная вероятность',
    sortOrder: 10710,
  },

  // Grade 11 — Алгебра и начала математического анализа, Геометрия, Вероятность и статистика, Подготовка к ЕГЭ
  {
    id: 'g11-alg-1',
    grade: 11,
    subject: 'Алгебра и начала математического анализа',
    topic: 'Производная и исследование функций',
    title: 'Геометрический смысл производной',
    sortOrder: 11010,
  },
  {
    id: 'g11-geom-1',
    grade: 11,
    subject: 'Геометрия',
    topic: 'Тела вращения',
    title: 'Цилиндр, конус и шар',
    sortOrder: 11410,
  },
  {
    id: 'g11-prob-1',
    grade: 11,
    subject: 'Вероятность и статистика',
    topic: 'Статистика, корреляция и регрессия',
    title: 'Корреляция и линейная регрессия',
    sortOrder: 11710,
  },
  {
    id: 'g11-ege-1',
    grade: 11,
    subject: 'Подготовка к ЕГЭ',
    topic: 'Прикладные и финансовые задачи',
    title: 'Кредиты и вклады',
    sortOrder: 11851,
  },
  {
    id: 'g11-ege-2',
    grade: 11,
    subject: 'Подготовка к ЕГЭ',
    topic: 'Неравенства и геометрия ЕГЭ',
    title: 'Стереометрия и планиметрия второй части',
    sortOrder: 11860,
  },

  // Ungraded note (must never be touched or included in grade courses)
  {
    id: 'ungraded-misc-1',
    grade: null,
    subject: '',
    topic: 'Справочник',
    title: 'Таблица квадратов',
    sortOrder: 100,
  },
];

async function insertSampleNotes(sql: SqlClient, notes: readonly SampleNoteSpec[]): Promise<void> {
  for (const n of notes) {
    await sql`
      INSERT INTO notes (id, title, topic, summary, content, sort_order, source, content_hash, grade, subject, module_id)
      VALUES (
        ${n.id},
        ${n.title},
        ${n.topic},
        ${`Конспект по теме «${n.topic}».`},
        ${`## ${n.title}\n\nМатериал урока по теме ${n.topic}.`},
        ${n.sortOrder},
        'repo',
        ${`hash-${n.id}`},
        ${n.grade},
        ${n.subject},
        ${n.moduleId ?? null}
      )
    `;
  }
}

async function insertUser(
  sql: SqlClient,
  input: {
    id: string;
    email: string;
    role: 'admin' | 'teacher' | 'student';
    fullName: string;
    createdAt?: string;
  },
): Promise<void> {
  await sql`
    INSERT INTO users (id, email, password_hash, full_name, role, created_at)
    VALUES (
      ${input.id},
      ${input.email},
      'test-hash-not-used',
      ${input.fullName},
      ${input.role},
      ${input.createdAt ?? new Date().toISOString()}::timestamptz
    )
  `;
}

function captureConsoleLogs(): { logs: string[]; restore: () => void } {
  const logs: string[] = [];
  const origLog = console.log;
  const origWarn = console.warn;
  console.log = (...args: unknown[]) => {
    logs.push(args.map((a) => String(a)).join(' '));
  };
  console.warn = (...args: unknown[]) => {
    logs.push(args.map((a) => String(a)).join(' '));
  };
  return {
    logs,
    restore: () => {
      console.log = origLog;
      console.warn = origWarn;
    },
  };
}

describe('seed-courses pure helpers', () => {
  test('parses valid grade specs and rejects invalid ones', () => {
    expect([...parseGradesSpec('5-11')]).toEqual([5, 6, 7, 8, 9, 10, 11]);
    expect([...parseGradesSpec('7,8')]).toEqual([7, 8]);
    expect([...parseGradesSpec('5-6, 10–11')]).toEqual([5, 6, 10, 11]);
    expect(() => parseGradesSpec('')).toThrow();
    expect(() => parseGradesSpec('4-7')).toThrow();
    expect(() => parseGradesSpec('9-12')).toThrow();
    expect(() => parseGradesSpec('9-7')).toThrow();
    expect(() => parseGradesSpec('abc')).toThrow();
  });

  test('builds editorial titles, descriptions, and deterministic collision-free module IDs without emoji or exclamation marks', () => {
    expect(pluralizeLessons(1)).toBe('1 урок');
    expect(pluralizeLessons(2)).toBe('2 урока');
    expect(pluralizeLessons(5)).toBe('5 уроков');
    expect(pluralizeLessons(11)).toBe('11 уроков');
    expect(pluralizeLessons(21)).toBe('21 урок');
    expect(pluralizeLessons(36)).toBe('36 уроков');

    expect(
      buildCourseDescription(
        7,
        ['Алгебра', 'Геометрия', 'Вероятность и статистика'],
        36,
      ),
    ).toBe('Полный курс 7 класса: алгебра, геометрия, вероятность и статистика (36 уроков).');

    expect(
      buildCourseDescription(
        9,
        ['Алгебра', 'Геометрия', 'Вероятность и статистика', 'Подготовка к ОГЭ'],
        41,
      ),
    ).toBe(
      'Полный курс 9 класса: алгебра, геометрия, вероятность и статистика, подготовка к ОГЭ (41 урок).',
    );

    // Grades 5-6 omit Математика prefix
    expect(buildModuleTitle(5, 'Математика', 'Обыкновенные дроби')).toBe('Обыкновенные дроби');
    expect(buildModuleTitle(6, 'Математика', 'Рациональные числа')).toBe('Рациональные числа');

    // Grades 7-11 use concise subject prefixes
    expect(buildModuleTitle(7, 'Алгебра', 'Выражения и линейные уравнения')).toBe(
      'Алгебра · Выражения и линейные уравнения',
    );
    expect(buildModuleTitle(7, 'Геометрия', 'Треугольники')).toBe('Геометрия · Треугольники');
    expect(buildModuleTitle(7, 'Вероятность и статистика', 'Таблицы и диаграммы')).toBe(
      'Вероятность · Таблицы и диаграммы',
    );
    expect(
      buildModuleTitle(10, 'Алгебра и начала математического анализа', 'Логарифмы'),
    ).toBe('Алгебра и анализ · Логарифмы');

    // Avoid duplicate ОГЭ/ЕГЭ prefixes while adding prefix when absent
    expect(buildModuleTitle(9, 'Подготовка к ОГЭ', 'Практические задачи ОГЭ (№1–5)')).toBe(
      'Практические задачи ОГЭ (№1–5)',
    );
    expect(buildModuleTitle(9, 'Подготовка к ОГЭ', 'Текстовые задачи')).toBe(
      'ОГЭ · Текстовые задачи',
    );
    expect(buildModuleTitle(11, 'Подготовка к ЕГЭ', 'Прикладные и финансовые задачи')).toBe(
      'ЕГЭ · Прикладные и финансовые задачи',
    );
    expect(buildModuleTitle(11, 'Подготовка к ЕГЭ', 'Неравенства и геометрия ЕГЭ')).toBe(
      'Неравенства и геометрия ЕГЭ',
    );

    // Sanitizes ! and emoji
    expect(buildModuleTitle(7, 'Алгебра', 'Супер тема! 🎯')).toBe('Алгебра · Супер тема');

    // Deterministic, <= 80 chars, unique per (grade, subject, topic)
    const idAlg = buildModuleId(8, 'Алгебра', 'Окружность');
    const idGeom = buildModuleId(8, 'Геометрия', 'Окружность');
    expect(idAlg).not.toBe(idGeom);
    expect(idAlg).toBe(buildModuleId(8, 'Алгебра', 'Окружность'));
    expect(idAlg.startsWith('mod-g8-')).toBe(true);
    expect(idAlg.length).toBeLessThanOrEqual(80);
    expect(/^[a-z0-9-]+$/.test(idAlg)).toBe(true);

    const longTopicA =
      'Очень длинное название темы по алгебре и началам математического анализа для одиннадцатого класса часть первая';
    const longTopicB =
      'Очень длинное название темы по алгебре и началам математического анализа для одиннадцатого класса часть вторая';
    const longIdA = buildModuleId(11, 'Алгебра и начала математического анализа', longTopicA);
    const longIdB = buildModuleId(11, 'Алгебра и начала математического анализа', longTopicB);
    expect(longIdA.length).toBeLessThanOrEqual(80);
    expect(longIdB.length).toBeLessThanOrEqual(80);
    expect(longIdA).not.toBe(longIdB);
  });
});

describe('seedGradeCourses (PGlite + Courses API)', () => {
  test('seeds 7 grade courses in 5->11 API order, attaches all lessons, binds admin owner, is idempotent, and supports --dry-run with zero DB writes', async () => {
    const { db, sql } = await createMigratedTestDb();
    const uploadDir = makeTempDir('anymath-seed-uploads-');
    const fixtures = createTestContentFixtures('anymath-seed-fixtures-');

    try {
      const app = createApp({
        sql,
        adminSecret: ADMIN_SECRET,
        tutorSecret: TUTOR_SECRET,
        uploadDir,
        notesDir: fixtures.notesDir,
        initialHomeworkPath: fixtures.initialHomeworkPath,
        starterBankPath: fixtures.starterBankPath,
        textbooksPath: fixtures.textbooksPath,
        isDev: false,
      });

      const req = async <T = Record<string, unknown>>(
        method: string,
        urlPath: string,
        opts: { body?: unknown; cookie?: string } = {},
      ) => {
        const headers = new Headers();
        if (opts.body !== undefined) headers.set('Content-Type', 'application/json');
        if (opts.cookie) headers.set('Cookie', opts.cookie);
        const res = await app.fetch(
          new Request(`http://localhost${urlPath}`, {
            method,
            headers,
            body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
          }),
        );
        const setCookie = res.headers.get('set-cookie') || '';
        const cookieMatch = /(math_session=[^;]+)/.exec(setCookie);
        const json = (await res.json().catch(() => null)) as T;
        return { status: res.status, json, cookie: cookieMatch ? cookieMatch[1] : opts.cookie || '' };
      };

      // First registered user becomes admin
      const adminReg = await req<{ user: { id: string } }>('POST', '/api/auth/register', {
        body: { email: 'admin@seed-test.local', password: 'password123', fullName: 'Админ Курсов' },
      });
      expect(adminReg.status).toBe(201);
      const adminId = String(adminReg.json.user.id);
      const adminCookie = adminReg.cookie;

      // Also create a teacher user to verify admin takes priority over teacher
      await insertUser(sql, {
        id: 'teacher-after-admin',
        email: 'teacher@seed-test.local',
        role: 'teacher',
        fullName: 'Учитель Математики',
        createdAt: '2025-01-01T00:00:00.000Z',
      });

      // Pre-existing manual course + module (must remain untouched)
      await sql`
        INSERT INTO courses (id, slug, title, description, grade_range, status, owner_id, created_at)
        VALUES (
          'manual-course-olymp',
          'olymp-custom',
          'Олимпиадный кружок',
          'Ручной курс преподавателя.',
          '7–9 класс',
          'active',
          'teacher-after-admin',
          '2024-01-01T00:00:00.000Z'::timestamptz
        )
      `;
      await sql`
        INSERT INTO modules (id, course_id, title, topic, sort_order)
        VALUES ('manual-mod-olymp', 'manual-course-olymp', 'Инварианты', 'Инварианты', 10)
      `;

      // Seed realistic graded notes across 5..11 + 1 ungraded note
      await insertSampleNotes(sql, REALISTIC_SAMPLE_NOTES);

      const gradedNotesCount = REALISTIC_SAMPLE_NOTES.filter((n) => n.grade !== null).length;
      const expectedModuleCount = 24; // 2 + 3 + 3 + 3 + 5 + 3 + 5 unique (grade, subject, topic) groups

      // 1. Verify --dry-run executes ZERO write queries and makes zero DB mutations
      const readOnlySpySql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
        const text = strings.join(' ').trim();
        if (!/^\s*SELECT\b/i.test(text)) {
          throw new Error(`Unexpected write SQL during dry-run: ${text}`);
        }
        return sql(strings, ...values);
      }) as SqlClient;
      readOnlySpySql.query = (text: string, values?: unknown[]) => {
        if (!/^\s*SELECT\b/i.test(text)) {
          throw new Error(`Unexpected write query during dry-run: ${text}`);
        }
        return sql.query(text, values);
      };

      const dryResult = await seedGradeCourses(readOnlySpySql, { dryRun: true });
      expect(dryResult.dryRun).toBe(true);
      expect(dryResult.ownerId).toBe(adminId);
      expect(dryResult.ownerResolvedAutomatically).toBe(true);
      expect(dryResult.coursesCreated).toBe(7);
      expect(dryResult.coursesUpdated).toBe(0);
      expect(dryResult.modulesCreated).toBe(expectedModuleCount);
      expect(dryResult.lessonsTotal).toBe(gradedNotesCount);
      expect(dryResult.lessonsLinked).toBe(gradedNotesCount);
      expect(dryResult.grades.map((g) => g.grade)).toEqual([5, 6, 7, 8, 9, 10, 11]);

      // Confirm DB is completely untouched after dry-run
      const coursesAfterDry = await sql<{ id: string }>`SELECT id FROM courses`;
      expect(coursesAfterDry.map((c) => c.id)).toEqual(['manual-course-olymp']);
      const linkedAfterDry = await sql<{ id: string }>`
        SELECT id FROM notes WHERE grade BETWEEN 5 AND 11 AND module_id IS NOT NULL
      `;
      expect(linkedAfterDry).toHaveLength(0);

      // 2. Live seed run
      const firstRun = await seedGradeCourses(sql);
      expect(firstRun.dryRun).toBe(false);
      expect(firstRun.ownerId).toBe(adminId);
      expect(firstRun.ownerResolvedAutomatically).toBe(true);
      expect(firstRun.coursesCreated).toBe(7);
      expect(firstRun.coursesUpdated).toBe(0);
      expect(firstRun.coursesUnchanged).toBe(0);
      expect(firstRun.modulesCreated).toBe(expectedModuleCount);
      expect(firstRun.modulesUpdated).toBe(0);
      expect(firstRun.lessonsLinked).toBe(gradedNotesCount);
      expect(firstRun.lessonsPreserved).toBe(0);

      // 3. Verify GET /api/courses returns grade courses in exact 5 -> 11 ascending order
      const listRes = await req<{ courses: Course[] }>('GET', '/api/courses', { cookie: adminCookie });
      expect(listRes.status).toBe(200);
      const returnedCourses = listRes.json.courses;

      // Manual course is preserved; seeded 5..11 courses appear first in exact 5 -> 11 order
      expect(returnedCourses.map((c) => c.id)).toEqual([
        'course-grade-5',
        'course-grade-6',
        'course-grade-7',
        'course-grade-8',
        'course-grade-9',
        'course-grade-10',
        'course-grade-11',
        'manual-course-olymp',
      ]);

      for (let grade = 5; grade <= 11; grade += 1) {
        const course = returnedCourses.find((c) => c.id === buildCourseId(grade));
        expect(course).toBeDefined();
        expect(course!.slug).toBe(`matematika-${grade}`);
        expect(course!.title).toBe(`Математика · ${grade} класс`);
        expect(course!.gradeRange).toBe(`${grade} класс`);
        expect(course!.status).toBe('active');
        expect(course!.ownerId).toBe(adminId);
        expect(course!.description).not.toContain('!');
        expect(EMOJI_RE.test(course!.description)).toBe(false);
        expect(course!.modules.length).toBeGreaterThan(0);

        // 4. Verify GET /api/courses/:id returns modules sorted by sort_order with lessons attached
        const detailRes = await req<{ course: CourseDetail }>('GET', `/api/courses/${course!.id}`, {
          cookie: adminCookie,
        });
        expect(detailRes.status).toBe(200);
        const detail = detailRes.json.course;
        expect(detail.modules.length).toBe(course!.modules.length);

        let prevOrder = -Infinity;
        for (const mod of detail.modules) {
          expect(mod.id.startsWith(`mod-g${grade}-`)).toBe(true);
          expect(mod.id.length).toBeLessThanOrEqual(80);
          expect(mod.title.length).toBeLessThanOrEqual(160);
          expect(mod.topic.length).toBeLessThanOrEqual(60);
          expect(mod.title).not.toContain('!');
          expect(EMOJI_RE.test(mod.title)).toBe(false);
          expect(mod.sortOrder).toBeGreaterThanOrEqual(prevOrder);
          prevOrder = mod.sortOrder;
          expect(mod.notes.length).toBeGreaterThan(0);
        }
      }

      // Spot-check specific module titles across grades
      const g5Detail = (
        await req<{ course: CourseDetail }>('GET', '/api/courses/course-grade-5', {
          cookie: adminCookie,
        })
      ).json.course;
      expect(g5Detail.modules.map((m) => m.title)).toEqual([
        'Натуральные числа и шкалы',
        'Обыкновенные дроби',
      ]);

      const g7Detail = (
        await req<{ course: CourseDetail }>('GET', '/api/courses/course-grade-7', {
          cookie: adminCookie,
        })
      ).json.course;
      expect(g7Detail.modules.map((m) => m.title)).toEqual([
        'Алгебра · Выражения и линейные уравнения',
        'Геометрия · Треугольники',
        'Вероятность · Таблицы и диаграммы',
      ]);

      const g9Detail = (
        await req<{ course: CourseDetail }>('GET', '/api/courses/course-grade-9', {
          cookie: adminCookie,
        })
      ).json.course;
      expect(g9Detail.modules.map((m) => m.title)).toEqual([
        'Алгебра · Функции и квадратный трёхчлен',
        'Геометрия · Векторы',
        'Вероятность · Комбинаторика',
        'Практические задачи ОГЭ (№1–5)',
        'Алгебра второй части ОГЭ (№20–22)',
      ]);

      const g10Detail = (
        await req<{ course: CourseDetail }>('GET', '/api/courses/course-grade-10', {
          cookie: adminCookie,
        })
      ).json.course;
      expect(g10Detail.modules.map((m) => m.title)).toEqual([
        'Алгебра и анализ · Логарифмы',
        'Геометрия · Введение в стереометрию',
        'Вероятность · Условная вероятность и формула Байеса',
      ]);

      const g11Detail = (
        await req<{ course: CourseDetail }>('GET', '/api/courses/course-grade-11', {
          cookie: adminCookie,
        })
      ).json.course;
      expect(g11Detail.modules.map((m) => m.title)).toEqual([
        'Алгебра и анализ · Производная и исследование функций',
        'Геометрия · Тела вращения',
        'Вероятность · Статистика, корреляция и регрессия',
        'ЕГЭ · Прикладные и финансовые задачи',
        'Неравенства и геометрия ЕГЭ',
      ]);

      // Ungraded note remains untouched
      const ungradedRows = await sql<{ module_id: string | null }>`
        SELECT module_id FROM notes WHERE id = 'ungraded-misc-1'
      `;
      expect(ungradedRows[0].module_id).toBeNull();

      // 5. Re-running is 100% idempotent (0 created, 0 updated, 0 duplicates)
      const secondRun = await seedGradeCourses(sql);
      expect(secondRun.coursesCreated).toBe(0);
      expect(secondRun.coursesUpdated).toBe(0);
      expect(secondRun.coursesUnchanged).toBe(7);
      expect(secondRun.modulesCreated).toBe(0);
      expect(secondRun.modulesUpdated).toBe(0);
      expect(secondRun.modulesUnchanged).toBe(expectedModuleCount);
      expect(secondRun.lessonsLinked).toBe(0);
      expect(secondRun.lessonsAlreadyLinked).toBe(gradedNotesCount);

      const totalCoursesAfterRerun = await sql<{ cnt: number }>`
        SELECT COUNT(*)::int AS cnt FROM courses
      `;
      const totalModulesAfterRerun = await sql<{ cnt: number }>`
        SELECT COUNT(*)::int AS cnt FROM modules
      `;
      expect(totalCoursesAfterRerun[0].cnt).toBe(8); // 7 grade courses + 1 manual course
      expect(totalModulesAfterRerun[0].cnt).toBe(expectedModuleCount + 1); // 24 grade modules + 1 manual module
    } finally {
      fixtures.cleanup();
      await db.close();
    }
  });

  test('preserves manual module_id unless --relink is true, preserves existing owner_id, and supports teacher/null owner fallbacks', async () => {
    const { db, sql } = await createMigratedTestDb();
    try {
      // No users at all -> owner_id falls back to null
      await insertSampleNotes(sql, [
        {
          id: 'g7-a1',
          grade: 7,
          subject: 'Алгебра',
          topic: 'Функции и графики',
          title: 'Линейная функция',
          sortOrder: 7010,
        },
        {
          id: 'g7-a2',
          grade: 7,
          subject: 'Алгебра',
          topic: 'Функции и графики',
          title: 'График линейной функции',
          sortOrder: 7011,
        },
      ]);

      const noUserRun = await seedGradeCourses(sql);
      expect(noUserRun.ownerId).toBeNull();
      expect(noUserRun.coursesCreated).toBe(1);

      const courseNoOwner = await sql<{ owner_id: string | null }>`
        SELECT owner_id FROM courses WHERE id = 'course-grade-7'
      `;
      expect(courseNoOwner[0].owner_id).toBeNull();

      // Add a teacher (no admin) -> COALESCE fills previously NULL owner_id with teacher
      await insertUser(sql, {
        id: 'teacher-first',
        email: 'teacher1@test.local',
        role: 'teacher',
        fullName: 'Учитель Первый',
      });
      const teacherRun = await seedGradeCourses(sql);
      expect(teacherRun.ownerId).toBe('teacher-first');
      expect(teacherRun.coursesUpdated).toBe(1);

      const courseTeacherOwner = await sql<{ owner_id: string | null }>`
        SELECT owner_id FROM courses WHERE id = 'course-grade-7'
      `;
      expect(courseTeacherOwner[0].owner_id).toBe('teacher-first');

      // Add an admin later -> existing non-null teacher owner_id MUST be preserved via COALESCE
      await insertUser(sql, {
        id: 'admin-later',
        email: 'admin@test.local',
        role: 'admin',
        fullName: 'Администратор',
      });
      const adminRun = await seedGradeCourses(sql);
      expect(adminRun.ownerId).toBe('admin-later');
      expect(adminRun.coursesUpdated).toBe(0);

      const coursePreservedOwner = await sql<{ owner_id: string | null }>`
        SELECT owner_id FROM courses WHERE id = 'course-grade-7'
      `;
      expect(coursePreservedOwner[0].owner_id).toBe('teacher-first');

      // Create a manual course/module and move g7-a2 into it
      await sql`
        INSERT INTO courses (id, slug, title, description, grade_range, status, owner_id)
        VALUES ('custom-c1', 'custom-c1', 'Индивидуальный курс', '', '7 класс', 'active', 'teacher-first')
      `;
      await sql`
        INSERT INTO modules (id, course_id, title, topic, sort_order)
        VALUES ('custom-m1', 'custom-c1', 'Особый модуль', 'Функции и графики', 1)
      `;
      await sql`UPDATE notes SET module_id = 'custom-m1' WHERE id = 'g7-a2'`;

      // Default relink=false MUST preserve custom-m1
      const preserveRun = await seedGradeCourses(sql, { relink: false });
      expect(preserveRun.lessonsLinked).toBe(0);
      expect(preserveRun.lessonsPreserved).toBe(1);
      const afterPreserve = await sql<{ module_id: string | null }>`
        SELECT module_id FROM notes WHERE id = 'g7-a2'
      `;
      expect(afterPreserve[0].module_id).toBe('custom-m1');

      // relink=true updates g7-a2 to the deterministic grade module
      const expectedModId = buildModuleId(7, 'Алгебра', 'Функции и графики');
      const relinkRun = await seedGradeCourses(sql, { relink: true });
      expect(relinkRun.lessonsLinked).toBe(1);
      expect(relinkRun.lessonsPreserved).toBe(0);
      const afterRelink = await sql<{ module_id: string | null }>`
        SELECT module_id FROM notes WHERE id = 'g7-a2'
      `;
      expect(afterRelink[0].module_id).toBe(expectedModId);

      // Second relink=true run does 0 redundant updates
      const relinkAgain = await seedGradeCourses(sql, { relink: true });
      expect(relinkAgain.lessonsLinked).toBe(0);
    } finally {
      await db.close();
    }
  });

  test('supports --grades incremental seeding with preserved 5->11 order, auto-migrations on fresh DB, and CLI --pglite execution', async () => {
    // 1. Auto-migration on a brand-new unmigrated PGlite database
    const freshDb = new PGlite();
    try {
      await freshDb.waitReady;
      const freshSql = createPgliteSql(freshDb);
      const emptyRes = await seedGradeCourses(freshSql);
      expect(emptyRes.coursesCreated).toBe(0);
      expect(emptyRes.grades).toEqual([]);

      // Verify schema_migrations and courses tables were automatically created
      const tables = await freshSql<{ tablename: string }>`
        SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('courses', 'modules', 'notes')
      `;
      expect(tables).toHaveLength(3);
    } finally {
      await freshDb.close();
    }

    // 2. Incremental --grades seeding preserves exact 5 -> 11 ordering under ORDER BY created_at DESC
    const pgliteDir = makeTempDir('anymath-seed-cli-pgdata-');
    {
      const setupDb = new PGlite(pgliteDir);
      try {
        await setupDb.waitReady;
        const setupSql = createPgliteSql(setupDb);
        await seedGradeCourses(setupSql); // runs migrations
        await insertUser(setupSql, {
          id: 'cli-admin',
          email: 'cli-admin@test.local',
          role: 'admin',
          fullName: 'Админ CLI',
        });
        await insertSampleNotes(setupSql, REALISTIC_SAMPLE_NOTES);
      } finally {
        await setupDb.close();
      }
    }

    // Help flag
    const capHelp = captureConsoleLogs();
    let helpCode = -1;
    try {
      helpCode = await runSeedCoursesCli(['--help']);
    } finally {
      capHelp.restore();
    }
    expect(helpCode).toBe(0);
    expect(capHelp.logs.join('\n')).toContain('--pglite');
    expect(capHelp.logs.join('\n')).not.toContain('!');

    // CLI --dry-run against --pglite with --grades 7,9
    const capDry = captureConsoleLogs();
    let dryCode = -1;
    try {
      dryCode = await runSeedCoursesCli(['--pglite', pgliteDir, '--grades', '7,9', '--dry-run']);
    } finally {
      capDry.restore();
    }
    expect(dryCode).toBe(0);
    const dryOut = capDry.logs.join('\n');
    expect(dryOut).toContain('[dry-run]');
    expect(dryOut).toContain('к созданию=2');
    expect(dryOut).toContain('7 класс');
    expect(dryOut).toContain('9 класс');
    expect(dryOut).not.toContain('!');
    expect(EMOJI_RE.test(dryOut)).toBe(false);

    // Seed grades 8-10 first via CLI
    const capFirst = captureConsoleLogs();
    let firstCode = -1;
    try {
      firstCode = await runSeedCoursesCli(['--pglite', pgliteDir, '--grades', '8-10']);
    } finally {
      capFirst.restore();
    }
    expect(firstCode).toBe(0);
    const firstOut = capFirst.logs.join('\n');
    expect(firstOut).toContain('создано=3');
    expect(firstOut).not.toContain('!');

    // Then seed remaining grades 5-7,11 via CLI
    const capSecond = captureConsoleLogs();
    let secondCode = -1;
    try {
      secondCode = await runSeedCoursesCli(['--pglite', pgliteDir, '--grades', '5-7,11']);
    } finally {
      capSecond.restore();
    }
    expect(secondCode).toBe(0);
    const secondOut = capSecond.logs.join('\n');
    expect(secondOut).toContain('создано=4');
    expect(secondOut).not.toContain('!');

    // Verify DB has all 7 courses ordered 5 -> 11 under ORDER BY created_at DESC
    const verifyDb = new PGlite(pgliteDir);
    try {
      await verifyDb.waitReady;
      const verifySql = createPgliteSql(verifyDb);
      const ordered = await verifySql<{ id: string; owner_id: string | null }>`
        SELECT id, owner_id FROM courses ORDER BY created_at DESC
      `;
      expect(ordered.map((r) => r.id)).toEqual([
        'course-grade-5',
        'course-grade-6',
        'course-grade-7',
        'course-grade-8',
        'course-grade-9',
        'course-grade-10',
        'course-grade-11',
      ]);
      expect(ordered.every((r) => r.owner_id === 'cli-admin')).toBe(true);
    } finally {
      await verifyDb.close();
    }
  });
});
