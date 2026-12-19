import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertDialog } from '@base-ui/react/alert-dialog';
import { Plus } from 'lucide-react';
import { ApiError, fetchTeacherTextbooks } from '../api';
import { showToast } from '../components/AppToaster';
import type { TextbookItem } from '../types';
import { CoursesPanel } from './CoursesPanel';
import { HomeworkFromBankDialog } from './HomeworkFromBankDialog';
import { BANK_SUBJECT_SUGGESTIONS, emptyBankForm } from './QuestionBankForm';
import type { BankFormState } from './QuestionBankForm';
import { QuestionBankPanel } from './QuestionBankPanel';
import type { BankPanelFilters } from './QuestionBankPanel';
import { deleteBankQuestion, deleteCourse, fetchQuestionBank } from './teacherApi';
import type { Course, QuestionBankItem } from './teacherTypes';

type SubTab = 'courses' | 'bank';

const BANK_PAGE_SIZE = 50;

const EMPTY_BANK_FILTERS: BankPanelFilters = {
  q: '',
  topic: '',
  grade: '',
  subject: '',
  textbookId: '',
  difficulty: '',
  tag: '',
  verifiedOnly: false,
};

export interface CoursesBankViewProps {
  courses: Course[];
  onCoursesChange: (courses: Course[]) => void;
  onReloadCourses: () => Promise<void>;
  onHomeworkCreated?: () => void;
}

export function CoursesBankView({
  courses,
  onCoursesChange,
  onReloadCourses,
  onHomeworkCreated,
}: CoursesBankViewProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');

  const [subTab, setSubTab] = useState<SubTab>('courses');

  const [bankFilters, setBankFilters] = useState<BankPanelFilters>(EMPTY_BANK_FILTERS);
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [debouncedTag, setDebouncedTag] = useState('');

  const [bankItems, setBankItems] = useState<QuestionBankItem[]>([]);
  const [bankTotal, setBankTotal] = useState(0);
  const [textbooks, setTextbooks] = useState<TextbookItem[]>([]);
  const [bankLoading, setBankLoading] = useState(true);
  const [bankLoadingMore, setBankLoadingMore] = useState(false);
  const [bankError, setBankError] = useState<string | null>(null);
  const [showBankForm, setShowBankForm] = useState(false);
  const [bankForm, setBankForm] = useState<BankFormState>(emptyBankForm);
  const [bankFormError, setBankFormError] = useState<string | null>(null);
  const [selectedBankItems, setSelectedBankItems] = useState<QuestionBankItem[]>([]);
  const [builderOpen, setBuilderOpen] = useState(false);

  const [pendingDelete, setPendingDelete] = useState<
    | { kind: 'course'; id: string; label: string }
    | { kind: 'bank'; id: string; label: string }
    | null
  >(null);
  const [deleting, setDeleting] = useState(false);
  const loadMoreAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(bankFilters.q.trim());
    }, 240);
    return () => window.clearTimeout(timer);
  }, [bankFilters.q]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedTag(bankFilters.tag.trim());
    }, 240);
    return () => window.clearTimeout(timer);
  }, [bankFilters.tag]);

  const activeQueryParams = useMemo(
    () => ({
      topic: bankFilters.topic || undefined,
      grade: bankFilters.grade || undefined,
      subject: bankFilters.subject || undefined,
      textbookId: bankFilters.textbookId || undefined,
      difficulty: bankFilters.difficulty || undefined,
      tag: debouncedTag || undefined,
      verified: bankFilters.verifiedOnly ? true : undefined,
      q: debouncedQuery || undefined,
    }),
    [
      bankFilters.topic,
      bankFilters.grade,
      bankFilters.subject,
      bankFilters.textbookId,
      bankFilters.difficulty,
      bankFilters.verifiedOnly,
      debouncedTag,
      debouncedQuery,
    ],
  );

  useEffect(() => {
    const controller = new AbortController();
    fetchTeacherTextbooks(controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setTextbooks(res.textbooks);
        }
      })
      .catch(() => {
        // Non-blocking: textbook filter stays hidden if catalog cannot be loaded
      });
    return () => controller.abort();
  }, []);

  const loadBank = useCallback(
    async (signal?: AbortSignal) => {
      loadMoreAbortRef.current?.abort();
      setBankLoading(true);
      setBankLoadingMore(false);
      setBankError(null);
      try {
        const res = await fetchQuestionBank(
          {
            ...activeQueryParams,
            limit: BANK_PAGE_SIZE,
            offset: 0,
          },
          signal,
        );
        if (!signal?.aborted) {
          setBankItems(res.items);
          setBankTotal(res.total);
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!signal?.aborted) {
          setBankError(
            err instanceof ApiError ? err.message : 'Не получилось загрузить банк заданий.',
          );
        }
      } finally {
        if (!signal?.aborted) setBankLoading(false);
      }
    },
    [activeQueryParams],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadBank(controller.signal);
    return () => controller.abort();
  }, [loadBank]);

  const handleLoadMoreBank = useCallback(async () => {
    if (bankLoading || bankLoadingMore || bankItems.length >= bankTotal) return;
    loadMoreAbortRef.current?.abort();
    const controller = new AbortController();
    loadMoreAbortRef.current = controller;
    setBankLoadingMore(true);
    try {
      const res = await fetchQuestionBank(
        {
          ...activeQueryParams,
          limit: BANK_PAGE_SIZE,
          offset: bankItems.length,
        },
        controller.signal,
      );
      if (!controller.signal.aborted) {
        setBankItems((prev) => {
          const seen = new Set(prev.map((it) => it.id));
          const merged = [...prev];
          for (const item of res.items) {
            if (!seen.has(item.id)) {
              seen.add(item.id);
              merged.push(item);
            }
          }
          return merged;
        });
        setBankTotal(res.total);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      showToast({
        title: 'Не получилось подгрузить задания',
        description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 4000,
      });
    } finally {
      if (!controller.signal.aborted) setBankLoadingMore(false);
    }
  }, [activeQueryParams, bankItems.length, bankLoading, bankLoadingMore, bankTotal]);

  const knownTopics = useMemo(() => {
    const set = new Set<string>();
    for (const c of courses) {
      for (const m of c.modules) {
        if (m.topic.trim()) set.add(m.topic.trim());
      }
    }
    for (const item of bankItems) {
      if (item.topic.trim()) set.add(item.topic.trim());
      if (item.question.topic?.trim()) set.add(item.question.topic.trim());
    }
    if (bankFilters.topic.trim()) set.add(bankFilters.topic.trim());
    return [...set].sort((a, b) => a.localeCompare(b, 'ru'));
  }, [courses, bankItems, bankFilters.topic]);

  const knownSubjects = useMemo(() => {
    const set = new Set<string>(BANK_SUBJECT_SUGGESTIONS);
    for (const item of bankItems) {
      if (item.subject.trim()) set.add(item.subject.trim());
    }
    if (bankFilters.subject.trim()) set.add(bankFilters.subject.trim());
    return [...set].sort((a, b) => a.localeCompare(b, 'ru'));
  }, [bankItems, bankFilters.subject]);

  const toggleSelectBankItem = useCallback((item: QuestionBankItem) => {
    setSelectedBankItems((prev) =>
      prev.some((existing) => existing.id === item.id)
        ? prev.filter((existing) => existing.id !== item.id)
        : [...prev, item],
    );
  }, []);

  const handleConfirmDelete = async () => {
    if (!pendingDelete || deleting) return;
    setDeleting(true);
    try {
      if (pendingDelete.kind === 'course') {
        await deleteCourse(pendingDelete.id);
        onCoursesChange(courses.filter((c) => c.id !== pendingDelete.id));
        showToast({ title: 'Курс удалён', type: 'success', timeout: 3000 });
      } else {
        await deleteBankQuestion(pendingDelete.id);
        setBankItems((prev) => prev.filter((it) => it.id !== pendingDelete.id));
        setBankTotal((prev) => Math.max(0, prev - 1));
        setSelectedBankItems((prev) => prev.filter((it) => it.id !== pendingDelete.id));
        showToast({ title: 'Задание удалено из банка', type: 'success', timeout: 3000 });
      }
      setPendingDelete(null);
    } catch (err) {
      showToast({
        title: 'Не получилось удалить запись',
        description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 5000,
      });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <section className="teacher-section" aria-label="Курсы и банк заданий">
      <div className="teacher-toolbar-row">
        <div className="teacher-segmented" role="tablist" aria-label="Подразделы курсов и банка">
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'courses'}
            className={`teacher-segmented__btn${subTab === 'courses' ? ' teacher-segmented__btn--active' : ''}`}
            onClick={() => setSubTab('courses')}
          >
            <span>Курсы и модули</span>
            <span className="teacher-segmented__count num">{courses.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'bank'}
            className={`teacher-segmented__btn${subTab === 'bank' ? ' teacher-segmented__btn--active' : ''}`}
            onClick={() => setSubTab('bank')}
          >
            <span>Банк заданий</span>
            <span className="teacher-segmented__count num">{bankTotal}</span>
          </button>
        </div>

        {subTab === 'bank' ? (
          <button
            type="button"
            className="btn teacher-btn-sm"
            onClick={() => {
              if (showBankForm && !bankForm.editingId) {
                setShowBankForm(false);
              } else {
                setBankForm(emptyBankForm());
                setBankFormError(null);
                setShowBankForm(true);
              }
            }}
          >
            <Plus size={16} aria-hidden="true" />
            <span>Новое задание</span>
          </button>
        ) : null}
      </div>

      <datalist id={`${uid}-topics`}>
        {knownTopics.map((topic) => (
          <option key={topic} value={topic} />
        ))}
      </datalist>

      {subTab === 'courses' ? (
        <CoursesPanel
          uid={uid}
          courses={courses}
          onCoursesChange={onCoursesChange}
          onReloadCourses={onReloadCourses}
          onRequestDeleteCourse={(course) =>
            setPendingDelete({ kind: 'course', id: course.id, label: course.title })
          }
        />
      ) : (
        <QuestionBankPanel
          uid={uid}
          items={bankItems}
          total={bankTotal}
          loading={bankLoading}
          loadingMore={bankLoadingMore}
          error={bankError}
          filters={bankFilters}
          onFiltersChange={setBankFilters}
          knownTopics={knownTopics}
          knownSubjects={knownSubjects}
          textbooks={textbooks}
          showForm={showBankForm}
          bankForm={bankForm}
          bankFormError={bankFormError}
          onBankFormChange={setBankForm}
          onBankFormError={setBankFormError}
          onShowFormChange={setShowBankForm}
          onReload={() => loadBank()}
          onLoadMore={() => void handleLoadMoreBank()}
          onItemCreated={(created) => {
            setBankItems((prev) => [created, ...prev]);
            setBankTotal((prev) => prev + 1);
          }}
          onItemUpdated={(updated) => {
            setBankItems((prev) => prev.map((it) => (it.id === updated.id ? updated : it)));
            setSelectedBankItems((prev) =>
              prev.map((it) => (it.id === updated.id ? updated : it)),
            );
          }}
          onRequestDeleteItem={(item) =>
            setPendingDelete({
              kind: 'bank',
              id: item.id,
              label: item.question.prompt.slice(0, 80),
            })
          }
          selectedIds={selectedBankItems.map((it) => it.id)}
          onToggleSelectItem={toggleSelectBankItem}
          onClearSelection={() => setSelectedBankItems([])}
          onOpenHomeworkBuilder={() => setBuilderOpen(true)}
        />
      )}

      <HomeworkFromBankDialog
        open={builderOpen}
        onOpenChange={setBuilderOpen}
        initialItems={selectedBankItems}
        textbooks={textbooks}
        onCreated={() => {
          setSelectedBankItems([]);
          onHomeworkCreated?.();
        }}
      />

      <AlertDialog.Root
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setPendingDelete(null);
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Backdrop className="teacher-dialog-backdrop" />
          <AlertDialog.Popup className="teacher-dialog-popup">
            <AlertDialog.Title className="teacher-dialog-title">
              {pendingDelete?.kind === 'course' ? 'Удалить курс?' : 'Удалить задание из банка?'}
            </AlertDialog.Title>
            <AlertDialog.Description className="teacher-dialog-text">
              {pendingDelete
                ? `Запись «${pendingDelete.label}» будет удалена без возможности восстановления.`
                : ''}
            </AlertDialog.Description>
            <div className="teacher-dialog-actions">
              <AlertDialog.Close className="btn btn--secondary" disabled={deleting}>
                Отмена
              </AlertDialog.Close>
              <button
                type="button"
                className="btn teacher-dialog-danger"
                disabled={deleting}
                onClick={() => void handleConfirmDelete()}
              >
                {deleting ? 'Удаляем…' : 'Удалить'}
              </button>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </section>
  );
}
