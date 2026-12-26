#!/usr/bin/env bun
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { normalizeNote, validateHomework, validateNote, type LeafQuestion, type NormalizedNote } from '../lib.ts';
import { formatNoteMarkdown, slugifyFilename } from '../shared/math/frontmatter.ts';

const FOLDER_TOPIC_MAP: Record<string, string> = {
  '02-drobi': 'Дроби и проценты',
  '03-procenty': 'Дроби и проценты',
  '04-proporcii': 'Пропорции и отношения',
  '05-uravneniya': 'Линейные уравнения',
  '06-tekstovye-zadachi': 'Текстовые задачи',
  '07-geometriya': 'Геометрия',
  '08-veroyatnost-i-statistika': 'Вероятность и статистика',
  '09-podgotovka-k-ege': 'Подготовка к экзамену',
};

const FRACTION_RE = /^(-?\d+)\s*\/\s*(-?\d+)$/;
const NUMBER_RE = /^[+-]?\d+(?:[.,]\d+)?$/;

export interface ParseLibraryMarkdownOptions {
  sourcePath?: string;
  topic?: string;
  order?: number;
}

export interface ParsedLibraryNote extends NormalizedNote {
  id: string;
  order: number;
  sourceUrl: string;
  filename: string;
  markdown: string;
}

export type ParseLibraryMarkdownResult =
  | { ok: true; note: ParsedLibraryNote; error?: undefined }
  | { ok: false; error: string; note?: undefined };

export interface ExtractQuestionsOptions {
  sourcePath?: string;
  topic?: string;
  difficulty?: number;
}

export interface ExtractedBankQuestion {
  id: string;
  topic: string;
  difficulty: number;
  sourceUrl?: string;
  question: LeafQuestion;
}

interface ParsedAnswerToken {
  type: 'fraction' | 'number' | 'open';
  answer: string | number;
}

interface CliOptions {
  input: string;
  mode: string;
  out: string;
  topic: string;
  limit: number | null;
  dryRun: boolean;
  help: boolean;
}

function normalizeWhitespace(text: unknown): string {
  return String(text || '')
    .replace(/\uFEFF/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/[−–—]/g, (ch: string, offset: number, str: string) => {
      // Convert Unicode minus before digits to ASCII minus
      const next = str[offset + 1] || '';
      if (ch === '−' && /\d/.test(next)) return '-';
      return ch;
    });
}

function inferTopicFromPath(sourcePath: string | undefined): string {
  if (!sourcePath) return '';
  const parts = String(sourcePath).replace(/\\/g, '/').split('/');
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    const seg = parts[i].toLowerCase();
    if (FOLDER_TOPIC_MAP[seg]) return FOLDER_TOPIC_MAP[seg];
  }
  return '';
}

function cleanEditorialText(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '')
    .replace(/!+/g, '.')
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function summarizeBody(content: string): string {
  const lines = content
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#') && !line.startsWith('>') && !line.startsWith('|') && !line.startsWith('- '));
  const candidate = (lines[0] || '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
  if (!candidate) return '';
  const sentenceMatch = /^(.{20,240}?[.])(?:\s|$)/.exec(candidate);
  const summary = sentenceMatch ? sentenceMatch[1] : candidate.slice(0, 240);
  return summary.slice(0, 280);
}

/**
 * Parses a raw scraped Markdown file from `library/` (mathprosto, sdamgia, textbooks)
 * into a clean frontmatter-formatted draft lesson compatible with `content/notes/`.
 */
export function parseLibraryMarkdown(
  markdown: string,
  options: ParseLibraryMarkdownOptions = {},
): ParseLibraryMarkdownResult {
  const raw = normalizeWhitespace(markdown);
  const lines = raw.split('\n');

  let title = '';
  let sourceUrl = '';
  const bodyLines: string[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!title && /^#\s+/.test(trimmed)) {
      title = trimmed.replace(/^#\s+/, '').replace(/\s+#+\s*$/, '').replace(/!+/g, '').trim();
      continue;
    }
    if (!sourceUrl && /^Источник:\s*https?:\/\//i.test(trimmed)) {
      sourceUrl = trimmed.replace(/^Источник:\s*/i, '').trim();
      continue;
    }
    if (/^Заданий в каталоге:/i.test(trimmed)) {
      continue;
    }
    // Strip scraped local image references
    if (/^!\[[^\]]*\]\([^)]+\)\s*$/.test(trimmed)) {
      continue;
    }
    bodyLines.push(lines[i]);
  }

  // Promote standalone "Важно!" / "Запомните!" cues into editorial callouts
  const formattedLines: string[] = [];
  for (let i = 0; i < bodyLines.length; i += 1) {
    const trimmed = bodyLines[i].trim();
    if (/^(Запомните|Важно)[!.:]?\s*$/i.test(trimmed)) {
      let nextIdx = i + 1;
      while (nextIdx < bodyLines.length && !bodyLines[nextIdx].trim()) nextIdx += 1;
      if (nextIdx < bodyLines.length) {
        const calloutText = cleanEditorialText(bodyLines[nextIdx]);
        if (calloutText) {
          formattedLines.push(`> **Важно.** ${calloutText}`);
          formattedLines.push('');
          i = nextIdx;
          continue;
        }
      }
      continue;
    }
    if (/^Правило[!.:]?\s*$/i.test(trimmed)) {
      let nextIdx = i + 1;
      while (nextIdx < bodyLines.length && !bodyLines[nextIdx].trim()) nextIdx += 1;
      if (nextIdx < bodyLines.length) {
        const calloutText = cleanEditorialText(bodyLines[nextIdx]);
        if (calloutText) {
          formattedLines.push(`> **Правило.** ${calloutText}`);
          formattedLines.push('');
          i = nextIdx;
          continue;
        }
      }
      continue;
    }
    formattedLines.push(bodyLines[i]);
  }

  const fallbackTitle = options.sourcePath
    ? path.basename(options.sourcePath, path.extname(options.sourcePath)).replace(/[-_]+/g, ' ').trim()
    : 'Черновик урока';
  const finalTitle = (title || fallbackTitle).slice(0, 160);
  const topic = (
    (typeof options.topic === 'string' && options.topic.trim()) ||
    inferTopicFromPath(options.sourcePath) ||
    'Общая математика'
  ).slice(0, 60);

  const cleanedContent = cleanEditorialText(formattedLines.join('\n')).slice(0, 38000);
  const finalContent = cleanedContent || `Черновик по теме «${finalTitle}».`;
  const summary = summarizeBody(finalContent);
  const slug = slugifyFilename(finalTitle, 'draft-lesson');
  const id = `lib-${slug}`.slice(0, 80);
  const order = Number.isFinite(Number(options.order)) ? Math.trunc(Number(options.order)) : 200;

  const noteInput = {
    id,
    title: finalTitle,
    topic,
    summary,
    order,
    content: finalContent,
  };
  const validationError = validateNote(noteInput);
  if (validationError) {
    return { ok: false, error: validationError };
  }

  const normalized = normalizeNote(noteInput);
  const note: ParsedLibraryNote = {
    id,
    ...normalized,
    order,
    sourceUrl,
    filename: `${slug}.md`,
    markdown: formatNoteMarkdown({ id, ...normalized, order }),
  };

  return { ok: true, note };
}

function parseAnswerToken(rawAnswer: unknown): ParsedAnswerToken | null {
  const cleaned = String(rawAnswer || '')
    .replace(/\u00a0/g, ' ')
    .replace(/−/g, '-')
    .replace(/\.$/, '')
    .trim();
  if (!cleaned) return null;

  const fracMatch = FRACTION_RE.exec(cleaned);
  if (fracMatch) {
    const [, numStr, denStr] = fracMatch;
    const num = Number(numStr);
    const den = Number(denStr);
    if (Number.isSafeInteger(num) && Number.isSafeInteger(den) && den !== 0) {
      return { type: 'fraction', answer: `${num}/${den}` };
    }
  }

  const compactNum = cleaned.replace(/\s+/g, '');
  if (NUMBER_RE.test(compactNum)) {
    const num = Number(compactNum.replace(',', '.'));
    if (Number.isFinite(num)) {
      return { type: 'number', answer: num };
    }
  }

  return { type: 'open', answer: cleaned.slice(0, 4000) };
}

function cleanSdamgiaPrompt(lines: string[]): string {
  const kept: string[] = [];
  let skipNextShort = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    if (/^Источник:/i.test(line)) continue;
    if (/^Тип\s+\d+\s*№/i.test(line)) {
      skipNextShort = true;
      continue;
    }
    if (skipNextShort && /^\d+$/.test(line)) {
      skipNextShort = false;
      continue;
    }
    skipNextShort = false;
    if (/^Раздел кодификатора ФИПИ:/i.test(line)) {
      // Skip metadata lines right under codifier header
      while (i + 1 < lines.length) {
        const peek = lines[i + 1].trim();
        if (peek === 'i' || peek === '' || /\s\.\s/.test(peek) || (kept.length === 0 && peek.length < 70 && !/[?:.]/.test(peek))) {
          i += 1;
          if (peek === 'i') break;
          continue;
        }
        break;
      }
      continue;
    }
    if (line === 'i') continue;
    if (/^!\[[^\]]*\]\([^)]+\)$/.test(line)) continue;
    kept.push(line.replace(/!\[[^\]]*\]\([^)]+\)/g, '').trim());
  }
  return kept
    .filter(Boolean)
    .join(' ')
    .replace(/!+/g, '.')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extracts structured `question_bank`-compatible items from task-based library Markdown
 * (e.g., `sdamgia-*.md` with `### Задача <id>` blocks, `Решение`, and `Ответ:`).
 */
export function extractQuestionsFromLibraryMd(
  markdown: string,
  options: ExtractQuestionsOptions = {},
): ExtractedBankQuestion[] {
  const raw = normalizeWhitespace(markdown);
  const headingMatch = /^#\s+(.+)$/m.exec(raw);
  const fileHeading = headingMatch ? headingMatch[1].trim() : '';
  const defaultTopic = (
    (typeof options.topic === 'string' && options.topic.trim()) ||
    inferTopicFromPath(options.sourcePath) ||
    fileHeading.split('/').pop()?.trim() ||
    'Общая математика'
  ).slice(0, 60);

  const sectionRe = /^#{2,3}\s+(?:Задача|Задание)\s+([A-Za-z0-9_-]+)\s*$/gm;
  const matches = [...raw.matchAll(sectionRe)];
  if (!matches.length) return [];

  const fileSlug = slugifyFilename(
    options.sourcePath ? path.basename(options.sourcePath, path.extname(options.sourcePath)) : fileHeading || 'batch',
    'batch',
  ).slice(0, 32);

  const items: ExtractedBankQuestion[] = [];
  for (let idx = 0; idx < matches.length; idx += 1) {
    const match = matches[idx];
    const problemNum = match[1];
    const start = (match.index ?? 0) + match[0].length;
    const end = idx + 1 < matches.length ? (matches[idx + 1].index ?? raw.length) : raw.length;
    const block = raw.slice(start, end).trim();
    const blockLines = block.split('\n');

    let sourceUrl = '';
    let codifierTopic = '';
    for (let i = 0; i < blockLines.length; i += 1) {
      const trimmed = blockLines[i].trim();
      if (!sourceUrl && /^Источник:\s*https?:\/\//i.test(trimmed)) {
        sourceUrl = trimmed.replace(/^Источник:\s*/i, '').trim();
      }
      if (!codifierTopic && /^Раздел кодификатора ФИПИ:/i.test(trimmed)) {
        const inline = trimmed.replace(/^Раздел кодификатора ФИПИ:\s*/i, '').trim();
        if (inline) {
          codifierTopic = inline;
        } else if (i + 1 < blockLines.length && blockLines[i + 1].trim()) {
          codifierTopic = blockLines[i + 1].trim();
        }
      }
    }

    const answerMatches = [...block.matchAll(/^Ответ\s*:?\s*\n?\s*:?\s*(.+)$/gim)];
    let rawAnswer = '';
    for (let i = answerMatches.length - 1; i >= 0; i -= 1) {
      const candidate = answerMatches[i][1].replace(/^:\s*/, '').trim();
      if (candidate) {
        rawAnswer = candidate;
        break;
      }
    }

    // Split statement vs solution
    const solutionIdx = blockLines.findIndex((line) => /^Решение\.?\s*$/i.test(line.trim()));
    const answerIdx = blockLines.findIndex((line) => /^Ответ\s*:?/i.test(line.trim()));
    const promptEnd =
      solutionIdx !== -1
        ? solutionIdx
        : answerIdx !== -1
          ? answerIdx
          : blockLines.length;

    const prompt = cleanSdamgiaPrompt(blockLines.slice(0, promptEnd));
    if (!prompt || prompt.length < 10) continue;

    let solutionText = '';
    if (solutionIdx !== -1) {
      const solEnd = answerIdx > solutionIdx ? answerIdx : blockLines.length;
      solutionText = cleanEditorialText(
        blockLines
          .slice(solutionIdx + 1, solEnd)
          .filter((l) => l.trim() !== '.')
          .join('\n'),
      );
    }

    const parsedAnswer = parseAnswerToken(rawAnswer);
    if (!parsedAnswer) continue;

    const topic = (
      (typeof options.topic === 'string' && options.topic.trim()) ||
      inferTopicFromPath(options.sourcePath) ||
      codifierTopic ||
      defaultTopic
    ).slice(0, 60);

    const id = `qb-lib-${fileSlug}-${problemNum}`.slice(0, 80);
    const difficulty =
      typeof options.difficulty === 'number' && Number.isInteger(options.difficulty)
        ? Math.min(5, Math.max(1, options.difficulty))
        : parsedAnswer.type === 'open'
          ? 3
          : 2;

    const question: LeafQuestion = {
      id,
      type: parsedAnswer.type,
      topic,
      prompt: prompt.slice(0, 1000),
      answer: parsedAnswer.answer,
      ...(solutionText && parsedAnswer.type !== 'open' ? { hint: solutionText.slice(0, 280) } : {}),
      ...(parsedAnswer.type === 'open' ? { maxPoints: 2 } : {}),
    };

    if (validateHomework({ title: 'import', questions: [question] }) !== null) {
      continue;
    }

    items.push({
      id,
      topic,
      difficulty,
      ...(sourceUrl ? { sourceUrl } : {}),
      question,
    });
  }

  return items;
}

function collectMarkdownFiles(targetPath: string): string[] {
  const resolved = path.resolve(targetPath);
  if (!existsSync(resolved)) {
    throw new Error(`Путь не найден: ${targetPath}`);
  }
  const stat = statSync(resolved);
  if (stat.isFile()) {
    return /\.md$/i.test(resolved) ? [resolved] : [];
  }
  const out: string[] = [];
  function walk(dir: string): void {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name, 'en'),
    );
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'images') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
        const lower = entry.name.toLowerCase();
        if (lower === 'readme.md' || lower === 'index.md') continue;
        out.push(full);
      }
    }
  }
  walk(resolved);
  return out;
}

function parseCliArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    input: 'library',
    mode: 'notes',
    out: '',
    topic: '',
    limit: null,
    dryRun: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--in' && argv[i + 1]) opts.input = argv[++i];
    else if (arg === '--mode' && argv[i + 1]) opts.mode = argv[++i];
    else if (arg === '--out' && argv[i + 1]) opts.out = argv[++i];
    else if (arg === '--topic' && argv[i + 1]) opts.topic = argv[++i];
    else if (arg === '--limit' && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isInteger(n) && n > 0) opts.limit = n;
    }
  }
  return opts;
}

function runCli(): void {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(`Использование:
  bun scripts/import-library.ts [--in <path>] --mode <notes|bank> [--out <path>] [--topic <name>] [--limit <N>] [--dry-run]

Режимы:
  --mode notes   формирует черновики уроков с YAML frontmatter в каталог --out
  --mode bank    извлекает задачи (sdamgia и аналоги) в JSON-файл --out

Опции:
  --in <path>    исходный файл или каталог (по умолчанию library)
  --topic <name> фильтр по теме/разделу и подпись темы при импорте
  --limit <N>    максимальное число выгружаемых уроков или заданий
  --dry-run      только проверка и статистика без записи на диск`);
    process.exit(0);
  }

  if (!['notes', 'bank'].includes(opts.mode)) {
    console.error(`Неизвестный режим --mode ${opts.mode}. Используйте notes или bank.`);
    process.exit(1);
  }

  if (!opts.dryRun && !opts.out) {
    console.error('Укажите путь вывода --out или запустите с --dry-run.');
    process.exit(1);
  }

  const files = collectMarkdownFiles(opts.input);
  const topicFilterLower = opts.topic.trim().toLowerCase();

  if (opts.mode === 'notes') {
    const notes: ParsedLibraryNote[] = [];
    let order = 200;
    for (const filePath of files) {
      if (opts.limit !== null && notes.length >= opts.limit) break;
      const raw = readFileSync(filePath, 'utf8');
      const parsed = parseLibraryMarkdown(raw, {
        sourcePath: filePath,
        order,
      });
      if (!parsed.ok) continue;
      if (topicFilterLower) {
        const hay = `${parsed.note.topic} ${parsed.note.title} ${filePath}`.toLowerCase();
        if (!hay.includes(topicFilterLower)) continue;
      }
      notes.push(parsed.note);
      order += 10;
    }

    if (!opts.dryRun) {
      const outDir = path.resolve(opts.out);
      mkdirSync(outDir, { recursive: true });
      for (const note of notes) {
        writeFileSync(path.join(outDir, note.filename), `${note.markdown}\n`, 'utf8');
      }
    }
    const prefix = opts.dryRun ? '[dry-run] ' : '';
    console.log(`${prefix}Просканировано файлов: ${files.length}, подготовлено уроков: ${notes.length}.`);
    return;
  }

  const questions: ExtractedBankQuestion[] = [];
  const seenIds = new Set<string>();
  for (const filePath of files) {
    if (opts.limit !== null && questions.length >= opts.limit) break;
    const raw = readFileSync(filePath, 'utf8');
    const extracted = extractQuestionsFromLibraryMd(raw, { sourcePath: filePath });
    for (const item of extracted) {
      if (opts.limit !== null && questions.length >= opts.limit) break;
      if (topicFilterLower) {
        const hay = `${item.topic} ${item.question.prompt} ${filePath}`.toLowerCase();
        if (!hay.includes(topicFilterLower)) continue;
      }
      if (seenIds.has(item.id)) continue;
      seenIds.add(item.id);
      questions.push(item);
    }
  }

  if (!opts.dryRun) {
    const outFile = path.resolve(opts.out);
    mkdirSync(path.dirname(outFile), { recursive: true });
    writeFileSync(outFile, `${JSON.stringify(questions, null, 2)}\n`, 'utf8');
  }
  const prefix = opts.dryRun ? '[dry-run] ' : '';
  console.log(`${prefix}Просканировано файлов: ${files.length}, извлечено заданий: ${questions.length}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runCli();
}
