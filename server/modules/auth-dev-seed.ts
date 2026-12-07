import type { AppLogger, AuthRole, GrammaticalGender, SqlClient } from '../types.ts';
import { hashPassword } from '../shared/password.ts';
import { seedStarterBankIfEmpty } from './bank-seed.ts';

export interface SeedDevPlatformOptions {
  logger?: AppLogger | null;
  starterBankPath?: string;
}

export interface SeedDevPlatformResult {
  seeded: boolean;
  bankSeeded?: boolean;
}

interface BankSeedSummary {
  seeded: boolean;
  inserted: number;
  total: number;
}

interface DemoUserSeed {
  id: string;
  email: string;
  fullName: string;
  role: AuthRole;
  grammaticalGender: GrammaticalGender;
  grade: string;
}

/**
 * Dev-only demo data bootstrap. Runs ONLY when `isDev === true` AND `users` is empty
 * (also idempotently seeds the curated starter question bank whenever empty).
 */
export async function seedDevPlatform(
  sql: SqlClient,
  { logger = null, starterBankPath }: SeedDevPlatformOptions = {},
): Promise<SeedDevPlatformResult> {
  const bankSeed: BankSeedSummary = await seedStarterBankIfEmpty(
    sql,
    starterBankPath !== undefined ? { bankPath: starterBankPath } : {},
  );
  if (bankSeed.seeded && bankSeed.inserted > 0) {
    logger?.info?.('dev_starter_bank_seeded', {
      inserted: bankSeed.inserted,
      total: bankSeed.total,
    });
  }

  const countRows = await sql`SELECT COUNT(*)::int AS cnt FROM users`;
  if (Number(countRows[0]?.cnt || 0) > 0) return { seeded: false, bankSeeded: bankSeed.seeded };

  const demoPasswordHash = await hashPassword('demo1234');

  const demoUsers: DemoUserSeed[] = [
    {
      id: 'dev-admin',
      email: 'admin@math.local',
      fullName: 'Администратор',
      role: 'admin',
      grammaticalGender: 'neutral',
      grade: '',
    },
    {
      id: 'dev-teacher',
      email: 'teacher@math.local',
      fullName: 'Мария Петровна',
      role: 'teacher',
      grammaticalGender: 'female',
      grade: '',
    },
    {
      id: 'dev-student-1',
      email: 'student@math.local',
      fullName: 'Софья Орлова',
      role: 'student',
      grammaticalGender: 'female',
      grade: '6 класс',
    },
    {
      id: 'dev-student-2',
      email: 'student2@math.local',
      fullName: 'Иван Кузнецов',
      role: 'student',
      grammaticalGender: 'male',
      grade: '7 класс',
    },
  ];

  for (const u of demoUsers) {
    await sql`
      INSERT INTO users (id, email, password_hash, full_name, role, grammatical_gender, grade, email_verified_at)
      VALUES (${u.id}, ${u.email}, ${demoPasswordHash}, ${u.fullName}, ${u.role}, ${u.grammaticalGender}, ${u.grade}, now())
      ON CONFLICT (id) DO NOTHING
    `;
  }

  await sql`
    INSERT INTO teacher_students (teacher_id, student_id, notes)
    VALUES ('dev-teacher', 'dev-student-1', 'Основная программа 6–7 класс'),
           ('dev-teacher', 'dev-student-2', 'Подготовка к контрольной')
    ON CONFLICT (teacher_id, student_id) DO NOTHING
  `;

  await sql`
    INSERT INTO courses (id, slug, title, description, grade_range, status, owner_id)
    VALUES (
      'dev-course-1',
      'math-6-7',
      'Математика 6–7 класс',
      'Дроби, проценты, пропорции, линейные уравнения и основы алгебры.',
      '6–7',
      'active',
      'dev-teacher'
    )
    ON CONFLICT (id) DO NOTHING
  `;

  const demoModules = [
    { id: 'dev-mod-1', title: 'Дроби и проценты', topic: 'Дроби', sortOrder: 10 },
    { id: 'dev-mod-2', title: 'Уравнения и пропорции', topic: 'Уравнения', sortOrder: 20 },
    { id: 'dev-mod-3', title: 'Основы алгебры', topic: 'Алгебра', sortOrder: 30 },
  ];
  for (const mod of demoModules) {
    await sql`
      INSERT INTO modules (id, course_id, title, topic, sort_order)
      VALUES (${mod.id}, 'dev-course-1', ${mod.title}, ${mod.topic}, ${mod.sortOrder})
      ON CONFLICT (id) DO NOTHING
    `;
  }

  // Link synced repo notes to modules
  await sql`UPDATE notes SET module_id = 'dev-mod-1' WHERE id IN ('initial-note-01', 'initial-note-03') AND module_id IS NULL`;
  await sql`UPDATE notes SET module_id = 'dev-mod-2' WHERE id = 'initial-note-02' AND module_id IS NULL`;
  await sql`UPDATE notes SET module_id = 'dev-mod-3' WHERE id = 'initial-note-04' AND module_id IS NULL`;

  await sql`
    INSERT INTO enrollments (id, user_id, course_id, teacher_id, status)
    VALUES ('dev-enr-1', 'dev-student-1', 'dev-course-1', 'dev-teacher', 'active'),
           ('dev-enr-2', 'dev-student-2', 'dev-course-1', 'dev-teacher', 'active')
    ON CONFLICT (user_id, course_id) DO NOTHING
  `;

  const openHomework = {
    title: 'Линейные уравнения и подробное решение',
    description: 'Первые два задания проверяются автоматически, третье — развёрнутое решение текстом или фото из тетради.',
    questions: [
      {
        id: 'q1',
        type: 'number',
        topic: 'Уравнения',
        prompt: 'Решите уравнение $4x - 5 = 11$. Впишите значение $x$.',
        answer: 4,
        maxPoints: 1,
      },
      {
        id: 'q2',
        type: 'fraction',
        topic: 'Дроби',
        prompt: 'Вычислите $\\frac{1}{3} + \\frac{1}{6}$ и запишите ответ дробью.',
        answer: '1/2',
        maxPoints: 1,
      },
      {
        id: 'q3',
        type: 'open',
        topic: 'Уравнения',
        prompt: 'Решите уравнение $3(x - 2) + 4 = 2x + 5$ с подробной записью шагов или прикрепите фото решения.',
        answer: '$3x - 6 + 4 = 2x + 5 \\Rightarrow 3x - 2 = 2x + 5 \\Rightarrow x = 7$',
        rubric: '1 балл — раскрытие скобок, 1 балл — приведение подобных и перенос, 1 балл — верный ответ.',
        maxPoints: 3,
      },
    ],
  };

  await sql`
    INSERT INTO homework (id, title, data, module_id, grading_mode, allow_attachments, created_by)
    VALUES ('initial-homework-02', ${openHomework.title}, ${JSON.stringify(openHomework)}::jsonb, 'dev-mod-2', 'mixed', true, 'dev-teacher')
    ON CONFLICT (id) DO NOTHING
  `;
  const hw1Rows = await sql`SELECT id FROM homework WHERE id = 'initial-homework-01'`;
  const hasHw1 = hw1Rows.length > 0;
  if (hasHw1) {
    await sql`UPDATE homework SET module_id = 'dev-mod-1', created_by = 'dev-teacher' WHERE id = 'initial-homework-01' AND module_id IS NULL`;
  }

  const dueSoon = new Date(Date.now() + 3 * 86_400_000).toISOString();
  const dueWeek = new Date(Date.now() + 7 * 86_400_000).toISOString();

  if (hasHw1) {
    await sql`
      INSERT INTO assignments (id, student_id, homework_id, teacher_id, title_override, due_at, max_attempts, status, show_answers_after_review)
      VALUES
        ('dev-asgn-1', 'dev-student-1', 'initial-homework-01', 'dev-teacher', '', ${dueSoon}::timestamptz, 3, 'todo', true),
        ('dev-asgn-2', 'dev-student-1', 'initial-homework-02', 'dev-teacher', '', ${dueWeek}::timestamptz, 3, 'todo', true)
      ON CONFLICT (id) DO NOTHING
    `;
  } else {
    await sql`
      INSERT INTO assignments (id, student_id, homework_id, teacher_id, title_override, due_at, max_attempts, status, show_answers_after_review)
      VALUES
        ('dev-asgn-2', 'dev-student-1', 'initial-homework-02', 'dev-teacher', '', ${dueWeek}::timestamptz, 3, 'todo', true)
      ON CONFLICT (id) DO NOTHING
    `;
  }

  await sql`
    INSERT INTO study_plans (id, student_id, teacher_id, title, active)
    VALUES ('dev-plan-1', 'dev-student-1', 'dev-teacher', 'Учебный план: дроби и уравнения', true)
    ON CONFLICT (id) DO NOTHING
  `;

  const noteExists = await sql`SELECT id FROM notes WHERE id IN ('initial-note-01', 'initial-note-02')`;
  const noteIds = new Set(noteExists.map((r) => r.id));

  await sql`
    INSERT INTO plan_items (id, plan_id, kind, lesson_id, assignment_id, title, due_at, sort_order, status)
    VALUES
      ('dev-pi-1', 'dev-plan-1', 'lesson', ${noteIds.has('initial-note-01') ? 'initial-note-01' : null}, NULL, 'Повторить основное свойство дроби', ${dueSoon}::timestamptz, 10, 'todo'),
      ('dev-pi-2', 'dev-plan-1', 'assignment', NULL, ${hasHw1 ? 'dev-asgn-1' : null}, 'Дроби, проценты, пропорции и уравнения', ${dueSoon}::timestamptz, 20, 'todo'),
      ('dev-pi-3', 'dev-plan-1', 'lesson', ${noteIds.has('initial-note-02') ? 'initial-note-02' : null}, NULL, 'Разобрать линейные уравнения', ${dueWeek}::timestamptz, 30, 'todo'),
      ('dev-pi-4', 'dev-plan-1', 'assignment', NULL, 'dev-asgn-2', 'Линейные уравнения и подробное решение', ${dueWeek}::timestamptz, 40, 'todo')
    ON CONFLICT (id) DO NOTHING
  `;

  logger?.info?.('dev_platform_seeded', { users: demoUsers.length });
  return { seeded: true };
}
