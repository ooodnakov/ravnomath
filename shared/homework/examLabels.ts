import type { HomeworkExamKind } from './types.ts';

export const EXAM_KIND_LABELS: Readonly<Record<HomeworkExamKind, string>> = {
  oge: 'ОГЭ',
  ege_profile: 'ЕГЭ Профиль',
  ege_base: 'ЕГЭ База',
  vpr5: 'ВПР · 5 класс',
  vpr6: 'ВПР · 6 класс',
  vpr7: 'ВПР · 7 класс',
  vpr8: 'ВПР · 8 класс',
};

const labels = new Map<string, HomeworkExamKind>();
for (const kind of Object.keys(EXAM_KIND_LABELS) as HomeworkExamKind[]) {
  labels.set(kind, kind);
  labels.set(EXAM_KIND_LABELS[kind].toLowerCase(), kind);
}

/** Old messages may contain display names, generator short titles or the legacy ege_prof code. */
export function resolveHomeworkExamKind(raw: string | null | undefined): HomeworkExamKind | undefined {
  if (!raw) return undefined;
  const key = raw.trim().toLowerCase().replace(/\s+/g, ' ')
    .replace(/ (?:· )?(?:9|11) кл\.$/, '')
    .replace(/^(?:впр|vpr) ?([5-8])(?: класс)?$/, 'vpr$1');
  return labels.get(key === 'ege_prof' ? 'ege_profile' : key);
}

export function formatHomeworkExamTypeLabel(raw: string | null | undefined): string | undefined {
  const value = raw?.trim();
  if (!value) return undefined;
  const kind = resolveHomeworkExamKind(value);
  if (kind) return EXAM_KIND_LABELS[kind];
  if (/^(?:впр|vpr)$/i.test(value)) return 'ВПР';
  if (/^[a-z][a-z0-9]*(?:[_-][a-z0-9]+)+$|^[a-z]+\d+$/i.test(value)) return undefined;
  return value;
}
