import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  EXAM_KIND_LABELS,
  formatHomeworkExamTypeLabel,
  resolveHomeworkExamKind,
} from '../shared/homework/examLabels.ts';
import { EXAM_KINDS } from '../shared/contracts/exams.ts';
import { ChatContextCard, formatContextRefMeta } from '../src/platform/chat/ChatContextCard.tsx';
import type { ChatContextRef } from '../src/platform/chatApi.ts';

describe('shared HomeworkExamKind labels', () => {
  test('covers every exam kind (including ege_profile and vpr5..8) with human labels', () => {
    expect(EXAM_KIND_LABELS).toEqual({
      oge: 'ОГЭ',
      ege_profile: 'ЕГЭ Профиль',
      ege_base: 'ЕГЭ База',
      vpr5: 'ВПР · 5 класс',
      vpr6: 'ВПР · 6 класс',
      vpr7: 'ВПР · 7 класс',
      vpr8: 'ВПР · 8 класс',
    });
  });

  test('resolves codes, canonical labels, legacy codes, and short titles', () => {
    expect(resolveHomeworkExamKind('ege_profile')).toBe('ege_profile');
    expect(resolveHomeworkExamKind('vpr8')).toBe('vpr8');
    expect(resolveHomeworkExamKind('ЕГЭ Профиль')).toBe('ege_profile');
    expect(resolveHomeworkExamKind('  егэ профиль  ')).toBe('ege_profile');
    expect(resolveHomeworkExamKind('ege_prof')).toBe('ege_profile');
    expect(resolveHomeworkExamKind('ЕГЭ Профиль · 11 кл.')).toBe('ege_profile');
    expect(resolveHomeworkExamKind('ЕГЭ База · 11 кл.')).toBe('ege_base');
    expect(resolveHomeworkExamKind('ВПР 5')).toBe('vpr5');
    expect(resolveHomeworkExamKind('ВПР · 8 класс')).toBe('vpr8');

    for (const kind of EXAM_KINDS) {
      expect(resolveHomeworkExamKind(kind)).toBe(kind);
      expect(resolveHomeworkExamKind(EXAM_KIND_LABELS[kind])).toBe(kind);
      expect(formatHomeworkExamTypeLabel(kind)).toBe(EXAM_KIND_LABELS[kind]);
      expect(formatHomeworkExamTypeLabel(EXAM_KIND_LABELS[kind])).toBe(EXAM_KIND_LABELS[kind]);
    }
  });

  test('never echoes internal codes from chat values, while keeping human labels', () => {
    expect(formatHomeworkExamTypeLabel('ege_profile')).toBe('ЕГЭ Профиль');
    expect(formatHomeworkExamTypeLabel('ege_prof')).toBe('ЕГЭ Профиль');
    expect(formatHomeworkExamTypeLabel('vpr5')).toBe('ВПР · 5 класс');
    expect(formatHomeworkExamTypeLabel('ЕГЭ Профиль · 11 кл.')).toBe('ЕГЭ Профиль');
    expect(formatHomeworkExamTypeLabel('ВПР 5')).toBe('ВПР · 5 класс');
    expect(formatHomeworkExamTypeLabel('vpr')).toBe('ВПР');
    expect(formatHomeworkExamTypeLabel('ege_physics')).toBeUndefined();
    expect(formatHomeworkExamTypeLabel('vpr9')).toBeUndefined();
    expect(formatHomeworkExamTypeLabel('  ')).toBeUndefined();
    expect(formatHomeworkExamTypeLabel('Экзамен 5 класс')).toBe('Экзамен 5 класс');
  });
});

describe('chat exam_variant context display', () => {
  const baseRef: Omit<Extract<ChatContextRef, { type: 'exam_variant' }>, 'examType'> = {
    type: 'exam_variant',
    id: 'variant-1',
    title: 'Вариант 1',
    taskNumber: 5,
    url: '/assignment/variant-1',
  };

  test('renders human labels for both internal codes and human labels', () => {
    expect(formatContextRefMeta({ ...baseRef, examType: 'ege_profile' })).toBe(
      'Вариант · ЕГЭ Профиль · Задание 5',
    );
    expect(formatContextRefMeta({ ...baseRef, examType: 'vpr5' })).toBe(
      'Вариант · ВПР · 5 класс · Задание 5',
    );
    expect(formatContextRefMeta({ ...baseRef, examType: 'ЕГЭ Профиль · 11 кл.' })).toBe(
      'Вариант · ЕГЭ Профиль · Задание 5',
    );
    expect(formatContextRefMeta({ ...baseRef, examType: 'ege_prof' })).toBe(
      'Вариант · ЕГЭ Профиль · Задание 5',
    );
    expect(formatContextRefMeta({ ...baseRef, examType: 'vpr' })).toBe(
      'Вариант · ВПР · Задание 5',
    );
    expect(formatContextRefMeta({ ...baseRef, examType: 'unknown_code' })).toBe(
      'Вариант · Задание 5',
    );
    expect(formatContextRefMeta(baseRef)).toBe('Вариант · Задание 5');
  });

  test('ChatContextCard markup never displays raw HomeworkExamKind codes', () => {
    const html = renderToStaticMarkup(
      createElement(ChatContextCard, {
        contextRef: { ...baseRef, examType: 'vpr8' },
      }),
    );
    expect(html).toContain('Вариант · ВПР · 8 класс · Задание 5');
    expect(html).not.toContain('vpr8');
  });
});
