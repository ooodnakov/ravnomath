/**
 * Minimal YAML frontmatter parser and serializer for study note `.md` files.
 */

export interface NoteTextbookFrontmatterRef {
  textbookId: string;
  section: string;
  pages: string;
}

export interface NoteTextbookFrontmatterInput {
  textbookId: string;
  section?: string;
  pages?: string;
}

export interface ParsedNoteMarkdown {
  id: string;
  title: string;
  topic: string;
  summary: string;
  order: number | null;
  grade?: number | null;
  subject?: string;
  content: string;
  textbooks?: NoteTextbookFrontmatterRef[];
}

export interface ParseNoteMarkdownOptions {
  fallbackTitle?: string;
  fallbackTopic?: string;
  fallbackOrder?: number | null;
  fallbackGrade?: number | null;
  fallbackSubject?: string;
}

export interface FormatNoteMarkdownInput {
  id?: string;
  title: string;
  topic?: string;
  summary?: string;
  order?: number | null;
  grade?: number | null;
  subject?: string;
  content: string;
  textbooks?: ReadonlyArray<NoteTextbookFrontmatterInput>;
}

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const LEADING_H1_RE = /^#\s+(.+?)\s*#*\s*(?:\r?\n|$)/;

const TRANSLIT_MAP: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh',
  з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o',
  п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts',
  ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

function unquote(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return typeof parsed === 'string' ? parsed : trimmed.slice(1, -1);
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

function formatYamlValue(value: unknown): string {
  const clean = String(value).replace(/\r?\n/g, ' ').trim();
  if (!clean) return '""';
  if (/[:#[\]{}&*!|>'"%@`]|^\s|\s$/.test(clean)) {
    return JSON.stringify(clean);
  }
  return clean;
}

export function stripNumericPrefix(name: string): string {
  return name.replace(/^\d+[-_.\s]+/, '').trim();
}

export function numericPrefixOf(name: string): number | null {
  const match = /^(\d+)[-_.\s]+/.exec(name);
  if (!match) return null;
  const num = Number(match[1]);
  return Number.isSafeInteger(num) ? num : null;
}

export function humanizeSlug(name: string): string {
  const base = stripNumericPrefix(name.replace(/\.md$/i, ''));
  if (!base) return '';
  const words = base.replace(/[-_]+/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : '';
}

export function slugifyFilename(title: string, fallback = 'note'): string {
  const lower = String(title || '').toLowerCase();
  let out = '';
  for (const ch of lower) {
    if (ch in TRANSLIT_MAP) out += TRANSLIT_MAP[ch];
    else if (/[a-z0-9]/.test(ch)) out += ch;
    else if (/[\s\-_/.]/.test(ch)) out += '-';
  }
  const slug = out.replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 64);
  return slug || fallback;
}

function assignTextbookField(
  target: NoteTextbookFrontmatterRef,
  rawKey: string,
  value: string,
): void {
  const key = rawKey.trim().toLowerCase();
  if (key === 'id' || key === 'textbookid' || key === 'textbook_id') {
    target.textbookId = value;
  } else if (key === 'section') {
    target.section = value;
  } else if (key === 'pages') {
    target.pages = value;
  }
}

function parseShorthandTextbookItem(raw: string): NoteTextbookFrontmatterRef {
  const parts = raw.split('|').map((part) => unquote(part));
  return {
    textbookId: (parts[0] || '').trim(),
    section: (parts[1] || '').trim(),
    pages: parts.slice(2).join(' | ').trim(),
  };
}

/**
 * Parses a Markdown study note with optional YAML frontmatter.
 * Supported frontmatter fields: `id`, `title`, `topic`, `summary`, `order`, `grade`, `subject`, `textbooks`.
 */
export function parseNoteMarkdown(
  raw: string,
  options: ParseNoteMarkdownOptions = {},
): ParsedNoteMarkdown {
  const normalized = String(raw || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const meta: Record<string, string> = {};
  const textbooks: NoteTextbookFrontmatterRef[] = [];
  let body = normalized;

  const fmMatch = FRONTMATTER_RE.exec(normalized);
  if (fmMatch) {
    body = normalized.slice(fmMatch[0].length);
    let inTextbooks = false;
    let currentTextbook: NoteTextbookFrontmatterRef | null = null;

    const flushTextbook = () => {
      if (currentTextbook && currentTextbook.textbookId.trim()) {
        textbooks.push({
          textbookId: currentTextbook.textbookId.trim(),
          section: currentTextbook.section.trim(),
          pages: currentTextbook.pages.trim(),
        });
      }
      currentTextbook = null;
    };

    for (const line of fmMatch[1].split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const indent = line.length - line.trimStart().length;

      if (inTextbooks) {
        if (indent === 0 && !trimmed.startsWith('-')) {
          flushTextbook();
          inTextbooks = false;
        } else {
          if (trimmed === '-' || trimmed.startsWith('- ')) {
            flushTextbook();
            const itemRest = trimmed.slice(1).trim();
            if (!itemRest) {
              currentTextbook = { textbookId: '', section: '', pages: '' };
            } else {
              const fieldMatch = /^(id|textbookid|textbook_id|section|pages)\s*:(.*)$/i.exec(itemRest);
              if (fieldMatch) {
                currentTextbook = { textbookId: '', section: '', pages: '' };
                assignTextbookField(currentTextbook, fieldMatch[1], unquote(fieldMatch[2]));
              } else {
                currentTextbook = parseShorthandTextbookItem(itemRest);
              }
            }
          } else if (currentTextbook) {
            const colon = trimmed.indexOf(':');
            if (colon > 0) {
              assignTextbookField(
                currentTextbook,
                trimmed.slice(0, colon),
                unquote(trimmed.slice(colon + 1)),
              );
            }
          }
          continue;
        }
      }

      const colon = trimmed.indexOf(':');
      if (colon <= 0) continue;
      const key = trimmed.slice(0, colon).trim().toLowerCase();
      const rawValue = trimmed.slice(colon + 1).trim();

      if (key === 'textbooks') {
        if (!rawValue) {
          inTextbooks = true;
        } else if (rawValue.startsWith('[') && rawValue.endsWith(']')) {
          const inner = rawValue.slice(1, -1).trim();
          if (inner) {
            for (const part of inner.split(',')) {
              const item = parseShorthandTextbookItem(part.trim());
              if (item.textbookId) textbooks.push(item);
            }
          }
        }
        continue;
      }

      const value = unquote(rawValue);
      meta[key] = value;
    }

    flushTextbook();
  }

  body = body.trim();

  let title = typeof meta.title === 'string' ? meta.title.trim() : '';
  if (!title) {
    const h1Match = LEADING_H1_RE.exec(body);
    if (h1Match) {
      title = h1Match[1].trim();
      body = body.slice(h1Match[0].length).trim();
    } else if (options.fallbackTitle) {
      title = String(options.fallbackTitle).trim();
    }
  }

  const topic =
    typeof meta.topic === 'string' && meta.topic.trim()
      ? meta.topic.trim()
      : typeof options.fallbackTopic === 'string'
        ? options.fallbackTopic.trim()
        : '';

  const summary = typeof meta.summary === 'string' ? meta.summary.trim() : '';
  const id = typeof meta.id === 'string' ? meta.id.trim() : '';

  let order: number | null = null;
  if (meta.order !== undefined && meta.order !== '') {
    const parsed = Number(meta.order);
    if (Number.isFinite(parsed)) order = Math.trunc(parsed);
  }
  if (order === null && typeof options.fallbackOrder === 'number' && Number.isFinite(options.fallbackOrder)) {
    order = Math.trunc(options.fallbackOrder);
  }

  let grade: number | null = null;
  if (meta.grade !== undefined && meta.grade !== '') {
    const rawGrade = meta.grade.trim();
    if (/^-?\d+$/.test(rawGrade)) {
      const parsedGrade = Number(rawGrade);
      if (Number.isSafeInteger(parsedGrade)) grade = parsedGrade;
    }
  }
  if (
    grade === null &&
    typeof options.fallbackGrade === 'number' &&
    Number.isSafeInteger(options.fallbackGrade)
  ) {
    grade = options.fallbackGrade;
  }

  const subject =
    typeof meta.subject === 'string' && meta.subject.trim()
      ? meta.subject.trim()
      : typeof options.fallbackSubject === 'string'
        ? options.fallbackSubject.trim()
        : '';

  return {
    id,
    title,
    topic,
    summary,
    order,
    content: body,
    ...(grade !== null ? { grade } : {}),
    ...(subject ? { subject } : {}),
    ...(textbooks.length > 0 ? { textbooks } : {}),
  };
}

/**
 * Counts top-level Markdown sections (`#`/`##`, falling back to `###`) without building an AST.
 * Ignores headings inside fenced code blocks and `$$` display math blocks.
 */
export function countMarkdownSections(markdown: string): number {
  if (!markdown) return 0;
  let major = 0;
  let total = 0;
  let fenceChar: '`' | '~' | null = null;
  let fenceLen = 0;
  let inMath = false;

  const lines = markdown.split(/\r?\n/);
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (fenceChar) {
      const closeRe = fenceChar === '`' ? /^(`{3,})\s*$/ : /^(~{3,})\s*$/;
      const closeMatch = closeRe.exec(trimmed);
      if (closeMatch && closeMatch[1].length >= fenceLen) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }
    if (inMath) {
      if (trimmed === '$$') inMath = false;
      continue;
    }
    if (trimmed === '$$') {
      inMath = true;
      continue;
    }
    const openFence = /^(`{3,}|~{3,})/.exec(trimmed);
    if (openFence) {
      fenceChar = openFence[1][0] as '`' | '~';
      fenceLen = openFence[1].length;
      continue;
    }
    const heading = /^(#{1,3})\s+\S/.exec(trimmed);
    if (heading) {
      total += 1;
      if (heading[1].length <= 2) major += 1;
    }
  }
  return major > 0 ? major : total;
}

/**
 * Serializes a study note into a clean `.md` document with YAML frontmatter.
 */
export function formatNoteMarkdown(note: FormatNoteMarkdownInput): string {
  const lines = ['---'];
  if (note.id && String(note.id).trim()) {
    lines.push(`id: ${formatYamlValue(note.id)}`);
  }
  lines.push(`title: ${formatYamlValue(note.title || '')}`);
  if (note.topic && String(note.topic).trim()) {
    lines.push(`topic: ${formatYamlValue(note.topic)}`);
  }
  if (typeof note.grade === 'number' && Number.isInteger(note.grade) && note.grade >= 5 && note.grade <= 11) {
    lines.push(`grade: ${note.grade}`);
  }
  if (note.subject && String(note.subject).trim()) {
    lines.push(`subject: ${formatYamlValue(note.subject)}`);
  }
  if (typeof note.order === 'number' && Number.isFinite(note.order)) {
    lines.push(`order: ${Math.trunc(note.order)}`);
  }
  if (note.summary && String(note.summary).trim()) {
    lines.push(`summary: ${formatYamlValue(note.summary)}`);
  }
  const textbooks = Array.isArray(note.textbooks)
    ? note.textbooks.filter((ref) => ref && typeof ref.textbookId === 'string' && ref.textbookId.trim())
    : [];
  if (textbooks.length > 0) {
    lines.push('textbooks:');
    for (const ref of textbooks) {
      lines.push(`  - id: ${formatYamlValue(ref.textbookId.trim())}`);
      if (ref.section && String(ref.section).trim()) {
        lines.push(`    section: ${formatYamlValue(ref.section)}`);
      }
      if (ref.pages && String(ref.pages).trim()) {
        lines.push(`    pages: ${formatYamlValue(ref.pages)}`);
      }
    }
  }
  lines.push('---', '');
  const content = String(note.content || '').replace(/\r\n?/g, '\n').trim();
  return `${lines.join('\n')}${content}\n`;
}
