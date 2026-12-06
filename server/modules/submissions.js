import { randomUUID } from 'node:crypto';
import { grade, sanitizeHomework } from '../../lib.js';
import { canAccessStudent } from './auth.js';
import { updateTopicMastery } from './mastery.js';

async function readJsonBody(c) {
  try {
    const body = await c.req.json();
    return body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  } catch {
    return null;
  }
}

function sanitizeIds(value, ids) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((id) => typeof id === 'string' && ids.has(id)))];
}

function sanitizeSelfChecks(value, ids) {
  const clean = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return clean;
  for (const [id, check] of Object.entries(value)) {
    if (ids.has(id) && (check === 'alone' || check === 'hint' || check === 'stuck')) {
      clean[id] = check;
    }
  }
  return clean;
}

export function registerSubmissionRoutes(app, deps) {
  const { sql, storage, auth } = deps;
  const { requireUser } = auth;

  app.post('/api/assignments/:id/submit', requireUser, async (c) => {
    const user = c.get('user');
    const assignmentId = c.req.param('id');

    const rows = await sql`
      SELECT a.*, h.title AS homework_title, h.data AS homework_data, h.grading_mode
      FROM assignments a
      JOIN homework h ON h.id = a.homework_id
      WHERE a.id = ${assignmentId}
      LIMIT 1
    `;
    if (!rows.length) return c.json({ error: 'Назначение не найдено' }, 404);
    const assignment = rows[0];

    if (assignment.student_id !== user.id) {
      return c.json({ error: 'Нельзя сдать чужое задание' }, 403);
    }

    const attemptRows = await sql`
      SELECT COUNT(*)::int AS cnt FROM submissions
      WHERE assignment_id = ${assignmentId} AND student_id = ${user.id}
    `;
    const attemptsUsed = Number(attemptRows[0]?.cnt || 0);
    if (attemptsUsed >= assignment.max_attempts) {
      return c.json({ error: 'Превышено максимальное число попыток' }, 400);
    }

    const body = await readJsonBody(c);
    if (!body || !body.answers || typeof body.answers !== 'object' || Array.isArray(body.answers)) {
      return c.json({ error: 'Некорректные данные' }, 400);
    }

    const hw = assignment.homework_data;
    const questions = Array.isArray(hw?.questions) ? hw.questions : [];
    const ids = new Set(questions.map((q) => q.id));

    const skipped = sanitizeIds(body.skipped, ids);
    const hintsOpened = sanitizeIds(body.hintsOpened, ids);
    const selfChecks = sanitizeSelfChecks(body.selfChecks, ids);

    // Resolve optional draft attachments linked to this submission
    const rawAttachmentIds = Array.isArray(body.attachmentIds)
      ? [...new Set(body.attachmentIds.filter((x) => typeof x === 'string' && x.trim()))]
      : [];
    let verifiedAttachments = [];
    if (rawAttachmentIds.length) {
      const existingAtts = await sql`
        SELECT id, question_id FROM submission_attachments
        WHERE assignment_id = ${assignmentId}
          AND uploader_id = ${user.id}
          AND submission_id IS NULL
      `;
      const allowedAttMap = new Map(existingAtts.map((a) => [a.id, a]));
      verifiedAttachments = rawAttachmentIds
        .map((attId) => allowedAttMap.get(attId))
        .filter(Boolean);
    }

    // Allow open questions with uploaded photos to omit text (defaults to "")
    const answersForGrading = { ...body.answers };
    const skipSet = new Set(skipped);
    const attQuestionIds = new Set(verifiedAttachments.map((a) => a.question_id));
    for (const q of questions) {
      if (q.type === 'open' && !skipSet.has(q.id) && answersForGrading[q.id] === undefined && attQuestionIds.has(q.id)) {
        answersForGrading[q.id] = '';
      }
    }

    const graded = grade(hw, answersForGrading, skipped);
    if (graded.error) {
      return c.json({ error: graded.error }, 400);
    }
    if (graded.skipped.length >= questions.length) {
      return c.json({ error: 'Ответьте хотя бы на одно задание перед отправкой' }, 400);
    }

    // Score calculation
    let autoScore = 0;
    let maxScore = 0;
    for (const q of questions) {
      const qMax = Number.isInteger(q.maxPoints) ? q.maxPoints : 1;
      maxScore += qMax;
      if (graded.results[q.id] === true) {
        autoScore += qMax;
      }
    }

    const submissionId = randomUUID();
    const attemptNo = attemptsUsed + 1;
    const status = 'submitted';

    const inserted = await sql`
      INSERT INTO submissions (
        id, homework_id, student_id, assignment_id, attempt_no, status,
        answers, results, skipped, self_checks, hints_opened,
        auto_score, max_score
      )
      VALUES (
        ${submissionId},
        ${assignment.homework_id},
        ${user.id},
        ${assignmentId},
        ${attemptNo},
        ${status},
        ${JSON.stringify(graded.answers)}::jsonb,
        ${JSON.stringify(graded.results)}::jsonb,
        ${JSON.stringify(graded.skipped)}::jsonb,
        ${JSON.stringify(selfChecks)}::jsonb,
        ${JSON.stringify(hintsOpened)}::jsonb,
        ${autoScore},
        ${maxScore}
      )
      RETURNING id, created_at
    `;

    for (const att of verifiedAttachments) {
      await sql`
        UPDATE submission_attachments
        SET submission_id = ${submissionId}
        WHERE id = ${att.id} AND assignment_id = ${assignmentId} AND uploader_id = ${user.id} AND submission_id IS NULL
      `;
    }

    await sql`DELETE FROM drafts WHERE assignment_id = ${assignmentId} AND student_id = ${user.id}`;
    await sql`UPDATE assignments SET status = 'submitted' WHERE id = ${assignmentId}`;
    await sql`UPDATE plan_items SET status = 'submitted' WHERE assignment_id = ${assignmentId}`;

    const masteryOutcomes = [];
    for (const q of questions) {
      const res = graded.results[q.id];
      if (res === true || res === false) {
        masteryOutcomes.push({
          topic: q.topic || 'Без темы',
          correct: res === true,
          selfCheck: selfChecks[q.id],
        });
      }
    }
    if (masteryOutcomes.length) {
      await updateTopicMastery({ sql, studentId: user.id, outcomes: masteryOutcomes });
    }

    // Notify teacher(s)
    const notifyTeachers = new Set();
    if (assignment.teacher_id) notifyTeachers.add(assignment.teacher_id);
    if (notifyTeachers.size === 0) {
      const linked = await sql`SELECT teacher_id FROM teacher_students WHERE student_id = ${user.id}`;
      for (const row of linked) notifyTeachers.add(row.teacher_id);
    }
    const title = assignment.title_override || assignment.homework_title;
    for (const teacherId of notifyTeachers) {
      await sql`
        INSERT INTO notifications (id, user_id, kind, title, body, link, payload)
        VALUES (
          ${randomUUID()},
          ${teacherId},
          'submission_created',
          'Новая работа на проверку',
          ${`${user.full_name}: «${title}» (попытка ${attemptNo})`},
          ${`/teacher/submissions/${submissionId}`},
          ${JSON.stringify({ submissionId, assignmentId, studentId: user.id, attemptNo })}::jsonb
        )
      `;
    }

    return c.json(
      {
        ok: true,
        submission: {
          id: inserted[0].id,
          assignmentId,
          homeworkId: assignment.homework_id,
          attemptNo,
          status,
          createdAt: inserted[0].created_at,
        },
      },
      201,
    );
  });

  app.get('/api/me/submissions', requireUser, async (c) => {
    const user = c.get('user');
    const rows = await sql`
      SELECT s.id, s.homework_id, s.assignment_id, s.attempt_no, s.status,
             s.auto_score, s.manual_score, s.max_score, s.summary_comment,
             s.created_at, s.reviewed_at,
             h.title AS homework_title,
             a.title_override, a.show_answers_after_review
      FROM submissions s
      JOIN homework h ON h.id = s.homework_id
      LEFT JOIN assignments a ON a.id = s.assignment_id
      WHERE s.student_id = ${user.id}
      ORDER BY s.created_at DESC
      LIMIT 100
    `;

    return c.json({
      submissions: rows.map((row) => {
        const reviewed = row.status === 'reviewed' || Boolean(row.reviewed_at);
        return {
          id: row.id,
          homeworkId: row.homework_id,
          assignmentId: row.assignment_id,
          title: row.title_override || row.homework_title,
          attemptNo: row.attempt_no,
          status: row.status,
          autoScore: reviewed && row.auto_score !== null ? Number(row.auto_score) : null,
          manualScore: reviewed && row.manual_score !== null ? Number(row.manual_score) : null,
          maxScore: row.max_score !== null ? Number(row.max_score) : null,
          summaryComment: reviewed ? row.summary_comment || '' : '',
          createdAt: row.created_at,
          reviewedAt: row.reviewed_at,
        };
      }),
    });
  });

  app.get('/api/submissions/:id', requireUser, async (c) => {
    const user = c.get('user');
    const submissionId = c.req.param('id');

    const rows = await sql`
      SELECT s.*,
             h.title AS homework_title, h.data AS homework_data,
             a.title_override, a.show_answers_after_review
      FROM submissions s
      JOIN homework h ON h.id = s.homework_id
      LEFT JOIN assignments a ON a.id = s.assignment_id
      WHERE s.id = ${submissionId}
      LIMIT 1
    `;
    if (!rows.length) return c.json({ error: 'Работа не найдена' }, 404);
    const sub = rows[0];

    const isStaff = user.role === 'teacher' || user.role === 'admin' || Boolean(c.get('isAdminSecret'));
    if (user.role === 'student') {
      if (sub.student_id !== user.id) {
        return c.json({ error: 'Нет доступа к этой работе' }, 403);
      }
    } else if (user.role === 'teacher') {
      if (!sub.student_id) return c.json({ error: 'Нет доступа к этой работе' }, 403);
      const allowed = await canAccessStudent(sql, user, sub.student_id, {
        isAdminSecret: Boolean(c.get('isAdminSecret')),
      });
      if (!allowed) return c.json({ error: 'Нет доступа к этой работе' }, 403);
    }

    const [reviews, attachments] = await Promise.all([
      sql`SELECT * FROM submission_reviews WHERE submission_id = ${submissionId} ORDER BY created_at ASC`,
      sql`
        SELECT * FROM submission_attachments
        WHERE submission_id = ${submissionId}
        ORDER BY question_id ASC, page_order ASC, created_at ASC
      `,
    ]);

    const annotationsByAttachment = new Map();
    if (attachments.length) {
      const annRows = await sql`
        SELECT aa.*
        FROM attachment_annotations aa
        JOIN submission_attachments sa ON sa.id = aa.attachment_id
        WHERE sa.submission_id = ${submissionId}
        ORDER BY aa.created_at ASC
      `;
      for (const ann of annRows) {
        const list = annotationsByAttachment.get(ann.attachment_id) || [];
        list.push({
          id: ann.id,
          attachmentId: ann.attachment_id,
          authorId: ann.author_id,
          kind: ann.kind,
          geometry: ann.geometry,
          commentMd: ann.comment_md,
          color: ann.color,
          createdAt: ann.created_at,
        });
        annotationsByAttachment.set(ann.attachment_id, list);
      }
    }

    const reviewed = sub.status === 'reviewed' || Boolean(sub.reviewed_at);
    const showAnswersToStudent = reviewed && (sub.show_answers_after_review !== false);
    const canSeeAnswers = isStaff || showAnswersToStudent;

    const hwData = sub.homework_data || { title: sub.homework_title, questions: [] };
    let homeworkPayload;
    if (isStaff) {
      homeworkPayload = { ...hwData, id: sub.homework_id };
    } else if (canSeeAnswers) {
      homeworkPayload = {
        ...sanitizeHomework(hwData),
        id: sub.homework_id,
        questions: (hwData.questions || []).map((q) => ({
          ...sanitizeHomework({ title: hwData.title, questions: [q] }).questions[0],
          ...(q.answer !== undefined ? { answer: q.answer } : {}),
        })),
      };
    } else {
      homeworkPayload = { ...sanitizeHomework(hwData), id: sub.homework_id };
    }

    return c.json({
      submission: {
        id: sub.id,
        homeworkId: sub.homework_id,
        assignmentId: sub.assignment_id,
        studentId: sub.student_id,
        title: sub.title_override || sub.homework_title,
        attemptNo: sub.attempt_no,
        status: sub.status,
        answers: sub.answers,
        results: canSeeAnswers ? sub.results : null,
        skipped: sub.skipped || [],
        selfChecks: sub.self_checks || {},
        hintsOpened: sub.hints_opened || [],
        comments: reviewed || isStaff ? sub.comments || {} : {},
        autoScore: canSeeAnswers && sub.auto_score !== null ? Number(sub.auto_score) : null,
        manualScore: reviewed || isStaff ? (sub.manual_score !== null ? Number(sub.manual_score) : null) : null,
        maxScore: sub.max_score !== null ? Number(sub.max_score) : null,
        summaryComment: reviewed || isStaff ? sub.summary_comment || '' : '',
        createdAt: sub.created_at,
        reviewedAt: sub.reviewed_at,
        answersVisible: canSeeAnswers,
      },
      homework: homeworkPayload,
      reviews: (reviewed || isStaff ? reviews : []).map((r) => ({
        id: r.id,
        questionId: r.question_id,
        reviewerId: r.reviewer_id,
        verdict: r.verdict,
        points: Number(r.points),
        maxPoints: Number(r.max_points),
        commentMd: r.comment_md,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      })),
      attachments: attachments.map((att) => ({
        id: att.id,
        questionId: att.question_id,
        originalName: att.original_name,
        mimeType: att.mime_type,
        sizeBytes: att.size_bytes,
        width: att.width,
        height: att.height,
        pageOrder: att.page_order,
        url: storage.signDownloadUrl(att.id),
        annotations: reviewed || isStaff ? annotationsByAttachment.get(att.id) || [] : [],
        createdAt: att.created_at,
      })),
    });
  });
}
