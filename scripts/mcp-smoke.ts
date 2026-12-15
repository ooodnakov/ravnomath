#!/usr/bin/env bun
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

interface TextContentItem {
  type: string;
  text?: string;
}

interface ToolCallOutput {
  content?: unknown;
  structuredContent?: Record<string, unknown>;
  isError?: unknown;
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

function extractText(result: ToolCallOutput): string {
  const items = Array.isArray(result.content) ? (result.content as TextContentItem[]) : [];
  return items
    .filter((item) => item.type === 'text' && typeof item.text === 'string')
    .map((item) => item.text as string)
    .join('\n');
}

function show(label: string, result: ToolCallOutput): void {
  console.log(`\n${label}`);
  const text = extractText(result);
  console.log(text || '(пусто)');
  if (result.structuredContent) console.log(JSON.stringify(result.structuredContent, null, 2));
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

const env = loadEnv();
const endpoint = env.BASE || 'http://localhost:5173/api/mcp';
const key = env.KEY || env.TUTOR_SECRET;

if (!key) {
  console.error('KEY не задан. Укажите KEY или TUTOR_SECRET в окружении или .env.local.');
  process.exit(1);
}

const url = new URL(endpoint);
url.searchParams.set('key', key);

const client = new Client({ name: 'anymath-mcp-smoke', version: '1.0.0' });
const transport = new StreamableHTTPClientTransport(url);

try {
  await client.connect(transport);
  console.log(`Подключено: ${endpoint}`);

  const listed = await client.listTools();
  const names = listed.tools.map((tool) => tool.name);
  console.log(`\nИнструменты (${names.length}): ${names.join(', ')}`);
  const required = [
    'list_homeworks',
    'get_homework',
    'list_submissions',
    'publish_homework',
    'update_homework',
    'delete_homework',
    'delete_submission',
    'delete_all_submissions',
    'list_notes',
    'get_note',
    'publish_note',
    'update_note',
    'delete_note',
    'list_students',
    'get_student_mastery',
    'list_review_queue',
    'create_assignment',
    'manage_study_plan',
    'list_question_bank',
  ];
  const missing = required.filter((name) => !names.includes(name));
  if (missing.length) throw new Error(`Не найдены инструменты: ${missing.join(', ')}`);

  const homeworks = (await client.callTool({ name: 'list_homeworks', arguments: {} })) as ToolCallOutput;
  if (homeworks.isError) throw new Error('list_homeworks вернул ошибку');
  if (!Array.isArray(homeworks.structuredContent?.homeworks)) {
    throw new Error('list_homeworks не вернул массив homeworks');
  }
  show('list_homeworks', homeworks);

  const submissions = (await client.callTool({ name: 'list_submissions', arguments: { limit: 1 } })) as ToolCallOutput;
  if (submissions.isError) throw new Error('list_submissions вернул ошибку');
  if (!Array.isArray(submissions.structuredContent?.submissions)) {
    throw new Error('list_submissions не вернул массив submissions');
  }
  show('list_submissions {limit: 1}', submissions);

  const published = (await client.callTool({
    name: 'publish_homework',
    arguments: {
      homework: {
        title: `Проверка MCP ${new Date().toISOString()}`,
        description: 'Тестовая работа для проверки MCP-сервера.',
        questions: [
          {
            id: 'q1',
            type: 'fraction',
            prompt: 'Вычислите $\\frac{1}{2}+\\frac{1}{3}$',
            answer: '5/6',
            topic: 'Дроби',
            hint: 'Приведите дроби к общему знаменателю.',
          },
        ],
      },
    },
  })) as ToolCallOutput;
  if (published.isError) throw new Error('publish_homework вернул ошибку');
  const createdId = published.structuredContent?.id;
  if (typeof createdId !== 'string' || !createdId) throw new Error('publish_homework не вернул id');
  show('publish_homework', published);

  const updatedHwTitle = `Обновлённая проверка MCP ${new Date().toISOString()}`;
  const updatedHw = (await client.callTool({
    name: 'update_homework',
    arguments: {
      id: createdId,
      homework: {
        title: updatedHwTitle,
        description: 'Обновлённая тестовая работа для проверки MCP-сервера.',
        questions: [
          {
            id: 'q1',
            type: 'fraction',
            prompt: 'Вычислите $\\frac{1}{2}+\\frac{1}{4}$',
            answer: '3/4',
            topic: 'Дроби',
            hint: 'Приведите дроби к общему знаменателю.',
          },
        ],
      },
    },
  })) as ToolCallOutput;
  if (
    updatedHw.isError ||
    updatedHw.structuredContent?.id !== createdId ||
    updatedHw.structuredContent?.title !== updatedHwTitle
  ) {
    throw new Error('update_homework не обновил тестовую работу');
  }
  show('update_homework', updatedHw);

  const deletedHw = (await client.callTool({
    name: 'delete_homework',
    arguments: { id: createdId },
  })) as ToolCallOutput;
  if (deletedHw.isError || deletedHw.structuredContent?.deleted !== 1) {
    throw new Error('delete_homework не удалил тестовую работу');
  }
  show('delete_homework', deletedHw);

  const missingSubmission = (await client.callTool({
    name: 'delete_submission',
    arguments: { id: randomUUID() },
  })) as ToolCallOutput;
  show('delete_submission (несуществующий id)', missingSubmission);
  if (!missingSubmission.isError) throw new Error('delete_submission должен вернуть ошибку для неизвестного id');
  const missingText = extractText(missingSubmission);
  if (!missingText.includes('Ответы не найдены')) throw new Error('delete_submission вернул другой текст ошибки');

  const notesList = (await client.callTool({ name: 'list_notes', arguments: {} })) as ToolCallOutput;
  if (notesList.isError) throw new Error('list_notes вернул ошибку');
  const listedNotes = notesList.structuredContent?.notes;
  if (!Array.isArray(listedNotes) || !Array.isArray(notesList.structuredContent?.topics)) {
    throw new Error('list_notes не вернул notes и topics');
  }
  for (const rawItem of listedNotes) {
    const item = asRecord(rawItem);
    if (!item || typeof item.order !== 'number' || (item.source !== 'repo' && item.source !== 'db')) {
      throw new Error('list_notes вернул конспект без order или source');
    }
  }
  show('list_notes', notesList);

  const createdNote = (await client.callTool({
    name: 'publish_note',
    arguments: {
      title: `Проверка MCP ${new Date().toISOString()}`,
      topic: 'Проверка',
      summary: 'Тестовый конспект с формулой $a^2 + b^2 = c^2$.',
      order: 25,
      content: '## Теорема\n\n> **Правило.** $a^2 + b^2 = c^2$.',
    },
  })) as ToolCallOutput;
  if (createdNote.isError) throw new Error('publish_note вернул ошибку');
  const noteId = createdNote.structuredContent?.id;
  const createdNoteObj = asRecord(createdNote.structuredContent?.note);
  if (typeof noteId !== 'string' || !noteId) throw new Error('publish_note не вернул id');
  if (createdNoteObj?.order !== 25 || createdNoteObj?.source !== 'db') {
    throw new Error('publish_note не сохранил order или source');
  }
  show('publish_note', createdNote);

  const fetchedNote = (await client.callTool({ name: 'get_note', arguments: { id: noteId } })) as ToolCallOutput;
  const fetchedNoteObj = asRecord(fetchedNote.structuredContent?.note);
  if (fetchedNote.isError || fetchedNoteObj?.id !== noteId || fetchedNoteObj?.order !== 25) {
    throw new Error('get_note не вернул созданный конспект с order');
  }

  const updatedNote = (await client.callTool({
    name: 'update_note',
    arguments: {
      id: noteId,
      title: 'Обновлённый конспект MCP',
      topic: 'Проверка',
      summary: 'Обновлённое описание',
      order: 15,
      content: '## Итог\n\n$$\n\\frac{1}{2} + \\frac{1}{3} = \\frac{5}{6}\n$$',
    },
  })) as ToolCallOutput;
  const updatedNoteObj = asRecord(updatedNote.structuredContent?.note);
  if (
    updatedNote.isError ||
    updatedNoteObj?.title !== 'Обновлённый конспект MCP' ||
    updatedNoteObj?.order !== 15 ||
    updatedNoteObj?.source !== 'db'
  ) {
    throw new Error('update_note не обновил конспект или order');
  }

  const deletedNote = (await client.callTool({ name: 'delete_note', arguments: { id: noteId } })) as ToolCallOutput;
  if (deletedNote.isError || deletedNote.structuredContent?.deleted !== 1) {
    throw new Error('delete_note не удалил тестовый конспект');
  }
  show('delete_note', deletedNote);

  const submissionId = env.SUBMISSION_ID?.trim();
  if (submissionId) {
    console.log(`\nПроверка ревью: ${submissionId}`);

    const detail = (await client.callTool({
      name: 'get_submission',
      arguments: { submission_id: submissionId },
    })) as ToolCallOutput;
    show('get_submission', detail);
    const detailSubmission = asRecord(detail.structuredContent?.submission);
    if (detail.isError || detailSubmission?.id !== submissionId) {
      throw new Error('get_submission не вернул работу с ожидаемым id');
    }

    const photos = (await client.callTool({
      name: 'get_submission_photos',
      arguments: { submission_id: submissionId, limit: 2 },
    })) as ToolCallOutput;
    console.log('\nget_submission_photos {limit: 2}');
    console.log(extractText(photos) || '(пусто)');
    const photoItems = Array.isArray(photos.content) ? (photos.content as TextContentItem[]) : [];
    const imageCount = photoItems.filter((item) => item.type === 'image').length;
    console.log(`image-блоков: ${imageCount}`);
    if (photos.isError) throw new Error('get_submission_photos вернул ошибку');

    if (env.REVIEW !== '0') {
      const requestedStatus = env.REVIEW_STATUS?.trim();
      const reviewStatus =
        requestedStatus === 'reviewed' || requestedStatus === 'needs_revision' ? requestedStatus : 'in_review';
      const reviewArgs: Record<string, unknown> = { submission_id: submissionId, status: reviewStatus };
      const summaryComment = env.REVIEW_COMMENT?.trim();
      if (summaryComment) reviewArgs.summary_comment = summaryComment;
      const reviewed = (await client.callTool({
        name: 'review_submission',
        arguments: reviewArgs,
      })) as ToolCallOutput;
      show(`review_submission {status: ${reviewStatus}}`, reviewed);
      console.log(`Статус работы: ${String(reviewed.structuredContent?.status ?? '(нет)')}`);
      if (reviewed.isError) throw new Error('review_submission вернул ошибку');
    }
  }

  console.log('\nПроверка завершена.');
  console.log('Подсказка: SUBMISSION_ID=<id> bun run mcp:smoke — проверить ревью конкретной работы.');
} catch (error) {
  console.error('\nОшибка проверки:', error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  try {
    await client.close();
  } catch {
    // соединение могло не открыться
  }
}
