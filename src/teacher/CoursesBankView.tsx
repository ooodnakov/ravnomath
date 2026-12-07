import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { AlertDialog } from '@base-ui/react/alert-dialog';
import { Toast } from '@base-ui/react/toast';
import { Plus } from 'lucide-react';
import { ApiError } from '../api';
import { CoursesPanel } from './CoursesPanel';
import { HomeworkFromBankDialog } from './HomeworkFromBankDialog';
import { emptyBankForm } from './QuestionBankForm';
import type { BankFormState } from './QuestionBankForm';
import { QuestionBankPanel } from './QuestionBankPanel';
import { deleteBankQuestion, deleteCourse, fetchQuestionBank } from './teacherApi';
import type { Course, QuestionBankItem } from './teacherTypes';

type SubTab = 'courses' | 'bank';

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
  const toast = Toast.useToastManager();

  const [subTab, setSubTab] = useState<SubTab>('courses');

  const [bankItems, setBankItems] = useState<QuestionBankItem[]>([]);
  const [bankLoading, setBankLoading] = useState(true);
  const [bankError, setBankError] = useState<string | null>(null);
  const [showBankForm, setShowBankForm] = useState(false);
  const [bankForm, setBankForm] = useState<BankFormState>(emptyBankForm);
  const [bankFormError, setBankFormError] = useState<string | null>(null);
  const [selectedBankIds, setSelectedBankIds] = useState<string[]>([]);
  const [builderOpen, setBuilderOpen] = useState(false);

  const [pendingDelete, setPendingDelete] = useState<
    | { kind: 'course'; id: string; label: string }
    | { kind: 'bank'; id: string; label: string }
    | null
  >(null);
  const [deleting, setDeleting] = useState(false);

  const loadBank = useCallback(async (signal?: AbortSignal) => {
    setBankLoading(true);
    setBankError(null);
    try {
      const items = await fetchQuestionBank(undefined, signal);
      setBankItems(items);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setBankError(err instanceof ApiError ? err.message : 'Не получилось загрузить банк заданий.');
    } finally {
      if (!signal?.aborted) setBankLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadBank(controller.signal);
    return () => controller.abort();
  }, [loadBank]);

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
    return [...set].sort((a, b) => a.localeCompare(b, 'ru'));
  }, [courses, bankItems]);

  const selectedBankItems = useMemo(() => {
    if (selectedBankIds.length === 0) return [];
    const byId = new Map(bankItems.map((item) => [item.id, item]));
    return selectedBankIds
      .map((id) => byId.get(id))
      .filter((item): item is QuestionBankItem => Boolean(item));
  }, [bankItems, selectedBankIds]);

  const toggleSelectBankItem = useCallback((id: string) => {
    setSelectedBankIds((prev) =>
      prev.includes(id) ? prev.filter((existing) => existing !== id) : [...prev, id],
    );
  }, []);

  const handleConfirmDelete = async () => {
    if (!pendingDelete || deleting) return;
    setDeleting(true);
    try {
      if (pendingDelete.kind === 'course') {
        await deleteCourse(pendingDelete.id);
        onCoursesChange(courses.filter((c) => c.id !== pendingDelete.id));
        toast.add({ title: 'Курс удалён', type: 'success', timeout: 3000 });
      } else {
        await deleteBankQuestion(pendingDelete.id);
        setBankItems((prev) => prev.filter((it) => it.id !== pendingDelete.id));
        setSelectedBankIds((prev) => prev.filter((id) => id !== pendingDelete.id));
        toast.add({ title: 'Задание удалено из банка', type: 'success', timeout: 3000 });
      }
      setPendingDelete(null);
    } catch (err) {
      toast.add({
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
            <span className="teacher-segmented__count num">{bankItems.length}</span>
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
          loading={bankLoading}
          error={bankError}
          knownTopics={knownTopics}
          showForm={showBankForm}
          bankForm={bankForm}
          bankFormError={bankFormError}
          onBankFormChange={setBankForm}
          onBankFormError={setBankFormError}
          onShowFormChange={setShowBankForm}
          onReload={() => loadBank()}
          onItemsChange={setBankItems}
          onRequestDeleteItem={(item) =>
            setPendingDelete({
              kind: 'bank',
              id: item.id,
              label: item.question.prompt.slice(0, 80),
            })
          }
          selectedIds={selectedBankItems.map((it) => it.id)}
          onToggleSelectItem={toggleSelectBankItem}
          onClearSelection={() => setSelectedBankIds([])}
          onOpenHomeworkBuilder={() => setBuilderOpen(true)}
        />
      )}

      <HomeworkFromBankDialog
        open={builderOpen}
        onOpenChange={setBuilderOpen}
        initialItems={selectedBankItems}
        bankItems={bankItems}
        onCreated={() => {
          setSelectedBankIds([]);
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
