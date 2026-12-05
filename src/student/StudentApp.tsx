import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowLeft, ChevronDown, ChevronRight } from 'lucide-react';
import { Collapsible } from '@base-ui/react/collapsible';
import { Field } from '@base-ui/react/field';
import { Progress } from '@base-ui/react/progress';
import { Radio } from '@base-ui/react/radio';
import { RadioGroup } from '@base-ui/react/radio-group';
import { ApiError, fetchHomeworks, submitHomework } from '../api';
import { formatDate, plural, questionCountLabel } from '../format';
import type { Answers, Homework, Question } from '../types';
import { AppHeader } from '../components/AppHeader';
import './student.css';

const BASE_TITLE = 'Математика';
const LIST_ERROR = 'Не получилось загрузить домашние работы. Попробуйте ещё раз.';
const SUBMIT_ERROR = 'Не получилось отправить ответы. Попробуйте ещё раз.';
const NUMBER_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const NUMBER_ERROR = 'Введите число, например 2,5';
const CHOICE_ERROR = 'Выберите один из вариантов';

type Draft = Record<string, string>;

interface ListState {
  status: 'loading' | 'error' | 'ready';
  homeworks: Homework[];
  message: string;
}

function draftKey(homeworkId: string): string {
  return `hw-${homeworkId}`;
}

function readDraft(homeworkId: string): Draft {
  try {
    const raw = localStorage.getItem(draftKey(homeworkId));
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const values: Draft = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'string') values[key] = value;
    }
    return values;
  } catch {
    return {};
  }
}

function saveDraft(homeworkId: string, values: Draft): void {
  try {
    localStorage.setItem(draftKey(homeworkId), JSON.stringify(values));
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

function validateAnswers(
  questions: Question[],
  values: Draft,
): { answers: Answers; errors: Record<string, string> } {
  const answers: Answers = {};
  const errors: Record<string, string> = {};

  for (const question of questions) {
    const raw = (values[question.id] ?? '').trim();
    if (question.type === 'choice') {
      if (!raw || !question.options.includes(raw)) {
        errors[question.id] = CHOICE_ERROR;
      } else {
        answers[question.id] = raw;
      }
      continue;
    }

    const normalized = raw.replace(',', '.');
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
      <AppHeader />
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
  const [values, setValues] = useState<Draft>(() => readDraft(homework.id));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [sending, setSending] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const controlRefs = useRef<Record<string, HTMLElement | null>>({});

  const total = homework.questions.length;

  useEffect(() => {
    document.title = `${homework.title} | ${BASE_TITLE}`;
    return () => {
      document.title = BASE_TITLE;
    };
  }, [homework.title]);

  const answered = homework.questions.filter(
    (question) => (values[question.id] ?? '').trim() !== '',
  ).length;

  const handleValueChange = (questionId: string, value: string) => {
    const nextValues = { ...values, [questionId]: value };
    setValues(nextValues);
    saveDraft(homework.id, nextValues);
    setErrors((current) => {
      if (!current[questionId]) return current;
      const next = { ...current };
      delete next[questionId];
      return next;
    });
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

    const result = validateAnswers(homework.questions, values);
    if (Object.keys(result.errors).length > 0) {
      setErrors(result.errors);
      focusFirstInvalid(result.errors);
      return;
    }

    setErrors({});
    setSubmitError(null);
    setSending(true);
    try {
      await submitHomework(homework.id, result.answers);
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
        <AppHeader />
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
      <AppHeader />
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
                <p className="student-desc">{homework.description}</p>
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
                  value={values[question.id] ?? ''}
                  error={errors[question.id]}
                  onChange={handleValueChange}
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
  error: string | undefined;
  onChange: (questionId: string, value: string) => void;
  registerControl: (element: HTMLElement | null) => void;
}

function QuestionRow({
  question,
  number,
  value,
  error,
  onChange,
  registerControl,
}: QuestionRowProps) {
  const invalid = Boolean(error);
  const errorId = `question-${question.id}-error`;

  return (
    <div className="question" data-question-id={question.id}>
      <div className="question__gutter num" aria-hidden="true">
        {number}
      </div>
      <div className="question__content">
        <p className="question__prompt" id={`question-${question.id}-prompt`}>
          {question.prompt}
        </p>

        {question.type === 'choice' ? (
          <>
            <RadioGroup
              className="choice-group"
              value={value}
              onValueChange={(next: string) => onChange(question.id, next)}
              aria-labelledby={`question-${question.id}-prompt`}
              aria-invalid={invalid || undefined}
              aria-describedby={invalid ? errorId : undefined}
              tabIndex={-1}
              ref={registerControl}
            >
              {question.options.map((option) => (
                <label key={option} className="choice">
                  <Radio.Root value={option} className="choice__control">
                    <Radio.Indicator className="choice__indicator" />
                  </Radio.Root>
                  <span className="choice__text">{option}</span>
                </label>
              ))}
            </RadioGroup>
            {invalid ? (
              <p className="field__error question__error" id={errorId}>
                {error}
              </p>
            ) : null}
          </>
        ) : (
          <Field.Root className="field question__field">
            <Field.Label className="field__label question__label">Ответ</Field.Label>
            <Field.Control
              className="input"
              inputMode="decimal"
              autoComplete="off"
              placeholder="Введите число"
              value={value}
              onChange={(event) => onChange(question.id, event.target.value)}
              aria-invalid={invalid || undefined}
              aria-describedby={invalid ? errorId : undefined}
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
          <Collapsible.Root className="question__hint">
            <Collapsible.Trigger type="button" className="question__hint-trigger">
              Подсказка
              <ChevronDown className="question__hint-icon" size={16} aria-hidden="true" />
            </Collapsible.Trigger>
            <Collapsible.Panel className="question__hint-panel">
              <p className="question__hint-text">{question.hint}</p>
            </Collapsible.Panel>
          </Collapsible.Root>
        ) : null}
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
