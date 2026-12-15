import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { McpToolContext } from './mcp.ts';
import {
  enqueueSubmissionOcr,
  loadLatestSubmissionOcr,
  loadOcrWorkerHeartbeat,
  type FormattedOcrRun,
} from './modules/ocr.ts';

const MAX_ISSUES_LENGTH = 120;
const MAX_ERROR_LENGTH = 200;

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

async function loadSubmissionStudentId(
  ctx: McpToolContext,
  submissionId: string,
): Promise<{ found: true; studentId: string | null } | { found: false }> {
  const rows = await ctx.sql<{ student_id: string | null }>`
    SELECT student_id
    FROM submissions
    WHERE id = ${submissionId}
    LIMIT 1
  `;
  if (!rows.length) return { found: false };
  const raw = rows[0].student_id;
  return { found: true, studentId: raw ? String(raw) : null };
}

function formatQueuedRunText(run: FormattedOcrRun): string {
  return [
    `Распознавание работы ${run.submissionId} запущено`,
    `Запуск: ${run.id}`,
    `Статус: ${run.status}`,
    `Модель: ${run.model || 'не указана'}`,
  ].join('\n');
}

function formatOcrRunText(ocr: FormattedOcrRun, workerOnline: boolean): string {
  const lines = [
    `Распознавание работы ${ocr.submissionId}`,
    `Статус: ${ocr.status}`,
    `Модель: ${ocr.model || 'не указана'}`,
    `OCR-работник: ${workerOnline ? 'online' : 'offline'}`,
    `Совпадений: ${ocr.matches.length}`,
  ];
  if (ocr.error) {
    lines.push(`Ошибка: ${truncate(ocr.error, MAX_ERROR_LENGTH)}`);
  }
  for (const match of ocr.matches) {
    const autoCheck = match.autoCheck === null ? '—' : match.autoCheck ? 'да' : 'нет';
    const issues = truncate((match.issues || '').trim() || '—', MAX_ISSUES_LENGTH);
    lines.push(`- ${match.questionId}: ${match.confidence}, autoCheck: ${autoCheck}, ${issues}`);
  }
  return lines.join('\n');
}

export function registerOcrMcpTools(server: McpServer, ctx: McpToolContext): void {
  const { okResult, errResult, annotations } = ctx;

  server.registerTool(
    'request_submission_ocr',
    {
      title: 'Запустить распознавание работы',
      description:
        'Ставит в очередь распознавание фотографий решения из работы ученика. Возвращает запуск распознавания со статусом queued; затем проверьте результат через get_submission_ocr.',
      inputSchema: {
        submission_id: z.string().min(1).describe('id работы ученика'),
        force: z
          .boolean()
          .optional()
          .describe('Запустить новое распознавание даже при уже активном запуске, по умолчанию false'),
      },
      outputSchema: {
        run: z.object({
          id: z.string(),
          status: z.string(),
          model: z.string(),
          workerId: z.string(),
          error: z.string().nullable(),
          createdAt: z.string(),
        }),
      },
      annotations: annotations.write,
    },
    async ({ submission_id, force }) => {
      const submission = await loadSubmissionStudentId(ctx, submission_id);
      if (!submission.found) return errResult('Работа не найдена');
      if (!(ctx.isAdminActor || (await ctx.canAccessStudentMcp(submission.studentId)))) {
        return errResult('Нет доступа к этой работе');
      }
      if (!ctx.jobs) return errResult('Очередь заданий недоступна');

      const run = await enqueueSubmissionOcr({
        sql: ctx.sql,
        jobs: ctx.jobs,
        submissionId: submission_id,
        force: Boolean(force),
      });
      if (!run) return errResult('У работы нет вложений для распознавания');

      return okResult(formatQueuedRunText(run), {
        run: {
          id: run.id,
          status: run.status,
          model: run.model,
          workerId: run.workerId,
          error: run.error,
          createdAt: ctx.iso(run.createdAt),
        },
      });
    },
  );

  server.registerTool(
    'get_submission_ocr',
    {
      title: 'Результат распознавания работы',
      description:
        'Возвращает последний запуск распознавания фотографий работы ученика: статус, модель, совпадения по заданиям с уверенностью и замечаниями, а также доступность OCR-работника.',
      inputSchema: {
        submission_id: z.string().min(1).describe('id работы ученика'),
      },
      outputSchema: {
        ocr: z.record(z.string(), z.unknown()).nullable(),
        workerOnline: z.boolean(),
      },
      annotations: annotations.read,
    },
    async ({ submission_id }) => {
      const submission = await loadSubmissionStudentId(ctx, submission_id);
      if (!submission.found) return errResult('Работа не найдена');
      if (!(ctx.isAdminActor || (await ctx.canAccessStudentMcp(submission.studentId)))) {
        return errResult('Нет доступа к этой работе');
      }

      const [ocr, heartbeat] = await Promise.all([
        loadLatestSubmissionOcr(ctx.sql, submission_id),
        loadOcrWorkerHeartbeat(ctx.sql),
      ]);
      const workerOnline = heartbeat.workerOnline;

      return okResult(
        ocr ? formatOcrRunText(ocr, workerOnline) : 'Распознавание ещё не запускалось',
        {
          ocr: ocr ?? null,
          workerOnline,
        },
      );
    },
  );
}
