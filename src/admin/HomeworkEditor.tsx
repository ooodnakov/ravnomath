import { useId, useState } from 'react';
import { Field } from '@base-ui/react/field';
import { Tabs } from '@base-ui/react/tabs';
import { Toast } from '@base-ui/react/toast';
import { Plus, X } from 'lucide-react';
import { ApiError, publishHomework } from '../api';
import { MathText } from '../math/MathText';
import type { QuestionType } from '../types';
import './editor.css';

const MAX_TITLE = 160;
const MIN_OPTIONS = 2;
const MAX_OPTIONS = 10;
const GENERIC_ERROR = 'Не получилось опубликовать работу. Попробуйте ещё раз.';
const INTEGER_PATTERN = /^[+-]?\d+$/;

const EXAMPLE_HOMEWORK = {
  title: 'Пример домашней работы',
  description: 'Небольшая тренировка',
  questions: [
    {
      id: 'q1',
      type: 'choice',
      prompt: 'Какая дробь больше?',
      options: ['3/4', '2/3'],
      answer: '3/4',
      hint: 'Приведи дроби к общему знаменателю.',
    },
    {
      id: 'q2',
      type: 'number',
      prompt: 'Найди 25% от 240.',
      answer: 60,
    },
  ],
};

const TYPE_LABELS: Record<QuestionType, string> = {
  choice: 'Выбор варианта',
  number: 'Число',
  fraction: 'Дробь',
};

interface OptionDraft {
  key: string;
  text: string;
}

interface QuestionDraft {
  key: string;
  prompt: string;
  type: QuestionType;
  topic: string;
  hint: string;
  options: OptionDraft[];
  answerId: string;
  numberAnswer: string;
  numerator: string;
  denominator: string;
}

interface PublishQuestion {
  id: string;
  type: QuestionType;
  prompt: string;
  topic?: string;
  hint?: string;
  options?: string[];
  answer?: string | number;
}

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

function createQuestion(): QuestionDraft {
  const options = [createOption(), createOption()];
  return {
    key: nextKey('question'),
    prompt: '',
    type: 'choice',
    topic: '',
    hint: '',
    options,
    answerId: options[0].key,
    numberAnswer: '',
    numerator: '',
    denominator: '',
  };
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
        const answerId =
          draft.answerId === optionKey ? options[0].key : draft.answerId;
        return { ...draft, options, answerId };
      }),
    );
    clearError(`${questionKey}.options`);
    clearError(`${questionKey}.answer`);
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
      const promptKey = `${draft.key}.prompt`;
      const prompt = draft.prompt.trim();
      if (!prompt) {
        nextErrors[promptKey] = 'Напишите условие задания.';
      }

      const base = {
        id: `q${index + 1}`,
        type: draft.type,
        prompt,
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
            const optionsError = errors[`${draft.key}.options`];
            const answerError = errors[`${draft.key}.answer`];
            const numberError = errors[`${draft.key}.number`];
            const numeratorError = errors[`${draft.key}.numerator`];
            const denominatorError = errors[`${draft.key}.denominator`];

            return (
              <li className="editor-question" key={draft.key}>
                <div className="editor-question__head">
                  <h3 className="editor-question__title">Задание {index + 1}</h3>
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
                  <Field.Root className="field">
                    <Field.Label htmlFor={`${draft.key}-prompt`}>Условие</Field.Label>
                    <textarea
                      id={`${draft.key}-prompt`}
                      className="input editor-textarea"
                      value={draft.prompt}
                      onChange={(event) => {
                        updateDraft(draft.key, { prompt: event.target.value });
                        clearError(`${draft.key}.prompt`);
                      }}
                      aria-invalid={promptError ? true : undefined}
                      aria-describedby={
                        promptError ? `${draft.key}-prompt-error` : undefined
                      }
                      rows={2}
                    />
                    <p className="field__hint">
                      Формулы пишите в <code>$...$</code>, например{' '}
                      <MathText text="$\\frac{1}{2}$" />.
                    </p>
                    {draft.prompt.trim() ? (
                      <div className="editor-preview">
                        <span className="meta">Предпросмотр</span>
                        <MathText
                          className="editor-preview__value"
                          text={draft.prompt}
                        />
                      </div>
                    ) : null}
                    {promptError ? (
                      <p className="field__error" id={`${draft.key}-prompt-error`}>
                        {promptError}
                      </p>
                    ) : null}
                  </Field.Root>

                  <div className="editor-grid">
                    <Field.Root className="field">
                      <Field.Label htmlFor={`${draft.key}-type`}>Тип задания</Field.Label>
                      <select
                        id={`${draft.key}-type`}
                        className="input editor-select"
                        value={draft.type}
                        onChange={(event) => {
                          updateDraft(draft.key, {
                            type: event.target.value as QuestionType,
                          });
                          setErrors({});
                        }}
                      >
                        {(Object.keys(TYPE_LABELS) as QuestionType[]).map((type) => (
                          <option key={type} value={type}>
                            {TYPE_LABELS[type]}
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
                        <MathText
                          className="editor-preview__value"
                          text={draft.hint}
                        />
                      </div>
                    ) : null}
                  </Field.Root>

                  {draft.type === 'choice' ? (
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
                                onChange={(event) =>
                                  updateOptionText(
                                    draft.key,
                                    option.key,
                                    event.target.value,
                                  )
                                }
                              />
                              {option.text.includes('$') ? (
                                <div className="editor-option__preview">
                                  <MathText
                                    className="editor-preview__value"
                                    text={option.text}
                                  />
                                </div>
                              ) : null}
                            </div>
                            <button
                              className="btn btn--quiet editor-option__remove"
                              type="button"
                              aria-label={`Удалить вариант ${optionIndex + 1}`}
                              onClick={() => removeOption(draft.key, option.key)}
                              disabled={draft.options.length <= MIN_OPTIONS}
                            >
                              <X size={16} aria-hidden="true" />
                            </button>
                          </div>
                        ))}
                        <button
                          className="btn btn--secondary editor-option__add"
                          type="button"
                          onClick={() => addOption(draft.key)}
                          disabled={draft.options.length >= MAX_OPTIONS}
                        >
                          <Plus size={16} aria-hidden="true" />
                          Добавить вариант
                        </button>
                        {optionsError ? (
                          <p className="field__error">{optionsError}</p>
                        ) : null}
                      </fieldset>

                      <Field.Root className="field">
                        <Field.Label htmlFor={`${draft.key}-answer`}>
                          Правильный ответ
                        </Field.Label>
                        <select
                          id={`${draft.key}-answer`}
                          className="input editor-select"
                          value={draft.answerId}
                          onChange={(event) => {
                            updateDraft(draft.key, { answerId: event.target.value });
                            clearError(`${draft.key}.answer`);
                          }}
                          aria-invalid={answerError ? true : undefined}
                        >
                          {draft.options.map((option, optionIndex) => (
                            <option key={option.key} value={option.key}>
                              {option.text.trim() || `Вариант ${optionIndex + 1}`}
                            </option>
                          ))}
                        </select>
                        {answerError ? (
                          <p className="field__error">{answerError}</p>
                        ) : null}
                      </Field.Root>
                    </>
                  ) : null}

                  {draft.type === 'number' ? (
                    <Field.Root className="field">
                      <Field.Label htmlFor={`${draft.key}-number`}>
                        Правильный ответ
                      </Field.Label>
                      <input
                        id={`${draft.key}-number`}
                        className="input"
                        type="text"
                        inputMode="decimal"
                        value={draft.numberAnswer}
                        onChange={(event) => {
                          updateDraft(draft.key, { numberAnswer: event.target.value });
                          clearError(`${draft.key}.number`);
                        }}
                        aria-invalid={numberError ? true : undefined}
                      />
                      {numberError ? (
                        <p className="field__error">{numberError}</p>
                      ) : (
                        <p className="field__hint">Например, 60.</p>
                      )}
                    </Field.Root>
                  ) : null}

                  {draft.type === 'fraction' ? (
                    <div className="editor-fraction">
                      <Field.Root className="field">
                        <Field.Label htmlFor={`${draft.key}-numerator`}>
                          Числитель
                        </Field.Label>
                        <input
                          id={`${draft.key}-numerator`}
                          className="input"
                          type="text"
                          inputMode="numeric"
                          value={draft.numerator}
                          onChange={(event) => {
                            updateDraft(draft.key, { numerator: event.target.value });
                            clearError(`${draft.key}.numerator`);
                          }}
                          aria-invalid={numeratorError ? true : undefined}
                        />
                        {numeratorError ? (
                          <p className="field__error">{numeratorError}</p>
                        ) : null}
                      </Field.Root>

                      <span className="editor-fraction__slash" aria-hidden="true">
                        /
                      </span>

                      <Field.Root className="field">
                        <Field.Label htmlFor={`${draft.key}-denominator`}>
                          Знаменатель
                        </Field.Label>
                        <input
                          id={`${draft.key}-denominator`}
                          className="input"
                          type="text"
                          inputMode="numeric"
                          value={draft.denominator}
                          onChange={(event) => {
                            updateDraft(draft.key, { denominator: event.target.value });
                            clearError(`${draft.key}.denominator`);
                          }}
                          aria-invalid={denominatorError ? true : undefined}
                        />
                        {denominatorError ? (
                          <p className="field__error">{denominatorError}</p>
                        ) : null}
                      </Field.Root>
                    </div>
                  ) : null}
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
              Тип задания: choice, number или fraction. От 1 до 100 заданий с уникальными
              id. Для choice: от 2 до 10 уникальных вариантов. Для number ответ должен
              быть конечным числом. Для fraction ответ — строка вида «3/4».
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
