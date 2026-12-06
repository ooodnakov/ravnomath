import type { FormEvent } from 'react';
import { Plus, X } from 'lucide-react';
import { expressionToLatex, parseExpression } from '../math/expression.js';
import { MathMarkdown } from '../math/MathMarkdown';
import { MathFormula, MathText } from '../math/MathText';
import type { ExtendedQuestionType, QuestionBankItem, TeacherQuestion } from './teacherTypes';

const DIAGRAM_FENCE_RE = /```(?:plot|geometry)\b/i;

export const QUESTION_TYPE_LABELS: Record<ExtendedQuestionType, string> = {
  choice: 'Выбор варианта',
  number: 'Число',
  fraction: 'Дробь',
  expression: 'Выражение',
  open: 'Развёрнутый ответ',
};

export const DIFFICULTY_LABELS: Record<number, string> = {
  1: '1 — Базовый',
  2: '2 — Стандартный',
  3: '3 — Повышенный',
  4: '4 — Сложный',
  5: '5 — Олимпиадный',
};

const INTEGER_RE = /^[+-]?\d+$/;

export interface BankFormState {
  editingId: string | null;
  topic: string;
  difficulty: number;
  type: ExtendedQuestionType;
  prompt: string;
  hint: string;
  maxPoints: string;
  options: string[];
  correctOptionIndex: number;
  numberAnswer: string;
  numerator: string;
  denominator: string;
  expressionAnswer: string;
  expressionPlaceholder: string;
  openAnswer: string;
  openRubric: string;
}

export function emptyBankForm(): BankFormState {
  return {
    editingId: null,
    topic: '',
    difficulty: 2,
    type: 'choice',
    prompt: '',
    hint: '',
    maxPoints: '1',
    options: ['', ''],
    correctOptionIndex: 0,
    numberAnswer: '',
    numerator: '',
    denominator: '',
    expressionAnswer: '',
    expressionPlaceholder: '',
    openAnswer: '',
    openRubric: '',
  };
}

export function bankFormFromItem(item: QuestionBankItem): BankFormState {
  const q = item.question;
  const form = emptyBankForm();
  form.editingId = item.id;
  form.topic = item.topic || q.topic || '';
  form.difficulty = Math.max(1, Math.min(5, item.difficulty || 2));
  form.type = q.type || 'choice';
  form.prompt = q.prompt || '';
  form.hint = q.hint || '';
  form.maxPoints = String(q.maxPoints ?? (q.type === 'open' ? 2 : 1));

  if (q.type === 'choice') {
    const opts = Array.isArray(q.options) && q.options.length >= 2 ? [...q.options] : ['', ''];
    form.options = opts;
    const ansIdx = typeof q.answer === 'string' ? opts.indexOf(q.answer) : 0;
    form.correctOptionIndex = ansIdx >= 0 ? ansIdx : 0;
  } else if (q.type === 'number') {
    form.numberAnswer = q.answer !== undefined ? String(q.answer) : '';
  } else if (q.type === 'fraction') {
    if (typeof q.answer === 'string' && q.answer.includes('/')) {
      const [num, den] = q.answer.split('/');
      form.numerator = (num ?? '').trim();
      form.denominator = (den ?? '').trim();
    } else if (q.answer && typeof q.answer === 'object') {
      form.numerator = String(q.answer.numerator);
      form.denominator = String(q.answer.denominator);
    }
  } else if (q.type === 'expression') {
    form.expressionAnswer = typeof q.answer === 'string' ? q.answer : '';
    form.expressionPlaceholder = typeof q.placeholder === 'string' ? q.placeholder : '';
  } else if (q.type === 'open') {
    form.openAnswer = typeof q.answer === 'string' ? q.answer : '';
    form.openRubric = q.rubric ?? '';
  }

  return form;
}

export function buildBankQuestionPayload(
  bankForm: BankFormState,
):
  | { ok: true; payload: { topic: string; difficulty: number; question: TeacherQuestion } }
  | { ok: false; error: string } {
  const prompt = bankForm.prompt.trim();
  if (!prompt) return { ok: false, error: 'Напишите условие задания.' };

  const maxPts = Number(bankForm.maxPoints);
  if (!Number.isInteger(maxPts) || maxPts < 1 || maxPts > 100) {
    return { ok: false, error: 'Максимум баллов должен быть целым числом от 1 до 100.' };
  }

  const topic = bankForm.topic.trim();
  const base: TeacherQuestion = {
    id: 'q1',
    type: bankForm.type,
    prompt,
    maxPoints: maxPts,
    ...(topic ? { topic } : {}),
    ...(bankForm.hint.trim() ? { hint: bankForm.hint.trim() } : {}),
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
      payload: { topic, difficulty: bankForm.difficulty, question: { ...base, options, answer: chosen } },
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
      payload: { topic, difficulty: bankForm.difficulty, question: { ...base, answer: num } },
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
        topic,
        difficulty: bankForm.difficulty,
        question: { ...base, answer: `${Number(numRaw)}/${Number(denRaw)}` },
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
        topic,
        difficulty: bankForm.difficulty,
        question: {
          ...base,
          answer: expr,
          ...(placeholder ? { placeholder } : {}),
          ...(parsed.variables.length > 0 ? { variables: parsed.variables } : {}),
        },
      },
    };
  }

  return {
    ok: true,
    payload: {
      topic,
      difficulty: bankForm.difficulty,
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
  return (
    <form className="sheet teacher-panel-card teacher-form" onSubmit={onSubmit}>
      <div className="teacher-panel-card__head">
        <h3>{form.editingId ? 'Редактирование задания' : 'Новое задание в банк'}</h3>
        <button type="button" className="btn btn--quiet teacher-btn-sm" onClick={onClose}>
          <X size={16} aria-hidden="true" />
          <span>Закрыть</span>
        </button>
      </div>

      <div className="teacher-form-row">
        <div className="field">
          <label className="field__label" htmlFor={`${uid}-bank-type`}>
            Тип задания
          </label>
          <select
            id={`${uid}-bank-type`}
            className="input teacher-select"
            value={form.type}
            onChange={(event) =>
              onChange((prev) => ({
                ...prev,
                type: event.target.value as ExtendedQuestionType,
                maxPoints:
                  event.target.value === 'open' && prev.maxPoints === '1' ? '2' : prev.maxPoints,
              }))
            }
          >
            {(Object.keys(QUESTION_TYPE_LABELS) as ExtendedQuestionType[]).map((t) => (
              <option key={t} value={t}>
                {QUESTION_TYPE_LABELS[t]}
              </option>
            ))}
          </select>
        </div>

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
          <select
            id={`${uid}-bank-diff`}
            className="input teacher-select"
            value={form.difficulty}
            onChange={(event) =>
              onChange((prev) => ({ ...prev, difficulty: Number(event.target.value) }))
            }
          >
            {[1, 2, 3, 4, 5].map((lvl) => (
              <option key={lvl} value={lvl}>
                {DIFFICULTY_LABELS[lvl]}
              </option>
            ))}
          </select>
        </div>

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
      </div>

      <div className="field">
        <label className="field__label" htmlFor={`${uid}-bank-prompt`}>
          Условие задания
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

      {form.type === 'choice' ? (
        <div className="teacher-form">
          <span className="field__label">Варианты ответа</span>
          {form.options.map((opt, idx) => (
            <div key={idx} className="bank-option-row">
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
                    return {
                      ...prev,
                      options: nextOpts,
                      correctOptionIndex: Math.min(prev.correctOptionIndex, nextOpts.length - 1),
                    };
                  })
                }
              >
                <X size={15} aria-hidden="true" />
              </button>
            </div>
          ))}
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

            <div className="field">
              <label className="field__label" htmlFor={`${uid}-bank-correct-choice`}>
                Правильный вариант
              </label>
              <select
                id={`${uid}-bank-correct-choice`}
                className="input teacher-select"
                value={form.correctOptionIndex}
                onChange={(event) =>
                  onChange((prev) => ({
                    ...prev,
                    correctOptionIndex: Number(event.target.value),
                  }))
                }
              >
                {form.options.map((opt, idx) => (
                  <option key={idx} value={idx}>
                    {opt.trim() || `Вариант ${idx + 1}`}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      ) : null}

      {form.type === 'number' ? (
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

      {form.type === 'fraction' ? (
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

      {form.type === 'expression' ? (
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

      {form.type === 'open' ? (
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
