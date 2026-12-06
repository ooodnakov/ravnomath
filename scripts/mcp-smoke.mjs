#!/usr/bin/env bun
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

function loadEnv() {
  const env = { ...process.env };
  for (const file of ['.env.local', '.env']) {
    let raw;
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

function show(label, result) {
  console.log(`\n${label}`);
  const text = (result.content || [])
    .filter(item => item.type === 'text')
    .map(item => item.text)
    .join('\n');
  console.log(text || '(пусто)');
  if (result.structuredContent) console.log(JSON.stringify(result.structuredContent, null, 2));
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
  const names = listed.tools.map(tool => tool.name);
  console.log(`\nИнструменты (${names.length}): ${names.join(', ')}`);
  const required = [
    'list_homeworks',
    'get_homework',
    'list_submissions',
    'publish_homework',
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
  const missing = required.filter(name => !names.includes(name));
  if (missing.length) throw new Error(`Не найдены инструменты: ${missing.join(', ')}`);

  const homeworks = await client.callTool({ name: 'list_homeworks', arguments: {} });
  if (homeworks.isError) throw new Error('list_homeworks вернул ошибку');
  if (!Array.isArray(homeworks.structuredContent?.homeworks)) {
    throw new Error('list_homeworks не вернул массив homeworks');
  }
  show('list_homeworks', homeworks);

  const submissions = await client.callTool({ name: 'list_submissions', arguments: { limit: 1 } });
  if (submissions.isError) throw new Error('list_submissions вернул ошибку');
  if (!Array.isArray(submissions.structuredContent?.submissions)) {
    throw new Error('list_submissions не вернул массив submissions');
  }
  show('list_submissions {limit: 1}', submissions);

  const published = await client.callTool({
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
  });
  if (published.isError) throw new Error('publish_homework вернул ошибку');
  const createdId = published.structuredContent?.id;
  if (typeof createdId !== 'string' || !createdId) throw new Error('publish_homework не вернул id');
  show('publish_homework', published);

  const missingSubmission = await client.callTool({ name: 'delete_submission', arguments: { id: randomUUID() } });
  show('delete_submission (несуществующий id)', missingSubmission);
  if (!missingSubmission.isError) throw new Error('delete_submission должен вернуть ошибку для неизвестного id');
  const missingText = (missingSubmission.content || [])
    .filter(item => item.type === 'text')
    .map(item => item.text)
    .join('\n');
  if (!missingText.includes('Ответы не найдены')) throw new Error('delete_submission вернул другой текст ошибки');

  const notesList = await client.callTool({ name: 'list_notes', arguments: {} });
  if (notesList.isError) throw new Error('list_notes вернул ошибку');
  if (!Array.isArray(notesList.structuredContent?.notes) || !Array.isArray(notesList.structuredContent?.topics)) {
    throw new Error('list_notes не вернул notes и topics');
  }
  for (const item of notesList.structuredContent.notes) {
    if (typeof item.order !== 'number' || (item.source !== 'repo' && item.source !== 'db')) {
      throw new Error('list_notes вернул конспект без order или source');
    }
  }
  show('list_notes', notesList);

  const createdNote = await client.callTool({
    name: 'publish_note',
    arguments: {
      title: `Проверка MCP ${new Date().toISOString()}`,
      topic: 'Проверка',
      summary: 'Тестовый конспект с формулой $a^2 + b^2 = c^2$.',
      order: 25,
      content: '## Теорема\n\n> **Правило.** $a^2 + b^2 = c^2$.',
    },
  });
  if (createdNote.isError) throw new Error('publish_note вернул ошибку');
  const noteId = createdNote.structuredContent?.id;
  if (typeof noteId !== 'string' || !noteId) throw new Error('publish_note не вернул id');
  if (createdNote.structuredContent?.note?.order !== 25 || createdNote.structuredContent?.note?.source !== 'db') {
    throw new Error('publish_note не сохранил order или source');
  }
  show('publish_note', createdNote);

  const fetchedNote = await client.callTool({ name: 'get_note', arguments: { id: noteId } });
  if (
    fetchedNote.isError ||
    fetchedNote.structuredContent?.note?.id !== noteId ||
    fetchedNote.structuredContent?.note?.order !== 25
  ) {
    throw new Error('get_note не вернул созданный конспект с order');
  }

  const updatedNote = await client.callTool({
    name: 'update_note',
    arguments: {
      id: noteId,
      title: 'Обновлённый конспект MCP',
      topic: 'Проверка',
      summary: 'Обновлённое описание',
      order: 15,
      content: '## Итог\n\n$$\n\\frac{1}{2} + \\frac{1}{3} = \\frac{5}{6}\n$$',
    },
  });
  if (
    updatedNote.isError ||
    updatedNote.structuredContent?.note?.title !== 'Обновлённый конспект MCP' ||
    updatedNote.structuredContent?.note?.order !== 15 ||
    updatedNote.structuredContent?.note?.source !== 'db'
  ) {
    throw new Error('update_note не обновил конспект или order');
  }

  const deletedNote = await client.callTool({ name: 'delete_note', arguments: { id: noteId } });
  if (deletedNote.isError || deletedNote.structuredContent?.deleted !== 1) {
    throw new Error('delete_note не удалил тестовый конспект');
  }
  show('delete_note', deletedNote);

  console.log('\nПроверка завершена.');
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
