import { randomUUID } from 'node:crypto';
import { grade, normalizeNote, sanitizeHomework, validateHomework, validateNote } from '../../lib.js';
import initialHomework from '../../homework-01.json' with { type: 'json' };
import { noteContentHash, syncRepoNotes } from '../notes-sync.js';

async function readJsonBody(c) {
  try {
    const body = await c.req.json();
    return body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  } catch {
    return null;
  }
}

function knownIds(hw) {
  return new Set(Array.isArray(hw?.questions) ? hw.questions.map((q) => q.id) : []);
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

function noteRow(row) {
  return {
    id: row.id,
    title: row.title,
    topic: typeof row.topic === 'string' ? row.topic : '',
    summary: typeof row.summary === 'string' ? row.summary : '',
    content: row.content,
    order: typeof row.sort_order === 'number' ? row.sort_order : 1000,
    source: row.source === 'repo' ? 'repo' : 'db',
    moduleId: row.module_id || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function seedTopicBackfill(sql) {
  const rows = await sql`SELECT data FROM homework WHERE id = 'initial-homework-01'`;
  if (!rows.length) return;
  const data = rows[0].data;
  const questions = data && Array.isArray(data.questions) ? data.questions : [];
  const topics = new Map(initialHomework.questions.map((q) => [q.id, q.topic]));
  const canonical = new Map(initialHomework.questions.map((q) => [q.id, q]));
  let changed = false;

  for (const question of questions) {
    if (!question.topic && topics.has(question.id)) {
      question.topic = topics.get(question.id);
      changed = true;
    }
    const source = canonical.get(question.id);
    if (!source) continue;
    if (typeof question.prompt === 'string' && !question.prompt.includes('$') && source.prompt.includes('$')) {
      question.prompt = source.prompt;
      question.hint = source.hint;
      question.answer = source.answer;
      changed = true;
    }
    if (
      Array.isArray(source.options) &&
      Array.isArray(question.options) &&
      source.options.length === question.options.length &&
      source.options.some((option) => option.includes('$')) &&
      !question.options.some((option) => option.includes('$'))
    ) {
      const index = question.options.indexOf(question.answer);
      question.options = source.options;
      if (index >= 0) question.answer = source.options[index];
      changed = true;
    }
  }

  if (changed) {
    await sql`UPDATE homework SET data = ${JSON.stringify(data)}::jsonb WHERE id = 'initial-homework-01'`;
  }
}

export async function seedInitialContent(sql, { notesDir } = {}) {
  await sql`
    INSERT INTO homework (id, title, data)
    VALUES ('initial-homework-01', ${initialHomework.title}, ${JSON.stringify(initialHomework)}::jsonb)
    ON CONFLICT (id) DO NOTHING
  `;
  await seedTopicBackfill(sql);
  await syncRepoNotes({ sql, ...(notesDir ? { notesDir } : {}) });
}

export function registerLegacyRoutes(app, deps) {
  const { sql, auth, runMigrations } = deps;
  const { requireRole } = auth;

  async function requireTutor(c, next) {
    if (!c.get('isTutorSecret')) {
      return c.json({ error: 'Нет доступа' }, 401);
    }
    await next();
  }

  async function resultsPayload() {
    const rows = await sql`
      SELECT s.id, s.answers, s.results, s.skipped, s.self_checks, s.hints_opened, s.comments, s.created_at,
             s.student_id, s.assignment_id, s.status, s.auto_score, s.manual_score, s.max_score,
             h.title, h.data
      FROM submissions s
      JOIN homework h ON h.id = s.homework_id
      ORDER BY s.created_at DESC
      LIMIT 200
    `;
    return { submissions: rows };
  }

  async function homeworkPayload(limit) {
    return {
      homeworks: await sql`
        SELECT id, title, data, module_id, grading_mode, allow_attachments, created_by, created_at
        FROM homework
        ORDER BY created_at DESC
        LIMIT ${limit}
      `,
    };
  }

  async function notesPayload(limit) {
    const rows = await sql`
      SELECT id, title, topic, summary, content, sort_order, source, module_id, created_at, updated_at
      FROM notes
      ORDER BY sort_order ASC, updated_at DESC, created_at DESC
      LIMIT ${limit}
    `;
    return { notes: rows.map(noteRow) };
  }

  async function publishHomework(body, createdBy = null) {
    const error = validateHomework(body);
    if (error) return { status: 400, data: { error } };
    const id = randomUUID();
    const hasOpen = body.questions.some((q) => q.type === 'open');
    const hasAuto = body.questions.some((q) => q.type !== 'open');
    const gradingMode = typeof body.gradingMode === 'string' && ['auto', 'mixed', 'manual'].includes(body.gradingMode)
      ? body.gradingMode
      : hasOpen && hasAuto
        ? 'mixed'
        : hasOpen
          ? 'manual'
          : 'auto';
    const allowAttachments = body.allowAttachments !== undefined ? Boolean(body.allowAttachments) : true;
    const moduleId = typeof body.moduleId === 'string' && body.moduleId.trim() ? body.moduleId.trim() : null;

    await sql`
      INSERT INTO homework (id, title, data, module_id, grading_mode, allow_attachments, created_by)
      VALUES (${id}, ${body.title}, ${JSON.stringify(body)}::jsonb, ${moduleId}, ${gradingMode}, ${allowAttachments}, ${createdBy})
    `;
    return { status: 201, data: { id } };
  }

  // Public legacy routes
  app.get('/api/homework', async (c) => {
    const rows = await sql`SELECT id, title, data, grading_mode, allow_attachments, created_at FROM homework ORDER BY created_at DESC LIMIT 50`;
    return c.json({
      homeworks: rows.map((r) => ({
        ...sanitizeHomework(r.data),
        id: r.id,
        gradingMode: r.grading_mode || 'auto',
        allowAttachments: r.allow_attachments !== false,
        createdAt: r.created_at,
      })),
    });
  });

  app.get('/api/notes', async (c) => {
    return c.json(await notesPayload(100));
  });

  app.post('/api/submit', async (c) => {
    const body = await readJsonBody(c);
    if (!body || typeof body.homeworkId !== 'string' || !body.answers || typeof body.answers !== 'object' || Array.isArray(body.answers)) {
      return c.json({ error: 'Некорректные данные' }, 400);
    }
    const rows = await sql`SELECT data FROM homework WHERE id = ${body.homeworkId}`;
    if (!rows.length) return c.json({ error: 'Задание не найдено' }, 404);
    const hw = rows[0].data;
    const ids = knownIds(hw);
    const skipped = sanitizeIds(body.skipped, ids);
    const hintsOpened = sanitizeIds(body.hintsOpened, ids);
    const selfChecks = sanitizeSelfChecks(body.selfChecks, ids);
    const result = grade(hw, body.answers, skipped);
    if (result.error) return c.json({ error: result.error }, 400);

    const id = randomUUID();
    const studentId = c.get('user')?.role === 'student' ? c.get('user').id : null;
    await sql`
      INSERT INTO submissions (id, homework_id, student_id, answers, results, skipped, self_checks, hints_opened)
      VALUES (
        ${id},
        ${body.homeworkId},
        ${studentId},
        ${JSON.stringify(result.answers)}::jsonb,
        ${JSON.stringify(result.results)}::jsonb,
        ${JSON.stringify(result.skipped)}::jsonb,
        ${JSON.stringify(selfChecks)}::jsonb,
        ${JSON.stringify(hintsOpened)}::jsonb
      )
    `;
    return c.json({ ok: true }, 201);
  });

  // Teacher homework convenience routes
  app.get('/api/teacher/homework', requireRole('teacher', 'admin'), async (c) => {
    return c.json(await homeworkPayload(100));
  });

  app.post('/api/teacher/homework', requireRole('teacher', 'admin'), async (c) => {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);
    const result = await publishHomework(body, c.get('user')?.id || null);
    return c.json(result.data, result.status);
  });

  // Admin legacy routes (ADMIN_SECRET bearer OR admin session)
  app.post('/api/admin/init', requireRole('admin'), async (c) => {
    await runMigrations(sql);
    return c.json({ ok: true });
  });

  app.get('/api/admin/results', requireRole('admin'), async (c) => {
    return c.json(await resultsPayload());
  });

  app.get('/api/admin/homework', requireRole('admin'), async (c) => {
    return c.json(await homeworkPayload(100));
  });

  app.post('/api/admin/homework', requireRole('admin'), async (c) => {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);
    const result = await publishHomework(body, c.get('user')?.id || null);
    return c.json(result.data, result.status);
  });

  app.post('/api/admin/comment', requireRole('admin'), async (c) => {
    const body = await readJsonBody(c);
    if (!body || typeof body.submissionId !== 'string' || typeof body.questionId !== 'string' || typeof body.comment !== 'string') {
      return c.json({ error: 'Некорректные данные' }, 400);
    }
    const comment = body.comment.trim();
    if (comment.length > 2000) return c.json({ error: 'Комментарий слишком длинный' }, 400);
    const rows = await sql`
      SELECT s.comments, h.data
      FROM submissions s
      JOIN homework h ON h.id = s.homework_id
      WHERE s.id = ${body.submissionId}
    `;
    if (!rows.length) return c.json({ error: 'Работа не найдена' }, 404);
    const questions = rows[0].data && Array.isArray(rows[0].data.questions) ? rows[0].data.questions : [];
    if (!questions.some((q) => q.id === body.questionId)) {
      return c.json({ error: 'Некорректные данные' }, 400);
    }
    const current = rows[0].comments && typeof rows[0].comments === 'object' && !Array.isArray(rows[0].comments) ? rows[0].comments : {};
    const comments = { ...current };
    if (comment) comments[body.questionId] = comment;
    else delete comments[body.questionId];
    await sql`UPDATE submissions SET comments = ${JSON.stringify(comments)}::jsonb WHERE id = ${body.submissionId}`;
    return c.json({ ok: true });
  });

  async function deleteSubmissionHandler(c) {
    const body = c.req.method === 'POST' ? await readJsonBody(c) : null;
    const raw = body && typeof body.id === 'string' ? body.id : c.req.query('id');
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (!id) return c.json({ error: 'Ответы не найдены' }, 404);
    const rows = await sql`DELETE FROM submissions WHERE id = ${id} RETURNING id`;
    if (!rows.length) return c.json({ error: 'Ответы не найдены' }, 404);
    return c.json({ ok: true });
  }
  app.post('/api/admin/delete', requireRole('admin'), deleteSubmissionHandler);
  app.delete('/api/admin/delete', requireRole('admin'), deleteSubmissionHandler);

  app.post('/api/admin/delete-all', requireRole('admin'), async (c) => {
    const body = await readJsonBody(c);
    if (!body || body.confirm !== 'DELETE') {
      return c.json({ error: 'Нужно подтверждение: {"confirm":"DELETE"}' }, 400);
    }
    const rows = await sql`DELETE FROM submissions RETURNING id`;
    return c.json({ deleted: rows.length });
  });

  app.get('/api/admin/notes', requireRole('admin'), async (c) => {
    return c.json(await notesPayload(200));
  });

  app.post('/api/admin/notes', requireRole('admin'), async (c) => {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);
    const error = validateNote(body);
    if (error) return c.json({ error }, 400);
    const clean = normalizeNote(body);
    const customId = typeof body.id === 'string' && body.id.trim() && body.id.trim().length <= 160 ? body.id.trim() : '';
    const id = customId || randomUUID();
    const sortOrder = clean.order ?? 1000;
    const source = body.source === 'repo' ? 'repo' : 'db';
    const hash = noteContentHash({ ...clean, order: sortOrder });
    const moduleId = typeof body.moduleId === 'string' && body.moduleId.trim() ? body.moduleId.trim() : null;

    const rows = customId && body.upsert
      ? await sql`
          INSERT INTO notes (id, title, topic, summary, content, sort_order, source, content_hash, module_id)
          VALUES (${id}, ${clean.title}, ${clean.topic}, ${clean.summary}, ${clean.content}, ${sortOrder}, ${source}, ${hash}, ${moduleId})
          ON CONFLICT (id) DO UPDATE SET
            title = EXCLUDED.title,
            topic = EXCLUDED.topic,
            summary = EXCLUDED.summary,
            content = EXCLUDED.content,
            sort_order = EXCLUDED.sort_order,
            source = EXCLUDED.source,
            content_hash = EXCLUDED.content_hash,
            module_id = COALESCE(EXCLUDED.module_id, notes.module_id),
            updated_at = now()
          RETURNING id, title, topic, summary, content, sort_order, source, module_id, created_at, updated_at
        `
      : await sql`
          INSERT INTO notes (id, title, topic, summary, content, sort_order, source, content_hash, module_id)
          VALUES (${id}, ${clean.title}, ${clean.topic}, ${clean.summary}, ${clean.content}, ${sortOrder}, ${source}, ${hash}, ${moduleId})
          RETURNING id, title, topic, summary, content, sort_order, source, module_id, created_at, updated_at
        `;
    return c.json({ note: noteRow(rows[0]) }, 201);
  });

  app.put('/api/admin/notes', requireRole('admin'), async (c) => {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);
    const id = typeof body.id === 'string' ? body.id.trim() : '';
    if (!id) return c.json({ error: 'Некорректные данные' }, 400);
    const error = validateNote(body);
    if (error) return c.json({ error }, 400);
    const clean = normalizeNote(body);
    const source = body.source === 'repo' ? 'repo' : 'db';
    const hasOrder = clean.order !== null;

    const rows = hasOrder
      ? await sql`
          UPDATE notes
          SET title = ${clean.title}, topic = ${clean.topic}, summary = ${clean.summary},
              content = ${clean.content}, sort_order = ${clean.order}, source = ${source},
              content_hash = ${noteContentHash({ ...clean, order: clean.order })}, updated_at = now()
          WHERE id = ${id}
          RETURNING id, title, topic, summary, content, sort_order, source, module_id, created_at, updated_at
        `
      : await sql`
          UPDATE notes
          SET title = ${clean.title}, topic = ${clean.topic}, summary = ${clean.summary},
              content = ${clean.content}, source = ${source}, updated_at = now()
          WHERE id = ${id}
          RETURNING id, title, topic, summary, content, sort_order, source, module_id, created_at, updated_at
        `;
    if (!rows.length) return c.json({ error: 'Конспект не найден' }, 404);
    return c.json({ note: noteRow(rows[0]) });
  });

  app.delete('/api/admin/notes', requireRole('admin'), async (c) => {
    let raw = c.req.query('id');
    if (!raw) {
      const body = await readJsonBody(c);
      raw = body && typeof body.id === 'string' ? body.id : '';
    }
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (!id) return c.json({ error: 'Конспект не найден' }, 404);
    const rows = await sql`DELETE FROM notes WHERE id = ${id} RETURNING id, source, content_hash`;
    if (!rows.length) return c.json({ error: 'Конспект не найден' }, 404);
    if (rows[0].source === 'repo' && rows[0].content_hash) {
      const deletedKey = `deleted_repo_note:${id}`;
      await sql`
        INSERT INTO app_meta (key, value)
        VALUES (${deletedKey}, ${rows[0].content_hash})
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
      `;
    }
    return c.json({ ok: true });
  });

  // Tutor legacy routes
  app.get('/api/tutor/results', requireTutor, async (c) => {
    return c.json(await resultsPayload());
  });

  app.get('/api/tutor/homework', requireTutor, async (c) => {
    return c.json(await homeworkPayload(100));
  });

  app.post('/api/tutor/homework', requireTutor, async (c) => {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);
    const result = await publishHomework(body, null);
    return c.json(result.data, result.status);
  });
}
