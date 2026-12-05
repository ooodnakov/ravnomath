export interface ParsedNoteMarkdown {
  id: string;
  title: string;
  topic: string;
  summary: string;
  order: number | null;
  content: string;
}

export interface ParseNoteMarkdownOptions {
  fallbackTitle?: string;
  fallbackTopic?: string;
  fallbackOrder?: number | null;
}

export function stripNumericPrefix(name: string): string;
export function numericPrefixOf(name: string): number | null;
export function humanizeSlug(name: string): string;
export function slugifyFilename(title: string, fallback?: string): string;
export function parseNoteMarkdown(
  raw: string,
  options?: ParseNoteMarkdownOptions,
): ParsedNoteMarkdown;
export function formatNoteMarkdown(note: {
  id?: string;
  title: string;
  topic?: string;
  summary?: string;
  order?: number | null;
  content: string;
}): string;
