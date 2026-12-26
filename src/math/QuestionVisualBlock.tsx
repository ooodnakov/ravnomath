import { ChevronDown } from 'lucide-react';
import type { QuestionVisual } from '../types';
import { isDiagramKind, parseDiagram } from '../../shared/math/diagram';
import { MathDiagram } from './MathDiagram';
import { MathText } from './MathText';
import './question-visual.css';

const MAX_VISUAL_SPEC_LEN = 8000;
const MAX_VISUAL_URL_LEN = 1000;
const MAX_VISUAL_TEXT_LEN = 300;

export type VisualDraftKind = '' | 'plot' | 'geometry' | 'numberline' | 'chart' | 'image';

export interface VisualDraft {
  kind: VisualDraftKind;
  spec: string;
  url: string;
  alt: string;
  caption: string;
}

export function emptyVisualDraft(): VisualDraft {
  return { kind: '', spec: '', url: '', alt: '', caption: '' };
}

export function visualToDraft(visual?: QuestionVisual | null): VisualDraft {
  if (!visual) return emptyVisualDraft();
  return {
    kind: visual.kind,
    spec: typeof visual.spec === 'string' ? visual.spec : '',
    url: typeof visual.url === 'string' ? visual.url : '',
    alt: typeof visual.alt === 'string' ? visual.alt : '',
    caption: typeof visual.caption === 'string' ? visual.caption : '',
  };
}

export function previewVisualFromDraft(draft: VisualDraft): QuestionVisual | null {
  if (!draft.kind) return null;
  const caption = draft.caption.trim();
  if (isDiagramKind(draft.kind)) {
    const spec = draft.spec.trim();
    if (!spec) return null;
    return {
      kind: draft.kind,
      spec,
      ...(caption ? { caption } : {}),
    };
  }
  const url = draft.url.trim();
  if (!isSafeVisualImageUrl(url)) return null;
  const alt = draft.alt.trim();
  return {
    kind: 'image',
    url,
    ...(alt ? { alt } : {}),
    ...(caption ? { caption } : {}),
  };
}

export function draftToVisual(
  draft: VisualDraft,
): { ok: true; visual: QuestionVisual | undefined } | { ok: false; error: string } {
  if (!draft.kind) return { ok: true, visual: undefined };
  const caption = draft.caption.trim();
  if (caption.length > MAX_VISUAL_TEXT_LEN) {
    return { ok: false, error: 'Подпись иллюстрации не должна превышать 300 символов.' };
  }
  if (isDiagramKind(draft.kind)) {
    const spec = draft.spec.trim();
    if (!spec || spec.length > MAX_VISUAL_SPEC_LEN) {
      return {
        ok: false,
        error: 'Для графической схемы укажите описание spec до 8000 символов.',
      };
    }
    const parsed = parseDiagram(draft.kind, spec);
    if (!parsed.ok) {
      return { ok: false, error: parsed.error };
    }
    return {
      ok: true,
      visual: {
        kind: draft.kind,
        spec,
        ...(caption ? { caption } : {}),
      },
    };
  }

  const url = draft.url.trim();
  if (!isSafeVisualImageUrl(url)) {
    return {
      ok: false,
      error: 'Укажите безопасный URL изображения, начинающийся с / или https://.',
    };
  }
  const alt = draft.alt.trim();
  if (alt.length > MAX_VISUAL_TEXT_LEN) {
    return { ok: false, error: 'Описание alt не должно превышать 300 символов.' };
  }
  return {
    ok: true,
    visual: {
      kind: 'image',
      url,
      ...(alt ? { alt } : {}),
      ...(caption ? { caption } : {}),
    },
  };
}

export function isSafeVisualImageUrl(url: string | undefined | null): url is string {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > MAX_VISUAL_URL_LEN) return false;
  if (/[\s\u0000-\u001f]/.test(trimmed)) return false;
  if (trimmed.startsWith('/')) {
    return !trimmed.startsWith('//');
  }
  return trimmed.startsWith('https://') && trimmed.length > 'https://'.length;
}

export interface QuestionVisualBlockProps {
  visual?: QuestionVisual | null;
  className?: string;
}

export function QuestionVisualBlock({ visual, className }: QuestionVisualBlockProps) {
  if (!visual) return null;

  const extraClass = className ? ` ${className}` : '';

  if (isDiagramKind(visual.kind)) {
    const spec = typeof visual.spec === 'string' ? visual.spec.trim() : '';
    if (!spec) return null;
    const caption = typeof visual.caption === 'string' ? visual.caption.trim() : '';

    return (
      <div className={`question-visual question-visual--diagram${extraClass}`}>
        <MathDiagram kind={visual.kind} source={spec} />
        {caption ? (
          <p className="question-visual__caption">
            <MathText text={caption} />
          </p>
        ) : null}
      </div>
    );
  }

  if (visual.kind === 'image') {
    if (!isSafeVisualImageUrl(visual.url)) return null;
    const safeUrl = visual.url.trim();
    const caption = typeof visual.caption === 'string' ? visual.caption.trim() : '';
    const alt =
      (typeof visual.alt === 'string' && visual.alt.trim()) ||
      caption ||
      'Иллюстрация к заданию';

    return (
      <figure className={`question-visual question-visual--image${extraClass}`}>
        <div className="question-visual__frame">
          <img
            src={safeUrl}
            alt={alt}
            width={640}
            height={420}
            className="question-visual__img"
            loading="lazy"
            decoding="async"
          />
        </div>
        {caption ? (
          <figcaption className="question-visual__caption">
            <MathText text={caption} />
          </figcaption>
        ) : null}
      </figure>
    );
  }

  return null;
}

export interface QuestionSolutionBlockProps {
  solution?: string | null;
  className?: string;
  defaultOpen?: boolean;
  label?: string;
}

export function QuestionSolutionBlock({
  solution,
  className,
  defaultOpen = false,
  label = 'Пошаговое решение',
}: QuestionSolutionBlockProps) {
  const trimmed = typeof solution === 'string' ? solution.trim() : '';
  if (!trimmed) return null;

  const extraClass = className ? ` ${className}` : '';

  return (
    <details className={`question-solution${extraClass}`} open={defaultOpen || undefined}>
      <summary className="question-solution__summary">
        <span>{label}</span>
        <ChevronDown
          size={16}
          className="question-solution__chevron"
          aria-hidden="true"
        />
      </summary>
      <div className="question-solution__body">
        <MathText text={trimmed} />
      </div>
    </details>
  );
}
