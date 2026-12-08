import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { isInteractiveKind, type InteractiveKind } from './interactive-schema.ts';

export type SuggestedVisual = 'none' | 'plot' | 'geometry';

export interface CurriculumTextbookEntry {
  id: string;
  file: string;
  grades: number[];
  subject: string;
  note?: string;
}

export interface CurriculumExistingNoteEntry {
  path: string;
  id: string;
  topic: string;
  order: number;
  mappedLessonId: string;
}

export interface CurriculumLesson {
  id: string;
  grade: number;
  subject: string;
  section: string;
  topic: string;
  title: string;
  summary: string;
  order: number;
  targetPath: string;
  existingNotePath: string | null;
  sourceTextbooks: string[];
  sourceDirs: string[];
  suggestedVisual: SuggestedVisual;
  suggestedInteractive?: InteractiveKind[];
  keywords: string[];
}

export interface CurriculumManifest {
  schemaVersion: number;
  generatedAt: string;
  textbooks: CurriculumTextbookEntry[];
  sourceDirsCatalog: string[];
  existingNotes: CurriculumExistingNoteEntry[];
  lessons: CurriculumLesson[];
}

export interface CurriculumFilter {
  grades?: number[];
  subject?: string;
  topic?: string;
  ids?: string[];
  missingOnly?: boolean;
}

export interface CurriculumSummary {
  total: number;
  existingCovered: number;
  generatedOnDisk: number;
  missing: number;
  byGrade: Record<number, number>;
  bySubject: Record<string, number>;
  byVisual: Record<SuggestedVisual, number>;
}

export const DEFAULT_CURRICULUM_PATH = path.join(import.meta.dir, 'curriculum-5-11.json');

const EMOJI_RE = /[\p{Extended_Pictographic}\u2600-\u27BF\uFE0F\u200D]/u;
const LEGACY_TOPIC_PREFIX_RE = /^\d+\s+класс\s*·/i;

export function getSubjectOrderRange(grade: number, subject: string): [number, number] | null {
  const base = grade * 1000;
  if (
    subject === 'Математика' ||
    subject === 'Алгебра' ||
    subject === 'Алгебра и начала математического анализа'
  ) {
    return [base + 1, base + 399];
  }
  if (subject === 'Геометрия') {
    return [base + 401, base + 699];
  }
  if (subject === 'Вероятность и статистика') {
    return [base + 701, base + 849];
  }
  if (subject === 'Подготовка к ОГЭ' || subject === 'Подготовка к ЕГЭ') {
    return [base + 851, base + 990];
  }
  return null;
}

export function loadCurriculum(manifestPath: string = DEFAULT_CURRICULUM_PATH): CurriculumManifest {
  const resolved = path.resolve(manifestPath);
  if (!existsSync(resolved)) {
    throw new Error(`Файл учебного плана не найден: ${resolved}`);
  }
  const raw = readFileSync(resolved, 'utf8');
  const parsed = JSON.parse(raw) as CurriculumManifest;
  if (!parsed || !Array.isArray(parsed.lessons)) {
    throw new Error(`Некорректный формат curriculum manifest: ${resolved}`);
  }
  return parsed;
}

/**
 * Parses grade filter specs such as `"7"`, `"7,8"`, `"7-9"`, `"5,7-8"`.
 */
export function parseGradeSpec(spec: string): number[] {
  const grades = new Set<number>();
  for (const part of String(spec || '').split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const rangeMatch = /^(\d+)\s*[-–]\s*(\d+)$/.exec(trimmed);
    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      if (start >= 5 && end <= 11 && start <= end) {
        for (let g = start; g <= end; g += 1) grades.add(g);
        continue;
      }
      throw new Error(`Некорректный диапазон классов: «${trimmed}» (допустимо 5–11).`);
    }
    const num = Number(trimmed);
    if (!Number.isInteger(num) || num < 5 || num > 11) {
      throw new Error(`Некорректный класс: «${trimmed}» (допустимо 5–11).`);
    }
    grades.add(num);
  }
  return [...grades].sort((a, b) => a - b);
}

export function resolveSuggestedInteractive(lesson: CurriculumLesson): InteractiveKind[] {
  if (Array.isArray(lesson.suggestedInteractive) && lesson.suggestedInteractive.length > 0) {
    const valid = lesson.suggestedInteractive.filter((k): k is InteractiveKind => isInteractiveKind(k));
    if (valid.length > 0) return valid;
  }

  const hay = `${lesson.subject} ${lesson.title} ${lesson.summary} ${lesson.keywords.join(' ')}`.toLowerCase();
  if (lesson.suggestedVisual === 'plot') {
    return ['explore', 'check', 'match'];
  }
  if (lesson.suggestedVisual === 'geometry') {
    if (/признак|теорем|доказат|построен|алгоритм|подоб|равенств|сечен/.test(hay)) {
      return ['steps', 'check', 'order'];
    }
    return ['steps', 'check', 'match'];
  }
  if (/уравнен|неравенств|систем|разложен|решен|алгоритм|делен|действ|вычислен|преобразован|интеграл|производн/.test(hay)) {
    return ['steps', 'check', 'order'];
  }
  return ['check', 'match', 'steps'];
}

export function resolveTargetFilePath(lesson: CurriculumLesson, outDir: string): string {
  return path.join(path.resolve(outDir), ...lesson.targetPath.split('/'));
}

export function isLessonAlreadyPresent(
  lesson: CurriculumLesson,
  options: { outDir?: string; notesDir?: string } = {},
): boolean {
  if (lesson.existingNotePath) {
    if (!options.notesDir) return true;
    const existingAbs = path.join(path.resolve(options.notesDir), ...lesson.existingNotePath.split('/'));
    if (existsSync(existingAbs)) return true;
    // Even if notesDir isn't populated in this worktree, existingNotePath marks curriculum coverage
    return true;
  }
  if (options.outDir) {
    const targetAbs = resolveTargetFilePath(lesson, options.outDir);
    if (existsSync(targetAbs)) return true;
  }
  return false;
}

export function filterCurriculumLessons(
  lessons: readonly CurriculumLesson[],
  filter: CurriculumFilter,
  options: { outDir?: string; notesDir?: string } = {},
): CurriculumLesson[] {
  const gradeSet = filter.grades && filter.grades.length > 0 ? new Set(filter.grades) : null;
  const idSet = filter.ids && filter.ids.length > 0 ? new Set(filter.ids.map((id) => id.trim())) : null;
  const subjectNeedle = filter.subject?.trim().toLowerCase() || '';
  const topicNeedle = filter.topic?.trim().toLowerCase() || '';

  return lessons.filter((lesson) => {
    if (gradeSet && !gradeSet.has(lesson.grade)) return false;
    if (idSet && !idSet.has(lesson.id)) return false;
    if (subjectNeedle && !lesson.subject.toLowerCase().includes(subjectNeedle)) return false;
    if (topicNeedle) {
      const hay = `${lesson.topic} ${lesson.section} ${lesson.title} ${lesson.keywords.join(' ')}`.toLowerCase();
      if (!hay.includes(topicNeedle)) return false;
    }
    if (filter.missingOnly && isLessonAlreadyPresent(lesson, options)) {
      return false;
    }
    return true;
  });
}

export function summarizeCurriculum(
  lessons: readonly CurriculumLesson[],
  outDir?: string,
): CurriculumSummary {
  const byGrade: Record<number, number> = {};
  const bySubject: Record<string, number> = {};
  const byVisual: Record<SuggestedVisual, number> = { none: 0, plot: 0, geometry: 0 };
  let existingCovered = 0;
  let generatedOnDisk = 0;
  let missing = 0;

  for (const lesson of lessons) {
    byGrade[lesson.grade] = (byGrade[lesson.grade] ?? 0) + 1;
    bySubject[lesson.subject] = (bySubject[lesson.subject] ?? 0) + 1;
    byVisual[lesson.suggestedVisual] = (byVisual[lesson.suggestedVisual] ?? 0) + 1;

    if (lesson.existingNotePath) {
      existingCovered += 1;
    } else if (outDir && existsSync(resolveTargetFilePath(lesson, outDir))) {
      generatedOnDisk += 1;
    } else {
      missing += 1;
    }
  }

  return {
    total: lessons.length,
    existingCovered,
    generatedOnDisk,
    missing,
    byGrade,
    bySubject,
    byVisual,
  };
}

export function validateCurriculumIntegrity(manifest: CurriculumManifest): string[] {
  const errors: string[] = [];
  const ids = new Set<string>();
  const orders = new Set<number>();
  const targetPaths = new Set<string>();
  const existingNotePaths = new Set<string>();
  const textbookIds = new Set((manifest.textbooks || []).map((t) => t.id));
  const sourceDirsCatalog = new Set(manifest.sourceDirsCatalog || []);

  const minLessons = manifest.schemaVersion >= 2 ? 240 : 80;
  if (manifest.lessons.length < minLessons) {
    errors.push(`Слишком мало уроков в учебном плане: ${manifest.lessons.length} (минимум ${minLessons})`);
  }

  for (const lesson of manifest.lessons) {
    if (lesson.existingNotePath) {
      if (existingNotePaths.has(lesson.existingNotePath)) {
        errors.push(`${lesson.id}: дублируется existingNotePath ${lesson.existingNotePath}`);
      } else {
        existingNotePaths.add(lesson.existingNotePath);
      }
    }
  }

  const byGradeSubject = new Map<string, CurriculumLesson[]>();

  for (const lesson of manifest.lessons) {
    if (!lesson.id || !/^[a-z0-9][a-z0-9_-]{2,79}$/.test(lesson.id)) {
      errors.push(`Некорректный id урока: ${lesson.id}`);
    } else if (ids.has(lesson.id)) {
      errors.push(`Дублируется id урока: ${lesson.id}`);
    } else {
      ids.add(lesson.id);
    }

    if (!Number.isInteger(lesson.grade) || lesson.grade < 5 || lesson.grade > 11) {
      errors.push(`${lesson.id}: некорректный класс ${lesson.grade}`);
    }

    if (!lesson.title.trim() || lesson.title.length > 160) {
      errors.push(`${lesson.id}: некорректная длина title`);
    }
    if (!lesson.topic.trim() || lesson.topic.length > 60) {
      errors.push(`${lesson.id}: некорректная длина topic (${lesson.topic.length})`);
    } else if (manifest.schemaVersion >= 2 && LEGACY_TOPIC_PREFIX_RE.test(lesson.topic)) {
      errors.push(`${lesson.id}: устаревший префикс класса в topic (${lesson.topic})`);
    }
    if (!lesson.summary.trim() || lesson.summary.length > 300) {
      errors.push(`${lesson.id}: некорректная длина summary (${lesson.summary.length})`);
    }

    if (!Number.isInteger(lesson.order) || Math.abs(lesson.order) > 100_000) {
      errors.push(`${lesson.id}: некорректный order ${lesson.order}`);
    } else if (orders.has(lesson.order)) {
      errors.push(`${lesson.id}: дублируется order ${lesson.order}`);
    } else {
      orders.add(lesson.order);
      if (manifest.schemaVersion >= 2) {
        const range = getSubjectOrderRange(lesson.grade, lesson.subject);
        if (range && (lesson.order < range[0] || lesson.order > range[1])) {
          errors.push(
            `${lesson.id}: order ${lesson.order} вне диапазона [${range[0]}, ${range[1]}] для ${lesson.grade} кл. (${lesson.subject})`,
          );
        }
      }
    }

    if (!lesson.targetPath || !lesson.targetPath.endsWith('.md') || lesson.targetPath.includes('..')) {
      errors.push(`${lesson.id}: некорректный targetPath ${lesson.targetPath}`);
    } else if (targetPaths.has(lesson.targetPath)) {
      errors.push(`${lesson.id}: дублируется targetPath ${lesson.targetPath}`);
    } else if (existingNotePaths.has(lesson.targetPath)) {
      errors.push(`${lesson.id}: targetPath пересекается с existingNotePath (${lesson.targetPath})`);
    } else {
      targetPaths.add(lesson.targetPath);
    }

    if (!['none', 'plot', 'geometry'].includes(lesson.suggestedVisual)) {
      errors.push(`${lesson.id}: некорректный suggestedVisual ${lesson.suggestedVisual}`);
    }

    if (lesson.suggestedInteractive !== undefined) {
      if (!Array.isArray(lesson.suggestedInteractive) || lesson.suggestedInteractive.length === 0) {
        errors.push(`${lesson.id}: suggestedInteractive должен быть непустым массивом`);
      } else {
        for (const kind of lesson.suggestedInteractive) {
          if (!isInteractiveKind(kind)) {
            errors.push(`${lesson.id}: неизвестный интерактивный блок ${String(kind)}`);
          }
        }
      }
    }

    if (!Array.isArray(lesson.keywords) || lesson.keywords.length === 0) {
      errors.push(`${lesson.id}: пустой список keywords`);
    }

    for (const tb of lesson.sourceTextbooks || []) {
      if (textbookIds.size > 0 && !textbookIds.has(tb)) {
        errors.push(`${lesson.id}: неизвестный учебник ${tb}`);
      }
    }

    if (sourceDirsCatalog.size > 0) {
      for (const dir of lesson.sourceDirs || []) {
        if (!sourceDirsCatalog.has(dir)) {
          errors.push(`${lesson.id}: неизвестный sourceDir ${dir}`);
        }
      }
    }

    const joinedText = `${lesson.title} ${lesson.topic} ${lesson.summary} ${lesson.subject} ${(lesson.keywords || []).join(' ')}`;
    if (joinedText.includes('!')) {
      errors.push(`${lesson.id}: восклицательный знак (!) в метаданных`);
    }
    if (EMOJI_RE.test(joinedText)) {
      errors.push(`${lesson.id}: эмодзи в метаданных`);
    }

    const groupKey = `${lesson.grade}::${lesson.subject}`;
    const groupList = byGradeSubject.get(groupKey) ?? [];
    groupList.push(lesson);
    byGradeSubject.set(groupKey, groupList);
  }

  // Ensure chapters (topic) never interleave when ordered chronologically within each grade+subject
  for (const [groupKey, list] of byGradeSubject.entries()) {
    const sorted = [...list].sort((a, b) => a.order - b.order);
    const finishedTopics = new Set<string>();
    let activeTopic = '';
    for (const lesson of sorted) {
      if (lesson.topic !== activeTopic) {
        if (finishedTopics.has(lesson.topic)) {
          errors.push(`Глава «${lesson.topic}» перемежается с другими главами в ${groupKey} (урок ${lesson.id})`);
        }
        if (activeTopic) finishedTopics.add(activeTopic);
        activeTopic = lesson.topic;
      }
    }
  }

  return errors;
}
