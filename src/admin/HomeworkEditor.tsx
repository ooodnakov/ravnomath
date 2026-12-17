import { useEffect, useId, useState } from 'react';
import { Tabs } from '@base-ui/react/tabs';
import { ArrowLeft, Plus } from 'lucide-react';
import { showToast } from '../components/AppToaster';
import { ApiError, publishHomework, updateHomework } from '../api';
import type { ContentApiMode } from '../api';
import { EXAMPLE_HOMEWORK, HomeworkJsonTab } from '../components/question-editor/HomeworkJsonTab';
import { HomeworkMetaFields } from '../components/question-editor/HomeworkMetaFields';
import { HomeworkQuestionCard } from '../components/question-editor/HomeworkQuestionCard';
import {
  MAX_SUBQUESTIONS,
  buildHomeworkPayload,
  createLeafDraft,
  createQuestionDraft,
  homeworkToDrafts,
} from '../components/question-editor/questionDraftModel';
import type {
  LeafDraft,
  PublishBody,
  QuestionDraft,
} from '../components/question-editor/questionDraftModel';
import { resolveHomeworkFormat } from '../questions';
import type { HomeworkFormat } from '../questions';
import type { AdminHomeworkRow } from '../types';
import './editor.css';

export { homeworkToDrafts };

const GENERIC_PUBLISH_ERROR = 'Не получилось опубликовать работу. Попробуйте ещё раз.';
const GENERIC_SAVE_ERROR = 'Не получилось сохранить работу. Попробуйте ещё раз.';

export interface HomeworkEditorProps {
  secret: string;
  topics: string[];
  apiMode?: ContentApiMode;
  initialHomework?: AdminHomeworkRow | null;
  onCancel?: () => void;
  onSaved?: (homework?: AdminHomeworkRow) => void;
  onPublished?: () => void;
}

export function HomeworkEditor({
  secret,
  topics,
  apiMode = 'admin',
  initialHomework = null,
  onCancel,
  onSaved,
  onPublished,
}: HomeworkEditorProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const topicsListId = `${uid}-topics`;
  const isEditing = Boolean(initialHomework);
  const showHeader = Boolean(onCancel || initialHomework);

  const [initialState] = useState(() => ({
    title: initialHomework ? initialHomework.data.title || initialHomework.title || '' : '',
    description: initialHomework ? (initialHomework.data.description ?? '') : '',
    drafts: initialHomework ? homeworkToDrafts(initialHomework.data) : [createQuestionDraft()],
    homeworkFormat: initialHomework
      ? resolveHomeworkFormat({
          gradingMode: initialHomework.grading_mode ?? initialHomework.data.gradingMode,
          allowAttachments:
            initialHomework.data.allowAttachments ?? initialHomework.allow_attachments,
          questions: initialHomework.data.questions,
        })
      : ('test' as HomeworkFormat),
    alwaysManualReview: initialHomework
      ? (initialHomework.grading_mode ?? initialHomework.data.gradingMode) === 'manual'
      : false,
    jsonText: initialHomework ? JSON.stringify(initialHomework.data, null, 2) : '',
  }));

  const [title, setTitle] = useState(initialState.title);
  const [description, setDescription] = useState(initialState.description);
  const [drafts, setDrafts] = useState<QuestionDraft[]>(initialState.drafts);
  const [homeworkFormat, setHomeworkFormat] = useState<HomeworkFormat>(initialState.homeworkFormat);
  const [alwaysManualReview, setAlwaysManualReview] = useState<boolean>(
    initialState.alwaysManualReview,
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);

  const [jsonText, setJsonText] = useState(initialState.jsonText);
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [isDirty, setIsDirty] = useState(false);

  const markDirty = () => {
    setIsDirty((prev) => (prev ? prev : true));
  };

  useEffect(() => {
    if (!isDirty || publishing) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isDirty, publishing]);

  const clearError = (key: string) => {
    setErrors((current) => {
      if (!(key in current)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  };

  const updateDraft = (key: string, patch: Partial<QuestionDraft>) => {
    setDrafts((current) =>
      current.map((draft) => (draft.key === key ? { ...draft, ...patch } : draft)),
    );
    markDirty();
  };

  const updateDraftLeaf = (key: string, updater: (leaf: LeafDraft) => LeafDraft) => {
    setDrafts((current) =>
      current.map((draft) => {
        if (draft.key !== key || draft.type === 'group') return draft;
        const nextLeaf = updater({ ...draft, type: draft.type });
        return { ...draft, ...nextLeaf };
      }),
    );
    markDirty();
  };

  const updateSubLeaf = (
    groupKey: string,
    subKey: string,
    updater: (leaf: LeafDraft) => LeafDraft,
  ) => {
    setDrafts((current) =>
      current.map((draft) => {
        if (draft.key !== groupKey) return draft;
        return {
          ...draft,
          subquestions: draft.subquestions.map((sub) =>
            sub.key === subKey ? updater(sub) : sub,
          ),
        };
      }),
    );
    markDirty();
  };

  const addSubquestion = (groupKey: string) => {
    setDrafts((current) =>
      current.map((draft) => {
        if (draft.key !== groupKey || draft.subquestions.length >= MAX_SUBQUESTIONS) return draft;
        const lastType = draft.subquestions[draft.subquestions.length - 1]?.type ?? 'number';
        return {
          ...draft,
          subquestions: [...draft.subquestions, createLeafDraft(lastType)],
        };
      }),
    );
    markDirty();
  };

  const removeSubquestion = (groupKey: string, subKey: string) => {
    setDrafts((current) =>
      current.map((draft) => {
        if (draft.key !== groupKey || draft.subquestions.length <= 1) return draft;
        return {
          ...draft,
          subquestions: draft.subquestions.filter((sub) => sub.key !== subKey),
        };
      }),
    );
    setErrors({});
    markDirty();
  };

  const addQuestion = () => {
    setDrafts((current) => [...current, createQuestionDraft()]);
    setErrors({});
    setFormError(null);
    markDirty();
  };

  const removeQuestion = (key: string) => {
    setDrafts((current) =>
      current.length <= 1 ? current : current.filter((draft) => draft.key !== key),
    );
    setErrors({});
    setFormError(null);
    markDirty();
  };

  const resetConstructor = () => {
    setTitle('');
    setDescription('');
    setDrafts([createQuestionDraft()]);
    setHomeworkFormat('test');
    setAlwaysManualReview(false);
    setErrors({});
    setFormError(null);
    setIsDirty(false);
  };

  const draftsHaveOpen = drafts.some((draft) =>
    draft.type === 'group'
      ? draft.subquestions.some((sub) => sub.type === 'open')
      : draft.type === 'open',
  );
  const effectiveFormat: HomeworkFormat = draftsHaveOpen ? 'solution' : homeworkFormat;

  const buildPayload = (): PublishBody | null => {
    const initialModuleId =
      initialHomework?.data.moduleId !== undefined
        ? initialHomework.data.moduleId
        : initialHomework?.module_id;
    const res = buildHomeworkPayload({
      title,
      description,
      drafts,
      effectiveFormat,
      alwaysManualReview,
      initialModuleId,
    });
    if (!res.ok) {
      setErrors(res.errors);
      return null;
    }
    setErrors({});
    return res.payload;
  };

  const handlePublish = async () => {
    if (publishing) return;
    setFormError(null);

    const payload = buildPayload();
    if (!payload) return;

    setPublishing(true);
    try {
      if (isEditing && initialHomework) {
        const response = await updateHomework(secret, initialHomework.id, payload, apiMode);
        setIsDirty(false);
        showToast({ title: 'Работа сохранена', type: 'success', timeout: 4000 });
        onSaved?.(response.homework);
        onPublished?.();
      } else {
        const response = await publishHomework(secret, payload, apiMode);
        showToast({ title: 'Работа опубликована', type: 'success', timeout: 4000 });
        if (!onCancel) {
          resetConstructor();
        } else {
          setIsDirty(false);
        }
        onSaved?.(response.homework);
        onPublished?.();
      }
    } catch (error) {
      setFormError(
        error instanceof ApiError && error.message
          ? error.message
          : isEditing
            ? GENERIC_SAVE_ERROR
            : GENERIC_PUBLISH_ERROR,
      );
    } finally {
      setPublishing(false);
    }
  };

  const handleLoadExample = () => {
    setJsonText(JSON.stringify(EXAMPLE_HOMEWORK, null, 2));
    setJsonError(null);
    markDirty();
  };

  const handleJsonPublish = async () => {
    if (publishing) return;
    setJsonError(null);

    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonText);
    } catch (error) {
      const detail = error instanceof Error ? error.message : '';
      setJsonError(detail ? `JSON содержит ошибку. ${detail}` : 'JSON содержит ошибку.');
      return;
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      setJsonError('JSON должен содержать объект работы.');
      return;
    }

    setPublishing(true);
    try {
      if (isEditing && initialHomework) {
        const response = await updateHomework(secret, initialHomework.id, parsed, apiMode);
        setIsDirty(false);
        showToast({ title: 'Работа сохранена', type: 'success', timeout: 4000 });
        setJsonError(null);
        onSaved?.(response.homework);
        onPublished?.();
      } else {
        const response = await publishHomework(secret, parsed, apiMode);
        showToast({ title: 'Работа опубликована', type: 'success', timeout: 4000 });
        if (!onCancel) {
          setJsonText('');
          setIsDirty(false);
        } else {
          setIsDirty(false);
        }
        setJsonError(null);
        onSaved?.(response.homework);
        onPublished?.();
      }
    } catch (error) {
      setJsonError(
        error instanceof ApiError && error.message
          ? error.message
          : isEditing
            ? GENERIC_SAVE_ERROR
            : GENERIC_PUBLISH_ERROR,
      );
    } finally {
      setPublishing(false);
    }
  };

  const errorCount = Object.keys(errors).length;
  const submitLabel = publishing
    ? isEditing
      ? 'Сохраняем…'
      : 'Публикуем…'
    : isEditing
      ? 'Сохранить'
      : 'Опубликовать';

  return (
    <div className={showHeader ? 'editor editor--managed' : 'editor'}>
      {showHeader ? (
        <div className="editor__top">
          {onCancel ? (
            <button
              type="button"
              className="btn btn--quiet editor__back"
              onClick={onCancel}
              disabled={publishing}
            >
              <ArrowLeft size={17} aria-hidden="true" />
              Все задания
            </button>
          ) : null}
          <h2 className="editor__heading">
            {isEditing ? 'Редактирование работы' : 'Новая работа'}
          </h2>
        </div>
      ) : (
        <h2 className="sr-only">
          {isEditing ? 'Редактирование работы' : 'Конструктор домашней работы'}
        </h2>
      )}

      <Tabs.Root defaultValue="constructor">
        <Tabs.List className="editor-modes" aria-label="Режим редактирования">
          <Tabs.Tab className="editor-mode" value="constructor">
            Конструктор
          </Tabs.Tab>
          <Tabs.Tab className="editor-mode" value="json">
            JSON
          </Tabs.Tab>
        </Tabs.List>

        <datalist id={topicsListId}>
          {topics.map((topic, index) => (
            <option key={`${topic}-${index}`} value={topic} />
          ))}
        </datalist>

        <Tabs.Panel className="sheet editor-panel" value="constructor">
          <HomeworkMetaFields
            uid={uid}
            title={title}
            description={description}
            titleError={errors.title}
            effectiveFormat={effectiveFormat}
            draftsHaveOpen={draftsHaveOpen}
            alwaysManualReview={alwaysManualReview}
            onTitleChange={(value) => {
              setTitle(value);
              clearError('title');
              markDirty();
            }}
            onDescriptionChange={(value) => {
              setDescription(value);
              markDirty();
            }}
            onSelectFormat={(format) => {
              setHomeworkFormat(format);
              if (format === 'test') setAlwaysManualReview(false);
              markDirty();
            }}
            onAlwaysManualReviewChange={(checked) => {
              setAlwaysManualReview(checked);
              markDirty();
            }}
          />

          <hr className="editor-rule" />

          {errorCount > 0 ? (
            <div className="notice notice--error editor-summary" role="alert">
              Проверьте выделенные поля.
            </div>
          ) : null}

          <ol className="editor-questions">
            {drafts.map((draft, index) => (
              <HomeworkQuestionCard
                key={draft.key}
                draft={draft}
                index={index}
                canRemove={drafts.length > 1}
                topicsListId={topicsListId}
                errors={errors}
                onUpdateDraft={(patch) => updateDraft(draft.key, patch)}
                onUpdateLeaf={(updater) => updateDraftLeaf(draft.key, updater)}
                onUpdateSubLeaf={(subKey, updater) => updateSubLeaf(draft.key, subKey, updater)}
                onAddSubquestion={() => addSubquestion(draft.key)}
                onRemoveSubquestion={(subKey) => removeSubquestion(draft.key, subKey)}
                onRemoveQuestion={() => removeQuestion(draft.key)}
                onClearError={clearError}
                onClearAllErrors={() => setErrors({})}
              />
            ))}
          </ol>

          <div className="editor-add">
            <button className="btn btn--secondary" type="button" onClick={addQuestion}>
              <Plus size={16} aria-hidden="true" />
              Добавить задание
            </button>
          </div>

          {formError ? (
            <div className="notice notice--error editor-summary" role="alert">
              {formError}
            </div>
          ) : null}

          <div className="editor-publish">
            <button
              className="btn"
              type="button"
              onClick={() => void handlePublish()}
              disabled={publishing}
            >
              {submitLabel}
            </button>
            {onCancel ? (
              <button
                className="btn btn--secondary"
                type="button"
                onClick={onCancel}
                disabled={publishing}
              >
                Отмена
              </button>
            ) : null}
          </div>
        </Tabs.Panel>

        <HomeworkJsonTab
          uid={uid}
          jsonText={jsonText}
          jsonError={jsonError}
          publishing={publishing}
          isEditing={isEditing}
          submitLabel={submitLabel}
          onJsonChange={(nextText) => {
            setJsonText(nextText);
            if (jsonError) setJsonError(null);
            markDirty();
          }}
          onPublish={() => void handleJsonPublish()}
          onLoadExample={handleLoadExample}
          onCancel={onCancel}
        />
      </Tabs.Root>
    </div>
  );
}
