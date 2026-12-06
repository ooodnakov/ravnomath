import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { Toast } from '@base-ui/react/toast';
import { ListPlus, Pencil, Search, Trash2 } from 'lucide-react';
import { ApiError } from '../api';
import { formatAnswer } from '../format';
import { MathMarkdown } from '../math/MathMarkdown';
import { MathText } from '../math/MathText';
import {
  DIFFICULTY_LABELS,
  QUESTION_TYPE_LABELS,
  QuestionBankForm,
  bankFormFromItem,
  buildBankQuestionPayload,
  emptyBankForm,
} from './QuestionBankForm';
import type { BankFormState } from './QuestionBankForm';
import { createBankQuestion, updateBankQuestion } from './teacherApi';
import type { QuestionBankItem } from './teacherTypes';

export interface QuestionBankPanelProps {
  uid: string;
  items: QuestionBankItem[];
  loading: boolean;
  error: string | null;
  knownTopics: string[];
  showForm: boolean;
  bankForm: BankFormState;
  bankFormError: string | null;
  onBankFormChange: (updater: (prev: BankFormState) => BankFormState) => void;
  onBankFormError: (err: string | null) => void;
  onShowFormChange: (open: boolean) => void;
  onReload: () => Promise<void>;
  onItemsChange: (updater: (prev: QuestionBankItem[]) => QuestionBankItem[]) => void;
  onRequestDeleteItem: (item: QuestionBankItem) => void;
  selectedIds: string[];
  onToggleSelectItem: (id: string) => void;
  onClearSelection: () => void;
  onOpenHomeworkBuilder: () => void;
}

export function QuestionBankPanel({
  uid,
  items,
  loading,
  error,
  knownTopics,
  showForm,
  bankForm,
  bankFormError,
  onBankFormChange,
  onBankFormError,
  onShowFormChange,
  onReload,
  onItemsChange,
  onRequestDeleteItem,
  selectedIds,
  onToggleSelectItem,
  onClearSelection,
  onOpenHomeworkBuilder,
}: QuestionBankPanelProps) {
  const toast = Toast.useToastManager();

  const [bankQuery, setBankQuery] = useState('');
  const [bankTopic, setBankTopic] = useState('');
  const [bankDifficulty, setBankDifficulty] = useState('');
  const [savingBankItem, setSavingBankItem] = useState(false);

  const selectedOrderMap = useMemo(() => {
    const map = new Map<string, number>();
    selectedIds.forEach((id, index) => {
      map.set(id, index + 1);
    });
    return map;
  }, [selectedIds]);

  const filteredBank = useMemo(() => {
    const q = bankQuery.trim().toLowerCase();
    const diff = bankDifficulty ? Number(bankDifficulty) : null;
    return items.filter((item) => {
      if (bankTopic && item.topic !== bankTopic && item.question.topic !== bankTopic) return false;
      if (diff !== null && item.difficulty !== diff) return false;
      if (q) {
        const hay =
          `${item.topic} ${item.question.prompt} ${item.question.hint ?? ''} ${item.question.rubric ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, bankQuery, bankTopic, bankDifficulty]);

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
        onItemsChange((prev) => prev.map((it) => (it.id === updated.id ? updated : it)));
        toast.add({ title: 'Задание обновлено', type: 'success', timeout: 3000 });
      } else {
        const created = await createBankQuestion(built.payload);
        onItemsChange((prev) => [created, ...prev]);
        toast.add({ title: 'Задание добавлено в банк', type: 'success', timeout: 3000 });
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
            value={bankQuery}
            placeholder="Поиск по условию или теме…"
            onChange={(event) => setBankQuery(event.target.value)}
          />
        </div>

        <div className="queue-filters">
          <label className="sr-only" htmlFor={`${uid}-bank-filter-topic`}>
            Фильтр по теме
          </label>
          <select
            id={`${uid}-bank-filter-topic`}
            className="input teacher-select"
            value={bankTopic}
            onChange={(event) => setBankTopic(event.target.value)}
          >
            <option value="">Все темы</option>
            {knownTopics.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>

          <label className="sr-only" htmlFor={`${uid}-bank-filter-diff`}>
            Фильтр по сложности
          </label>
          <select
            id={`${uid}-bank-filter-diff`}
            className="input teacher-select"
            value={bankDifficulty}
            onChange={(event) => setBankDifficulty(event.target.value)}
          >
            <option value="">Любая сложность</option>
            {[1, 2, 3, 4, 5].map((lvl) => (
              <option key={lvl} value={String(lvl)}>
                {DIFFICULTY_LABELS[lvl]}
              </option>
            ))}
          </select>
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
      ) : filteredBank.length === 0 ? (
        <div className="sheet teacher-empty-card">
          <p className="teacher-empty-card__title">
            {items.length === 0 ? 'Банк заданий пока пуст' : 'Подходящих заданий не найдено'}
          </p>
          <p className="meta">
            {items.length === 0
              ? 'Добавляйте типовые задачи с формулами KaTeX и критериями проверки.'
              : 'Попробуйте сбросить фильтры поиска.'}
          </p>
        </div>
      ) : (
        <ul className="bank-list">
          {filteredBank.map((item) => {
            const q = item.question;
            const selectedOrder = selectedOrderMap.get(item.id);
            const isSelected = selectedOrder !== undefined;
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
                        onChange={() => onToggleSelectItem(item.id)}
                      />
                    </label>
                    <div className="bank-card__tags">
                      {isSelected ? (
                        <span className="teacher-pill teacher-pill--accent num">
                          № {selectedOrder}
                        </span>
                      ) : null}
                      {item.topic ? <span className="topic-tag">{item.topic}</span> : null}
                      <span className="teacher-pill">{QUESTION_TYPE_LABELS[q.type] ?? q.type}</span>
                      <span className="meta num">
                        Сложность {item.difficulty}/5 · до {q.maxPoints ?? 1} б.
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

                <div className="bank-card__prompt">
                  <MathText text={q.prompt} />
                </div>

                {q.answer !== undefined && String(q.answer).trim() ? (
                  <p className="bank-card__answer meta">
                    Ответ: <MathText text={formatAnswer(q.answer)} />
                  </p>
                ) : null}

                {q.rubric?.trim() ? (
                  <div className="bank-card__rubric meta">
                    <MathMarkdown content={q.rubric} className="teacher-md-compact" />
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
