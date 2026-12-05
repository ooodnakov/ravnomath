import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowLeft, ChevronDown, ChevronRight } from 'lucide-react';
import { Collapsible } from '@base-ui/react/collapsible';
import { Field } from '@base-ui/react/field';
import { Progress } from '@base-ui/react/progress';
import { Radio } from '@base-ui/react/radio';
import { RadioGroup } from '@base-ui/react/radio-group';
import { ApiError, fetchHomeworks, submitHomework } from '../api';
import {
  SELF_CHECK_LABELS,
  formatDate,
  plural,
  questionCountLabel,
} from '../format';
import type { Answers, Homework, Question, SelfCheck } from '../types';
import { AppHeader } from '../components/AppHeader';
import { MathText } from '../math/MathText';
import './student.css';

const BASE_TITLE = 'Математика';
const LIST_ERROR = 'Не получилось загрузить домашние работы. Попробуйте ещё раз.';
const SUBMIT_ERROR = 'Не получилось отправить ответы. Попробуйте ещё раз.';
const NUMBER_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const INTEGER_PATTERN = /^[+-]?\d+$/;
const NUMBER_ERROR = 'Введите число, например 2,5';
const CHOICE_ERROR = 'Выберите один из вариантов';
const FRACTION_ERROR = 'Введите целые числа, знаменатель не 0';
const NO_ANSWER_ERROR = 'Ответьте хотя бы на одно задание или верните пропущенные';
const SELF_CHECK_OPTIONS: SelfCheck[] = ['alone', 'hint', 'stuck'];

interface Draft {
  answers: Record<string, string>;
  selfChecks: Record<string, SelfCheck>;
  hintsOpened: string[];
  skipped: string[];
}

interface ListState {
  status: 'loading' | 'error' | 'ready';
  homeworks: Homework[];
  message: string;
}

function draftKey(homeworkId: string): string {
  return `hw-${homeworkId}`;
}

function emptyDraft(): Draft {
  return { answers: {}, selfChecks: {}, hintsOpened: [], skipped: [] };
}

function isSelfCheck(value: unknown): value is SelfCheck {
  return value === 'alone' || value === 'hint' || value === 'stuck';
}

function stringRecord(value: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result;
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'string') result[key] = item;
  }
  return result;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' && !result.includes(item)) result.push(item);
  }
  return result;
}

function readDraft(homeworkId: string): Draft {
  try {
    const raw = localStorage.getItem(draftKey(homeworkId));
    if (!raw) return emptyDraft();
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return emptyDraft();
    }
    const record = parsed as Record<string, unknown>;
    const nested = record.answers;
    const legacy =
      !('answers' in record) ||
      !nested ||
      typeof nested !== 'object' ||
      Array.isArray(nested);
    const draft = emptyDraft();
    draft.answers = stringRecord(legacy ? record : nested);
    if (!legacy) {
      const checks = record.selfChecks;
      if (checks && typeof checks === 'object' && !Array.isArray(checks)) {
        for (const [key, value] of Object.entries(checks)) {
          if (isSelfCheck(value)) draft.selfChecks[key] = value;
        }
      }
      draft.hintsOpened = stringList(record.hintsOpened);
      draft.skipped = stringList(record.skipped);
    }
    return draft;
  } catch {
    return emptyDraft();
  }
}

function saveDraft(homeworkId: string, draft: Draft): void {
  try {
    localStorage.setItem(draftKey(homeworkId), JSON.stringify(draft));
  } catch {
    // Storage can be unavailable or full; the draft is a best-effort convenience.
  }
}

function clearDraft(homeworkId: string): void {
  try {
    localStorage.removeItem(draftKey(homeworkId));
  } catch {
    // Ignore storage failures.
  }
}

function splitFraction(value: string): [string, string] {
  const slash = value.indexOf('/');
  if (slash === -1) return [value, ''];
  return [value.slice(0, slash), value.slice(slash + 1)];
}

function joinFraction(numerator: string, denominator: string): string {
  return `${numerator}/${denominator}`;
}

function hasAnswer(question: Question, answers: Record<string, string>): boolean {
  const raw = answers[question.id] ?? '';
  if (question.type === 'fraction') {
    const [numerator, denominator] = splitFraction(raw);
    return numerator.trim() !== '' && denominator.trim() !== '';
  }
  return raw.trim() !== '';
}

function validateAnswers(
  questions: Question[],
  values: Record<string, string>,
  skipped: Set<string>,
): { answers: Answers; errors: Record<string, string> } {
  const answers: Answers = {};
  const errors: Record<string, string> = {};

  for (const question of questions) {
    if (skipped.has(question.id)) continue;
    const raw = values[question.id] ?? '';

    if (question.type === 'choice') {
      const choice = raw.trim();
      if (!choice || !question.options.includes(choice)) {
        errors[question.id] = CHOICE_ERROR;
      } else {
        answers[question.id] = choice;
      }
      continue;
    }

    if (question.type === 'fraction') {
      const [numeratorText, denominatorText] = splitFraction(raw);
      const numeratorDigits = numeratorText.trim();
      const denominatorDigits = denominatorText.trim();
      if (
        !INTEGER_PATTERN.test(numeratorDigits) ||
        !INTEGER_PATTERN.test(denominatorDigits)
      ) {
        errors[question.id] = FRACTION_ERROR;
        continue;
      }
      const numerator = Number(numeratorDigits);
      const denominator = Number(denominatorDigits);
      if (
        !Number.isSafeInteger(numerator) ||
        !Number.isSafeInteger(denominator) ||
        denominator === 0
      ) {
        errors[question.id] = FRACTION_ERROR;
        continue;
      }
      answers[question.id] = { numerator, denominator };
      continue;
    }

    const normalized = raw.trim().replace(',', '.');
    if (!NUMBER_PATTERN.test(normalized) || !Number.isFinite(Number(normalized))) {
      errors[question.id] = NUMBER_ERROR;
    } else {
      answers[question.id] = Number(normalized);
    }
  }

  return { answers, errors };
}

function HomeworkList({ onOpen }: { onOpen: (homework: Homework) => void }) {
  const [state, setState] = useState<ListState>({
    status: 'loading',
    homeworks: [],
    message: '',
  });
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: 'loading', homeworks: [], message: '' });

    fetchHomeworks(controller.signal)
      .then((response) => {
        setState({ status: 'ready', homeworks: response.homeworks, message: '' });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setState({
          status: 'error',
          homeworks: [],
          message: error instanceof ApiError ? error.message : LIST_ERROR,
        });
      });

    return () => controller.abort();
  }, [reloadToken]);

  return (
    <div className="student-app">
      <AppHeader activeSection="homeworks" />
      <main className="page page-enter">
        <div className="wrap">
          <header className="student-intro">
            <h1>Домашние работы</h1>
            <p className="student-lead">
              Решай в своём темпе. Черновик сохраняется на этом устройстве.
            </p>
          </header>

          {state.status === 'loading' ? (
            <p className="notice" aria-live="polite">
              Загружаем задания…
            </p>
          ) : null}

          {state.status === 'error' ? (
            <div className="notice notice--error student-error" aria-live="polite">
              <span>{state.message}</span>
              <button
                type="button"
                className="btn btn--quiet student-error__action"
                onClick={() => setReloadToken((token) => token + 1)}
              >
                Повторить
              </button>
            </div>
          ) : null}

          {state.status === 'ready' && state.homeworks.length === 0 ? (
            <div className="sheet student-empty">
              <p className="student-empty__title">Пока нет домашних работ</p>
              <p className="meta">Преподаватель опубликует их здесь.</p>
            </div>
          ) : null}

          {state.status === 'ready' && state.homeworks.length > 0 ? (
            <div className="hw-list">
              {state.homeworks.map((homework) => {
                const date = formatDate(homework.createdAt);
                return (
                  <button
                    key={homework.id}
                    type="button"
                    className="hw-row"
                    onClick={() => onOpen(homework)}
                  >
                    <span className="hw-row__body">
                      <span className="hw-row__title">{homework.title}</span>
                      <span className="hw-row__meta meta">
                        {questionCountLabel(homework.questions.length)}
                        {date ? `, ${date}` : ''}
                      </span>
                    </span>
                    <ChevronRight className="hw-row__chevron" size={20} aria-hidden="true" />
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
      </main>
    </div>
  );
}

interface ExerciseScreenProps {
  homework: Homework;
  onBack: () => void;
}

function ExerciseScreen({ homework, onBack }: ExerciseScreenProps) {
  const [draft, setDraft] = useState<Draft>(() => readDraft(homework.id));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formMessage, setFormMessage] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const controlRefs = useRef<Record<string, HTMLElement | null>>({});

  const total = homework.questions.length;
  const skippedSet = new Set(draft.skipped);
  const skippedCount = homework.questions.filter((question) =>
    skippedSet.has(question.id),
  ).length;
  const answered = homework.questions.filter(
    (question) => !skippedSet.has(question.id) && hasAnswer(question, draft.answers),
  ).length;

  useEffect(() => {
    document.title = `${homework.title} | ${BASE_TITLE}`;
    return () => {
      document.title = BASE_TITLE;
    };
  }, [homework.title]);

  useEffect(() => {
    saveDraft(homework.id, draft);
  }, [homework.id, draft]);

  const clearQuestionError = (questionId: string) => {
    setErrors((current) => {
      if (!current[questionId]) return current;
      const next = { ...current };
      delete next[questionId];
      return next;
    });
  };

  const handleAnswerChange = (questionId: string, value: string) => {
    setDraft((current) => {
      const answers = { ...current.answers };
      if (value === '') {
        delete answers[questionId];
      } else {
        answers[questionId] = value;
      }
      return { ...current, answers };
    });
    clearQuestionError(questionId);
    setFormMessage(null);
  };

  const handleFractionChange = (
    questionId: string,
    part: 'numerator' | 'denominator',
    raw: string,
  ) => {
    const value = raw.replace(/\//g, '');
    setDraft((current) => {
      const [numerator, denominator] = splitFraction(current.answers[questionId] ?? '');
      const nextNumerator = part === 'numerator' ? value : numerator;
      const nextDenominator = part === 'denominator' ? value : denominator;
      const combined =
        nextNumerator.trim() === '' && nextDenominator.trim() === ''
          ? ''
          : joinFraction(nextNumerator, nextDenominator);
      const answers = { ...current.answers };
      if (combined === '') {
        delete answers[questionId];
      } else {
        answers[questionId] = combined;
      }
      return { ...current, answers };
    });
    clearQuestionError(questionId);
    setFormMessage(null);
  };

  const handleSelfCheckChange = (questionId: string, check: SelfCheck) => {
    setDraft((current) => ({
      ...current,
      selfChecks: { ...current.selfChecks, [questionId]: check },
    }));
  };

  const handleHintOpen = (questionId: string) => {
    setDraft((current) => {
      const hintsOpened = current.hintsOpened.includes(questionId)
        ? current.hintsOpened
        : [...current.hintsOpened, questionId];
      const selfChecks =
        current.selfChecks[questionId] === undefined
          ? { ...current.selfChecks, [questionId]: 'hint' as const }
          : current.selfChecks;
      return { ...current, hintsOpened, selfChecks };
    });
  };

  const handleToggleSkip = (questionId: string) => {
    setDraft((current) => {
      const skipped = current.skipped.includes(questionId)
        ? current.skipped.filter((id) => id !== questionId)
        : [...current.skipped, questionId];
      return { ...current, skipped };
    });
    clearQuestionError(questionId);
    setFormMessage(null);
  };

  const focusFirstInvalid = (nextErrors: Record<string, string>) => {
    const first = homework.questions.find((question) => nextErrors[question.id]);
    if (!first) return;
    requestAnimationFrame(() => {
      controlRefs.current[first.id]?.focus();
    });
  };

  const handleSubmit = async (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    if (sending) return;

    const knownIds = new Set(homework.questions.map((question) => question.id));
    const skipped = draft.skipped.filter((id) => knownIds.has(id));
    const skippedIds = new Set(skipped);

    if (homework.questions.length === 0 || skipped.length === homework.questions.length) {
      setErrors({});
      setFormMessage(NO_ANSWER_ERROR);
      return;
    }

    const result = validateAnswers(homework.questions, draft.answers, skippedIds);
    if (Object.keys(result.errors).length > 0) {
      setFormMessage(null);
      setErrors(result.errors);
      focusFirstInvalid(result.errors);
      return;
    }

    const selfChecks: Record<string, SelfCheck> = {};
    for (const [id, check] of Object.entries(draft.selfChecks)) {
      if (knownIds.has(id)) selfChecks[id] = check;
    }
    const hintsOpened = draft.hintsOpened.filter((id) => knownIds.has(id));

    setErrors({});
    setFormMessage(null);
    setSubmitError(null);
    setSending(true);
    try {
      await submitHomework({
        homeworkId: homework.id,
        answers: result.answers,
        skipped,
        selfChecks,
        hintsOpened,
      });
      clearDraft(homework.id);
      setSubmitted(true);
    } catch (error: unknown) {
      setSubmitError(error instanceof ApiError ? error.message : SUBMIT_ERROR);
    } finally {
      setSending(false);
    }
  };

  if (submitted) {
    return (
      <div className="student-app">
        <AppHeader activeSection="homeworks" onBrandClick={onBack} />
        <main className="page page-enter">
          <div className="wrap">
            <div className="sheet student-success" role="status">
              <h1>Ответы отправлены</h1>
              <p className="student-success__text">Спасибо. Работа у преподавателя.</p>
              <button type="button" className="btn btn--secondary" onClick={onBack}>
                К домашним работам
              </button>
            </div>
          </div>
        </main>
      </div>
    );
  }

  const errorCount = Object.keys(errors).length;

  return (
    <div className="student-app">
      <AppHeader activeSection="homeworks" onBrandClick={onBack} />
      <main className="page student-exercise">
        <form className="student-form" onSubmit={handleSubmit} noValidate>
          <div className="wrap student-exercise__body page-enter">
            <button type="button" className="btn btn--quiet student-back" onClick={onBack}>
              <ArrowLeft size={18} aria-hidden="true" />
              Все работы
            </button>

            <header className="student-head">
              <h1>{homework.title}</h1>
              {homework.description ? (
                <p className="student-desc">
                  <MathText text={homework.description} />
                </p>
              ) : null}
              <div className="student-progress-row">
                <span className="student-progress-text num">
                  {answered} из {total}
                </span>
                <Progress.Root
                  className="student-progress"
                  value={answered}
                  max={total || 1}
                  aria-label="Отвечено заданий"
                >
                  <Progress.Track className="student-progress__track">
                    <Progress.Indicator className="student-progress__indicator" />
                  </Progress.Track>
                </Progress.Root>
              </div>
            </header>

            {formMessage ? (
              <p className="notice notice--error student-summary" aria-live="polite">
                {formMessage}
              </p>
            ) : null}

            {errorCount > 0 ? (
              <p className="notice notice--error student-summary" aria-live="polite">
                Проверьте ответы: {errorCount}{' '}
                {plural(errorCount, ['задание', 'задания', 'заданий'])}.
              </p>
            ) : null}

            <div className="sheet question-sheet">
              {homework.questions.map((question, index) => (
                <QuestionRow
                  key={question.id}
                  question={question}
                  number={index + 1}
                  value={draft.answers[question.id] ?? ''}
                  selfCheck={draft.selfChecks[question.id]}
                  hintOpened={draft.hintsOpened.includes(question.id)}
                  skipped={skippedSet.has(question.id)}
                  error={errors[question.id]}
                  onAnswerChange={handleAnswerChange}
                  onFractionChange={handleFractionChange}
                  onSelfCheckChange={handleSelfCheckChange}
                  onHintOpen={handleHintOpen}
                  onToggleSkip={handleToggleSkip}
                  registerControl={(element) => {
                    controlRefs.current[question.id] = element;
                  }}
                />
              ))}
            </div>
          </div>

          {submitError ? (
            <div className="wrap">
              <div className="notice notice--error student-error student-submit-error" aria-live="polite">
                <span>{submitError}</span>
                <button
                  type="button"
                  className="btn btn--quiet student-error__action"
                  onClick={() => {
                    void handleSubmit();
                  }}
                  disabled={sending}
                >
                  Повторить
                </button>
              </div>
            </div>
          ) : null}

          <div className="submit-bar">
            <div className="wrap submit-bar__inner">
              <span className="meta num">
                Отвечено {answered} из {total}
                {skippedCount > 0 ? `, пропущено ${skippedCount}` : ''}
              </span>
              <button type="submit" className="btn" disabled={sending}>
                {sending ? 'Отправляем…' : 'Отправить ответы'}
              </button>
            </div>
          </div>
        </form>
      </main>
    </div>
  );
}

interface QuestionRowProps {
  question: Question;
  number: number;
  value: string;
  selfCheck: SelfCheck | undefined;
  hintOpened: boolean;
  skipped: boolean;
  error: string | undefined;
  onAnswerChange: (questionId: string, value: string) => void;
  onFractionChange: (
    questionId: string,
    part: 'numerator' | 'denominator',
    value: string,
  ) => void;
  onSelfCheckChange: (questionId: string, check: SelfCheck) => void;
  onHintOpen: (questionId: string) => void;
  onToggleSkip: (questionId: string) => void;
  registerControl: (element: HTMLElement | null) => void;
}

function QuestionRow({
  question,
  number,
  value,
  selfCheck,
  hintOpened,
  skipped,
  error,
  onAnswerChange,
  onFractionChange,
  onSelfCheckChange,
  onHintOpen,
  onToggleSkip,
  registerControl,
}: QuestionRowProps) {
  const invalid = Boolean(error) && !skipped;
  const errorId = `question-${question.id}-error`;
  const promptId = `question-${question.id}-prompt`;
  const [numerator, denominator] = splitFraction(value);

  return (
    <div className="question" data-question-id={question.id} data-skipped={skipped || undefined}>
      <div className="question__gutter num" aria-hidden="true">
        {number}
      </div>
      <div className="question__content">
        <div className="question__top">
          <p className="question__prompt" id={promptId}>
            <MathText text={question.prompt} />
          </p>
          <div className="question__actions">
            {skipped ? <span className="question__skipped">Пропущено</span> : null}
            <button
              type="button"
              className="question__skip"
              aria-pressed={skipped}
              aria-label={
                skipped ? `Вернуть задание ${number}` : `Пропустить задание ${number}`
              }
              onClick={() => onToggleSkip(question.id)}
            >
              {skipped ? 'Вернуть' : 'Пропустить'}
            </button>
          </div>
        </div>

        <div className="question__body">
          {question.type === 'choice' ? (
            <>
              <RadioGroup
                className="choice-group"
                value={value}
                onValueChange={(next: string) => onAnswerChange(question.id, next)}
                aria-labelledby={promptId}
                aria-invalid={invalid || undefined}
                aria-describedby={invalid ? errorId : undefined}
                disabled={skipped}
                tabIndex={-1}
                ref={registerControl}
              >
                {question.options.map((option) => (
                  <label key={option} className="choice">
                    <Radio.Root value={option} className="choice__control">
                      <Radio.Indicator className="choice__indicator" />
                    </Radio.Root>
                    <MathText className="choice__text" text={option} />
                  </label>
                ))}
              </RadioGroup>
              {invalid ? (
                <p className="field__error question__error" id={errorId}>
                  {error}
                </p>
              ) : null}
            </>
          ) : question.type === 'fraction' ? (
            <div
              className="question__field fraction-field"
              role="group"
              aria-labelledby={promptId}
            >
              <div className="fraction-field__row">
                <div className="fraction-field__part">
                  <label
                    className="field__label question__label"
                    htmlFor={`question-${question.id}-numerator`}
                  >
                    Числитель
                  </label>
                  <input
                    id={`question-${question.id}-numerator`}
                    className="input num"
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    value={numerator}
                    onChange={(event) =>
                      onFractionChange(question.id, 'numerator', event.target.value)
                    }
                    aria-label="Числитель"
                    aria-invalid={invalid || undefined}
                    aria-describedby={invalid ? errorId : undefined}
                    disabled={skipped}
                    ref={registerControl}
                  />
                </div>
                <span className="fraction-field__slash" aria-hidden="true">
                  /
                </span>
                <div className="fraction-field__part">
                  <label
                    className="field__label question__label"
                    htmlFor={`question-${question.id}-denominator`}
                  >
                    Знаменатель
                  </label>
                  <input
                    id={`question-${question.id}-denominator`}
                    className="input num"
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    value={denominator}
                    onChange={(event) =>
                      onFractionChange(question.id, 'denominator', event.target.value)
                    }
                    aria-label="Знаменатель"
                    aria-invalid={invalid || undefined}
                    aria-describedby={invalid ? errorId : undefined}
                    disabled={skipped}
                  />
                </div>
              </div>
              {invalid ? (
                <p className="field__error question__error" id={errorId}>
                  {error}
                </p>
              ) : null}
            </div>
          ) : (
            <Field.Root className="field question__field">
              <Field.Label className="field__label question__label">Ответ</Field.Label>
              <Field.Control
                className="input"
                inputMode="decimal"
                autoComplete="off"
                placeholder="Введите число"
                value={value}
                onChange={(event) => onAnswerChange(question.id, event.target.value)}
                aria-invalid={invalid || undefined}
                aria-describedby={invalid ? errorId : undefined}
                disabled={skipped}
                ref={registerControl}
              />
              {invalid ? (
                <p className="field__error question__error" id={errorId}>
                  {error}
                </p>
              ) : null}
            </Field.Root>
          )}

          {question.hint ? (
            <Collapsible.Root
              className="question__hint"
              defaultOpen={hintOpened}
              disabled={skipped}
              onOpenChange={(open) => {
                if (open) onHintOpen(question.id);
              }}
            >
              <Collapsible.Trigger type="button" className="question__hint-trigger">
                Подсказка
                <ChevronDown className="question__hint-icon" size={16} aria-hidden="true" />
              </Collapsible.Trigger>
              <Collapsible.Panel className="question__hint-panel">
                <p className="question__hint-text">
                  <MathText text={question.hint} />
                </p>
              </Collapsible.Panel>
            </Collapsible.Root>
          ) : null}

          <RadioGroup
            className="self-check"
            value={selfCheck ?? ''}
            onValueChange={(next) => {
              if (isSelfCheck(next)) onSelfCheckChange(question.id, next);
            }}
            aria-label="Как решилось задание"
            disabled={skipped}
          >
            {SELF_CHECK_OPTIONS.map((option) => (
              <label key={option} className="self-check__option">
                <Radio.Root value={option} className="self-check__control">
                  <Radio.Indicator className="self-check__indicator" />
                </Radio.Root>
                <span className="self-check__text">{SELF_CHECK_LABELS[option]}</span>
              </label>
            ))}
          </RadioGroup>
        </div>
      </div>
    </div>
  );
}

export function StudentApp() {
  const [active, setActive] = useState<Homework | null>(null);

  if (!active) {
    return <HomeworkList onOpen={setActive} />;
  }

  return (
    <ExerciseScreen key={active.id} homework={active} onBack={() => setActive(null)} />
  );
}
