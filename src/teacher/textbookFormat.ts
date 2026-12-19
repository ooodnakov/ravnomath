import type { BankItemTextbookSummary, QuestionBankItem } from './teacherTypes';

export interface TextbookLabelSource {
  id?: string;
  title?: string;
  authors?: string;
  grade?: string;
}

const INITIAL_TOKEN_RE = /^[А-ЯЁA-Z]\.?$/;
const EXERCISE_PREFIX_RE = /^(?:№|§|п\.|гл\.|зад(?:ач[аи]?|ани[ея]|(?=\.))?\.?(?:\s|$))/i;

/**
 * Extracts the lead author surname from strings like:
 * - "Атанасян Л. С., Бутузов В. Ф." -> "Атанасян"
 * - "Л. С. Атанасян и др." -> "Атанасян"
 */
export function extractLeadAuthorSurname(authors: string): string {
  const firstAuthor = authors
    .split(/[,;]/)[0]
    ?.replace(/(?:^|\s+)и\s+др\.?(?=\s|$)/gi, '')
    .trim();
  if (!firstAuthor) return '';

  const tokens = firstAuthor.split(/\s+/).filter(Boolean);
  for (const token of tokens) {
    const clean = token.replace(/\.$/, '');
    if (clean.length >= 2 && !INITIAL_TOKEN_RE.test(token)) {
      return clean;
    }
  }
  return tokens[0] ?? '';
}

function normalizeCompactGrade(grade: string): string {
  return grade
    .trim()
    .replace(/\s*(?:кл\.|класс(?:ы|ов)?)\s*$/i, '')
    .trim();
}

/**
 * Formats a concise textbook label for task card badges, e.g. "Атанасян 7–9" or "Никольский 11".
 */
export function formatTextbookShortLabel(tb: TextbookLabelSource): string {
  const surname = tb.authors ? extractLeadAuthorSurname(tb.authors) : '';
  const grade = tb.grade ? normalizeCompactGrade(tb.grade) : '';
  const title = tb.title?.trim() ?? '';

  if (surname) {
    return grade ? `${surname} ${grade}` : surname;
  }
  if (title) {
    if (grade && !title.includes(grade)) {
      return `${title} (${grade})`;
    }
    return title;
  }
  return tb.id?.trim() ?? '';
}

/**
 * Formats an exercise reference without duplicating "№" when the value already carries a marker.
 */
export function formatExerciseRef(exerciseNumber: string | null | undefined): string {
  const trimmed = typeof exerciseNumber === 'string' ? exerciseNumber.trim() : '';
  if (!trimmed) return '';
  if (EXERCISE_PREFIX_RE.test(trimmed)) return trimmed;
  return `№ ${trimmed}`;
}

/**
 * Formats a full compact attribution label for a question bank card,
 * e.g. "Атанасян 7–9 · № 245" or "Атанасян 7–9 · § 14 · № 245".
 */
export function formatBankTextbookAttribution(
  item: Pick<QuestionBankItem, 'textbookId' | 'sectionRef' | 'exerciseNumber' | 'textbook'>,
  textbooksById?: ReadonlyMap<string, TextbookLabelSource>,
): string | null {
  const textbookId = item.textbookId?.trim() ?? '';
  const sectionRef = item.sectionRef?.trim() ?? '';
  const exerciseLabel = formatExerciseRef(item.exerciseNumber);

  const resolvedTextbook: TextbookLabelSource | null =
    item.textbook ?? (textbookId && textbooksById ? textbooksById.get(textbookId) ?? null : null);

  const textbookLabel = resolvedTextbook
    ? formatTextbookShortLabel(resolvedTextbook)
    : textbookId;

  const parts = [textbookLabel, sectionRef, exerciseLabel].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/**
 * Formats a readable option label for textbook `<select>` / `AppSelect` dropdowns.
 */
export function formatTextbookSelectLabel(tb: TextbookLabelSource & { id: string }): string {
  const surname = tb.authors ? extractLeadAuthorSurname(tb.authors) : '';
  const title = tb.title?.trim() ?? '';
  const grade = tb.grade ? normalizeCompactGrade(tb.grade) : '';

  if (surname && title) {
    const hasGrade = grade && title.includes(grade);
    return hasGrade || !grade ? `${surname} — ${title}` : `${surname} — ${title} (${grade} кл.)`;
  }
  if (title) {
    return grade && !title.includes(grade) ? `${title} (${grade} кл.)` : title;
  }
  return tb.id;
}

export function indexTextbooksById<T extends BankItemTextbookSummary | { id: string }>(
  textbooks: ReadonlyArray<T>,
): Map<string, T> {
  const map = new Map<string, T>();
  for (const tb of textbooks) {
    map.set(tb.id, tb);
  }
  return map;
}
