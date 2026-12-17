import { useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import { ArrowLeft, MessageSquare } from 'lucide-react';
import { isPlainLeftClick } from '../navigation';
import { useMediaQuery } from '../workspace/workbenchState';
import { ChatComposer } from './chat/ChatComposer';
import { ChatLightbox } from './chat/ChatLightbox';
import { ChatMessageList } from './chat/ChatMessageList';
import { ChatThreadList } from './chat/ChatThreadList';
import {
  MOBILE_CHAT_QUERY,
  formatPeerSubtitle,
  getInitials,
} from './chat/chatFormat';
import type { ChatCurrentUser, LightboxState } from './chat/chatFormat';
import { useChatSession } from './chat/useChatSession';
import './chat.css';

export type { ChatCurrentUser };

export interface DirectChatViewProps {
  currentUser: ChatCurrentUser | null;
  initialPeerId?: string | null;
  mode: 'student' | 'teacher';
  onUnreadChange?: (total: number) => void;
  onNavigate?: (to: string) => void;
}

export function DirectChatView({
  currentUser,
  initialPeerId = null,
  mode,
  onUnreadChange,
  onNavigate,
}: DirectChatViewProps) {
  const isMobile = useMediaQuery(MOBILE_CHAT_QUERY);
  const [lightbox, setLightbox] = useState<LightboxState | null>(null);
  const lightboxTriggerRef = useRef<HTMLElement | null>(null);

  const session = useChatSession({
    currentUser,
    initialPeerId,
    isMobile,
    onUnreadChange,
  });

  const handleAnchor = (to: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (!onNavigate || !isPlainLeftClick(event)) return;
    event.preventDefault();
    onNavigate(to);
  };

  if (!currentUser) {
    return (
      <div className={`chat-page chat-page--${mode} page-enter`}>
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

  if (
    session.threadsStatus === 'ready' &&
    session.threads.length === 0 &&
    !session.selectedPeerId
  ) {
    return (
      <div className={`chat-page chat-page--${mode} page-enter`}>
        <div className="chat-standalone">
          <section className="sheet chat-standalone__card" aria-label="Сообщения">
            <h1 className="chat-standalone__title">Сообщения</h1>
            <p className="chat-standalone__text">
              {mode === 'student'
                ? 'Пока нет привязанного преподавателя. Когда преподаватель добавит вас в свой список или вы зарегистрируетесь по приглашению, здесь появится диалог.'
                : 'Пока нет привязанных учеников. Пригласите ученика по коду, чтобы обсуждать с ним уроки и домашние задания.'}
            </p>
            {mode === 'teacher' && onNavigate ? (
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
    session.selectedPeerId && session.mobilePane === 'thread' ? 'thread' : 'list';

  return (
    <div className={`chat-page chat-page--${mode} page-enter`}>
      <section
        className="sheet chat-shell"
        aria-label="Личные сообщения"
        data-mobile-pane={effectiveMobilePane}
      >
        <ChatThreadList
          threads={session.threads}
          threadsStatus={session.threadsStatus}
          threadsError={session.threadsError}
          unreadTotal={session.unreadTotal}
          selectedPeerId={session.selectedPeerId}
          currentUserId={currentUser.id}
          mode={mode}
          onSelectThread={session.handleSelectThread}
          onRetry={session.reloadThreads}
        />

        <div
          className={`chat-stage${session.isDraggingFiles ? ' chat-stage--dragging' : ''}`}
          aria-label="Переписка"
          onDragOver={session.handleStageDragOver}
          onDragLeave={session.handleStageDragLeave}
          onDrop={session.handleStageDrop}
        >
          {!session.selectedPeerId ? (
            <div className="chat-timeline">
              <div className="chat-timeline__center">
                <span className="chat-timeline__empty-icon" aria-hidden="true">
                  <MessageSquare size={20} />
                </span>
                <p className="chat-timeline__empty-title">Выберите диалог</p>
                <p className="chat-timeline__empty-text">
                  Откройте переписку из списка слева, чтобы прочитать сообщения или написать новое.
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
                  <span className="chat-avatar chat-avatar--active" aria-hidden="true">
                    {session.headerPeer ? getInitials(session.headerPeer.name) : '…'}
                  </span>
                  <div className="chat-stage__peer-text">
                    <h2 className="chat-stage__title">
                      {session.headerPeer ? session.headerPeer.name : 'Загрузка…'}
                    </h2>
                    {session.headerPeer ? (
                      <span className="chat-stage__subtitle">
                        {formatPeerSubtitle(session.headerPeer.role, session.headerPeer.grade)}
                      </span>
                    ) : null}
                  </div>
                </div>
              </header>

              <ChatMessageList
                timelineRef={session.timelineRef}
                selectedPeerId={session.selectedPeerId}
                editingMsgId={session.editingMsg?.id ?? null}
                currentUserId={currentUser.id}
                messages={session.messages}
                messagesStatus={session.messagesStatus}
                messagesError={session.messagesError}
                hasMore={session.hasMore}
                loadingOlder={session.loadingOlder}
                latestReadOwnMessageId={session.latestReadOwnMessageId}
                onRetry={session.reloadMessages}
                onLoadOlder={session.handleLoadOlder}
                onToggleReaction={session.handleToggleReaction}
                onDeleteMessage={session.handleDeleteMessage}
                onStartEdit={session.startEditMessage}
                onReply={session.startReplyMessage}
                onOpenLightbox={(images, index, trigger) => {
                  lightboxTriggerRef.current = trigger;
                  setLightbox({ images, index });
                }}
              />

              <ChatComposer
                textareaRef={session.textareaRef}
                selectedPeerId={session.selectedPeerId}
                mobilePane={session.mobilePane}
                isMobile={isMobile}
                currentUserId={currentUser.id}
                messages={session.messages}
                draft={session.draft}
                pendingFiles={session.pendingFiles}
                editingMsg={session.editingMsg}
                replyingTo={session.replyingTo}
                sending={session.sending}
                sendError={session.sendError}
                onDraftChange={session.updateDraft}
                onAddFiles={session.addFilesToPending}
                onRemovePendingFile={session.removePendingFile}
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

      <ChatLightbox
        lightbox={lightbox}
        setLightbox={setLightbox}
        triggerRef={lightboxTriggerRef}
      />
    </div>
  );
}
