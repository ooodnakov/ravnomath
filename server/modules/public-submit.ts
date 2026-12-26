import { createHash, randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import {
  resolveSubmissionHomework,
  sanitizeHomework,
  shouldAutoFinalizeSubmission,
  type AnswerValue,
  type HomeworkData,
  type HomeworkLike,
  type QuestionResult,
  type SanitizedHomeworkData,
} from '../../lib.ts';
import { readJsonBody, runInTx } from '../shared/http.ts';
import { rateLimit } from '../shared/rate-limit.ts';
import type { AppDeps, AppEnv, DbRow, SqlClient } from '../types.ts';
import { enqueueSubmissionOcr } from './ocr.ts';
import {
  applyAutoMasteryOutcomes,
  normalizeAttachmentIds,
  prepareSubmissionGrading,
  resolveVerifiedAttachments,
  type SubmissionAttachmentRef,
} from './submission-grading.ts';

type PublicSubmitTxResult =
  | { error: string; status: ContentfulStatusCode }
  | {
      error?: undefined;
      replayed?: boolean;
      ok: true;
      submissionId: string;
      attachedCount: number;
      status: 'submitted' | 'reviewed';
      autoGraded: boolean;
      autoScore?: number;
      maxScore?: number;
      results?: Record<string, QuestionResult>;
      answers?: Record<string, AnswerValue>;
      skipped?: string[];
      homework?: SanitizedHomeworkData;
    };

const MIN_ANON_IDEMPOTENCY_KEY_LEN = 24;

function canonicalizeJson(value: unknown, depth = 0): unknown {
  if (depth > 12) return null;
  if (Array.isArray(value)) return value.map((item) => canonicalizeJson(item, depth + 1));
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      out[key] = canonicalizeJson(record[key], depth + 1);
    }
    return out;
  }
  return value;
}

function computeAnonSubmitPayloadHash(body: Record<string, unknown>): string {
  const canonical = canonicalizeJson({
    answers: body.answers,
    skipped: Array.isArray(body.skipped) ? [...body.skipped].sort() : [],
    selfChecks:
      body.selfChecks && typeof body.selfChecks === 'object' && !Array.isArray(body.selfChecks)
        ? body.selfChecks
        : {},
    hintsOpened: Array.isArray(body.hintsOpened) ? [...body.hintsOpened].sort() : [],
  });
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex').slice(0, 32);
}

export function registerPublicSubmit(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, jobs } = deps;
  const publicSubmitLimiter = rateLimit({ windowMs: 5 * 60_000, max: 60 });

  app.post('/api/submit', publicSubmitLimiter, async (c) => {
    const body = await readJsonBody(c);
    if (
      !body ||
      typeof body.homeworkId !== 'string' ||
      !body.answers ||
      typeof body.answers !== 'object' ||
      Array.isArray(body.answers)
    ) {
      return c.json({ error: 'Некорректные данные' }, 400);
    }
    const homeworkId = body.homeworkId.trim();
    if (!homeworkId) {
      return c.json({ error: 'Некорректные данные' }, 400);
    }

    const rawIdempotencyKey =
      c.req.header('idempotency-key') ||
      c.req.header('x-idempotency-key') ||
      (typeof body.idempotencyKey === 'string' ? body.idempotencyKey : '') ||
      (typeof body.requestId === 'string' ? body.requestId : '');
    const trimmedIdempotencyKey = rawIdempotencyKey.trim();
    if (trimmedIdempotencyKey.length > 200) {
      return c.json({ error: 'Некорректный ключ идемпотентности' }, 400);
    }
    const idempotencyKey = trimmedIdempotencyKey || null;

    const user = c.get('user') || null;
    const idempotencyScope = idempotencyKey
      ? user
        ? `public:${homeworkId}:${user.id}`
        : idempotencyKey.length >= MIN_ANON_IDEMPOTENCY_KEY_LEN
          ? `public:${homeworkId}:anon:${computeAnonSubmitPayloadHash(body)}`
          : null
      : null;
    const rawAttachmentIds = user ? normalizeAttachmentIds(body.attachmentIds) : [];

    async function loadReplayedPublicResult(
      txSql: SqlClient,
      existingSub: DbRow,
      fallbackHw: HomeworkData,
      fallbackTitle: string,
      hwGradingMode: string | null,
    ): Promise<PublicSubmitTxResult> {
      const existingHw = resolveSubmissionHomework(existingSub.homework_snapshot, fallbackHw, fallbackTitle);
      const attCountRows = await txSql<{ cnt: number | string }>`
        SELECT COUNT(*)::int AS cnt FROM submission_attachments WHERE submission_id = ${existingSub.id}
      `;
      const attCount = Number(attCountRows[0]?.cnt || 0);
      const existingAutoFinalized =
        existingSub.status === 'reviewed' &&
        shouldAutoFinalizeSubmission({
          hw: existingHw,
          gradingMode:
            typeof existingHw.gradingMode === 'string' ? existingHw.gradingMode : hwGradingMode,
          attachmentCount: attCount,
        });
      if (existingAutoFinalized) {
        return {
          replayed: true,
          ok: true,
          submissionId: String(existingSub.id),
          attachedCount: attCount,
          status: 'reviewed',
          autoGraded: true,
          autoScore: existingSub.auto_score !== null ? Number(existingSub.auto_score) : 0,
          maxScore: existingSub.max_score !== null ? Number(existingSub.max_score) : 0,
          results: (existingSub.results || {}) as Record<string, QuestionResult>,
          answers: (existingSub.answers || {}) as Record<string, AnswerValue>,
          skipped: Array.isArray(existingSub.skipped) ? existingSub.skipped : [],
          homework: sanitizeHomework(existingHw as HomeworkData, { includeAnswers: true }),
        };
      }
      return {
        replayed: true,
        ok: true,
        submissionId: String(existingSub.id),
        attachedCount: attCount,
        status: existingSub.status === 'reviewed' ? 'reviewed' : 'submitted',
        autoGraded: false,
      };
    }

    const txResult = await runInTx<PublicSubmitTxResult>(sql, async (txSql) => {
      const rows = await txSql`
        SELECT title, data, grading_mode, allow_attachments, is_public FROM homework
        WHERE id = ${homeworkId}
          AND is_public = true
          AND id NOT LIKE 'prac-%'
        LIMIT 1
      `;
      if (!rows.length) return { error: 'Задание не найдено', status: 404 };
      const hw = rows[0].data as HomeworkLike;
      const hwTitle = typeof rows[0].title === 'string' ? rows[0].title : '';
      const hwGradingMode = typeof rows[0].grading_mode === 'string' ? rows[0].grading_mode : null;

      if (idempotencyScope && idempotencyKey) {
        const existingRows = await txSql`
          SELECT * FROM submissions
          WHERE idempotency_scope = ${idempotencyScope}
            AND idempotency_key = ${idempotencyKey}
          LIMIT 1
        `;
        if (existingRows.length) {
          return loadReplayedPublicResult(txSql, existingRows[0], hw as HomeworkData, hwTitle, hwGradingMode);
        }
      }

      let verifiedAttachments: SubmissionAttachmentRef[] = [];
      if (user && rawAttachmentIds.length) {
        const existingAtts = await txSql<{ id: string; question_id: string }>`
          SELECT id, question_id
          FROM submission_attachments
          WHERE homework_id = ${homeworkId}
            AND assignment_id IS NULL
            AND uploader_id = ${user.id}
            AND submission_id IS NULL
        `;
        verifiedAttachments = resolveVerifiedAttachments(rawAttachmentIds, existingAtts);
      }

      const grading = prepareSubmissionGrading({
        hw,
        body,
        verifiedAttachments,
        homeworkTitle: hwTitle,
        gradingMode: hwGradingMode,
      });
      if (grading.error !== undefined) return { error: grading.error, status: grading.status };
      const {
        questions,
        hintsOpened,
        selfChecks,
        graded,
        autoScore,
        maxScore,
        autoFinalized,
        status,
        manualScore,
        hwSnapshot,
      } = grading.prepared;

      const id = randomUUID();
      const studentId = user ? user.id : null;
      const inserted = idempotencyScope && idempotencyKey
        ? await txSql<{ id: string }>`
            INSERT INTO submissions (
              id, homework_id, student_id, status, answers, results, skipped, self_checks, hints_opened,
              auto_score, manual_score, max_score, homework_snapshot,
              idempotency_scope, idempotency_key, manual_mastery_recorded_at, reviewed_at
            )
            VALUES (
              ${id},
              ${homeworkId},
              ${studentId},
              ${status},
              ${JSON.stringify(graded.answers)}::jsonb,
              ${JSON.stringify(graded.results)}::jsonb,
              ${JSON.stringify(graded.skipped)}::jsonb,
              ${JSON.stringify(selfChecks)}::jsonb,
              ${JSON.stringify(hintsOpened)}::jsonb,
              ${autoScore},
              ${manualScore},
              ${maxScore},
              ${JSON.stringify(hwSnapshot)}::jsonb,
              ${idempotencyScope},
              ${idempotencyKey},
              CASE WHEN ${autoFinalized} THEN now() ELSE NULL END,
              CASE WHEN ${autoFinalized} THEN now() ELSE NULL END
            )
            ON CONFLICT (idempotency_scope, idempotency_key)
              WHERE idempotency_scope IS NOT NULL AND idempotency_key IS NOT NULL
            DO NOTHING
            RETURNING id
          `
        : await txSql<{ id: string }>`
            INSERT INTO submissions (
              id, homework_id, student_id, status, answers, results, skipped, self_checks, hints_opened,
              auto_score, manual_score, max_score, homework_snapshot, manual_mastery_recorded_at, reviewed_at
            )
            VALUES (
              ${id},
              ${homeworkId},
              ${studentId},
              ${status},
              ${JSON.stringify(graded.answers)}::jsonb,
              ${JSON.stringify(graded.results)}::jsonb,
              ${JSON.stringify(graded.skipped)}::jsonb,
              ${JSON.stringify(selfChecks)}::jsonb,
              ${JSON.stringify(hintsOpened)}::jsonb,
              ${autoScore},
              ${manualScore},
              ${maxScore},
              ${JSON.stringify(hwSnapshot)}::jsonb,
              CASE WHEN ${autoFinalized} THEN now() ELSE NULL END,
              CASE WHEN ${autoFinalized} THEN now() ELSE NULL END
            )
            RETURNING id
          `;

      if (!inserted.length && idempotencyScope && idempotencyKey) {
        const existingRows = await txSql`
          SELECT * FROM submissions
          WHERE idempotency_scope = ${idempotencyScope}
            AND idempotency_key = ${idempotencyKey}
          LIMIT 1
        `;
        if (existingRows.length) {
          return loadReplayedPublicResult(txSql, existingRows[0], hw as HomeworkData, hwTitle, hwGradingMode);
        }
      }

      let attachedCount = 0;
      if (user && verifiedAttachments.length > 0) {
        const verifiedAttachmentIds = verifiedAttachments.map((att) => att.id);
        const updated = await txSql<{ id: string }>`
          UPDATE submission_attachments
          SET submission_id = ${id}
          WHERE id = ANY(${verifiedAttachmentIds}::text[])
            AND homework_id = ${homeworkId}
            AND assignment_id IS NULL
            AND uploader_id = ${user.id}
            AND submission_id IS NULL
          RETURNING id
        `;
        attachedCount = updated.length;
      }

      if (attachedCount > 0) {
        await enqueueSubmissionOcr({ sql: txSql, jobs, submissionId: id });
      }

      // Explicit policy: auto-graded FSRS outcomes are recorded once for a fresh
      // submission by an authenticated student — never for guests, teachers/admins,
      // or idempotent replays (which return before this insert succeeds).
      if (user && user.role === 'student') {
        await applyAutoMasteryOutcomes({
          sql: txSql,
          studentId: user.id,
          questions,
          results: graded.results,
          selfChecks,
        });
      }

      if (autoFinalized) {
        return {
          ok: true,
          submissionId: id,
          attachedCount,
          status,
          autoGraded: true,
          autoScore,
          maxScore,
          results: graded.results,
          answers: graded.answers,
          skipped: graded.skipped,
          homework: sanitizeHomework(hw as HomeworkData, { includeAnswers: true }),
        };
      }

      return { ok: true, submissionId: id, attachedCount, status, autoGraded: false };
    });

    if (txResult.error !== undefined) return c.json({ error: txResult.error }, txResult.status);
    if (txResult.replayed) {
      const { replayed: _replayed, ...bodyPayload } = txResult;
      return c.json({ ...bodyPayload, idempotent: true }, 200);
    }
    return c.json(txResult, 201);
  });
}
