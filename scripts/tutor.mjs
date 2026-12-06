#!/usr/bin/env bun
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { flattenQuestions } from '../lib.js';

const DEFAULT_SITE = 'https://app.example.com';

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

const env = loadEnv();
const site = (env.SITE_URL || DEFAULT_SITE).replace(/\/+$/, '');
const token = env.TUTOR_SECRET;

if (!token && process.argv[2] !== 'delete') {
  console.error('TUTOR_SECRET не задан. Добавьте его в .env.local или окружение.');
  process.exit(1);
}

async function call(path, options = {}) {
  const { token: bearer, ...init } = options;
  const response = await fetch(`${site}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${bearer || token}`,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers || {}),
    },
  });
  const raw = await response.text();
  let data = null;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch {
    data = null;
  }
  if (!response.ok) {
    const message = data && typeof data === 'object' && 'error' in data ? data.error : raw;
    throw new Error(`${response.status}: ${message || 'ошибка запроса'}`);
  }
  return data;
}

function topicOf(question) {
  const topic = typeof question.topic === 'string' ? question.topic.trim() : '';
  return topic || 'Без темы';
}

function formatDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('ru-RU', {
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function printResults(data) {
  const submissions = data.submissions ?? [];
  if (!submissions.length) {
    console.log('Ответов пока нет.');
    return;
  }
  for (const submission of submissions) {
    const questions = flattenQuestions(submission.data);
    const results = submission.results ?? {};
    const skipped = new Set(submission.skipped ?? []);
    let correct = 0;
    let answered = 0;
    const topics = new Map();
    for (const question of questions) {
      const topic = topicOf(question);
      const row = topics.get(topic) ?? { correct: 0, answered: 0, skipped: 0 };
      const result = results[question.id];
      if (skipped.has(question.id) || result === null) {
        row.skipped += 1;
      } else if (typeof result === 'boolean') {
        row.answered += 1;
        if (result) row.correct += 1;
      }
      topics.set(topic, row);
      if (result === true) correct += 1;
      if (typeof result === 'boolean') answered += 1;
    }
    const checks = submission.self_checks ?? {};
    const checkCounts = { alone: 0, hint: 0, stuck: 0 };
    for (const value of Object.values(checks)) {
      if (value in checkCounts) checkCounts[value] += 1;
    }
    console.log(`\n${formatDate(submission.created_at)} · ${submission.title ?? ''}`);
    console.log(
      `  Верно: ${correct} из ${answered}` +
        (skipped.size ? ` · пропущено ${skipped.size}` : '') +
        ` · сама ${checkCounts.alone}, с подсказкой ${checkCounts.hint}, не поняла ${checkCounts.stuck}`,
    );
    for (const [topic, row] of [...topics.entries()].sort((a, b) => b[1].answered - a[1].answered)) {
      const skippedNote = row.skipped ? `, пропущено ${row.skipped}` : '';
      console.log(`  ${topic}: ${row.correct}/${row.answered}${skippedNote}`);
    }
    const comments = Object.values(submission.comments ?? {}).filter(Boolean);
    if (comments.length) console.log(`  Комментарии: ${comments.length}`);
  }
}

function plural(count, forms) {
  const abs = Math.abs(count) % 100;
  const tail = abs % 10;
  if (abs > 10 && abs < 20) return forms[2];
  if (tail > 1 && tail < 5) return forms[1];
  if (tail === 1) return forms[0];
  return forms[2];
}

function questionCount(count) {
  return `${count} ${plural(count, ['задание', 'задания', 'заданий'])}`;
}

function printHomeworks(data) {
  const homeworks = data.homeworks ?? [];
  if (!homeworks.length) {
    console.log('Заданий пока нет.');
    return;
  }
  for (const homework of homeworks) {
    const questions = flattenQuestions(homework.data);
    console.log(
      `${homework.id}  ${homework.title}  (${questionCount(questions.length)}, ${formatDate(homework.created_at)})`,
    );
  }
}

async function main() {
  const [command, argument] = process.argv.slice(2);
  if (!command || command === 'help' || command === '--help') {
    console.log(`Использование:
  bun scripts/tutor.mjs results [--json]
  bun scripts/tutor.mjs homework [--json]
  bun scripts/tutor.mjs publish <file.json>
  bun scripts/tutor.mjs delete <id>

Переменные: SITE_URL (по умолчанию ${DEFAULT_SITE}), TUTOR_SECRET, ADMIN_SECRET (для delete).`);
    return;
  }

  if (command === 'results') {
    const data = await call('/api/tutor/results');
    if (argument === '--json') console.log(JSON.stringify(data, null, 2));
    else printResults(data);
    return;
  }
  if (command === 'homework') {
    const data = await call('/api/tutor/homework');
    if (argument === '--json') console.log(JSON.stringify(data, null, 2));
    else printHomeworks(data);
    return;
  }
  if (command === 'publish') {
    if (!argument) {
      console.error('Укажите файл с JSON: bun scripts/tutor.mjs publish homework.json');
      process.exitCode = 1;
      return;
    }
    const homework = JSON.parse(readFileSync(resolve(argument), 'utf8'));
    const data = await call('/api/tutor/homework', {
      method: 'POST',
      body: JSON.stringify(homework),
    });
    console.log(`Опубликовано: ${data.id}`);
    return;
  }
  if (command === 'delete') {
    const adminSecret = env.ADMIN_SECRET;
    if (!adminSecret) {
      console.error('Нужен ADMIN_SECRET');
      process.exitCode = 1;
      return;
    }
    if (!argument) {
      console.error('Укажите id ответа: bun scripts/tutor.mjs delete <id>');
      process.exitCode = 1;
      return;
    }
    await call('/api/admin/delete', {
      method: 'POST',
      token: adminSecret,
      body: JSON.stringify({ id: argument }),
    });
    console.log(`Удалено: ${argument}`);
    return;
  }
  console.error(`Неизвестная команда: ${command}`);
  process.exitCode = 1;
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
