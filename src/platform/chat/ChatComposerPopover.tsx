import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  ClipboardList,
  FileCheck,
  MessageSquareText,
  PenTool,
} from 'lucide-react';
import { fetchComposerEntities, fetchMentionCandidates } from '../chatApi';
import type {
  ChatComposerEntity,
  ChatContextRef,
  ChatContextRefType,
  ChatMentionCandidate,
} from '../chatApi';
import {
  CHAT_QUICK_TEMPLATES,
  formatPeerSubtitle,
  getInitials,
} from './chatFormat';
import type { ChatQuickTemplate, ComposerTrigger, SlashCategory } from './chatFormat';

const SLASH_CATEGORIES: ReadonlyArray<{ id: SlashCategory; label: string }> = [
  { id: 'all', label: 'Все' },
  { id: 'lesson', label: 'Уроки' },
  { id: 'assignment', label: 'Задания' },
  { id: 'exam_variant', label: 'Варианты' },
  { id: 'whiteboard', label: 'Доски' },
  { id: 'template', label: 'Шаблоны' },
];

export type ComposerPopoverItem =
  | { kind: 'mention'; key: string; candidate: ChatMentionCandidate }
  | { kind: 'entity'; key: string; entity: ChatComposerEntity }
  | { kind: 'template'; key: string; template: ChatQuickTemplate };

function renderEntityIcon(type: ChatContextRefType) {
  switch (type) {
    case 'lesson':
      return <BookOpen size={15} aria-hidden="true" />;
    case 'assignment':
    case 'submission':
      return <ClipboardList size={15} aria-hidden="true" />;
    case 'exam_variant':
      return <FileCheck size={15} aria-hidden="true" />;
    case 'whiteboard':
      return <PenTool size={15} aria-hidden="true" />;
  }
}

export interface ChatComposerPopoverProps {
  trigger: ComposerTrigger;
  peerId: string | null;
  groupId: string | null;
  isStaff: boolean;
  activeIndex: number;
  onActiveIndexChange: (index: number) => void;
  onItemsChange: (items: ComposerPopoverItem[]) => void;
  onSelectMention: (candidate: ChatMentionCandidate) => void;
  onSwitchToPeer: (peerId: string) => void;
  onSelectEntity: (contextRef: ChatContextRef) => void;
  onSelectTemplate: (template: ChatQuickTemplate) => void;
  onClose: () => void;
}

export function ChatComposerPopover({
  trigger,
  peerId,
  groupId,
  isStaff,
  activeIndex,
  onActiveIndexChange,
  onItemsChange,
  onSelectMention,
  onSwitchToPeer,
  onSelectEntity,
  onSelectTemplate,
}: ChatComposerPopoverProps) {
  const listId = useId();
  const [manualCategory, setManualCategory] = useState<SlashCategory>('all');
  const [mentions, setMentions] = useState<ChatMentionCandidate[]>([]);
  const [entities, setEntities] = useState<ChatComposerEntity[]>([]);
  const [loading, setLoading] = useState(false);

  const onItemsChangeRef = useRef(onItemsChange);
  onItemsChangeRef.current = onItemsChange;

  const activeCategory: SlashCategory =
    trigger.kind === 'slash' && trigger.categoryFilter ? trigger.categoryFilter : manualCategory;

  // Reset manual category when switching trigger kind.
  useEffect(() => {
    if (trigger.kind === 'slash' && trigger.categoryFilter) {
      setManualCategory(trigger.categoryFilter);
    }
  }, [trigger.kind, trigger.kind === 'slash' ? trigger.categoryFilter : null]);

  // Fetch mention candidates when `@` trigger is active.
  useEffect(() => {
    if (trigger.kind !== 'mention') {
      setMentions([]);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    const timer = window.setTimeout(() => {
      void fetchMentionCandidates(
        {
          q: trigger.query.trim(),
          ...(groupId ? { groupId } : peerId ? { peerId } : {}),
        },
        controller.signal,
      )
        .then((list) => {
          if (controller.signal.aborted) return;
          setMentions(list);
          setLoading(false);
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          setMentions([]);
          setLoading(false);
        });
    }, 120);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [trigger.kind, trigger.kind === 'mention' ? trigger.query : '', peerId, groupId]);

  // Fetch slash entities when `/` trigger is active (unless strictly `template`).
  const slashSearchQuery = trigger.kind === 'slash' ? trigger.searchQuery : '';
  useEffect(() => {
    if (trigger.kind !== 'slash' || activeCategory === 'template') {
      setEntities([]);
      if (trigger.kind === 'slash') setLoading(false);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    const timer = window.setTimeout(() => {
      void fetchComposerEntities(
        {
          q: slashSearchQuery,
          type: activeCategory === 'all' ? undefined : activeCategory,
          ...(groupId ? { groupId } : peerId ? { peerId } : {}),
          limit: 12,
        },
        controller.signal,
      )
        .then((list) => {
          if (controller.signal.aborted) return;
          setEntities(list);
          setLoading(false);
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          setEntities([]);
          setLoading(false);
        });
    }, 120);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [trigger.kind, slashSearchQuery, activeCategory, peerId, groupId]);

  const filteredTemplates = useMemo(() => {
    if (trigger.kind !== 'slash') return [];
    if (activeCategory !== 'all' && activeCategory !== 'template') return [];
    const q = trigger.searchQuery.trim().toLowerCase();
    return CHAT_QUICK_TEMPLATES.filter((tpl) => {
      if (tpl.teacherOnly && !isStaff) return false;
      if (!q) return true;
      return tpl.title.toLowerCase().includes(q) || tpl.text.toLowerCase().includes(q);
    });
  }, [trigger, activeCategory, isStaff]);

  const items = useMemo<ComposerPopoverItem[]>(() => {
    if (trigger.kind === 'mention') {
      return mentions.map((candidate) => ({
        kind: 'mention',
        key: `mention:${candidate.id}`,
        candidate,
      }));
    }
    const entityItems: ComposerPopoverItem[] = entities.map((entity) => ({
      kind: 'entity',
      key: `entity:${entity.type}:${entity.id}`,
      entity,
    }));
    const templateItems: ComposerPopoverItem[] = filteredTemplates.map((template) => ({
      kind: 'template',
      key: `template:${template.id}`,
      template,
    }));
    if (activeCategory === 'template') return templateItems;
    return [...entityItems, ...templateItems];
  }, [trigger.kind, mentions, entities, filteredTemplates, activeCategory]);

  useEffect(() => {
    onItemsChangeRef.current(items);
  }, [items]);

  const activeItem = items[activeIndex] ?? null;

  return (
    <div
      className="chat-popover"
      role="region"
      aria-label={trigger.kind === 'mention' ? 'Упоминания участников' : 'Вставка материала или шаблона'}
    >
      {trigger.kind === 'slash' ? (
        <div className="chat-popover__tabs" role="tablist" aria-label="Категории вставки">
          {SLASH_CATEGORIES.map((cat) => {
            const isSelected = activeCategory === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                className="chat-popover__tab"
                data-active={isSelected || undefined}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setManualCategory(cat.id);
                  onActiveIndexChange(0);
                }}
              >
                {cat.label}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="chat-popover__head">
          <span className="chat-popover__head-label">Упомянуть участника</span>
          <span className="chat-popover__head-hint">↑↓ и Enter</span>
        </div>
      )}

      <div
        id={listId}
        className="chat-popover__list"
        role="listbox"
        aria-activedescendant={activeItem ? `${listId}-${activeIndex}` : undefined}
      >
        {loading && items.length === 0 ? (
          <p className="chat-popover__empty">Ищем…</p>
        ) : items.length === 0 ? (
          <p className="chat-popover__empty">
            {trigger.kind === 'mention'
              ? 'Участники не найдены.'
              : 'Ничего не нашлось. Попробуйте другой запрос.'}
          </p>
        ) : (
          items.map((item, idx) => {
            const isActive = idx === activeIndex;
            if (item.kind === 'mention') {
              const { candidate } = item;
              return (
                <div
                  key={item.key}
                  id={`${listId}-${idx}`}
                  role="option"
                  aria-selected={isActive}
                  className="chat-popover__row"
                  data-active={isActive || undefined}
                  onMouseEnter={() => onActiveIndexChange(idx)}
                >
                  <button
                    type="button"
                    className="chat-popover__option"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => onSelectMention(candidate)}
                  >
                    <span className="chat-popover__avatar" aria-hidden="true">
                      {getInitials(candidate.fullName)}
                    </span>
                    <span className="chat-popover__info">
                      <span className="chat-popover__title">{candidate.fullName}</span>
                      <span className="chat-popover__sub">
                        {formatPeerSubtitle(candidate.role, candidate.grade)}
                      </span>
                    </span>
                  </button>
                  {!candidate.inCurrentChat ? (
                    <button
                      type="button"
                      className="chat-popover__jump"
                      title="Перейти к диалогу"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => onSwitchToPeer(candidate.id)}
                    >
                      <span>Перейти к диалогу</span>
                      <ArrowRight size={14} aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
              );
            }

            if (item.kind === 'entity') {
              const { entity } = item;
              return (
                <div
                  key={item.key}
                  id={`${listId}-${idx}`}
                  role="option"
                  aria-selected={isActive}
                  className="chat-popover__row"
                  data-active={isActive || undefined}
                  onMouseEnter={() => onActiveIndexChange(idx)}
                >
                  <button
                    type="button"
                    className="chat-popover__option"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => onSelectEntity(entity.contextRef)}
                  >
                    <span className="chat-popover__icon">{renderEntityIcon(entity.type)}</span>
                    <span className="chat-popover__info">
                      <span className="chat-popover__title">{entity.title}</span>
                      {entity.subtitle ? (
                        <span className="chat-popover__sub">{entity.subtitle}</span>
                      ) : null}
                    </span>
                  </button>
                </div>
              );
            }

            const { template } = item;
            return (
              <div
                key={item.key}
                id={`${listId}-${idx}`}
                role="option"
                aria-selected={isActive}
                className="chat-popover__row"
                data-active={isActive || undefined}
                onMouseEnter={() => onActiveIndexChange(idx)}
              >
                <button
                  type="button"
                  className="chat-popover__option"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => onSelectTemplate(template)}
                >
                  <span className="chat-popover__icon">
                    <MessageSquareText size={15} aria-hidden="true" />
                  </span>
                  <span className="chat-popover__info">
                    <span className="chat-popover__title">{template.title}</span>
                    <span className="chat-popover__sub">{template.text}</span>
                  </span>
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
