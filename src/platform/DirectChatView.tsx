import { useEffect, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import {
  ArrowLeft,
  Megaphone,
  MessageSquare,
  PenTool,
  Search,
  Users,
  X,
} from 'lucide-react';
import { MathText } from '../math/MathText';
import { isPlainLeftClick } from '../navigation';
import { useMediaQuery } from '../workspace/workbenchState';
import { searchChatMessages } from './chatApi';
import type { ChatContextRef, ChatMessage } from './chatApi';
import { ChatComposer } from './chat/ChatComposer';
import { ChatGroupBroadcastModal } from './chat/ChatGroupBroadcastModal';
import { ChatLightbox } from './chat/ChatLightbox';
import { ChatMessageList } from './chat/ChatMessageList';
import { ChatThreadList } from './chat/ChatThreadList';
import {
  MOBILE_CHAT_QUERY,
  collapseSnippet,
  formatGroupSubtitle,
  formatPeerSubtitle,
  formatThreadTime,
  getInitials,
} from './chat/chatFormat';
import type { ChatCurrentUser, LightboxState } from './chat/chatFormat';
import { useChatSession } from './chat/useChatSession';
import './chat.css';

export type { ChatCurrentUser };

export interface DirectChatViewProps {
  currentUser: ChatCurrentUser | null;
  initialPeerId?: string | null;
  initialGroupId?: string | null;
  initialContextRef?: ChatContextRef | null;
  mode: 'student' | 'teacher';
  embedded?: boolean;
  onUnreadChange?: (total: number) => void;
  onNavigate?: (to: string) => void;
  onOpenWhiteboard?: (target: { peerId?: string; groupId?: string; title?: string }) => void;
}

function formatTypingLabel(users: readonly { fullName: string }[]): string {
  if (users.length === 0) return '';
  if (users.length === 1) {
    const firstName = users[0].fullName.trim().split(/\s+/)[0] || users[0].fullName;
    return `${firstName} печатает…`;
  }
  const firstName = users[0].fullName.trim().split(/\s+/)[0] || users[0].fullName;
  return `${firstName} и ещё ${users.length - 1} печатают…`;
}

export function DirectChatView({
  currentUser,
  initialPeerId = null,
  initialGroupId = null,
  initialContextRef = null,
  mode,
  embedded = false,
  onUnreadChange,
  onNavigate,
  onOpenWhiteboard,
}: DirectChatViewProps) {
  const isViewportMobile = useMediaQuery(MOBILE_CHAT_QUERY);
  const isSinglePane = embedded || isViewportMobile;
  const [lightbox, setLightbox] = useState<LightboxState | null>(null);
  const lightboxTriggerRef = useRef<HTMLElement | null>(null);

  const [broadcastOpen, setBroadcastOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<ChatMessage[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [jumpToMessageRequest, setJumpToMessageRequest] = useState<{
    id: string;
    nonce: number;
  } | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const session = useChatSession({
    currentUser,
    initialPeerId,
    initialGroupId,
    initialContextRef,
    isMobile: isSinglePane,
    onUnreadChange,
  });

  const isStaff = currentUser?.role === 'teacher' || currentUser?.role === 'admin';

  // Close search & broadcast modal when switching conversations.
  useEffect(() => {
    setSearchOpen(false);
    setSearchQuery('');
    setSearchResults([]);
    setBroadcastOpen(false);
  }, [session.activeTargetKey]);

  // Debounced active-conversation message search.
  useEffect(() => {
    if (!searchOpen || !session.activeTarget) {
      setSearchResults([]);
      setSearchLoading(false);
      return;
    }
    const q = searchQuery.trim();
    if (q.length < 2) {
      setSearchResults([]);
      setSearchLoading(false);
      return;
    }

    const controller = new AbortController();
    setSearchLoading(true);
    const timer = window.setTimeout(() => {
      void searchChatMessages(
        {
          q,
          ...(session.activeTarget?.scope === 'group'
            ? { groupId: session.activeTarget.id }
            : { peerId: session.activeTarget?.id }),
          limit: 20,
        },
        controller.signal,
      )
        .then((res) => {
          if (controller.signal.aborted) return;
          setSearchResults(res.messages);
          setSearchLoading(false);
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          setSearchResults([]);
          setSearchLoading(false);
        });
    }, 200);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [searchOpen, searchQuery, session.activeTarget?.scope, session.activeTarget?.id]);

  const handleAnchor = (to: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (!onNavigate || !isPlainLeftClick(event)) return;
    event.preventDefault();
    onNavigate(to);
  };

  const handleOpenWhiteboardClick = () => {
    if (!session.activeTarget) return;
    const title = session.headerGroup
      ? session.headerGroup.name
      : session.headerPeer
        ? session.headerPeer.name
        : undefined;
    if (onOpenWhiteboard) {
      onOpenWhiteboard({
        ...(session.activeTarget.scope === 'group'
          ? { groupId: session.activeTarget.id }
          : { peerId: session.activeTarget.id }),
        ...(title ? { title } : {}),
      });
      return;
    }
    if (!onNavigate) return;
    if (mode === 'teacher') {
      if (session.activeTarget.scope === 'dm') {
        onNavigate(`/teacher/boards?studentId=${encodeURIComponent(session.activeTarget.id)}`);
      } else {
        onNavigate('/teacher/boards');
      }
    } else {
      onNavigate('/boards');
    }
  };

  if (!currentUser) {
    return (
      <div className={`chat-page chat-page--${mode}${embedded ? ' chat-page--embedded' : ''} page-enter`}>
        <div className="chat-standalone">
          <section className="sheet chat-standalone__card" aria-label="Сообщения">
            <h1 className="chat-standalone__title">Сообщения</h1>
            <p className="chat-standalone__text">
              Войдите в аккаунт, чтобы переписываться с преподавателем, отправлять фото решений и
              формулы прямо в чате.
            </p>
            <div className="chat-standalone__actions">
              <a href="/login" className="btn" onClick={handleAnchor('/login')}>
                Войти
              </a>
            </div>
          </section>
        </div>
      </div>
    );
  }

  const totalThreads = session.threads.length + session.groupThreads.length;
  if (
    session.threadsStatus === 'ready' &&
    totalThreads === 0 &&
    !session.activeTarget
  ) {
    return (
      <div className={`chat-page chat-page--${mode}${embedded ? ' chat-page--embedded' : ''} page-enter`}>
        <div className="chat-standalone">
          <section className="sheet chat-standalone__card" aria-label="Сообщения">
            <h1 className="chat-standalone__title">Сообщения</h1>
            <p className="chat-standalone__text">
              {mode === 'student'
                ? 'Пока нет привязанного преподавателя. Когда преподаватель добавит вас в свой список или вы зарегистрируетесь по приглашению, здесь появится диалог.'
                : 'Пока нет привязанных учеников. Пригласите ученика по коду, чтобы обсуждать с ним уроки и домашние задания.'}
            </p>
            {mode === 'teacher' && onNavigate && !embedded ? (
              <div className="chat-standalone__actions">
                <button
                  type="button"
                  className="btn btn--secondary"
                  onClick={() => onNavigate('/teacher/invites')}
                >
                  Перейти к инвайтам
                </button>
              </div>
            ) : null}
          </section>
        </div>
      </div>
    );
  }

  const effectiveMobilePane: 'list' | 'thread' =
    session.activeTarget && session.mobilePane === 'thread' ? 'thread' : 'list';

  const typingLabel = formatTypingLabel(session.typingUsers);
  const headerTitle = session.headerGroup
    ? session.headerGroup.name
    : session.headerPeer
      ? session.headerPeer.name
      : 'Загрузка…';
  const headerSubtitle = typingLabel
    ? typingLabel
    : session.headerGroup
      ? formatGroupSubtitle(session.headerGroup.memberCount)
      : session.headerPeer
        ? formatPeerSubtitle(session.headerPeer.role, session.headerPeer.grade)
        : '';

  return (
    <div
      className={`chat-page chat-page--${mode}${embedded ? ' chat-page--embedded' : ''} page-enter`}
    >
      <section
        className={`sheet chat-shell${embedded ? ' chat-shell--embedded' : ''}`}
        aria-label="Сообщения"
        data-mobile-pane={effectiveMobilePane}
      >
        <ChatThreadList
          threads={session.threads}
          groupThreads={session.groupThreads}
          threadsStatus={session.threadsStatus}
          threadsError={session.threadsError}
          unreadTotal={session.unreadTotal}
          activeTarget={session.activeTarget}
          currentUserId={currentUser.id}
          mode={mode}
          onSelectTarget={session.handleSelectTarget}
          onRetry={session.reloadThreads}
        />

        <div
          className={`chat-stage${session.isDraggingFiles ? ' chat-stage--dragging' : ''}`}
          aria-label="Переписка"
          onDragOver={session.handleStageDragOver}
          onDragLeave={session.handleStageDragLeave}
          onDrop={session.handleStageDrop}
        >
          {!session.activeTarget ? (
            <div className="chat-timeline">
              <div className="chat-timeline__center">
                <span className="chat-timeline__empty-icon" aria-hidden="true">
                  <MessageSquare size={20} />
                </span>
                <p className="chat-timeline__empty-title">Выберите диалог</p>
                <p className="chat-timeline__empty-text">
                  Откройте переписку или группу из списка слева, чтобы прочитать сообщения или
                  написать новое.
                </p>
              </div>
            </div>
          ) : (
            <>
              <header className="chat-stage__head">
                <button
                  type="button"
                  className="icon-btn chat-stage__back"
                  aria-label="К списку диалогов"
                  title="К списку диалогов"
                  onClick={() => session.setMobilePane('list')}
                >
                  <ArrowLeft size={18} aria-hidden="true" />
                </button>

                <div className="chat-stage__peer">
                  <span
                    className={`chat-avatar chat-avatar--active${
                      session.activeTarget.scope === 'group' ? ' chat-avatar--group' : ''
                    }`}
                    aria-hidden="true"
                  >
                    {session.activeTarget.scope === 'group' ? (
                      <Users size={18} />
                    ) : session.headerPeer ? (
                      getInitials(session.headerPeer.name)
                    ) : (
                      '…'
                    )}
                  </span>
                  <div className="chat-stage__peer-text">
                    <h2 className="chat-stage__title">{headerTitle}</h2>
                    {headerSubtitle ? (
                      <span
                        className={`chat-stage__subtitle${
                          typingLabel ? ' chat-stage__subtitle--typing' : ''
                        }`}
                        aria-live={typingLabel ? 'polite' : undefined}
                      >
                        {headerSubtitle}
                      </span>
                    ) : null}
                  </div>
                </div>

                <div className="chat-stage__actions">
                  <button
                    type="button"
                    className="icon-btn chat-stage__action-icon"
                    data-active={searchOpen || undefined}
                    aria-label="Поиск по сообщениям"
                    aria-expanded={searchOpen}
                    title="Поиск по сообщениям"
                    onClick={() => {
                      setSearchOpen((prev) => {
                        const next = !prev;
                        if (next) {
                          requestAnimationFrame(() => searchInputRef.current?.focus());
                        }
                        return next;
                      });
                    }}
                  >
                    <Search size={17} aria-hidden="true" />
                  </button>

                  {isStaff && session.headerGroup ? (
                    <button
                      type="button"
                      className="btn btn--secondary chat-stage__action-btn"
                      aria-label="Рассылка в личку"
                      title="Рассылка в личку"
                      onClick={() => setBroadcastOpen(true)}
                    >
                      <Megaphone size={15} aria-hidden="true" />
                      <span className="chat-stage__action-label">Рассылка в личку</span>
                    </button>
                  ) : null}

                  {!embedded && (onOpenWhiteboard || onNavigate) ? (
                    <button
                      type="button"
                      className="btn btn--secondary chat-stage__action-btn"
                      aria-label="Открыть доску"
                      title="Открыть доску"
                      onClick={handleOpenWhiteboardClick}
                    >
                      <PenTool size={15} aria-hidden="true" />
                      <span className="chat-stage__action-label">Доска</span>
                    </button>
                  ) : null}
                </div>
              </header>

              {searchOpen ? (
                <div className="chat-search-bar" role="search" aria-label="Поиск по переписке">
                  <div className="chat-search-bar__row">
                    <Search size={15} className="chat-search-bar__icon" aria-hidden="true" />
                    <input
                      ref={searchInputRef}
                      type="search"
                      className="chat-search-bar__input"
                      placeholder="Поиск по истории сообщений…"
                      aria-label="Поиск по истории сообщений"
                      value={searchQuery}
                      onChange={(event) => setSearchQuery(event.target.value)}
                    />
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label="Закрыть поиск"
                      onClick={() => {
                        setSearchOpen(false);
                        setSearchQuery('');
                        setSearchResults([]);
                      }}
                    >
                      <X size={16} aria-hidden="true" />
                    </button>
                  </div>

                  {searchQuery.trim().length >= 2 ? (
                    <div className="chat-search-bar__results">
                      {searchLoading ? (
                        <p className="chat-search-bar__state">Ищем…</p>
                      ) : searchResults.length === 0 ? (
                        <p className="chat-search-bar__state">Совпадений не найдено.</p>
                      ) : (
                        <ul className="chat-search-bar__list">
                          {searchResults.map((hit) => (
                            <li key={hit.id}>
                              <button
                                type="button"
                                className="chat-search-bar__item"
                                onClick={() => {
                                  setJumpToMessageRequest({
                                    id: hit.id,
                                    nonce: Date.now(),
                                  });
                                  setSearchOpen(false);
                                }}
                              >
                                <span className="chat-search-bar__item-top">
                                  <span className="chat-search-bar__item-author">
                                    {hit.senderName || 'Сообщение'}
                                  </span>
                                  <span className="chat-search-bar__item-time num">
                                    {formatThreadTime(hit.createdAt)}
                                  </span>
                                </span>
                                <span className="chat-search-bar__item-snippet">
                                  <MathText text={collapseSnippet(hit.body)} />
                                </span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ) : null}
                </div>
              ) : null}

              <ChatMessageList
                timelineRef={session.timelineRef}
                activeTargetKey={session.activeTargetKey}
                editingMsgId={session.editingMsg?.id ?? null}
                currentUserId={currentUser.id}
                mode={mode}
                messages={session.messages}
                messagesStatus={session.messagesStatus}
                messagesError={session.messagesError}
                hasMore={session.hasMore}
                loadingOlder={session.loadingOlder}
                latestReadOwnMessageId={session.latestReadOwnMessageId}
                jumpToMessageRequest={jumpToMessageRequest}
                onRetry={session.reloadMessages}
                onLoadOlder={session.handleLoadOlder}
                onToggleReaction={session.handleToggleReaction}
                onDeleteMessage={session.handleDeleteMessage}
                onStartEdit={session.startEditMessage}
                onReply={session.startReplyMessage}
                onNavigate={onNavigate}
                onOpenLightbox={(images, index, trigger) => {
                  lightboxTriggerRef.current = trigger;
                  setLightbox({ images, index });
                }}
              />

              <ChatComposer
                textareaRef={session.textareaRef}
                activeTargetKey={session.activeTargetKey}
                selectedPeerId={session.selectedPeerId}
                selectedGroupId={session.selectedGroupId}
                mobilePane={session.mobilePane}
                isMobile={isSinglePane}
                isStaff={isStaff}
                currentUserId={currentUser.id}
                messages={session.messages}
                draft={session.draft}
                pendingFiles={session.pendingFiles}
                pendingContextRef={session.pendingContextRef}
                editingMsg={session.editingMsg}
                replyingTo={session.replyingTo}
                sending={session.sending}
                sendError={session.sendError}
                onDraftChange={session.updateDraft}
                onAddFiles={session.addFilesToPending}
                onRemovePendingFile={session.removePendingFile}
                onSetContextRef={session.setPendingContextRef}
                onAddMention={session.addPendingMention}
                onSwitchToPeer={session.handleSelectThread}
                onClearEditing={() => session.setEditingMsg(null)}
                onCancelEditOrReply={session.cancelEditOrReply}
                onCancelReply={() => session.setReplyingTo(null)}
                onStartEditMessage={session.startEditMessage}
                onSend={session.handleSend}
              />
            </>
          )}
        </div>
      </section>

      {broadcastOpen && session.headerGroup ? (
        <ChatGroupBroadcastModal
          groupId={session.headerGroup.id}
          groupName={session.headerGroup.name}
          memberCount={session.headerGroup.memberCount}
          initialContextRef={session.pendingContextRef}
          onClose={() => setBroadcastOpen(false)}
          onSendBroadcast={session.handleSendGroupBroadcast}
        />
      ) : null}

      <ChatLightbox
        lightbox={lightbox}
        setLightbox={setLightbox}
        triggerRef={lightboxTriggerRef}
      />
    </div>
  );
}
