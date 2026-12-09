import { useEffect, useId, useMemo, useState } from 'react';
import { AlertDialog } from '@base-ui/react/alert-dialog';
import { Toast } from '@base-ui/react/toast';
import { ClipboardList, ExternalLink, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { AppSelect } from '../components/AppSelect';
import { ApiError, deleteHomework } from '../api';
import type { ContentApiMode } from '../api';
import { TOPIC_FALLBACK, formatDate, plural, questionCountLabel } from '../format';
import { MathText } from '../math/MathText';
import {
  HOMEWORK_FORMAT_LABELS,
  countGradableQuestions,
  flattenQuestions,
  resolveHomeworkFormat,
} from '../questions';
import type { HomeworkFormat } from '../questions';
import type { AdminHomeworkRow } from '../types';
import { HomeworkEditor } from './HomeworkEditor';
import './admin-dialog.css';
import './homeworks-admin.css';

const ALL_TOPICS = '__all__';
const MAX_VISIBLE_TOPICS = 3;

export interface HomeworksManagerProps {
  secret: string;
  apiMode?: ContentApiMode;
  homeworks: AdminHomeworkRow[];
  topics: string[];
  canManageHomework?: (hw: AdminHomeworkRow) => boolean;
  onHomeworkSaved: (hw?: AdminHomeworkRow) => void;
  onHomeworkDeleted: (id: string) => void;
}

function extractHomeworkTopics(hw: AdminHomeworkRow): string[] {
  const seen = new Set<string>();
  const flat = flattenQuestions(hw.data.questions);
  for (const question of flat) {
    const topic = question.topic?.trim();
    if (topic) seen.add(topic);
  }
  return Array.from(seen).sort((a, b) => a.localeCompare(b, 'ru'));
}

function homeworkFormatOf(hw: AdminHomeworkRow): HomeworkFormat {
  return resolveHomeworkFormat({
    gradingMode: hw.grading_mode ?? hw.data.gradingMode,
    allowAttachments: hw.allow_attachments ?? hw.data.allowAttachments,
    questions: hw.data.questions,
  });
}

function deleteWarningText(hw: AdminHomeworkRow): string {
  const submissions = hw.submission_count ?? 0;
  const assignments = hw.assignment_count ?? 0;
  const base = `Работа «${hw.title}» будет удалена без возможности восстановления.`;
  if (submissions > 0 && assignments > 0) {
    return `${base} Связанные ответы (${submissions}), назначения (${assignments}) и прикреплённые файлы также будут удалены безвозвратно.`;
  }
  if (submissions > 0) {
    return `${base} Связанные ответы (${submissions}) и прикреплённые файлы также будут удалены безвозвратно.`;
  }
  if (assignments > 0) {
    return `${base} Связанные назначения (${assignments}) и прикреплённые файлы также будут удалены безвозвратно.`;
  }
  return base;
}

export function HomeworksManager({
  secret,
  apiMode = 'admin',
  homeworks,
  topics,
  canManageHomework = () => true,
  onHomeworkSaved,
  onHomeworkDeleted,
}: HomeworksManagerProps) {
  const toast = Toast.useToastManager();
  const searchId = useId();

  const [editing, setEditing] = useState<'new' | AdminHomeworkRow | null>(null);
  const [pendingDelete, setPendingDelete] = useState<AdminHomeworkRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTopic, setSelectedTopic] = useState<string>(ALL_TOPICS);
  const [selectedFormat, setSelectedFormat] = useState<'all' | HomeworkFormat>('all');

  const topicsByHwId = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const hw of homeworks) {
      map.set(hw.id, extractHomeworkTopics(hw));
    }
    return map;
  }, [homeworks]);

  const topicStats = useMemo(() => {
    const counts = new Map<string, number>();
    for (const hw of homeworks) {
      const hwTopics = topicsByHwId.get(hw.id) ?? [];
      const buckets = hwTopics.length > 0 ? hwTopics : [TOPIC_FALLBACK];
      for (const topic of buckets) {
        counts.set(topic, (counts.get(topic) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .map(([topic, count]) => ({ topic, count }))
      .sort((a, b) => {
        if (a.topic === TOPIC_FALLBACK) return 1;
        if (b.topic === TOPIC_FALLBACK) return -1;
        return a.topic.localeCompare(b.topic, 'ru');
      });
  }, [homeworks, topicsByHwId]);

  useEffect(() => {
    if (
      selectedTopic !== ALL_TOPICS &&
      !topicStats.some((item) => item.topic === selectedTopic)
    ) {
      setSelectedTopic(ALL_TOPICS);
    }
  }, [selectedTopic, topicStats]);

  const normalizedQuery = searchQuery.trim().toLocaleLowerCase('ru');
  const isFiltered =
    selectedTopic !== ALL_TOPICS || selectedFormat !== 'all' || normalizedQuery.length > 0;

  const formatCounts = useMemo(() => {
    let test = 0;
    let solution = 0;
    for (const hw of homeworks) {
      if (homeworkFormatOf(hw) === 'test') test += 1;
      else solution += 1;
    }
    return { test, solution };
  }, [homeworks]);

  const visibleHomeworks = useMemo(() => {
    return homeworks.filter((hw) => {
      if (selectedFormat !== 'all' && homeworkFormatOf(hw) !== selectedFormat) {
        return false;
      }
      const hwTopics = topicsByHwId.get(hw.id) ?? [];
      if (selectedTopic !== ALL_TOPICS) {
        const matchesTopic =
          selectedTopic === TOPIC_FALLBACK
            ? hwTopics.length === 0
            : hwTopics.includes(selectedTopic);
        if (!matchesTopic) return false;
      }

      if (normalizedQuery) {
        const haystack = [hw.title, hw.data.description ?? '', ...hwTopics]
          .join(' ')
          .toLocaleLowerCase('ru');
        if (!haystack.includes(normalizedQuery)) return false;
      }

      return true;
    });
  }, [homeworks, topicsByHwId, selectedTopic, selectedFormat, normalizedQuery]);

  const handleConfirmDelete = async () => {
    if (!pendingDelete || deleting) return;
    setDeleting(true);
    try {
      await deleteHomework(secret, pendingDelete.id, apiMode);
      onHomeworkDeleted(pendingDelete.id);
      toast.add({ title: 'Работа удалена', type: 'success', timeout: 4000 });
      setPendingDelete(null);
    } catch (error) {
      toast.add({
        title: 'Не получилось удалить работу',
        description: error instanceof ApiError ? error.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 6000,
      });
    } finally {
      setDeleting(false);
    }
  };

  if (editing !== null) {
    return (
      <HomeworkEditor
        key={editing === 'new' ? 'new' : editing.id}
        secret={secret}
        apiMode={apiMode}
        initialHomework={editing === 'new' ? null : editing}
        topics={topics}
        onCancel={() => setEditing(null)}
        onSaved={(saved) => {
          onHomeworkSaved(saved);
          setEditing(null);
        }}
      />
    );
  }

  return (
    <div className="admin-hw">
      <div className="admin-hw__toolbar">
        <p className="meta num" role="status" aria-live="polite">
          {homeworks.length === 0
            ? 'Работ пока нет'
            : isFiltered
              ? `Показано: ${visibleHomeworks.length} из ${homeworks.length}`
              : `Работ: ${homeworks.length}`}
        </p>

        <div className="admin-hw__toolbar-controls">
          {homeworks.length > 0 ? (
            <div className="admin-hw__search">
              <label className="sr-only" htmlFor={searchId}>
                Поиск работ
              </label>
              <Search size={16} className="admin-hw__search-icon" aria-hidden="true" />
              <input
                id={searchId}
                type="search"
                className="input admin-hw__search-input"
                placeholder="Поиск по названию или теме"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
              />
            </div>
          ) : null}

          <button
            type="button"
            className="btn admin-hw__create"
            onClick={() => setEditing('new')}
          >
            <Plus size={18} aria-hidden="true" />
            Новая работа
          </button>
        </div>
      </div>

      {homeworks.length > 0 ? (
        <div className="admin-hw__format-filters" role="group" aria-label="Фильтр по формату">
          <button
            type="button"
            className={`admin-hw__pill${selectedFormat === 'all' ? ' admin-hw__pill--active' : ''}`}
            aria-pressed={selectedFormat === 'all'}
            onClick={() => setSelectedFormat('all')}
          >
            <span>Все форматы</span>
            <span className="admin-hw__pill-count num">{homeworks.length}</span>
          </button>
          <button
            type="button"
            className={`admin-hw__pill${selectedFormat === 'test' ? ' admin-hw__pill--active' : ''}`}
            aria-pressed={selectedFormat === 'test'}
            onClick={() => setSelectedFormat('test')}
          >
            <span>Тесты</span>
            <span className="admin-hw__pill-count num">{formatCounts.test}</span>
          </button>
          <button
            type="button"
            className={`admin-hw__pill${selectedFormat === 'solution' ? ' admin-hw__pill--active' : ''}`}
            aria-pressed={selectedFormat === 'solution'}
            onClick={() => setSelectedFormat('solution')}
          >
            <span>С решением</span>
            <span className="admin-hw__pill-count num">{formatCounts.solution}</span>
          </button>
        </div>
      ) : null}

      {topicStats.length > 1 ? (
        <>
          <AppSelect
            className="admin-hw__topic-select"
            ariaLabel="Фильтр по теме"
            value={selectedTopic}
            onValueChange={setSelectedTopic}
            options={[
              { value: ALL_TOPICS, label: `Все темы (${homeworks.length})` },
              ...topicStats.map(({ topic, count }) => ({
                value: topic,
                label: `${topic} (${count})`,
              })),
            ]}
          />

          <div className="admin-hw__topics" role="group" aria-label="Фильтр по темам">
            <button
              type="button"
              className={`admin-hw__pill${selectedTopic === ALL_TOPICS ? ' admin-hw__pill--active' : ''}`}
              aria-pressed={selectedTopic === ALL_TOPICS}
              onClick={() => setSelectedTopic(ALL_TOPICS)}
            >
              <span>Все темы</span>
              <span className="admin-hw__pill-count num">{homeworks.length}</span>
            </button>
            {topicStats.map(({ topic, count }) => (
              <button
                key={topic}
                type="button"
                className={`admin-hw__pill${selectedTopic === topic ? ' admin-hw__pill--active' : ''}`}
                aria-pressed={selectedTopic === topic}
                onClick={() => setSelectedTopic(topic)}
              >
                <span>{topic}</span>
                <span className="admin-hw__pill-count num">{count}</span>
              </button>
            ))}
          </div>
        </>
      ) : null}

      {homeworks.length === 0 ? (
        <div className="sheet admin-hw__empty">
          <p className="admin-hw__empty-title">Работ пока нет</p>
          <p className="meta">
            Создайте первую домашнюю работу с автопроверкой или развёрнутыми ответами.
          </p>
          <button
            type="button"
            className="btn btn--secondary"
            onClick={() => setEditing('new')}
          >
            Создать работу
          </button>
        </div>
      ) : visibleHomeworks.length === 0 ? (
        <div className="sheet admin-hw__empty">
          <p className="admin-hw__empty-title">Ничего не нашлось</p>
          <p className="meta">
            Попробуйте изменить запрос или сбросить фильтр по теме.
          </p>
          <button
            type="button"
            className="btn btn--secondary"
            onClick={() => {
              setSearchQuery('');
              setSelectedTopic(ALL_TOPICS);
              setSelectedFormat('all');
            }}
          >
            Сбросить фильтры
          </button>
        </div>
      ) : (
        <div className="sheet admin-hw__sheet">
          <ul className="admin-hw__list">
            {visibleHomeworks.map((hw) => {
              const hwTopics = topicsByHwId.get(hw.id) ?? [];
              const shownTopics = hwTopics.slice(0, MAX_VISIBLE_TOPICS);
              const extraTopics = Math.max(0, hwTopics.length - MAX_VISIBLE_TOPICS);
              const format = homeworkFormatOf(hw);
              const formatLabel = HOMEWORK_FORMAT_LABELS[format];
              const gradableCount = countGradableQuestions(hw.data.questions);
              const submissionCount = hw.submission_count ?? 0;
              const assignmentCount = hw.assignment_count ?? 0;
              const date = formatDate(hw.created_at);
              const canManage = canManageHomework(hw);

              const metaParts = [
                questionCountLabel(gradableCount),
                submissionCount > 0
                  ? `${submissionCount} ${plural(submissionCount, ['ответ', 'ответа', 'ответов'])}`
                  : '',
                assignmentCount > 0
                  ? `${assignmentCount} ${plural(assignmentCount, ['назначение', 'назначения', 'назначений'])}`
                  : '',
                date,
              ].filter(Boolean);

              return (
                <li className="admin-hw__row" key={hw.id}>
                  <span className="admin-hw__icon" aria-hidden="true">
                    <ClipboardList size={18} />
                  </span>

                  <div className="admin-hw__main">
                    <p className="admin-hw__title">{hw.title}</p>

                    <div className="admin-hw__head">
                      <span
                        className={`admin-hw__badge${format === 'test' ? ' admin-hw__badge--test' : ''}`}
                      >
                        {formatLabel}
                      </span>
                      {shownTopics.map((topic) => (
                        <span className="topic-tag" key={topic}>
                          {topic}
                        </span>
                      ))}
                      {extraTopics > 0 ? (
                        <span className="admin-hw__badge num">+{extraTopics}</span>
                      ) : null}
                    </div>

                    {hw.data.description?.trim() ? (
                      <p className="admin-hw__description">
                        <MathText text={hw.data.description} />
                      </p>
                    ) : null}

                    {metaParts.length > 0 ? (
                      <p className="meta num admin-hw__meta">{metaParts.join(', ')}</p>
                    ) : null}
                  </div>

                  <div className="admin-hw__actions">
                    <a
                      className="btn btn--quiet admin-hw__action"
                      href={`/homework/${encodeURIComponent(hw.id)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Открыть работу «${hw.title}» на сайте`}
                    >
                      <ExternalLink size={16} aria-hidden="true" />
                      <span>Открыть</span>
                    </a>

                    {canManage ? (
                      <>
                        <button
                          type="button"
                          className="btn btn--secondary admin-hw__action"
                          onClick={() => setEditing(hw)}
                        >
                          <Pencil size={16} aria-hidden="true" />
                          <span>Изменить</span>
                        </button>
                        <button
                          type="button"
                          className="admin-hw__delete"
                          onClick={() => setPendingDelete(hw)}
                          aria-label={`Удалить работу «${hw.title}»`}
                        >
                          <Trash2 size={17} aria-hidden="true" />
                        </button>
                      </>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <AlertDialog.Root
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setPendingDelete(null);
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Backdrop className="results-dialog-backdrop" />
          <AlertDialog.Popup className="results-dialog-popup">
            <AlertDialog.Title className="results-dialog-title">
              Удалить работу?
            </AlertDialog.Title>
            <AlertDialog.Description className="results-dialog-text">
              {pendingDelete ? deleteWarningText(pendingDelete) : ''}
            </AlertDialog.Description>
            <div className="results-dialog-actions">
              <AlertDialog.Close className="btn btn--secondary" disabled={deleting}>
                Отмена
              </AlertDialog.Close>
              <button
                type="button"
                className="btn results-dialog-confirm"
                disabled={deleting}
                onClick={() => void handleConfirmDelete()}
              >
                {deleting ? 'Удаляем…' : 'Удалить'}
              </button>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </div>
  );
}
