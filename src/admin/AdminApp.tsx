import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertDialog } from '@base-ui/react/alert-dialog';
import { Field } from '@base-ui/react/field';
import { Tabs } from '@base-ui/react/tabs';
import { Toast } from '@base-ui/react/toast';
import { RefreshCw, X } from 'lucide-react';
import { AppHeader } from '../components/AppHeader';
import { AppSelect } from '../components/AppSelect';
import {
  ApiError,
  adminInit,
  deleteAllSubmissions,
  fetchAdminHomeworks,
  fetchAdminNotes,
  fetchAdminResults,
} from '../api';
import { flattenQuestions } from '../questions';
import type { AdminHomeworkRow, AdminSubmission, Note } from '../types';
import { ResultsView } from './ResultsView';
import { ProgressView } from './ProgressView';
import { HomeworkEditor } from './HomeworkEditor';
import { HomeworksManager } from './HomeworksManager';
import { NotesManager } from './NotesManager';
import './admin.css';

const STORAGE_KEY = 'admin-key';
const INVALID_KEY_MESSAGE = 'Ключ не подошёл. Введите его ещё раз.';
const GENERIC_ERROR = 'Не получилось выполнить запрос. Попробуйте ещё раз.';

interface LoadData {
  submissions: AdminSubmission[];
  homeworks: AdminHomeworkRow[];
  notes: Note[];
}

type LoadResult = { ok: true } | { ok: false; message: string };
type AdminTab = 'results' | 'progress' | 'publish' | 'homeworks' | 'notes';

function messageOf(error: unknown): string {
  return error instanceof Error && error.message ? error.message : GENERIC_ERROR;
}

async function loadAdminData(key: string): Promise<LoadData> {
  const [resultsResponse, homeworksResponse, notesResponse] = await Promise.all([
    fetchAdminResults(key),
    fetchAdminHomeworks(key),
    fetchAdminNotes(key),
  ]);
  return {
    submissions: resultsResponse.submissions,
    homeworks: homeworksResponse.homeworks,
    notes: notesResponse.notes,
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
  const [notes, setNotes] = useState<Note[] | null>(null);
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
        setNotes(data.notes);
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
    setNotes(null);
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
        setNotes(data.notes);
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
      setNotes(data.notes);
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
    setNotes(null);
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
          notes={notes}
          loading={loading}
          loadError={loadError}
          onRefresh={handleRefresh}
          onLogout={handleLogout}
          onSubmissionDeleted={(id) =>
            setResults((current) => (current ? current.filter((item) => item.id !== id) : current))
          }
          onHomeworkSaved={(saved) => {
            if (!saved) return;
            setHomeworks((current) => {
              const list = current ?? [];
              const exists = list.some((item) => item.id === saved.id);
              return exists
                ? list.map((item) => (item.id === saved.id ? saved : item))
                : [saved, ...list];
            });
          }}
          onHomeworkDeleted={(id) =>
            setHomeworks((current) =>
              current ? current.filter((item) => item.id !== id) : current,
            )
          }
          onNoteSaved={(saved) =>
            setNotes((current) => {
              const list = current ?? [];
              const rest = list.filter((item) => item.id !== saved.id);
              return [saved, ...rest];
            })
          }
          onNoteDeleted={(id) =>
            setNotes((current) => (current ? current.filter((item) => item.id !== id) : current))
          }
          onReload={() => {
            void loadData(secret);
          }}
        />
      </Toast.Provider>
    );
  }

  return (
    <>
      <a className="skip-link" href="#main-content">
        Перейти к содержимому
      </a>
      <AppHeader
        wide
        actions={
          <a className="btn btn--quiet" href="/">
            На сайт
          </a>
        }
      />
      <main id="main-content" className="wrap page admin-login-page">
        <section className="sheet admin-login page-enter" aria-live="polite">
          <div className="admin-login__intro">
            <h1>Панель администратора</h1>
            <p className="muted">Ключ задан в настройках сайта.</p>
          </div>

          {booting ? (
            <p className="muted admin-status" role="status">
              Проверяем ключ…
            </p>
          ) : (
            <form className="admin-login__form" onSubmit={handleLogin}>
              <Field.Root className="field">
                <Field.Label className="field__label">Ключ администратора</Field.Label>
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
  notes: Note[] | null;
  loading: boolean;
  loadError: string | null;
  onRefresh: () => Promise<LoadResult>;
  onReload: () => void;
  onLogout: () => void;
  onSubmissionDeleted: (id: string) => void;
  onHomeworkSaved: (homework?: AdminHomeworkRow) => void;
  onHomeworkDeleted: (id: string) => void;
  onNoteSaved: (note: Note) => void;
  onNoteDeleted: (id: string) => void;
}

function AdminWorkspace({
  secret,
  results,
  homeworks,
  notes,
  loading,
  loadError,
  onRefresh,
  onReload,
  onLogout,
  onSubmissionDeleted,
  onHomeworkSaved,
  onHomeworkDeleted,
  onNoteSaved,
  onNoteDeleted,
}: AdminWorkspaceProps) {
  const toast = Toast.useToastManager();

  const resultsCount = results?.length ?? 0;
  const homeworksCount = homeworks?.length ?? 0;
  const notesCount = notes?.length ?? 0;
  const [activeTab, setActiveTab] = useState<AdminTab>('results');
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [clearing, setClearing] = useState(false);

  const handleConfirmClearAll = async () => {
    if (clearing) return;
    setClearing(true);
    try {
      await deleteAllSubmissions(secret);
      setConfirmClearOpen(false);
      toast.add({ title: 'Все ответы удалены', type: 'success', timeout: 4000 });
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
      toast.add({
        title: 'Не получилось удалить ответы',
        description: messageOf(error),
        type: 'error',
        timeout: 6000,
      });
    } finally {
      setClearing(false);
    }
  };

  const topics = Array.from(
    new Set([
      ...(homeworks ?? []).flatMap((homework) =>
        flattenQuestions(homework.data.questions)
          .map((question) => question.topic?.trim())
          .filter((topic): topic is string => Boolean(topic)),
      ),
      ...(notes ?? [])
        .map((note) => note.topic.trim())
        .filter((topic): topic is string => Boolean(topic)),
    ]),
  ).sort((a, b) => a.localeCompare(b, 'ru'));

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

  const handlePublished = async () => {
    const refreshed = await onRefresh();
    if (!refreshed.ok && refreshed.message !== INVALID_KEY_MESSAGE) {
      toast.add({
        title: 'Список не обновился',
        description: refreshed.message,
        type: 'error',
        timeout: 6000,
      });
    }
  };

  return (
    <>
      <a className="skip-link" href="#main-content">
        Перейти к содержимому
      </a>
      <AppHeader
        wide
        actions={
          <>
            <a className="btn btn--quiet admin-header-teacher" href="/teacher">
              <span className="admin-header-teacher__full">Кабинет преподавателя</span>
              <span className="admin-header-teacher__short">Кабинет</span>
            </a>
            <a className="btn btn--quiet admin-header-home" href="/">
              На сайт
            </a>
            <button className="btn btn--quiet" type="button" onClick={onLogout}>
              Выйти
            </button>
          </>
        }
      />

      <main id="main-content" className="wrap wrap--wide page page-enter">
        <h1 className="admin-title">Панель администратора</h1>

        <Tabs.Root
          value={activeTab}
          onValueChange={(value) => setActiveTab(value as AdminTab)}
          className="admin-tabs"
        >
          <div className="admin-tabbar">
            <AppSelect
              className="admin-mobile-nav"
              ariaLabel="Раздел панели администратора"
              value={activeTab}
              onValueChange={(nextValue) => setActiveTab(nextValue as AdminTab)}
              options={[
                { value: 'results', label: `Ответы (${resultsCount})` },
                { value: 'progress', label: 'Прогресс' },
                { value: 'publish', label: 'Публикация' },
                { value: 'homeworks', label: `Задания (${homeworksCount})` },
                { value: 'notes', label: `Уроки (${notesCount})` },
              ]}
            />

            <Tabs.List className="admin-tablist">
              <Tabs.Tab className="admin-tab" value="results">
                Ответы ({resultsCount})
              </Tabs.Tab>
              <Tabs.Tab className="admin-tab" value="progress">
                Прогресс
              </Tabs.Tab>
              <Tabs.Tab className="admin-tab" value="publish">
                Публикация
              </Tabs.Tab>
              <Tabs.Tab className="admin-tab" value="homeworks">
                Задания ({homeworksCount})
              </Tabs.Tab>
              <Tabs.Tab className="admin-tab" value="notes">
                Уроки ({notesCount})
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
            ) : results ? (
              <>
                {results.length > 0 ? (
                  <div className="admin-clear">
                    <button
                      className="btn btn--quiet admin-clear__button"
                      type="button"
                      onClick={() => setConfirmClearOpen(true)}
                      disabled={clearing}
                    >
                      {clearing ? 'Удаляем…' : 'Удалить все ответы'}
                    </button>
                  </div>
                ) : null}
                <ResultsView
                  submissions={results}
                  secret={secret}
                  onDeleted={onSubmissionDeleted}
                />
              </>
            ) : null}
          </Tabs.Panel>

          <Tabs.Panel className="admin-panel" value="progress">
            {loading && results === null ? (
              <p className="muted admin-status" role="status">
                Считаем темы…
              </p>
            ) : loadError && results === null ? (
              <LoadError message={loadError} onRetry={onReload} />
            ) : results ? (
              <ProgressView submissions={results} />
            ) : null}
          </Tabs.Panel>

          <Tabs.Panel className="admin-panel" value="publish">
            <HomeworkEditor secret={secret} topics={topics} onPublished={handlePublished} />
          </Tabs.Panel>

          <Tabs.Panel className="admin-panel" value="homeworks">
            {loading && homeworks === null ? (
              <p className="muted admin-status" role="status">
                Загружаем задания…
              </p>
            ) : loadError && homeworks === null ? (
              <LoadError message={loadError} onRetry={onReload} />
            ) : homeworks ? (
              <HomeworksManager
                secret={secret}
                apiMode="admin"
                homeworks={homeworks}
                topics={topics}
                onHomeworkSaved={(saved) => {
                  onHomeworkSaved(saved);
                  void handlePublished();
                }}
                onHomeworkDeleted={(id) => {
                  onHomeworkDeleted(id);
                  void handlePublished();
                }}
              />
            ) : null}
          </Tabs.Panel>

          <Tabs.Panel className="admin-panel" value="notes">
            {loading && notes === null ? (
              <p className="muted admin-status" role="status">
                Загружаем уроки…
              </p>
            ) : loadError && notes === null ? (
              <LoadError message={loadError} onRetry={onReload} />
            ) : notes ? (
              <NotesManager
                secret={secret}
                notes={notes}
                topics={topics}
                onNoteSaved={onNoteSaved}
                onNoteDeleted={onNoteDeleted}
              />
            ) : null}
          </Tabs.Panel>
        </Tabs.Root>
      </main>

      <AlertDialog.Root
        open={confirmClearOpen}
        onOpenChange={(open) => {
          if (!clearing) setConfirmClearOpen(open);
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Backdrop className="results-dialog-backdrop" />
          <AlertDialog.Popup className="results-dialog-popup">
            <AlertDialog.Title className="results-dialog-title">
              Удалить все ответы?
            </AlertDialog.Title>
            <AlertDialog.Description className="results-dialog-text">
              Все отправленные ответы будут удалены без возможности восстановления.
            </AlertDialog.Description>
            <div className="results-dialog-actions">
              <AlertDialog.Close className="btn btn--secondary" disabled={clearing}>
                Отмена
              </AlertDialog.Close>
              <button
                type="button"
                className="btn results-dialog-confirm"
                disabled={clearing}
                onClick={() => void handleConfirmClearAll()}
              >
                {clearing ? 'Удаляем…' : 'Удалить все'}
              </button>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Portal>
      </AlertDialog.Root>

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
