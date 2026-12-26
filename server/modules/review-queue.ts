import { flattenQuestions, type HomeworkLike } from '../../lib.ts';
import { toIso, toIsoOrNull } from '../../shared/contracts/common.ts';
import type {
  OcrRunStatus,
  ReviewQueueItem,
  SubmissionStatus,
} from '../../shared/contracts/review.ts';
import type { SqlClient } from '../types.ts';

const NO_TOPIC = 'Без темы';
export const REVIEW_QUEUE_DEFAULT_LIMIT = 200;

export interface ReviewQueueActor {
  isAdmin: boolean;
  teacherId?: string | null;
}

export interface QueryReviewQueueOptions {
  actor: ReviewQueueActor;
  status?: string | null;
  studentId?: string | null;
  topic?: string | null;
  limit?: number;
}

function normalizeSubmissionStatus(raw: unknown): SubmissionStatus {
  if (raw === 'in_review' || raw === 'needs_revision' || raw === 'reviewed') return raw;
  return 'submitted';
}

function normalizeOcrStatus(raw: unknown): OcrRunStatus | null {
  if (raw === 'queued' || raw === 'processing' || raw === 'done' || raw === 'failed') return raw;
  return null;
}

function extractTopics(homeworkData: HomeworkLike | null | undefined): string[] {
  const questions = flattenQuestions(homeworkData);
  const seen = new Set<string>();
  for (const q of questions) {
    const label = typeof q?.topic === 'string' && q.topic.trim() ? q.topic.trim() : NO_TOPIC;
    seen.add(label);
  }
  return [...seen];
}

function buildStatusFilter(raw: string | null | undefined): string[] | null {
  const statusParam = (raw || '').trim();
  if (!statusParam) return null;
  const expanded = new Set<string>();
  for (const part of statusParam.split(',').map((s) => s.trim()).filter(Boolean)) {
    if (part === 'pending') {
      expanded.add('submitted');
      expanded.add('in_review');
    } else {
      expanded.add(part);
    }
  }
  return expanded.size > 0 ? [...expanded] : null;
}

/**
 * Loads the review queue for an actor with all filters applied before the limit.
 *
 * Teachers are restricted to linked students via teacher_students; admins see all
 * submissions. Topic filtering mirrors flattenQuestions/extractTopics semantics so
 * older matches are not hidden behind newer submissions with other topics.
 */
export async function queryReviewQueue(
  sql: SqlClient,
  options: QueryReviewQueueOptions,
): Promise<ReviewQueueItem[]> {
  const { actor } = options;
  const teacherId = actor.teacherId ?? null;
  if (!actor.isAdmin && !teacherId) return [];

  const rawLimit = options.limit ?? REVIEW_QUEUE_DEFAULT_LIMIT;
  const limit = Number.isFinite(rawLimit) ? Math.max(0, Math.trunc(rawLimit)) : REVIEW_QUEUE_DEFAULT_LIMIT;
  if (limit === 0) return [];

  const filterStudent = (options.studentId || '').trim() || null;
  const statusList = buildStatusFilter(options.status);
  const topicFilter = (options.topic || '').trim().toLowerCase() || null;

  const rows = await sql`
    SELECT s.id, s.assignment_id, s.homework_id, s.student_id, s.attempt_no, s.status,
           s.auto_score, s.manual_score, s.max_score, s.created_at, s.reviewed_at,
           COALESCE(NULLIF(s.homework_snapshot->>'title', ''), h.title) AS homework_title,
           COALESCE(s.homework_snapshot, h.data) AS homework_data,
           a.title_override,
           u.full_name AS student_name, u.email AS student_email,
           u.grammatical_gender AS student_grammatical_gender, u.grade AS student_grade,
           (SELECT COUNT(*)::int FROM submission_attachments sa WHERE sa.submission_id = s.id) AS attachment_count,
           (SELECT r.status FROM submission_ocr_runs r WHERE r.submission_id = s.id ORDER BY r.created_at DESC LIMIT 1) AS ocr_status
    FROM submissions s
    JOIN homework h ON h.id = s.homework_id
    LEFT JOIN assignments a ON a.id = s.assignment_id
    LEFT JOIN users u ON u.id = s.student_id
    WHERE (${actor.isAdmin}::boolean OR EXISTS (
             SELECT 1 FROM teacher_students ts
             WHERE ts.student_id = s.student_id AND ts.teacher_id = ${teacherId}
           ))
      AND (${filterStudent}::text IS NULL OR s.student_id = ${filterStudent})
      AND (${statusList}::text[] IS NULL OR s.status = ANY(${statusList}::text[]))
      AND (${topicFilter}::text IS NULL OR EXISTS (
             SELECT 1
             FROM jsonb_array_elements(
               CASE
                 WHEN jsonb_typeof(COALESCE(s.homework_snapshot, h.data)) = 'object'
                  AND jsonb_typeof(COALESCE(s.homework_snapshot, h.data)->'questions') = 'array'
                 THEN COALESCE(s.homework_snapshot, h.data)->'questions'
                 ELSE '[]'::jsonb
               END
             ) AS top(item)
             CROSS JOIN LATERAL (
               SELECT top.item AS leaf, false AS from_group
               WHERE jsonb_typeof(top.item) IN ('object', 'array')
                 AND NOT (
                   jsonb_typeof(top.item) = 'object'
                   AND COALESCE(
                     top.item->>'type' = 'group'
                     OR jsonb_typeof(top.item->'subquestions') = 'array',
                     false
                   )
                 )
               UNION ALL
               SELECT sub.item AS leaf, true AS from_group
               FROM jsonb_array_elements(
                 CASE
                   WHEN jsonb_typeof(top.item) = 'object'
                    AND COALESCE(
                      top.item->>'type' = 'group'
                      OR jsonb_typeof(top.item->'subquestions') = 'array',
                      false
                    )
                   THEN CASE
                     WHEN jsonb_typeof(top.item->'subquestions') = 'array' THEN top.item->'subquestions'
                     ELSE '[]'::jsonb
                   END
                   ELSE '[]'::jsonb
                 END
               ) AS sub(item)
               WHERE jsonb_typeof(sub.item) IN ('object', 'array')
             ) AS leaves
             WHERE lower(
               COALESCE(
                 NULLIF(BTRIM(CASE WHEN jsonb_typeof(leaves.leaf->'topic') = 'string'
                              THEN leaves.leaf->>'topic' END), ''),
                 CASE
                   WHEN leaves.from_group
                    AND COALESCE(jsonb_typeof(top.item->'topic') = 'string', false)
                   THEN NULLIF(BTRIM(top.item->>'topic'), '')
                 END,
                 ${NO_TOPIC}
               )
             ) = ${topicFilter}
           ))
    ORDER BY
      CASE
        WHEN s.status IN ('submitted', 'in_review') THEN 0
        WHEN s.status = 'needs_revision' THEN 1
        ELSE 2
      END ASC,
      s.created_at DESC
    LIMIT ${limit}
  `;

  const items: ReviewQueueItem[] = [];
  for (const row of rows) {
    const topics = extractTopics(row.homework_data);
    if (topicFilter && !topics.some((t) => t.toLowerCase() === topicFilter)) continue;

    items.push({
      id: String(row.id),
      assignmentId: row.assignment_id ? String(row.assignment_id) : null,
      homeworkId: String(row.homework_id),
      homeworkTitle: String(row.title_override || row.homework_title || ''),
      studentId: row.student_id ? String(row.student_id) : null,
      studentName: typeof row.student_name === 'string' ? row.student_name : '',
      studentEmail: typeof row.student_email === 'string' ? row.student_email : '',
      studentGrammaticalGender:
        typeof row.student_grammatical_gender === 'string' && row.student_grammatical_gender
          ? row.student_grammatical_gender
          : 'neutral',
      studentGrade: typeof row.student_grade === 'string' ? row.student_grade : '',
      attemptNo: Number(row.attempt_no || 1),
      status: normalizeSubmissionStatus(row.status),
      autoScore: row.auto_score !== null && row.auto_score !== undefined ? Number(row.auto_score) : null,
      manualScore: row.manual_score !== null && row.manual_score !== undefined ? Number(row.manual_score) : null,
      maxScore: row.max_score !== null && row.max_score !== undefined ? Number(row.max_score) : null,
      attachmentCount: Number(row.attachment_count || 0),
      ocrStatus: normalizeOcrStatus(row.ocr_status),
      submittedAt: toIso(row.created_at),
      reviewedAt: toIsoOrNull(row.reviewed_at),
      topics,
    });
  }

  return items;
}
