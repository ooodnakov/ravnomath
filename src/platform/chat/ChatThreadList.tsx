import { useMemo, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { MathText } from '../../math/MathText';
import type { ChatThread } from '../chatApi';
import {
  formatPeerSubtitle,
  formatThreadTime,
  getInitials,
  threadSnippetText,
} from './chatFormat';

export interface ChatThreadListProps {
  threads: ChatThread[];
  threadsStatus: 'loading' | 'error' | 'ready';
  threadsError: string;
  unreadTotal: number;
  selectedPeerId: string | null;
  currentUserId: string;
  mode: 'student' | 'teacher';
  onSelectThread: (peerId: string) => void;
  onRetry: () => void;
}

export function ChatThreadList({
  threads,
  threadsStatus,
  threadsError,
  unreadTotal,
  selectedPeerId,
  currentUserId,
  mode,
  onSelectThread,
  onRetry,
}: ChatThreadListProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredThreads = useMemo(() => {
    if (!normalizedQuery) return threads;
    return threads.filter(
      (item) =>
        item.peerName.toLowerCase().includes(normalizedQuery) ||
        item.peerGrade.toLowerCase().includes(normalizedQuery) ||
        (item.lastMessageBody ?? '').toLowerCase().includes(normalizedQuery),
    );
  }, [threads, normalizedQuery]);

  const showSearch = threads.length > 4;

  return (
    <aside className="chat-sidebar" aria-label="Список диалогов">
      <div className="chat-sidebar__head">
        <h2 className="chat-sidebar__title">Сообщения</h2>
        {unreadTotal > 0 ? (
          <span className="chat-sidebar__unread-summary num">
            Непрочитанных: {unreadTotal > 99 ? '99+' : unreadTotal}
          </span>
        ) : threadsStatus === 'ready' && threads.length > 0 ? (
          <span className="meta num">{threads.length}</span>
        ) : null}
      </div>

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
        ) : filteredThreads.length === 0 ? (
          <div className="chat-sidebar__state" role="status">
            <p className="meta">
              {normalizedQuery
                ? 'По этому запросу диалоги не нашлись.'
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
            {filteredThreads.map((thread) => {
              const isActive = selectedPeerId === thread.peerId;
              const snippet = threadSnippetText(thread);
              const isOwnLast = thread.lastMessageSenderId === currentUserId;
              const subtitle = formatPeerSubtitle(thread.peerRole, thread.peerGrade);
              const shortTime = formatThreadTime(thread.lastMessageAt);

              return (
                <li key={thread.peerId}>
                  <button
                    type="button"
                    className="chat-thread-item"
                    data-active={isActive || undefined}
                    aria-current={isActive ? 'true' : undefined}
                    onClick={() => onSelectThread(thread.peerId)}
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
