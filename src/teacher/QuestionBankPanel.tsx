import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { BookMarked, Check, ListPlus, Pencil, Search, Trash2, X } from 'lucide-react';
import { ApiError } from '../api';
import { AppSelect } from '../components/AppSelect';
import { showToast } from '../components/AppToaster';
import { formatAnswer, plural } from '../format';
import { formatIntervalLatex, parseIntervalSet } from '../math/interval';
import { MathMarkdown } from '../math/MathMarkdown';
import { MathFormula, MathText } from '../math/MathText';
import { QuestionSolutionBlock, QuestionVisualBlock } from '../math/QuestionVisualBlock';
import { defaultSubNumber } from '../questions';
import {
  BANK_GRADES,
  DIFFICULTY_LABELS,
  QUESTION_TYPE_LABELS,
  QuestionBankForm,
  bankFormFromItem,
  buildBankQuestionPayload,
  emptyBankForm,
} from './QuestionBankForm';
import type { BankFormState } from './QuestionBankForm';
import { createBankQuestion, updateBankQuestion } from './teacherApi';
import type { TextbookItem } from '../types';
import { formatMathAnswerForDisplay } from './teacherFormat';
import {
  formatBankTextbookAttribution,
  formatTextbookSelectLabel,
  indexTextbooksById,
} from './textbookFormat';
import type { QuestionBankItem, TeacherQuestion } from './teacherTypes';

export interface BankPanelFilters {
  q: string;
  topic: string;
  grade: string;
  subject: string;
  textbookId: string;
  difficulty: string;
  tag: string;
  verifiedOnly: boolean;
}

export interface QuestionBankPanelProps {
  uid: string;
  items: QuestionBankItem[];
  total: number;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  filters: BankPanelFilters;
  onFiltersChange: (updater: (prev: BankPanelFilters) => BankPanelFilters) => void;
  knownTopics: string[];
  knownSubjects: string[];
  textbooks?: TextbookItem[];
  showForm: boolean;
  bankForm: BankFormState;
  bankFormError: string | null;
  onBankFormChange: (updater: (prev: BankFormState) => BankFormState) => void;
  onBankFormError: (err: string | null) => void;
  onShowFormChange: (open: boolean) => void;
  onReload: () => Promise<void>;
  onLoadMore: () => void;
  onItemCreated: (item: QuestionBankItem) => void;
  onItemUpdated: (item: QuestionBankItem) => void;
  onRequestDeleteItem: (item: QuestionBankItem) => void;
  selectedIds: string[];
  onToggleSelectItem: (item: QuestionBankItem) => void;
  onClearSelection: () => void;
  onOpenHomeworkBuilder: () => void;
}

function questionPoints(q: TeacherQuestion): number {
  if (q.type === 'group' && Array.isArray(q.subquestions)) {
    return q.subquestions.reduce((sum, sub) => sum + (sub.maxPoints ?? (sub.type === 'open' ? 2 : 1)), 0);
  }
  return q.maxPoints ?? (q.type === 'open' ? 2 : 1);
}

function hasAnswerDisplay(q: TeacherQuestion): boolean {
  if (q.type === 'group' || q.answer === undefined || q.answer === null) return false;
  if (typeof q.answer === 'string') return q.answer.trim().length > 0;
  if (Array.isArray(q.answer)) return q.answer.length > 0;
  if (typeof q.answer === 'object') return Object.keys(q.answer).length > 0;
  return true;
}

export function QuestionBankPanel({
  uid,
  items,
  total,
  loading,
  loadingMore,
  error,
  filters,
  onFiltersChange,
  knownTopics,
  knownSubjects,
  textbooks = [],
  showForm,
  bankForm,
  bankFormError,
  onBankFormChange,
  onBankFormError,
  onShowFormChange,
  onReload,
  onLoadMore,
  onItemCreated,
  onItemUpdated,
  onRequestDeleteItem,
  selectedIds,
  onToggleSelectItem,
  onClearSelection,
  onOpenHomeworkBuilder,
}: QuestionBankPanelProps) {
  const [savingBankItem, setSavingBankItem] = useState(false);

  const selectedOrderMap = useMemo(() => {
    const map = new Map<string, number>();
    selectedIds.forEach((id, index) => {
      map.set(id, index + 1);
    });
    return map;
  }, [selectedIds]);

  const textbooksById = useMemo(() => indexTextbooksById(textbooks), [textbooks]);

  const textbookFilterOptions = useMemo(() => {
    const options = [
      { value: '', label: 'Все учебники' },
      ...textbooks.map((tb) => ({
        value: tb.id,
        label: formatTextbookSelectLabel(tb),
      })),
    ];
    if (filters.textbookId && !textbooksById.has(filters.textbookId)) {
      options.push({ value: filters.textbookId, label: filters.textbookId });
    }
    return options;
  }, [textbooks, textbooksById, filters.textbookId]);

  const hasActiveFilters = Boolean(
    filters.q.trim() ||
      filters.topic ||
      filters.grade ||
      filters.subject ||
      filters.textbookId ||
      filters.difficulty ||
      filters.tag.trim() ||
      filters.verifiedOnly,
  );

  const handleSaveBankItem = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (savingBankItem) return;
    onBankFormError(null);

    const built = buildBankQuestionPayload(bankForm);
    if (!built.ok) {
      onBankFormError(built.error);
      return;
    }

    setSavingBankItem(true);
    try {
      if (bankForm.editingId) {
        const updated = await updateBankQuestion(bankForm.editingId, built.payload);
        onItemUpdated(updated);
        showToast({ title: 'Задание обновлено', type: 'success', timeout: 3000 });
      } else {
        const created = await createBankQuestion(built.payload);
        onItemCreated(created);
        showToast({ title: 'Задание добавлено в банк', type: 'success', timeout: 3000 });
      }
      onBankFormChange(() => emptyBankForm());
      onShowFormChange(false);
    } catch (err) {
      onBankFormError(err instanceof ApiError ? err.message : 'Не получилось сохранить задание.');
    } finally {
      setSavingBankItem(false);
    }
  };

  return (
    <div className="bank-layout">
      {showForm ? (
        <QuestionBankForm
          uid={uid}
          form={bankForm}
          textbooks={textbooks}
          error={bankFormError}
          saving={savingBankItem}
          onChange={onBankFormChange}
          onClose={() => {
            onShowFormChange(false);
            onBankFormChange(() => emptyBankForm());
            onBankFormError(null);
          }}
          onSubmit={handleSaveBankItem}
        />
      ) : null}

      <div className="bank-filter-bar">
        <div className="queue-controls">
          <div className="teacher-search-wrap">
            <Search size={16} className="teacher-search-icon" aria-hidden="true" />
            <label className="sr-only" htmlFor={`${uid}-bank-search`}>
              Поиск в банке заданий
            </label>
            <input
              id={`${uid}-bank-search`}
              className="input teacher-search-input"
              type="search"
              autoComplete="off"
              value={filters.q}
              placeholder="Поиск по условию, теме или тегу…"
              onChange={(event) =>
                onFiltersChange((prev) => ({ ...prev, q: event.target.value }))
              }
            />
          </div>

          <div className="queue-filters">
            <label className="sr-only" htmlFor={`${uid}-bank-filter-grade`}>
              Фильтр по классу
            </label>
            <AppSelect
              id={`${uid}-bank-filter-grade`}
              className="teacher-select bank-select--compact"
              value={filters.grade}
              onValueChange={(nextValue) =>
                onFiltersChange((prev) => ({ ...prev, grade: nextValue }))
              }
              options={[
                { value: '', label: 'Все классы' },
                ...BANK_GRADES.map((g) => ({
                  value: String(g),
                  label: `${g} класс`,
                })),
              ]}
            />

            <label className="sr-only" htmlFor={`${uid}-bank-filter-subject`}>
              Фильтр по предмету
            </label>
            <AppSelect
              id={`${uid}-bank-filter-subject`}
              className="teacher-select"
              value={filters.subject}
              onValueChange={(nextValue) =>
                onFiltersChange((prev) => ({ ...prev, subject: nextValue }))
              }
              options={[
                { value: '', label: 'Все предметы' },
                ...knownSubjects.map((subj) => ({
                  value: subj,
                  label: subj,
                })),
              ]}
            />

            <label className="sr-only" htmlFor={`${uid}-bank-filter-topic`}>
              Фильтр по теме
            </label>
            <AppSelect
              id={`${uid}-bank-filter-topic`}
              className="teacher-select"
              value={filters.topic}
              onValueChange={(nextValue) =>
                onFiltersChange((prev) => ({ ...prev, topic: nextValue }))
              }
              options={[
                { value: '', label: 'Все темы' },
                ...knownTopics.map((t) => ({
                  value: t,
                  label: t,
                })),
              ]}
            />

            <label className="sr-only" htmlFor={`${uid}-bank-filter-diff`}>
              Фильтр по сложности
            </label>
            <AppSelect
              id={`${uid}-bank-filter-diff`}
              className="teacher-select"
              value={filters.difficulty}
              onValueChange={(nextValue) =>
                onFiltersChange((prev) => ({ ...prev, difficulty: nextValue }))
              }
              options={[
                { value: '', label: 'Любая сложность' },
                ...[1, 2, 3, 4, 5].map((lvl) => ({
                  value: String(lvl),
                  label: DIFFICULTY_LABELS[lvl],
                })),
              ]}
            />
          </div>
        </div>

        <div className="bank-filter-secondary">
          {textbookFilterOptions.length > 1 ? (
            <div className="bank-textbook-filter-wrap">
              <label className="sr-only" htmlFor={`${uid}-bank-filter-textbook`}>
                Фильтр по учебнику
              </label>
              <AppSelect
                id={`${uid}-bank-filter-textbook`}
                className="teacher-select bank-select--textbook"
                value={filters.textbookId}
                onValueChange={(nextValue) =>
                  onFiltersChange((prev) => ({ ...prev, textbookId: nextValue }))
                }
                options={textbookFilterOptions}
              />
            </div>
          ) : null}

          <div className="bank-tag-input-wrap">
            <label className="sr-only" htmlFor={`${uid}-bank-filter-tag`}>
              Фильтр по тегу
            </label>
            <input
              id={`${uid}-bank-filter-tag`}
              className="input teacher-input-compact"
              type="text"
              autoComplete="off"
              value={filters.tag}
              placeholder="Тег (ОГЭ, ЕГЭ…)"
              onChange={(event) =>
                onFiltersChange((prev) => ({ ...prev, tag: event.target.value }))
              }
            />
          </div>

          <label className="teacher-checkbox bank-verified-toggle">
            <input
              type="checkbox"
              checked={filters.verifiedOnly}
              onChange={(event) =>
                onFiltersChange((prev) => ({ ...prev, verifiedOnly: event.target.checked }))
              }
            />
            <span>Только проверенные</span>
          </label>

          {hasActiveFilters ? (
            <button
              type="button"
              className="btn btn--quiet teacher-btn-sm"
              onClick={() =>
                onFiltersChange(() => ({
                  q: '',
                  topic: '',
                  grade: '',
                  subject: '',
                  textbookId: '',
                  difficulty: '',
                  tag: '',
                  verifiedOnly: false,
                }))
              }
            >
              <X size={15} aria-hidden="true" />
              <span>Сбросить фильтры</span>
            </button>
          ) : null}

          {!loading && total > 0 ? (
            <span className="bank-filter-count meta num">
              Показано {items.length} из {total}
            </span>
          ) : null}
        </div>
      </div>

      {selectedIds.length > 0 ? (
        <div className="sheet bank-selection-bar" role="region" aria-label="Выбранные задачи">
          <span className="bank-selection-bar__count num">
            Выбрано задач: <strong>{selectedIds.length}</strong>
          </span>
          <div className="bank-selection-bar__actions">
            <button type="button" className="btn teacher-btn-sm" onClick={onOpenHomeworkBuilder}>
              <ListPlus size={16} aria-hidden="true" />
              <span>Собрать домашку</span>
            </button>
            <button
              type="button"
              className="btn btn--quiet teacher-btn-sm"
              onClick={onClearSelection}
            >
              Сбросить
            </button>
          </div>
        </div>
      ) : null}

      {loading && items.length === 0 ? (
        <p className="muted teacher-status-note" role="status">
          Загружаем банк заданий…
        </p>
      ) : error && items.length === 0 ? (
        <div className="notice notice--error teacher-error-box" role="alert">
          <p>{error}</p>
          <button type="button" className="btn btn--secondary" onClick={() => void onReload()}>
            Повторить
          </button>
        </div>
      ) : items.length === 0 ? (
        <div className="sheet teacher-empty-card">
          <p className="teacher-empty-card__title">
            {hasActiveFilters ? 'Подходящих заданий не найдено' : 'Банк заданий пока пуст'}
          </p>
          <p className="meta">
            {hasActiveFilters
              ? 'Попробуйте изменить или сбросить фильтры поиска.'
              : 'Добавляйте типовые задачи с формулами KaTeX, чертежами и пошаговым разбором.'}
          </p>
        </div>
      ) : (
        <>
          <ul className="bank-list">
            {items.map((item) => {
              const q = item.question;
              const selectedOrder = selectedOrderMap.get(item.id);
              const isSelected = selectedOrder !== undefined;
              const isGroup = q.type === 'group';
              const subCount = isGroup && Array.isArray(q.subquestions) ? q.subquestions.length : 0;
              const visibleTags = Array.isArray(item.tags) ? item.tags.slice(0, 6) : [];
              const extraTagCount = Array.isArray(item.tags)
                ? Math.max(0, item.tags.length - visibleTags.length)
                : 0;
              const textbookLabel = formatBankTextbookAttribution(item, textbooksById);

              return (
                <li
                  key={item.id}
                  className={`sheet bank-card${isSelected ? ' bank-card--selected' : ''}`}
                >
                  <div className="bank-card__head">
                    <div className="bank-card__head-left">
                      <label className="bank-card__select">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          aria-label={`Выбрать задачу для домашней работы: ${q.prompt.slice(0, 60)}`}
                          onChange={() => onToggleSelectItem(item)}
                        />
                      </label>
                      <div className="bank-card__tags">
                        {isSelected ? (
                          <span className="teacher-pill teacher-pill--accent num">
                            № {selectedOrder}
                          </span>
                        ) : null}
                        {item.topic ? <span className="topic-tag">{item.topic}</span> : null}
                        <span className="teacher-pill">
                          {QUESTION_TYPE_LABELS[q.type] ?? q.type}
                        </span>
                        {isGroup && subCount > 0 ? (
                          <span className="teacher-pill num">
                            {subCount} {plural(subCount, ['подзадание', 'подзадания', 'подзаданий'])}
                          </span>
                        ) : null}
                        {item.grade !== null ? (
                          <span className="teacher-pill num">{item.grade} кл.</span>
                        ) : null}
                        {item.subject ? (
                          <span className="teacher-pill">{item.subject}</span>
                        ) : null}
                        {textbookLabel ? (
                          <span className="bank-textbook-badge num">
                            <BookMarked size={13} aria-hidden="true" />
                            <span>{textbookLabel}</span>
                          </span>
                        ) : null}
                        {item.verified ? (
                          <span className="teacher-pill teacher-pill--verified">
                            <Check size={13} aria-hidden="true" />
                            <span>Проверено</span>
                          </span>
                        ) : null}
                        <span className="meta num">
                          Сложность {item.difficulty}/5 · до {questionPoints(q)} б.
                        </span>
                      </div>
                    </div>

                    <div className="bank-card__actions">
                      <button
                        type="button"
                        className="annotator-icon-btn"
                        aria-label="Редактировать задание"
                        onClick={() => {
                          onBankFormChange(() => bankFormFromItem(item));
                          onBankFormError(null);
                          onShowFormChange(true);
                        }}
                      >
                        <Pencil size={15} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="annotator-item__delete"
                        aria-label="Удалить задание из банка"
                        onClick={() => onRequestDeleteItem(item)}
                      >
                        <Trash2 size={15} aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  {visibleTags.length > 0 ? (
                    <div className="bank-meta-pills">
                      {visibleTags.map((tag) => (
                        <span key={tag} className="bank-tag-pill">
                          {tag}
                        </span>
                      ))}
                      {extraTagCount > 0 ? (
                        <span className="bank-tag-pill num">+{extraTagCount}</span>
                      ) : null}
                    </div>
                  ) : null}

                  <div className="bank-card__prompt">
                    <MathText text={q.prompt} />
                  </div>

                  {q.visual ? <QuestionVisualBlock visual={q.visual} /> : null}

                  {isGroup && Array.isArray(q.subquestions) && q.subquestions.length > 0 ? (
                    <ol className="bank-card__sublist">
                      {q.subquestions.map((sub, subIdx) => (
                        <li key={sub.id || subIdx} className="bank-card__subitem">
                          <span className="bank-card__subnum num">
                            {sub.number?.trim() || defaultSubNumber(subIdx)}.
                          </span>
                          <span className="bank-card__subprompt">
                            <MathText text={sub.prompt} />
                          </span>
                        </li>
                      ))}
                    </ol>
                  ) : null}

                  {hasAnswerDisplay(q) ? (
                    <div className="bank-card__answer meta">
                      <span>Ответ: </span>
                      {q.type === 'interval' && typeof q.answer === 'string' ? (
                        (() => {
                          const parsed = parseIntervalSet(q.answer);
                          return parsed.ok ? (
                            <MathFormula value={formatIntervalLatex(parsed)} />
                          ) : (
                            <MathText text={formatMathAnswerForDisplay(q.answer)} />
                          );
                        })()
                      ) : (
                        <MathText text={formatMathAnswerForDisplay(formatAnswer(q.answer))} />
                      )}
                    </div>
                  ) : null}

                  {q.rubric?.trim() ? (
                    <div className="bank-card__rubric meta">
                      <MathMarkdown content={q.rubric} className="teacher-md-compact" />
                    </div>
                  ) : null}

                  {q.solution?.trim() ? (
                    <QuestionSolutionBlock solution={q.solution} />
                  ) : null}
                </li>
              );
            })}
          </ul>

          <div className="bank-pagination">
            <span className="meta num">
              Показано {items.length} из {total}
            </span>
            {items.length < total ? (
              <button
                type="button"
                className="btn btn--secondary teacher-btn-sm"
                disabled={loadingMore}
                onClick={onLoadMore}
              >
                {loadingMore ? 'Загружаем…' : 'Показать ещё'}
              </button>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
