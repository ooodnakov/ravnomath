import { useId, useState } from 'react';
import { Field } from '@base-ui/react/field';
import { Tabs } from '@base-ui/react/tabs';
import { Toast } from '@base-ui/react/toast';
import { Plus, X } from 'lucide-react';
import { ApiError, publishHomework } from '../api';
import { parseExpression } from '../math/expression.js';
import { MathText } from '../math/MathText';
import { defaultSubNumber } from '../questions';
import './editor.css';

const MAX_TITLE = 160;
const MAX_NUMBER = 24;
const MIN_OPTIONS = 2;
const MAX_OPTIONS = 10;
const MAX_SUBQUESTIONS = 50;
const GENERIC_ERROR = 'Не получилось опубликовать работу. Попробуйте ещё раз.';
const INTEGER_PATTERN = /^[+-]?\d+$/;

const EXAMPLE_HOMEWORK = {
  title: 'Пример домашней работы',
  description: 'Небольшая тренировка с подзаданиями и собственной нумерацией',
  questions: [
    {
      id: 'q1',
      number: '1.1',
      type: 'choice',
      topic: 'Дроби',
      prompt: 'Какая дробь больше?',
      options: ['$\\frac{3}{4}$', '$\\frac{2}{3}$'],
      answer: '$\\frac{3}{4}$',
      hint: 'Приведи дроби к общему знаменателю.',
    },
    {
      id: 'q2',
      number: '1.2',
      type: 'group',
      topic: 'Дроби и проценты',
      prompt: 'Представь дробь $\\frac{7}{20}$ в двух формах:',
      subquestions: [
        {
          id: 'q2a',
          number: 'а',
          type: 'number',
          prompt: 'В виде десятичного числа',
          answer: 0.35,
        },
        {
          id: 'q2b',
          number: 'б',
          type: 'number',
          prompt: 'В процентах (только число)',
          answer: 35,
        },
      ],
    },
  ],
};

type EditorLeafType = 'choice' | 'number' | 'fraction' | 'expression' | 'open';
type EditorQuestionType = EditorLeafType | 'group';

const LEAF_TYPE_LABELS: Record<EditorLeafType, string> = {
  choice: 'Выбор варианта',
  number: 'Число',
  fraction: 'Дробь',
  expression: 'Выражение',
  open: 'Развёрнутый ответ',
};

const TOP_TYPE_LABELS: Record<EditorQuestionType, string> = {
  ...LEAF_TYPE_LABELS,
  group: 'Группа с подзаданиями',
};

interface OptionDraft {
  key: string;
  text: string;
}

interface LeafDraft {
  key: string;
  number: string;
  prompt: string;
  type: EditorLeafType;
  topic: string;
  hint: string;
  options: OptionDraft[];
  answerId: string;
  numberAnswer: string;
  numerator: string;
  denominator: string;
  expressionAnswer: string;
  variablesText: string;
  openAnswer: string;
  rubric: string;
  maxPoints: string;
}

interface QuestionDraft extends Omit<LeafDraft, 'type'> {
  type: EditorQuestionType;
  subquestions: LeafDraft[];
}

interface PublishLeafQuestion {
  id: string;
  type: EditorLeafType;
  prompt: string;
  number?: string;
  topic?: string;
  hint?: string;
  options?: string[];
  answer?: string | number;
  variables?: string[];
  rubric?: string;
  maxPoints?: number;
}

interface PublishGroupQuestion {
  id: string;
  type: 'group';
  prompt: string;
  number?: string;
  topic?: string;
  hint?: string;
  subquestions: PublishLeafQuestion[];
}

type PublishQuestion = PublishLeafQuestion | PublishGroupQuestion;

interface PublishBody {
  title: string;
  description: string;
  questions: PublishQuestion[];
}

let draftSeq = 0;

function nextKey(prefix: string): string {
  draftSeq += 1;
  return `${prefix}-${draftSeq}`;
}

function createOption(text = ''): OptionDraft {
  return { key: nextKey('option'), text };
}

function createLeafDraft(type: EditorLeafType = 'number'): LeafDraft {
  const options = [createOption(), createOption()];
  return {
    key: nextKey('sub'),
    number: '',
    prompt: '',
    type,
    topic: '',
    hint: '',
    options,
    answerId: options[0].key,
    numberAnswer: '',
    numerator: '',
    denominator: '',
    expressionAnswer: '',
    variablesText: 'x',
    openAnswer: '',
    rubric: '',
    maxPoints: '',
  };
}

function createQuestion(): QuestionDraft {
  const leaf = createLeafDraft('choice');
  return {
    ...leaf,
    key: nextKey('question'),
    type: 'choice',
    subquestions: [createLeafDraft('number'), createLeafDraft('number')],
  };
}

function validateAndBuildLeaf(
  draft: LeafDraft,
  id: string,
  nextErrors: Record<string, string>,
): PublishLeafQuestion {
  const prompt = draft.prompt.trim();
  if (!prompt) {
    nextErrors[`${draft.key}.prompt`] = 'Напишите условие задания.';
  }

  const cleanNumber = draft.number.trim();
  if (cleanNumber.length > MAX_NUMBER) {
    nextErrors[`${draft.key}.customNumber`] = `Номер не длиннее ${MAX_NUMBER} символов.`;
  }

  const base: PublishLeafQuestion = {
    id,
    type: draft.type,
    prompt,
    ...(cleanNumber ? { number: cleanNumber } : {}),
    ...(draft.topic.trim() ? { topic: draft.topic.trim() } : {}),
    ...(draft.hint.trim() ? { hint: draft.hint.trim() } : {}),
  };

  if (draft.type === 'choice') {
    const optionTexts = draft.options.map((option) => option.text.trim());
    if (optionTexts.length < MIN_OPTIONS) {
      nextErrors[`${draft.key}.options`] = 'Нужно не меньше двух вариантов.';
    } else if (optionTexts.some((text) => !text)) {
      nextErrors[`${draft.key}.options`] = 'Заполните все варианты ответа.';
    } else if (new Set(optionTexts).size !== optionTexts.length) {
      nextErrors[`${draft.key}.options`] = 'Варианты не должны повторяться.';
    }

    const selected = draft.options.find((option) => option.key === draft.answerId);
    if (!selected || !selected.text.trim()) {
      nextErrors[`${draft.key}.answer`] = 'Выберите правильный вариант.';
    }

    return {
      ...base,
      options: optionTexts,
      answer: selected ? selected.text.trim() : '',
    };
  }

  if (draft.type === 'number') {
    const raw = draft.numberAnswer.trim();
    const normalized = raw.replace(',', '.');
    const parsed = Number(normalized);
    if (!raw) {
      nextErrors[`${draft.key}.number`] = 'Введите правильный ответ числом.';
    } else if (
      !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalized) ||
      !Number.isFinite(parsed)
    ) {
      nextErrors[`${draft.key}.number`] = 'Ответ должен быть конечным числом.';
    }
    return { ...base, answer: parsed };
  }

  if (draft.type === 'expression') {
    const raw = draft.expressionAnswer.trim();
    if (!raw) {
      nextErrors[`${draft.key}.expression`] = 'Введите эталонное выражение.';
    } else if (!parseExpression(raw).ok) {
      nextErrors[`${draft.key}.expression`] = 'Не удалось разобрать выражение.';
    }
    const variables = draft.variablesText
      .split(/[\s,;]+/)
      .map((v) => v.trim())
      .filter(Boolean)
      .slice(0, 12);
    return {
      ...base,
      answer: raw,
      ...(variables.length > 0 ? { variables } : {}),
    };
  }

  if (draft.type === 'open') {
    const maxPtsRaw = draft.maxPoints.trim();
    let maxPoints: number | undefined;
    if (maxPtsRaw) {
      const parsed = Number(maxPtsRaw);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
        nextErrors[`${draft.key}.maxPoints`] = 'Укажите целое число от 1 до 100.';
      } else {
        maxPoints = parsed;
      }
    }
    return {
      ...base,
      ...(draft.openAnswer.trim() ? { answer: draft.openAnswer.trim() } : {}),
      ...(draft.rubric.trim() ? { rubric: draft.rubric.trim() } : {}),
      ...(maxPoints !== undefined ? { maxPoints } : {}),
    };
  }

  const numeratorRaw = draft.numerator.trim();
  const denominatorRaw = draft.denominator.trim();
  const numerator = Number(numeratorRaw);
  const denominator = Number(denominatorRaw);

  if (!INTEGER_PATTERN.test(numeratorRaw)) {
    nextErrors[`${draft.key}.numerator`] = 'Введите целое число.';
  }
  if (!INTEGER_PATTERN.test(denominatorRaw)) {
    nextErrors[`${draft.key}.denominator`] = 'Введите целое число.';
  } else if (denominator === 0) {
    nextErrors[`${draft.key}.denominator`] = 'Знаменатель не может быть нулём.';
  }

  return { ...base, answer: `${numerator}/${denominator}` };
}

function LeafAnswerFields({
  draft,
  errors,
  onPatch,
  onClearError,
  onOptionText,
  onAddOption,
  onRemoveOption,
}: {
  draft: LeafDraft;
  errors: Record<string, string>;
  onPatch: (patch: Partial<LeafDraft>) => void;
  onClearError: (key: string) => void;
  onOptionText: (optionKey: string, text: string) => void;
  onAddOption: () => void;
  onRemoveOption: (optionKey: string) => void;
}) {
  const optionsError = errors[`${draft.key}.options`];
  const answerError = errors[`${draft.key}.answer`];
  const numberError = errors[`${draft.key}.number`];
  const numeratorError = errors[`${draft.key}.numerator`];
  const denominatorError = errors[`${draft.key}.denominator`];
  const expressionError = errors[`${draft.key}.expression`];
  const maxPointsError = errors[`${draft.key}.maxPoints`];

  if (draft.type === 'choice') {
    return (
      <>
        <fieldset className="editor-options">
          <legend className="field__label">Варианты ответа</legend>
          {draft.options.map((option, optionIndex) => (
            <div className="editor-option" key={option.key}>
              <div className="editor-option__field">
                <input
                  className="input"
                  type="text"
                  value={option.text}
                  placeholder={`Вариант ${optionIndex + 1}`}
                  aria-label={`Вариант ${optionIndex + 1}`}
                  onChange={(event) => onOptionText(option.key, event.target.value)}
                />
                {option.text.includes('$') ? (
                  <div className="editor-option__preview">
                    <MathText className="editor-preview__value" text={option.text} />
                  </div>
                ) : null}
              </div>
              <button
                className="btn btn--quiet editor-option__remove"
                type="button"
                aria-label={`Удалить вариант ${optionIndex + 1}`}
                onClick={() => onRemoveOption(option.key)}
                disabled={draft.options.length <= MIN_OPTIONS}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
          ))}
          <button
            className="btn btn--secondary editor-option__add"
            type="button"
            onClick={onAddOption}
            disabled={draft.options.length >= MAX_OPTIONS}
          >
            <Plus size={16} aria-hidden="true" />
            Добавить вариант
          </button>
          {optionsError ? <p className="field__error">{optionsError}</p> : null}
        </fieldset>

        <Field.Root className="field">
          <Field.Label htmlFor={`${draft.key}-answer`}>Правильный ответ</Field.Label>
          <select
            id={`${draft.key}-answer`}
            className="input editor-select"
            value={draft.answerId}
            onChange={(event) => {
              onPatch({ answerId: event.target.value });
              onClearError(`${draft.key}.answer`);
            }}
            aria-invalid={answerError ? true : undefined}
          >
            {draft.options.map((option, optionIndex) => (
              <option key={option.key} value={option.key}>
                {option.text.trim() || `Вариант ${optionIndex + 1}`}
              </option>
            ))}
          </select>
          {answerError ? <p className="field__error">{answerError}</p> : null}
        </Field.Root>
      </>
    );
  }

  if (draft.type === 'number') {
    return (
      <Field.Root className="field">
        <Field.Label htmlFor={`${draft.key}-number`}>Правильный ответ</Field.Label>
        <input
          id={`${draft.key}-number`}
          className="input"
          type="text"
          inputMode="decimal"
          value={draft.numberAnswer}
          onChange={(event) => {
            onPatch({ numberAnswer: event.target.value });
            onClearError(`${draft.key}.number`);
          }}
          aria-invalid={numberError ? true : undefined}
        />
        {numberError ? (
          <p className="field__error">{numberError}</p>
        ) : (
          <p className="field__hint">Например, 60 или 0,35.</p>
        )}
      </Field.Root>
    );
  }

  if (draft.type === 'fraction') {
    return (
      <div className="editor-fraction">
        <Field.Root className="field">
          <Field.Label htmlFor={`${draft.key}-numerator`}>Числитель</Field.Label>
          <input
            id={`${draft.key}-numerator`}
            className="input"
            type="text"
            inputMode="numeric"
            value={draft.numerator}
            onChange={(event) => {
              onPatch({ numerator: event.target.value });
              onClearError(`${draft.key}.numerator`);
            }}
            aria-invalid={numeratorError ? true : undefined}
          />
          {numeratorError ? <p className="field__error">{numeratorError}</p> : null}
        </Field.Root>

        <span className="editor-fraction__slash" aria-hidden="true">
          /
        </span>

        <Field.Root className="field">
          <Field.Label htmlFor={`${draft.key}-denominator`}>Знаменатель</Field.Label>
          <input
            id={`${draft.key}-denominator`}
            className="input"
            type="text"
            inputMode="numeric"
            value={draft.denominator}
            onChange={(event) => {
              onPatch({ denominator: event.target.value });
              onClearError(`${draft.key}.denominator`);
            }}
            aria-invalid={denominatorError ? true : undefined}
          />
          {denominatorError ? <p className="field__error">{denominatorError}</p> : null}
        </Field.Root>
      </div>
    );
  }

  if (draft.type === 'expression') {
    return (
      <div className="editor-grid">
        <Field.Root className="field">
          <Field.Label htmlFor={`${draft.key}-expr`}>Эталонное выражение</Field.Label>
          <input
            id={`${draft.key}-expr`}
            className="input"
            type="text"
            value={draft.expressionAnswer}
            placeholder="Например: 5x + 6"
            onChange={(event) => {
              onPatch({ expressionAnswer: event.target.value });
              onClearError(`${draft.key}.expression`);
            }}
            aria-invalid={expressionError ? true : undefined}
          />
          {expressionError ? <p className="field__error">{expressionError}</p> : null}
        </Field.Root>

        <Field.Root className="field">
          <Field.Label htmlFor={`${draft.key}-vars`}>Переменные</Field.Label>
          <input
            id={`${draft.key}-vars`}
            className="input"
            type="text"
            value={draft.variablesText}
            placeholder="x, y"
            onChange={(event) => onPatch({ variablesText: event.target.value })}
          />
        </Field.Root>
      </div>
    );
  }

  return (
    <div className="editor-fields">
      <div className="editor-grid">
        <Field.Root className="field">
          <Field.Label htmlFor={`${draft.key}-open-ans`}>Эталонный ответ</Field.Label>
          <textarea
            id={`${draft.key}-open-ans`}
            className="input editor-textarea editor-textarea--short"
            rows={2}
            value={draft.openAnswer}
            onChange={(event) => onPatch({ openAnswer: event.target.value })}
          />
          <p className="field__hint">Необязательно. Виден преподавателю и после проверки.</p>
        </Field.Root>

        <Field.Root className="field">
          <Field.Label htmlFor={`${draft.key}-maxpts`}>Максимум баллов</Field.Label>
          <input
            id={`${draft.key}-maxpts`}
            className="input"
            type="text"
            inputMode="numeric"
            placeholder="2"
            value={draft.maxPoints}
            onChange={(event) => {
              onPatch({ maxPoints: event.target.value });
              onClearError(`${draft.key}.maxPoints`);
            }}
            aria-invalid={maxPointsError ? true : undefined}
          />
          {maxPointsError ? <p className="field__error">{maxPointsError}</p> : null}
        </Field.Root>
      </div>

      <Field.Root className="field">
        <Field.Label htmlFor={`${draft.key}-rubric`}>Критерии проверки</Field.Label>
        <textarea
          id={`${draft.key}-rubric`}
          className="input editor-textarea editor-textarea--short"
          rows={2}
          value={draft.rubric}
          onChange={(event) => onPatch({ rubric: event.target.value })}
        />
        <p className="field__hint">Необязательно. Видны только преподавателю.</p>
      </Field.Root>
    </div>
  );
}

export function HomeworkEditor({
  secret,
  topics,
  onPublished,
}: {
  secret: string;
  topics: string[];
  onPublished: () => void;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const topicsListId = `${uid}-topics`;
  const toast = Toast.useToastManager();

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [drafts, setDrafts] = useState<QuestionDraft[]>(() => [createQuestion()]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);

  const [jsonText, setJsonText] = useState('');
  const [jsonError, setJsonError] = useState<string | null>(null);

  const clearError = (key: string) => {
    setErrors((current) => {
      if (!(key in current)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  };

  const updateDraft = (key: string, patch: Partial<QuestionDraft>) => {
    setDrafts((current) =>
      current.map((draft) => (draft.key === key ? { ...draft, ...patch } : draft)),
    );
  };

  const updateSubDraft = (groupKey: string, subKey: string, patch: Partial<LeafDraft>) => {
    setDrafts((current) =>
      current.map((draft) => {
        if (draft.key !== groupKey) return draft;
        return {
          ...draft,
          subquestions: draft.subquestions.map((sub) =>
            sub.key === subKey ? { ...sub, ...patch } : sub,
          ),
        };
      }),
    );
  };

  const updateOptionText = (questionKey: string, optionKey: string, text: string) => {
    setDrafts((current) =>
      current.map((draft) => {
        if (draft.key !== questionKey) return draft;
        return {
          ...draft,
          options: draft.options.map((option) =>
            option.key === optionKey ? { ...option, text } : option,
          ),
        };
      }),
    );
  };

  const addOption = (questionKey: string) => {
    setDrafts((current) =>
      current.map((draft) => {
        if (draft.key !== questionKey || draft.options.length >= MAX_OPTIONS) return draft;
        return { ...draft, options: [...draft.options, createOption()] };
      }),
    );
  };

  const removeOption = (questionKey: string, optionKey: string) => {
    setDrafts((current) =>
      current.map((draft) => {
        if (draft.key !== questionKey || draft.options.length <= MIN_OPTIONS) return draft;
        const options = draft.options.filter((option) => option.key !== optionKey);
        const answerId = draft.answerId === optionKey ? options[0].key : draft.answerId;
        return { ...draft, options, answerId };
      }),
    );
    clearError(`${questionKey}.options`);
    clearError(`${questionKey}.answer`);
  };

  const updateSubOptionText = (
    groupKey: string,
    subKey: string,
    optionKey: string,
    text: string,
  ) => {
    setDrafts((current) =>
      current.map((draft) => {
        if (draft.key !== groupKey) return draft;
        return {
          ...draft,
          subquestions: draft.subquestions.map((sub) => {
            if (sub.key !== subKey) return sub;
            return {
              ...sub,
              options: sub.options.map((opt) =>
                opt.key === optionKey ? { ...opt, text } : opt,
              ),
            };
          }),
        };
      }),
    );
  };

  const addSubOption = (groupKey: string, subKey: string) => {
    setDrafts((current) =>
      current.map((draft) => {
        if (draft.key !== groupKey) return draft;
        return {
          ...draft,
          subquestions: draft.subquestions.map((sub) =>
            sub.key === subKey && sub.options.length < MAX_OPTIONS
              ? { ...sub, options: [...sub.options, createOption()] }
              : sub,
          ),
        };
      }),
    );
  };

  const removeSubOption = (groupKey: string, subKey: string, optionKey: string) => {
    setDrafts((current) =>
      current.map((draft) => {
        if (draft.key !== groupKey) return draft;
        return {
          ...draft,
          subquestions: draft.subquestions.map((sub) => {
            if (sub.key !== subKey || sub.options.length <= MIN_OPTIONS) return sub;
            const options = sub.options.filter((opt) => opt.key !== optionKey);
            const answerId = sub.answerId === optionKey ? options[0].key : sub.answerId;
            return { ...sub, options, answerId };
          }),
        };
      }),
    );
    clearError(`${subKey}.options`);
    clearError(`${subKey}.answer`);
  };

  const addSubquestion = (groupKey: string) => {
    setDrafts((current) =>
      current.map((draft) => {
        if (draft.key !== groupKey || draft.subquestions.length >= MAX_SUBQUESTIONS) return draft;
        const lastType =
          draft.subquestions[draft.subquestions.length - 1]?.type ?? 'number';
        return {
          ...draft,
          subquestions: [...draft.subquestions, createLeafDraft(lastType)],
        };
      }),
    );
  };

  const removeSubquestion = (groupKey: string, subKey: string) => {
    setDrafts((current) =>
      current.map((draft) => {
        if (draft.key !== groupKey || draft.subquestions.length <= 1) return draft;
        return {
          ...draft,
          subquestions: draft.subquestions.filter((sub) => sub.key !== subKey),
        };
      }),
    );
    setErrors({});
  };

  const addQuestion = () => {
    setDrafts((current) => [...current, createQuestion()]);
    setErrors({});
    setFormError(null);
  };

  const removeQuestion = (key: string) => {
    setDrafts((current) =>
      current.length <= 1 ? current : current.filter((draft) => draft.key !== key),
    );
    setErrors({});
    setFormError(null);
  };

  const resetConstructor = () => {
    setTitle('');
    setDescription('');
    setDrafts([createQuestion()]);
    setErrors({});
    setFormError(null);
  };

  const buildPayload = (): PublishBody | null => {
    const nextErrors: Record<string, string> = {};

    if (!title.trim()) {
      nextErrors.title = 'Укажите название работы.';
    }

    const questions: PublishQuestion[] = drafts.map((draft, index) => {
      const topId = `q${index + 1}`;
      if (draft.type === 'group') {
        const prompt = draft.prompt.trim();
        if (!prompt) {
          nextErrors[`${draft.key}.prompt`] = 'Напишите общее условие группы заданий.';
        }
        const cleanNumber = draft.number.trim();
        if (cleanNumber.length > MAX_NUMBER) {
          nextErrors[`${draft.key}.customNumber`] = `Номер не длиннее ${MAX_NUMBER} символов.`;
        }
        const subquestions = draft.subquestions.map((sub, subIdx) =>
          validateAndBuildLeaf(sub, `${topId}_${subIdx + 1}`, nextErrors),
        );
        return {
          id: topId,
          type: 'group',
          prompt,
          ...(cleanNumber ? { number: cleanNumber } : {}),
          ...(draft.topic.trim() ? { topic: draft.topic.trim() } : {}),
          ...(draft.hint.trim() ? { hint: draft.hint.trim() } : {}),
          subquestions,
        };
      }

      return validateAndBuildLeaf(
        { ...draft, type: draft.type },
        topId,
        nextErrors,
      );
    });

    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      return null;
    }

    setErrors({});
    return {
      title: title.trim(),
      description: description.trim(),
      questions,
    };
  };

  const handlePublish = async () => {
    if (publishing) return;
    setFormError(null);

    const payload = buildPayload();
    if (!payload) return;

    setPublishing(true);
    try {
      await publishHomework(secret, payload);
      toast.add({ title: 'Работа опубликована', type: 'success', timeout: 4000 });
      resetConstructor();
      onPublished();
    } catch (error) {
      setFormError(
        error instanceof ApiError && error.message ? error.message : GENERIC_ERROR,
      );
    } finally {
      setPublishing(false);
    }
  };

  const handleLoadExample = () => {
    setJsonText(JSON.stringify(EXAMPLE_HOMEWORK, null, 2));
    setJsonError(null);
  };

  const handleJsonPublish = async () => {
    if (publishing) return;
    setJsonError(null);

    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonText);
    } catch (error) {
      const detail = error instanceof Error ? error.message : '';
      setJsonError(detail ? `JSON содержит ошибку. ${detail}` : 'JSON содержит ошибку.');
      return;
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      setJsonError('JSON должен содержать объект работы.');
      return;
    }

    setPublishing(true);
    try {
      await publishHomework(secret, parsed);
      toast.add({ title: 'Работа опубликована', type: 'success', timeout: 4000 });
      setJsonText('');
      setJsonError(null);
      onPublished();
    } catch (error) {
      setJsonError(
        error instanceof ApiError && error.message ? error.message : GENERIC_ERROR,
      );
    } finally {
      setPublishing(false);
    }
  };

  const errorCount = Object.keys(errors).length;

  return (
    <Tabs.Root className="editor" defaultValue="constructor">
      <Tabs.List className="editor-modes" aria-label="Режим редактирования">
        <Tabs.Tab className="editor-mode" value="constructor">
          Конструктор
        </Tabs.Tab>
        <Tabs.Tab className="editor-mode" value="json">
          JSON
        </Tabs.Tab>
      </Tabs.List>

      <datalist id={topicsListId}>
        {topics.map((topic, index) => (
          <option key={`${topic}-${index}`} value={topic} />
        ))}
      </datalist>

      <Tabs.Panel className="editor-panel" value="constructor">
        <div className="editor-fields">
          <Field.Root className="field">
            <Field.Label htmlFor={`${uid}-title`}>Название работы</Field.Label>
            <input
              id={`${uid}-title`}
              className="input"
              type="text"
              maxLength={MAX_TITLE}
              value={title}
              onChange={(event) => {
                setTitle(event.target.value);
                clearError('title');
              }}
              aria-invalid={errors.title ? true : undefined}
              aria-describedby={errors.title ? `${uid}-title-error` : undefined}
            />
            {errors.title ? (
              <p className="field__error" id={`${uid}-title-error`}>
                {errors.title}
              </p>
            ) : null}
          </Field.Root>

          <Field.Root className="field">
            <Field.Label htmlFor={`${uid}-description`}>Описание</Field.Label>
            <textarea
              id={`${uid}-description`}
              className="input editor-textarea"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              rows={3}
            />
            <p className="field__hint">Необязательно. Видно перед началом работы.</p>
          </Field.Root>
        </div>

        <hr className="editor-rule" />

        {errorCount > 0 ? (
          <div className="notice notice--error editor-summary" role="alert">
            Проверьте выделенные поля.
          </div>
        ) : null}

        <ol className="editor-questions">
          {drafts.map((draft, index) => {
            const promptError = errors[`${draft.key}.prompt`];
            const customNumberError = errors[`${draft.key}.customNumber`];
            const headingNumber = draft.number.trim() || String(index + 1);

            return (
              <li className="editor-question" key={draft.key}>
                <div className="editor-question__head">
                  <h3 className="editor-question__title num">
                    {draft.type === 'group' ? `Группа ${headingNumber}` : `Задание ${headingNumber}`}
                  </h3>
                  <button
                    className="btn btn--quiet editor-remove"
                    type="button"
                    onClick={() => removeQuestion(draft.key)}
                    disabled={drafts.length <= 1}
                  >
                    <X size={16} aria-hidden="true" />
                    Удалить
                  </button>
                </div>

                <div className="editor-fields">
                  <div className="editor-grid editor-grid--meta">
                    <Field.Root className="field">
                      <Field.Label htmlFor={`${draft.key}-custom-number`}>Номер</Field.Label>
                      <input
                        id={`${draft.key}-custom-number`}
                        className="input num"
                        type="text"
                        maxLength={MAX_NUMBER}
                        placeholder={String(index + 1)}
                        value={draft.number}
                        onChange={(event) => {
                          updateDraft(draft.key, { number: event.target.value });
                          clearError(`${draft.key}.customNumber`);
                        }}
                        aria-invalid={customNumberError ? true : undefined}
                      />
                      {customNumberError ? (
                        <p className="field__error">{customNumberError}</p>
                      ) : null}
                    </Field.Root>

                    <Field.Root className="field">
                      <Field.Label htmlFor={`${draft.key}-type`}>Тип задания</Field.Label>
                      <select
                        id={`${draft.key}-type`}
                        className="input editor-select"
                        value={draft.type}
                        onChange={(event) => {
                          const nextType = event.target.value as EditorQuestionType;
                          updateDraft(draft.key, {
                            type: nextType,
                            ...(nextType === 'group' && draft.subquestions.length === 0
                              ? { subquestions: [createLeafDraft('number')] }
                              : {}),
                          });
                          setErrors({});
                        }}
                      >
                        {(Object.keys(TOP_TYPE_LABELS) as EditorQuestionType[]).map((type) => (
                          <option key={type} value={type}>
                            {TOP_TYPE_LABELS[type]}
                          </option>
                        ))}
                      </select>
                    </Field.Root>

                    <Field.Root className="field">
                      <Field.Label htmlFor={`${draft.key}-topic`}>Тема</Field.Label>
                      <input
                        id={`${draft.key}-topic`}
                        className="input"
                        type="text"
                        list={topicsListId}
                        autoComplete="off"
                        value={draft.topic}
                        onChange={(event) =>
                          updateDraft(draft.key, { topic: event.target.value })
                        }
                      />
                    </Field.Root>
                  </div>

                  <Field.Root className="field">
                    <Field.Label htmlFor={`${draft.key}-prompt`}>
                      {draft.type === 'group' ? 'Общее условие' : 'Условие'}
                    </Field.Label>
                    <textarea
                      id={`${draft.key}-prompt`}
                      className="input editor-textarea"
                      value={draft.prompt}
                      onChange={(event) => {
                        updateDraft(draft.key, { prompt: event.target.value });
                        clearError(`${draft.key}.prompt`);
                      }}
                      aria-invalid={promptError ? true : undefined}
                      aria-describedby={promptError ? `${draft.key}-prompt-error` : undefined}
                      rows={2}
                    />
                    <p className="field__hint">
                      Формулы пишите в <code>$...$</code>, например{' '}
                      <MathText text="$\\frac{1}{2}$" />.
                    </p>
                    {draft.prompt.trim() ? (
                      <div className="editor-preview">
                        <span className="meta">Предпросмотр</span>
                        <MathText className="editor-preview__value" text={draft.prompt} />
                      </div>
                    ) : null}
                    {promptError ? (
                      <p className="field__error" id={`${draft.key}-prompt-error`}>
                        {promptError}
                      </p>
                    ) : null}
                  </Field.Root>

                  <Field.Root className="field">
                    <Field.Label htmlFor={`${draft.key}-hint`}>Подсказка</Field.Label>
                    <textarea
                      id={`${draft.key}-hint`}
                      className="input editor-textarea editor-textarea--short"
                      value={draft.hint}
                      onChange={(event) =>
                        updateDraft(draft.key, { hint: event.target.value })
                      }
                      rows={2}
                    />
                    <p className="field__hint">Необязательно.</p>
                    {draft.hint.trim() ? (
                      <div className="editor-preview">
                        <span className="meta">Предпросмотр</span>
                        <MathText className="editor-preview__value" text={draft.hint} />
                      </div>
                    ) : null}
                  </Field.Root>

                  {draft.type === 'group' ? (
                    <div className="editor-subquestions">
                      <p className="field__label">Подзадания</p>
                      <ol className="editor-sublist">
                        {draft.subquestions.map((sub, subIdx) => {
                          const subLabel = sub.number.trim() || defaultSubNumber(subIdx);
                          const subPromptError = errors[`${sub.key}.prompt`];
                          const subNumberError = errors[`${sub.key}.customNumber`];

                          return (
                            <li key={sub.key} className="editor-subcard">
                              <div className="editor-subcard__head">
                                <span className="editor-subcard__title num">
                                  Пункт {subLabel}
                                </span>
                                <button
                                  className="btn btn--quiet editor-remove"
                                  type="button"
                                  onClick={() => removeSubquestion(draft.key, sub.key)}
                                  disabled={draft.subquestions.length <= 1}
                                >
                                  <X size={15} aria-hidden="true" />
                                  Удалить
                                </button>
                              </div>

                              <div className="editor-fields">
                                <div className="editor-grid editor-grid--meta">
                                  <Field.Root className="field">
                                    <Field.Label htmlFor={`${sub.key}-custom-number`}>
                                      Номер пункта
                                    </Field.Label>
                                    <input
                                      id={`${sub.key}-custom-number`}
                                      className="input num"
                                      type="text"
                                      maxLength={MAX_NUMBER}
                                      placeholder={defaultSubNumber(subIdx)}
                                      value={sub.number}
                                      onChange={(event) => {
                                        updateSubDraft(draft.key, sub.key, {
                                          number: event.target.value,
                                        });
                                        clearError(`${sub.key}.customNumber`);
                                      }}
                                      aria-invalid={subNumberError ? true : undefined}
                                    />
                                    {subNumberError ? (
                                      <p className="field__error">{subNumberError}</p>
                                    ) : null}
                                  </Field.Root>

                                  <Field.Root className="field">
                                    <Field.Label htmlFor={`${sub.key}-type`}>Тип</Field.Label>
                                    <select
                                      id={`${sub.key}-type`}
                                      className="input editor-select"
                                      value={sub.type}
                                      onChange={(event) => {
                                        updateSubDraft(draft.key, sub.key, {
                                          type: event.target.value as EditorLeafType,
                                        });
                                        setErrors({});
                                      }}
                                    >
                                      {(Object.keys(LEAF_TYPE_LABELS) as EditorLeafType[]).map(
                                        (type) => (
                                          <option key={type} value={type}>
                                            {LEAF_TYPE_LABELS[type]}
                                          </option>
                                        ),
                                      )}
                                    </select>
                                  </Field.Root>

                                  <Field.Root className="field">
                                    <Field.Label htmlFor={`${sub.key}-topic`}>
                                      Тема (необяз.)
                                    </Field.Label>
                                    <input
                                      id={`${sub.key}-topic`}
                                      className="input"
                                      type="text"
                                      list={topicsListId}
                                      autoComplete="off"
                                      placeholder={draft.topic.trim() || 'Наследуется от группы'}
                                      value={sub.topic}
                                      onChange={(event) =>
                                        updateSubDraft(draft.key, sub.key, {
                                          topic: event.target.value,
                                        })
                                      }
                                    />
                                  </Field.Root>
                                </div>

                                <Field.Root className="field">
                                  <Field.Label htmlFor={`${sub.key}-prompt`}>
                                    Условие пункта
                                  </Field.Label>
                                  <textarea
                                    id={`${sub.key}-prompt`}
                                    className="input editor-textarea editor-textarea--short"
                                    rows={2}
                                    value={sub.prompt}
                                    onChange={(event) => {
                                      updateSubDraft(draft.key, sub.key, {
                                        prompt: event.target.value,
                                      });
                                      clearError(`${sub.key}.prompt`);
                                    }}
                                    aria-invalid={subPromptError ? true : undefined}
                                  />
                                  {sub.prompt.trim() ? (
                                    <div className="editor-preview">
                                      <span className="meta">Предпросмотр</span>
                                      <MathText
                                        className="editor-preview__value"
                                        text={sub.prompt}
                                      />
                                    </div>
                                  ) : null}
                                  {subPromptError ? (
                                    <p className="field__error">{subPromptError}</p>
                                  ) : null}
                                </Field.Root>

                                <LeafAnswerFields
                                  draft={sub}
                                  errors={errors}
                                  onPatch={(patch) => updateSubDraft(draft.key, sub.key, patch)}
                                  onClearError={clearError}
                                  onOptionText={(optKey, text) =>
                                    updateSubOptionText(draft.key, sub.key, optKey, text)
                                  }
                                  onAddOption={() => addSubOption(draft.key, sub.key)}
                                  onRemoveOption={(optKey) =>
                                    removeSubOption(draft.key, sub.key, optKey)
                                  }
                                />

                                <Field.Root className="field">
                                  <Field.Label htmlFor={`${sub.key}-hint`}>
                                    Подсказка к пункту
                                  </Field.Label>
                                  <input
                                    id={`${sub.key}-hint`}
                                    className="input"
                                    type="text"
                                    placeholder="Необязательно"
                                    value={sub.hint}
                                    onChange={(event) =>
                                      updateSubDraft(draft.key, sub.key, {
                                        hint: event.target.value,
                                      })
                                    }
                                  />
                                </Field.Root>
                              </div>
                            </li>
                          );
                        })}
                      </ol>

                      <button
                        className="btn btn--secondary"
                        type="button"
                        onClick={() => addSubquestion(draft.key)}
                        disabled={draft.subquestions.length >= MAX_SUBQUESTIONS}
                      >
                        <Plus size={16} aria-hidden="true" />
                        Добавить подзадание
                      </button>
                    </div>
                  ) : (
                    <LeafAnswerFields
                      draft={{ ...draft, type: draft.type }}
                      errors={errors}
                      onPatch={(patch) => updateDraft(draft.key, patch)}
                      onClearError={clearError}
                      onOptionText={(optKey, text) =>
                        updateOptionText(draft.key, optKey, text)
                      }
                      onAddOption={() => addOption(draft.key)}
                      onRemoveOption={(optKey) => removeOption(draft.key, optKey)}
                    />
                  )}
                </div>
              </li>
            );
          })}
        </ol>

        <div className="editor-add">
          <button className="btn btn--secondary" type="button" onClick={addQuestion}>
            <Plus size={16} aria-hidden="true" />
            Добавить задание
          </button>
        </div>

        {formError ? (
          <div className="notice notice--error editor-summary" role="alert">
            {formError}
          </div>
        ) : null}

        <div className="editor-publish">
          <button
            className="btn"
            type="button"
            onClick={() => void handlePublish()}
            disabled={publishing}
          >
            {publishing ? 'Публикуем…' : 'Опубликовать'}
          </button>
        </div>
      </Tabs.Panel>

      <Tabs.Panel className="editor-panel" value="json">
        <div className="editor-json">
          <Field.Root className="field">
            <Field.Label htmlFor={`${uid}-json`}>JSON работы</Field.Label>
            <textarea
              id={`${uid}-json`}
              className="textarea editor-json__area"
              value={jsonText}
              onChange={(event) => {
                setJsonText(event.target.value);
                if (jsonError) setJsonError(null);
              }}
              aria-invalid={jsonError ? true : undefined}
              aria-describedby={`${uid}-json-hint${jsonError ? ` ${uid}-json-error` : ''}`}
              spellCheck={false}
            />
            <p className="field__hint" id={`${uid}-json-hint`}>
              Типы заданий: choice, number, fraction, expression, open или group (с массивом
              subquestions). У каждого задания и подзадания можно задать собственный номер в поле
              number (до 24 символов, например «1.2», «а», «6.4*»).
            </p>
            {jsonError ? (
              <p className="field__error" id={`${uid}-json-error`} role="alert">
                {jsonError}
              </p>
            ) : null}
          </Field.Root>

          <div className="editor-json__actions">
            <button
              className="btn btn--secondary"
              type="button"
              onClick={handleLoadExample}
              disabled={publishing}
            >
              Загрузить пример
            </button>
            <button
              className="btn"
              type="button"
              onClick={() => void handleJsonPublish()}
              disabled={publishing}
            >
              {publishing ? 'Публикуем…' : 'Опубликовать'}
            </button>
          </div>
        </div>
      </Tabs.Panel>
    </Tabs.Root>
  );
}
