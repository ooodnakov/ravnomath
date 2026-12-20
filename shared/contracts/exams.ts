import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import {
  CommonErrorResponses,
  ErrorSchema,
  StaffSecurity,
  jsonBody,
  jsonContent,
} from './common.ts';

export const EXAM_KINDS = [
  'oge',
  'ege_profile',
  'ege_base',
  'vpr5',
  'vpr6',
  'vpr7',
  'vpr8',
] as const;

export const ExamKindSchema = z.enum(EXAM_KINDS).openapi('ExamKind');
export type ExamKind = z.infer<typeof ExamKindSchema>;

export const EXAM_MODES = ['part1', 'full'] as const;
export const ExamModeSchema = z.enum(EXAM_MODES).openapi('ExamMode');
export type ExamMode = z.infer<typeof ExamModeSchema>;

export const ExamGroupSchema = z.enum(['oge', 'ege', 'vpr']).openapi('ExamGroup');
export type ExamGroup = z.infer<typeof ExamGroupSchema>;

export const ExamGradeThresholdSchema = z
  .object({
    grade: z.number().int().min(2).max(5),
    minPrimary: z.number().int().nonnegative(),
    maxPrimary: z.number().int().nonnegative(),
    label: z.string(),
  })
  .openapi('ExamGradeThreshold');

export type ExamGradeThreshold = z.infer<typeof ExamGradeThresholdSchema>;

export const ExamTestScorePointSchema = z
  .object({
    primary: z.number().int().nonnegative(),
    testScore: z.number().int().min(0).max(100),
  })
  .openapi('ExamTestScorePoint');

export type ExamTestScorePoint = z.infer<typeof ExamTestScorePointSchema>;

export const ExamScoringScaleSchema = z
  .object({
    kind: z.enum(['grade_5', 'test_100']),
    maxPrimaryScore: z.number().int().positive(),
    minPassPrimary: z.number().int().nonnegative(),
    minPassTestScore: z.number().int().min(0).max(100).optional(),
    universityPassPrimary: z.number().int().nonnegative().optional(),
    universityPassTestScore: z.number().int().min(0).max(100).optional(),
    geometryMinPrimary: z.number().int().nonnegative().optional(),
    note: z.string(),
    gradeThresholds: z.array(ExamGradeThresholdSchema).optional(),
    testScoreTable: z.array(ExamTestScorePointSchema).optional(),
  })
  .openapi('ExamScoringScale');

export type ExamScoringScale = z.infer<typeof ExamScoringScaleSchema>;

export interface ExamScoreConversionResult {
  exam: ExamKind;
  primaryScore: number;
  maxPrimaryScore: number;
  scaleKind: 'grade_5' | 'test_100';
  grade: number | null;
  testScore: number | null;
  passed: boolean;
  geometryPrimaryScore: number | null;
  geometryThresholdMet: boolean | null;
  summary: string;
}

export const ExamModeAvailabilitySchema = z
  .object({
    mode: ExamModeSchema,
    label: z.string(),
    description: z.string(),
    slotCount: z.number().int().positive(),
    durationMinutes: z.number().int().positive(),
    maxPrimaryScore: z.number().int().positive(),
    availableQuestions: z.number().int().nonnegative(),
    matchedSlots: z.number().int().nonnegative(),
    autoGradableOnly: z.boolean(),
  })
  .openapi('ExamModeAvailability');

export type ExamModeAvailability = z.infer<typeof ExamModeAvailabilitySchema>;

export const ExamCatalogTrackSchema = z
  .object({
    exam: ExamKindSchema,
    title: z.string(),
    shortTitle: z.string(),
    grade: z.number().int().min(5).max(11),
    group: ExamGroupSchema,
    description: z.string(),
    bankTag: z.string(),
    defaultMode: ExamModeSchema,
    availableQuestions: z.number().int().nonnegative(),
    modes: z.array(ExamModeAvailabilitySchema),
    scoringScale: ExamScoringScaleSchema,
  })
  .openapi('ExamCatalogTrack');

export type ExamCatalogTrack = z.infer<typeof ExamCatalogTrackSchema>;

export const ExamCatalogResponseSchema = z
  .object({
    exams: z.array(ExamCatalogTrackSchema),
  })
  .openapi('ExamCatalogResponse');

export type ExamCatalogResponse = z.infer<typeof ExamCatalogResponseSchema>;

export const GenerateExamBodySchema = z
  .object({
    exam: ExamKindSchema,
    mode: ExamModeSchema.optional(),
    seed: z
      .string()
      .trim()
      .max(80, 'Параметр seed не должен превышать 80 символов')
      .optional(),
  })
  .openapi('GenerateExamBody');

export type GenerateExamBody = z.infer<typeof GenerateExamBodySchema>;

export const GenerateExamResponseSchema = z
  .object({
    ok: z.literal(true),
    assignmentId: z.string(),
    homeworkId: z.string(),
    title: z.string(),
    exam: ExamKindSchema,
    mode: ExamModeSchema,
    seed: z.string(),
    durationMinutes: z.number().int().positive(),
    questionCount: z.number().int().positive(),
    totalSlots: z.number().int().positive(),
    slotsMatched: z.number().int().nonnegative(),
    maxPrimaryScore: z.number().int().positive(),
    scoringScale: ExamScoringScaleSchema,
  })
  .openapi('GenerateExamResponse');

export type GenerateExamResponse = z.infer<typeof GenerateExamResponseSchema>;

/**
 * Official FIPI / Rosobrnadzor primary-to-test score conversion table
 * for EGE Mathematics Profile (0..32 primary -> 0..100 test points).
 */
export const EGE_PROFILE_PRIMARY_TO_TEST_SCORE: readonly number[] = [
  0, // 0
  6, // 1
  11, // 2
  17, // 3
  22, // 4
  27, // 5 (school certificate threshold)
  34, // 6
  40, // 7 (university admission minimum)
  46, // 8
  52, // 9
  58, // 10
  64, // 11
  70, // 12 (all of Part 1)
  72, // 13
  74, // 14
  76, // 15
  78, // 16
  80, // 17
  82, // 18
  84, // 19
  86, // 20
  88, // 21
  90, // 22
  92, // 23
  94, // 24
  95, // 25
  96, // 26
  97, // 27
  98, // 28
  99, // 29
  100, // 30
  100, // 31
  100, // 32
];

export const EXAM_SCORING_SCALES: Readonly<Record<ExamKind, ExamScoringScale>> = {
  oge: {
    kind: 'grade_5',
    maxPrimaryScore: 31,
    minPassPrimary: 8,
    geometryMinPrimary: 2,
    note: 'Шкала ОГЭ (максимум 31 первичный балл): «3» от 8, «4» от 15, «5» от 22 при условии не менее 2 баллов по геометрии (задания № 15–19 и № 23–25).',
    gradeThresholds: [
      { grade: 2, minPrimary: 0, maxPrimary: 7, label: '0–7 баллов (или менее 2 по геометрии)' },
      { grade: 3, minPrimary: 8, maxPrimary: 14, label: '8–14 баллов (и от 2 по геометрии)' },
      { grade: 4, minPrimary: 15, maxPrimary: 21, label: '15–21 балл (и от 2 по геометрии)' },
      { grade: 5, minPrimary: 22, maxPrimary: 31, label: '22–31 балл (и от 2 по геометрии)' },
    ],
  },
  ege_profile: {
    kind: 'test_100',
    maxPrimaryScore: 32,
    minPassPrimary: 5,
    minPassTestScore: 27,
    universityPassPrimary: 7,
    universityPassTestScore: 40,
    note: 'Шкала ЕГЭ Профиль (0–32 первичных → 0–100 тестовых): порог аттестата 5 первичных (27 тестовых), минимум для вуза 7 первичных (40 тестовых), вся первая часть (12 первичных) даёт 70 тестовых баллов.',
    testScoreTable: EGE_PROFILE_PRIMARY_TO_TEST_SCORE.map((testScore, primary) => ({
      primary,
      testScore,
    })),
  },
  ege_base: {
    kind: 'grade_5',
    maxPrimaryScore: 21,
    minPassPrimary: 7,
    note: 'Шкала ЕГЭ База (максимум 21 первичный балл): «3» от 7, «4» от 12, «5» от 17 баллов.',
    gradeThresholds: [
      { grade: 2, minPrimary: 0, maxPrimary: 6, label: '0–6 баллов' },
      { grade: 3, minPrimary: 7, maxPrimary: 11, label: '7–11 баллов' },
      { grade: 4, minPrimary: 12, maxPrimary: 16, label: '12–16 баллов' },
      { grade: 5, minPrimary: 17, maxPrimary: 21, label: '17–21 балл' },
    ],
  },
  vpr5: {
    kind: 'grade_5',
    maxPrimaryScore: 20,
    minPassPrimary: 7,
    note: 'Шкала ВПР 5 класс (максимум 20 первичных баллов): «3» от 7, «4» от 11, «5» от 15 баллов.',
    gradeThresholds: [
      { grade: 2, minPrimary: 0, maxPrimary: 6, label: '0–6 баллов' },
      { grade: 3, minPrimary: 7, maxPrimary: 10, label: '7–10 баллов' },
      { grade: 4, minPrimary: 11, maxPrimary: 14, label: '11–14 баллов' },
      { grade: 5, minPrimary: 15, maxPrimary: 20, label: '15–20 баллов' },
    ],
  },
  vpr6: {
    kind: 'grade_5',
    maxPrimaryScore: 16,
    minPassPrimary: 6,
    note: 'Шкала ВПР 6 класс (максимум 16 первичных баллов): «3» от 6, «4» от 9, «5» от 13 баллов.',
    gradeThresholds: [
      { grade: 2, minPrimary: 0, maxPrimary: 5, label: '0–5 баллов' },
      { grade: 3, minPrimary: 6, maxPrimary: 8, label: '6–8 баллов' },
      { grade: 4, minPrimary: 9, maxPrimary: 12, label: '9–12 баллов' },
      { grade: 5, minPrimary: 13, maxPrimary: 16, label: '13–16 баллов' },
    ],
  },
  vpr7: {
    kind: 'grade_5',
    maxPrimaryScore: 19,
    minPassPrimary: 7,
    note: 'Шкала ВПР 7 класс (максимум 19 первичных баллов): «3» от 7, «4» от 11, «5» от 15 баллов.',
    gradeThresholds: [
      { grade: 2, minPrimary: 0, maxPrimary: 6, label: '0–6 баллов' },
      { grade: 3, minPrimary: 7, maxPrimary: 10, label: '7–10 баллов' },
      { grade: 4, minPrimary: 11, maxPrimary: 14, label: '11–14 баллов' },
      { grade: 5, minPrimary: 15, maxPrimary: 19, label: '15–19 баллов' },
    ],
  },
  vpr8: {
    kind: 'grade_5',
    maxPrimaryScore: 21,
    minPassPrimary: 8,
    note: 'Шкала ВПР 8 класс (максимум 21 первичный балл): «3» от 8, «4» от 12, «5» от 17 баллов.',
    gradeThresholds: [
      { grade: 2, minPrimary: 0, maxPrimary: 7, label: '0–7 баллов' },
      { grade: 3, minPrimary: 8, maxPrimary: 11, label: '8–11 баллов' },
      { grade: 4, minPrimary: 12, maxPrimary: 16, label: '12–16 баллов' },
      { grade: 5, minPrimary: 17, maxPrimary: 21, label: '17–21 балл' },
    ],
  },
};

function clampInt(raw: number, min: number, max: number): number {
  if (raw === Infinity) return max;
  if (!Number.isFinite(raw)) return min;
  return Math.max(min, Math.min(max, Math.round(raw)));
}

/**
 * Pure official FIPI / FIOKO primary score converter for OGE, EGE Profile, EGE Base, and VPR 5-8.
 * For OGE, passing `geometryPrimaryScore` enforces the mandatory minimum of 2 geometry points.
 */
export function convertExamScore(
  exam: ExamKind,
  primaryScore: number,
  geometryPrimaryScore?: number,
): ExamScoreConversionResult {
  const scale = EXAM_SCORING_SCALES[exam];
  const clampedPrimary = clampInt(primaryScore, 0, scale.maxPrimaryScore);

  if (scale.kind === 'test_100') {
    const testScore =
      EGE_PROFILE_PRIMARY_TO_TEST_SCORE[clampedPrimary] ??
      EGE_PROFILE_PRIMARY_TO_TEST_SCORE[EGE_PROFILE_PRIMARY_TO_TEST_SCORE.length - 1];
    const passed = clampedPrimary >= scale.minPassPrimary;
    const univMin = scale.universityPassPrimary ?? scale.minPassPrimary;
    const summary = !passed
      ? `${testScore} тестовых баллов (ниже минимального порога ${scale.minPassTestScore ?? 27})`
      : clampedPrimary < univMin
        ? `${testScore} тестовых баллов (порог аттестата пройден, для вуза нужно от ${scale.universityPassTestScore ?? 40})`
        : `${testScore} тестовых баллов из 100`;

    return {
      exam,
      primaryScore: clampedPrimary,
      maxPrimaryScore: scale.maxPrimaryScore,
      scaleKind: 'test_100',
      grade: null,
      testScore,
      passed,
      geometryPrimaryScore: null,
      geometryThresholdMet: null,
      summary,
    };
  }

  const thresholds = scale.gradeThresholds ?? [];
  let grade = 2;
  for (const band of thresholds) {
    if (clampedPrimary >= band.minPrimary && clampedPrimary <= band.maxPrimary) {
      grade = band.grade;
      break;
    }
  }

  let normalizedGeom: number | null = null;
  let geometryThresholdMet: boolean | null = null;
  const geomMin = scale.geometryMinPrimary;

  if (typeof geomMin === 'number' && geomMin > 0 && geometryPrimaryScore !== undefined) {
    normalizedGeom = clampInt(geometryPrimaryScore, 0, scale.maxPrimaryScore);
    geometryThresholdMet = normalizedGeom >= geomMin;
    if (!geometryThresholdMet) {
      grade = 2;
    }
  }

  const passed = grade >= 3;
  let summary = `Оценка ${grade} (${clampedPrimary} из ${scale.maxPrimaryScore} первичных)`;
  if (typeof geomMin === 'number' && geomMin > 0) {
    if (geometryThresholdMet === false) {
      summary = `Оценка 2 (${clampedPrimary} из ${scale.maxPrimaryScore} первичных; не выполнен порог по геометрии: нужно от ${geomMin})`;
    } else if (geometryThresholdMet === null && passed) {
      summary = `Оценка ${grade} (${clampedPrimary} из ${scale.maxPrimaryScore} первичных; с учётом порога не менее ${geomMin} по геометрии)`;
    }
  }

  return {
    exam,
    primaryScore: clampedPrimary,
    maxPrimaryScore: scale.maxPrimaryScore,
    scaleKind: 'grade_5',
    grade,
    testScore: null,
    passed,
    geometryPrimaryScore: normalizedGeom,
    geometryThresholdMet,
    summary,
  };
}

export const getExamCatalogRoute = createRoute({
  method: 'get',
  path: '/api/me/exams/catalog',
  tags: ['Exams'],
  summary: 'Каталог доступных экзаменационных вариантов ФИПИ (ОГЭ, ЕГЭ, ВПР)',
  security: StaffSecurity,
  responses: {
    200: jsonContent(ExamCatalogResponseSchema, 'Список экзаменов и доступность слотов'),
    401: CommonErrorResponses[401],
  },
});

export const generateExamVariantRoute = createRoute({
  method: 'post',
  path: '/api/me/exams/generate',
  tags: ['Exams'],
  summary: 'Собрать персональный тренировочный вариант ОГЭ, ЕГЭ или ВПР',
  security: StaffSecurity,
  request: {
    body: jsonBody(GenerateExamBodySchema, 'Параметры генерации экзаменационного варианта'),
  },
  responses: {
    201: jsonContent(GenerateExamResponseSchema, 'Персональный вариант создан'),
    400: CommonErrorResponses[400],
    401: CommonErrorResponses[401],
    404: CommonErrorResponses[404],
    429: jsonContent(ErrorSchema, 'Слишком много запросов на генерацию'),
  },
});

function _rpcContract() {
  return new OpenAPIHono()
    .openapi(getExamCatalogRoute, null as never)
    .openapi(generateExamVariantRoute, null as never);
}

export type ExamsRpcApp = ReturnType<typeof _rpcContract>;
