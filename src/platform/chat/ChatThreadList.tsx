import { useMemo, useRef, useState } from 'react';
import { Search, Users, X } from 'lucide-react';
import { MathText } from '../../math/MathText';
import type { ChatGroupThread, ChatThread } from '../chatApi';
import {
  buildUnifiedThreads,
  formatGroupSubtitle,
  formatPeerSubtitle,
  formatThreadTime,
  getInitials,
  groupThreadSnippetText,
  sameChatTarget,
  threadSnippetText,
} from './chatFormat';
import type { ChatTarget } from './chatFormat';

type ThreadFilterTab = 'all' | 'dm' | 'group';

export interface ChatThreadListProps {
  threads: ChatThread[];
  groupThreads: ChatGroupThread[];
  threadsStatus: 'loading' | 'error' | 'ready';
  threadsError: string;
  unreadTotal: number;
  activeTarget: ChatTarget | null;
  currentUserId: string;
  mode: 'student' | 'teacher';
  onSelectTarget: (target: ChatTarget) => void;
  onRetry: () => void;
}

export function ChatThreadList({
  threads,
  groupThreads,
  threadsStatus,
  threadsError,
  unreadTotal,
  activeTarget,
  currentUserId,
  mode,
  onSelectTarget,
  onRetry,
}: ChatThreadListProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [filterTab, setFilterTab] = useState<ThreadFilterTab>('all');
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const totalCount = threads.length + groupThreads.length;
  const hasGroups = groupThreads.length > 0;
  const effectiveTab: ThreadFilterTab = hasGroups ? filterTab : 'all';

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const unifiedItems = useMemo(() => {
    const all = buildUnifiedThreads(
      effectiveTab === 'group' ? [] : threads,
      effectiveTab === 'dm' ? [] : groupThreads,
    );
    if (!normalizedQuery) return all;
    return all.filter((item) => {
      if (item.kind === 'dm') {
        const t = item.thread;
        return (
          t.peerName.toLowerCase().includes(normalizedQuery) ||
          t.peerGrade.toLowerCase().includes(normalizedQuery) ||
          (t.lastMessageBody ?? '').toLowerCase().includes(normalizedQuery)
        );
      }
      const g = item.group;
      return (
        g.groupName.toLowerCase().includes(normalizedQuery) ||
        g.teacherName.toLowerCase().includes(normalizedQuery) ||
        (g.lastMessageBody ?? '').toLowerCase().includes(normalizedQuery) ||
        (g.lastMessageSenderName ?? '').toLowerCase().includes(normalizedQuery)
      );
    });
  }, [threads, groupThreads, effectiveTab, normalizedQuery]);

  const showSearch = totalCount >= 3;

  return (
    <aside className="chat-sidebar" aria-label="Список диалогов">
      <div className="chat-sidebar__head">
        <h2 className="chat-sidebar__title">Сообщения</h2>
        {unreadTotal > 0 ? (
          <span className="chat-sidebar__unread-summary num">
            Непрочитанных: {unreadTotal > 99 ? '99+' : unreadTotal}
          </span>
        ) : threadsStatus === 'ready' && totalCount > 0 ? (
          <span className="meta num">{totalCount}</span>
        ) : null}
      </div>

      {hasGroups ? (
        <div className="chat-sidebar__tabs" role="tablist" aria-label="Фильтр диалогов">
          {(
            [
              { id: 'all', label: 'Все' },
              { id: 'dm', label: 'Личные' },
              { id: 'group', label: 'Группы' },
            ] as const
          ).map((tab) => {
            const active = effectiveTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                className="chat-sidebar__tab"
                data-active={active || undefined}
                onClick={() => setFilterTab(tab.id)}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      ) : null}

      {showSearch ? (
        <div className="chat-sidebar__search">
          <Search size={16} className="chat-sidebar__search-icon" aria-hidden="true" />
          <input
            ref={searchInputRef}
            type="search"
            className="chat-sidebar__search-input"
            placeholder="Поиск по диалогам…"
            aria-label="Поиск по диалогам"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
          />
          {searchQuery ? (
            <button
              type="button"
              className="chat-sidebar__search-clear"
              aria-label="Очистить поиск"
              onClick={() => {
                setSearchQuery('');
                searchInputRef.current?.focus();
              }}
            >
              <X size={15} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="chat-sidebar__scroll">
        {threadsStatus === 'loading' ? (
          <div className="chat-sidebar__state" role="status">
            <p className="meta">Загружаем диалоги…</p>
          </div>
        ) : threadsStatus === 'error' ? (
          <div className="chat-sidebar__state">
            <div className="notice notice--error" role="alert">
              {threadsError || 'Не получилось загрузить диалоги.'}
            </div>
            <button type="button" className="btn btn--secondary" onClick={onRetry}>
              Повторить
            </button>
          </div>
        ) : unifiedItems.length === 0 ? (
          <div className="chat-sidebar__state" role="status">
            <p className="meta">
              {normalizedQuery
                ? 'По этому запросу диалоги не нашлись.'
                : effectiveTab === 'group'
                  ? 'Групповых чатов пока нет.'
                  : mode === 'student'
                    ? 'Пока нет привязанного преподавателя.'
                    : 'Пока нет диалогов.'}
            </p>
            {normalizedQuery ? (
              <button
                type="button"
                className="btn btn--quiet"
                onClick={() => {
                  setSearchQuery('');
                  searchInputRef.current?.focus();
                }}
              >
                Сбросить поиск
              </button>
            ) : null}
          </div>
        ) : (
          <ul className="chat-thread-list">
            {unifiedItems.map((item) => {
              if (item.kind === 'group') {
                const { group } = item;
                const target: ChatTarget = { scope: 'group', id: group.groupId };
                const isActive = sameChatTarget(activeTarget, target);
                const snippet = groupThreadSnippetText(group);
                const isOwnLast = group.lastMessageSenderId === currentUserId;
                const senderPrefix = isOwnLast
                  ? 'Вы: '
                  : group.lastMessageSenderName
                    ? `${group.lastMessageSenderName}: `
                    : '';
                const subtitle = formatGroupSubtitle(group.memberCount);
                const shortTime = formatThreadTime(group.lastMessageAt);

                return (
                  <li key={item.key}>
                    <button
                      type="button"
                      className="chat-thread-item"
                      data-active={isActive || undefined}
                      aria-current={isActive ? 'true' : undefined}
                      onClick={() => onSelectTarget(target)}
                    >
                      <span
                        className={`chat-avatar chat-avatar--group${
                          isActive ? ' chat-avatar--active' : ''
                        }`}
                        aria-hidden="true"
                      >
                        <Users size={18} />
                      </span>

                      <span className="chat-thread-item__body">
                        <span className="chat-thread-item__top">
                          <span className="chat-thread-item__name">{group.groupName}</span>
                          {shortTime ? (
                            <span className="chat-thread-item__time num">{shortTime}</span>
                          ) : null}
                        </span>
                        <span className="chat-thread-item__sub">{subtitle}</span>
                        <span className="chat-thread-item__bottom">
                          <span
                            className={`chat-thread-item__snippet${
                              !snippet ? ' chat-thread-item__snippet--empty' : ''
                            }`}
                          >
                            {snippet ? (
                              <>
                                {senderPrefix}
                                <MathText text={snippet} />
                              </>
                            ) : (
                              'Сообщений пока нет'
                            )}
                          </span>
                          {group.unreadCount > 0 ? (
                            <span
                              className="chat-unread-badge num"
                              aria-label={`Непрочитанных: ${group.unreadCount}`}
                            >
                              {group.unreadCount > 99 ? '99+' : group.unreadCount}
                            </span>
                          ) : null}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              }

              const { thread } = item;
              const target: ChatTarget = { scope: 'dm', id: thread.peerId };
              const isActive = sameChatTarget(activeTarget, target);
              const snippet = threadSnippetText(thread);
              const isOwnLast = thread.lastMessageSenderId === currentUserId;
              const subtitle = formatPeerSubtitle(thread.peerRole, thread.peerGrade);
              const shortTime = formatThreadTime(thread.lastMessageAt);

              return (
                <li key={item.key}>
                  <button
                    type="button"
                    className="chat-thread-item"
                    data-active={isActive || undefined}
                    aria-current={isActive ? 'true' : undefined}
                    onClick={() => onSelectTarget(target)}
                  >
                    <span
                      className={`chat-avatar${isActive ? ' chat-avatar--active' : ''}`}
                      aria-hidden="true"
                    >
                      {getInitials(thread.peerName)}
                    </span>

                    <span className="chat-thread-item__body">
                      <span className="chat-thread-item__top">
                        <span className="chat-thread-item__name">{thread.peerName}</span>
                        {shortTime ? (
                          <span className="chat-thread-item__time num">{shortTime}</span>
                        ) : null}
                      </span>
                      <span className="chat-thread-item__sub">{subtitle}</span>
                      <span className="chat-thread-item__bottom">
                        <span
                          className={`chat-thread-item__snippet${
                            !snippet ? ' chat-thread-item__snippet--empty' : ''
                          }`}
                        >
                          {snippet ? (
                            <>
                              {isOwnLast ? 'Вы: ' : ''}
                              <MathText text={snippet} />
                            </>
                          ) : (
                            'Сообщений пока нет'
                          )}
                        </span>
                        {thread.unreadCount > 0 ? (
                          <span
                            className="chat-unread-badge num"
                            aria-label={`Непрочитанных: ${thread.unreadCount}`}
                          >
                            {thread.unreadCount > 99 ? '99+' : thread.unreadCount}
                          </span>
                        ) : null}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}
