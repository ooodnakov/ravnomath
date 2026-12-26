import type { MouseEvent } from 'react';
import {
  ArrowUpRight,
  BookOpen,
  ClipboardList,
  FileCheck,
  PenTool,
  X,
} from 'lucide-react';
import { isPlainLeftClick } from '../../navigation';
import type { ChatContextRef, ChatContextRefType } from '../chatApi';
import { formatHomeworkExamTypeLabel } from '../../../shared/homework/examLabels.ts';
import { resolveContextRefUrl } from './chatFormat';

const TYPE_LABELS: Record<ChatContextRefType, string> = {
  lesson: 'Урок',
  assignment: 'Задание',
  submission: 'Работа',
  exam_variant: 'Вариант',
  whiteboard: 'Доска',
};

const SUBMISSION_STATUS_LABELS: Record<string, string> = {
  submitted: 'На проверке',
  in_review: 'Проверяется',
  reviewed: 'Проверено',
  needs_revision: 'На доработке',
  revision: 'На доработке',
};

function renderTypeIcon(type: ChatContextRefType, size = 16) {
  switch (type) {
    case 'lesson':
      return <BookOpen size={size} aria-hidden="true" />;
    case 'assignment':
    case 'submission':
      return <ClipboardList size={size} aria-hidden="true" />;
    case 'exam_variant':
      return <FileCheck size={size} aria-hidden="true" />;
    case 'whiteboard':
      return <PenTool size={size} aria-hidden="true" />;
  }
}

export function formatContextRefMeta(ref: ChatContextRef): string {
  const parts: string[] = [TYPE_LABELS[ref.type]];
  switch (ref.type) {
    case 'lesson':
      if (ref.topic) parts.push(ref.topic);
      break;
    case 'assignment':
      if (ref.questionLabel) {
        parts.push(`Задача ${ref.questionLabel}`);
      } else if (ref.questionIndex !== undefined) {
        parts.push(`Задача ${ref.questionIndex + 1}`);
      }
      break;
    case 'submission':
      if (ref.score !== undefined && ref.score !== null) {
        parts.push(
          ref.maxScore !== undefined && ref.maxScore !== null
            ? `${ref.score} из ${ref.maxScore}`
            : `${ref.score} б.`,
        );
      }
      if (ref.status) {
        parts.push(SUBMISSION_STATUS_LABELS[ref.status] ?? ref.status);
      }
      break;
    case 'exam_variant': {
      const examLabel = formatHomeworkExamTypeLabel(ref.examType);
      if (examLabel) parts.push(examLabel);
      if (ref.taskNumber !== undefined) parts.push(`Задание ${ref.taskNumber}`);
      break;
    }
    case 'whiteboard':
      break;
  }
  return parts.join(' · ');
}

export interface ChatContextCardProps {
  contextRef: ChatContextRef;
  variant?: 'message' | 'composer';
  mode?: 'student' | 'teacher';
  onNavigate?: (to: string) => void;
  onRemove?: () => void;
}

export function ChatContextCard({
  contextRef,
  variant = 'message',
  mode,
  onNavigate,
  onRemove,
}: ChatContextCardProps) {
  const meta = formatContextRefMeta(contextRef);
  const resolvedUrl = resolveContextRefUrl(contextRef, mode);

  const handleLinkClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!onNavigate || !isPlainLeftClick(event)) return;
    if (/^https?:\/\//i.test(resolvedUrl)) return;
    event.preventDefault();
    onNavigate(resolvedUrl);
  };

  if (variant === 'composer') {
    return (
      <div className="chat-context-card chat-context-card--composer" role="region" aria-label="Прикреплённый материал">
        <span className="chat-context-card__icon">{renderTypeIcon(contextRef.type, 16)}</span>
        <div className="chat-context-card__body">
          <span className="chat-context-card__meta">{meta}</span>
          <span className="chat-context-card__title">{contextRef.title}</span>
        </div>
        {onRemove ? (
          <button
            type="button"
            className="icon-btn chat-context-card__remove"
            aria-label="Убрать прикреплённый материал"
            onClick={onRemove}
          >
            <X size={16} aria-hidden="true" />
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <a
      href={resolvedUrl}
      className="chat-context-card chat-context-card--message"
      onClick={handleLinkClick}
    >
      <span className="chat-context-card__icon">{renderTypeIcon(contextRef.type, 16)}</span>
      <span className="chat-context-card__body">
        <span className="chat-context-card__meta">{meta}</span>
        <span className="chat-context-card__title">{contextRef.title}</span>
      </span>
      <ArrowUpRight size={15} className="chat-context-card__arrow" aria-hidden="true" />
    </a>
  );
}
