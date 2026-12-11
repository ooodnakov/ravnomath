#!/usr/bin/env bun
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { validateNote, normalizeNote, type NormalizedNoteTextbookRef } from '../lib.ts';
import { computeFallbackOrder, loadMarkdownNotes } from '../server/notes-sync.ts';
import { resolveNotesDir } from '../server/shared/content-paths.ts';
import { formatNoteMarkdown, humanizeSlug, parseNoteMarkdown, slugifyFilename } from '../src/math/frontmatter.ts';

const DEFAULT_SITE = 'http://localhost:5173';

interface LocalSyncNote {
  id: string;
  rel: string;
  title: string;
  topic: string;
  summary: string;
  content: string;
  order: number;
  grade: number | null;
  subject: string;
  textbooks: NormalizedNoteTextbookRef[];
}

interface RemoteSyncNote {
  id: string;
  title: string;
  topic?: string;
  summary?: string;
  content: string;
  order?: number;
  grade?: number | null;
  subject?: string;
  source?: string;
  textbooks?: Array<{ textbookId: string; section?: string; pages?: string }>;
}

function loadEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const file of ['.env.local', '.env']) {
    let raw: string;
    try {
      raw = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const line of raw.split(/\r?\n/)) {
      const match = /^([A-Za-z0-9_]+)=(.*)$/.exec(line.trim());
      if (!match) continue;
      let value = match[2].trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (!(match[1] in env)) env[match[1]] = value;
    }
  }
  return env;
}

function loadSingleFile(filePath: string, baseDir: string): LocalSyncNote {
  const full = path.resolve(filePath);
  const raw = readFileSync(full, 'utf8');
  const rel = path.relative(baseDir, full).split(path.sep).join('/');
  const safeRel = rel.startsWith('..') ? path.basename(full) : rel;
  const fileName = path.basename(full);
  const dirName = path.basename(path.dirname(full));
  const fallbackOrder = computeFallbackOrder(safeRel);
  const parsed = parseNoteMarkdown(raw, {
    fallbackTitle: humanizeSlug(fileName),
    fallbackTopic: dirName && dirName !== 'notes' ? humanizeSlug(dirName) : '',
    fallbackOrder,
  });
  const error = validateNote(parsed);
  if (error) {
    throw new Error(`${filePath}: ${error}`);
  }
  const clean = normalizeNote(parsed);
  const id = parsed.id || `repo:${safeRel.replace(/\.md$/i, '')}`;
  return {
    id,
    rel: safeRel,
    title: clean.title,
    topic: clean.topic,
    summary: clean.summary,
    content: clean.content,
    order: clean.order ?? fallbackOrder,
    grade: clean.grade ?? null,
    subject: clean.subject ?? '',
    textbooks: clean.textbooks ?? [],
  };
}

function collectTargets(paths: string[], defaultDir: string): LocalSyncNote[] {
  if (!paths.length) {
    return loadMarkdownNotes(defaultDir);
  }
  const items: LocalSyncNote[] = [];
  for (const target of paths) {
    const resolved = path.resolve(target);
    if (!existsSync(resolved)) {
      throw new Error(`Путь не найден: ${target}`);
    }
    const stat = statSync(resolved);
    if (stat.isDirectory()) {
      items.push(...loadMarkdownNotes(resolved));
    } else if (stat.isFile()) {
      items.push(loadSingleFile(resolved, defaultDir));
    }
  }
  return items;
}

function sameTextbooks(
  remote: RemoteSyncNote['textbooks'],
  local: NormalizedNoteTextbookRef[],
): boolean {
  const remoteList = Array.isArray(remote) ? remote : [];
  if (remoteList.length !== local.length) return false;
  for (let i = 0; i < local.length; i += 1) {
    if (
      remoteList[i].textbookId !== local[i].textbookId ||
      (remoteList[i].section || '') !== local[i].section ||
      (remoteList[i].pages || '') !== local[i].pages
    ) {
      return false;
    }
  }
  return true;
}

function isSameNote(remote: RemoteSyncNote, local: LocalSyncNote): boolean {
  const remoteGrade = typeof remote.grade === 'number' ? remote.grade : null;
  return (
    remote.title === local.title &&
    (remote.topic || '') === local.topic &&
    (remote.summary || '') === local.summary &&
    remote.content === local.content &&
    (typeof remote.order === 'number' ? remote.order : 1000) === local.order &&
    remoteGrade === local.grade &&
    (remote.subject || '') === local.subject &&
    sameTextbooks(remote.textbooks, local.textbooks)
  );
}

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const force = args.includes('--force');
const pull = args.includes('--pull');
const pullAll = args.includes('--all');
const promote = args.includes('--promote');
const help = args.includes('--help') || args.includes('-h');
const paths = args.filter((arg) => !arg.startsWith('--') && arg !== '-h');

if (help) {
  console.log(`Использование:
  bun scripts/sync-notes.ts [пути...] [--dry-run] [--force]
  bun scripts/sync-notes.ts --pull [--all] [--promote] [--dry-run]

Синхронизирует локальные .md-файлы (по умолчанию NOTES_DIR или <CONTENT_DIR>/notes) с сервером:
  без --pull   отправляет локальные .md-файлы на сервер (пропускает source=db без --force)
  --pull       выгружает изменённые в БД/MCP конспекты (source=db; с --all — все) в локальные .md-файлы
  --promote    вместе с --pull переводит выгруженные заметки обратно в source=repo на сервере

Переменные окружения (.env.local / .env):
  SITE_URL       адрес сайта (по умолчанию ${DEFAULT_SITE})
  ADMIN_SECRET   ключ администратора (для локального dev подходит ключ по умолчанию)
  CONTENT_DIR    корневой каталог внешнего контента (по умолчанию content)
  NOTES_DIR      каталог Markdown-уроков (по умолчанию <CONTENT_DIR>/notes)`);
  process.exit(0);
}

const env = loadEnv();
const siteUrl = (env.SITE_URL || DEFAULT_SITE).replace(/\/+$/, '');
const adminSecret = env.ADMIN_SECRET;
const defaultNotesDir = resolveNotesDir(env);

if (!adminSecret) {
  console.error('ADMIN_SECRET не задан. Укажите его в окружении или в .env.local.');
  process.exit(1);
}

const headers = {
  Authorization: `Bearer ${adminSecret}`,
  'Content-Type': 'application/json',
};

const listRes = await fetch(`${siteUrl}/api/admin/notes`, { headers: { Authorization: headers.Authorization } });
if (!listRes.ok) {
  const err = await listRes.text();
  console.error(`Не удалось получить список конспектов (${listRes.status}): ${err}`);
  process.exit(1);
}
const { notes: remoteNotes } = (await listRes.json()) as { notes?: RemoteSyncNote[] };

if (pull) {
  const localNotes = loadMarkdownNotes(defaultNotesDir);
  const localById = new Map<string, LocalSyncNote>(localNotes.map((note) => [note.id, note]));
  const targets = (remoteNotes || []).filter((note) => {
    if (note.id.startsWith('repo:examples/')) return false;
    return pullAll || note.source === 'db';
  });

  let pulled = 0;
  let createdLocal = 0;
  let unchangedLocal = 0;
  let promoted = 0;

  for (const remote of targets) {
    const existing = localById.get(remote.id);
    const textbooks = (remote.textbooks || []).map((ref) => ({
      textbookId: ref.textbookId,
      ...(ref.section ? { section: ref.section } : {}),
      ...(ref.pages ? { pages: ref.pages } : {}),
    }));
    const formatted = formatNoteMarkdown({
      id: remote.id,
      title: remote.title,
      topic: remote.topic || '',
      grade: typeof remote.grade === 'number' ? remote.grade : null,
      subject: remote.subject || '',
      order: typeof remote.order === 'number' ? remote.order : null,
      summary: remote.summary || '',
      textbooks,
      content: remote.content,
    });

    if (existing) {
      const targetPath = path.join(defaultNotesDir, existing.rel);
      if (isSameNote(remote, existing)) {
        unchangedLocal += 1;
      } else {
        console.log(`<- обновить ${existing.rel} (${remote.id})`);
        if (!dryRun) {
          writeFileSync(targetPath, formatted, 'utf8');
        }
        pulled += 1;
      }
    } else {
      const folder = remote.topic ? slugifyFilename(remote.topic, 'misc') : 'misc';
      const fileSlug = slugifyFilename(remote.id.replace(/^[^:]+:/, ''), slugifyFilename(remote.title));
      const rel = `${folder}/${fileSlug}.md`;
      const targetPath = path.join(defaultNotesDir, rel);
      console.log(`<- создать ${rel} (${remote.id})`);
      if (!dryRun) {
        mkdirSync(path.dirname(targetPath), { recursive: true });
        writeFileSync(targetPath, formatted, 'utf8');
      }
      createdLocal += 1;
    }

    if (promote && remote.source === 'db' && !dryRun) {
      const res = await fetch(`${siteUrl}/api/admin/notes`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          id: remote.id,
          source: 'repo',
          title: remote.title,
          topic: remote.topic || '',
          summary: remote.summary || '',
          order: typeof remote.order === 'number' ? remote.order : 1000,
          grade: typeof remote.grade === 'number' ? remote.grade : null,
          subject: remote.subject || '',
          content: remote.content,
          textbooks,
        }),
      });
      if (!res.ok) {
        const err = await res.text();
        throw new Error(`Ошибка перевода в source=repo для ${remote.id} (${res.status}): ${err}`);
      }
      promoted += 1;
    }
  }

  const prefix = dryRun ? '[dry-run] ' : '';
  console.log(
    `\n${prefix}Выгрузка завершена: обновлено ${pulled}, создано ${createdLocal}, без изменений ${unchangedLocal}${promote ? `, переведено в repo: ${promoted}` : ''}.`,
  );
  process.exit(0);
}

const notes = collectTargets(paths, defaultNotesDir);
if (!notes.length) {
  console.log('Подходящих .md-файлов не найдено.');
  process.exit(0);
}

const byId = new Map<string, RemoteSyncNote>((remoteNotes || []).map((note) => [note.id, note]));

let created = 0;
let updated = 0;
let unchanged = 0;
let skipped = 0;

for (const local of notes) {
  const existing = byId.get(local.id);
  if (!existing) {
    console.log(`+ ${local.title} [${local.topic || 'Без темы'}] (${local.id})`);
    if (!dryRun) {
      const res = await fetch(`${siteUrl}/api/admin/notes`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          id: local.id,
          upsert: true,
          source: 'repo',
          title: local.title,
          topic: local.topic,
          summary: local.summary,
          order: local.order,
          grade: local.grade,
          subject: local.subject,
          content: local.content,
          textbooks: local.textbooks,
        }),
      });
      if (!res.ok) {
        const err = await res.text();
        throw new Error(`Ошибка создания ${local.id} (${res.status}): ${err}`);
      }
    }
    created += 1;
    continue;
  }

  if (existing.source === 'db' && !force) {
    console.log(`= пропущен (изменён в админке, нужен --force): ${local.title} (${local.id})`);
    skipped += 1;
    continue;
  }

  if (isSameNote(existing, local)) {
    unchanged += 1;
    continue;
  }

  console.log(`~ ${local.title} [${local.topic || 'Без темы'}] (${local.id})`);
  if (!dryRun) {
    const res = await fetch(`${siteUrl}/api/admin/notes`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        id: local.id,
        source: 'repo',
        title: local.title,
        topic: local.topic,
        summary: local.summary,
        order: local.order,
        grade: local.grade,
        subject: local.subject,
        content: local.content,
        textbooks: local.textbooks,
      }),
    });
    if (!res.ok) {
      const err = await res.text();
      throw new Error(`Ошибка обновления ${local.id} (${res.status}): ${err}`);
    }
  }
  updated += 1;
}

const prefix = dryRun ? '[dry-run] ' : '';
console.log(
  `\n${prefix}Готово: добавлено ${created}, обновлено ${updated}, без изменений ${unchanged}${skipped ? `, пропущено ${skipped}` : ''}.`,
);
