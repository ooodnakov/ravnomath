import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import {
  flattenQuestions,
  isQuestionGroup,
  validateHomework,
  type HomeworkQuestion,
  type LeafQuestion,
} from '../../lib.ts';
import {
  type AssertSatisfies,
  type ExtractHonoSchema,
} from '../../shared/contracts/common.ts';
import {
  EGE_PROFILE_PRIMARY_TO_TEST_SCORE,
  EXAM_KINDS,
  EXAM_SCORING_SCALES,
  convertExamScore,
  generateExamVariantRoute,
  getExamCatalogRoute,
  type ExamCatalogTrack,
  type ExamGroup,
  type ExamKind,
  type ExamMode,
  type ExamModeAvailability,
  type ExamScoringScale,
  type ExamsRpcApp,
} from '../../shared/contracts/exams.ts';
import { runInTx } from '../shared/http.ts';
import { createOpenApiSubApp } from '../shared/openapi.ts';
import { rateLimit } from '../shared/rate-limit.ts';
import type { AppDeps, AppEnv, DbRow, SqlClient } from '../types.ts';
import { seedStarterBankIfEmpty } from './bank-seed.ts';

export { EGE_PROFILE_PRIMARY_TO_TEST_SCORE, EXAM_SCORING_SCALES, convertExamScore };

export interface ExamBlueprintSlot {
  slotNumber: number;
  label: string;
  part: 1 | 2;
  maxPoints: number;
  preferOpen?: boolean;
  isGeometry?: boolean;
  minDifficulty?: number;
  maxDifficulty?: number;
  preferredTopics: readonly string[];
  keywords?: readonly string[];
}

export interface ExamModeSpec {
  mode: ExamMode;
  label: string;
  description: string;
  durationMinutes: number;
  autoGradableOnly: boolean;
  maxSlotNumber: number;
}

export interface ExamBlueprint {
  exam: ExamKind;
  title: string;
  shortTitle: string;
  grade: number;
  group: ExamGroup;
  description: string;
  bankTag: string;
  tagAliases: readonly string[];
  fallbackSubject?: string;
  defaultMode: ExamMode;
  modes: readonly ExamModeSpec[];
  slots: readonly ExamBlueprintSlot[];
}

export interface ExamBankMetaRow {
  id: string;
  topic: string;
  grade: number | null;
  subject: string;
  tags: string[];
  difficulty: number;
  sectionRef: string | null;
  exerciseNumber: string | null;
  questionType: string;
  questionNumber: string;
}

export interface SelectedExamSlot {
  slot: ExamBlueprintSlot;
  row: ExamBankMetaRow;
  matchQuality: 'slot' | 'topic' | 'keyword' | 'fallback';
}

export interface AssembledExamPlan {
  exam: ExamKind;
  mode: ExamMode;
  seed: string;
  totalSlots: number;
  slotsMatched: number;
  selected: SelectedExamSlot[];
}

export const EXAM_BLUEPRINTS: Readonly<Record<ExamKind, ExamBlueprint>> = {
  oge: {
    exam: 'oge',
    title: 'ОГЭ по математике',
    shortTitle: 'ОГЭ · 9 кл.',
    grade: 9,
    group: 'oge',
    description:
      'Вариант по спецификации ФИПИ для 9 класса: первая часть с кратким ответом (№ 1–19) и развёрнутые задачи второй части (№ 20–25).',
    bankTag: 'ОГЭ',
    tagAliases: ['огэ', 'oge'],
    fallbackSubject: 'Подготовка к ОГЭ',
    defaultMode: 'part1',
    modes: [
      {
        mode: 'part1',
        label: 'Первая часть',
        description: 'Задания № 1–19 с кратким ответом и мгновенной автопроверкой',
        durationMinutes: 90,
        autoGradableOnly: true,
        maxSlotNumber: 19,
      },
      {
        mode: 'full',
        label: 'Полный вариант',
        description: 'Все 25 заданий экзамена (№ 1–19 + вторая часть № 20–25)',
        durationMinutes: 235,
        autoGradableOnly: false,
        maxSlotNumber: 25,
      },
    ],
    slots: [
      {
        slotNumber: 1,
        label: 'Практическая задача (условие и объекты)',
        part: 1,
        maxPoints: 1,
        maxDifficulty: 3,
        preferredTopics: ['Практические задачи ОГЭ (№1–5)', 'Подготовка к ОГЭ: первая часть'],
        keywords: ['практическ', 'план', 'тариф', 'шины', 'лист'],
      },
      {
        slotNumber: 2,
        label: 'Практическая задача (вычисления по схеме)',
        part: 1,
        maxPoints: 1,
        maxDifficulty: 3,
        preferredTopics: ['Практические задачи ОГЭ (№1–5)', 'Подготовка к ОГЭ: первая часть'],
        keywords: ['практическ', 'расчет', 'участк'],
      },
      {
        slotNumber: 3,
        label: 'Практическая задача (площадь и расстояния)',
        part: 1,
        maxPoints: 1,
        maxDifficulty: 3,
        preferredTopics: [
          'Практические задачи ОГЭ (№1–5)',
          'Площади фигур',
          'Подготовка к ОГЭ: первая часть',
        ],
        keywords: ['практическ', 'площад', 'расстоян'],
      },
      {
        slotNumber: 4,
        label: 'Практическая задача (проценты и пропорции)',
        part: 1,
        maxPoints: 1,
        maxDifficulty: 3,
        preferredTopics: [
          'Практические задачи ОГЭ (№1–5)',
          'Проценты и текстовые задачи',
          'Подготовка к ОГЭ: первая часть',
        ],
        keywords: ['процент', 'пропорц', 'практическ'],
      },
      {
        slotNumber: 5,
        label: 'Практическая задача (выбор варианта)',
        part: 1,
        maxPoints: 1,
        maxDifficulty: 3,
        preferredTopics: [
          'Практические задачи ОГЭ (№1–5)',
          'Проценты и текстовые задачи',
          'Подготовка к ОГЭ: первая часть',
        ],
        keywords: ['тариф', 'вариант', 'процент', 'практическ'],
      },
      {
        slotNumber: 6,
        label: 'Числа и вычисления',
        part: 1,
        maxPoints: 1,
        maxDifficulty: 3,
        preferredTopics: [
          'Десятичные дроби',
          'Обыкновенные дроби',
          'Рациональные дроби',
          'Подготовка к ОГЭ: первая часть',
        ],
        keywords: ['дроб', 'вычислен', 'числ'],
      },
      {
        slotNumber: 7,
        label: 'Числовые неравенства и координатная прямая',
        part: 1,
        maxPoints: 1,
        maxDifficulty: 3,
        preferredTopics: [
          'Действительные числа и оценки',
          'Неравенства',
          'Подготовка к ОГЭ: первая часть',
        ],
        keywords: ['оценк', 'действительн', 'координат', 'неравенств'],
      },
      {
        slotNumber: 8,
        label: 'Алгебраические выражения, степени и корни',
        part: 1,
        maxPoints: 1,
        maxDifficulty: 3,
        preferredTopics: [
          'Корни, степени и иррациональные уравнения',
          'Квадратные корни',
          'Степень с целым показателем',
          'Рациональные дроби',
        ],
        keywords: ['степен', 'корн', 'выражен'],
      },
      {
        slotNumber: 9,
        label: 'Уравнения',
        part: 1,
        maxPoints: 1,
        maxDifficulty: 3,
        preferredTopics: [
          'Квадратные уравнения',
          'Уравнения и системы',
          'Выражения и линейные уравнения',
        ],
        keywords: ['уравнен'],
      },
      {
        slotNumber: 10,
        label: 'Статистика и вероятности',
        part: 1,
        maxPoints: 1,
        maxDifficulty: 3,
        preferredTopics: [
          'Случайные события и вероятность',
          'Комбинаторика и вероятность',
          'Подготовка к ОГЭ: первая часть',
        ],
        keywords: ['вероятност', 'статистик', 'комбинаторик'],
      },
      {
        slotNumber: 11,
        label: 'Графики функций',
        part: 1,
        maxPoints: 1,
        maxDifficulty: 3,
        preferredTopics: [
          'Функции и квадратный трёхчлен',
          'Функции и графики',
          'Подготовка к ОГЭ: первая часть',
        ],
        keywords: ['функц', 'график', 'парабол'],
      },
      {
        slotNumber: 12,
        label: 'Расчёты по формулам',
        part: 1,
        maxPoints: 1,
        maxDifficulty: 3,
        preferredTopics: [
          'Выражения и линейные уравнения',
          'Рациональные дроби',
          'Подготовка к ОГЭ: первая часть',
        ],
        keywords: ['формул', 'выражен', 'линейн'],
      },
      {
        slotNumber: 13,
        label: 'Неравенства и системы неравенств',
        part: 1,
        maxPoints: 1,
        maxDifficulty: 3,
        preferredTopics: ['Неравенства', 'Неравенства и метод интервалов'],
        keywords: ['неравенств', 'интервал'],
      },
      {
        slotNumber: 14,
        label: 'Числовые последовательности и прогрессии',
        part: 1,
        maxPoints: 1,
        maxDifficulty: 3,
        preferredTopics: ['Числовые последовательности и прогрессии'],
        keywords: ['прогресс', 'последовательност'],
      },
      {
        slotNumber: 15,
        label: 'Треугольники (геометрия)',
        part: 1,
        maxPoints: 1,
        isGeometry: true,
        maxDifficulty: 3,
        preferredTopics: [
          'Соотношения в треугольнике',
          'Треугольники',
          'Тригонометрия прямоугольного треугольника',
        ],
        keywords: ['треугольник', 'тригонометр'],
      },
      {
        slotNumber: 16,
        label: 'Окружность и круг (геометрия)',
        part: 1,
        maxPoints: 1,
        isGeometry: true,
        maxDifficulty: 3,
        preferredTopics: ['Окружность', 'Окружность и правильные многоугольники'],
        keywords: ['окружност'],
      },
      {
        slotNumber: 17,
        label: 'Четырёхугольники и площади (геометрия)',
        part: 1,
        maxPoints: 1,
        isGeometry: true,
        maxDifficulty: 3,
        preferredTopics: ['Четырёхугольники', 'Площади фигур'],
        keywords: ['четырехугольник', 'площад', 'трапец', 'параллелограмм'],
      },
      {
        slotNumber: 18,
        label: 'Фигуры на квадратной решётке (геометрия)',
        part: 1,
        maxPoints: 1,
        isGeometry: true,
        maxDifficulty: 3,
        preferredTopics: [
          'Площади фигур',
          'Тригонометрия прямоугольного треугольника',
          'Треугольники',
        ],
        keywords: ['площад', 'тригонометр', 'решетк'],
      },
      {
        slotNumber: 19,
        label: 'Анализ геометрических высказываний (геометрия)',
        part: 1,
        maxPoints: 1,
        isGeometry: true,
        maxDifficulty: 3,
        preferredTopics: [
          'Подготовка к ОГЭ: первая часть',
          'Треугольники',
          'Четырёхугольники',
          'Окружность',
        ],
        keywords: ['высказыван', 'треугольник', 'окружност', 'четырехугольник'],
      },
      {
        slotNumber: 20,
        label: 'Алгебраические выражения, уравнения и неравенства (часть 2)',
        part: 2,
        maxPoints: 2,
        preferOpen: true,
        minDifficulty: 4,
        preferredTopics: [
          'Алгебра второй части ОГЭ (№20–22)',
          'Уравнения и системы',
          'Неравенства и метод интервалов',
        ],
        keywords: ['второй части', 'уравнен', 'неравенств'],
      },
      {
        slotNumber: 21,
        label: 'Текстовая задача (часть 2)',
        part: 2,
        maxPoints: 2,
        preferOpen: true,
        minDifficulty: 4,
        preferredTopics: [
          'Алгебра второй части ОГЭ (№20–22)',
          'Проценты и текстовые задачи',
        ],
        keywords: ['второй части', 'текстов', 'процент'],
      },
      {
        slotNumber: 22,
        label: 'Графики функций с параметром (часть 2)',
        part: 2,
        maxPoints: 2,
        preferOpen: true,
        minDifficulty: 4,
        preferredTopics: [
          'Алгебра второй части ОГЭ (№20–22)',
          'Функции и квадратный трёхчлен',
          'Функции и графики',
        ],
        keywords: ['второй части', 'функц', 'график'],
      },
      {
        slotNumber: 23,
        label: 'Геометрическая задача на вычисление (часть 2)',
        part: 2,
        maxPoints: 2,
        preferOpen: true,
        isGeometry: true,
        minDifficulty: 4,
        preferredTopics: [
          'Геометрия второй части ОГЭ (№23–25)',
          'Соотношения в треугольнике',
          'Четырёхугольники',
          'Окружность',
        ],
        keywords: ['геометрия второй части', 'треугольник', 'четырехугольник'],
      },
      {
        slotNumber: 24,
        label: 'Геометрическая задача на доказательство (часть 2)',
        part: 2,
        maxPoints: 2,
        preferOpen: true,
        isGeometry: true,
        minDifficulty: 4,
        preferredTopics: [
          'Геометрия второй части ОГЭ (№23–25)',
          'Окружность',
          'Четырёхугольники',
          'Треугольники',
        ],
        keywords: ['геометрия второй части', 'окружност', 'треугольник'],
      },
      {
        slotNumber: 25,
        label: 'Геометрическая задача повышенной сложности (часть 2)',
        part: 2,
        maxPoints: 2,
        preferOpen: true,
        isGeometry: true,
        minDifficulty: 4,
        preferredTopics: [
          'Геометрия второй части ОГЭ (№23–25)',
          'Окружность',
          'Площади фигур',
        ],
        keywords: ['геометрия второй части', 'окружност', 'площад'],
      },
    ],
  },

  ege_profile: {
    exam: 'ege_profile',
    title: 'ЕГЭ Профиль',
    shortTitle: 'ЕГЭ Профиль · 11 кл.',
    grade: 11,
    group: 'ege',
    description:
      'Профильный экзамен ФИПИ (11 класс): 12 заданий первой части с кратким ответом и 7 развёрнутых заданий второй части (максимум 32 первичных балла).',
    bankTag: 'ЕГЭ Профиль',
    tagAliases: ['егэ профиль', 'егэ', 'ege', 'ege_profile', 'ege-profile'],
    fallbackSubject: 'Подготовка к ЕГЭ',
    defaultMode: 'part1',
    modes: [
      {
        mode: 'part1',
        label: 'Первая часть',
        description: 'Задания № 1–12 с кратким ответом (до 70 тестовых баллов)',
        durationMinutes: 60,
        autoGradableOnly: true,
        maxSlotNumber: 12,
      },
      {
        mode: 'full',
        label: 'Полный вариант',
        description: 'Все 19 заданий экзамена (до 100 тестовых баллов)',
        durationMinutes: 235,
        autoGradableOnly: false,
        maxSlotNumber: 19,
      },
    ],
    slots: [
      {
        slotNumber: 1,
        label: 'Планиметрия',
        part: 1,
        maxPoints: 1,
        isGeometry: true,
        maxDifficulty: 3,
        preferredTopics: [
          'Соотношения в треугольнике',
          'Треугольники',
          'Четырёхугольники',
          'Окружность',
          'ЕГЭ Профиль: первая часть и №13',
        ],
        keywords: ['треугольник', 'окружност', 'четырехугольник', 'планиметр'],
      },
      {
        slotNumber: 2,
        label: 'Векторы',
        part: 1,
        maxPoints: 1,
        isGeometry: true,
        maxDifficulty: 3,
        preferredTopics: [
          'Векторы и метод координат в пространстве',
          'Векторы',
          'Метод координат',
          'ЕГЭ Профиль: первая часть и №13',
        ],
        keywords: ['вектор', 'координат'],
      },
      {
        slotNumber: 3,
        label: 'Стереометрия',
        part: 1,
        maxPoints: 1,
        isGeometry: true,
        maxDifficulty: 3,
        preferredTopics: [
          'Объёмы и комбинации тел',
          'Многогранники и сечения',
          'Тела вращения',
          'ЕГЭ Профиль: первая часть и №13',
        ],
        keywords: ['объем', 'многогранник', 'вращен', 'стереометр'],
      },
      {
        slotNumber: 4,
        label: 'Начала теории вероятностей',
        part: 1,
        maxPoints: 1,
        maxDifficulty: 3,
        preferredTopics: [
          'Случайные события и вероятность',
          'Комбинаторика и вероятность',
          'ЕГЭ Профиль: первая часть и №13',
        ],
        keywords: ['вероятност', 'событи'],
      },
      {
        slotNumber: 5,
        label: 'Вероятности сложных событий',
        part: 1,
        maxPoints: 1,
        maxDifficulty: 3,
        preferredTopics: [
          'Условная вероятность и формула Байеса',
          'Дискретные и непрерывные распределения',
          'Геометрическая вероятность и испытания Бернулли',
          'ЕГЭ Профиль: первая часть и №13',
        ],
        keywords: ['байес', 'распределен', 'бернулли', 'вероятност'],
      },
      {
        slotNumber: 6,
        label: 'Простейшие уравнения',
        part: 1,
        maxPoints: 1,
        maxDifficulty: 3,
        preferredTopics: [
          'ЕГЭ Профиль: первая часть и №13',
          'Логарифмы',
          'Показательная функция',
          'Корни, степени и иррациональные уравнения',
        ],
        keywords: ['уравнен', 'логарифм', 'показательн', 'корн'],
      },
      {
        slotNumber: 7,
        label: 'Вычисления и преобразования',
        part: 1,
        maxPoints: 1,
        maxDifficulty: 3,
        preferredTopics: [
          'Тригонометрические выражения и формулы',
          'Логарифмы',
          'Корни, степени и иррациональные уравнения',
          'ЕГЭ Профиль: первая часть и №13',
        ],
        keywords: ['тригонометр', 'логарифм', 'степен', 'корн'],
      },
      {
        slotNumber: 8,
        label: 'Производная и первообразная',
        part: 1,
        maxPoints: 1,
        maxDifficulty: 3,
        preferredTopics: [
          'Производная и исследование функций',
          'Первообразная и интеграл',
          'ЕГЭ Профиль: первая часть и №13',
        ],
        keywords: ['производн', 'первообразн', 'интеграл'],
      },
      {
        slotNumber: 9,
        label: 'Задачи с прикладным содержанием',
        part: 1,
        maxPoints: 1,
        maxDifficulty: 3,
        preferredTopics: [
          'Прикладные и финансовые задачи',
          'ЕГЭ Профиль: первая часть и №13',
        ],
        keywords: ['прикладн', 'формул'],
      },
      {
        slotNumber: 10,
        label: 'Текстовые задачи',
        part: 1,
        maxPoints: 1,
        maxDifficulty: 3,
        preferredTopics: [
          'Проценты и текстовые задачи',
          'Прикладные и финансовые задачи',
          'Числовые последовательности и прогрессии',
          'ЕГЭ Профиль: первая часть и №13',
        ],
        keywords: ['текстов', 'процент', 'прогресс'],
      },
      {
        slotNumber: 11,
        label: 'Графики функций',
        part: 1,
        maxPoints: 1,
        maxDifficulty: 3,
        preferredTopics: [
          'Функции и графики',
          'Функции и квадратный трёхчлен',
          'ЕГЭ Профиль: первая часть и №13',
        ],
        keywords: ['график', 'функц'],
      },
      {
        slotNumber: 12,
        label: 'Наибольшее и наименьшее значение функций',
        part: 1,
        maxPoints: 1,
        maxDifficulty: 3,
        preferredTopics: [
          'Производная и исследование функций',
          'ЕГЭ Профиль: первая часть и №13',
        ],
        keywords: ['производн', 'экстремум', 'исследован'],
      },
      {
        slotNumber: 13,
        label: 'Уравнения с отбором корней (часть 2)',
        part: 2,
        maxPoints: 2,
        preferOpen: true,
        minDifficulty: 4,
        preferredTopics: [
          'Тригонометрические функции и уравнения',
          'ЕГЭ Профиль: первая часть и №13',
          'Логарифмы',
          'Показательная функция',
        ],
        keywords: ['тригонометр', 'уравнен', '№13'],
      },
      {
        slotNumber: 14,
        label: 'Стереометрическая задача (часть 2)',
        part: 2,
        maxPoints: 3,
        preferOpen: true,
        isGeometry: true,
        minDifficulty: 4,
        preferredTopics: [
          'Многогранники и сечения',
          'Объёмы и комбинации тел',
          'Векторы и метод координат в пространстве',
        ],
        keywords: ['многогранник', 'сечен', 'объем', 'пространств'],
      },
      {
        slotNumber: 15,
        label: 'Неравенства (часть 2)',
        part: 2,
        maxPoints: 2,
        preferOpen: true,
        minDifficulty: 4,
        preferredTopics: [
          'Неравенства',
          'Неравенства и метод интервалов',
          'Логарифмы',
          'Показательная функция',
        ],
        keywords: ['неравенств', 'логарифм', 'показательн'],
      },
      {
        slotNumber: 16,
        label: 'Финансовая задача (часть 2)',
        part: 2,
        maxPoints: 2,
        preferOpen: true,
        minDifficulty: 4,
        preferredTopics: ['Прикладные и финансовые задачи'],
        keywords: ['финансов', 'прикладн', 'кредит', 'вклад'],
      },
      {
        slotNumber: 17,
        label: 'Планиметрическая задача (часть 2)',
        part: 2,
        maxPoints: 3,
        preferOpen: true,
        isGeometry: true,
        minDifficulty: 4,
        preferredTopics: [
          'Окружность',
          'Четырёхугольники',
          'Соотношения в треугольнике',
          'Окружность и правильные многоугольники',
          'Треугольники',
        ],
        keywords: ['окружност', 'четырехугольник', 'треугольник'],
      },
      {
        slotNumber: 18,
        label: 'Задача с параметром (часть 2)',
        part: 2,
        maxPoints: 4,
        preferOpen: true,
        minDifficulty: 5,
        preferredTopics: ['Задачи с параметром'],
        keywords: ['параметр'],
      },
      {
        slotNumber: 19,
        label: 'Числа и их свойства (часть 2)',
        part: 2,
        maxPoints: 4,
        preferOpen: true,
        minDifficulty: 5,
        preferredTopics: ['Теория чисел (№19)', 'Числовые последовательности и прогрессии'],
        keywords: ['теория чисел', '№19', 'делимост', 'прогресс'],
      },
    ],
  },

  ege_base: {
    exam: 'ege_base',
    title: 'ЕГЭ База',
    shortTitle: 'ЕГЭ База · 11 кл.',
    grade: 11,
    group: 'ege',
    description:
      'Базовый экзамен ФИПИ (11 класс): 21 задание с кратким ответом, проверка по пятибалльной шкале.',
    bankTag: 'ЕГЭ База',
    tagAliases: ['егэ база', 'egeb', 'ege_base', 'ege-base'],
    defaultMode: 'full',
    modes: [
      {
        mode: 'full',
        label: 'Полный вариант',
        description: 'Все 21 задание базового уровня с кратким ответом',
        durationMinutes: 180,
        autoGradableOnly: true,
        maxSlotNumber: 21,
      },
    ],
    slots: [
      { slotNumber: 1, label: 'Простейшие текстовые задачи', part: 1, maxPoints: 1, preferredTopics: ['Проценты и текстовые задачи', 'ЕГЭ Базовый уровень'] },
      { slotNumber: 2, label: 'Размеры и единицы измерения', part: 1, maxPoints: 1, preferredTopics: ['ЕГЭ Базовый уровень'] },
      { slotNumber: 3, label: 'Чтение графиков и диаграмм', part: 1, maxPoints: 1, preferredTopics: ['ЕГЭ Базовый уровень', 'Функции и графики'] },
      { slotNumber: 4, label: 'Расчёты по формулам', part: 1, maxPoints: 1, preferredTopics: ['ЕГЭ Базовый уровень', 'Многочлены и комплексные числа'] },
      { slotNumber: 5, label: 'Начала теории вероятностей', part: 1, maxPoints: 1, preferredTopics: ['Комбинаторика и вероятность', 'Условная вероятность и формула Байеса', 'ЕГЭ Базовый уровень'] },
      { slotNumber: 6, label: 'Выбор оптимального варианта', part: 1, maxPoints: 1, preferredTopics: ['ЕГЭ Базовый уровень', 'Проценты и текстовые задачи'] },
      { slotNumber: 7, label: 'Анализ графиков и производной', part: 1, maxPoints: 1, preferredTopics: ['Производная и исследование функций', 'Первообразная и интеграл', 'ЕГЭ Базовый уровень'] },
      { slotNumber: 8, label: 'Анализ утверждений', part: 1, maxPoints: 1, preferredTopics: ['ЕГЭ Базовый уровень'] },
      { slotNumber: 9, label: 'Задачи на квадратной решётке', part: 1, maxPoints: 1, isGeometry: true, preferredTopics: ['Площади фигур', 'Наглядная геометрия', 'ЕГЭ Базовый уровень'] },
      { slotNumber: 10, label: 'Прикладная геометрия', part: 1, maxPoints: 1, isGeometry: true, preferredTopics: ['Треугольники', 'Четырёхугольники', 'Площади фигур', 'ЕГЭ Базовый уровень'] },
      { slotNumber: 11, label: 'Прикладная стереометрия', part: 1, maxPoints: 1, isGeometry: true, preferredTopics: ['Тела вращения', 'Многогранники и сечения', 'Объёмы и комбинации тел', 'ЕГЭ Базовый уровень'] },
      { slotNumber: 12, label: 'Планиметрия', part: 1, maxPoints: 1, isGeometry: true, preferredTopics: ['Соотношения в треугольнике', 'Треугольники', 'Четырёхугольники', 'Окружность'] },
      { slotNumber: 13, label: 'Задачи по стереометрии', part: 1, maxPoints: 1, isGeometry: true, preferredTopics: ['Тела вращения', 'Окружность', 'Многогранники и сечения', 'ЕГЭ Базовый уровень'] },
      { slotNumber: 14, label: 'Вычисления и дроби', part: 1, maxPoints: 1, preferredTopics: ['Обыкновенные дроби', 'Десятичные дроби', 'ЕГЭ Базовый уровень'] },
      { slotNumber: 15, label: 'Проценты, части и пропорции', part: 1, maxPoints: 1, preferredTopics: ['Проценты и текстовые задачи', 'Обыкновенные дроби', 'ЕГЭ Базовый уровень'] },
      { slotNumber: 16, label: 'Степени, корни, логарифмы и тригонометрия', part: 1, maxPoints: 1, preferredTopics: ['Корни, степени и иррациональные уравнения', 'Логарифмы', 'Тригонометрические функции и уравнения', 'ЕГЭ Базовый уровень'] },
      { slotNumber: 17, label: 'Простейшие уравнения', part: 1, maxPoints: 1, preferredTopics: ['Уравнения и системы', 'Показательная функция', 'Логарифмы', 'ЕГЭ Базовый уровень'] },
      { slotNumber: 18, label: 'Неравенства', part: 1, maxPoints: 1, preferredTopics: ['Неравенства', 'ЕГЭ Базовый уровень'] },
      { slotNumber: 19, label: 'Числа и их свойства', part: 1, maxPoints: 1, minDifficulty: 3, preferredTopics: ['Многочлены и комплексные числа', 'ЕГЭ Базовый уровень'] },
      { slotNumber: 20, label: 'Текстовые задачи повышенной сложности', part: 1, maxPoints: 1, minDifficulty: 3, preferredTopics: ['Проценты и текстовые задачи', 'ЕГЭ Базовый уровень'] },
      { slotNumber: 21, label: 'Задачи на смекалку', part: 1, maxPoints: 1, minDifficulty: 3, preferredTopics: ['ЕГЭ Базовый уровень', 'Комбинаторика и вероятность'] },
    ],
  },

  vpr5: {
    exam: 'vpr5',
    title: 'ВПР · 5 класс',
    shortTitle: 'ВПР 5',
    grade: 5,
    group: 'vpr',
    description:
      'Всероссийская проверочная работа по математике за 5 класс: 14 заданий (45 минут, до 20 первичных баллов).',
    bankTag: 'ВПР 5',
    tagAliases: ['впр 5', 'впр5', 'vpr5', 'vpr 5'],
    defaultMode: 'full',
    modes: [
      {
        mode: 'full',
        label: 'Полный вариант',
        description: '14 заданий проверочной работы за 5 класс',
        durationMinutes: 45,
        autoGradableOnly: false,
        maxSlotNumber: 14,
      },
    ],
    slots: [
      { slotNumber: 1, label: 'Натуральные числа и делимость', part: 1, maxPoints: 1, preferredTopics: ['Действия с натуральными числами', 'Делимость, НОД и НОК'] },
      { slotNumber: 2, label: 'Обыкновенные дроби', part: 1, maxPoints: 1, preferredTopics: ['Обыкновенные дроби'] },
      { slotNumber: 3, label: 'Десятичные дроби', part: 1, maxPoints: 1, preferredTopics: ['Десятичные дроби'] },
      { slotNumber: 4, label: 'Нахождение части числа и числа по его части', part: 1, maxPoints: 1, preferredTopics: ['Обыкновенные дроби', 'Отношения, пропорции и проценты'] },
      { slotNumber: 5, label: 'Неизвестный компонент действия', part: 1, maxPoints: 1, preferredTopics: ['Действия с натуральными числами', 'Уравнения и неравенства повышенного уровня'] },
      { slotNumber: 6, label: 'Текстовая задача на вычисления', part: 1, maxPoints: 2, preferredTopics: ['Проценты и текстовые задачи', 'Действия с натуральными числами'] },
      { slotNumber: 7, label: 'Прикидка и оценка результатов', part: 1, maxPoints: 1, preferredTopics: ['Натуральные числа и шкалы', 'Действия с натуральными числами'] },
      { slotNumber: 8, label: 'Проценты и доли', part: 1, maxPoints: 1, preferredTopics: ['Проценты и текстовые задачи', 'Отношения, пропорции и проценты'] },
      { slotNumber: 9, label: 'Порядок действий с многозначными числами', part: 1, maxPoints: 2, preferredTopics: ['Действия с натуральными числами'] },
      { slotNumber: 10, label: 'Покупки, тарифы и табличные данные', part: 1, maxPoints: 2, preferredTopics: ['Таблицы и комбинаторика', 'Проценты и текстовые задачи'] },
      { slotNumber: 11, label: 'Диаграммы и таблицы', part: 1, maxPoints: 2, preferredTopics: ['Таблицы и комбинаторика', 'Натуральные числа и шкалы'] },
      { slotNumber: 12, label: 'Наглядная геометрия (периметр и площадь)', part: 1, maxPoints: 2, isGeometry: true, preferredTopics: ['Наглядная геометрия'] },
      { slotNumber: 13, label: 'Пространственные фигуры', part: 2, maxPoints: 1, preferOpen: true, isGeometry: true, preferredTopics: ['Наглядная геометрия'] },
      { slotNumber: 14, label: 'Логическая задача с обоснованием', part: 2, maxPoints: 2, preferOpen: true, preferredTopics: ['Уравнения и неравенства повышенного уровня', 'Делимость, НОД и НОК', 'Проценты и текстовые задачи'] },
    ],
  },

  vpr6: {
    exam: 'vpr6',
    title: 'ВПР · 6 класс',
    shortTitle: 'ВПР 6',
    grade: 6,
    group: 'vpr',
    description:
      'Всероссийская проверочная работа по математике за 6 класс: 13 заданий (60 минут, до 16 первичных баллов).',
    bankTag: 'ВПР 6',
    tagAliases: ['впр 6', 'впр6', 'vpr6', 'vpr 6'],
    defaultMode: 'full',
    modes: [
      {
        mode: 'full',
        label: 'Полный вариант',
        description: '13 заданий проверочной работы за 6 класс',
        durationMinutes: 60,
        autoGradableOnly: false,
        maxSlotNumber: 13,
      },
    ],
    slots: [
      { slotNumber: 1, label: 'Действия с отрицательными числами', part: 1, maxPoints: 1, preferredTopics: ['Рациональные числа'] },
      { slotNumber: 2, label: 'Действия с обыкновенными дробями', part: 1, maxPoints: 1, preferredTopics: ['Обыкновенные дроби', 'Рациональные числа'] },
      { slotNumber: 3, label: 'Нахождение части числа', part: 1, maxPoints: 1, preferredTopics: ['Обыкновенные дроби', 'Отношения, пропорции и проценты'] },
      { slotNumber: 4, label: 'Действия с десятичными дробями', part: 1, maxPoints: 1, preferredTopics: ['Рациональные числа'] },
      { slotNumber: 5, label: 'Оценка размеров реальных объектов', part: 1, maxPoints: 1, preferredTopics: ['Координаты и наглядная геометрия', 'Наглядная геометрия'] },
      { slotNumber: 6, label: 'Работа с таблицами и диаграммами', part: 1, maxPoints: 1, preferredTopics: ['Описательная статистика', 'Таблицы и комбинаторика'] },
      { slotNumber: 7, label: 'Модуль числа и буквенные выражения', part: 1, maxPoints: 1, preferredTopics: ['Рациональные числа', 'Выражения и уравнения'] },
      { slotNumber: 8, label: 'Координатная прямая', part: 1, maxPoints: 1, preferredTopics: ['Координаты и наглядная геометрия', 'Рациональные числа'] },
      { slotNumber: 9, label: 'Вычисление значения числового выражения', part: 2, maxPoints: 2, preferOpen: true, preferredTopics: ['Рациональные числа', 'Обыкновенные дроби'] },
      { slotNumber: 10, label: 'Анализ утверждений и делимость', part: 1, maxPoints: 1, preferredTopics: ['Делимость, НОД и НОК', 'Рациональные числа'] },
      { slotNumber: 11, label: 'Текстовая задача на проценты и пропорции', part: 2, maxPoints: 2, preferOpen: true, preferredTopics: ['Отношения, пропорции и проценты', 'Проценты и текстовые задачи'] },
      { slotNumber: 12, label: 'Симметрия и геометрические построения', part: 1, maxPoints: 1, isGeometry: true, preferredTopics: ['Наглядная геометрия', 'Координаты и наглядная геометрия'] },
      { slotNumber: 13, label: 'Логическая задача с решением', part: 2, maxPoints: 2, preferOpen: true, preferredTopics: ['Делимость, НОД и НОК', 'Выражения и уравнения', 'Рациональные числа'] },
    ],
  },

  vpr7: {
    exam: 'vpr7',
    title: 'ВПР · 7 класс',
    shortTitle: 'ВПР 7',
    grade: 7,
    group: 'vpr',
    description:
      'Всероссийская проверочная работа по математике за 7 класс: 16 заданий (60 минут, до 19 первичных баллов).',
    bankTag: 'ВПР 7',
    tagAliases: ['впр 7', 'впр7', 'vpr7', 'vpr 7'],
    defaultMode: 'full',
    modes: [
      {
        mode: 'full',
        label: 'Полный вариант',
        description: '16 заданий проверочной работы за 7 класс',
        durationMinutes: 60,
        autoGradableOnly: false,
        maxSlotNumber: 16,
      },
    ],
    slots: [
      { slotNumber: 1, label: 'Действия с обыкновенными дробями', part: 1, maxPoints: 1, preferredTopics: ['Обыкновенные дроби', 'Выражения и линейные уравнения'] },
      { slotNumber: 2, label: 'Действия с десятичными дробями', part: 1, maxPoints: 1, preferredTopics: ['Выражения и линейные уравнения', 'Обыкновенные дроби'] },
      { slotNumber: 3, label: 'Работа с таблицами и вычисления', part: 1, maxPoints: 1, preferredTopics: ['Описательная статистика', 'Выражения и линейные уравнения'] },
      { slotNumber: 4, label: 'Преобразование единиц и пропорции', part: 1, maxPoints: 1, preferredTopics: ['Отношения, пропорции и проценты', 'Выражения и линейные уравнения'] },
      { slotNumber: 5, label: 'Текстовая задача на проценты', part: 1, maxPoints: 1, preferredTopics: ['Проценты и текстовые задачи', 'Отношения, пропорции и проценты'] },
      { slotNumber: 6, label: 'Несложная логическая задача', part: 1, maxPoints: 1, preferredTopics: ['Делимость, НОД и НОК', 'Выражения и линейные уравнения'] },
      { slotNumber: 7, label: 'Чтение графика реальной зависимости', part: 1, maxPoints: 1, preferredTopics: ['Функции и графики'] },
      { slotNumber: 8, label: 'Линейная функция и её график', part: 1, maxPoints: 1, preferredTopics: ['Функции и графики'] },
      { slotNumber: 9, label: 'Линейное уравнение', part: 1, maxPoints: 1, preferredTopics: ['Выражения и линейные уравнения'] },
      { slotNumber: 10, label: 'Текстовые данные и статистика', part: 1, maxPoints: 1, preferredTopics: ['Описательная статистика', 'Проценты и текстовые задачи'] },
      { slotNumber: 11, label: 'Формулы сокращённого умножения и степени', part: 1, maxPoints: 1, preferredTopics: ['Формулы сокращённого умножения', 'Степени и одночлены'] },
      { slotNumber: 12, label: 'Точки на координатной прямой', part: 1, maxPoints: 1, preferredTopics: ['Координаты и наглядная геометрия', 'Выражения и линейные уравнения'] },
      { slotNumber: 13, label: 'Наглядная геометрия на клетчатой бумаге', part: 1, maxPoints: 1, isGeometry: true, preferredTopics: ['Наглядная геометрия', 'Треугольники'] },
      { slotNumber: 14, label: 'Геометрическая задача на углы и треугольники', part: 2, maxPoints: 2, preferOpen: true, isGeometry: true, preferredTopics: ['Соотношения в треугольнике', 'Треугольники', 'Параллельные прямые'] },
      { slotNumber: 15, label: 'График и описание процесса', part: 2, maxPoints: 2, preferOpen: true, preferredTopics: ['Функции и графики', 'Системы линейных уравнений'] },
      { slotNumber: 16, label: 'Текстовая задача на движение или работу', part: 2, maxPoints: 2, preferOpen: true, preferredTopics: ['Системы линейных уравнений', 'Выражения и линейные уравнения', 'Квадратные уравнения'] },
    ],
  },

  vpr8: {
    exam: 'vpr8',
    title: 'ВПР · 8 класс',
    shortTitle: 'ВПР 8',
    grade: 8,
    group: 'vpr',
    description:
      'Всероссийская проверочная работа по математике за 8 класс: 17 заданий (60 минут, до 21 первичного балла).',
    bankTag: 'ВПР 8',
    tagAliases: ['впр 8', 'впр8', 'vpr8', 'vpr 8'],
    defaultMode: 'full',
    modes: [
      {
        mode: 'full',
        label: 'Полный вариант',
        description: '17 заданий проверочной работы за 8 класс',
        durationMinutes: 60,
        autoGradableOnly: false,
        maxSlotNumber: 17,
      },
    ],
    slots: [
      { slotNumber: 1, label: 'Вычисления с дробями', part: 1, maxPoints: 1, preferredTopics: ['Обыкновенные дроби', 'Десятичные дроби'] },
      { slotNumber: 2, label: 'Квадратное уравнение', part: 1, maxPoints: 1, preferredTopics: ['Квадратные уравнения'] },
      { slotNumber: 3, label: 'Текстовая задача на доли и части', part: 1, maxPoints: 1, preferredTopics: ['Отношения, пропорции и проценты', 'Выражения и линейные уравнения'] },
      { slotNumber: 4, label: 'Числовая прямая и неравенства', part: 1, maxPoints: 1, preferredTopics: ['Неравенства', 'Выражения и линейные уравнения'] },
      { slotNumber: 5, label: 'Линейная функция по графику', part: 1, maxPoints: 1, preferredTopics: ['Функции и графики'] },
      { slotNumber: 6, label: 'Анализ таблиц и диаграмм', part: 1, maxPoints: 1, preferredTopics: ['Случайные события и вероятность', 'Комбинаторика и вероятность', 'Выражения и линейные уравнения'] },
      { slotNumber: 7, label: 'Рациональные выражения и степени', part: 1, maxPoints: 1, preferredTopics: ['Степень с целым показателем', 'Рациональные дроби'] },
      { slotNumber: 8, label: 'Квадратные корни и иррациональные числа', part: 1, maxPoints: 1, preferredTopics: ['Квадратные корни'] },
      { slotNumber: 9, label: 'Упрощение алгебраического выражения', part: 1, maxPoints: 1, preferredTopics: ['Рациональные дроби', 'Квадратные уравнения', 'Основы теории делимости и многочлены'] },
      { slotNumber: 10, label: 'Теория вероятностей и статистика', part: 1, maxPoints: 1, preferredTopics: ['Случайные события и вероятность', 'Комбинаторика и вероятность', 'Графы'] },
      { slotNumber: 11, label: 'Проценты и сложные изменения', part: 1, maxPoints: 1, preferredTopics: ['Отношения, пропорции и проценты', 'Квадратные уравнения'] },
      { slotNumber: 12, label: 'Фигуры на квадратной решётке', part: 1, maxPoints: 1, isGeometry: true, preferredTopics: ['Тригонометрия прямоугольного треугольника', 'Четырёхугольники', 'Координаты и наглядная геометрия'] },
      { slotNumber: 13, label: 'Четырёхугольники и треугольники', part: 1, maxPoints: 1, isGeometry: true, preferredTopics: ['Четырёхугольники', 'Соотношения в треугольнике', 'Подобие треугольников'] },
      { slotNumber: 14, label: 'Анализ геометрических утверждений', part: 1, maxPoints: 1, isGeometry: true, preferredTopics: ['Окружность', 'Параллельные прямые', 'Четырёхугольники'] },
      { slotNumber: 15, label: 'Геометрическая задача на вычисление', part: 2, maxPoints: 2, preferOpen: true, isGeometry: true, preferredTopics: ['Четырёхугольники', 'Окружность', 'Соотношения в треугольнике'] },
      { slotNumber: 16, label: 'Текстовая задача с уравнением', part: 2, maxPoints: 2, preferOpen: true, preferredTopics: ['Квадратные уравнения', 'Выражения и линейные уравнения'] },
      { slotNumber: 17, label: 'Задача повышенной сложности', part: 2, maxPoints: 3, preferOpen: true, preferredTopics: ['Основы теории делимости и многочлены', 'Графы', 'Квадратные уравнения', 'Неравенства'] },
    ],
  },
};

function parseTagsColumn(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
  }
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
      }
    } catch {
      return [];
    }
  }
  return [];
}

function normalizeText(value: string | null | undefined): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\s+/g, ' ')
    .trim();
}

const ALL_EXAM_TAG_SET = new Set<string>(
  EXAM_KINDS.flatMap((k) => EXAM_BLUEPRINTS[k].tagAliases.map((a) => normalizeText(a))),
);

/**
 * Extracts an explicit FIPI task/slot number (`1..25`) from a bank row's tags,
 * `section_ref`, `exercise_number`, or `question.number`, while ignoring VPR grade
 * tags (`ВПР 5`) and topic ranges (`№1–5`, `№20–22`).
 */
export function extractExplicitSlotNumber(row: Pick<
  ExamBankMetaRow,
  'tags' | 'sectionRef' | 'exerciseNumber' | 'questionNumber'
>): number | null {
  const labeledPattern =
    /(?:^|[\s,;([{-])(?:тип|задание|№|slot[:\s]?)\s*(\d{1,2})(?!\s*[–—-]\s*\d)(?=$|[\s,;)\]}—–-])/iu;
  const bareIntPattern = /^\s*(\d{1,2})\s*$/;

  for (const rawTag of row.tags) {
    const tag = rawTag.trim();
    if (!tag || /^впр\s*\d$/iu.test(tag)) continue;
    const match = labeledPattern.exec(tag);
    if (match) {
      const num = Number(match[1]);
      if (Number.isInteger(num) && num >= 1 && num <= 25) return num;
    }
  }

  for (const field of [row.sectionRef, row.exerciseNumber, row.questionNumber]) {
    if (!field || !field.trim()) continue;
    const trimmed = field.trim();
    const labeled = labeledPattern.exec(trimmed);
    if (labeled) {
      const num = Number(labeled[1]);
      if (Number.isInteger(num) && num >= 1 && num <= 25) return num;
    }
    if (field === row.exerciseNumber || field === row.questionNumber) {
      const bare = bareIntPattern.exec(trimmed);
      if (bare) {
        const num = Number(bare[1]);
        if (Number.isInteger(num) && num >= 1 && num <= 25) return num;
      }
    }
  }

  return null;
}

export function rowMatchesExam(row: ExamBankMetaRow, blueprint: ExamBlueprint): boolean {
  const normTags = row.tags.map((t) => normalizeText(t));
  const aliasSet = new Set(blueprint.tagAliases.map((a) => normalizeText(a)));
  if (normTags.some((t) => aliasSet.has(t))) {
    return true;
  }

  // If the row is explicitly tagged for a different exam, do not cross-match via subject fallback.
  if (normTags.some((t) => ALL_EXAM_TAG_SET.has(t))) {
    return false;
  }

  const normSubject = normalizeText(row.subject);
  const normTopic = normalizeText(row.topic);

  if (blueprint.exam === 'oge' && normSubject === normalizeText('Подготовка к ОГЭ')) {
    return true;
  }
  if (blueprint.exam === 'ege_base' && normSubject === normalizeText('Подготовка к ЕГЭ')) {
    return normTopic === normalizeText('ЕГЭ Базовый уровень');
  }
  if (blueprint.exam === 'ege_profile' && normSubject === normalizeText('Подготовка к ЕГЭ')) {
    return normTopic !== normalizeText('ЕГЭ Базовый уровень');
  }

  return false;
}

/**
 * Deterministic PRNG (Mulberry32 seeded via SHA-256) for reproducible exam variants.
 */
function createSeededRng(seed: string): () => number {
  const digest = createHash('sha256').update(seed, 'utf8').digest();
  let state = digest.readUInt32BE(0) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seededShuffle<T>(items: readonly T[], rng: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function getModeSpec(blueprint: ExamBlueprint, requestedMode?: ExamMode): ExamModeSpec | null {
  const targetMode = requestedMode ?? blueprint.defaultMode;
  return blueprint.modes.find((m) => m.mode === targetMode) ?? null;
}

function getModeSlots(blueprint: ExamBlueprint, modeSpec: ExamModeSpec): ExamBlueprintSlot[] {
  return blueprint.slots.filter((slot) => slot.slotNumber <= modeSpec.maxSlotNumber);
}

interface AnnotatedRow {
  row: ExamBankMetaRow;
  explicitSlot: number | null;
  normTopic: string;
  isOpen: boolean;
}

function annotateRows(rows: readonly ExamBankMetaRow[]): AnnotatedRow[] {
  return [...rows]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((row) => ({
      row,
      explicitSlot: extractExplicitSlotNumber(row),
      normTopic: normalizeText(row.topic),
      isOpen: row.questionType === 'open',
    }));
}

function isPartCompatible(item: AnnotatedRow, slot: ExamBlueprintSlot, autoOnly: boolean): boolean {
  if (autoOnly) return !item.isOpen;
  if (slot.preferOpen) {
    return item.isOpen || item.row.difficulty >= (slot.minDifficulty ?? 4);
  }
  return !item.isOpen;
}

function matchesDifficultyPreference(item: AnnotatedRow, slot: ExamBlueprintSlot): boolean {
  if (slot.minDifficulty !== undefined && item.row.difficulty < slot.minDifficulty) return false;
  if (slot.maxDifficulty !== undefined && item.row.difficulty > slot.maxDifficulty) return false;
  return true;
}

function pickBestCandidate(
  candidates: readonly AnnotatedRow[],
  slot: ExamBlueprintSlot,
  rng: () => number,
): AnnotatedRow | null {
  if (candidates.length === 0) return null;
  const diffAligned = candidates.filter((c) => matchesDifficultyPreference(c, slot));
  const pool = diffAligned.length > 0 ? diffAligned : candidates;
  const shuffled = seededShuffle(pool, rng);
  return shuffled[0] ?? null;
}

/**
 * Pure deterministic FIPI exam variant assembler.
 * Never duplicates bank items, preserves ascending FIPI slot order, and gracefully handles
 * partial test banks with fewer items than the full blueprint.
 */
export function assembleExamVariant(
  exam: ExamKind,
  mode: ExamMode,
  examRows: readonly ExamBankMetaRow[],
  seed: string,
): AssembledExamPlan {
  const blueprint = EXAM_BLUEPRINTS[exam];
  const modeSpec = getModeSpec(blueprint, mode) ?? blueprint.modes[0];
  const activeSlots = getModeSlots(blueprint, modeSpec);
  const autoOnly = modeSpec.autoGradableOnly;
  const rng = createSeededRng(`${exam}:${modeSpec.mode}:${seed}`);

  const annotated = annotateRows(examRows);
  const usedIds = new Set<string>();
  const filled = new Map<number, SelectedExamSlot>();

  const claim = (
    slot: ExamBlueprintSlot,
    item: AnnotatedRow,
    matchQuality: SelectedExamSlot['matchQuality'],
  ) => {
    usedIds.add(item.row.id);
    filled.set(slot.slotNumber, { slot, row: item.row, matchQuality });
  };

  // Pass 1: Explicit FIPI slot number match (e.g. `Тип 15`, `Задание 15`, `№ 15`)
  for (const slot of activeSlots) {
    if (filled.has(slot.slotNumber)) continue;
    const exactAll = annotated.filter(
      (item) => !usedIds.has(item.row.id) && item.explicitSlot === slot.slotNumber,
    );
    if (exactAll.length === 0) continue;
    const partAligned = exactAll.filter((item) => isPartCompatible(item, slot, autoOnly));
    const chosen = pickBestCandidate(
      partAligned.length > 0 ? partAligned : autoOnly ? [] : exactAll,
      slot,
      rng,
    );
    if (chosen) claim(slot, chosen, 'slot');
  }

  // Pass 2: Exact canonical topic match (in blueprint priority order) + part compatibility
  for (const slot of activeSlots) {
    if (filled.has(slot.slotNumber)) continue;
    let chosen: AnnotatedRow | null = null;
    for (const rawTopic of slot.preferredTopics) {
      const targetTopic = normalizeText(rawTopic);
      const matches = annotated.filter(
        (item) =>
          !usedIds.has(item.row.id) &&
          item.normTopic === targetTopic &&
          isPartCompatible(item, slot, autoOnly),
      );
      if (matches.length > 0) {
        chosen = pickBestCandidate(matches, slot, rng);
        if (chosen) break;
      }
    }
    if (chosen) claim(slot, chosen, 'topic');
  }

  // Pass 3: Soft keyword / substring topic match + part compatibility
  for (const slot of activeSlots) {
    if (filled.has(slot.slotNumber)) continue;
    const slotKeywords = [
      ...(slot.keywords ?? []).map((kw) => normalizeText(kw)),
      ...slot.preferredTopics
        .flatMap((t) => normalizeText(t).split(/[^a-z0-9а-я]+/i))
        .filter((w) => w.length >= 5),
    ];
    const uniqueKeywords = [...new Set(slotKeywords)].filter(Boolean);
    if (uniqueKeywords.length === 0) continue;

    const matches = annotated.filter(
      (item) =>
        !usedIds.has(item.row.id) &&
        isPartCompatible(item, slot, autoOnly) &&
        uniqueKeywords.some((kw) => item.normTopic.includes(kw)),
    );
    const chosen = pickBestCandidate(matches, slot, rng);
    if (chosen) claim(slot, chosen, 'keyword');
  }

  // Pass 4: Part-compatible exam pool fallback (preserves Part 1 auto / Part 2 open discipline)
  for (const slot of activeSlots) {
    if (filled.has(slot.slotNumber)) continue;
    const matches = annotated.filter(
      (item) => !usedIds.has(item.row.id) && isPartCompatible(item, slot, autoOnly),
    );
    const chosen = pickBestCandidate(matches, slot, rng);
    if (chosen) claim(slot, chosen, 'fallback');
  }

  // Pass 5: Graceful fallback for small/unbalanced test DBs
  const hasAnyAutoInPool = annotated.some((item) => !item.isOpen);
  for (const slot of activeSlots) {
    if (filled.has(slot.slotNumber)) continue;
    // Keep auto-only Part 1 strictly auto-gradable whenever the pool contains auto-gradable items.
    if (autoOnly && hasAnyAutoInPool) continue;
    const matches = annotated.filter((item) => !usedIds.has(item.row.id));
    const chosen = pickBestCandidate(matches, slot, rng);
    if (chosen) claim(slot, chosen, 'fallback');
  }

  const selected = [...filled.values()].sort((a, b) => a.slot.slotNumber - b.slot.slotNumber);
  const slotsMatched = selected.filter((entry) => entry.matchQuality !== 'fallback').length;

  return {
    exam,
    mode: modeSpec.mode,
    seed,
    totalSlots: activeSlots.length,
    slotsMatched,
    selected,
  };
}

/**
 * Pure catalog builder computing live slot availability counts for every FIPI exam track.
 */
export function buildExamCatalogFromRows(allRows: readonly ExamBankMetaRow[]): ExamCatalogTrack[] {
  return EXAM_KINDS.map((exam) => {
    const blueprint = EXAM_BLUEPRINTS[exam];
    const pool = allRows.filter((row) => rowMatchesExam(row, blueprint));
    const modes: ExamModeAvailability[] = blueprint.modes.map((modeSpec) => {
      const activeSlots = getModeSlots(blueprint, modeSpec);
      const maxPrimaryScore = activeSlots.reduce((sum, s) => sum + s.maxPoints, 0);
      const modePool = modeSpec.autoGradableOnly
        ? pool.filter((r) => r.questionType !== 'open')
        : pool;
      const previewPlan =
        pool.length > 0 ? assembleExamVariant(exam, modeSpec.mode, pool, 'catalog-probe') : null;
      return {
        mode: modeSpec.mode,
        label: modeSpec.label,
        description: modeSpec.description,
        slotCount: activeSlots.length,
        durationMinutes: modeSpec.durationMinutes,
        maxPrimaryScore,
        availableQuestions: modePool.length,
        matchedSlots: previewPlan ? previewPlan.selected.length : 0,
        autoGradableOnly: modeSpec.autoGradableOnly,
      };
    });

    return {
      exam,
      title: blueprint.title,
      shortTitle: blueprint.shortTitle,
      grade: blueprint.grade,
      group: blueprint.group,
      description: blueprint.description,
      bankTag: blueprint.bankTag,
      defaultMode: blueprint.defaultMode,
      availableQuestions: pool.length,
      modes,
      scoringScale: EXAM_SCORING_SCALES[exam],
    };
  });
}

async function fetchExamBankMetadata(sql: SqlClient): Promise<ExamBankMetaRow[]> {
  const rows = await sql<{
    id: string;
    topic: string | null;
    grade: number | null;
    subject: string | null;
    tags: unknown;
    difficulty: number | null;
    section_ref: string | null;
    exercise_number: string | null;
    question_type: string | null;
    question_number: string | null;
  }>`
    SELECT
      id,
      topic,
      grade,
      subject,
      tags,
      difficulty,
      section_ref,
      exercise_number,
      COALESCE(question->>'type', '') AS question_type,
      COALESCE(question->>'number', '') AS question_number
    FROM question_bank
    WHERE (tags IS NOT NULL AND jsonb_typeof(tags) = 'array' AND jsonb_array_length(tags) > 0)
       OR subject IN ('Подготовка к ОГЭ', 'Подготовка к ЕГЭ')
    ORDER BY id ASC
  `;

  return rows.map((row) => ({
    id: String(row.id),
    topic: typeof row.topic === 'string' ? row.topic : '',
    grade: typeof row.grade === 'number' ? row.grade : null,
    subject: typeof row.subject === 'string' ? row.subject : '',
    tags: parseTagsColumn(row.tags),
    difficulty: typeof row.difficulty === 'number' && Number.isFinite(row.difficulty) ? row.difficulty : 2,
    sectionRef: typeof row.section_ref === 'string' ? row.section_ref : null,
    exerciseNumber: typeof row.exercise_number === 'string' ? row.exercise_number : null,
    questionType: typeof row.question_type === 'string' ? row.question_type : '',
    questionNumber: typeof row.question_number === 'string' ? row.question_number : '',
  }));
}

function copyLeafForExam(
  q: DbRow,
  id: string,
  fallbackTopic: string,
  slot: ExamBlueprintSlot,
  isTopLevel: boolean,
): LeafQuestion {
  const topic =
    typeof q.topic === 'string' && q.topic.trim()
      ? q.topic.trim().slice(0, 60)
      : fallbackTopic || 'Без темы';

  const existingMaxPoints =
    typeof q.maxPoints === 'number' && Number.isInteger(q.maxPoints) && q.maxPoints >= 1
      ? q.maxPoints
      : undefined;
  const resolvedMaxPoints =
    q.type === 'open' ? existingMaxPoints ?? slot.maxPoints : existingMaxPoints;

  return {
    id,
    type: q.type,
    topic,
    prompt: q.prompt,
    ...(isTopLevel
      ? { number: String(slot.slotNumber) }
      : typeof q.number === 'string' && q.number.trim()
        ? { number: q.number.trim() }
        : {}),
    ...(Array.isArray(q.options) ? { options: q.options } : {}),
    ...(Array.isArray(q.left) ? { left: q.left } : {}),
    ...(Array.isArray(q.right) ? { right: q.right } : {}),
    ...(q.visual && typeof q.visual === 'object' && !Array.isArray(q.visual) ? { visual: q.visual } : {}),
    ...(typeof q.solution === 'string' && q.solution.trim() ? { solution: q.solution } : {}),
    ...(q.answer !== undefined ? { answer: q.answer } : {}),
    ...(typeof q.correct === 'string' && q.correct.trim() ? { correct: q.correct } : {}),
    ...(typeof q.hint === 'string' && q.hint.trim() ? { hint: q.hint.trim() } : {}),
    ...(typeof q.rubric === 'string' && q.rubric.trim() ? { rubric: q.rubric.trim() } : {}),
    ...(typeof q.modelAnswer === 'string' && q.modelAnswer.trim()
      ? { modelAnswer: q.modelAnswer.trim() }
      : {}),
    ...(resolvedMaxPoints !== undefined ? { maxPoints: resolvedMaxPoints } : {}),
    ...(typeof q.placeholder === 'string' && q.placeholder.trim()
      ? { placeholder: q.placeholder.trim() }
      : {}),
    ...(Array.isArray(q.variables) && q.variables.length > 0 ? { variables: q.variables } : {}),
  } as LeafQuestion;
}

function formatDurationRu(minutes: number): string {
  if (minutes < 60) return `${minutes} мин`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h} ч` : `${h} ч ${m} мин`;
}

export interface GenerateExamVariantResultSuccess {
  ok: true;
  assignmentId: string;
  homeworkId: string;
  title: string;
  exam: ExamKind;
  mode: ExamMode;
  seed: string;
  durationMinutes: number;
  questionCount: number;
  totalSlots: number;
  slotsMatched: number;
  maxPrimaryScore: number;
  scoringScale: ExamScoringScale;
}

export type GenerateExamVariantResult =
  | GenerateExamVariantResultSuccess
  | { ok: false; status: 400 | 404 | 500; error: string };

/**
 * Generates and persists a strictly private exam assignment for `userId`
 * using the safe `prac-exam-*` + `source_kind = 'fsrs_practice'` pipeline.
 */
export async function generateExamVariantForUser(
  sql: SqlClient,
  userId: string,
  options: {
    exam: ExamKind;
    mode?: ExamMode;
    seed?: string;
    starterBankPath?: string;
  },
): Promise<GenerateExamVariantResult> {
  const blueprint = EXAM_BLUEPRINTS[options.exam];
  if (!blueprint) {
    return { ok: false, status: 400, error: 'Неизвестный экзамен' };
  }

  const modeSpec = getModeSpec(blueprint, options.mode);
  if (!modeSpec) {
    return { ok: false, status: 400, error: 'Для выбранного экзамена этот режим недоступен' };
  }

  await seedStarterBankIfEmpty(
    sql,
    options.starterBankPath !== undefined ? { bankPath: options.starterBankPath } : {},
  );

  const allMeta = await fetchExamBankMetadata(sql);
  const examPool = allMeta.filter((row) => rowMatchesExam(row, blueprint));
  if (examPool.length === 0) {
    return {
      ok: false,
      status: 404,
      error: `В банке заданий пока нет задач для «${blueprint.title}»`,
    };
  }

  const rawSeed = typeof options.seed === 'string' ? options.seed.trim() : '';
  const seed = rawSeed || randomBytes(4).toString('hex');

  const plan = assembleExamVariant(options.exam, modeSpec.mode, examPool, seed);
  if (plan.selected.length === 0) {
    return {
      ok: false,
      status: 404,
      error: `Не удалось подобрать задания для варианта «${blueprint.title}»`,
    };
  }

  const selectedIds = plan.selected.map((item) => item.row.id);
  const fullRows = await sql<{ id: string; topic: string | null; question: DbRow }>`
    SELECT id, topic, question
    FROM question_bank
    WHERE id = ANY(${selectedIds}::text[])
  `;
  const byId = new Map<string, { id: string; topic: string; question: DbRow }>();
  for (const row of fullRows) {
    byId.set(String(row.id), {
      id: String(row.id),
      topic: typeof row.topic === 'string' ? row.topic : '',
      question: row.question || {},
    });
  }

  const bankItemIds: Record<string, string> = {};
  const slotMap: Record<string, { slotNumber: number; label: string; isGeometry: boolean; maxPoints: number }> = {};
  const questions: HomeworkQuestion[] = [];

  for (const entry of plan.selected) {
    const full = byId.get(entry.row.id);
    if (!full) continue;
    const q = full.question;
    const fallbackTopic = full.topic || entry.row.topic || 'Без темы';
    const qId = `q${entry.slot.slotNumber}`;
    bankItemIds[qId] = full.id;
    slotMap[qId] = {
      slotNumber: entry.slot.slotNumber,
      label: entry.slot.label,
      isGeometry: Boolean(entry.slot.isGeometry),
      maxPoints: entry.slot.maxPoints,
    };

    if (isQuestionGroup(q)) {
      const rawSubs = Array.isArray(q.subquestions) ? q.subquestions : [];
      questions.push({
        id: qId,
        type: 'group',
        number: String(entry.slot.slotNumber),
        topic:
          typeof q.topic === 'string' && q.topic.trim()
            ? q.topic.trim().slice(0, 60)
            : fallbackTopic.slice(0, 60),
        prompt: q.prompt,
        ...(typeof q.hint === 'string' && q.hint.trim() ? { hint: q.hint.trim() } : {}),
        ...(q.visual && typeof q.visual === 'object' && !Array.isArray(q.visual) ? { visual: q.visual } : {}),
        ...(typeof q.solution === 'string' && q.solution.trim() ? { solution: q.solution } : {}),
        subquestions: rawSubs.map((sub: DbRow, subIdx: number) => {
          const subId = `${qId}_${subIdx + 1}`;
          bankItemIds[subId] = full.id;
          return copyLeafForExam(sub || {}, subId, fallbackTopic, entry.slot, false);
        }),
      });
    } else {
      questions.push(copyLeafForExam(q, qId, fallbackTopic, entry.slot, true));
    }
  }

  if (questions.length === 0) {
    return { ok: false, status: 404, error: 'Не удалось собрать задания для выбранного варианта' };
  }

  const maxPrimaryScore = plan.selected.reduce((sum, entry) => sum + entry.slot.maxPoints, 0);
  const shortSeedLabel = seed.slice(0, 12);
  const title =
    blueprint.modes.length > 1
      ? `${blueprint.title} · ${modeSpec.label} (${shortSeedLabel})`.slice(0, 160)
      : `${blueprint.title} · Вариант (${shortSeedLabel})`.slice(0, 160);
  const description = `Тренировочный вариант по структуре ФИПИ: ${questions.length} из ${plan.totalSlots} заданий, рекомендуемое время ${formatDurationRu(modeSpec.durationMinutes)}. ${EXAM_SCORING_SCALES[options.exam].note}`;

  const hwData = {
    title,
    description,
    questions,
    practiceMeta: {
      lessonId: null,
      lessonTitle: null,
      requestedTopics: [blueprint.bankTag],
      bankItemIds,
    },
    examMeta: {
      exam: options.exam,
      mode: modeSpec.mode,
      seed,
      durationMinutes: modeSpec.durationMinutes,
      totalSlots: plan.totalSlots,
      slotsMatched: plan.slotsMatched,
      maxPrimaryScore,
      slots: slotMap,
    },
  };

  const validationError = validateHomework(hwData);
  if (validationError) {
    return { ok: false, status: 500, error: validationError };
  }

  const flatLeaves = flattenQuestions(questions);
  const hasOpen = flatLeaves.some((q) => q.type === 'open');
  const hasAuto = flatLeaves.some((q) => q.type !== 'open');
  const gradingMode = hasOpen && hasAuto ? 'mixed' : hasOpen ? 'manual' : 'auto';

  // Prefix with `prac-` so the personal exam is hidden from public /api/homeworks catalogs
  // and strictly scoped to the owning student's assignment.
  const homeworkId = `prac-exam-${randomBytes(8).toString('hex')}`;
  const assignmentId = randomUUID();

  await runInTx(sql, async (txSql) => {
    await txSql`
      INSERT INTO homework (id, title, data, grading_mode, allow_attachments, created_by)
      VALUES (${homeworkId}, ${title}, ${JSON.stringify(hwData)}::jsonb, ${gradingMode}, ${hasOpen}, ${userId})
    `;
    await txSql`
      INSERT INTO assignments (
        id, student_id, homework_id, teacher_id, title_override,
        max_attempts, status, show_answers_after_review, source_kind
      )
      VALUES (
        ${assignmentId},
        ${userId},
        ${homeworkId},
        ${null},
        ${''},
        3,
        'todo',
        true,
        'fsrs_practice'
      )
    `;
  });

  return {
    ok: true,
    assignmentId,
    homeworkId,
    title,
    exam: options.exam,
    mode: modeSpec.mode,
    seed,
    durationMinutes: modeSpec.durationMinutes,
    questionCount: questions.length,
    totalSlots: plan.totalSlots,
    slotsMatched: plan.slotsMatched,
    maxPrimaryScore,
    scoringScale: EXAM_SCORING_SCALES[options.exam],
  };
}

export function registerExamVariantRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, auth } = deps;
  const { requireUser } = auth;
  const examGenerateLimiter = rateLimit({ windowMs: 5 * 60_000, max: 30 });

  const examsRouter = createOpenApiSubApp()
    .openapi({ ...getExamCatalogRoute, middleware: requireUser }, async (c) => {
      const user = c.get('user');
      if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);

      await seedStarterBankIfEmpty(
        sql,
        deps.starterBankPath !== undefined ? { bankPath: deps.starterBankPath } : {},
      );
      const metaRows = await fetchExamBankMetadata(sql);
      const exams = buildExamCatalogFromRows(metaRows);
      return c.json({ exams }, 200);
    })
    .openapi(
      { ...generateExamVariantRoute, middleware: [examGenerateLimiter, requireUser] },
      async (c) => {
        const user = c.get('user');
        if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);

        const body = c.req.valid('json');
        const result = await generateExamVariantForUser(sql, user.id, {
          exam: body.exam,
          mode: body.mode,
          seed: body.seed,
          starterBankPath: deps.starterBankPath,
        });

        if (!result.ok) {
          return c.json({ error: result.error }, result.status === 500 ? 400 : result.status);
        }

        return c.json(result, 201);
      },
    );

  const _assertExamsContract: AssertSatisfies<
    ExtractHonoSchema<typeof examsRouter>,
    ExtractHonoSchema<ExamsRpcApp>
  > = true;
  void _assertExamsContract;

  app.route('/', examsRouter);
}
