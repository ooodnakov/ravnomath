import {
  MAX_PROMPT_LEN,
  MAX_SOLUTION_LEN,
  draftToVisual,
  emptyVisualDraft,
  leafToDraft,
  validateAndBuildLeafResult,
  visualToDraft,
} from './questionDraftModel.ts';
import type { LeafDraft, VisualDraft } from './questionDraftModel.ts';
import type {
  BankLeafQuestion,
  CreateBankItemBody,
  ExtendedQuestionType,
  QuestionBankItem,
} from '../../teacher/teacherTypes.ts';

export const BANK_GRADES = [5, 6, 7, 8, 9, 10, 11] as const;

export const BANK_SUBJECT_SUGGESTIONS = [
  'Математика',
  'Алгебра',
  'Геометрия',
  'Вероятность и статистика',
  'Алгебра и начала анализа',
  'Подготовка к ОГЭ',
  'Подготовка к ЕГЭ',
] as const;

export const DIFFICULTY_LABELS: Record<number, string> = {
  1: '1 — Базовый',
  2: '2 — Стандартный',
  3: '3 — Повышенный',
  4: '4 — Сложный',
  5: '5 — Олимпиадный',
};

export interface BankMatchLeftDraft {
  text: string;
  rightIndex: number;
}

export interface BankFormState {
  editingId: string | null;
  isGroup: boolean;
  groupSubquestions: BankLeafQuestion[];
  topic: string;
  difficulty: number;
  grade: string;
  subject: string;
  tagsText: string;
  textbookId: string;
  sectionRef: string;
  exerciseNumber: string;
  verified: boolean;
  type: ExtendedQuestionType;
  prompt: string;
  hint: string;
  solution: string;
  visual: VisualDraft;
  maxPoints: string;
  options: string[];
  correctOptionIndex: number;
  correctOptionIndices: number[];
  numberAnswer: string;
  numberSetAnswer: string;
  numerator: string;
  denominator: string;
  intervalAnswer: string;
  intervalPlaceholder: string;
  expressionAnswer: string;
  expressionPlaceholder: string;
  matchLeft: BankMatchLeftDraft[];
  matchRight: string[];
  openAnswer: string;
  openRubric: string;
}

export function emptyBankForm(): BankFormState {
  return {
    editingId: null,
    isGroup: false,
    groupSubquestions: [],
    topic: '',
    difficulty: 2,
    grade: '',
    subject: '',
    tagsText: '',
    textbookId: '',
    sectionRef: '',
    exerciseNumber: '',
    verified: false,
    type: 'choice',
    prompt: '',
    hint: '',
    solution: '',
    visual: emptyVisualDraft(),
    maxPoints: '1',
    options: ['', ''],
    correctOptionIndex: 0,
    correctOptionIndices: [0],
    numberAnswer: '',
    numberSetAnswer: '',
    numerator: '',
    denominator: '',
    intervalAnswer: '',
    intervalPlaceholder: '',
    expressionAnswer: '',
    expressionPlaceholder: '',
    matchLeft: [
      { text: '', rightIndex: 0 },
      { text: '', rightIndex: 1 },
    ],
    matchRight: ['', ''],
    openAnswer: '',
    openRubric: '',
  };
}

export function parseTagsInput(
  raw: string,
): { ok: true; tags: string[] } | { ok: false; error: string } {
  const parts = raw
    .split(/[,;]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of parts) {
    if (part.length > 40) {
      return { ok: false, error: 'Каждый тег должен быть не длиннее 40 символов.' };
    }
    const key = part.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      tags.push(part);
    }
  }
  if (tags.length > 20) {
    return { ok: false, error: 'Можно указать не более 20 тегов.' };
  }
  return { ok: true, tags };
}

export function bankFormToLeafDraft(form: BankFormState): LeafDraft {
  const options = form.options.map((text, idx) => ({ key: String(idx), text }));
  const matchRight = form.matchRight.map((text, idx) => ({ key: String(idx), text }));
  const matchLeft = form.matchLeft.map((item, idx) => ({
    key: String(idx),
    text: item.text,
    rightKey: String(item.rightIndex),
  }));
  return {
    key: 'bank',
    number: '',
    prompt: form.prompt,
    type: form.type,
    topic: form.topic,
    hint: form.hint,
    solution: form.solution,
    visual: form.visual,
    options,
    answerId: String(form.correctOptionIndex),
    multiAnswerIds: form.correctOptionIndices.map(String),
    numberAnswer: form.numberAnswer,
    numberSetAnswer: form.numberSetAnswer,
    numerator: form.numerator,
    denominator: form.denominator,
    intervalAnswer: form.intervalAnswer,
    intervalPlaceholder: form.intervalPlaceholder,
    expressionAnswer: form.expressionAnswer,
    variablesText: '',
    expressionPlaceholder: form.expressionPlaceholder,
    matchLeft,
    matchRight,
    openAnswer: form.openAnswer,
    rubric: form.openRubric,
    maxPoints: form.maxPoints,
  };
}

export function applyLeafDraftToBankForm(prev: BankFormState, leaf: LeafDraft): BankFormState {
  const nextAnswerIdx = leaf.options.findIndex((opt) => opt.key === leaf.answerId);
  const multiSet = new Set(leaf.multiAnswerIds);
  const nextMulti = leaf.options
    .map((opt, idx) => (multiSet.has(opt.key) ? idx : -1))
    .filter((idx) => idx >= 0);
  const rightIndexByKey = new Map(leaf.matchRight.map((item, idx) => [item.key, idx]));

  return {
    ...prev,
    options: leaf.options.map((opt) => opt.text),
    correctOptionIndex: nextAnswerIdx >= 0 ? nextAnswerIdx : 0,
    correctOptionIndices:
      leaf.options.length !== prev.options.length && nextMulti.length === 0 ? [0] : nextMulti,
    numberAnswer: leaf.numberAnswer,
    numberSetAnswer: leaf.numberSetAnswer,
    numerator: leaf.numerator,
    denominator: leaf.denominator,
    intervalAnswer: leaf.intervalAnswer,
    intervalPlaceholder: leaf.intervalPlaceholder,
    expressionAnswer: leaf.expressionAnswer,
    expressionPlaceholder: leaf.expressionPlaceholder,
    matchRight: leaf.matchRight.map((item) => item.text),
    matchLeft: leaf.matchLeft.map((item) => ({
      text: item.text,
      rightIndex: rightIndexByKey.get(item.rightKey) ?? 0,
    })),
    openAnswer: leaf.openAnswer,
    openRubric: leaf.rubric,
  };
}

export function bankFormFromItem(item: QuestionBankItem): BankFormState {
  const q = item.question;
  const form = emptyBankForm();
  form.editingId = item.id;
  form.topic = item.topic || q.topic || '';
  form.difficulty = Math.max(1, Math.min(5, item.difficulty || 2));
  form.grade = item.grade !== null && item.grade !== undefined ? String(item.grade) : '';
  form.subject = item.subject || '';
  form.tagsText = Array.isArray(item.tags) ? item.tags.join(', ') : '';
  form.textbookId = item.textbookId || '';
  form.sectionRef = item.sectionRef || '';
  form.exerciseNumber = item.exerciseNumber || '';
  form.verified = Boolean(item.verified);
  form.prompt = q.prompt || '';
  form.hint = q.hint || '';
  form.solution = typeof q.solution === 'string' ? q.solution : '';
  form.visual = visualToDraft(q.visual);

  if (q.type === 'group') {
    form.isGroup = true;
    form.groupSubquestions = Array.isArray(q.subquestions) ? [...q.subquestions] : [];
    form.type = 'open';
    form.maxPoints = '1';
    return form;
  }

  const leaf = leafToDraft({ ...q, type: q.type || 'choice' });
  const mapped = applyLeafDraftToBankForm(form, leaf);
  return {
    ...mapped,
    type: leaf.type,
    maxPoints: String(q.maxPoints ?? (leaf.type === 'open' ? 2 : 1)),
    correctOptionIndices:
      mapped.correctOptionIndices.length > 0 ? mapped.correctOptionIndices : [0],
  };
}

export function buildBankQuestionPayload(
  bankForm: BankFormState,
): { ok: true; payload: CreateBankItemBody } | { ok: false; error: string } {
  const topic = bankForm.topic.trim();
  if (topic.length > 60) {
    return { ok: false, error: 'Тема должна быть не длиннее 60 символов.' };
  }

  const subject = bankForm.subject.trim();
  if (subject.length > 80) {
    return { ok: false, error: 'Предмет должен быть не длиннее 80 символов.' };
  }

  let grade: number | null = null;
  if (bankForm.grade.trim()) {
    const parsedGrade = Number(bankForm.grade.trim());
    if (!Number.isInteger(parsedGrade) || parsedGrade < 5 || parsedGrade > 11) {
      return { ok: false, error: 'Класс должен быть целым числом от 5 до 11.' };
    }
    grade = parsedGrade;
  }

  const tagsRes = parseTagsInput(bankForm.tagsText);
  if (!tagsRes.ok) return tagsRes;

  const textbookId = bankForm.textbookId.trim().toLowerCase() || null;
  const sectionRef = bankForm.sectionRef.trim() || null;
  if (sectionRef && sectionRef.length > 200) {
    return { ok: false, error: 'Раздел учебника должен быть не длиннее 200 символов.' };
  }
  const exerciseNumber = bankForm.exerciseNumber.trim() || null;
  if (exerciseNumber && exerciseNumber.length > 60) {
    return { ok: false, error: 'Номер задачи должен быть не длиннее 60 символов.' };
  }

  const meta = {
    topic,
    difficulty: bankForm.difficulty,
    grade,
    subject,
    tags: tagsRes.tags,
    textbookId,
    sectionRef,
    exerciseNumber,
    verified: bankForm.verified,
  };

  if (bankForm.isGroup) {
    const prompt = bankForm.prompt.trim();
    if (!prompt) return { ok: false, error: 'Напишите условие задания.' };
    if (prompt.length > MAX_PROMPT_LEN) {
      return { ok: false, error: 'Условие задания не должно превышать 2000 символов.' };
    }
    const solution = bankForm.solution.trim();
    if (solution.length > MAX_SOLUTION_LEN) {
      return { ok: false, error: 'Пошаговое решение не должно превышать 6000 символов.' };
    }
    const visualRes = draftToVisual(bankForm.visual);
    if (!visualRes.ok) return visualRes;
    if (bankForm.groupSubquestions.length === 0) {
      return { ok: false, error: 'В группе должно быть хотя бы одно подзадание.' };
    }
    return {
      ok: true,
      payload: {
        ...meta,
        question: {
          id: 'q1',
          type: 'group',
          prompt,
          ...(topic ? { topic } : {}),
          ...(bankForm.hint.trim() ? { hint: bankForm.hint.trim() } : {}),
          ...(solution ? { solution } : {}),
          ...(visualRes.visual ? { visual: visualRes.visual } : {}),
          subquestions: bankForm.groupSubquestions,
        },
      },
    };
  }

  const built = validateAndBuildLeafResult(bankFormToLeafDraft(bankForm), 'q1', { mode: 'bank' });
  if (!built.ok) {
    return { ok: false, error: built.firstError };
  }

  return {
    ok: true,
    payload: {
      ...meta,
      question: built.question,
    },
  };
}
