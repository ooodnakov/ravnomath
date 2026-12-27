import { isDiagramKind, parseDiagram } from '../math/diagram.ts';
import { parseExpression } from '../math/expression.ts';
import { parseIntervalSet } from '../math/interval.ts';
import {
  isQuestionGroup,
  isRecord,
  isSafeImageUrl,
  LEAF_TYPES,
  MAX_NOTE_TEXTBOOKS,
  MAX_NUMBER_LEN,
  MAX_PROMPT_LEN,
  MAX_SOLUTION_LEN,
  MAX_SUBQUESTIONS,
  MAX_TOP_QUESTIONS,
  MAX_TOTAL_LEAVES,
  MAX_VISUAL_SPEC_LEN,
  MAX_VISUAL_TEXT_LEN,
  NOTE_GRADE_MAX,
  NOTE_GRADE_MIN,
  NOTE_TEXTBOOK_ID_RE,
  parseFraction,
  VISUAL_KINDS,
  type NormalizedNote,
  type NormalizedNoteTextbookRef,
  type NoteInput,
} from './types.ts';

const text = (x: unknown, max = 1000): x is string => typeof x === 'string' && x.trim().length > 0 && x.length <= max;

function validateVisual(visual: unknown): string | null {
  if (visual === undefined) return null;
  if (!isRecord(visual)) return 'Поле visual должно быть объектом';
  if (typeof visual.kind !== 'string' || !VISUAL_KINDS.has(visual.kind)) {
    return 'Укажите тип иллюстрации: plot, geometry, numberline, chart или image';
  }
  if (isDiagramKind(visual.kind)) {
    if (typeof visual.spec !== 'string' || !visual.spec.trim() || visual.spec.length > MAX_VISUAL_SPEC_LEN) {
      return 'Для графической схемы укажите непустое поле spec до 8000 символов';
    }
    const parsed = parseDiagram(visual.kind, visual.spec);
    if (!parsed.ok) {
      return `Ошибка в схеме ${visual.kind}: ${parsed.error}`;
    }
  } else if (typeof visual.url !== 'string' || !isSafeImageUrl(visual.url)) {
    return 'Для изображения укажите безопасный URL, начинающийся с / или https:// (до 1000 символов)';
  }
  if (visual.alt !== undefined && (typeof visual.alt !== 'string' || visual.alt.length > MAX_VISUAL_TEXT_LEN)) {
    return 'Описание alt должно быть строкой до 300 символов';
  }
  if (
    visual.caption !== undefined &&
    (typeof visual.caption !== 'string' || visual.caption.length > MAX_VISUAL_TEXT_LEN)
  ) {
    return 'Подпись caption должна быть строкой до 300 символов';
  }
  return null;
}

function validateSolution(solution: unknown): string | null {
  if (solution === undefined) return null;
  if (typeof solution !== 'string' || solution.length > MAX_SOLUTION_LEN) {
    return 'Разбор решения должен быть строкой до 6000 символов';
  }
  return null;
}

function validateLeafQuestion(q: unknown, ids: Set<string>): string | null {
  if (!isRecord(q)) return 'Проверьте id, условие и тип задания';
  const id = q.id;
  const prompt = q.prompt;
  const type = q.type;
  if (
    !text(id, 80) ||
    ids.has(id) ||
    !text(prompt, MAX_PROMPT_LEN) ||
    typeof type !== 'string' ||
    !LEAF_TYPES.has(type)
  ) {
    return 'Проверьте id, условие и тип задания';
  }
  ids.add(id);
  if (q.number !== undefined && (typeof q.number !== 'string' || q.number.trim().length > MAX_NUMBER_LEN)) {
    return 'Номер задания должен быть строкой до 24 символов';
  }
  if (q.topic !== undefined && (typeof q.topic !== 'string' || q.topic.trim().length > 60)) {
    return 'Проверьте тему задания';
  }
  if (q.hint !== undefined && typeof q.hint !== 'string') {
    return 'Подсказка должна быть текстом';
  }
  const visualErr = validateVisual(q.visual);
  if (visualErr) return visualErr;
  const solutionErr = validateSolution(q.solution);
  if (solutionErr) return solutionErr;
  if (
    q.maxPoints !== undefined &&
    (typeof q.maxPoints !== 'number' || !Number.isInteger(q.maxPoints) || q.maxPoints < 1 || q.maxPoints > 100)
  ) {
    return 'Максимум баллов должен быть целым числом от 1 до 100';
  }
  if (type === 'number' && (typeof q.answer !== 'number' || !Number.isFinite(q.answer))) {
    return 'Для числового задания укажите правильный ответ числом';
  }
  if (
    type === 'number_set' &&
    (!Array.isArray(q.answer) ||
      q.answer.length < 1 ||
      q.answer.length > 20 ||
      q.answer.some((x) => typeof x !== 'number' || !Number.isFinite(x)))
  ) {
    return 'Для задания с набором чисел укажите от 1 до 20 конечных чисел';
  }
  if (type === 'fraction' && !parseFraction(q.answer)) {
    return 'Для дробного задания укажите ответ вида 1/2';
  }
  if (
    type === 'choice' &&
    (!Array.isArray(q.options) ||
      q.options.length < 2 ||
      q.options.length > 10 ||
      q.options.some((x) => !text(x, 300)) ||
      new Set(q.options).size !== q.options.length ||
      typeof q.answer !== 'string' ||
      !q.options.includes(q.answer))
  ) {
    return 'У выбора должны быть разные варианты и ответ из списка';
  }
  if (type === 'multi_choice') {
    const validOptions =
      Array.isArray(q.options) &&
      q.options.length >= 2 &&
      q.options.length <= 10 &&
      !q.options.some((x) => !text(x, 300)) &&
      new Set(q.options).size === q.options.length;
    if (!validOptions) {
      return 'Для множественного выбора укажите от 2 до 10 разных вариантов и непустой список уникальных правильных ответов';
    }
    const opts = q.options as string[];
    if (
      !Array.isArray(q.answer) ||
      q.answer.length < 1 ||
      q.answer.length > opts.length ||
      q.answer.some((x) => typeof x !== 'string' || !opts.includes(x)) ||
      new Set(q.answer).size !== q.answer.length
    ) {
      return 'Для множественного выбора укажите от 2 до 10 разных вариантов и непустой список уникальных правильных ответов';
    }
  }
  if (type === 'interval') {
    if (typeof q.answer !== 'string' || !q.answer.trim() || q.answer.length > 500 || !parseIntervalSet(q.answer).ok) {
      return 'Для интервального задания укажите корректный числовой промежуток';
    }
    if (q.placeholder !== undefined && (typeof q.placeholder !== 'string' || q.placeholder.length > 160)) {
      return 'Подсказка ввода должна быть текстом до 160 символов';
    }
  }
  if (type === 'matching') {
    const validLeft =
      Array.isArray(q.left) &&
      q.left.length >= 2 &&
      q.left.length <= 12 &&
      !q.left.some((x) => !text(x, 300)) &&
      new Set(q.left).size === q.left.length;
    const validRight =
      Array.isArray(q.right) &&
      q.right.length >= 2 &&
      q.right.length <= 12 &&
      !q.right.some((x) => !text(x, 300)) &&
      new Set(q.right).size === q.right.length;
    if (!validLeft || !validRight || !isRecord(q.answer)) {
      return 'Для задания на соответствие укажите списки left и right (от 2 до 12 разных пунктов) и словарь ответов';
    }
    const leftItems = q.left as string[];
    const rightItems = q.right as string[];
    const ansKeys = Object.keys(q.answer);
    if (
      ansKeys.length !== leftItems.length ||
      leftItems.some(
        (key) =>
          !Object.prototype.hasOwnProperty.call(q.answer, key) ||
          typeof (q.answer as Record<string, unknown>)[key] !== 'string' ||
          !rightItems.includes((q.answer as Record<string, unknown>)[key] as string),
      )
    ) {
      return 'Ответ на соответствие должен сопоставлять каждый пункт из left с элементом из right';
    }
  }
  if (type === 'open') {
    if (q.answer !== undefined && (typeof q.answer !== 'string' || q.answer.length > 4000)) {
      return 'Для развёрнутого задания эталонный ответ должен быть текстом до 4000 символов';
    }
    if (q.rubric !== undefined && (typeof q.rubric !== 'string' || q.rubric.length > 2000)) {
      return 'Критерии проверки должны быть текстом до 2000 символов';
    }
  }
  if (type === 'expression') {
    if (
      q.variables !== undefined &&
      (!Array.isArray(q.variables) ||
        q.variables.length > 12 ||
        q.variables.some((v) => typeof v !== 'string' || !v.trim() || v.trim().length > 16))
    ) {
      return 'Список переменных должен быть массивом коротких строк';
    }
    const declaredVariables = Array.isArray(q.variables)
      ? q.variables.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim())
      : [];
    const exprOptions = declaredVariables.length > 0 ? { variables: declaredVariables } : undefined;
    const expected = typeof q.answer === 'string' ? q.answer : q.correct;
    if (
      typeof expected !== 'string' ||
      !expected.trim() ||
      expected.length > 500 ||
      !parseExpression(expected, exprOptions).ok
    ) {
      return 'Для алгебраического задания укажите корректное эталонное выражение';
    }
    if (q.placeholder !== undefined && (typeof q.placeholder !== 'string' || q.placeholder.length > 160)) {
      return 'Подсказка ввода должна быть текстом до 160 символов';
    }
  }
  return null;
}

export function validateHomework(h: unknown): string | null {
  if (
    !isRecord(h) ||
    !text(h.title, 160) ||
    !Array.isArray(h.questions) ||
    h.questions.length < 1 ||
    h.questions.length > MAX_TOP_QUESTIONS
  ) {
    return 'Нужны название и от 1 до 100 заданий';
  }
  const ids = new Set<string>();
  let totalLeaves = 0;
  for (const q of h.questions) {
    if (isQuestionGroup(q)) {
      const groupRec = q as unknown as Record<string, unknown>;
      if (groupRec.type !== undefined && groupRec.type !== 'group') {
        return 'Группа с подзаданиями должна иметь тип group или не указывать тип';
      }
      if (!text(groupRec.id, 80) || ids.has(groupRec.id) || !text(groupRec.prompt, MAX_PROMPT_LEN)) {
        return 'Проверьте id и общее условие группы заданий';
      }
      ids.add(groupRec.id);
      if (
        groupRec.number !== undefined &&
        (typeof groupRec.number !== 'string' || groupRec.number.trim().length > MAX_NUMBER_LEN)
      ) {
        return 'Номер задания должен быть строкой до 24 символов';
      }
      if (groupRec.topic !== undefined && (typeof groupRec.topic !== 'string' || groupRec.topic.trim().length > 60)) {
        return 'Проверьте тему задания';
      }
      if (groupRec.hint !== undefined && typeof groupRec.hint !== 'string') {
        return 'Подсказка должна быть текстом';
      }
      const groupVisualErr = validateVisual(groupRec.visual);
      if (groupVisualErr) return groupVisualErr;
      const groupSolutionErr = validateSolution(groupRec.solution);
      if (groupSolutionErr) return groupSolutionErr;
      if (
        !Array.isArray(groupRec.subquestions) ||
        groupRec.subquestions.length < 1 ||
        groupRec.subquestions.length > MAX_SUBQUESTIONS
      ) {
        return 'В группе должно быть от 1 до 50 подзаданий';
      }
      for (const sub of groupRec.subquestions) {
        if (isQuestionGroup(sub)) {
          return 'Вложенные группы подзаданий не поддерживаются';
        }
        const subErr = validateLeafQuestion(sub, ids);
        if (subErr) return subErr;
        totalLeaves += 1;
      }
    } else {
      const leafErr = validateLeafQuestion(q, ids);
      if (leafErr) return leafErr;
      totalLeaves += 1;
    }
  }
  if (totalLeaves < 1 || totalLeaves > MAX_TOTAL_LEAVES) {
    return 'В работе должно быть от 1 до 200 заданий с учётом подзаданий';
  }
  return null;
}

export function validateNote(n: unknown): string | null {
  if (!isRecord(n)) return 'Некорректные данные';
  if (typeof n.title !== 'string' || !n.title.trim() || n.title.trim().length > 160) {
    return 'Укажите название конспекта до 160 символов';
  }
  if (n.topic !== undefined && (typeof n.topic !== 'string' || n.topic.trim().length > 60)) {
    return 'Тема должна быть строкой до 60 символов';
  }
  if (n.summary !== undefined && (typeof n.summary !== 'string' || n.summary.trim().length > 300)) {
    return 'Краткое описание должно быть до 300 символов';
  }
  if (
    n.order !== undefined &&
    n.order !== null &&
    (typeof n.order !== 'number' || !Number.isFinite(n.order) || Math.abs(n.order) > 100000)
  ) {
    return 'Порядок должен быть числом от -100000 до 100000';
  }
  if (
    n.grade !== undefined &&
    n.grade !== null &&
    (typeof n.grade !== 'number' || !Number.isInteger(n.grade) || n.grade < NOTE_GRADE_MIN || n.grade > NOTE_GRADE_MAX)
  ) {
    return `Класс должен быть целым числом от ${NOTE_GRADE_MIN} до ${NOTE_GRADE_MAX}`;
  }
  if (n.subject !== undefined && (typeof n.subject !== 'string' || n.subject.trim().length > 80)) {
    return 'Предмет должен быть строкой до 80 символов';
  }
  if (typeof n.content !== 'string' || !n.content.trim()) return 'Добавьте текст конспекта';
  if (n.content.length > 40000) return 'Текст конспекта слишком длинный';
  if (n.textbooks !== undefined) {
    if (!Array.isArray(n.textbooks)) return 'Список учебников должен быть массивом';
    if (n.textbooks.length > MAX_NOTE_TEXTBOOKS) {
      return `К одному уроку можно привязать не более ${MAX_NOTE_TEXTBOOKS} учебников`;
    }
    for (const ref of n.textbooks) {
      if (!isRecord(ref)) return 'Некорректная ссылка на учебник';
      if (typeof ref.textbookId !== 'string' || !NOTE_TEXTBOOK_ID_RE.test(ref.textbookId.trim())) {
        return 'Идентификатор учебника должен содержать строчные латинские буквы, цифры, дефис или подчёркивание';
      }
      if (ref.section !== undefined && (typeof ref.section !== 'string' || ref.section.trim().length > 200)) {
        return 'Раздел учебника не должен превышать 200 символов';
      }
      if (ref.pages !== undefined && (typeof ref.pages !== 'string' || ref.pages.trim().length > 80)) {
        return 'Страницы не должны превышать 80 символов';
      }
    }
  }
  return null;
}

export function normalizeNote(n: NoteInput): NormalizedNote {
  let normalizedTextbooks: NormalizedNoteTextbookRef[] | undefined;
  if (Array.isArray(n.textbooks)) {
    const seen = new Set<string>();
    normalizedTextbooks = [];
    for (const ref of n.textbooks) {
      const textbookId = typeof ref?.textbookId === 'string' ? ref.textbookId.trim() : '';
      if (!textbookId) continue;
      const section = typeof ref.section === 'string' ? ref.section.trim() : '';
      const pages = typeof ref.pages === 'string' ? ref.pages.trim() : '';
      const key = `${textbookId}\0${section}`;
      if (seen.has(key)) continue;
      seen.add(key);
      normalizedTextbooks.push({ textbookId, section, pages });
    }
  }
  const normalizedGrade =
    n.grade === undefined
      ? undefined
      : typeof n.grade === 'number' &&
          Number.isInteger(n.grade) &&
          n.grade >= NOTE_GRADE_MIN &&
          n.grade <= NOTE_GRADE_MAX
        ? n.grade
        : null;
  const normalizedSubject = n.subject === undefined ? undefined : typeof n.subject === 'string' ? n.subject.trim() : '';
  return {
    title: n.title.trim(),
    topic: typeof n.topic === 'string' ? n.topic.trim() : '',
    summary: typeof n.summary === 'string' ? n.summary.trim() : '',
    order: typeof n.order === 'number' && Number.isFinite(n.order) ? Math.trunc(n.order) : null,
    content: n.content.replace(/\r\n?/g, '\n').trim(),
    ...(normalizedGrade !== undefined ? { grade: normalizedGrade } : {}),
    ...(normalizedSubject !== undefined ? { subject: normalizedSubject } : {}),
    ...(normalizedTextbooks !== undefined ? { textbooks: normalizedTextbooks } : {}),
  };
}
