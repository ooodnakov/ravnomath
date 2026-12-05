import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Collapsible } from '@base-ui/react/collapsible';
import { Field } from '@base-ui/react/field';
import { Tabs } from '@base-ui/react/tabs';
import { Toast } from '@base-ui/react/toast';
import { Check, ChevronDown, RefreshCw, X } from 'lucide-react';
import { AppHeader } from '../components/AppHeader';
import {
  ApiError,
  adminInit,
  fetchAdminHomeworks,
  fetchAdminResults,
  publishHomework,
} from '../api';
import { formatAnswer, formatDate, formatDateTime, questionCountLabel } from '../format';
import type { AdminHomeworkRow, AdminSubmission } from '../types';
import './admin.css';

const STORAGE_KEY = 'admin-key';
const INVALID_KEY_MESSAGE = 'Ключ не подошёл. Введите его ещё раз.';
const GENERIC_ERROR = 'Не получилось выполнить запрос. Попробуйте ещё раз.';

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

interface LoadData {
  submissions: AdminSubmission[];
  homeworks: AdminHomeworkRow[];
}

type LoadResult = { ok: true } | { ok: false; message: string };

function messageOf(error: unknown): string {
  return error instanceof Error && error.message ? error.message : GENERIC_ERROR;
}

async function loadAdminData(key: string): Promise<LoadData> {
  const [resultsResponse, homeworksResponse] = await Promise.all([
    fetchAdminResults(key),
    fetchAdminHomeworks(key),
  ]);
  return {
    submissions: resultsResponse.submissions,
    homeworks: homeworksResponse.homeworks,
  };
}

export function AdminApp() {
  const [booting, setBooting] = useState(() => sessionStorage.getItem(STORAGE_KEY) !== null);
  const [secret, setSecret] = useState<string | null>(null);
  const [keyValue, setKeyValue] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  const [results, setResults] = useState<AdminSubmission[] | null>(null);
  const [homeworks, setHomeworks] = useState<AdminHomeworkRow[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    const stored = sessionStorage.getItem(STORAGE_KEY);
    if (!stored) {
      setBooting(false);
      return;
    }

    let cancelled = false;

    const boot = async () => {
      try {
        await adminInit(stored);
        const data = await loadAdminData(stored);
        if (cancelled) return;
        setResults(data.submissions);
        setHomeworks(data.homeworks);
        setSecret(stored);
      } catch (error) {
        if (cancelled) return;
        if (error instanceof ApiError && error.status === 401) {
          sessionStorage.removeItem(STORAGE_KEY);
          setLoginError(INVALID_KEY_MESSAGE);
        } else {
          setLoginError(messageOf(error));
        }
      } finally {
        if (!cancelled) setBooting(false);
      }
    };

    void boot();

    return () => {
      cancelled = true;
    };
  }, []);

  const expireSession = useCallback(() => {
    sessionStorage.removeItem(STORAGE_KEY);
    setSecret(null);
    setResults(null);
    setHomeworks(null);
    setLoadError(null);
    setLoginError(INVALID_KEY_MESSAGE);
  }, []);

  const loadData = useCallback(
    async (key: string): Promise<LoadResult> => {
      setLoading(true);
      setLoadError(null);
      try {
        const data = await loadAdminData(key);
        setResults(data.submissions);
        setHomeworks(data.homeworks);
        return { ok: true };
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          expireSession();
          return { ok: false, message: INVALID_KEY_MESSAGE };
        }
        const message = messageOf(error);
        setLoadError(message);
        return { ok: false, message };
      } finally {
        setLoading(false);
      }
    },
    [expireSession],
  );

  const handleLogin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const key = keyValue.trim();
    if (!key) {
      setLoginError('Введите ключ администратора.');
      return;
    }

    setSubmitting(true);
    setLoginError(null);

    try {
      await adminInit(key);
      const data = await loadAdminData(key);
      sessionStorage.setItem(STORAGE_KEY, key);
      setResults(data.submissions);
      setHomeworks(data.homeworks);
      setLoadError(null);
      setKeyValue('');
      setSecret(key);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        sessionStorage.removeItem(STORAGE_KEY);
        setLoginError(INVALID_KEY_MESSAGE);
      } else {
        setLoginError(messageOf(error));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogout = () => {
    sessionStorage.removeItem(STORAGE_KEY);
    setSecret(null);
    setResults(null);
    setHomeworks(null);
    setLoadError(null);
    setLoginError(null);
    setKeyValue('');
  };

  const handleRefresh = useCallback(
    () => (secret ? loadData(secret) : Promise.resolve<LoadResult>({ ok: false, message: GENERIC_ERROR })),
    [secret, loadData],
  );

  if (secret) {
    return (
      <Toast.Provider>
        <AdminWorkspace
          secret={secret}
          results={results}
          homeworks={homeworks}
          loading={loading}
          loadError={loadError}
          onRefresh={handleRefresh}
          onLogout={handleLogout}
          onExpire={expireSession}
          onReload={() => {
            void loadData(secret);
          }}
        />
      </Toast.Provider>
    );
  }

  return (
    <>
      <AppHeader wide />
      <main className="wrap page admin-login-page">
        <section className="sheet admin-login page-enter" aria-live="polite">
          <div className="admin-login__intro">
            <h1>Кабинет преподавателя</h1>
            <p className="muted">Ключ задан в настройках сайта.</p>
          </div>

          {booting ? (
            <p className="muted admin-status" role="status">
              Проверяем ключ…
            </p>
          ) : (
            <form className="admin-login__form" onSubmit={handleLogin}>
              <Field.Root className="field">
                <Field.Label>Ключ администратора</Field.Label>
                <Field.Control
                  type="password"
                  autoComplete="current-password"
                  className="input"
                  value={keyValue}
                  onChange={(event) => setKeyValue(event.target.value)}
                  aria-invalid={loginError ? true : undefined}
                  aria-describedby={loginError ? 'admin-key-error' : undefined}
                />
                {loginError ? (
                  <p className="field__error" id="admin-key-error" role="alert">
                    {loginError}
                  </p>
                ) : null}
              </Field.Root>

              <button className="btn btn--block" type="submit" disabled={submitting}>
                Войти
              </button>
            </form>
          )}
        </section>
      </main>
    </>
  );
}

interface AdminWorkspaceProps {
  secret: string;
  results: AdminSubmission[] | null;
  homeworks: AdminHomeworkRow[] | null;
  loading: boolean;
  loadError: string | null;
  onRefresh: () => Promise<LoadResult>;
  onReload: () => void;
  onLogout: () => void;
  onExpire: () => void;
}

function AdminWorkspace({
  secret,
  results,
  homeworks,
  loading,
  loadError,
  onRefresh,
  onReload,
  onLogout,
  onExpire,
}: AdminWorkspaceProps) {
  const toast = Toast.useToastManager();
  const [jsonText, setJsonText] = useState('');
  const [publishError, setPublishError] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);

  const resultsCount = results?.length ?? 0;

  const handleRefresh = async () => {
    const result = await onRefresh();
    if (result.ok) {
      toast.add({ title: 'Данные обновлены', type: 'success', timeout: 4000 });
      return;
    }
    if (result.message !== INVALID_KEY_MESSAGE) {
      toast.add({
        title: 'Не получилось обновить данные',
        description: result.message,
        type: 'error',
        timeout: 6000,
      });
    }
  };

  const handleLoadExample = () => {
    setJsonText(JSON.stringify(EXAMPLE_HOMEWORK, null, 2));
    setPublishError(null);
  };

  const handlePublish = async () => {
    if (publishing) return;
    setPublishError(null);

    let payload: unknown;
    try {
      payload = JSON.parse(jsonText);
    } catch (error) {
      const detail = error instanceof Error ? error.message : '';
      setPublishError(detail ? `JSON содержит ошибку. ${detail}` : 'JSON содержит ошибку.');
      return;
    }

    setPublishing(true);
    try {
      await publishHomework(secret, payload as object);
      toast.add({ title: 'Работа опубликована', type: 'success', timeout: 4000 });
      setJsonText('');
      const refreshed = await onRefresh();
      if (!refreshed.ok && refreshed.message !== INVALID_KEY_MESSAGE) {
        toast.add({
          title: 'Список не обновился',
          description: refreshed.message,
          type: 'error',
          timeout: 6000,
        });
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        onExpire();
        return;
      }
      setPublishError(messageOf(error));
    } finally {
      setPublishing(false);
    }
  };

  return (
    <>
      <AppHeader
        wide
        actions={
          <>
            <a className="btn btn--quiet" href="/">
              На сайт
            </a>
            <button className="btn btn--quiet" type="button" onClick={onLogout}>
              Выйти
            </button>
          </>
        }
      />

      <main className="wrap wrap--wide page page-enter">
        <h1 className="admin-title">Домашние задания</h1>

        <Tabs.Root defaultValue="results" className="admin-tabs">
          <div className="admin-tabbar">
            <Tabs.List className="admin-tablist">
              <Tabs.Tab className="admin-tab" value="results">
                Ответы ({resultsCount})
              </Tabs.Tab>
              <Tabs.Tab className="admin-tab" value="publish">
                Публикация
              </Tabs.Tab>
              <Tabs.Tab className="admin-tab" value="homeworks">
                Задания
              </Tabs.Tab>
              <Tabs.Indicator className="admin-tabindicator" />
            </Tabs.List>

            <button
              className="btn btn--secondary admin-refresh"
              type="button"
              onClick={() => void handleRefresh()}
              disabled={loading}
              aria-label="Обновить"
            >
              <RefreshCw size={16} aria-hidden="true" />
              <span className="admin-refresh__label">Обновить</span>
            </button>
          </div>

          <Tabs.Panel className="admin-panel" value="results">
            {loading && results === null ? (
              <p className="muted admin-status" role="status">
                Загружаем ответы…
              </p>
            ) : loadError && results === null ? (
              <LoadError message={loadError} onRetry={onReload} />
            ) : results && results.length > 0 ? (
              <ul className="admin-results">
                {results.map((submission) => (
                  <SubmissionRow key={submission.id} submission={submission} />
                ))}
              </ul>
            ) : (
              <p className="admin-empty">Ответов пока нет.</p>
            )}
          </Tabs.Panel>

          <Tabs.Panel className="admin-panel" value="publish">
            <div className="admin-publish">
              <Field.Root className="field">
                <Field.Label htmlFor="admin-json">JSON работы</Field.Label>
                <textarea
                  id="admin-json"
                  className="textarea"
                  value={jsonText}
                  onChange={(event) => {
                    setJsonText(event.target.value);
                    if (publishError) setPublishError(null);
                  }}
                  aria-invalid={publishError ? true : undefined}
                  aria-describedby={
                    publishError ? 'admin-json-hint admin-json-error' : 'admin-json-hint'
                  }
                  spellCheck={false}
                />
                <p className="field__hint" id="admin-json-hint">
                  Тип задания: choice или number. От 1 до 100 заданий с уникальными id. Для
                  choice: от 2 до 10 уникальных вариантов. Для number ответ должен быть конечным
                  числом.
                </p>
                {publishError ? (
                  <p className="field__error admin-error" id="admin-json-error" role="alert">
                    {publishError}
                  </p>
                ) : null}
              </Field.Root>

              <div className="admin-publish__actions">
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
                  onClick={() => void handlePublish()}
                  disabled={publishing}
                >
                  Опубликовать
                </button>
              </div>
            </div>
          </Tabs.Panel>

          <Tabs.Panel className="admin-panel" value="homeworks">
            {loading && homeworks === null ? (
              <p className="muted admin-status" role="status">
                Загружаем задания…
              </p>
            ) : loadError && homeworks === null ? (
              <LoadError message={loadError} onRetry={onReload} />
            ) : homeworks && homeworks.length > 0 ? (
              <ul className="admin-homeworks">
                {homeworks.map((homework) => (
                  <li className="admin-homework" key={homework.id}>
                    <span className="admin-homework__title">{homework.title}</span>
                    <span className="admin-homework__meta meta">
                      {questionCountLabel(homework.data.questions.length)},{' '}
                      {formatDate(homework.created_at)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="admin-empty">Заданий пока нет.</p>
            )}
          </Tabs.Panel>
        </Tabs.Root>
      </main>

      <Toast.Portal>
        <Toast.Viewport className="admin-toast-viewport" aria-label="Уведомления">
          <ToastList />
        </Toast.Viewport>
      </Toast.Portal>
    </>
  );
}

function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="notice notice--error admin-load-error" role="alert">
      <p>{message}</p>
      <button className="btn btn--secondary" type="button" onClick={onRetry}>
        Повторить
      </button>
    </div>
  );
}

function SubmissionRow({ submission }: { submission: AdminSubmission }) {
  const questions = submission.data.questions;
  const correct = Object.values(submission.results).filter(Boolean).length;
  const total = questions.length;

  return (
    <li className="admin-result">
      <Collapsible.Root>
        <Collapsible.Trigger className="admin-result__trigger">
          <span className="admin-result__main">
            <span className="admin-result__date meta">
              {formatDateTime(submission.created_at)}
            </span>
            <span className="admin-result__title">{submission.title}</span>
          </span>
          <span className="admin-result__aside">
            <span className="admin-result__score num">
              {correct} из {total}
            </span>
            <ChevronDown className="admin-result__chevron" size={18} aria-hidden="true" />
          </span>
        </Collapsible.Trigger>

        <Collapsible.Panel className="admin-result__panel">
          {questions.map((question, index) => {
            const isCorrect = submission.results[question.id] === true;
            return (
              <div className="admin-question" key={question.id}>
                <span className="admin-question__index num">{index + 1}.</span>
                <div className="admin-question__body">
                  <p className="admin-question__prompt">{question.prompt}</p>
                  <p className="admin-question__given">
                    Ответ: {formatAnswer(submission.answers[question.id])}
                  </p>
                  {isCorrect ? (
                    <p className="admin-question__verdict admin-question__verdict--ok">
                      <Check size={16} aria-hidden="true" />
                      <span>Верно</span>
                    </p>
                  ) : (
                    <p className="admin-question__verdict admin-question__verdict--bad">
                      <X size={16} aria-hidden="true" />
                      <span>Правильный ответ: {formatAnswer(question.answer)}</span>
                    </p>
                  )}
                </div>
              </div>
            );
          })}
        </Collapsible.Panel>
      </Collapsible.Root>
    </li>
  );
}

function ToastList() {
  const { toasts } = Toast.useToastManager();

  return (
    <>
      {toasts.map((toast) => (
        <Toast.Root className="admin-toast" key={toast.id} toast={toast}>
          <Toast.Content className="admin-toast__content">
            <Toast.Title className="admin-toast__title" />
            <Toast.Description className="admin-toast__description" />
          </Toast.Content>
          <Toast.Close className="admin-toast__close" aria-label="Закрыть">
            <X size={16} aria-hidden="true" />
          </Toast.Close>
        </Toast.Root>
      ))}
    </>
  );
}
