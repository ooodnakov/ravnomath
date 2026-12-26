import { Fragment } from 'react';
import type { MouseEvent } from 'react';
import {
  Check,
  CheckCheck,
  CircleCheck,
  Copy,
  FileText,
  Heart,
  HelpCircle,
  Lightbulb,
  MoreHorizontal,
  Pencil,
  Reply,
  SmilePlus,
  Star,
  ThumbsUp,
  Trash2,
} from 'lucide-react';
import { MathFormula, MathText } from '../../math/MathText';
import { splitMath } from '../../../shared/math/parse';
import { CHAT_REACTION_KEYS } from '../chatApi';
import type { ChatAttachment, ChatMention, ChatMessage, ChatReactionKey } from '../chatApi';
import { ChatContextCard } from './ChatContextCard';
import {
  REACTION_LABELS,
  collapseSnippet,
  formatBytes,
  formatDateSeparator,
  formatShortTime,
  splitTextWithMentions,
} from './chatFormat';

function renderReactionIcon(key: ChatReactionKey, size = 14) {
  switch (key) {
    case 'like':
      return <ThumbsUp size={size} aria-hidden="true" />;
    case 'check':
      return <CircleCheck size={size} aria-hidden="true" />;
    case 'heart':
      return <Heart size={size} aria-hidden="true" />;
    case 'lightbulb':
      return <Lightbulb size={size} aria-hidden="true" />;
    case 'question':
      return <HelpCircle size={size} aria-hidden="true" />;
    case 'star':
      return <Star size={size} aria-hidden="true" />;
  }
}

function MessageBody({ body, mentions }: { body: string; mentions: readonly ChatMention[] }) {
  if (mentions.length === 0) {
    return <MathText text={body} />;
  }
  const parts = splitMath(body);
  const mathParts = parts.filter((part) => part.type === 'math');
  const onlyMath =
    mathParts.length === 1 &&
    parts.every((part) => part.type === 'math' || part.value.trim() === '');

  return (
    <span>
      {parts.map((part, idx) => {
        if (part.type === 'math') {
          return (
            <MathFormula
              key={idx}
              value={part.value}
              display={part.display}
              displayStyle={onlyMath}
            />
          );
        }
        const segments = splitTextWithMentions(part.value, mentions);
        return (
          <Fragment key={idx}>
            {segments.map((seg, segIdx) =>
              seg.type === 'mention' ? (
                <span key={segIdx} className="chat-mention">
                  {seg.value}
                </span>
              ) : (
                <Fragment key={segIdx}>{seg.value}</Fragment>
              ),
            )}
          </Fragment>
        );
      })}
    </span>
  );
}

export interface ChatMessageItemProps {
  msg: ChatMessage;
  isOwn: boolean;
  mode?: 'student' | 'teacher';
  showSenderName?: boolean;
  showDateSep: boolean;
  isLatestReadOwn: boolean;
  pickerOpen: boolean;
  deleteConfirmOpen: boolean;
  actionsOpen: boolean;
  isCopied: boolean;
  isHighlighted: boolean;
  setArticleRef: (el: HTMLElement | null) => void;
  onScrollToMessage: (messageId: string) => void;
  onOpenLightbox: (
    images: ChatAttachment[],
    index: number,
    trigger: HTMLElement,
  ) => void;
  onNavigate?: (to: string) => void;
  onToggleActions: () => void;
  onToggleReactionPicker: () => void;
  onToggleReaction: (reaction: ChatReactionKey) => void;
  onReply: () => void;
  onCopy: () => void;
  onStartEdit: () => void;
  onRequestDelete: () => void;
  onConfirmDelete: () => void;
  onCancelDelete: () => void;
}

export function ChatMessageItem({
  msg,
  isOwn,
  mode,
  showSenderName = false,
  showDateSep,
  isLatestReadOwn,
  pickerOpen,
  deleteConfirmOpen,
  actionsOpen,
  isCopied,
  isHighlighted,
  setArticleRef,
  onScrollToMessage,
  onOpenLightbox,
  onNavigate,
  onToggleActions,
  onToggleReactionPicker,
  onToggleReaction,
  onReply,
  onCopy,
  onStartEdit,
  onRequestDelete,
  onConfirmDelete,
  onCancelDelete,
}: ChatMessageItemProps) {
  const isDeleted = Boolean(msg.deletedAt);
  const isGroupMessage = Boolean(msg.groupId);
  const imageAtts = msg.attachments.filter((a) => a.mimeType.startsWith('image/'));
  const fileAtts = msg.attachments.filter((a) => !a.mimeType.startsWith('image/'));

  const handleImageClick =
    (imgIdx: number) => (event: MouseEvent<HTMLButtonElement>) => {
      onOpenLightbox(imageAtts, imgIdx, event.currentTarget);
    };

  return (
    <Fragment>
      {showDateSep ? (
        <div className="chat-date-sep" role="separator">
          <span className="chat-date-sep__label">{formatDateSeparator(msg.createdAt)}</span>
        </div>
      ) : null}
      <article
        ref={setArticleRef}
        className={`chat-msg ${isOwn ? 'chat-msg--own' : 'chat-msg--peer'}${
          actionsOpen ? ' chat-msg--actions-open' : ''
        }${isHighlighted ? ' chat-msg--highlight' : ''}`}
      >
        {showSenderName && !isOwn && msg.senderName ? (
          <span className="chat-msg__sender">{msg.senderName}</span>
        ) : null}

        <div className="chat-msg__row">
          <div className={`chat-bubble${isDeleted ? ' chat-bubble--deleted' : ''}`}>
            {isDeleted ? (
              <p className="chat-bubble__deleted">Сообщение удалено</p>
            ) : (
              <>
                {msg.replyTo ? (
                  <button
                    type="button"
                    className="chat-reply-quote"
                    onClick={() => onScrollToMessage(msg.replyTo!.id)}
                  >
                    <span className="chat-reply-quote__author">
                      <Reply
                        size={13}
                        className="chat-reply-quote__icon"
                        aria-hidden="true"
                      />
                      <span>{msg.replyTo.senderName || 'Сообщение'}</span>
                    </span>
                    <span className="chat-reply-quote__text">
                      {msg.replyTo.deletedAt ? (
                        'Сообщение удалено'
                      ) : msg.replyTo.body ? (
                        <MathText text={collapseSnippet(msg.replyTo.body)} />
                      ) : msg.replyTo.attachmentCount > 0 ? (
                        'Вложение'
                      ) : (
                        'Сообщение'
                      )}
                    </span>
                  </button>
                ) : null}

                {msg.contextRef ? (
                  <div className="chat-bubble__context">
                    <ChatContextCard
                      contextRef={msg.contextRef}
                      variant="message"
                      mode={mode}
                      onNavigate={onNavigate}
                    />
                  </div>
                ) : null}

                {imageAtts.length > 0 || fileAtts.length > 0 ? (
                  <div
                    className={`chat-attachments${!msg.body ? ' chat-attachments--only' : ''}`}
                  >
                    {imageAtts.length > 0 ? (
                      <div
                        className={`chat-img-grid${
                          imageAtts.length > 1 ? ' chat-img-grid--multi' : ''
                        }`}
                      >
                        {imageAtts.map((img, imgIdx) => (
                          <button
                            key={img.id}
                            type="button"
                            className="chat-img-btn"
                            aria-label={`Открыть изображение ${img.originalName}`}
                            onClick={handleImageClick(imgIdx)}
                          >
                            <img
                              src={img.url}
                              alt={img.originalName}
                              width={imageAtts.length > 1 ? 170 : 340}
                              height={imageAtts.length > 1 ? 150 : 240}
                              style={imageAtts.length === 1 ? { height: 'auto' } : undefined}
                              loading="lazy"
                              decoding="async"
                            />
                          </button>
                        ))}
                      </div>
                    ) : null}

                    {fileAtts.map((file) => (
                      <a
                        key={file.id}
                        href={file.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="chat-file-card"
                      >
                        <FileText
                          size={18}
                          className="chat-file-card__icon"
                          aria-hidden="true"
                        />
                        <span className="chat-file-card__info">
                          <span className="chat-file-card__name">{file.originalName}</span>
                          <span className="chat-file-card__size num">
                            {formatBytes(file.sizeBytes)}
                          </span>
                        </span>
                      </a>
                    ))}
                  </div>
                ) : null}

                {msg.body ? (
                  <div className="chat-bubble__body">
                    <MessageBody body={msg.body} mentions={msg.mentions} />
                  </div>
                ) : null}
              </>
            )}

            <div className="chat-bubble__meta">
              {msg.editedAt && !isDeleted ? (
                <span
                  className="chat-bubble__edited"
                  title={`Изменено ${formatShortTime(msg.editedAt)}`}
                >
                  изм.
                </span>
              ) : null}
              <time className="num" dateTime={msg.createdAt}>
                {formatShortTime(msg.createdAt)}
              </time>
              {isOwn && !isDeleted ? (
                !isGroupMessage && msg.readAt ? (
                  <span
                    className="chat-bubble__status chat-bubble__status--read"
                    title="Прочитано"
                    aria-label={isLatestReadOwn ? undefined : 'Прочитано'}
                  >
                    <CheckCheck size={14} aria-hidden="true" />
                    {isLatestReadOwn ? <span>Прочитано</span> : null}
                  </span>
                ) : (
                  <span
                    className="chat-bubble__status"
                    title="Отправлено"
                    aria-label="Отправлено"
                  >
                    <Check size={14} aria-hidden="true" />
                  </span>
                )
              ) : null}
            </div>
          </div>

          {!isDeleted ? (
            <>
              <button
                type="button"
                className="chat-action-btn chat-msg__actions-toggle"
                data-chat-actions-toggle={msg.id}
                aria-label="Действия с сообщением"
                aria-expanded={actionsOpen}
                title="Действия с сообщением"
                onClick={onToggleActions}
              >
                <span className="chat-action-btn__visual">
                  <MoreHorizontal size={15} aria-hidden="true" />
                </span>
              </button>
              <div
                className="chat-msg__actions"
                data-chat-actions-row={msg.id}
                aria-label="Действия с сообщением"
              >
                {isOwn && deleteConfirmOpen ? (
                  <div
                    className="chat-delete-confirm"
                    data-chat-delete-confirm=""
                    role="group"
                    aria-label="Подтверждение удаления"
                  >
                    <button
                      type="button"
                      className="chat-action-btn chat-action-btn--text chat-action-btn--danger"
                      onClick={onConfirmDelete}
                    >
                      <span className="chat-action-btn__visual">Удалить</span>
                    </button>
                    <button
                      type="button"
                      className="chat-action-btn chat-action-btn--text"
                      onClick={onCancelDelete}
                    >
                      <span className="chat-action-btn__visual">Отмена</span>
                    </button>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      className="chat-action-btn"
                      data-chat-reaction-trigger={msg.id}
                      title="Реакция"
                      aria-label="Поставить реакцию"
                      aria-expanded={pickerOpen}
                      onClick={onToggleReactionPicker}
                    >
                      <span className="chat-action-btn__visual">
                        <SmilePlus size={14} aria-hidden="true" />
                      </span>
                    </button>
                    <button
                      type="button"
                      className="chat-action-btn"
                      title="Ответить"
                      aria-label="Ответить на сообщение"
                      onClick={onReply}
                    >
                      <span className="chat-action-btn__visual">
                        <Reply size={14} aria-hidden="true" />
                      </span>
                    </button>
                    {msg.body ? (
                      <button
                        type="button"
                        className="chat-action-btn"
                        title={isCopied ? 'Скопировано' : 'Копировать'}
                        aria-label={isCopied ? 'Скопировано' : 'Копировать текст'}
                        onClick={onCopy}
                      >
                        <span className="chat-action-btn__visual">
                          {isCopied ? (
                            <Check size={14} aria-hidden="true" />
                          ) : (
                            <Copy size={14} aria-hidden="true" />
                          )}
                        </span>
                      </button>
                    ) : null}
                    {isOwn ? (
                      <>
                        <button
                          type="button"
                          className="chat-action-btn"
                          title="Редактировать"
                          aria-label="Редактировать сообщение"
                          onClick={onStartEdit}
                        >
                          <span className="chat-action-btn__visual">
                            <Pencil size={14} aria-hidden="true" />
                          </span>
                        </button>
                        <button
                          type="button"
                          className="chat-action-btn"
                          title="Удалить"
                          aria-label="Удалить сообщение"
                          onClick={onRequestDelete}
                        >
                          <span className="chat-action-btn__visual">
                            <Trash2 size={14} aria-hidden="true" />
                          </span>
                        </button>
                      </>
                    ) : null}
                  </>
                )}
              </div>
            </>
          ) : null}
        </div>

        {pickerOpen && !isDeleted ? (
          <div
            className="chat-reaction-picker"
            data-chat-reaction-picker=""
            role="toolbar"
            aria-label="Выбор реакции"
          >
            {CHAT_REACTION_KEYS.map((key) => {
              const reacted = msg.reactions.some((r) => r.reaction === key && r.reactedByMe);
              return (
                <button
                  key={key}
                  type="button"
                  className="chat-reaction-picker__btn"
                  data-active={reacted || undefined}
                  title={REACTION_LABELS[key]}
                  aria-label={REACTION_LABELS[key]}
                  aria-pressed={reacted}
                  onClick={() => onToggleReaction(key)}
                >
                  <span className="chat-reaction-picker__visual">
                    {renderReactionIcon(key, 15)}
                  </span>
                </button>
              );
            })}
          </div>
        ) : null}

        {msg.reactions.length > 0 && !isDeleted ? (
          <div className="chat-reactions" aria-label="Реакции">
            {msg.reactions.map((item) => (
              <button
                key={item.reaction}
                type="button"
                className="chat-reaction-pill"
                data-active={item.reactedByMe || undefined}
                title={REACTION_LABELS[item.reaction]}
                aria-label={`${REACTION_LABELS[item.reaction]}: ${item.count}`}
                aria-pressed={item.reactedByMe}
                onClick={() => onToggleReaction(item.reaction)}
              >
                <span className="chat-reaction-pill__visual">
                  {renderReactionIcon(item.reaction, 13)}
                  <span className="num">{item.count}</span>
                </span>
              </button>
            ))}
          </div>
        ) : null}
      </article>
    </Fragment>
  );
}
