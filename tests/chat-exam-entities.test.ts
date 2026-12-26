import { describe, expect, test } from 'bun:test';
import { createMigratedTestDb } from './helpers/db.ts';
import { listComposerEntities } from '../server/modules/chat/entities.ts';
import type { AuthUser } from '../server/types.ts';

describe('chat composer exam_variant labels', () => {
  test('exposes human exam labels instead of HomeworkExamKind codes for every exam kind', async () => {
    const { db, sql } = await createMigratedTestDb();
    try {
      await sql`
        INSERT INTO users (id, email, password_hash, full_name, role)
        VALUES ('student-labels', 'labels@test.local', 'x', 'Ученик', 'student')
      `;

      const expected: Array<[string, string]> = [
        ['ege_profile', 'ЕГЭ Профиль'],
        ['vpr5', 'ВПР · 5 класс'],
        ['vpr6', 'ВПР · 6 класс'],
        ['vpr7', 'ВПР · 7 класс'],
        ['vpr8', 'ВПР · 8 класс'],
        ['oge', 'ОГЭ'],
        ['ege_base', 'ЕГЭ База'],
      ];

      for (const [exam, label] of expected) {
        const homeworkId = `hw-${exam}`;
        const data = JSON.stringify({
          title: `Вариант ${label}`,
          questions: [],
          examMeta: { exam, mode: 'full', durationMinutes: 60, totalSlots: 1, slotsMatched: 1, maxPrimaryScore: 1, slots: {} },
        });
        await sql`
          INSERT INTO homework (id, title, data)
          VALUES (${homeworkId}, ${`Вариант ${label}`}, ${data}::jsonb)
        `;
        await sql`
          INSERT INTO assignments (id, student_id, homework_id, status)
          VALUES (${`asg-${exam}`}, 'student-labels', ${homeworkId}, 'todo')
        `;
      }

      // Legacy practice exam without examMeta must keep the generic fallback.
      await sql`
        INSERT INTO homework (id, title, data)
        VALUES ('prac-exam-legacy', 'Старый вариант', ${JSON.stringify({ title: 'Старый вариант', questions: [] })}::jsonb)
      `;
      await sql`
        INSERT INTO assignments (id, student_id, homework_id, status)
        VALUES ('asg-legacy', 'student-labels', 'prac-exam-legacy', 'todo')
      `;

      const student: AuthUser = {
        id: 'student-labels',
        email: 'labels@test.local',
        full_name: 'Ученик',
        role: 'student',
      };

      const { items } = await listComposerEntities(sql, student, {
        type: 'exam_variant',
        limit: 20,
      });
      const byId = new Map(items.map((item) => [item.id, item]));

      for (const [exam, label] of expected) {
        const item = byId.get(`asg-${exam}`);
        expect(item?.type).toBe('exam_variant');
        if (!item || item.type !== 'exam_variant') {
          throw new Error(`expected exam_variant for ${exam}`);
        }
        expect(item.examType).toBe(label);
        expect(item.subtitle).toBe(label);
        expect(item.examType).not.toBe(exam);
        expect(item.subtitle).not.toContain(exam);
      }

      const legacy = byId.get('asg-legacy');
      expect(legacy?.type).toBe('exam_variant');
      if (!legacy || legacy.type !== 'exam_variant') {
        throw new Error('expected legacy exam_variant');
      }
      expect(legacy.subtitle).toBe('Вариант');
      expect(legacy.examType).toBeUndefined();
    } finally {
      await db.close();
    }
  });
});
