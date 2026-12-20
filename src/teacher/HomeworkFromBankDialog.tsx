import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import {
  ArrowDown,
  ArrowUp,
  BookMarked,
  Check,
  ListPlus,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { ApiError, fetchTeacherTextbooks, publishHomework } from '../api';
import { AppSelect } from '../components/AppSelect';
import { showToast } from '../components/AppToaster';
import { DatePicker } from '../components/DatePicker';
import { plural, questionCountLabel } from '../format';
import { MathText } from '../math/MathText';
import type { HomeworkFormat } from '../questions';
import type { TextbookItem } from '../types';
import {
  BANK_GRADES,
  BANK_SUBJECT_SUGGESTIONS,
  DIFFICULTY_LABELS,
  QUESTION_TYPE_LABELS,
} from './QuestionBankForm';
import {
  formatBankTextbookAttribution,
  formatTextbookSelectLabel,
  indexTextbooksById,
} from './textbookFormat';
import {
  createPlanItem,
  createTeacherAssignment,
  fetchQuestionBank,
  fetchTeacherStudents,
  fetchTextbookSections,
} from './teacherApi';
import type { TextbookSectionSummary } from './teacherApi';
import type {
  BankLeafQuestion,
  QuestionBankItem,
  StudentSummary,
  StudyPlan,
  TeacherAssignment,
  TeacherHomeworkQuestion,
  TeacherLeafQuestion,
  TeacherQuestion,
} from './teacherTypes';

const PICKER_PAGE_SIZE = 30;

function itemHasOpenQuestion(item: QuestionBankItem): boolean {
  const q = item.question;
  if (q.type === 'open') return true;
  if (q.type === 'group' && Array.isArray(q.subquestions)) {
    return q.subquestions.some((sub) => sub.type === 'open');
  }
  return false;
}

function defaultHomeworkFormat(items: QuestionBankItem[]): HomeworkFormat {
  return items.some(itemHasOpenQuestion) ? 'solution' : 'test';
}

function toEndOfDayIso(dateStr: string): string | null {
  if (!dateStr.trim()) return null;
  const parsed = new Date(`${dateStr}T23:59:00`);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function leafMaxPoints(q: { type: string; maxPoints?: number }): number {
  if (
    typeof q.maxPoints === 'number' &&
    Number.isInteger(q.maxPoints) &&
    q.maxPoints >= 1 &&
    q.maxPoints <= 100
  ) {
    return q.maxPoints;
  }
  return q.type === 'open' ? 2 : 1;
}

function questionMaxPoints(q: TeacherQuestion): number {
  if (q.type === 'group' && Array.isArray(q.subquestions)) {
    return q.subquestions.reduce((sum, sub) => sum + leafMaxPoints(sub), 0);
  }
  return leafMaxPoints(q);
}

function countLeafQuestions(items: QuestionBankItem[]): number {
  return items.reduce((sum, item) => {
    if (item.question.type === 'group' && Array.isArray(item.question.subquestions)) {
      return sum + Math.max(1, item.question.subquestions.length);
    }
    return sum + 1;
  }, 0);
}

function buildLeafQuestionPayload(
  q: BankLeafQuestion,
  id: string,
  customNumber?: string,
  fallbackTopic?: string,
): TeacherLeafQuestion {
  const topic = (q.topic || fallbackTopic || '').trim().slice(0, 60);
  const maxPoints = leafMaxPoints(q);
  const cleanNum =
    typeof customNumber === 'string' && customNumber.trim()
      ? customNumber.trim().slice(0, 24)
      : typeof q.number === 'string' && q.number.trim()
        ? q.number.trim().slice(0, 24)
        : '';

  const base: TeacherLeafQuestion = {
    id,
    type: q.type,
    prompt: q.prompt.trim(),
    maxPoints,
    ...(cleanNum ? { number: cleanNum } : {}),
    ...(topic ? { topic } : {}),
    ...(typeof q.hint === 'string' && q.hint.trim() ? { hint: q.hint.trim() } : {}),
    ...(q.visual ? { visual: q.visual } : {}),
    ...(typeof q.solution === 'string' && q.solution.trim()
      ? { solution: q.solution.trim() }
      : {}),
  };

  if (q.type === 'choice') {
    const options = Array.isArray(q.options) ? q.options.map((opt) => opt.trim()) : [];
    const answer = typeof q.answer === 'string' ? q.answer.trim() : options[0] ?? '';
    return { ...base, options, answer };
  }

  if (q.type === 'multi_choice') {
    const options = Array.isArray(q.options) ? q.options.map((opt) => opt.trim()) : [];
    const answer = Array.isArray(q.answer)
      ? q.answer.filter((val): val is string => typeof val === 'string' && options.includes(val))
      : [];
    return { ...base, options, answer };
  }

  if (q.type === 'number') {
    const num =
      typeof q.answer === 'number'
        ? q.answer
        : Number(String(q.answer ?? '').trim().replace(',', '.'));
    return { ...base, answer: num };
  }

  if (q.type === 'number_set') {
    const nums = Array.isArray(q.answer)
      ? q.answer.filter((n): n is number => typeof n === 'number' && Number.isFinite(n))
      : [];
    return { ...base, answer: nums };
  }

  if (q.type === 'fraction') {
    const answer =
      q.answer &&
      typeof q.answer === 'object' &&
      !Array.isArray(q.answer) &&
      'numerator' in q.answer &&
      'denominator' in q.answer
        ? `${q.answer.numerator}/${q.answer.denominator}`
        : String(q.answer ?? '').trim();
    return { ...base, answer };
  }

  if (q.type === 'interval') {
    return {
      ...base,
      answer: typeof q.answer === 'string' ? q.answer.trim() : '',
      ...(typeof q.placeholder === 'string' && q.placeholder.trim()
        ? { placeholder: q.placeholder.trim() }
        : {}),
    };
  }

  if (q.type === 'expression') {
    return {
      ...base,
      answer:
        typeof q.answer === 'string'
          ? q.answer.trim()
          : typeof q.correct === 'string'
            ? q.correct.trim()
            : '',
      ...(typeof q.placeholder === 'string' && q.placeholder.trim()
        ? { placeholder: q.placeholder.trim() }
        : {}),
      ...(Array.isArray(q.variables) && q.variables.length > 0 ? { variables: q.variables } : {}),
    };
  }

  if (q.type === 'matching') {
    const left = Array.isArray(q.left) ? q.left.map((item) => item.trim()) : [];
    const right = Array.isArray(q.right) ? q.right.map((item) => item.trim()) : [];
    const answerRecord =
      q.answer && typeof q.answer === 'object' && !Array.isArray(q.answer)
        ? (q.answer as Record<string, string>)
        : {};
    return { ...base, left, right, answer: answerRecord };
  }

  return {
    ...base,
    ...(typeof q.answer === 'string' && q.answer.trim() ? { answer: q.answer.trim() } : {}),
    ...(typeof q.rubric === 'string' && q.rubric.trim() ? { rubric: q.rubric.trim() } : {}),
  };
}

function buildHomeworkQuestion(
  item: QuestionBankItem,
  index: number,
  customNumber?: string,
): TeacherHomeworkQuestion {
  const q = item.question;
  const topId = `q${index + 1}`;
  const topic = (q.topic || item.topic || '').trim().slice(0, 60);
  const cleanNum = typeof customNumber === 'string' ? customNumber.trim().slice(0, 24) : '';

  if (q.type === 'group') {
    const subs = Array.isArray(q.subquestions) ? q.subquestions : [];
    return {
      id: topId,
      type: 'group',
      prompt: q.prompt.trim(),
      ...(cleanNum ? { number: cleanNum } : q.number?.trim() ? { number: q.number.trim() } : {}),
      ...(topic ? { topic } : {}),
      ...(typeof q.hint === 'string' && q.hint.trim() ? { hint: q.hint.trim() } : {}),
      ...(q.visual ? { visual: q.visual } : {}),
      ...(typeof q.solution === 'string' && q.solution.trim()
        ? { solution: q.solution.trim() }
        : {}),
      subquestions: subs.map((sub, subIdx) =>
        buildLeafQuestionPayload(sub, `${topId}_${subIdx + 1}`, sub.number, topic),
      ),
    };
  }

  return buildLeafQuestionPayload(q as BankLeafQuestion, topId, cleanNum, topic);
}

export interface HomeworkFromBankResult {
  homeworkId: string;
  title: string;
  assignments: TeacherAssignment[];
  addedToPlan: boolean;
}

export interface HomeworkFromBankDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Pre-selected bank items in teacher's chosen order (from QuestionBankPanel). */
  initialItems?: QuestionBankItem[];
  /** Optional already-loaded bank items for initial topic suggestions. */
  bankItems?: QuestionBankItem[];
  /** Optional already-loaded textbooks catalog for filtering and attribution display. */
  textbooks?: TextbookItem[];
  /** Pre-selected target student (when opened from StudentAssignPanel). */
  targetStudentId?: string;
  /** Optional active study plan for targetStudentId. */
  activePlan?: StudyPlan | null;
  onCreated?: (result: HomeworkFromBankResult) => void;
}

export function HomeworkFromBankDialog({
  open,
  onOpenChange,
  initialItems,
  bankItems: providedBankItems,
  textbooks: providedTextbooks,
  targetStudentId,
  activePlan,
  onCreated,
}: HomeworkFromBankDialogProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');

  const [selectedItems, setSelectedItems] = useState<QuestionBankItem[]>([]);
  const [customNumbers, setCustomNumbers] = useState<Record<string, string>>({});
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [homeworkFormat, setHomeworkFormat] = useState<HomeworkFormat>('test');
  const [formatTouched, setFormatTouched] = useState(false);
  const [alwaysManualReview, setAlwaysManualReview] = useState(false);

  // Server-filtered, paginated bank picker state
  const [showBankPicker, setShowBankPicker] = useState(false);
  const [pickerItems, setPickerItems] = useState<QuestionBankItem[]>([]);
  const [pickerTotal, setPickerTotal] = useState(0);
  const [bankLoading, setBankLoading] = useState(false);
  const [bankLoadingMore, setBankLoadingMore] = useState(false);
  const [bankError, setBankError] = useState<string | null>(null);
  const [bankSearch, setBankSearch] = useState('');
  const [debouncedBankSearch, setDebouncedBankSearch] = useState('');
  const [bankTopicFilter, setBankTopicFilter] = useState('');
  const [bankGradeFilter, setBankGradeFilter] = useState('');
  const [bankSubjectFilter, setBankSubjectFilter] = useState('');
  const [bankTextbookFilter, setBankTextbookFilter] = useState('');
  const [bankSectionFilter, setBankSectionFilter] = useState('');
  const [textbookSections, setTextbookSections] = useState<TextbookSectionSummary[]>([]);
  const [sectionsLoading, setSectionsLoading] = useState(false);
  const [bankDiffFilter, setBankDiffFilter] = useState('');
  const [bankTagFilter, setBankTagFilter] = useState('');
  const [debouncedBankTag, setDebouncedBankTag] = useState('');
  const [bankVerifiedOnly, setBankVerifiedOnly] = useState(false);
  const [loadedTextbooks, setLoadedTextbooks] = useState<TextbookItem[]>([]);

  // Optional immediate assignment state
  const [students, setStudents] = useState<StudentSummary[]>([]);
  const [studentsLoading, setStudentsLoading] = useState(false);
  const [studentsError, setStudentsError] = useState<string | null>(null);
  const [selectedStudentIds, setSelectedStudentIds] = useState<string[]>([]);
  const [studentSearch, setStudentSearch] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [maxAttempts, setMaxAttempts] = useState('3');
  const [showAnswersAfterReview, setShowAnswersAfterReview] = useState(true);
  const [addToPlan, setAddToPlan] = useState(true);

  // Submission state
  const [submitting, setSubmitting] = useState(false);
  const [progressText, setProgressText] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [createdHomeworkId, setCreatedHomeworkId] = useState<string | null>(null);

  const wasOpenRef = useRef(false);
  const loadMoreAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedBankSearch(bankSearch.trim());
    }, 240);
    return () => window.clearTimeout(timer);
  }, [bankSearch]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedBankTag(bankTagFilter.trim());
    }, 240);
    return () => window.clearTimeout(timer);
  }, [bankTagFilter]);

  // Reset form state only on closed -> open transitions so parent re-renders never wipe edits
  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!justOpened) return;

    const initial = initialItems ? [...initialItems] : [];
    setSelectedItems(initial);
    setCustomNumbers({});
    setTitle('');
    setDescription('');
    setHomeworkFormat(defaultHomeworkFormat(initial));
    setFormatTouched(false);
    setAlwaysManualReview(false);
    setShowBankPicker(initial.length === 0);
    setBankSearch('');
    setDebouncedBankSearch('');
    setBankTopicFilter('');
    setBankGradeFilter('');
    setBankSubjectFilter('');
    setBankTextbookFilter('');
    setBankSectionFilter('');
    setTextbookSections([]);
    setBankDiffFilter('');
    setBankTagFilter('');
    setDebouncedBankTag('');
    setBankVerifiedOnly(false);
    setStudentSearch('');
    setSelectedStudentIds(targetStudentId ? [targetStudentId] : []);
    setDueDate('');
    setMaxAttempts('3');
    setShowAnswersAfterReview(true);
    setAddToPlan(Boolean(targetStudentId && activePlan));
    setFormError(null);
    setProgressText(null);
    setCreatedHomeworkId(null);
  }, [open, initialItems, targetStudentId, activePlan]);

  const selectedHasOpen = useMemo(
    () => selectedItems.some(itemHasOpenQuestion),
    [selectedItems],
  );
  const effectiveFormat: HomeworkFormat = selectedHasOpen ? 'solution' : homeworkFormat;

  // Auto-update homework format when selected questions change unless teacher picked explicitly
  useEffect(() => {
    if (!open || formatTouched) return;
    setHomeworkFormat(defaultHomeworkFormat(selectedItems));
  }, [open, selectedItems, formatTouched]);

  // Load students when dialog opens
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setStudentsLoading(true);
    setStudentsError(null);

    fetchTeacherStudents(controller.signal)
      .then((list) => {
        if (!controller.signal.aborted) setStudents(list);
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!controller.signal.aborted) {
          setStudentsError(
            err instanceof ApiError ? err.message : 'Не получилось загрузить список учеников.',
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setStudentsLoading(false);
      });

    return () => controller.abort();
  }, [open]);

  const textbooks = providedTextbooks ?? loadedTextbooks;
  const textbooksById = useMemo(() => indexTextbooksById(textbooks), [textbooks]);

  useEffect(() => {
    if (!open || providedTextbooks !== undefined) return;
    const controller = new AbortController();
    fetchTeacherTextbooks(controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setLoadedTextbooks(res.textbooks);
      })
      .catch(() => {
        // Non-blocking: picker works without textbook dropdown if unavailable
      });
    return () => controller.abort();
  }, [open, providedTextbooks]);

  useEffect(() => {
    if (!open || !showBankPicker || !bankTextbookFilter) {
      setTextbookSections([]);
      setSectionsLoading(false);
      return;
    }
    const controller = new AbortController();
    setSectionsLoading(true);
    fetchTextbookSections(bankTextbookFilter, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setTextbookSections(res.sections);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setTextbookSections([]);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setSectionsLoading(false);
        }
      });
    return () => controller.abort();
  }, [open, showBankPicker, bankTextbookFilter]);

  const pickerQuery = useMemo(
    () => ({
      topic: bankTopicFilter || undefined,
      grade: bankGradeFilter || undefined,
      subject: bankSubjectFilter || undefined,
      textbookId: bankTextbookFilter || undefined,
      sectionRef: bankSectionFilter || undefined,
      difficulty: bankDiffFilter || undefined,
      tag: debouncedBankTag || undefined,
      verified: bankVerifiedOnly ? true : undefined,
      q: debouncedBankSearch || undefined,
    }),
    [
      bankTopicFilter,
      bankGradeFilter,
      bankSubjectFilter,
      bankTextbookFilter,
      bankSectionFilter,
      bankDiffFilter,
      debouncedBankTag,
      bankVerifiedOnly,
      debouncedBankSearch,
    ],
  );

  // Load filtered bank page whenever dialog is open and picker is visible (or filter changes)
  useEffect(() => {
    if (!open || !showBankPicker) return;
    const controller = new AbortController();
    loadMoreAbortRef.current?.abort();
    setBankLoading(true);
    setBankLoadingMore(false);
    setBankError(null);

    fetchQuestionBank({ ...pickerQuery, limit: PICKER_PAGE_SIZE, offset: 0 }, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setPickerItems(res.items);
          setPickerTotal(res.total);
        }
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!controller.signal.aborted) {
          setBankError(
            err instanceof ApiError ? err.message : 'Не получилось загрузить банк заданий.',
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setBankLoading(false);
      });

    return () => controller.abort();
  }, [open, showBankPicker, pickerQuery]);

  const handleLoadMorePicker = useCallback(async () => {
    if (bankLoading || bankLoadingMore || pickerItems.length >= pickerTotal) return;
    loadMoreAbortRef.current?.abort();
    const controller = new AbortController();
    loadMoreAbortRef.current = controller;
    setBankLoadingMore(true);
    try {
      const res = await fetchQuestionBank(
        { ...pickerQuery, limit: PICKER_PAGE_SIZE, offset: pickerItems.length },
        controller.signal,
      );
      if (!controller.signal.aborted) {
        setPickerItems((prev) => {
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
        setPickerTotal(res.total);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setBankError(
        err instanceof ApiError ? err.message : 'Не получилось подгрузить задания банка.',
      );
    } finally {
      if (!controller.signal.aborted) setBankLoadingMore(false);
    }
  }, [bankLoading, bankLoadingMore, pickerItems.length, pickerQuery, pickerTotal]);

  const selectedIdSet = useMemo(
    () => new Set(selectedItems.map((item) => item.id)),
    [selectedItems],
  );

  const bankTopics = useMemo(() => {
    const set = new Set<string>();
    for (const source of [providedBankItems ?? [], pickerItems, selectedItems]) {
      for (const item of source) {
        const t = (item.topic || item.question.topic || '').trim();
        if (t) set.add(t);
      }
    }
    if (bankTopicFilter.trim()) set.add(bankTopicFilter.trim());
    return [...set].sort((a, b) => a.localeCompare(b, 'ru'));
  }, [providedBankItems, pickerItems, selectedItems, bankTopicFilter]);

  const bankSubjects = useMemo(() => {
    const set = new Set<string>(BANK_SUBJECT_SUGGESTIONS);
    for (const source of [providedBankItems ?? [], pickerItems, selectedItems]) {
      for (const item of source) {
        if (item.subject.trim()) set.add(item.subject.trim());
      }
    }
    if (bankSubjectFilter.trim()) set.add(bankSubjectFilter.trim());
    return [...set].sort((a, b) => a.localeCompare(b, 'ru'));
  }, [providedBankItems, pickerItems, selectedItems, bankSubjectFilter]);

  const hasPickerFilters = Boolean(
    bankSearch.trim() ||
      bankTopicFilter ||
      bankGradeFilter ||
      bankSubjectFilter ||
      bankTextbookFilter ||
      bankSectionFilter ||
      bankDiffFilter ||
      bankTagFilter.trim() ||
      bankVerifiedOnly,
  );

  const orderedStudents = useMemo(() => {
    const sorted = [...students].sort((a, b) => {
      if (targetStudentId) {
        if (a.id === targetStudentId) return -1;
        if (b.id === targetStudentId) return 1;
      }
      return a.fullName.localeCompare(b.fullName, 'ru');
    });
    const q = studentSearch.trim().toLowerCase();
    if (!q) return sorted;
    return sorted.filter((st) =>
      `${st.fullName} ${st.email} ${st.grade ?? ''}`.toLowerCase().includes(q),
    );
  }, [students, targetStudentId, studentSearch]);

  const totalMaxPoints = useMemo(
    () => selectedItems.reduce((sum, item) => sum + questionMaxPoints(item.question), 0),
    [selectedItems],
  );

  const toggleBankItem = (item: QuestionBankItem) => {
    setSelectedItems((prev) => {
      if (prev.some((existing) => existing.id === item.id)) {
        return prev.filter((existing) => existing.id !== item.id);
      }
      return [...prev, item];
    });
    setFormError(null);
  };

  const moveItem = (index: number, delta: -1 | 1) => {
    setSelectedItems((prev) => {
      const nextIndex = index + delta;
      if (nextIndex < 0 || nextIndex >= prev.length) return prev;
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(nextIndex, 0, moved);
      return next;
    });
  };

  const removeItem = (id: string) => {
    setSelectedItems((prev) => prev.filter((item) => item.id !== id));
  };

  const toggleStudent = (studentId: string) => {
    setSelectedStudentIds((prev) =>
      prev.includes(studentId) ? prev.filter((id) => id !== studentId) : [...prev, studentId],
    );
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setFormError(null);

    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setFormError('Укажите название домашней работы.');
      return;
    }
    if (trimmedTitle.length > 160) {
      setFormError('Название должно быть не длиннее 160 символов.');
      return;
    }
    if (selectedItems.length === 0) {
      setFormError('Выберите хотя бы одно задание из банка.');
      return;
    }
    if (selectedItems.length > 100) {
      setFormError('В одной домашней работе может быть не больше 100 заданий.');
      return;
    }
    if (countLeafQuestions(selectedItems) > 200) {
      setFormError('С учётом подзаданий в работе может быть не больше 200 пунктов.');
      return;
    }

    const attemptsNum = Number(maxAttempts);
    if (
      selectedStudentIds.length > 0 &&
      (!Number.isInteger(attemptsNum) || attemptsNum < 1 || attemptsNum > 50)
    ) {
      setFormError('Число попыток должно быть целым числом от 1 до 50.');
      return;
    }

    setSubmitting(true);
    try {
      let homeworkId = createdHomeworkId;
      if (!homeworkId) {
        setProgressText('Создаём шаблон домашней работы…');
        const questions = selectedItems.map((item, idx) =>
          buildHomeworkQuestion(item, idx, customNumbers[item.id]),
        );
        const trimmedDescription = description.trim();
        const isTest = effectiveFormat === 'test' && !selectedHasOpen;
        const hasAutoItems = selectedItems.some((item) => !itemHasOpenQuestion(item));
        const resolvedGradingMode: 'auto' | 'mixed' | 'manual' = isTest
          ? 'auto'
          : alwaysManualReview
            ? 'manual'
            : selectedHasOpen && hasAutoItems
              ? 'mixed'
              : selectedHasOpen
                ? 'manual'
                : 'mixed';
        const created = await publishHomework(
          '',
          {
            title: trimmedTitle,
            ...(trimmedDescription ? { description: trimmedDescription } : {}),
            questions,
            gradingMode: resolvedGradingMode,
            allowAttachments: !isTest,
          },
          'teacher',
        );
        if (!created.id) {
          throw new ApiError('Сервер вернул неожиданный ответ.', 500);
        }
        homeworkId = created.id;
        setCreatedHomeworkId(homeworkId);
      }

      const dueIso = toEndOfDayIso(dueDate);
      const createdAssignments: TeacherAssignment[] = [];
      const failedStudents: Array<{ id: string; name: string; message: string }> = [];
      let addedToPlan = false;

      if (selectedStudentIds.length > 0) {
        const nameById = new Map(students.map((st) => [st.id, st.fullName]));
        for (let i = 0; i < selectedStudentIds.length; i += 1) {
          const stId = selectedStudentIds[i];
          setProgressText(
            selectedStudentIds.length === 1
              ? 'Назначаем работу ученику…'
              : `Назначаем ученикам (${i + 1} из ${selectedStudentIds.length})…`,
          );
          try {
            const assignment = await createTeacherAssignment({
              studentId: stId,
              homeworkId,
              dueAt: dueIso,
              maxAttempts: attemptsNum,
              showAnswersAfterReview,
            });
            createdAssignments.push(assignment);

            if (targetStudentId && stId === targetStudentId && activePlan && addToPlan) {
              const maxOrder = activePlan.items.reduce(
                (acc, item) => Math.max(acc, item.sortOrder),
                0,
              );
              const added = await createPlanItem(activePlan.id, {
                kind: 'assignment',
                assignmentId: assignment.id,
                title: assignment.title || trimmedTitle,
                dueAt: dueIso,
                sortOrder: maxOrder + 10,
              })
                .then(() => true)
                .catch(() => false);
              if (added) addedToPlan = true;
            }
          } catch (err) {
            failedStudents.push({
              id: stId,
              name: nameById.get(stId) || 'Ученик',
              message: err instanceof ApiError ? err.message : 'ошибка запроса',
            });
          }
        }
      }

      if (failedStudents.length > 0) {
        if (createdAssignments.length > 0) {
          onCreated?.({
            homeworkId,
            title: trimmedTitle,
            assignments: createdAssignments,
            addedToPlan,
          });
        }
        setSelectedStudentIds(failedStudents.map((f) => f.id));
        const names = failedStudents.map((f) => `${f.name} (${f.message})`).join(', ');
        setFormError(
          `Шаблон работы создан, но не получилось назначить часть учеников: ${names}. Нажмите кнопку ниже, чтобы повторить отправку только для них.`,
        );
        return;
      }

      onCreated?.({
        homeworkId,
        title: trimmedTitle,
        assignments: createdAssignments,
        addedToPlan,
      });

      const assignedCount = createdAssignments.length;
      showToast({
        title:
          assignedCount > 0
            ? `Работа создана и назначена (${assignedCount} ${plural(assignedCount, ['ученику', 'ученикам', 'ученикам'])})`
            : 'Домашняя работа создана',
        description: trimmedTitle,
        type: 'success',
        timeout: 4000,
      });

      onOpenChange(false);
    } catch (err) {
      setFormError(
        err instanceof ApiError ? err.message : 'Не получилось создать домашнюю работу.',
      );
    } finally {
      setSubmitting(false);
      setProgressText(null);
    }
  };

  const targetStudent = targetStudentId
    ? students.find((st) => st.id === targetStudentId) ?? null
    : null;

  const submitButtonLabel = submitting
    ? progressText || 'Сохраняем…'
    : createdHomeworkId
      ? 'Повторить назначение'
      : selectedStudentIds.length > 0
        ? `Создать и назначить (${selectedStudentIds.length})`
        : 'Создать домашнюю работу';

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!submitting) onOpenChange(nextOpen);
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="teacher-dialog-backdrop" />
        <Dialog.Popup className="teacher-dialog-popup hw-builder-popup">
          <div className="hw-builder__head">
            <div className="hw-builder__head-copy">
              <Dialog.Title className="teacher-dialog-title">
                Собрать домашнюю работу из банка
              </Dialog.Title>
              <Dialog.Description className="teacher-dialog-text">
                {targetStudent
                  ? `Соберите набор задач и сразу назначьте работу ученику ${targetStudent.fullName}.`
                  : 'Настройте порядок задач, параметры проверки и при желании сразу назначьте работу ученикам.'}
              </Dialog.Description>
            </div>
            <Dialog.Close
              className="annotator-icon-btn"
              aria-label="Закрыть окно"
              disabled={submitting}
            >
              <X size={18} aria-hidden="true" />
            </Dialog.Close>
          </div>

          <form id={`${uid}-hw-builder-form`} className="hw-builder__body" onSubmit={handleSubmit}>
            {/* Metadata section */}
            <div className="hw-builder__section">
              <div className="field">
                <label className="field__label" htmlFor={`${uid}-title`}>
                  Название работы
                </label>
                <input
                  id={`${uid}-title`}
                  className="input"
                  type="text"
                  maxLength={160}
                  autoComplete="off"
                  disabled={submitting || createdHomeworkId !== null}
                  value={title}
                  placeholder="Например, Дроби и линейные уравнения…"
                  onChange={(event) => {
                    setTitle(event.target.value);
                    setFormError(null);
                  }}
                />
              </div>

              <div className="field">
                <label className="field__label" htmlFor={`${uid}-desc`}>
                  Описание (необязательно)
                </label>
                <textarea
                  id={`${uid}-desc`}
                  className="input split-comment-area hw-builder__desc"
                  rows={2}
                  disabled={submitting || createdHomeworkId !== null}
                  value={description}
                  placeholder="Краткая инструкция или примечание для ученика…"
                  onChange={(event) => setDescription(event.target.value)}
                />
              </div>

              <div className="field">
                <span className="field__label">Формат работы</span>
                <div className="hw-format-picker" role="group" aria-label="Формат домашней работы">
                  <button
                    type="button"
                    className={`hw-format-option${effectiveFormat === 'test' ? ' hw-format-option--active' : ''}`}
                    aria-pressed={effectiveFormat === 'test'}
                    disabled={submitting || createdHomeworkId !== null || selectedHasOpen}
                    onClick={() => {
                      setHomeworkFormat('test');
                      setFormatTouched(true);
                      setAlwaysManualReview(false);
                    }}
                  >
                    <span className="hw-format-option__title">Тест</span>
                    <span className="hw-format-option__desc">
                      Автопроверка без фото, ученик сразу видит результат
                    </span>
                  </button>
                  <button
                    type="button"
                    className={`hw-format-option${effectiveFormat === 'solution' ? ' hw-format-option--active' : ''}`}
                    aria-pressed={effectiveFormat === 'solution'}
                    disabled={submitting || createdHomeworkId !== null}
                    onClick={() => {
                      setHomeworkFormat('solution');
                      setFormatTouched(true);
                    }}
                  >
                    <span className="hw-format-option__title">С решением</span>
                    <span className="hw-format-option__desc">
                      Можно прикреплять фото, PDF и развёрнутые ответы
                    </span>
                  </button>
                </div>
                {selectedHasOpen ? (
                  <span className="meta hw-builder__field-hint">
                    Среди выбранных задач есть развёрнутый ответ — для него нужен формат «С решением».
                  </span>
                ) : effectiveFormat === 'solution' ? (
                  <label className="teacher-checkbox hw-builder__manual-check">
                    <input
                      type="checkbox"
                      checked={alwaysManualReview}
                      disabled={submitting || createdHomeworkId !== null}
                      onChange={(event) => setAlwaysManualReview(event.target.checked)}
                    />
                    <span>
                      Всегда отправлять на ручную проверку, даже если ученик не прикрепил фото
                    </span>
                  </label>
                ) : null}
              </div>
            </div>

            {/* Selected questions section */}
            <div className="hw-builder__section">
              <div className="hw-builder__section-head">
                <div>
                  <h4 className="hw-builder__section-title">
                    Задания в работе{' '}
                    <span className="meta num">
                      ({questionCountLabel(selectedItems.length)}
                      {selectedItems.length > 0 ? ` · до ${totalMaxPoints} б.` : ''})
                    </span>
                  </h4>
                </div>
                {createdHomeworkId === null ? (
                  <button
                    type="button"
                    className="btn btn--secondary teacher-btn-sm"
                    onClick={() => setShowBankPicker((v) => !v)}
                  >
                    {showBankPicker ? (
                      <>
                        <X size={15} aria-hidden="true" />
                        <span>Скрыть банк</span>
                      </>
                    ) : (
                      <>
                        <Plus size={15} aria-hidden="true" />
                        <span>Добавить из банка</span>
                      </>
                    )}
                  </button>
                ) : null}
              </div>

              {selectedItems.length === 0 ? (
                <div className="hw-builder__empty meta">
                  Отметьте нужные задачи в банке ниже — они появятся здесь по порядку.
                </div>
              ) : (
                <ol className="hw-builder__selected-list">
                  {selectedItems.map((item, idx) => {
                    const q = item.question;
                    const topic = (item.topic || q.topic || '').trim();
                    const subCount =
                      q.type === 'group' && Array.isArray(q.subquestions)
                        ? q.subquestions.length
                        : 0;
                    const textbookLabel = formatBankTextbookAttribution(item, textbooksById);
                    return (
                      <li key={item.id} className="hw-builder__selected-row">
                        {createdHomeworkId === null ? (
                          <input
                            type="text"
                            className="input num hw-builder__order-input"
                            maxLength={24}
                            placeholder={String(idx + 1)}
                            aria-label={`Номер задания ${idx + 1}`}
                            disabled={submitting}
                            value={customNumbers[item.id] ?? ''}
                            onChange={(event) => {
                              const val = event.target.value;
                              setCustomNumbers((prev) => ({ ...prev, [item.id]: val }));
                            }}
                          />
                        ) : (
                          <span className="hw-builder__order num" aria-hidden="true">
                            {customNumbers[item.id]?.trim() || idx + 1}
                          </span>
                        )}
                        <div className="hw-builder__selected-main">
                          <div className="hw-builder__selected-tags">
                            <span className="teacher-pill">
                              {QUESTION_TYPE_LABELS[q.type] ?? q.type}
                            </span>
                            {subCount > 0 ? (
                              <span className="teacher-pill num">
                                {subCount}{' '}
                                {plural(subCount, ['подзадание', 'подзадания', 'подзаданий'])}
                              </span>
                            ) : null}
                            {topic ? <span className="topic-tag">{topic}</span> : null}
                            {item.grade !== null ? (
                              <span className="teacher-pill num">{item.grade} кл.</span>
                            ) : null}
                            {textbookLabel ? (
                              <span className="bank-textbook-badge num">
                                <BookMarked size={12} aria-hidden="true" />
                                <span>{textbookLabel}</span>
                              </span>
                            ) : null}
                            {item.verified ? (
                              <span className="teacher-pill teacher-pill--verified">
                                <Check size={12} aria-hidden="true" />
                                <span>Проверено</span>
                              </span>
                            ) : null}
                            <span className="meta num">до {questionMaxPoints(q)} б.</span>
                          </div>
                          <div className="hw-builder__selected-prompt">
                            <MathText text={q.prompt} />
                          </div>
                        </div>
                        {createdHomeworkId === null ? (
                          <div className="hw-builder__selected-actions">
                            <button
                              type="button"
                              className="annotator-icon-btn"
                              aria-label={`Поднять задание ${idx + 1} выше`}
                              disabled={submitting || idx === 0}
                              onClick={() => moveItem(idx, -1)}
                            >
                              <ArrowUp size={15} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              className="annotator-icon-btn"
                              aria-label={`Опустить задание ${idx + 1} ниже`}
                              disabled={submitting || idx === selectedItems.length - 1}
                              onClick={() => moveItem(idx, 1)}
                            >
                              <ArrowDown size={15} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              className="annotator-item__delete"
                              aria-label={`Убрать задание ${idx + 1} из работы`}
                              disabled={submitting}
                              onClick={() => removeItem(item.id)}
                            >
                              <Trash2 size={15} aria-hidden="true" />
                            </button>
                          </div>
                        ) : null}
                      </li>
                    );
                  })}
                </ol>
              )}

              {/* Embedded searchable, server-filtered, paginated bank picker */}
              {showBankPicker && createdHomeworkId === null ? (
                <div className="hw-builder__picker" aria-label="Выбор заданий из банка">
                  <div className="hw-builder__picker-controls">
                    <div className="teacher-search-wrap hw-builder__picker-search">
                      <Search size={16} className="teacher-search-icon" aria-hidden="true" />
                      <label className="sr-only" htmlFor={`${uid}-picker-search`}>
                        Поиск заданий в банке
                      </label>
                      <input
                        id={`${uid}-picker-search`}
                        className="input teacher-search-input"
                        type="search"
                        autoComplete="off"
                        value={bankSearch}
                        placeholder="Поиск по условию, теме или тегу…"
                        onChange={(event) => setBankSearch(event.target.value)}
                      />
                    </div>

                    <AppSelect
                      className="teacher-select hw-builder__picker-compact"
                      ariaLabel="Фильтр банка по классу"
                      value={bankGradeFilter}
                      onValueChange={setBankGradeFilter}
                      options={[
                        { value: '', label: 'Все классы' },
                        ...BANK_GRADES.map((g) => ({
                          value: String(g),
                          label: `${g} класс`,
                        })),
                      ]}
                    />

                    <AppSelect
                      className="teacher-select hw-builder__picker-topic"
                      ariaLabel="Фильтр банка по предмету"
                      value={bankSubjectFilter}
                      onValueChange={setBankSubjectFilter}
                      options={[
                        { value: '', label: 'Все предметы' },
                        ...bankSubjects.map((subj) => ({
                          value: subj,
                          label: subj,
                        })),
                      ]}
                    />

                    {bankTopics.length > 0 ? (
                      <AppSelect
                        className="teacher-select hw-builder__picker-topic"
                        ariaLabel="Фильтр банка по теме"
                        value={bankTopicFilter}
                        onValueChange={setBankTopicFilter}
                        options={[
                          { value: '', label: 'Все темы' },
                          ...bankTopics.map((topic) => ({
                            value: topic,
                            label: topic,
                          })),
                        ]}
                      />
                    ) : null}

                    <AppSelect
                      className="teacher-select hw-builder__picker-compact"
                      ariaLabel="Фильтр банка по сложности"
                      value={bankDiffFilter}
                      onValueChange={setBankDiffFilter}
                      options={[
                        { value: '', label: 'Сложность' },
                        ...[1, 2, 3, 4, 5].map((lvl) => ({
                          value: String(lvl),
                          label: DIFFICULTY_LABELS[lvl],
                        })),
                      ]}
                    />
                  </div>

                  <div className="hw-builder__picker-secondary">
                    {textbooks.length > 0 ? (
                      <AppSelect
                        className="teacher-select hw-builder__picker-textbook"
                        ariaLabel="Фильтр банка по учебнику"
                        value={bankTextbookFilter}
                        onValueChange={(nextValue) => {
                          setBankTextbookFilter(nextValue);
                          setBankSectionFilter('');
                        }}
                        options={[
                          { value: '', label: 'Все учебники' },
                          ...textbooks.map((tb) => ({
                            value: tb.id,
                            label: formatTextbookSelectLabel(tb),
                          })),
                        ]}
                      />
                    ) : null}

                    {bankTextbookFilter &&
                    (sectionsLoading || textbookSections.length > 0 || bankSectionFilter) ? (
                      <AppSelect
                        className="teacher-select hw-builder__picker-section"
                        ariaLabel="Параграф или раздел учебника"
                        value={bankSectionFilter}
                        onValueChange={setBankSectionFilter}
                        options={[
                          {
                            value: '',
                            label: sectionsLoading ? 'Загружаем параграфы…' : 'Все параграфы',
                          },
                          ...textbookSections.map((sec) => ({
                            value: sec.sectionRef,
                            label: `${sec.sectionRef} (${sec.questionCount})`,
                          })),
                          ...(bankSectionFilter &&
                          !textbookSections.some((sec) => sec.sectionRef === bankSectionFilter)
                            ? [{ value: bankSectionFilter, label: bankSectionFilter }]
                            : []),
                        ]}
                      />
                    ) : null}

                    <input
                      className="input teacher-input-compact hw-builder__picker-tag"
                      type="text"
                      autoComplete="off"
                      aria-label="Фильтр банка по тегу"
                      value={bankTagFilter}
                      placeholder="Тег (ОГЭ, ЕГЭ…)"
                      onChange={(event) => setBankTagFilter(event.target.value)}
                    />

                    <label className="teacher-checkbox bank-verified-toggle">
                      <input
                        type="checkbox"
                        checked={bankVerifiedOnly}
                        onChange={(event) => setBankVerifiedOnly(event.target.checked)}
                      />
                      <span>Только проверенные</span>
                    </label>

                    {hasPickerFilters ? (
                      <button
                        type="button"
                        className="btn btn--quiet teacher-btn-sm"
                        onClick={() => {
                          setBankSearch('');
                          setBankTopicFilter('');
                          setBankGradeFilter('');
                          setBankSubjectFilter('');
                          setBankTextbookFilter('');
                          setBankSectionFilter('');
                          setBankDiffFilter('');
                          setBankTagFilter('');
                          setBankVerifiedOnly(false);
                        }}
                      >
                        Сбросить
                      </button>
                    ) : null}
                  </div>

                  {bankLoading && pickerItems.length === 0 ? (
                    <p className="meta" role="status">
                      Загружаем банк заданий…
                    </p>
                  ) : bankError && pickerItems.length === 0 ? (
                    <div className="notice notice--error" role="alert">
                      {bankError}
                    </div>
                  ) : pickerItems.length === 0 ? (
                    <p className="meta">
                      {hasPickerFilters
                        ? 'По выбранным фильтрам задач не найдено.'
                        : 'В банке пока нет заданий. Добавьте задачи во вкладке «Курсы и банк».'}
                    </p>
                  ) : (
                    <>
                      <ul className="hw-builder__picker-list">
                        {pickerItems.map((item) => {
                          const checked = selectedIdSet.has(item.id);
                          const q = item.question;
                          const topic = (item.topic || q.topic || '').trim();
                          const subCount =
                            q.type === 'group' && Array.isArray(q.subquestions)
                              ? q.subquestions.length
                              : 0;
                          const textbookLabel = formatBankTextbookAttribution(item, textbooksById);
                          return (
                            <li key={item.id} className="hw-builder__picker-item">
                              <label
                                className={`hw-builder__picker-row${checked ? ' hw-builder__picker-row--checked' : ''}`}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  disabled={submitting}
                                  onChange={() => toggleBankItem(item)}
                                />
                                <div className="hw-builder__picker-copy">
                                  <div className="hw-builder__selected-tags">
                                    <span className="teacher-pill">
                                      {QUESTION_TYPE_LABELS[q.type] ?? q.type}
                                    </span>
                                    {subCount > 0 ? (
                                      <span className="teacher-pill num">
                                        {subCount}{' '}
                                        {plural(subCount, [
                                          'подзадание',
                                          'подзадания',
                                          'подзаданий',
                                        ])}
                                      </span>
                                    ) : null}
                                    {topic ? <span className="topic-tag">{topic}</span> : null}
                                    {item.grade !== null ? (
                                      <span className="teacher-pill num">{item.grade} кл.</span>
                                    ) : null}
                                    {item.subject ? (
                                      <span className="teacher-pill">{item.subject}</span>
                                    ) : null}
                                    {textbookLabel ? (
                                      <span className="bank-textbook-badge num">
                                        <BookMarked size={12} aria-hidden="true" />
                                        <span>{textbookLabel}</span>
                                      </span>
                                    ) : null}
                                    {item.verified ? (
                                      <span className="teacher-pill teacher-pill--verified">
                                        <Check size={12} aria-hidden="true" />
                                        <span>Проверено</span>
                                      </span>
                                    ) : null}
                                    <span className="meta num">
                                      Сложность {item.difficulty}/5 · до {questionMaxPoints(q)} б.
                                    </span>
                                  </div>
                                  <div className="hw-builder__picker-prompt">
                                    <MathText text={q.prompt} />
                                  </div>
                                  {Array.isArray(item.tags) && item.tags.length > 0 ? (
                                    <div className="bank-meta-pills">
                                      {item.tags.slice(0, 4).map((tag) => (
                                        <span key={tag} className="bank-tag-pill">
                                          {tag}
                                        </span>
                                      ))}
                                      {item.tags.length > 4 ? (
                                        <span className="bank-tag-pill num">
                                          +{item.tags.length - 4}
                                        </span>
                                      ) : null}
                                    </div>
                                  ) : null}
                                </div>
                              </label>
                            </li>
                          );
                        })}
                      </ul>

                      <div className="bank-pagination bank-pagination--compact">
                        <span className="meta num">
                          Показано {pickerItems.length} из {pickerTotal}
                        </span>
                        {pickerItems.length < pickerTotal ? (
                          <button
                            type="button"
                            className="btn btn--secondary teacher-btn-sm"
                            disabled={bankLoadingMore}
                            onClick={() => void handleLoadMorePicker()}
                          >
                            {bankLoadingMore ? 'Загружаем…' : 'Показать ещё'}
                          </button>
                        ) : null}
                      </div>
                    </>
                  )}
                </div>
              ) : null}
            </div>

            {/* Optional immediate assignment section */}
            <div className="hw-builder__section">
              <div className="hw-builder__section-head">
                <div>
                  <h4 className="hw-builder__section-title">Назначить ученикам сразу</h4>
                  <p className="meta">
                    Можно оставить список пустым — тогда сохранится только шаблон домашней работы.
                  </p>
                </div>
                {students.length > 0 ? (
                  <span className="teacher-pill num">
                    Выбрано: {selectedStudentIds.length}
                  </span>
                ) : null}
              </div>

              {studentsLoading && students.length === 0 ? (
                <p className="meta" role="status">
                  Загружаем список учеников…
                </p>
              ) : studentsError && students.length === 0 ? (
                <p className="meta">{studentsError}</p>
              ) : students.length === 0 ? (
                <p className="meta">
                  Привязанных учеников пока нет — создадим шаблон работы, а назначить его можно
                  позже.
                </p>
              ) : (
                <>
                  {students.length > 6 ? (
                    <div className="teacher-search-wrap hw-builder__student-search">
                      <Search size={16} className="teacher-search-icon" aria-hidden="true" />
                      <label className="sr-only" htmlFor={`${uid}-student-search`}>
                        Поиск ученика
                      </label>
                      <input
                        id={`${uid}-student-search`}
                        className="input teacher-search-input"
                        type="search"
                        autoComplete="off"
                        value={studentSearch}
                        placeholder="Найти ученика по имени или email…"
                        onChange={(event) => setStudentSearch(event.target.value)}
                      />
                    </div>
                  ) : null}

                  <ul className="hw-builder__student-list" aria-label="Выбор учеников для назначения">
                    {orderedStudents.map((student) => {
                      const checked = selectedStudentIds.includes(student.id);
                      const isTarget = student.id === targetStudentId;
                      return (
                        <li key={student.id}>
                          <label
                            className={`hw-builder__student-row${checked ? ' hw-builder__student-row--checked' : ''}`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={submitting}
                              onChange={() => toggleStudent(student.id)}
                            />
                            <span className="hw-builder__student-info">
                              <span className="hw-builder__student-name">
                                {student.fullName}
                                {student.grade ? (
                                  <span className="meta"> · {student.grade}</span>
                                ) : null}
                              </span>
                              <span className="meta" translate="no">
                                {student.email}
                              </span>
                            </span>
                            {isTarget ? (
                              <span className="teacher-pill teacher-pill--accent">
                                текущий ученик
                              </span>
                            ) : null}
                          </label>
                        </li>
                      );
                    })}
                  </ul>

                  {selectedStudentIds.length > 0 ? (
                    <div className="hw-builder__assign-options">
                      <div className="teacher-form-row">
                        <div className="field field--date">
                          <label className="field__label" htmlFor={`${uid}-due-date`}>
                            Срок сдачи
                          </label>
                          <DatePicker
                            id={`${uid}-due-date`}
                            value={dueDate}
                            disabled={submitting}
                            onChange={setDueDate}
                          />
                        </div>

                        <div className="field field--narrow">
                          <label className="field__label" htmlFor={`${uid}-attempts`}>
                            Попыток
                          </label>
                          <input
                            id={`${uid}-attempts`}
                            className="input num"
                            type="number"
                            min={1}
                            max={50}
                            disabled={submitting}
                            value={maxAttempts}
                            onChange={(event) => setMaxAttempts(event.target.value)}
                          />
                        </div>
                      </div>

                      <div className="teacher-checkbox-group">
                        <label className="teacher-checkbox">
                          <input
                            type="checkbox"
                            checked={showAnswersAfterReview}
                            disabled={submitting}
                            onChange={(event) => setShowAnswersAfterReview(event.target.checked)}
                          />
                          <span>Показывать правильные ответы после проверки</span>
                        </label>

                        {targetStudentId &&
                        activePlan &&
                        selectedStudentIds.includes(targetStudentId) ? (
                          <label className="teacher-checkbox">
                            <input
                              type="checkbox"
                              checked={addToPlan}
                              disabled={submitting}
                              onChange={(event) => setAddToPlan(event.target.checked)}
                            />
                            <span>Добавить в активный план «{activePlan.title}»</span>
                          </label>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </>
              )}
            </div>

            {formError ? (
              <div className="notice notice--error" role="alert">
                {formError}
              </div>
            ) : null}
          </form>

          <div className="hw-builder__foot">
            <span className="meta num">
              {selectedItems.length > 0
                ? `${questionCountLabel(selectedItems.length)} · до ${totalMaxPoints} б.`
                : 'Задания не выбраны'}
            </span>
            <div className="teacher-dialog-actions">
              <Dialog.Close className="btn btn--secondary" disabled={submitting}>
                Отмена
              </Dialog.Close>
              <button
                type="submit"
                form={`${uid}-hw-builder-form`}
                className="btn"
                disabled={submitting || selectedItems.length === 0 || !title.trim()}
              >
                <ListPlus size={16} aria-hidden="true" />
                <span>{submitButtonLabel}</span>
              </button>
            </div>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
