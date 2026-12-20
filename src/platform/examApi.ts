import type {
  ExamCatalogResponse,
  ExamCatalogTrack,
  ExamGradeThreshold,
  ExamGroup,
  ExamKind,
  ExamMode,
  ExamModeAvailability,
  ExamScoreConversionResult,
  ExamScoringScale,
  ExamTestScorePoint,
  GenerateExamBody,
  GenerateExamResponse,
} from '../../shared/contracts/exams.ts';
import { ApiError, asArray, asBoolean, asNumber, asRecord, asString, httpJson } from '../http';

export { ApiError };
export type {
  ExamCatalogResponse,
  ExamCatalogTrack,
  ExamGradeThreshold,
  ExamGroup,
  ExamKind,
  ExamMode,
  ExamModeAvailability,
  ExamScoreConversionResult,
  ExamScoringScale,
  ExamTestScorePoint,
  GenerateExamBody,
  GenerateExamResponse,
};

/**
 * Official FIPI primary-to-test score conversion table for EGE Profile (0..32 -> 0..100).
 * Kept dependency-free on the client so Vite never bundles server Zod/OpenAPI contracts.
 */
export const EGE_PROFILE_PRIMARY_TO_TEST_SCORE: readonly number[] = [
  0, 6, 11, 17, 22, 27, 34, 40, 46, 52, 58, 64, 70, 72, 74, 76, 78, 80, 82, 84, 86, 88, 90, 92,
  94, 95, 96, 97, 98, 99, 100, 100, 100,
];

const CLIENT_GRADE_BANDS: Readonly<
  Record<
    Exclude<ExamKind, 'ege_profile'>,
    {
      maxPrimaryScore: number;
      geometryMinPrimary?: number;
      thresholds: readonly { grade: number; min: number; max: number }[];
    }
  >
> = {
  oge: {
    maxPrimaryScore: 31,
    geometryMinPrimary: 2,
    thresholds: [
      { grade: 2, min: 0, max: 7 },
      { grade: 3, min: 8, max: 14 },
      { grade: 4, min: 15, max: 21 },
      { grade: 5, min: 22, max: 31 },
    ],
  },
  ege_base: {
    maxPrimaryScore: 21,
    thresholds: [
      { grade: 2, min: 0, max: 6 },
      { grade: 3, min: 7, max: 11 },
      { grade: 4, min: 12, max: 16 },
      { grade: 5, min: 17, max: 21 },
    ],
  },
  vpr5: {
    maxPrimaryScore: 20,
    thresholds: [
      { grade: 2, min: 0, max: 6 },
      { grade: 3, min: 7, max: 10 },
      { grade: 4, min: 11, max: 14 },
      { grade: 5, min: 15, max: 20 },
    ],
  },
  vpr6: {
    maxPrimaryScore: 16,
    thresholds: [
      { grade: 2, min: 0, max: 5 },
      { grade: 3, min: 6, max: 8 },
      { grade: 4, min: 9, max: 12 },
      { grade: 5, min: 13, max: 16 },
    ],
  },
  vpr7: {
    maxPrimaryScore: 19,
    thresholds: [
      { grade: 2, min: 0, max: 6 },
      { grade: 3, min: 7, max: 10 },
      { grade: 4, min: 11, max: 14 },
      { grade: 5, min: 15, max: 19 },
    ],
  },
  vpr8: {
    maxPrimaryScore: 21,
    thresholds: [
      { grade: 2, min: 0, max: 7 },
      { grade: 3, min: 8, max: 11 },
      { grade: 4, min: 12, max: 16 },
      { grade: 5, min: 17, max: 21 },
    ],
  },
};

function clampInt(raw: number, min: number, max: number): number {
  if (raw === Infinity) return max;
  if (!Number.isFinite(raw)) return min;
  return Math.max(min, Math.min(max, Math.round(raw)));
}

export function convertExamScore(
  exam: ExamKind,
  primaryScore: number,
  geometryPrimaryScore?: number,
): ExamScoreConversionResult {
  if (exam === 'ege_profile') {
    const maxPrimaryScore = 32;
    const clampedPrimary = clampInt(primaryScore, 0, maxPrimaryScore);
    const testScore =
      EGE_PROFILE_PRIMARY_TO_TEST_SCORE[clampedPrimary] ??
      EGE_PROFILE_PRIMARY_TO_TEST_SCORE[EGE_PROFILE_PRIMARY_TO_TEST_SCORE.length - 1];
    const passed = clampedPrimary >= 5;
    const summary = !passed
      ? `${testScore} тестовых баллов (ниже минимального порога 27)`
      : clampedPrimary < 7
        ? `${testScore} тестовых баллов (порог аттестата пройден, для вуза нужно от 40)`
        : `${testScore} тестовых баллов из 100`;
    return {
      exam,
      primaryScore: clampedPrimary,
      maxPrimaryScore,
      scaleKind: 'test_100',
      grade: null,
      testScore,
      passed,
      geometryPrimaryScore: null,
      geometryThresholdMet: null,
      summary,
    };
  }

  const cfg = CLIENT_GRADE_BANDS[exam];
  const clampedPrimary = clampInt(primaryScore, 0, cfg.maxPrimaryScore);
  let grade = 2;
  for (const band of cfg.thresholds) {
    if (clampedPrimary >= band.min && clampedPrimary <= band.max) {
      grade = band.grade;
      break;
    }
  }

  let normalizedGeom: number | null = null;
  let geometryThresholdMet: boolean | null = null;
  const geomMin = cfg.geometryMinPrimary;
  if (typeof geomMin === 'number' && geomMin > 0 && geometryPrimaryScore !== undefined) {
    normalizedGeom = clampInt(geometryPrimaryScore, 0, cfg.maxPrimaryScore);
    geometryThresholdMet = normalizedGeom >= geomMin;
    if (!geometryThresholdMet) grade = 2;
  }

  const passed = grade >= 3;
  let summary = `Оценка ${grade} (${clampedPrimary} из ${cfg.maxPrimaryScore} первичных)`;
  if (typeof geomMin === 'number' && geomMin > 0) {
    if (geometryThresholdMet === false) {
      summary = `Оценка 2 (${clampedPrimary} из ${cfg.maxPrimaryScore} первичных; не выполнен порог по геометрии: нужно от ${geomMin})`;
    } else if (geometryThresholdMet === null && passed) {
      summary = `Оценка ${grade} (${clampedPrimary} из ${cfg.maxPrimaryScore} первичных; с учётом порога не менее ${geomMin} по геометрии)`;
    }
  }

  return {
    exam,
    primaryScore: clampedPrimary,
    maxPrimaryScore: cfg.maxPrimaryScore,
    scaleKind: 'grade_5',
    grade,
    testScore: null,
    passed,
    geometryPrimaryScore: normalizedGeom,
    geometryThresholdMet,
    summary,
  };
}

const EXAM_CATALOG_ERROR = 'Не получилось загрузить список экзаменационных вариантов.';
const EXAM_GENERATE_ERROR = 'Не получилось собрать вариант. Попробуйте ещё раз.';
const EXAM_STATUS_MESSAGES: Readonly<Record<number, string>> = {
  401: 'Войдите в аккаунт, чтобы собирать экзаменационные варианты.',
  429: 'Слишком много запросов. Попробуйте через пару минут.',
};

function parseExamKind(raw: unknown): ExamKind {
  switch (raw) {
    case 'oge':
    case 'ege_profile':
    case 'ege_base':
    case 'vpr5':
    case 'vpr6':
    case 'vpr7':
    case 'vpr8':
      return raw;
    default:
      return 'oge';
  }
}

function parseExamMode(raw: unknown): ExamMode {
  return raw === 'part1' ? 'part1' : 'full';
}

function parseExamGroup(raw: unknown): ExamGroup {
  if (raw === 'oge' || raw === 'ege' || raw === 'vpr') return raw;
  return 'oge';
}

function parseScoringScale(raw: unknown): ExamScoringScale {
  const obj = asRecord(raw);
  const kind = obj.kind === 'test_100' ? 'test_100' : 'grade_5';
  const thresholdsRaw = asArray(obj.gradeThresholds);
  const gradeThresholds: ExamGradeThreshold[] = thresholdsRaw.map((entry) => {
    const rec = asRecord(entry);
    return {
      grade: asNumber(rec.grade, 2),
      minPrimary: asNumber(rec.minPrimary, 0),
      maxPrimary: asNumber(rec.maxPrimary, 0),
      label: asString(rec.label),
    };
  });
  const tableRaw = asArray(obj.testScoreTable);
  const testScoreTable: ExamTestScorePoint[] = tableRaw.map((entry) => {
    const rec = asRecord(entry);
    return {
      primary: asNumber(rec.primary, 0),
      testScore: asNumber(rec.testScore, 0),
    };
  });

  return {
    kind,
    maxPrimaryScore: asNumber(obj.maxPrimaryScore, 0),
    minPassPrimary: asNumber(obj.minPassPrimary, 0),
    ...(typeof obj.minPassTestScore === 'number' ? { minPassTestScore: obj.minPassTestScore } : {}),
    ...(typeof obj.universityPassPrimary === 'number'
      ? { universityPassPrimary: obj.universityPassPrimary }
      : {}),
    ...(typeof obj.universityPassTestScore === 'number'
      ? { universityPassTestScore: obj.universityPassTestScore }
      : {}),
    ...(typeof obj.geometryMinPrimary === 'number'
      ? { geometryMinPrimary: obj.geometryMinPrimary }
      : {}),
    note: asString(obj.note),
    ...(gradeThresholds.length > 0 ? { gradeThresholds } : {}),
    ...(testScoreTable.length > 0 ? { testScoreTable } : {}),
  };
}

function parseModeAvailability(raw: unknown): ExamModeAvailability {
  const obj = asRecord(raw);
  return {
    mode: parseExamMode(obj.mode),
    label: asString(obj.label),
    description: asString(obj.description),
    slotCount: asNumber(obj.slotCount, 0),
    durationMinutes: asNumber(obj.durationMinutes, 60),
    maxPrimaryScore: asNumber(obj.maxPrimaryScore, 0),
    availableQuestions: asNumber(obj.availableQuestions, 0),
    matchedSlots: asNumber(obj.matchedSlots, 0),
    autoGradableOnly: asBoolean(obj.autoGradableOnly, false),
  };
}

function parseCatalogTrack(raw: unknown): ExamCatalogTrack {
  const obj = asRecord(raw);
  return {
    exam: parseExamKind(obj.exam),
    title: asString(obj.title),
    shortTitle: asString(obj.shortTitle),
    grade: asNumber(obj.grade, 9),
    group: parseExamGroup(obj.group),
    description: asString(obj.description),
    bankTag: asString(obj.bankTag),
    defaultMode: parseExamMode(obj.defaultMode),
    availableQuestions: asNumber(obj.availableQuestions, 0),
    modes: asArray(obj.modes).map(parseModeAvailability),
    scoringScale: parseScoringScale(obj.scoringScale),
  };
}

export async function fetchExamCatalog(signal?: AbortSignal): Promise<ExamCatalogResponse> {
  const data = await httpJson<unknown>('/api/me/exams/catalog', {
    method: 'GET',
    signal,
    statusMessages: EXAM_STATUS_MESSAGES,
    defaultError: EXAM_CATALOG_ERROR,
  });

  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new ApiError('Сервер вернул неожиданный ответ каталога экзаменов.', 200);
  }

  const obj = asRecord(data);
  return {
    exams: asArray(obj.exams).map(parseCatalogTrack),
  };
}

export interface GenerateExamOptions {
  exam: ExamKind;
  mode?: ExamMode;
  seed?: string;
  signal?: AbortSignal;
}

export async function generateExamVariant(
  options: GenerateExamOptions,
): Promise<GenerateExamResponse> {
  const payload: GenerateExamBody = {
    exam: options.exam,
    ...(options.mode ? { mode: options.mode } : {}),
    ...(typeof options.seed === 'string' && options.seed.trim()
      ? { seed: options.seed.trim() }
      : {}),
  };

  const data = await httpJson<unknown>('/api/me/exams/generate', {
    method: 'POST',
    body: payload,
    signal: options.signal,
    statusMessages: EXAM_STATUS_MESSAGES,
    defaultError: EXAM_GENERATE_ERROR,
  });

  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new ApiError('Сервер вернул неожиданный ответ при сборке варианта.', 200);
  }

  const obj = asRecord(data);
  const assignmentId = asString(obj.assignmentId);
  const homeworkId = asString(obj.homeworkId);
  if (!assignmentId || !homeworkId) {
    throw new ApiError('Сервер вернул неполные данные о созданном варианте.', 200);
  }

  return {
    ok: true,
    assignmentId,
    homeworkId,
    title: asString(obj.title, 'Экзаменационный вариант'),
    exam: parseExamKind(obj.exam),
    mode: parseExamMode(obj.mode),
    seed: asString(obj.seed),
    durationMinutes: asNumber(obj.durationMinutes, 60),
    questionCount: asNumber(obj.questionCount, 0),
    totalSlots: asNumber(obj.totalSlots, 0),
    slotsMatched: asNumber(obj.slotsMatched, 0),
    maxPrimaryScore: asNumber(obj.maxPrimaryScore, 0),
    scoringScale: parseScoringScale(obj.scoringScale),
  };
}
