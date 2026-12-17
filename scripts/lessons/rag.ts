import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { FetchLike } from './providers.ts';

export const DEFAULT_RAG_DB_PATH = path.join('.dev', 'lesson-rag.sqlite');
export const DEFAULT_VOYAGE_EMBED_MODEL = 'voyage-4';
export const DEFAULT_VOYAGE_RERANK_MODEL = 'rerank-2.5';
export const DEFAULT_VOYAGE_DIMENSION = 1024;
export const VOYAGE_FREE_TOKEN_QUOTA = 200_000_000;

const DEFAULT_VOYAGE_TIMEOUT_MS = 30_000;
const DEFAULT_VOYAGE_MAX_RETRIES = 3;
const DEFAULT_VOYAGE_BASE_DELAY_MS = 500;
const MAX_VECTOR_SCAN_ROWS = 2_000;

export type RagMode = 'auto' | 'bm25' | 'voyage' | 'hybrid';

export interface RagChunkInput {
  heading: string;
  pageNum: number | null;
  content: string;
}

export interface RetrievedChunk {
  id: number;
  relPath: string;
  sourceKind: string;
  sourceSlug: string;
  sourceDir: string;
  heading: string;
  pageNum: number | null;
  content: string;
  contentHash: string;
  score: number;
  retrievalSource: 'bm25' | 'voyage' | 'hybrid';
}

export interface IndexLibraryOptions {
  libraryDir: string;
  includeProgramDir?: boolean;
  maxChunkChars?: number;
}

export interface IndexLibraryStats {
  filesScanned: number;
  filesIndexed: number;
  filesSkippedUnchanged: number;
  filesPruned: number;
  totalChunks: number;
}

export interface RetrieveQuery {
  queryText: string;
  keywords?: readonly string[];
  sourceTextbooks?: readonly string[];
  sourceDirs?: readonly string[];
  topK?: number;
  mode?: RagMode;
  voyageApiKey?: string;
  voyageBaseUrl?: string;
  embedModel?: string;
  rerankModel?: string;
  embedDimension?: number;
  fetchImpl?: FetchLike;
  allowOverQuota?: boolean;
  timeoutMs?: number;
  maxRetries?: number;
}

export interface VoyageUsageSummary {
  embedTokensUsed: number;
  rerankTokensUsed: number;
  totalTokensUsed: number;
  quotaTokens: number;
  remainingTokens: number;
  byModel: Record<string, number>;
}

export interface VoyageEmbedOptions {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  dimension?: number;
  inputType: 'document' | 'query';
  fetchImpl?: FetchLike;
  allowOverQuota?: boolean;
  timeoutMs?: number;
  maxRetries?: number;
}

export interface VoyageRerankOptions {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  topK?: number;
  fetchImpl?: FetchLike;
  allowOverQuota?: boolean;
  timeoutMs?: number;
  maxRetries?: number;
}

const SKIP_DIRS = new Set(['_logs', '_ocr', 'images', '.git', 'node_modules']);
const SKIP_FILES = new Set(['readme.md', 'index.md', 'sdamgia-katalog.md']);

const RUSSIAN_STOPWORDS = new Set([
  'для', 'или', 'при', 'как', 'что', 'это', 'его', 'она', 'они', 'все', 'всё',
  'без', 'над', 'под', 'про', 'через', 'если', 'тогда', 'также', 'между', 'после',
  'перед', 'класс', 'класса', 'классов', 'урок', 'тема', 'темы', 'задачи', 'задача',
  'решение', 'пример', 'примеры', 'правило', 'свойства', 'основные', 'понятие',
]);

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function resolveVoyageBaseUrl(apiKey: string, overrideBaseUrl?: string): string {
  if (overrideBaseUrl && overrideBaseUrl.trim()) {
    return overrideBaseUrl.trim().replace(/\/+$/, '');
  }
  if (apiKey.trim().startsWith('al-')) {
    return 'https://ai.mongodb.com/v1';
  }
  return 'https://api.voyageai.com/v1';
}

function parseRetryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, 30_000);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, Math.min(dateMs - Date.now(), 30_000));
  }
  return null;
}

async function fetchVoyageJson<T>(
  fetchImpl: FetchLike,
  url: string,
  init: {
    apiKey: string;
    body: unknown;
    endpointLabel: string;
    timeoutMs?: number;
    maxRetries?: number;
    baseDelayMs?: number;
  },
): Promise<T> {
  const timeoutMs = init.timeoutMs ?? DEFAULT_VOYAGE_TIMEOUT_MS;
  const maxRetries = init.maxRetries ?? DEFAULT_VOYAGE_MAX_RETRIES;
  const baseDelayMs = init.baseDelayMs ?? DEFAULT_VOYAGE_BASE_DELAY_MS;
  const payload = JSON.stringify(init.body);
  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${init.apiKey.trim()}`,
          'Content-Type': 'application/json',
        },
        body: payload,
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      const isAbort = err instanceof Error && err.name === 'AbortError';
      const msg = isAbort
        ? `Voyage ${init.endpointLabel} timeout after ${timeoutMs}ms`
        : `Voyage ${init.endpointLabel} network error: ${err instanceof Error ? err.message : String(err)}`;
      lastError = new Error(msg);
      if (attempt < maxRetries) {
        const delay = baseDelayMs * Math.pow(2, attempt);
        await new Promise((resolve) => setTimeout(resolve, delay));
        continue;
      }
      throw lastError;
    }
    clearTimeout(timer);

    if (res.ok) {
      return (await res.json()) as T;
    }

    const errText = await res.text().catch(() => '');
    const status = res.status;
    lastError = new Error(`Voyage ${init.endpointLabel} HTTP ${status}: ${errText.slice(0, 260)}`);
    const retryable = status === 429 || status === 408 || (status >= 500 && status < 600);
    if (retryable && attempt < maxRetries) {
      const retryAfter = parseRetryAfterMs(res.headers.get('retry-after'));
      const backoff = retryAfter ?? baseDelayMs * Math.pow(2, attempt);
      const jitter = Math.round(backoff * 0.15 * Math.random());
      await new Promise((resolve) => setTimeout(resolve, backoff + jitter));
      continue;
    }
    throw lastError;
  }

  throw lastError ?? new Error(`Voyage ${init.endpointLabel} failed`);
}

export function normalizeSourceSlug(relPath: string): {
  sourceKind: 'textbook' | 'topic' | 'program';
  sourceDir: string;
  sourceSlug: string;
} {
  const posix = relPath.replace(/\\/g, '/');
  const parts = posix.split('/');
  const sourceDir = parts.length > 1 ? parts[0] : '';
  const base = path.posix.basename(posix, '.md');

  if (sourceDir === '01-uchebniki') {
    return {
      sourceKind: 'textbook',
      sourceDir,
      sourceSlug: base.replace(/-gpu-ocr$/i, ''),
    };
  }
  if (sourceDir === '00-programma-i-karta-tem') {
    return {
      sourceKind: 'program',
      sourceDir,
      sourceSlug: base,
    };
  }
  return {
    sourceKind: 'topic',
    sourceDir,
    sourceSlug: base,
  };
}

function dehyphenateRussianText(raw: string): string {
  return raw
    .replace(/\uFEFF/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/([А-Яа-яЁё])-\n([а-яё])/g, '$1$2');
}

function isBoilerplateChunk(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 70) return true;
  if (/ISBN\s+978-|УДК\s+\d|ББК\s+\d|Все права защищены|Издательство «Просвещение»/i.test(trimmed) && trimmed.length < 1800) {
    return true;
  }
  const letters = (trimmed.match(/[А-Яа-яЁёA-Za-z]/g) || []).length;
  if (letters < 40) return true;
  return false;
}

function splitLongText(text: string, maxChars: number, overlapChars: number): string[] {
  const clean = text.trim();
  if (clean.length <= maxChars) return [clean];

  const paragraphs = clean.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const pieces: string[] = [];
  let current = '';

  const flush = () => {
    if (current.trim()) pieces.push(current.trim());
    current = '';
  };

  for (const para of paragraphs) {
    if (para.length > maxChars) {
      flush();
      let pos = 0;
      while (pos < para.length) {
        let end = Math.min(para.length, pos + maxChars);
        if (end < para.length) {
          const breakIdx = Math.max(
            para.lastIndexOf('. ', end),
            para.lastIndexOf('\n', end),
            para.lastIndexOf(' ', end),
          );
          if (breakIdx > pos + Math.floor(maxChars * 0.5)) {
            end = breakIdx + 1;
          }
        }
        const slice = para.slice(pos, end).trim();
        if (slice) pieces.push(slice);
        if (end >= para.length) break;
        pos = Math.max(end - overlapChars, pos + 1);
      }
      continue;
    }

    const candidate = current ? `${current}\n\n${para}` : para;
    if (candidate.length > maxChars) {
      flush();
      current = para;
    } else {
      current = candidate;
    }
  }
  flush();

  return pieces;
}

/**
 * Splits a textbook or topic Markdown document into clean page/section chunks.
 * Supports both GPU-OCR dumps (`## Страница N`) and continuous text-layer PDF dumps.
 */
export function chunkMarkdownDocument(raw: string, maxChunkChars = 1400): RagChunkInput[] {
  const text = dehyphenateRussianText(raw);
  const lines = text.split('\n');
  const sections: Array<{ heading: string; pageNum: number | null; bodyLines: string[] }> = [];

  let currentHeading = 'Введение';
  let currentPage: number | null = null;
  let bodyLines: string[] = [];

  const pushSection = () => {
    const body = bodyLines.join('\n').trim();
    if (body) {
      sections.push({ heading: currentHeading, pageNum: currentPage, bodyLines: [body] });
    }
    bodyLines = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    const pageMatch = /^##\s+Страница\s+(\d+)\b/i.exec(trimmed);
    if (pageMatch) {
      pushSection();
      currentPage = Number(pageMatch[1]);
      currentHeading = `Страница ${currentPage}`;
      continue;
    }

    const headingMatch = /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(trimmed);
    if (headingMatch) {
      pushSection();
      currentHeading = headingMatch[2].trim();
      continue;
    }

    // Ignore scraped local image references and catalog boilerplate headers
    if (/^!\[[^\]]*\]\([^)]+\)\s*$/.test(trimmed)) continue;
    if (/^\*\*GPU-OCR\.\*\*|^\*\*Текстовый слой:|^Источник:\s|^локальная копия для личного/i.test(trimmed)) {
      continue;
    }

    bodyLines.push(line);
  }
  pushSection();

  const chunks: RagChunkInput[] = [];
  for (const sec of sections) {
    const fullBody = sec.bodyLines.join('\n').trim();
    if (isBoilerplateChunk(fullBody)) continue;

    const slices = splitLongText(fullBody, maxChunkChars, 180);
    for (const slice of slices) {
      if (isBoilerplateChunk(slice)) continue;
      chunks.push({
        heading: sec.heading,
        pageNum: sec.pageNum,
        content: slice,
      });
    }
  }

  return chunks;
}

function stemRussianToken(token: string): string {
  const lower = token.toLowerCase().replace(/ё/g, 'е');
  if (!/^[а-яa-z0-9]+$/.test(lower)) return '';
  if (/^[а-я]+$/.test(lower) && lower.length >= 6) {
    return lower.slice(0, Math.max(5, lower.length - 2));
  }
  return lower;
}

export function buildFtsQuery(queryText: string, keywords: readonly string[] = []): string {
  const raw = `${queryText} ${keywords.join(' ')}`;
  const tokens = raw.match(/[А-Яа-яЁёA-Za-z0-9]{3,}/g) || [];
  const terms: string[] = [];
  const seen = new Set<string>();

  for (const rawToken of tokens) {
    const lower = rawToken.toLowerCase();
    if (RUSSIAN_STOPWORDS.has(lower)) continue;
    const stem = stemRussianToken(lower);
    if (!stem || stem.length < 3 || seen.has(stem)) continue;
    seen.add(stem);
    if (/^[а-я]+$/.test(stem) && stem.length >= 5) {
      terms.push(`${stem}*`);
    } else {
      terms.push(`"${lower.replace(/"/g, '')}"`);
    }
    if (terms.length >= 16) break;
  }

  return terms.join(' OR ');
}

function encodeFloat32Vector(values: readonly number[]): Uint8Array {
  const f32 = new Float32Array(values.length);
  for (let i = 0; i < values.length; i += 1) {
    f32[i] = values[i];
  }
  return new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength);
}

function decodeFloat32Vector(blob: Uint8Array): Float32Array {
  const copy = new Uint8Array(blob.byteLength);
  copy.set(blob);
  return new Float32Array(copy.buffer);
}

export function cosineSimilarity(a: Float32Array | readonly number[], b: Float32Array | readonly number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i += 1) {
    const x = a[i];
    const y = b[i];
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

function computeSourceBoost(
  chunk: { relPath: string; sourceKind: string; sourceSlug: string; sourceDir: string; content: string },
  preferredTextbooks: ReadonlySet<string>,
  preferredDirs: ReadonlySet<string>,
): number {
  let multiplier = 1.0;

  let dirMatched = preferredDirs.has(chunk.sourceDir);
  if (!dirMatched && preferredDirs.size > 0) {
    for (const dir of preferredDirs) {
      if (chunk.relPath.startsWith(`${dir}/`)) {
        dirMatched = true;
        break;
      }
    }
  }

  if (preferredTextbooks.has(chunk.sourceSlug)) {
    multiplier *= 2.2;
  } else if (dirMatched) {
    multiplier *= 1.5;
  }

  if (chunk.sourceKind === 'textbook') {
    multiplier *= 1.25;
  } else if (chunk.sourceSlug.startsWith('sdamgia-')) {
    multiplier *= 0.85;
  }

  // Slight boost for theory keywords (definitions, theorems, rules)
  if (/определение|теорема|правило|свойств|формул|доказательств|называется/i.test(chunk.content)) {
    multiplier *= 1.15;
  }

  return multiplier;
}

function collectLibraryMarkdownFiles(libraryDir: string, includeProgramDir: boolean): Array<{ full: string; rel: string }> {
  const resolvedRoot = path.resolve(libraryDir);
  if (!existsSync(resolvedRoot)) {
    throw new Error(`Каталог библиотеки не найден: ${resolvedRoot}`);
  }

  const out: Array<{ full: string; rel: string }> = [];

  function walk(dir: string): void {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name, 'en'),
    );
    for (const entry of entries) {
      if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(resolvedRoot, full).split(path.sep).join('/');
      if (entry.isDirectory()) {
        if (!includeProgramDir && rel === '00-programma-i-karta-tem') continue;
        walk(full);
        continue;
      }
      if (!entry.isFile() || !/\.md$/i.test(entry.name)) continue;
      if (SKIP_FILES.has(entry.name.toLowerCase())) continue;
      out.push({ full, rel });
    }
  }

  walk(resolvedRoot);

  // If both `<slug>-gpu-ocr.md` and `<slug>.md` exist in 01-uchebniki, prefer `-gpu-ocr.md`
  const gpuSlugs = new Set<string>();
  for (const item of out) {
    if (item.rel.startsWith('01-uchebniki/') && /-gpu-ocr\.md$/i.test(item.rel)) {
      gpuSlugs.add(item.rel.replace(/-gpu-ocr\.md$/i, '.md'));
    }
  }

  return out.filter((item) => !gpuSlugs.has(item.rel));
}

export class LessonRagStore {
  private readonly db: Database;

  constructor(dbPath: string = DEFAULT_RAG_DB_PATH) {
    if (dbPath !== ':memory:') {
      mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    }
    this.db = new Database(dbPath);
    this.db.run('PRAGMA journal_mode = WAL');
    this.db.run('PRAGMA synchronous = NORMAL');
    this.initSchema();
  }

  private initSchema(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS rag_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS rag_files (
        rel_path TEXT PRIMARY KEY,
        source_kind TEXT NOT NULL,
        source_slug TEXT NOT NULL,
        file_hash TEXT NOT NULL,
        mtime_ms INTEGER NOT NULL,
        chunk_count INTEGER NOT NULL,
        indexed_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS rag_chunks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        rel_path TEXT NOT NULL,
        source_kind TEXT NOT NULL,
        source_slug TEXT NOT NULL,
        source_dir TEXT NOT NULL,
        heading TEXT NOT NULL,
        page_num INTEGER,
        chunk_index INTEGER NOT NULL,
        content TEXT NOT NULL,
        content_hash TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_rag_chunks_rel_path ON rag_chunks(rel_path);
      CREATE INDEX IF NOT EXISTS idx_rag_chunks_slug ON rag_chunks(source_slug);
      CREATE INDEX IF NOT EXISTS idx_rag_chunks_dir ON rag_chunks(source_dir);
      CREATE INDEX IF NOT EXISTS idx_rag_chunks_hash ON rag_chunks(content_hash);

      CREATE VIRTUAL TABLE IF NOT EXISTS rag_chunks_fts USING fts5(
        heading,
        content,
        source_slug,
        content='rag_chunks',
        content_rowid='id',
        tokenize='unicode61'
      );

      CREATE TRIGGER IF NOT EXISTS rag_chunks_ai AFTER INSERT ON rag_chunks BEGIN
        INSERT INTO rag_chunks_fts(rowid, heading, content, source_slug)
        VALUES (new.id, new.heading, new.content, new.source_slug);
      END;

      CREATE TRIGGER IF NOT EXISTS rag_chunks_ad AFTER DELETE ON rag_chunks BEGIN
        INSERT INTO rag_chunks_fts(rag_chunks_fts, rowid, heading, content, source_slug)
        VALUES ('delete', old.id, old.heading, old.content, old.source_slug);
      END;

      CREATE TRIGGER IF NOT EXISTS rag_chunks_au AFTER UPDATE ON rag_chunks BEGIN
        INSERT INTO rag_chunks_fts(rag_chunks_fts, rowid, heading, content, source_slug)
        VALUES ('delete', old.id, old.heading, old.content, old.source_slug);
        INSERT INTO rag_chunks_fts(rowid, heading, content, source_slug)
        VALUES (new.id, new.heading, new.content, new.source_slug);
      END;

      CREATE TABLE IF NOT EXISTS rag_embeddings (
        content_hash TEXT NOT NULL,
        model TEXT NOT NULL,
        dimension INTEGER NOT NULL,
        vector BLOB NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (content_hash, model, dimension)
      );
    `);
  }

  close(): void {
    this.db.close();
  }

  getMeta(key: string): string | null {
    const row = this.db.query<{ value: string }, [string]>('SELECT value FROM rag_meta WHERE key = ?').get(key);
    return row ? row.value : null;
  }

  setMeta(key: string, value: string): void {
    this.db.run(
      'INSERT INTO rag_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      [key, value],
    );
  }

  private addTokenUsage(kind: 'embed' | 'rerank', model: string, tokens: number): void {
    if (!Number.isFinite(tokens) || tokens <= 0) return;
    const delta = Math.trunc(tokens);
    const kindKey = kind === 'embed' ? 'voyage_embed_tokens_used' : 'voyage_rerank_tokens_used';
    const currentKind = Number(this.getMeta(kindKey) || '0') || 0;
    this.setMeta(kindKey, String(currentKind + delta));

    const modelKey = `voyage_tokens:${model}`;
    const currentModel = Number(this.getMeta(modelKey) || '0') || 0;
    this.setMeta(modelKey, String(currentModel + delta));
  }

  getVoyageUsage(): VoyageUsageSummary {
    const embedTokensUsed = Number(this.getMeta('voyage_embed_tokens_used') || '0') || 0;
    const rerankTokensUsed = Number(this.getMeta('voyage_rerank_tokens_used') || '0') || 0;
    const totalTokensUsed = embedTokensUsed + rerankTokensUsed;

    const rows = this.db
      .query<{ key: string; value: string }, []>(
        "SELECT key, value FROM rag_meta WHERE key LIKE 'voyage_tokens:%'",
      )
      .all();
    const byModel: Record<string, number> = {};
    for (const row of rows) {
      byModel[row.key.slice('voyage_tokens:'.length)] = Number(row.value) || 0;
    }

    return {
      embedTokensUsed,
      rerankTokensUsed,
      totalTokensUsed,
      quotaTokens: VOYAGE_FREE_TOKEN_QUOTA,
      remainingTokens: Math.max(0, VOYAGE_FREE_TOKEN_QUOTA - totalTokensUsed),
      byModel,
    };
  }

  getChunkCount(): number {
    const row = this.db.query<{ cnt: number }, []>('SELECT COUNT(*) AS cnt FROM rag_chunks').get();
    return row?.cnt ?? 0;
  }

  getEmbeddingCount(model?: string): number {
    if (model) {
      const row = this.db
        .query<{ cnt: number }, [string]>('SELECT COUNT(*) AS cnt FROM rag_embeddings WHERE model = ?')
        .get(model);
      return row?.cnt ?? 0;
    }
    const row = this.db.query<{ cnt: number }, []>('SELECT COUNT(*) AS cnt FROM rag_embeddings').get();
    return row?.cnt ?? 0;
  }

  indexLibrary(options: IndexLibraryOptions): IndexLibraryStats {
    const files = collectLibraryMarkdownFiles(options.libraryDir, Boolean(options.includeProgramDir));
    const maxChunkChars = options.maxChunkChars ?? 1400;

    const existingRows = this.db
      .query<{ rel_path: string; file_hash: string }, []>('SELECT rel_path, file_hash FROM rag_files')
      .all();
    const existingByPath = new Map(existingRows.map((r) => [r.rel_path, r.file_hash]));
    const seenPaths = new Set<string>();

    let filesIndexed = 0;
    let filesSkippedUnchanged = 0;

    const deleteChunksStmt = this.db.prepare('DELETE FROM rag_chunks WHERE rel_path = ?');
    const insertChunkStmt = this.db.prepare(`
      INSERT INTO rag_chunks (rel_path, source_kind, source_slug, source_dir, heading, page_num, chunk_index, content, content_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const upsertFileStmt = this.db.prepare(`
      INSERT INTO rag_files (rel_path, source_kind, source_slug, file_hash, mtime_ms, chunk_count, indexed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(rel_path) DO UPDATE SET
        source_kind = excluded.source_kind,
        source_slug = excluded.source_slug,
        file_hash = excluded.file_hash,
        mtime_ms = excluded.mtime_ms,
        chunk_count = excluded.chunk_count,
        indexed_at = excluded.indexed_at
    `);

    const nowIso = new Date().toISOString();

    const indexOne = this.db.transaction((item: { full: string; rel: string }) => {
      const raw = readFileSync(item.full, 'utf8');
      const fileHash = sha256(raw);
      if (existingByPath.get(item.rel) === fileHash) {
        filesSkippedUnchanged += 1;
        return;
      }

      const stat = statSync(item.full);
      const { sourceKind, sourceDir, sourceSlug } = normalizeSourceSlug(item.rel);
      const chunks = chunkMarkdownDocument(raw, maxChunkChars);

      deleteChunksStmt.run(item.rel);
      for (let i = 0; i < chunks.length; i += 1) {
        const ch = chunks[i];
        const contentHash = sha256(`${ch.heading}\n${ch.content}`);
        insertChunkStmt.run(
          item.rel,
          sourceKind,
          sourceSlug,
          sourceDir,
          ch.heading,
          ch.pageNum,
          i,
          ch.content,
          contentHash,
        );
      }

      upsertFileStmt.run(
        item.rel,
        sourceKind,
        sourceSlug,
        fileHash,
        Math.trunc(stat.mtimeMs),
        chunks.length,
        nowIso,
      );
      filesIndexed += 1;
    });

    for (const item of files) {
      seenPaths.add(item.rel);
      indexOne(item);
    }

    // Prune deleted files
    let filesPruned = 0;
    const deleteFileStmt = this.db.prepare('DELETE FROM rag_files WHERE rel_path = ?');
    const pruneTx = this.db.transaction(() => {
      for (const existingPath of existingByPath.keys()) {
        if (!seenPaths.has(existingPath)) {
          deleteChunksStmt.run(existingPath);
          deleteFileStmt.run(existingPath);
          filesPruned += 1;
        }
      }
    });
    pruneTx();

    return {
      filesScanned: files.length,
      filesIndexed,
      filesSkippedUnchanged,
      filesPruned,
      totalChunks: this.getChunkCount(),
    };
  }

  retrieveBm25(params: {
    queryText: string;
    keywords?: readonly string[];
    sourceTextbooks?: readonly string[];
    sourceDirs?: readonly string[];
    topK?: number;
    candidateLimit?: number;
  }): RetrievedChunk[] {
    const ftsQuery = buildFtsQuery(params.queryText, params.keywords);
    if (!ftsQuery) return [];

    const topK = params.topK ?? 8;
    const candidateLimit = Math.max(topK * 5, params.candidateLimit ?? 60);
    const preferredTextbooks = new Set((params.sourceTextbooks || []).map((s) => s.trim()).filter(Boolean));
    const preferredDirs = new Set((params.sourceDirs || []).map((s) => s.trim()).filter(Boolean));

    interface RawRow {
      id: number;
      rel_path: string;
      source_kind: string;
      source_slug: string;
      source_dir: string;
      heading: string;
      page_num: number | null;
      content: string;
      content_hash: string;
      rank: number;
    }

    const combined = new Map<number, RawRow>();

    // Global FTS5 search
    const globalRows = this.db
      .query<RawRow, [string, number]>(`
        SELECT c.id, c.rel_path, c.source_kind, c.source_slug, c.source_dir,
               c.heading, c.page_num, c.content, c.content_hash,
               bm25(rag_chunks_fts, 2.0, 1.0, 0.5) AS rank
        FROM rag_chunks_fts
        JOIN rag_chunks c ON c.id = rag_chunks_fts.rowid
        WHERE rag_chunks_fts MATCH ?
        ORDER BY rank ASC
        LIMIT ?
      `)
      .all(ftsQuery, candidateLimit);

    for (const row of globalRows) {
      combined.set(row.id, row);
    }

    // Scoped FTS5 search within preferred textbooks so relevant textbooks always enter candidates
    if (preferredTextbooks.size > 0) {
      const slugs = [...preferredTextbooks];
      const placeholders = slugs.map(() => '?').join(', ');
      const scopedRows = this.db
        .query<RawRow, [...string[], number]>(`
          SELECT c.id, c.rel_path, c.source_kind, c.source_slug, c.source_dir,
                 c.heading, c.page_num, c.content, c.content_hash,
                 bm25(rag_chunks_fts, 2.0, 1.0, 0.5) AS rank
          FROM rag_chunks_fts
          JOIN rag_chunks c ON c.id = rag_chunks_fts.rowid
          WHERE rag_chunks_fts MATCH ? AND c.source_slug IN (${placeholders})
          ORDER BY rank ASC
          LIMIT ?
        `)
        .all(ftsQuery, ...slugs, Math.min(40, candidateLimit));

      for (const row of scopedRows) {
        if (!combined.has(row.id)) combined.set(row.id, row);
      }
    }

    const scored: RetrievedChunk[] = [];
    for (const row of combined.values()) {
      // SQLite FTS5 bm25() returns negative scores (closer to -Infinity = stronger match)
      const baseRelevance = Math.max(0.05, -row.rank);
      const boost = computeSourceBoost(
        {
          relPath: row.rel_path,
          sourceKind: row.source_kind,
          sourceSlug: row.source_slug,
          sourceDir: row.source_dir,
          content: row.content,
        },
        preferredTextbooks,
        preferredDirs,
      );

      scored.push({
        id: row.id,
        relPath: row.rel_path,
        sourceKind: row.source_kind,
        sourceSlug: row.source_slug,
        sourceDir: row.source_dir,
        heading: row.heading,
        pageNum: row.page_num,
        content: row.content,
        contentHash: row.content_hash,
        score: baseRelevance * boost,
        retrievalSource: 'bm25',
      });
    }

    scored.sort((a, b) => b.score - a.score);

    // Diversity filter: avoid filling the whole prompt with 8 slices from one file if others exist
    const selected: RetrievedChunk[] = [];
    const seenHashes = new Set<string>();
    const perFileCount = new Map<string, number>();
    const maxPerFile = Math.max(3, Math.ceil(topK / 2));

    for (const item of scored) {
      if (selected.length >= topK) break;
      if (seenHashes.has(item.contentHash)) continue;
      const fileCount = perFileCount.get(item.relPath) ?? 0;
      if (fileCount >= maxPerFile && scored.length > topK * 2) continue;
      seenHashes.add(item.contentHash);
      perFileCount.set(item.relPath, fileCount + 1);
      selected.push(item);
    }

    // Backfill if diversity filter left fewer than topK
    if (selected.length < topK) {
      for (const item of scored) {
        if (selected.length >= topK) break;
        if (seenHashes.has(item.contentHash)) continue;
        seenHashes.add(item.contentHash);
        selected.push(item);
      }
    }

    return selected;
  }

  /**
   * Embeds texts using Voyage AI with permanent SQLite caching by `content_hash`.
   * Chunks already cached for `(content_hash, model, dimension)` are NEVER re-embedded.
   */
  async embedWithCache(
    items: ReadonlyArray<{ contentHash: string; text: string }>,
    options: VoyageEmbedOptions,
  ): Promise<Map<string, Float32Array>> {
    const model = options.model || DEFAULT_VOYAGE_EMBED_MODEL;
    const dimension = options.dimension ?? DEFAULT_VOYAGE_DIMENSION;
    const fetchImpl = options.fetchImpl ?? fetch;
    const baseUrl = resolveVoyageBaseUrl(options.apiKey, options.baseUrl);
    const result = new Map<string, Float32Array>();

    if (items.length === 0) return result;

    // 1. Load cached embeddings from SQLite
    const missing: Array<{ contentHash: string; text: string }> = [];
    const seenMissing = new Set<string>();
    const selectStmt = this.db.prepare<
      { vector: Uint8Array },
      [string, string, number]
    >('SELECT vector FROM rag_embeddings WHERE content_hash = ? AND model = ? AND dimension = ?');

    for (const item of items) {
      if (result.has(item.contentHash)) continue;
      const cached = selectStmt.get(item.contentHash, model, dimension);
      if (cached && cached.vector) {
        result.set(item.contentHash, decodeFloat32Vector(cached.vector));
      } else if (!seenMissing.has(item.contentHash)) {
        seenMissing.add(item.contentHash);
        missing.push(item);
      }
    }

    if (missing.length === 0) {
      return result;
    }

    // 2. Check free-tier 200M token quota before hitting Voyage API
    const usage = this.getVoyageUsage();
    const modelUsed = usage.byModel[model] ?? 0;
    if (!options.allowOverQuota && modelUsed >= VOYAGE_FREE_TOKEN_QUOTA) {
      throw new Error(
        `Достигнут бесплатный лимит Voyage AI (200M токенов) для модели ${model} (использовано ${modelUsed}).`,
      );
    }

    const insertStmt = this.db.prepare(`
      INSERT OR REPLACE INTO rag_embeddings (content_hash, model, dimension, vector, created_at)
      VALUES (?, ?, ?, ?, ?)
    `);

    // 3. Batch uncached texts (max 64 inputs & ~240K estimated chars per batch)
    const batchSize = 64;
    for (let i = 0; i < missing.length; i += batchSize) {
      const batch = missing.slice(i, i + batchSize);
      const json = await fetchVoyageJson<{
        data?: Array<{ embedding?: number[]; index?: number }>;
        usage?: { total_tokens?: number };
      }>(fetchImpl, `${baseUrl}/embeddings`, {
        apiKey: options.apiKey,
        endpointLabel: '/embeddings',
        timeoutMs: options.timeoutMs,
        maxRetries: options.maxRetries,
        body: {
          input: batch.map((b) => b.text),
          model,
          input_type: options.inputType,
          truncation: true,
          output_dimension: dimension,
        },
      });

      const totalTokens = json.usage?.total_tokens ?? 0;
      this.addTokenUsage('embed', model, totalTokens);

      const data = Array.isArray(json.data) ? json.data : [];
      const nowIso = new Date().toISOString();
      const saveTx = this.db.transaction(() => {
        for (let j = 0; j < data.length; j += 1) {
          const entry = data[j];
          const idx = typeof entry.index === 'number' ? entry.index : j;
          const target = batch[idx];
          if (!target || !Array.isArray(entry.embedding)) continue;
          const vecBytes = encodeFloat32Vector(entry.embedding);
          insertStmt.run(target.contentHash, model, dimension, vecBytes, nowIso);
          result.set(target.contentHash, new Float32Array(entry.embedding));
        }
      });
      saveTx();
    }

    return result;
  }

  /**
   * Pre-embeds all indexed chunks (or only chunks matching optional `sourceSlugs`) into SQLite cache.
   */
  async embedIndexedChunks(options: {
    apiKey: string;
    baseUrl?: string;
    model?: string;
    dimension?: number;
    sourceSlugs?: readonly string[];
    fetchImpl?: FetchLike;
    allowOverQuota?: boolean;
  }): Promise<{ totalChunks: number; newlyEmbedded: number; usage: VoyageUsageSummary }> {
    const model = options.model || DEFAULT_VOYAGE_EMBED_MODEL;
    const beforeCount = this.getEmbeddingCount(model);

    let rows: Array<{ content_hash: string; heading: string; content: string }>;
    if (options.sourceSlugs && options.sourceSlugs.length > 0) {
      const placeholders = options.sourceSlugs.map(() => '?').join(', ');
      rows = this.db
        .query<{ content_hash: string; heading: string; content: string }, string[]>(
          `SELECT DISTINCT content_hash, heading, content FROM rag_chunks WHERE source_slug IN (${placeholders})`,
        )
        .all(...options.sourceSlugs);
    } else {
      rows = this.db
        .query<{ content_hash: string; heading: string; content: string }, []>(
          'SELECT DISTINCT content_hash, heading, content FROM rag_chunks',
        )
        .all();
    }

    await this.embedWithCache(
      rows.map((r) => ({ contentHash: r.content_hash, text: `${r.heading}\n${r.content}` })),
      {
        apiKey: options.apiKey,
        baseUrl: options.baseUrl,
        model,
        dimension: options.dimension,
        inputType: 'document',
        fetchImpl: options.fetchImpl,
        allowOverQuota: options.allowOverQuota,
      },
    );

    const afterCount = this.getEmbeddingCount(model);
    return {
      totalChunks: rows.length,
      newlyEmbedded: Math.max(0, afterCount - beforeCount),
      usage: this.getVoyageUsage(),
    };
  }

  async rerankChunks(
    query: string,
    candidates: readonly RetrievedChunk[],
    options: VoyageRerankOptions,
  ): Promise<RetrievedChunk[]> {
    if (candidates.length === 0) return [];
    const model = options.model || DEFAULT_VOYAGE_RERANK_MODEL;
    const topK = Math.min(options.topK ?? candidates.length, candidates.length);
    const fetchImpl = options.fetchImpl ?? fetch;
    const baseUrl = resolveVoyageBaseUrl(options.apiKey, options.baseUrl);

    const usage = this.getVoyageUsage();
    const modelUsed = usage.byModel[model] ?? 0;
    if (!options.allowOverQuota && modelUsed >= VOYAGE_FREE_TOKEN_QUOTA) {
      throw new Error(
        `Достигнут бесплатный лимит Voyage AI (200M токенов) для модели ${model} (использовано ${modelUsed}).`,
      );
    }

    const json = await fetchVoyageJson<{
      data?: Array<{ index: number; relevance_score: number }>;
      usage?: { total_tokens?: number };
    }>(fetchImpl, `${baseUrl}/rerank`, {
      apiKey: options.apiKey,
      endpointLabel: '/rerank',
      timeoutMs: options.timeoutMs,
      maxRetries: options.maxRetries,
      body: {
        query,
        documents: candidates.map((c) => `[${c.sourceSlug} — ${c.heading}]\n${c.content}`),
        model,
        top_k: topK,
        truncation: true,
      },
    });

    this.addTokenUsage('rerank', model, json.usage?.total_tokens ?? 0);

    const ranked: RetrievedChunk[] = [];
    for (const item of json.data || []) {
      const original = candidates[item.index];
      if (!original) continue;
      ranked.push({
        ...original,
        score: item.relevance_score,
      });
    }

    return ranked;
  }

  /**
   * Unified retrieval entrypoint:
   * - `bm25` (or `auto` without `VOYAGE_API_KEY`): zero-API SQLite FTS5 BM25
   * - `voyage`: cosine similarity over Voyage embeddings + Voyage reranker
   * - `hybrid` (or `auto` with `VOYAGE_API_KEY`): RRF fusion of FTS5 BM25 + Voyage cosine + Voyage reranker
   */
  async retrieve(query: RetrieveQuery): Promise<RetrievedChunk[]> {
    const topK = query.topK ?? 8;
    const hasVoyageKey = Boolean(query.voyageApiKey?.trim());
    const effectiveMode: 'bm25' | 'voyage' | 'hybrid' =
      query.mode === 'bm25' || (!hasVoyageKey && (!query.mode || query.mode === 'auto'))
        ? 'bm25'
        : query.mode === 'voyage'
          ? 'voyage'
          : 'hybrid';

    if (effectiveMode === 'bm25') {
      return this.retrieveBm25({
        queryText: query.queryText,
        keywords: query.keywords,
        sourceTextbooks: query.sourceTextbooks,
        sourceDirs: query.sourceDirs,
        topK,
      });
    }

    if (!hasVoyageKey) {
      throw new Error(`Режим RAG "${effectiveMode}" требует VOYAGE_API_KEY (или используйте --rag bm25).`);
    }

    const apiKey = query.voyageApiKey!.trim();
    const embedModel = query.embedModel || DEFAULT_VOYAGE_EMBED_MODEL;
    const rerankModel = query.rerankModel || DEFAULT_VOYAGE_RERANK_MODEL;
    const dimension = query.embedDimension ?? DEFAULT_VOYAGE_DIMENSION;
    const preferredTextbooks = new Set((query.sourceTextbooks || []).map((s) => s.trim()).filter(Boolean));
    const preferredDirs = new Set((query.sourceDirs || []).map((s) => s.trim()).filter(Boolean));

    // Step 1: get BM25 candidate pool (used directly in hybrid, or as fallback pool if index isn't pre-embedded)
    const bm25Candidates = this.retrieveBm25({
      queryText: query.queryText,
      keywords: query.keywords,
      sourceTextbooks: query.sourceTextbooks,
      sourceDirs: query.sourceDirs,
      topK: Math.max(36, topK * 4),
      candidateLimit: 80,
    });

    // Step 2: embed the query (not cached as a document, or cached under query hash)
    const fullQueryString = `${query.queryText}${query.keywords?.length ? ` (${query.keywords.join(', ')})` : ''}`;
    const queryHash = sha256(`query:${fullQueryString}`);
    const queryVecMap = await this.embedWithCache(
      [{ contentHash: queryHash, text: fullQueryString }],
      {
        apiKey,
        baseUrl: query.voyageBaseUrl,
        model: embedModel,
        dimension,
        inputType: 'query',
        fetchImpl: query.fetchImpl,
        allowOverQuota: query.allowOverQuota,
        timeoutMs: query.timeoutMs,
        maxRetries: query.maxRetries,
      },
    );
    const queryVec = queryVecMap.get(queryHash);
    if (!queryVec) {
      return bm25Candidates.slice(0, topK);
    }

    // Step 3: ensure BM25 candidates have cached embeddings (cheap & fast even without full pre-indexing)
    if (bm25Candidates.length > 0) {
      await this.embedWithCache(
        bm25Candidates.map((c) => ({ contentHash: c.contentHash, text: `${c.heading}\n${c.content}` })),
        {
          apiKey,
          baseUrl: query.voyageBaseUrl,
          model: embedModel,
          dimension,
          inputType: 'document',
          fetchImpl: query.fetchImpl,
          allowOverQuota: query.allowOverQuota,
          timeoutMs: query.timeoutMs,
          maxRetries: query.maxRetries,
        },
      );
    }

    // Step 4: score embedded chunks in SQLite with WHERE scoping (preferred textbooks/dirs + BM25 candidate pool)
    interface EmbeddedChunkRow {
      id: number;
      rel_path: string;
      source_kind: string;
      source_slug: string;
      source_dir: string;
      heading: string;
      page_num: number | null;
      content: string;
      content_hash: string;
      vector: Uint8Array;
    }

    const scopeClauses: string[] = [];
    const scopeParams: Array<string | number> = [];

    if (preferredTextbooks.size > 0) {
      const slugs = [...preferredTextbooks];
      scopeClauses.push(`c.source_slug IN (${slugs.map(() => '?').join(', ')})`);
      scopeParams.push(...slugs);
    }
    if (preferredDirs.size > 0) {
      const dirs = [...preferredDirs];
      scopeClauses.push(`c.source_dir IN (${dirs.map(() => '?').join(', ')})`);
      scopeParams.push(...dirs);
    }

    const bm25Ids = bm25Candidates.map((c) => c.id).slice(0, 200);
    if (bm25Ids.length > 0) {
      const shouldScopeToBm25 =
        scopeClauses.length > 0 ||
        effectiveMode === 'hybrid' ||
        this.getEmbeddingCount(embedModel) > MAX_VECTOR_SCAN_ROWS;
      if (shouldScopeToBm25) {
        scopeClauses.push(`c.id IN (${bm25Ids.map(() => '?').join(', ')})`);
        scopeParams.push(...bm25Ids);
      }
    }

    const baseSelect = `
      SELECT c.id, c.rel_path, c.source_kind, c.source_slug, c.source_dir,
             c.heading, c.page_num, c.content, c.content_hash, e.vector
      FROM rag_chunks c
      JOIN rag_embeddings e
        ON e.content_hash = c.content_hash AND e.model = ? AND e.dimension = ?
    `;

    let embeddedRows: EmbeddedChunkRow[];
    if (scopeClauses.length > 0) {
      embeddedRows = this.db
        .query<EmbeddedChunkRow, Array<string | number>>(
          `${baseSelect} WHERE (${scopeClauses.join(' OR ')}) LIMIT ?`,
        )
        .all(embedModel, dimension, ...scopeParams, MAX_VECTOR_SCAN_ROWS);
    } else {
      embeddedRows = this.db
        .query<EmbeddedChunkRow, [string, number, number]>(`${baseSelect} LIMIT ?`)
        .all(embedModel, dimension, MAX_VECTOR_SCAN_ROWS);
    }

    if (embeddedRows.length === 0 && scopeClauses.length > 0) {
      embeddedRows = this.db
        .query<EmbeddedChunkRow, [string, number, number]>(`${baseSelect} LIMIT ?`)
        .all(embedModel, dimension, MAX_VECTOR_SCAN_ROWS);
    }

    const vectorRanked: RetrievedChunk[] = [];
    for (const row of embeddedRows) {
      const vec = decodeFloat32Vector(row.vector);
      const sim = cosineSimilarity(queryVec, vec);
      if (sim <= 0) continue;
      const boost = computeSourceBoost(
        {
          relPath: row.rel_path,
          sourceKind: row.source_kind,
          sourceSlug: row.source_slug,
          sourceDir: row.source_dir,
          content: row.content,
        },
        preferredTextbooks,
        preferredDirs,
      );
      vectorRanked.push({
        id: row.id,
        relPath: row.rel_path,
        sourceKind: row.source_kind,
        sourceSlug: row.source_slug,
        sourceDir: row.source_dir,
        heading: row.heading,
        pageNum: row.page_num,
        content: row.content,
        contentHash: row.content_hash,
        score: sim * boost,
        retrievalSource: effectiveMode,
      });
    }
    vectorRanked.sort((a, b) => b.score - a.score);

    // Step 5: fuse candidates (pure cosine for `voyage`, RRF for `hybrid`)
    let fused: RetrievedChunk[];
    if (effectiveMode === 'voyage') {
      fused = vectorRanked.slice(0, Math.max(24, topK * 3));
    } else {
      const rrfK = 60;
      const scoreById = new Map<number, { chunk: RetrievedChunk; rrf: number }>();
      for (let i = 0; i < bm25Candidates.length; i += 1) {
        const c = bm25Candidates[i];
        scoreById.set(c.id, { chunk: { ...c, retrievalSource: 'hybrid' }, rrf: 1 / (rrfK + i + 1) });
      }
      for (let i = 0; i < Math.min(48, vectorRanked.length); i += 1) {
        const c = vectorRanked[i];
        const prev = scoreById.get(c.id);
        const add = 1.15 / (rrfK + i + 1);
        if (prev) {
          prev.rrf += add;
        } else {
          scoreById.set(c.id, { chunk: { ...c, retrievalSource: 'hybrid' }, rrf: add });
        }
      }
      fused = [...scoreById.values()]
        .sort((a, b) => b.rrf - a.rrf)
        .slice(0, Math.max(24, topK * 3))
        .map((entry) => ({ ...entry.chunk, score: entry.rrf }));
    }

    if (fused.length === 0) return [];

    // Step 6: rerank top candidates with Voyage reranker
    const reranked = await this.rerankChunks(fullQueryString, fused, {
      apiKey,
      baseUrl: query.voyageBaseUrl,
      model: rerankModel,
      topK,
      fetchImpl: query.fetchImpl,
      allowOverQuota: query.allowOverQuota,
      timeoutMs: query.timeoutMs,
      maxRetries: query.maxRetries,
    });

    return reranked.map((item) => ({ ...item, retrievalSource: effectiveMode }));
  }
}

export function formatRetrievedContext(chunks: readonly RetrievedChunk[], maxChars = 11_000): string {
  if (chunks.length === 0) {
    return 'Локальные фрагменты учебников не найдены; опирайся на классическую школьную программу ФГОС.';
  }

  const sections: string[] = [];
  let used = 0;

  for (let i = 0; i < chunks.length; i += 1) {
    const ch = chunks[i];
    const header = `[Источник ${i + 1}: ${ch.sourceSlug} (${ch.relPath}), ${ch.heading}]`;
    const block = `${header}\n${ch.content.trim()}`;
    if (used + block.length > maxChars && sections.length > 0) break;
    sections.push(block);
    used += block.length + 2;
  }

  return sections.join('\n\n---\n\n');
}
