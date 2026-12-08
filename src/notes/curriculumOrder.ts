import type { Note } from '../../shared/contracts/notes.ts';
import { TOPIC_FALLBACK } from '../format.ts';

export const ALL_GRADES = 'all';
export const ALL_SUBJECTS = '__all__';
export const SUBJECT_FALLBACK = 'Прочие материалы';
export const UNGRADED_LABEL = 'Вне классов';
export const DEFAULT_NOTE_ORDER = 1_000_000;

export const CANONICAL_SUBJECTS = [
  'Математика',
  'Алгебра',
  'Алгебра и начала математического анализа',
  'Геометрия',
  'Вероятность и статистика',
  'Подготовка к ОГЭ',
  'Подготовка к ЕГЭ',
] as const;

const SUBJECT_RANK_MAP: Record<string, number> = {
  'математика': 0,
  'алгебра': 1,
  'алгебра и начала математического анализа': 2,
  'алгебра и начала анализа': 2,
  'геометрия': 3,
  'вероятность и статистика': 4,
  'подготовка к огэ': 5,
  'подготовка к егэ': 6,
};

const COMPACT_SUBJECT_LABELS: Record<string, string> = {
  'алгебра и начала математического анализа': 'Алгебра и начала анализа',
};

export interface NoteTopicGroup {
  topic: string;
  notes: Note[];
}

export interface GradeStat {
  grade: number;
  count: number;
}

export interface SubjectStat {
  subject: string;
  label: string;
  compactLabel: string;
  count: number;
}

export interface CurriculumChapter {
  key: string;
  title: string;
  isRedundantWithSubject: boolean;
  minOrder: number;
  notes: Note[];
}

export interface CurriculumSubjectSection {
  subject: string;
  label: string;
  compactLabel: string;
  chapters: CurriculumChapter[];
  notes: Note[];
}

export interface CurriculumGradeSection {
  grade: number | null;
  label: string;
  subjects: CurriculumSubjectSection[];
  notes: Note[];
}

export interface SidebarLessonItem {
  note: Note;
  lessonNumber: number;
}

export interface SidebarLessonFolder {
  key: string;
  label: string;
  fullLabel: string;
  kind: 'subject' | 'chapter' | 'grade';
  items: SidebarLessonItem[];
}

export interface NextNoteSuggestion {
  note: Note;
  label: string;
  sameTopic: boolean;
  sameSubject: boolean;
  sameGrade: boolean;
  chapterTag: string;
}

export function normalizeSubjectKey(subject?: string | null): string {
  return (subject ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function noteTopic(note: Pick<Note, 'topic'>): string {
  const trimmed = note.topic.trim();
  return trimmed ? trimmed : TOPIC_FALLBACK;
}

export function noteSubject(note: Pick<Note, 'subject'>): string {
  return (note.subject ?? '').trim();
}

export function noteGrade(note: Pick<Note, 'grade'>): number | null {
  return typeof note.grade === 'number' &&
    Number.isInteger(note.grade) &&
    note.grade >= 5 &&
    note.grade <= 11
    ? note.grade
    : null;
}

export function noteOrder(note: Pick<Note, 'order'>): number {
  return typeof note.order === 'number' && Number.isFinite(note.order)
    ? note.order
    : DEFAULT_NOTE_ORDER;
}

export function parseStudentGrade(raw?: string | null): number | null {
  if (!raw) return null;
  const match = /\b(10|11|[5-9])\b/.exec(raw);
  if (!match) return null;
  const num = Number(match[1]);
  return Number.isInteger(num) && num >= 5 && num <= 11 ? num : null;
}

export function formatGradeLabel(grade: number): string {
  return `${grade} класс`;
}

export function subjectRank(subject?: string | null): number {
  const key = normalizeSubjectKey(subject);
  if (!key) return 10_000;
  const known = SUBJECT_RANK_MAP[key];
  return known !== undefined ? known : 100;
}

export function compareSubjects(a?: string | null, b?: string | null): number {
  const rankDiff = subjectRank(a) - subjectRank(b);
  if (rankDiff !== 0) return rankDiff;
  return (a ?? '').trim().localeCompare((b ?? '').trim(), 'ru');
}

export function formatSubjectLabel(subject?: string | null, compact = false): string {
  const trimmed = (subject ?? '').trim();
  if (!trimmed) return SUBJECT_FALLBACK;
  if (compact) {
    const short = COMPACT_SUBJECT_LABELS[normalizeSubjectKey(trimmed)];
    if (short) return short;
  }
  return trimmed;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Strips redundant legacy prefixes like "7 класс · Алгебра" or "7 класс · "
 * from note.topic so chapter headings stay clean inside grade + subject views.
 */
export function cleanChapterTitle(rawTopic: string, subject?: string | null): string {
  let text = rawTopic.trim();
  if (!text) return '';

  text = text.replace(/^(?:1[01]|[5-9])\s*класс\s*[·•—–\-:/]\s*/i, '').trim();

  if (/^(?:1[01]|[5-9])\s*класс$/i.test(text)) {
    return '';
  }

  const subj = (subject ?? '').trim();
  if (subj) {
    const candidates = [subj, formatSubjectLabel(subj, true)];
    for (const candidate of candidates) {
      const prefixRe = new RegExp(`^${escapeRegExp(candidate)}\\s*[·•—–\\-:/]\\s*`, 'i');
      if (prefixRe.test(text)) {
        text = text.replace(prefixRe, '').trim();
        break;
      }
    }
  }

  return text;
}

export function isChapterRedundantWithSubject(
  cleanedTopic: string,
  subject?: string | null,
): boolean {
  const cleanKey = normalizeSubjectKey(cleanedTopic);
  if (!cleanKey || cleanKey === normalizeSubjectKey(TOPIC_FALLBACK)) return true;
  const subjKey = normalizeSubjectKey(subject);
  if (!subjKey) return false;
  const compactKey = normalizeSubjectKey(formatSubjectLabel(subject, true));
  return cleanKey === subjKey || cleanKey === compactKey;
}

export function resolveDefaultGrade(
  availableGrades: readonly number[],
  studentGrade?: string | null,
  preferredGrade?: number | null,
): string {
  if (preferredGrade !== null && preferredGrade !== undefined) {
    if (availableGrades.includes(preferredGrade)) {
      return String(preferredGrade);
    }
  }
  const studentGradeNum = parseStudentGrade(studentGrade);
  if (studentGradeNum !== null && availableGrades.includes(studentGradeNum)) {
    return String(studentGradeNum);
  }
  if (availableGrades.length > 0) {
    return String(availableGrades[0]);
  }
  return ALL_GRADES;
}

export function collectGradeStats(notes: readonly Note[]): GradeStat[] {
  const counts = new Map<number, number>();
  for (const note of notes) {
    const grade = noteGrade(note);
    if (grade !== null) {
      counts.set(grade, (counts.get(grade) ?? 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .map(([grade, count]) => ({ grade, count }))
    .sort((a, b) => a.grade - b.grade);
}

export function collectSubjectStats(notes: readonly Note[]): SubjectStat[] {
  const counts = new Map<string, number>();
  for (const note of notes) {
    const subject = noteSubject(note);
    if (!subject) continue;
    counts.set(subject, (counts.get(subject) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([subject, count]) => ({
      subject,
      label: formatSubjectLabel(subject, false),
      compactLabel: formatSubjectLabel(subject, true),
      count,
    }))
    .sort((a, b) => compareSubjects(a.subject, b.subject));
}

export function groupNotesByTopic(notes: readonly Note[]): NoteTopicGroup[] {
  const grouped = new Map<
    string,
    { minOrder: number; items: Array<{ note: Note; idx: number }> }
  >();

  notes.forEach((note, idx) => {
    const topic = noteTopic(note);
    const order = noteOrder(note);
    const existing = grouped.get(topic);
    if (existing) {
      existing.items.push({ note, idx });
      if (order < existing.minOrder) existing.minOrder = order;
    } else {
      grouped.set(topic, { minOrder: order, items: [{ note, idx }] });
    }
  });

  return Array.from(grouped.entries())
    .sort(([topicA, dataA], [topicB, dataB]) => {
      if (topicA === TOPIC_FALLBACK) return 1;
      if (topicB === TOPIC_FALLBACK) return -1;
      if (dataA.minOrder !== dataB.minOrder) return dataA.minOrder - dataB.minOrder;
      return topicA.localeCompare(topicB, 'ru');
    })
    .map(([topic, data]) => ({
      topic,
      notes: data.items
        .sort((a, b) => {
          const orderDiff = noteOrder(a.note) - noteOrder(b.note);
          return orderDiff !== 0 ? orderDiff : a.idx - b.idx;
        })
        .map((entry) => entry.note),
    }));
}

function buildChaptersForSubject(
  subject: string,
  entries: Array<{ note: Note; idx: number }>,
): CurriculumChapter[] {
  const grouped = new Map<
    string,
    {
      title: string;
      isRedundantWithSubject: boolean;
      minOrder: number;
      items: Array<{ note: Note; idx: number }>;
    }
  >();

  for (const entry of entries) {
    const cleaned = cleanChapterTitle(entry.note.topic, subject);
    const redundant = isChapterRedundantWithSubject(cleaned, subject);
    const title = redundant ? '' : cleaned;
    const key = title || '__direct__';
    const order = noteOrder(entry.note);
    const existing = grouped.get(key);
    if (existing) {
      existing.items.push(entry);
      if (order < existing.minOrder) existing.minOrder = order;
    } else {
      grouped.set(key, {
        title,
        isRedundantWithSubject: redundant,
        minOrder: order,
        items: [entry],
      });
    }
  }

  return Array.from(grouped.entries())
    .map(([key, data]) => ({
      key,
      title: data.title,
      isRedundantWithSubject: data.isRedundantWithSubject,
      minOrder: data.minOrder,
      notes: data.items
        .sort((a, b) => {
          const orderDiff = noteOrder(a.note) - noteOrder(b.note);
          return orderDiff !== 0 ? orderDiff : a.idx - b.idx;
        })
        .map((entry) => entry.note),
    }))
    .sort((a, b) => {
      if (a.minOrder !== b.minOrder) return a.minOrder - b.minOrder;
      if (a.isRedundantWithSubject !== b.isRedundantWithSubject) {
        return a.isRedundantWithSubject ? 1 : -1;
      }
      return a.title.localeCompare(b.title, 'ru');
    });
}

export function groupNotesBySubjectAndChapter(
  notes: readonly Note[],
): CurriculumSubjectSection[] {
  const bySubject = new Map<string, Array<{ note: Note; idx: number }>>();

  notes.forEach((note, idx) => {
    const subject = noteSubject(note);
    const bucket = bySubject.get(subject);
    if (bucket) {
      bucket.push({ note, idx });
    } else {
      bySubject.set(subject, [{ note, idx }]);
    }
  });

  return Array.from(bySubject.entries())
    .sort(([subjA], [subjB]) => compareSubjects(subjA, subjB))
    .map(([subject, entries]) => {
      const chapters = buildChaptersForSubject(subject, entries);
      return {
        subject,
        label: formatSubjectLabel(subject, false),
        compactLabel: formatSubjectLabel(subject, true),
        chapters,
        notes: chapters.flatMap((chapter) => chapter.notes),
      };
    });
}

export function groupNotesByGradeCurriculum(
  notes: readonly Note[],
): CurriculumGradeSection[] {
  const byGrade = new Map<number | null, Note[]>();

  for (const note of notes) {
    const grade = noteGrade(note);
    const bucket = byGrade.get(grade);
    if (bucket) {
      bucket.push(note);
    } else {
      byGrade.set(grade, [note]);
    }
  }

  return Array.from(byGrade.entries())
    .sort(([gradeA], [gradeB]) => {
      if (gradeA === null && gradeB === null) return 0;
      if (gradeA === null) return 1;
      if (gradeB === null) return -1;
      return gradeA - gradeB;
    })
    .map(([grade, gradeNotes]) => {
      const subjects = groupNotesBySubjectAndChapter(gradeNotes);
      return {
        grade,
        label: grade !== null ? formatGradeLabel(grade) : UNGRADED_LABEL,
        subjects,
        notes: subjects.flatMap((section) => section.notes),
      };
    });
}

export function sortNotesInCurriculumOrder(notes: readonly Note[]): Note[] {
  return groupNotesByGradeCurriculum(notes).flatMap((gradeSection) => gradeSection.notes);
}

export function buildSidebarLessonFolders(
  notes: readonly Note[],
  selectedGrade: string,
): SidebarLessonFolder[] {
  if (notes.length === 0) return [];

  if (selectedGrade === ALL_GRADES) {
    const gradeSections = groupNotesByGradeCurriculum(notes);
    return gradeSections.map((section) => ({
      key: `grade:${section.grade ?? 'none'}`,
      label: section.label,
      fullLabel: section.label,
      kind: 'grade',
      items: section.notes.map((note, idx) => ({ note, lessonNumber: idx + 1 })),
    }));
  }

  const targetGrade = Number(selectedGrade);
  const gradeNotes = Number.isInteger(targetGrade)
    ? notes.filter((note) => noteGrade(note) === targetGrade)
    : [...notes];

  const subjectSections = groupNotesBySubjectAndChapter(gradeNotes);
  if (subjectSections.length === 0) return [];

  if (subjectSections.length > 1) {
    return subjectSections.map((section) => ({
      key: `subject:${section.subject || '__none__'}`,
      label: section.compactLabel,
      fullLabel: section.label,
      kind: 'subject',
      items: section.notes.map((note, idx) => ({ note, lessonNumber: idx + 1 })),
    }));
  }

  // Single subject in this grade (e.g. Математика in 5–6 grade): group by chronological chapter when chapters exist.
  const onlySubject = subjectSections[0];
  const hasMeaningfulChapters =
    onlySubject.chapters.length > 1 ||
    (onlySubject.chapters.length === 1 && !onlySubject.chapters[0].isRedundantWithSubject);

  if (hasMeaningfulChapters) {
    let runningNumber = 0;
    return onlySubject.chapters.map((chapter) => ({
      key: `chapter:${chapter.key}`,
      label: chapter.title || onlySubject.compactLabel,
      fullLabel: chapter.title || onlySubject.label,
      kind: 'chapter',
      items: chapter.notes.map((note) => {
        runningNumber += 1;
        return { note, lessonNumber: runningNumber };
      }),
    }));
  }

  return [
    {
      key: `subject:${onlySubject.subject || '__none__'}`,
      label: onlySubject.compactLabel,
      fullLabel: onlySubject.label,
      kind: 'subject',
      items: onlySubject.notes.map((note, idx) => ({ note, lessonNumber: idx + 1 })),
    },
  ];
}

export function findNextCurriculumNote(
  notes: readonly Note[],
  current: Note,
): NextNoteSuggestion | null {
  if (notes.length === 0) return null;

  const listWithCurrent = notes.some((item) => item.id === current.id)
    ? notes
    : [...notes, current];

  if (listWithCurrent.length <= 1) return null;

  const gradeSections = groupNotesByGradeCurriculum(listWithCurrent);
  const flat: Array<{
    note: Note;
    grade: number | null;
    subject: string;
    chapterKey: string;
    chapterTitle: string;
  }> = [];

  for (const gradeSection of gradeSections) {
    for (const subjectSection of gradeSection.subjects) {
      for (const chapter of subjectSection.chapters) {
        for (const note of chapter.notes) {
          flat.push({
            note,
            grade: gradeSection.grade,
            subject: subjectSection.subject,
            chapterKey: chapter.key,
            chapterTitle: chapter.title,
          });
        }
      }
    }
  }

  const currentIdx = flat.findIndex((entry) => entry.note.id === current.id);
  if (currentIdx === -1 || currentIdx + 1 >= flat.length) {
    return null;
  }

  const curr = flat[currentIdx];
  const next = flat[currentIdx + 1];

  const sameGrade = curr.grade === next.grade;
  const sameSubject =
    sameGrade && normalizeSubjectKey(curr.subject) === normalizeSubjectKey(next.subject);
  const sameTopic = sameSubject && curr.chapterKey === next.chapterKey;

  let label: string;
  let chapterTag = '';

  if (sameTopic) {
    label = curr.chapterTitle ? `Далее в теме «${curr.chapterTitle}»` : 'Следующий урок';
  } else if (sameSubject) {
    label = 'Следующая тема';
    chapterTag = next.chapterTitle;
  } else if (sameGrade) {
    const subjLabel = formatSubjectLabel(next.subject, true);
    label =
      next.grade !== null
        ? `Дальше в ${next.grade} классе · ${subjLabel}`
        : `Дальше · ${subjLabel}`;
    chapterTag = next.chapterTitle;
  } else {
    const gradeText = next.grade !== null ? formatGradeLabel(next.grade) : UNGRADED_LABEL;
    const subjText = next.subject ? formatSubjectLabel(next.subject, true) : '';
    label = subjText ? `Дальше · ${gradeText}, ${subjText}` : `Дальше · ${gradeText}`;
    chapterTag = next.chapterTitle;
  }

  return {
    note: next.note,
    label,
    sameTopic,
    sameSubject,
    sameGrade,
    chapterTag,
  };
}
