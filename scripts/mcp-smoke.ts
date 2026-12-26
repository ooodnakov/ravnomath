#!/usr/bin/env bun
import { redactSecrets, displayEndpoint } from './smoke-output.ts';
import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { loadEnv, type EnvRecord } from './lessons/env.ts';

interface TextContentItem {
  type: string;
  text?: string;
}

interface ToolCallOutput {
  content?: unknown;
  structuredContent?: Record<string, unknown>;
  isError?: unknown;
}

export type ReviewStatus = 'reviewed' | 'needs_revision' | 'in_review';

export interface McpSmokeCliArgs {
  write: boolean;
  review: boolean;
  submissionId?: string;
  reviewStatus?: string;
  reviewComment?: string;
  help: boolean;
}

export interface McpSmokeConfig {
  endpoint: string;
  key: string;
  submissionId?: string;
  write: boolean;
  review: boolean;
  reviewStatus: ReviewStatus;
  reviewComment?: string;
}

export interface RunMcpSmokeOptions extends McpSmokeConfig {
  log?: (line: string) => void;
}

export interface McpSmokeResult {
  toolCount: number;
  homeworks: number;
  submissions: number;
  notes: number;
  submissionChecked: boolean;
  photosChecked: boolean;
  wroteHomework: boolean;
  wroteNote: boolean;
  reviewStatus?: string;
}

export const MCP_SMOKE_USAGE = `Использование: bun scripts/mcp-smoke.ts [опции]

По умолчанию выполняется только чтение: подключение, список инструментов,
list_homeworks, list_submissions, list_notes и (если задан SUBMISSION_ID) чтение работы и снимков.

Опции:
  --write                 Разрешить одноразовые записи (создание, обновление и удаление тестовой работы и конспекта)
  --review                Разрешить реальную проверку работы (требуется SUBMISSION_ID или --submission-id)
  --submission-id <id>    id работы для чтения и проверки (по умолчанию берётся из SUBMISSION_ID)
  --review-status <s>     Статус проверки: reviewed, needs_revision или in_review (по умолчанию in_review)
  --review-comment <text> Итоговый комментарий ученику для --review
  -h, --help              Показать эту справку

Переменные окружения: BASE (URL /api/mcp), KEY или TUTOR_SECRET, SUBMISSION_ID.
`;

const REQUIRED_TOOLS = [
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
] as const;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractText(result: ToolCallOutput): string {
  const items = Array.isArray(result.content) ? (result.content as TextContentItem[]) : [];
  return items
    .filter((item) => item.type === 'text' && typeof item.text === 'string')
    .map((item) => item.text as string)
    .join('\n');
}

function takeOptionValue(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`Для ${flag} требуется значение`);
  }
  return value;
}

export function parseMcpSmokeArgs(argv: readonly string[]): McpSmokeCliArgs {
  const args: McpSmokeCliArgs = { write: false, review: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--write') {
      args.write = true;
    } else if (token === '--review') {
      args.review = true;
    } else if (token === '--help' || token === '-h') {
      args.help = true;
    } else if (token === '--submission-id') {
      args.submissionId = takeOptionValue(argv, i, token);
      i += 1;
    } else if (token === '--review-status') {
      args.reviewStatus = takeOptionValue(argv, i, token);
      i += 1;
    } else if (token === '--review-comment') {
      args.reviewComment = takeOptionValue(argv, i, token);
      i += 1;
    } else if (token.startsWith('--submission-id=')) {
      args.submissionId = token.slice('--submission-id='.length);
    } else if (token.startsWith('--review-status=')) {
      args.reviewStatus = token.slice('--review-status='.length);
    } else if (token.startsWith('--review-comment=')) {
      args.reviewComment = token.slice('--review-comment='.length);
    } else {
      throw new Error(`Неизвестный аргумент: ${token}`);
    }
  }
  return args;
}

function resolveReviewStatus(raw: string | undefined, explicit: boolean): ReviewStatus {
  const normalized = (raw ?? '').trim();
  if (normalized === 'reviewed' || normalized === 'needs_revision' || normalized === 'in_review') {
    return normalized;
  }
  if (explicit) {
    throw new Error('--review-status допускает только reviewed, needs_revision или in_review');
  }
  return 'in_review';
}

export function buildMcpSmokeConfig(env: EnvRecord, cli: McpSmokeCliArgs): McpSmokeConfig {
  const endpoint = String(env.BASE || 'http://localhost:5173/api/mcp').trim();
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    throw new Error('Некорректный BASE: ожидается абсолютный URL /api/mcp');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('BASE должен использовать протокол http или https');
  }

  const key = String(env.KEY || env.TUTOR_SECRET || '').trim();
  if (!key) {
    throw new Error('KEY не задан. Укажите KEY или TUTOR_SECRET в окружении или .env.local.');
  }

  const submissionId = (cli.submissionId ?? env.SUBMISSION_ID ?? '').trim() || undefined;
  if (cli.review && !submissionId) {
    throw new Error('Для --review требуется SUBMISSION_ID или --submission-id');
  }

  const reviewStatus = resolveReviewStatus(cli.reviewStatus ?? env.REVIEW_STATUS, cli.reviewStatus !== undefined);
  const reviewComment = (cli.reviewComment ?? env.REVIEW_COMMENT ?? '').trim() || undefined;

  return {
    endpoint,
    key,
    submissionId,
    write: cli.write,
    review: cli.review,
    reviewStatus,
    reviewComment,
  };
}

async function callSmokeTool(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolCallOutput> {
  return (await client.callTool({ name, arguments: args })) as ToolCallOutput;
}

async function cleanupHomework(
  client: Client,
  id: string,
  log: (line: string) => void,
): Promise<Error | null> {
  try {
    const res = await callSmokeTool(client, 'delete_homework', { id });
    if (res.isError || res.structuredContent?.deleted !== 1) {
      return new Error('delete_homework не удалил тестовую работу при очистке');
    }
    log(`cleanup_homework: удалено (id ${id})`);
    return null;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

async function cleanupNote(
  client: Client,
  id: string,
  log: (line: string) => void,
): Promise<Error | null> {
  try {
    const res = await callSmokeTool(client, 'delete_note', { id });
    if (res.isError || res.structuredContent?.deleted !== 1) {
      return new Error('delete_note не удалил тестовый конспект при очистке');
    }
    log(`cleanup_note: удалено (id ${id})`);
    return null;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

export async function runMcpSmoke(options: RunMcpSmokeOptions): Promise<McpSmokeResult> {
  const rawLog = options.log ?? ((line: string) => console.log(line));
  const log = (line: string) => rawLog(redactSecrets(line, [options.key]));

  const url = new URL(options.endpoint);
  const client = new Client({ name: 'anymath-mcp-smoke', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: {
      headers: { Authorization: `Bearer ${options.key}` },
    },
  });

  const result: McpSmokeResult = {
    toolCount: 0,
    homeworks: 0,
    submissions: 0,
    notes: 0,
    submissionChecked: false,
    photosChecked: false,
    wroteHomework: false,
    wroteNote: false,
  };

  let connected = false;
  let createdHomeworkId: string | null = null;
  let createdNoteId: string | null = null;
  let primaryError: unknown = null;
  const cleanupErrors: Error[] = [];

  try {
    await client.connect(transport);
    connected = true;
    log(`Подключено: ${displayEndpoint(options.endpoint)}`);

    const listed = await client.listTools();
    const names = listed.tools.map((tool) => tool.name);
    result.toolCount = names.length;
    log(`Инструменты: ${names.length}`);
    const missing = REQUIRED_TOOLS.filter((name) => !names.includes(name));
    if (missing.length) throw new Error(`Не найдены инструменты: ${missing.join(', ')}`);

    const homeworks = await callSmokeTool(client, 'list_homeworks', {});
    const homeworkItems = homeworks.structuredContent?.homeworks;
    if (homeworks.isError || !Array.isArray(homeworkItems)) {
      throw new Error('list_homeworks вернул ошибку или не вернул массив homeworks');
    }
    result.homeworks = homeworkItems.length;
    log(`list_homeworks: работ ${result.homeworks}`);

    const submissions = await callSmokeTool(client, 'list_submissions', { limit: 1 });
    const submissionItems = submissions.structuredContent?.submissions;
    if (submissions.isError || !Array.isArray(submissionItems)) {
      throw new Error('list_submissions вернул ошибку или не вернул массив submissions');
    }
    result.submissions = submissionItems.length;
    log(`list_submissions {limit: 1}: ответов ${result.submissions}`);

    const notesList = await callSmokeTool(client, 'list_notes', {});
    if (notesList.isError) throw new Error('list_notes вернул ошибку');
    const listedNotes = notesList.structuredContent?.notes;
    const listedTopics = notesList.structuredContent?.topics;
    if (!Array.isArray(listedNotes) || !Array.isArray(listedTopics)) {
      throw new Error('list_notes не вернул notes и topics');
    }
    for (const rawItem of listedNotes) {
      const item = asRecord(rawItem);
      if (!item || typeof item.order !== 'number' || (item.source !== 'repo' && item.source !== 'db')) {
        throw new Error('list_notes вернул конспект без order или source');
      }
    }
    result.notes = listedNotes.length;
    log(`list_notes: конспектов ${result.notes}, тем ${listedTopics.length}`);

    const submissionId = options.submissionId?.trim();
    if (submissionId) {
      log(`Проверка работы: чтение ${submissionId}`);

      const detail = await callSmokeTool(client, 'get_submission', { submission_id: submissionId });
      const detailSubmission = asRecord(detail.structuredContent?.submission);
      if (detail.isError || detailSubmission?.id !== submissionId) {
        throw new Error('get_submission вернул ошибку или работу с другим id');
      }
      result.submissionChecked = true;
      const questionCount = Array.isArray(detailSubmission.questions) ? detailSubmission.questions.length : 0;
      const attachmentCount = Array.isArray(detailSubmission.attachments) ? detailSubmission.attachments.length : 0;
      const reviewCount = Array.isArray(detailSubmission.reviews) ? detailSubmission.reviews.length : 0;
      log(`get_submission: ok (вопросов ${questionCount}, вложений ${attachmentCount}, оценок ${reviewCount})`);

      const photos = await callSmokeTool(client, 'get_submission_photos', {
        submission_id: submissionId,
        limit: 2,
      });
      if (photos.isError) throw new Error('get_submission_photos вернул ошибку');
      const photoItems = Array.isArray(photos.content) ? (photos.content as TextContentItem[]) : [];
      const imageCount = photoItems.filter((item) => item.type === 'image').length;
      const photoAttachments = Array.isArray(photos.structuredContent?.attachments)
        ? photos.structuredContent.attachments.length
        : 0;
      result.photosChecked = true;
      log(`get_submission_photos {limit: 2}: снимков ${photoAttachments}, image-блоков ${imageCount}`);
    }

    if (options.write) {
      const publishedHw = await callSmokeTool(client, 'publish_homework', {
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
      });
      const hwId = publishedHw.structuredContent?.id;
      if (publishedHw.isError || typeof hwId !== 'string' || !hwId) {
        throw new Error('publish_homework не вернул id');
      }
      createdHomeworkId = hwId;
      log(`publish_homework: ok (id ${hwId})`);

      const updatedTitle = `Обновлённая проверка MCP ${new Date().toISOString()}`;
      const updatedHw = await callSmokeTool(client, 'update_homework', {
        id: hwId,
        homework: {
          title: updatedTitle,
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
      });
      if (
        updatedHw.isError ||
        updatedHw.structuredContent?.id !== hwId ||
        updatedHw.structuredContent?.title !== updatedTitle
      ) {
        throw new Error('update_homework не обновил тестовую работу');
      }
      log('update_homework: ok');

      const deletedHw = await callSmokeTool(client, 'delete_homework', { id: hwId });
      if (deletedHw.isError || deletedHw.structuredContent?.deleted !== 1) {
        throw new Error('delete_homework не удалил тестовую работу');
      }
      createdHomeworkId = null;
      result.wroteHomework = true;
      log('delete_homework: ok');

      const missingSubmission = await callSmokeTool(client, 'delete_submission', {
        id: randomUUID(),
      });
      if (!missingSubmission.isError || !extractText(missingSubmission).includes('Ответы не найдены')) {
        throw new Error('delete_submission должен вернуть ошибку для неизвестного id');
      }
      log('delete_submission (несуществующий id): ошибка ожидаема');

      const createdNote = await callSmokeTool(client, 'publish_note', {
        title: `Проверка MCP ${new Date().toISOString()}`,
        topic: 'Проверка',
        summary: 'Тестовый конспект с формулой $a^2 + b^2 = c^2$.',
        order: 25,
        content: '## Теорема\n\n> **Правило.** $a^2 + b^2 = c^2$.',
      });
      const noteId = createdNote.structuredContent?.id;
      const createdNoteObj = asRecord(createdNote.structuredContent?.note);
      if (createdNote.isError || typeof noteId !== 'string' || !noteId) {
        throw new Error('publish_note не вернул id');
      }
      if (createdNoteObj?.order !== 25 || createdNoteObj?.source !== 'db') {
        throw new Error('publish_note не сохранил order или source');
      }
      createdNoteId = noteId;
      log(`publish_note: ok (id ${noteId})`);

      const fetchedNote = await callSmokeTool(client, 'get_note', { id: noteId });
      const fetchedNoteObj = asRecord(fetchedNote.structuredContent?.note);
      if (fetchedNote.isError || fetchedNoteObj?.id !== noteId || fetchedNoteObj?.order !== 25) {
        throw new Error('get_note не вернул созданный конспект с order');
      }

      const updatedNote = await callSmokeTool(client, 'update_note', {
        id: noteId,
        title: 'Обновлённый конспект MCP',
        topic: 'Проверка',
        summary: 'Обновлённое описание',
        order: 15,
        content: '## Итог\n\n$$\n\\frac{1}{2} + \\frac{1}{3} = \\frac{5}{6}\n$$',
      });
      const updatedNoteObj = asRecord(updatedNote.structuredContent?.note);
      if (
        updatedNote.isError ||
        updatedNoteObj?.title !== 'Обновлённый конспект MCP' ||
        updatedNoteObj?.order !== 15 ||
        updatedNoteObj?.source !== 'db'
      ) {
        throw new Error('update_note не обновил конспект или order');
      }
      log('update_note: ok');

      const deletedNote = await callSmokeTool(client, 'delete_note', { id: noteId });
      if (deletedNote.isError || deletedNote.structuredContent?.deleted !== 1) {
        throw new Error('delete_note не удалил тестовый конспект');
      }
      createdNoteId = null;
      result.wroteNote = true;
      log('delete_note: ok');
    }

    if (options.review) {
      if (!submissionId) {
        throw new Error('Для --review требуется SUBMISSION_ID или --submission-id');
      }
      const reviewArgs: Record<string, unknown> = {
        submission_id: submissionId,
        status: options.reviewStatus,
      };
      if (options.reviewComment) reviewArgs.summary_comment = options.reviewComment;
      const reviewed = await callSmokeTool(client, 'review_submission', reviewArgs);
      if (reviewed.isError) throw new Error('review_submission вернул ошибку');
      const reviewedStatus = reviewed.structuredContent?.status;
      if (typeof reviewedStatus !== 'string' || !reviewedStatus) {
        throw new Error('review_submission не вернул статус');
      }
      result.reviewStatus = reviewedStatus;
      log(`review_submission: статус ${reviewedStatus}`);
    }

    log(options.write || options.review ? 'Проверка завершена.' : 'Проверка завершена (режим только чтения).');
  } catch (error) {
    primaryError = error;
  } finally {
    if (connected) {
      if (createdHomeworkId) {
        const cleanupError = await cleanupHomework(client, createdHomeworkId, log);
        if (cleanupError) cleanupErrors.push(cleanupError);
        else createdHomeworkId = null;
      }
      if (createdNoteId) {
        const cleanupError = await cleanupNote(client, createdNoteId, log);
        if (cleanupError) cleanupErrors.push(cleanupError);
        else createdNoteId = null;
      }
    }
    try {
      await client.close();
    } catch {
      // соединение могло не открыться
    }
  }

  if (cleanupErrors.length) {
    const message = `Очистка тестовых данных не завершилась: ${cleanupErrors.map((error) => error.message).join('; ')}`;
    if (!primaryError) {
      primaryError = new Error(message);
    } else {
      try {
        log(message);
      } catch {
        // исходная ошибка важнее сбоя журналирования
      }
    }
  }

  if (primaryError) throw primaryError;
  return result;
}

async function main(): Promise<void> {
  const env = loadEnv();
  const secrets = [env.KEY, env.TUTOR_SECRET];
  const rawArgs = process.argv.slice(2);

  try {
    const cli = parseMcpSmokeArgs(rawArgs);
    if (cli.help) {
      console.log(MCP_SMOKE_USAGE);
      return;
    }
    const config = buildMcpSmokeConfig(env, cli);
    await runMcpSmoke({
      ...config,
      log: (line) => console.log(redactSecrets(line, secrets)),
    });
    console.log(
      config.review
        ? 'Подсказка: повторный запуск без --review выполняет только чтение.'
        : 'Подсказка: --write включает одноразовые записи, --review с SUBMISSION_ID включает проверку работы.',
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(redactSecrets(`Ошибка проверки: ${message}`, secrets));
    process.exitCode = 1;
  }
}

if (import.meta.main) {
  await main();
}
