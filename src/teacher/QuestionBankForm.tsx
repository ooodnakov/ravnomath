import { useRef } from 'react';
import type { FormEvent } from 'react';
import { Plus, X } from 'lucide-react';
import { AppSelect } from '../components/AppSelect';
import { formatAnswer, plural } from '../format';
import { isDiagramKind } from '../math/diagram';
import { formatMathAnswerForDisplay } from './teacherFormat';
import { expressionToLatex, parseExpression } from '../math/expression';
import { formatIntervalLatex, parseIntervalSet } from '../math/interval';
import { MathMarkdown } from '../math/MathMarkdown';
import { MathFormula, MathText } from '../math/MathText';
import {
  QuestionSolutionBlock,
  QuestionVisualBlock,
  draftToVisual,
  emptyVisualDraft,
  previewVisualFromDraft,
  visualToDraft,
} from '../math/QuestionVisualBlock';
import type { VisualDraft, VisualDraftKind } from '../math/QuestionVisualBlock';
import {
  LEAF_QUESTION_TYPE_LABELS,
  QUESTION_TYPE_LABELS as ALL_QUESTION_TYPE_LABELS,
  defaultSubNumber,
  formatNumberSetValue,
  parseNumberSetInput,
} from '../questions';
import type {
  BankLeafQuestion,
  CreateBankItemBody,
  ExtendedQuestionType,
  QuestionBankItem,
  TeacherQuestion,
} from './teacherTypes';

const DIAGRAM_FENCE_RE = /```(?:plot|geometry|numberline|chart)\b/i;

export const QUESTION_TYPE_LABELS = ALL_QUESTION_TYPE_LABELS;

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

const INTERVAL_KEYS = [
  { label: '−∞', insert: '-∞', aria: 'Минус бесконечность' },
  { label: '+∞', insert: '+∞', aria: 'Плюс бесконечность' },
  { label: '∪', insert: ' ∪ ', aria: 'Объединение' },
  { label: ';', insert: '; ', aria: 'Точка с запятой' },
  { label: '(', insert: '(', aria: 'Круглая открывающая скобка' },
  { label: ')', insert: ')', aria: 'Круглая закрывающая скобка' },
  { label: '[', insert: '[', aria: 'Квадратная открывающая скобка' },
  { label: ']', insert: ']', aria: 'Квадратная закрывающая скобка' },
  { label: '∅', insert: '∅', aria: 'Пустое множество' },
] as const;

const INTEGER_RE = /^[+-]?\d+$/;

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

function parseTagsInput(raw: string): { ok: true; tags: string[] } | { ok: false; error: string } {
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

export function bankFormFromItem(item: QuestionBankItem): BankFormState {
  const q = item.question;
  const form = emptyBankForm();
  form.editingId = item.id;
  form.topic = item.topic || q.topic || '';
  form.difficulty = Math.max(1, Math.min(5, item.difficulty || 2));
  form.grade = item.grade !== null && item.grade !== undefined ? String(item.grade) : '';
  form.subject = item.subject || '';
  form.tagsText = Array.isArray(item.tags) ? item.tags.join(', ') : '';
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

  form.type = q.type || 'choice';
  form.maxPoints = String(q.maxPoints ?? (q.type === 'open' ? 2 : 1));

  if (q.type === 'choice') {
    const opts = Array.isArray(q.options) && q.options.length >= 2 ? [...q.options] : ['', ''];
    form.options = opts;
    const ansIdx = typeof q.answer === 'string' ? opts.indexOf(q.answer) : 0;
    form.correctOptionIndex = ansIdx >= 0 ? ansIdx : 0;
  } else if (q.type === 'multi_choice') {
    const opts = Array.isArray(q.options) && q.options.length >= 2 ? [...q.options] : ['', ''];
    form.options = opts;
    const expectedSet = new Set(
      Array.isArray(q.answer)
        ? q.answer.filter((v): v is string => typeof v === 'string')
        : [],
    );
    const indices = opts
      .map((opt, idx) => (expectedSet.has(opt) ? idx : -1))
      .filter((idx) => idx >= 0);
    form.correctOptionIndices = indices.length > 0 ? indices : [0];
  } else if (q.type === 'number') {
    form.numberAnswer =
      q.answer !== undefined && typeof q.answer !== 'object' ? String(q.answer) : '';
  } else if (q.type === 'number_set') {
    if (Array.isArray(q.answer)) {
      const nums = q.answer.filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
      form.numberSetAnswer = formatNumberSetValue(nums);
    }
  } else if (q.type === 'fraction') {
    if (typeof q.answer === 'string' && q.answer.includes('/')) {
      const [num, den] = q.answer.split('/');
      form.numerator = (num ?? '').trim();
      form.denominator = (den ?? '').trim();
    } else if (
      q.answer &&
      typeof q.answer === 'object' &&
      !Array.isArray(q.answer) &&
      'numerator' in q.answer &&
      'denominator' in q.answer
    ) {
      form.numerator = String(q.answer.numerator);
      form.denominator = String(q.answer.denominator);
    }
  } else if (q.type === 'interval') {
    form.intervalAnswer = typeof q.answer === 'string' ? q.answer : '';
    form.intervalPlaceholder = typeof q.placeholder === 'string' ? q.placeholder : '';
  } else if (q.type === 'expression') {
    form.expressionAnswer = typeof q.answer === 'string' ? q.answer : '';
    form.expressionPlaceholder = typeof q.placeholder === 'string' ? q.placeholder : '';
  } else if (q.type === 'matching') {
    const right = Array.isArray(q.right) && q.right.length >= 2 ? [...q.right] : ['', ''];
    const left = Array.isArray(q.left) && q.left.length >= 2 ? [...q.left] : ['', ''];
    const answerRecord =
      q.answer && typeof q.answer === 'object' && !Array.isArray(q.answer)
        ? (q.answer as Record<string, string>)
        : {};
    form.matchRight = right;
    form.matchLeft = left.map((text) => {
      const target = answerRecord[text] ?? '';
      const rIdx = right.indexOf(target);
      return { text, rightIndex: rIdx >= 0 ? rIdx : 0 };
    });
  } else if (q.type === 'open') {
    form.openAnswer = typeof q.answer === 'string' ? q.answer : '';
    form.openRubric = q.rubric ?? '';
  }

  return form;
}

export function buildBankQuestionPayload(
  bankForm: BankFormState,
):
  | { ok: true; payload: CreateBankItemBody }
  | { ok: false; error: string } {
  const prompt = bankForm.prompt.trim();
  if (!prompt) return { ok: false, error: 'Напишите условие задания.' };
  if (prompt.length > 2000) {
    return { ok: false, error: 'Условие задания не должно превышать 2000 символов.' };
  }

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

  const solution = bankForm.solution.trim();
  if (solution.length > 6000) {
    return { ok: false, error: 'Пошаговое решение не должно превышать 6000 символов.' };
  }

  const visualRes = draftToVisual(bankForm.visual);
  if (!visualRes.ok) return visualRes;

  const meta = {
    topic,
    difficulty: bankForm.difficulty,
    grade,
    subject,
    tags: tagsRes.tags,
    verified: bankForm.verified,
  };

  if (bankForm.isGroup) {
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

  const maxPts = Number(bankForm.maxPoints);
  if (!Number.isInteger(maxPts) || maxPts < 1 || maxPts > 100) {
    return { ok: false, error: 'Максимум баллов должен быть целым числом от 1 до 100.' };
  }

  const base: TeacherQuestion = {
    id: 'q1',
    type: bankForm.type,
    prompt,
    maxPoints: maxPts,
    ...(topic ? { topic } : {}),
    ...(bankForm.hint.trim() ? { hint: bankForm.hint.trim() } : {}),
    ...(solution ? { solution } : {}),
    ...(visualRes.visual ? { visual: visualRes.visual } : {}),
  };

  if (bankForm.type === 'choice') {
    const options = bankForm.options.map((o) => o.trim());
    if (options.length < 2 || options.some((o) => !o)) {
      return { ok: false, error: 'Заполните не меньше двух вариантов ответа.' };
    }
    if (new Set(options).size !== options.length) {
      return { ok: false, error: 'Варианты ответа не должны повторяться.' };
    }
    const chosen = options[bankForm.correctOptionIndex] ?? options[0];
    return {
      ok: true,
      payload: { ...meta, question: { ...base, options, answer: chosen } },
    };
  }

  if (bankForm.type === 'multi_choice') {
    const options = bankForm.options.map((o) => o.trim());
    if (options.length < 2 || options.some((o) => !o)) {
      return { ok: false, error: 'Заполните не меньше двух вариантов ответа.' };
    }
    if (new Set(options).size !== options.length) {
      return { ok: false, error: 'Варианты ответа не должны повторяться.' };
    }
    const idxSet = new Set(bankForm.correctOptionIndices);
    const chosen = options.filter((_, idx) => idxSet.has(idx));
    if (chosen.length === 0) {
      return { ok: false, error: 'Отметьте хотя бы один правильный вариант ответа.' };
    }
    return {
      ok: true,
      payload: { ...meta, question: { ...base, options, answer: chosen } },
    };
  }

  if (bankForm.type === 'number') {
    const raw = bankForm.numberAnswer.trim().replace(',', '.');
    const num = Number(raw);
    if (!raw || !Number.isFinite(num)) {
      return { ok: false, error: 'Введите правильный числовой ответ.' };
    }
    return {
      ok: true,
      payload: { ...meta, question: { ...base, answer: num } },
    };
  }

  if (bankForm.type === 'number_set') {
    const parsed = parseNumberSetInput(bankForm.numberSetAnswer);
    if (!parsed.ok) {
      return { ok: false, error: parsed.error };
    }
    return {
      ok: true,
      payload: { ...meta, question: { ...base, answer: parsed.values } },
    };
  }

  if (bankForm.type === 'fraction') {
    const numRaw = bankForm.numerator.trim();
    const denRaw = bankForm.denominator.trim();
    if (!INTEGER_RE.test(numRaw) || !INTEGER_RE.test(denRaw) || Number(denRaw) === 0) {
      return {
        ok: false,
        error: 'Укажите целые числитель и знаменатель, знаменатель не равен нулю.',
      };
    }
    return {
      ok: true,
      payload: {
        ...meta,
        question: { ...base, answer: `${Number(numRaw)}/${Number(denRaw)}` },
      },
    };
  }

  if (bankForm.type === 'interval') {
    const raw = bankForm.intervalAnswer.trim();
    const parsed = parseIntervalSet(raw);
    if (!raw || !parsed.ok) {
      return {
        ok: false,
        error: parsed.error || 'Введите корректный числовой промежуток.',
      };
    }
    const placeholder = bankForm.intervalPlaceholder.trim();
    if (placeholder.length > 160) {
      return {
        ok: false,
        error: 'Пример ввода должен быть не длиннее 160 символов.',
      };
    }
    return {
      ok: true,
      payload: {
        ...meta,
        question: {
          ...base,
          answer: raw,
          ...(placeholder ? { placeholder } : {}),
        },
      },
    };
  }

  if (bankForm.type === 'expression') {
    const expr = bankForm.expressionAnswer.trim();
    const parsed = parseExpression(expr);
    if (!expr || !parsed.ok) {
      return {
        ok: false,
        error: parsed.error || 'Введите корректное алгебраическое выражение.',
      };
    }
    const placeholder = bankForm.expressionPlaceholder.trim();
    if (placeholder.length > 160) {
      return {
        ok: false,
        error: 'Подсказка в поле ввода должна быть не длиннее 160 символов.',
      };
    }
    return {
      ok: true,
      payload: {
        ...meta,
        question: {
          ...base,
          answer: expr,
          ...(placeholder ? { placeholder } : {}),
          ...(parsed.variables.length > 0 ? { variables: parsed.variables } : {}),
        },
      },
    };
  }

  if (bankForm.type === 'matching') {
    const left = bankForm.matchLeft.map((item) => item.text.trim());
    const right = bankForm.matchRight.map((item) => item.trim());
    if (left.length < 2 || left.some((t) => !t)) {
      return { ok: false, error: 'Заполните не меньше двух пунктов слева.' };
    }
    if (new Set(left).size !== left.length) {
      return { ok: false, error: 'Пункты слева не должны повторяться.' };
    }
    if (right.length < 2 || right.some((t) => !t)) {
      return { ok: false, error: 'Заполните не меньше двух вариантов справа.' };
    }
    if (new Set(right).size !== right.length) {
      return { ok: false, error: 'Варианты справа не должны повторяться.' };
    }
    const answer: Record<string, string> = {};
    for (let i = 0; i < bankForm.matchLeft.length; i += 1) {
      const lText = left[i];
      const rText = right[bankForm.matchLeft[i].rightIndex];
      if (!rText) {
        return { ok: false, error: 'Выберите соответствие для каждого пункта слева.' };
      }
      answer[lText] = rText;
    }
    return {
      ok: true,
      payload: {
        ...meta,
        question: { ...base, left, right, answer },
      },
    };
  }

  return {
    ok: true,
    payload: {
      ...meta,
      question: {
        ...base,
        ...(bankForm.openAnswer.trim() ? { answer: bankForm.openAnswer.trim() } : {}),
        ...(bankForm.openRubric.trim() ? { rubric: bankForm.openRubric.trim() } : {}),
      },
    },
  };
}

export interface QuestionBankFormProps {
  uid: string;
  form: BankFormState;
  error: string | null;
  saving: boolean;
  onChange: (updater: (prev: BankFormState) => BankFormState) => void;
  onClose: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}

export function QuestionBankForm({
  uid,
  form,
  error,
  saving,
  onChange,
  onClose,
  onSubmit,
}: QuestionBankFormProps) {
  const intervalInputRef = useRef<HTMLInputElement | null>(null);
  const visualPreview = previewVisualFromDraft(form.visual);
  const parsedTagsPreview = form.tagsText.trim() ? parseTagsInput(form.tagsText) : null;

  const insertIntervalToken = (token: string) => {
    const el = intervalInputRef.current;
    const currentVal = form.intervalAnswer;
    const start =
      el && typeof el.selectionStart === 'number' ? el.selectionStart : currentVal.length;
    const end = el && typeof el.selectionEnd === 'number' ? el.selectionEnd : start;
    const nextValue = `${currentVal.slice(0, start)}${token}${currentVal.slice(end)}`;
    const nextCaret = start + token.length;
    onChange((prev) => ({ ...prev, intervalAnswer: nextValue }));
    if (el) {
      el.focus();
      requestAnimationFrame(() => {
        el.setSelectionRange(nextCaret, nextCaret);
      });
    }
  };

  return (
    <form className="sheet teacher-panel-card teacher-form" onSubmit={onSubmit}>
      <div className="teacher-panel-card__head">
        <h3>
          {form.editingId
            ? form.isGroup
              ? 'Редактирование группы заданий'
              : 'Редактирование задания'
            : 'Новое задание в банк'}
        </h3>
        <button type="button" className="btn btn--quiet teacher-btn-sm" onClick={onClose}>
          <X size={16} aria-hidden="true" />
          <span>Закрыть</span>
        </button>
      </div>

      <datalist id={`${uid}-bank-subjects`}>
        {BANK_SUBJECT_SUGGESTIONS.map((subj) => (
          <option key={subj} value={subj} />
        ))}
      </datalist>

      <div className="teacher-form-row">
        {form.isGroup ? (
          <div className="field">
            <span className="field__label">Тип задания</span>
            <div className="bank-form-static-value">
              <span className="teacher-pill">{QUESTION_TYPE_LABELS.group}</span>
              <span className="meta num">
                {form.groupSubquestions.length}{' '}
                {plural(form.groupSubquestions.length, [
                  'подзадание',
                  'подзадания',
                  'подзаданий',
                ])}
              </span>
            </div>
          </div>
        ) : (
          <div className="field">
            <label className="field__label" htmlFor={`${uid}-bank-type`}>
              Тип задания
            </label>
            <AppSelect
              id={`${uid}-bank-type`}
              className="teacher-select"
              value={form.type}
              onValueChange={(nextValue) =>
                onChange((prev) => ({
                  ...prev,
                  type: nextValue as ExtendedQuestionType,
                  maxPoints:
                    nextValue === 'open' && prev.maxPoints === '1' ? '2' : prev.maxPoints,
                }))
              }
              options={(Object.keys(LEAF_QUESTION_TYPE_LABELS) as ExtendedQuestionType[]).map(
                (t) => ({
                  value: t,
                  label: LEAF_QUESTION_TYPE_LABELS[t],
                }),
              )}
            />
          </div>
        )}

        <div className="field">
          <label className="field__label" htmlFor={`${uid}-bank-topic`}>
            Тема
          </label>
          <input
            id={`${uid}-bank-topic`}
            className="input"
            type="text"
            list={`${uid}-topics`}
            autoComplete="off"
            value={form.topic}
            placeholder="Дроби, Уравнения…"
            onChange={(event) => onChange((prev) => ({ ...prev, topic: event.target.value }))}
          />
        </div>

        <div className="field">
          <label className="field__label" htmlFor={`${uid}-bank-diff`}>
            Сложность
          </label>
          <AppSelect
            id={`${uid}-bank-diff`}
            className="teacher-select"
            value={String(form.difficulty)}
            onValueChange={(nextValue) =>
              onChange((prev) => ({ ...prev, difficulty: Number(nextValue) }))
            }
            options={[1, 2, 3, 4, 5].map((lvl) => ({
              value: String(lvl),
              label: DIFFICULTY_LABELS[lvl],
            }))}
          />
        </div>

        {!form.isGroup ? (
          <div className="field field--narrow">
            <label className="field__label" htmlFor={`${uid}-bank-points`}>
              Баллы
            </label>
            <input
              id={`${uid}-bank-points`}
              className="input num"
              type="number"
              min={1}
              max={100}
              value={form.maxPoints}
              onChange={(event) => onChange((prev) => ({ ...prev, maxPoints: event.target.value }))}
            />
          </div>
        ) : null}
      </div>

      <div className="teacher-form-row">
        <div className="field field--narrow">
          <label className="field__label" htmlFor={`${uid}-bank-grade`}>
            Класс
          </label>
          <AppSelect
            id={`${uid}-bank-grade`}
            className="teacher-select"
            value={form.grade}
            onValueChange={(nextValue) => onChange((prev) => ({ ...prev, grade: nextValue }))}
            options={[
              { value: '', label: 'Не указан' },
              ...BANK_GRADES.map((g) => ({
                value: String(g),
                label: `${g} класс`,
              })),
            ]}
          />
        </div>

        <div className="field field--medium">
          <label className="field__label" htmlFor={`${uid}-bank-subject`}>
            Предмет
          </label>
          <input
            id={`${uid}-bank-subject`}
            className="input"
            type="text"
            list={`${uid}-bank-subjects`}
            autoComplete="off"
            maxLength={80}
            value={form.subject}
            placeholder="Алгебра, Геометрия…"
            onChange={(event) => onChange((prev) => ({ ...prev, subject: event.target.value }))}
          />
        </div>

        <div className="field">
          <label className="field__label" htmlFor={`${uid}-bank-tags`}>
            Теги (через запятую)
          </label>
          <input
            id={`${uid}-bank-tags`}
            className="input"
            type="text"
            autoComplete="off"
            value={form.tagsText}
            placeholder="ОГЭ, уравнения, тренировка"
            onChange={(event) => onChange((prev) => ({ ...prev, tagsText: event.target.value }))}
          />
          {parsedTagsPreview && parsedTagsPreview.ok && parsedTagsPreview.tags.length > 0 ? (
            <div className="bank-meta-pills">
              {parsedTagsPreview.tags.map((tag) => (
                <span key={tag} className="teacher-pill">
                  {tag}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      </div>

      <label className="teacher-checkbox">
        <input
          type="checkbox"
          checked={form.verified}
          onChange={(event) => onChange((prev) => ({ ...prev, verified: event.target.checked }))}
        />
        <span>Проверено преподавателем</span>
      </label>

      <div className="field">
        <label className="field__label" htmlFor={`${uid}-bank-prompt`}>
          {form.isGroup ? 'Общее условие группы' : 'Условие задания'}
        </label>
        <textarea
          id={`${uid}-bank-prompt`}
          className="input split-comment-area"
          rows={3}
          value={form.prompt}
          placeholder="Напишите условие, формулы заключайте в $...$…"
          onChange={(event) => onChange((prev) => ({ ...prev, prompt: event.target.value }))}
        />
        {form.prompt.trim() ? (
          <div className="annotator-preview">
            <span className="meta">Предпросмотр</span>
            {DIAGRAM_FENCE_RE.test(form.prompt) ? (
              <MathMarkdown content={form.prompt.trim()} className="teacher-md-compact" />
            ) : (
              <MathText text={form.prompt.trim()} />
            )}
          </div>
        ) : null}
      </div>

      {form.isGroup ? (
        <div className="bank-group-preview">
          <span className="field__label">
            Подзадания группы ({form.groupSubquestions.length})
          </span>
          <p className="meta">
            Состав подзаданий сохранится без изменений. Здесь можно обновить общее условие,
            иллюстрацию, разбор и метаданные группы.
          </p>
          <ol className="bank-group-preview__list">
            {form.groupSubquestions.map((sub, idx) => (
              <li key={sub.id || idx} className="bank-group-preview__item">
                <div className="bank-card__tags">
                  <span className="teacher-pill num">
                    {sub.number?.trim() || defaultSubNumber(idx)}
                  </span>
                  <span className="teacher-pill">
                    {QUESTION_TYPE_LABELS[sub.type] ?? sub.type}
                  </span>
                </div>
                <div className="bank-group-preview__prompt">
                  <MathText text={sub.prompt} />
                </div>
                {sub.answer !== undefined ? (
                  <span className="meta">
                    Ответ: <MathText text={formatMathAnswerForDisplay(formatAnswer(sub.answer))} />
                  </span>
                ) : null}
              </li>
            ))}
          </ol>
        </div>
      ) : null}

      {!form.isGroup && (form.type === 'choice' || form.type === 'multi_choice') ? (
        <div className="teacher-form">
          <span className="field__label">
            {form.type === 'multi_choice'
              ? 'Варианты ответа (отметьте все правильные)'
              : 'Варианты ответа'}
          </span>
          {form.options.map((opt, idx) => {
            const multiChecked = form.correctOptionIndices.includes(idx);
            return (
              <div key={idx} className="bank-option-row">
                {form.type === 'multi_choice' ? (
                  <label className="bank-option-row__check" title="Правильный вариант">
                    <input
                      type="checkbox"
                      checked={multiChecked}
                      aria-label={`Отметить вариант ${idx + 1} как правильный`}
                      onChange={(event) => {
                        const checked = event.target.checked;
                        onChange((prev) => ({
                          ...prev,
                          correctOptionIndices: checked
                            ? [...new Set([...prev.correctOptionIndices, idx])]
                            : prev.correctOptionIndices.filter((i) => i !== idx),
                        }));
                      }}
                    />
                  </label>
                ) : null}
                <div className="bank-option-row__input">
                  <input
                    className="input"
                    type="text"
                    value={opt}
                    aria-label={`Вариант ${idx + 1}`}
                    placeholder={`Вариант ${idx + 1}…`}
                    onChange={(event) =>
                      onChange((prev) => ({
                        ...prev,
                        options: prev.options.map((v, i) => (i === idx ? event.target.value : v)),
                      }))
                    }
                  />
                  {opt.includes('$') ? (
                    <div className="bank-option-row__preview">
                      <MathText text={opt} />
                    </div>
                  ) : null}
                </div>
                <button
                  type="button"
                  className="annotator-item__delete"
                  aria-label={`Удалить вариант ${idx + 1}`}
                  disabled={form.options.length <= 2}
                  onClick={() =>
                    onChange((prev) => {
                      const nextOpts = prev.options.filter((_, i) => i !== idx);
                      const nextMulti = prev.correctOptionIndices
                        .filter((i) => i !== idx)
                        .map((i) => (i > idx ? i - 1 : i));
                      return {
                        ...prev,
                        options: nextOpts,
                        correctOptionIndex: Math.min(prev.correctOptionIndex, nextOpts.length - 1),
                        correctOptionIndices: nextMulti.length > 0 ? nextMulti : [0],
                      };
                    })
                  }
                >
                  <X size={15} aria-hidden="true" />
                </button>
              </div>
            );
          })}
          <div className="teacher-form-row">
            <button
              type="button"
              className="btn btn--secondary teacher-btn-sm"
              disabled={form.options.length >= 10}
              onClick={() => onChange((prev) => ({ ...prev, options: [...prev.options, ''] }))}
            >
              <Plus size={15} aria-hidden="true" />
              <span>Добавить вариант</span>
            </button>

            {form.type === 'choice' ? (
              <div className="field">
                <label className="field__label" htmlFor={`${uid}-bank-correct-choice`}>
                  Правильный вариант
                </label>
                <AppSelect
                  id={`${uid}-bank-correct-choice`}
                  className="teacher-select"
                  value={String(form.correctOptionIndex)}
                  onValueChange={(nextValue) =>
                    onChange((prev) => ({
                      ...prev,
                      correctOptionIndex: Number(nextValue),
                    }))
                  }
                  options={form.options.map((opt, idx) => ({
                    value: String(idx),
                    label: opt.trim() || `Вариант ${idx + 1}`,
                  }))}
                />
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {!form.isGroup && form.type === 'number' ? (
        <div className="field field--medium">
          <label className="field__label" htmlFor={`${uid}-bank-num-ans`}>
            Правильный ответ числом
          </label>
          <input
            id={`${uid}-bank-num-ans`}
            className="input num"
            type="text"
            inputMode="decimal"
            value={form.numberAnswer}
            placeholder="Например, 42…"
            onChange={(event) =>
              onChange((prev) => ({ ...prev, numberAnswer: event.target.value }))
            }
          />
        </div>
      ) : null}

      {!form.isGroup && form.type === 'number_set' ? (
        <div className="field">
          <label className="field__label" htmlFor={`${uid}-bank-numset-ans`}>
            Правильный набор чисел
          </label>
          <input
            id={`${uid}-bank-numset-ans`}
            className="input num"
            type="text"
            autoComplete="off"
            value={form.numberSetAnswer}
            placeholder="Например: -2; 5 или ±3"
            onChange={(event) =>
              onChange((prev) => ({ ...prev, numberSetAnswer: event.target.value }))
            }
          />
          {form.numberSetAnswer.trim() ? (() => {
            const parsed = parseNumberSetInput(form.numberSetAnswer);
            return (
              <div className="annotator-preview">
                <span className="meta">
                  {parsed.ok
                    ? `Распознано чисел (${parsed.values.length}): ${formatNumberSetValue(parsed.values)}`
                    : parsed.error}
                </span>
              </div>
            );
          })() : null}
        </div>
      ) : null}

      {!form.isGroup && form.type === 'fraction' ? (
        <div className="bank-fraction-row">
          <div className="field field--narrow">
            <label className="field__label" htmlFor={`${uid}-bank-frac-num`}>
              Числитель
            </label>
            <input
              id={`${uid}-bank-frac-num`}
              className="input num"
              type="text"
              inputMode="numeric"
              value={form.numerator}
              placeholder="3…"
              onChange={(event) =>
                onChange((prev) => ({ ...prev, numerator: event.target.value }))
              }
            />
          </div>
          <span className="bank-fraction-slash" aria-hidden="true">
            /
          </span>
          <div className="field field--narrow">
            <label className="field__label" htmlFor={`${uid}-bank-frac-den`}>
              Знаменатель
            </label>
            <input
              id={`${uid}-bank-frac-den`}
              className="input num"
              type="text"
              inputMode="numeric"
              value={form.denominator}
              placeholder="4…"
              onChange={(event) =>
                onChange((prev) => ({ ...prev, denominator: event.target.value }))
              }
            />
          </div>
        </div>
      ) : null}

      {!form.isGroup && form.type === 'interval' ? (
        <div className="teacher-form">
          <div className="field">
            <label className="field__label" htmlFor={`${uid}-bank-interval-ans`}>
              Правильный числовой промежуток
            </label>
            <input
              ref={intervalInputRef}
              id={`${uid}-bank-interval-ans`}
              className="input"
              type="text"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              value={form.intervalAnswer}
              placeholder="Например: (-∞; 2] ∪ (4; +∞)"
              onChange={(event) =>
                onChange((prev) => ({ ...prev, intervalAnswer: event.target.value }))
              }
            />
            <div className="bank-interval-keys" role="toolbar" aria-label="Символы промежутка">
              {INTERVAL_KEYS.map((key) => (
                <button
                  key={key.label}
                  type="button"
                  className="bank-interval-key"
                  aria-label={key.aria}
                  title={key.aria}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => insertIntervalToken(key.insert)}
                >
                  {key.label}
                </button>
              ))}
            </div>
            {form.intervalAnswer.trim() ? (() => {
              const parsed = parseIntervalSet(form.intervalAnswer.trim());
              return (
                <div className="annotator-preview">
                  {parsed.ok ? (
                    <>
                      <span className="meta">Предпросмотр</span>
                      <MathFormula value={formatIntervalLatex(parsed)} />
                    </>
                  ) : (
                    <span className="meta">{parsed.error}</span>
                  )}
                </div>
              );
            })() : null}
          </div>

          <div className="field field--medium">
            <label className="field__label" htmlFor={`${uid}-bank-interval-placeholder`}>
              Пример ввода для ученика
            </label>
            <input
              id={`${uid}-bank-interval-placeholder`}
              className="input"
              type="text"
              autoComplete="off"
              maxLength={160}
              value={form.intervalPlaceholder}
              placeholder="Необязательно. Например: (-∞; 5]"
              onChange={(event) =>
                onChange((prev) => ({ ...prev, intervalPlaceholder: event.target.value }))
              }
            />
          </div>
        </div>
      ) : null}

      {!form.isGroup && form.type === 'expression' ? (
        <div className="teacher-form">
          <div className="field">
            <label className="field__label" htmlFor={`${uid}-bank-expr-ans`}>
              Правильное алгебраическое выражение
            </label>
            <input
              id={`${uid}-bank-expr-ans`}
              className="input"
              type="text"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              value={form.expressionAnswer}
              placeholder="Например, 2(x + 2) или x^2 - 1…"
              onChange={(event) =>
                onChange((prev) => ({ ...prev, expressionAnswer: event.target.value }))
              }
            />
            {form.expressionAnswer.trim() ? (() => {
              const parsed = parseExpression(form.expressionAnswer.trim());
              return (
                <div className="annotator-preview">
                  <span className="meta">
                    {parsed.ok
                      ? parsed.variables.length > 0
                        ? `Предпросмотр · переменные: ${parsed.variables.join(', ')}`
                        : 'Предпросмотр · числовое выражение'
                      : parsed.error}
                  </span>
                  <MathFormula value={expressionToLatex(form.expressionAnswer.trim())} />
                </div>
              );
            })() : null}
          </div>

          <div className="field field--medium">
            <label className="field__label" htmlFor={`${uid}-bank-expr-placeholder`}>
              Пример ввода для ученика
            </label>
            <input
              id={`${uid}-bank-expr-placeholder`}
              className="input"
              type="text"
              autoComplete="off"
              value={form.expressionPlaceholder}
              placeholder="Необязательно. Например: 2(x + 2)"
              onChange={(event) =>
                onChange((prev) => ({ ...prev, expressionPlaceholder: event.target.value }))
              }
            />
          </div>
        </div>
      ) : null}

      {!form.isGroup && form.type === 'matching' ? (
        <div className="teacher-form">
          <span className="field__label">Варианты справа</span>
          {form.matchRight.map((rightItem, rIdx) => (
            <div key={rIdx} className="bank-option-row">
              <div className="bank-option-row__input">
                <input
                  className="input"
                  type="text"
                  value={rightItem}
                  aria-label={`Вариант справа ${rIdx + 1}`}
                  placeholder={`Вариант справа ${rIdx + 1}…`}
                  onChange={(event) =>
                    onChange((prev) => ({
                      ...prev,
                      matchRight: prev.matchRight.map((v, i) =>
                        i === rIdx ? event.target.value : v,
                      ),
                    }))
                  }
                />
              </div>
              <button
                type="button"
                className="annotator-item__delete"
                aria-label={`Удалить вариант справа ${rIdx + 1}`}
                disabled={form.matchRight.length <= 2}
                onClick={() =>
                  onChange((prev) => {
                    const nextRight = prev.matchRight.filter((_, i) => i !== rIdx);
                    const nextLeft = prev.matchLeft.map((item) => ({
                      ...item,
                      rightIndex:
                        item.rightIndex === rIdx
                          ? 0
                          : item.rightIndex > rIdx
                            ? item.rightIndex - 1
                            : item.rightIndex,
                    }));
                    return { ...prev, matchRight: nextRight, matchLeft: nextLeft };
                  })
                }
              >
                <X size={15} aria-hidden="true" />
              </button>
            </div>
          ))}
          <div>
            <button
              type="button"
              className="btn btn--secondary teacher-btn-sm"
              disabled={form.matchRight.length >= 12}
              onClick={() =>
                onChange((prev) => ({ ...prev, matchRight: [...prev.matchRight, ''] }))
              }
            >
              <Plus size={15} aria-hidden="true" />
              <span>Добавить вариант справа</span>
            </button>
          </div>

          <span className="field__label">Пункты слева и верное соответствие</span>
          {form.matchLeft.map((leftItem, lIdx) => (
            <div key={lIdx} className="bank-match-row">
              <input
                className="input"
                type="text"
                value={leftItem.text}
                aria-label={`Пункт слева ${lIdx + 1}`}
                placeholder={`Пункт слева ${lIdx + 1}…`}
                onChange={(event) =>
                  onChange((prev) => ({
                    ...prev,
                    matchLeft: prev.matchLeft.map((item, i) =>
                      i === lIdx ? { ...item, text: event.target.value } : item,
                    ),
                  }))
                }
              />
              <AppSelect
                className="teacher-select"
                ariaLabel={`Соответствие для пункта ${lIdx + 1}`}
                value={String(leftItem.rightIndex)}
                onValueChange={(nextValue) =>
                  onChange((prev) => ({
                    ...prev,
                    matchLeft: prev.matchLeft.map((item, i) =>
                      i === lIdx ? { ...item, rightIndex: Number(nextValue) } : item,
                    ),
                  }))
                }
                options={form.matchRight.map((rText, rIdx) => ({
                  value: String(rIdx),
                  label: rText.trim() || `Вариант ${rIdx + 1}`,
                }))}
              />
              <button
                type="button"
                className="annotator-item__delete"
                aria-label={`Удалить пункт слева ${lIdx + 1}`}
                disabled={form.matchLeft.length <= 2}
                onClick={() =>
                  onChange((prev) => ({
                    ...prev,
                    matchLeft: prev.matchLeft.filter((_, i) => i !== lIdx),
                  }))
                }
              >
                <X size={15} aria-hidden="true" />
              </button>
            </div>
          ))}
          <div>
            <button
              type="button"
              className="btn btn--secondary teacher-btn-sm"
              disabled={form.matchLeft.length >= 12}
              onClick={() =>
                onChange((prev) => ({
                  ...prev,
                  matchLeft: [...prev.matchLeft, { text: '', rightIndex: 0 }],
                }))
              }
            >
              <Plus size={15} aria-hidden="true" />
              <span>Добавить пункт слева</span>
            </button>
          </div>
        </div>
      ) : null}

      {!form.isGroup && form.type === 'open' ? (
        <div className="teacher-form">
          <div className="field">
            <label className="field__label" htmlFor={`${uid}-bank-open-ans`}>
              Эталонный ответ
            </label>
            <textarea
              id={`${uid}-bank-open-ans`}
              className="input split-comment-area"
              rows={2}
              value={form.openAnswer}
              placeholder="Необязательно. Краткий ответ или решение в $...$…"
              onChange={(event) =>
                onChange((prev) => ({ ...prev, openAnswer: event.target.value }))
              }
            />
            {form.openAnswer.trim() ? (
              <div className="annotator-preview">
                <span className="meta">Предпросмотр</span>
                <MathText text={form.openAnswer.trim()} />
              </div>
            ) : null}
          </div>

          <div className="field">
            <label className="field__label" htmlFor={`${uid}-bank-open-rubric`}>
              Критерии проверки (рубрика)
            </label>
            <textarea
              id={`${uid}-bank-open-rubric`}
              className="input split-comment-area"
              rows={3}
              value={form.openRubric}
              placeholder="Например, 1 балл за верный ход, 2 балла за полный обоснованный ответ…"
              onChange={(event) =>
                onChange((prev) => ({ ...prev, openRubric: event.target.value }))
              }
            />
            {form.openRubric.trim() ? (
              <div className="annotator-preview">
                <span className="meta">Предпросмотр</span>
                <MathMarkdown content={form.openRubric.trim()} className="teacher-md-compact" />
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Optional visual (plot / geometry / numberline / chart / image) */}
      <div className="bank-visual-box">
        <div className="teacher-form-row">
          <div className="field">
            <label className="field__label" htmlFor={`${uid}-bank-visual-kind`}>
              Иллюстрация (необязательно)
            </label>
            <AppSelect
              id={`${uid}-bank-visual-kind`}
              className="teacher-select"
              value={form.visual.kind}
              onValueChange={(nextValue) =>
                onChange((prev) => ({
                  ...prev,
                  visual: { ...prev.visual, kind: nextValue as VisualDraftKind },
                }))
              }
              options={[
                { value: '', label: 'Без иллюстрации' },
                { value: 'plot', label: 'График функции (plot)' },
                { value: 'geometry', label: 'Геометрический чертёж (geometry)' },
                { value: 'numberline', label: 'Числовая прямая (numberline)' },
                { value: 'chart', label: 'Диаграмма (chart)' },
                { value: 'image', label: 'Изображение по ссылке (image)' },
              ]}
            />
          </div>

          {form.visual.kind ? (
            <div className="field">
              <label className="field__label" htmlFor={`${uid}-bank-visual-caption`}>
                Подпись
              </label>
              <input
                id={`${uid}-bank-visual-caption`}
                className="input"
                type="text"
                maxLength={300}
                value={form.visual.caption}
                placeholder="Например: Рис. 1"
                onChange={(event) =>
                  onChange((prev) => ({
                    ...prev,
                    visual: { ...prev.visual, caption: event.target.value },
                  }))
                }
              />
            </div>
          ) : null}
        </div>

        {isDiagramKind(form.visual.kind) ? (
          <div className="field">
            <label className="field__label" htmlFor={`${uid}-bank-visual-spec`}>
              {form.visual.kind === 'plot'
                ? 'Описание графика'
                : form.visual.kind === 'geometry'
                  ? 'Описание чертежа'
                  : form.visual.kind === 'numberline'
                    ? 'Описание числовой прямой'
                    : 'Описание диаграммы'}
            </label>
            <textarea
              id={`${uid}-bank-visual-spec`}
              className="input split-comment-area bank-mono-input"
              rows={4}
              value={form.visual.spec}
              placeholder={
                form.visual.kind === 'plot'
                  ? 'x: -5..5\ny: -5..5\nfn: x^2 - 2'
                  : form.visual.kind === 'geometry'
                    ? 'point: A 0 0\npoint: B 4 0\npoint: C 0 3\npolygon: A B C'
                    : form.visual.kind === 'numberline'
                      ? 'range: -5..5\ninterval: (-inf..2]\npoint: -1 open "A"'
                      : 'chart: bar\nvalues: true\nbar: "Янв", 12\nbar: "Фев", 18'
              }
              onChange={(event) =>
                onChange((prev) => ({
                  ...prev,
                  visual: { ...prev.visual, spec: event.target.value },
                }))
              }
            />
          </div>
        ) : form.visual.kind === 'image' ? (
          <div className="teacher-form-row">
            <div className="field">
              <label className="field__label" htmlFor={`${uid}-bank-visual-url`}>
                URL изображения
              </label>
              <input
                id={`${uid}-bank-visual-url`}
                className="input"
                type="text"
                maxLength={1000}
                value={form.visual.url}
                placeholder="/uploads/diagram.png или https://..."
                onChange={(event) =>
                  onChange((prev) => ({
                    ...prev,
                    visual: { ...prev.visual, url: event.target.value },
                  }))
                }
              />
            </div>
            <div className="field">
              <label className="field__label" htmlFor={`${uid}-bank-visual-alt`}>
                Описание alt
              </label>
              <input
                id={`${uid}-bank-visual-alt`}
                className="input"
                type="text"
                maxLength={300}
                value={form.visual.alt}
                placeholder="Краткое описание изображения"
                onChange={(event) =>
                  onChange((prev) => ({
                    ...prev,
                    visual: { ...prev.visual, alt: event.target.value },
                  }))
                }
              />
            </div>
          </div>
        ) : null}

        {visualPreview ? <QuestionVisualBlock visual={visualPreview} /> : null}
      </div>

      {/* Optional step-by-step solution */}
      <div className="field">
        <label className="field__label" htmlFor={`${uid}-bank-solution`}>
          Пошаговое решение (необязательно)
        </label>
        <textarea
          id={`${uid}-bank-solution`}
          className="input split-comment-area"
          rows={3}
          value={form.solution}
          placeholder="Пошаговый разбор для показа ученику после проверки (поддерживаются формулы $...$)…"
          onChange={(event) => onChange((prev) => ({ ...prev, solution: event.target.value }))}
        />
        {form.solution.trim() ? <QuestionSolutionBlock solution={form.solution} /> : null}
      </div>

      <div className="field">
        <label className="field__label" htmlFor={`${uid}-bank-hint`}>
          Подсказка ученику
        </label>
        <input
          id={`${uid}-bank-hint`}
          className="input"
          type="text"
          autoComplete="off"
          value={form.hint}
          placeholder="Необязательно…"
          onChange={(event) => onChange((prev) => ({ ...prev, hint: event.target.value }))}
        />
      </div>

      {error ? (
        <div className="notice notice--error" role="alert">
          {error}
        </div>
      ) : null}

      <div className="teacher-form-actions">
        <button type="submit" className="btn teacher-btn-sm" disabled={saving}>
          {saving ? 'Сохраняем…' : form.editingId ? 'Сохранить изменения' : 'Добавить в банк'}
        </button>
      </div>
    </form>
  );
}
