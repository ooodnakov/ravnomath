import { isDiagramKind, parseDiagram } from '../../../shared/math/diagram.ts';
import type { DiagramKind } from '../../../shared/math/diagram.ts';
import type { QuestionVisual } from '../../types.ts';

export const MAX_VISUAL_SPEC_LEN = 8000;
export const MAX_VISUAL_URL_LEN = 1000;
export const MAX_VISUAL_TEXT_LEN = 300;

export type VisualDraftKind = '' | 'plot' | 'geometry' | 'numberline' | 'chart' | 'image';

export interface VisualDraft {
  kind: VisualDraftKind;
  spec: string;
  url: string;
  alt: string;
  caption: string;
}

export const VISUAL_KIND_OPTIONS: ReadonlyArray<{ value: VisualDraftKind; label: string }> = [
  { value: '', label: 'Без иллюстрации' },
  { value: 'plot', label: 'График функции (plot)' },
  { value: 'geometry', label: 'Геометрический чертёж (geometry)' },
  { value: 'numberline', label: 'Числовая прямая (numberline)' },
  { value: 'chart', label: 'Диаграмма (chart)' },
  { value: 'image', label: 'Изображение по ссылке (image)' },
];

export const DIAGRAM_SPEC_LABELS: Record<DiagramKind, string> = {
  plot: 'Описание графика',
  geometry: 'Описание чертежа',
  numberline: 'Описание числовой прямой',
  chart: 'Описание диаграммы',
};

export const DIAGRAM_SPEC_PLACEHOLDERS: Record<DiagramKind, string> = {
  plot: 'x: -5..5\ny: -5..5\nfn: x^2 - 2',
  geometry: 'point: A 0 0\npoint: B 4 0\npoint: C 0 3\npolygon: A B C',
  numberline: 'range: -5..5\ninterval: (-inf..2]\npoint: -1 open "A"',
  chart: 'chart: bar\nvalues: true\nbar: "Янв", 12\nbar: "Фев", 18',
};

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
