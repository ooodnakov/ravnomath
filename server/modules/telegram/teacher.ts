import type { DbRow, SqlClient } from '../../types.ts';
import { loadOcrWorkersRegistry, OCR_QUEUE } from '../ocr.ts';
import { buildSafeUrlButton, escapeHtml, type InlineKeyboard } from './api.ts';
import { getTelegramUnreadChatCount } from './chat.ts';
import {
  buildActionRow,
  formatInlineUrl,
  formatRuDateTime,
  formatSubmissionStatusRu,
  pluralRu,
  screenWithMenu,
  truncateText,
  type TelegramScreen,
} from './format.ts';

const OCR_BOT_ONLINE_TTL_MS = 120_000;

export interface TeacherScreenCtx {
  sql: SqlClient;
  baseUrl: string;
  user: DbRow;
}

function isAdminUser(user: DbRow): boolean {
  return user.role === 'admin';
}

function formatOcrStatusRu(status: unknown): string {
  if (status === 'done') return 'OCR: готово';
  if (status === 'processing') return 'OCR: обработка';
  if (status === 'queued') return 'OCR: в очереди';
  if (status === 'failed') return 'OCR: ошибка';
  return '';
}

export async function buildTeacherMenuScreen({
  sql,
  baseUrl,
  user,
}: TeacherScreenCtx): Promise<TelegramScreen> {
  const teacherId = String(user.id);
  const isAdmin = isAdminUser(user);

  const [queueCountRows, studentCountRows, ocrCountRows, unreadChatCount] = await Promise.all([
    isAdmin
      ? sql<{ cnt: number | string }>`
          SELECT COUNT(*)::int AS cnt
          FROM submissions
          WHERE status IN ('submitted', 'in_review', 'needs_revision')
        `
      : sql<{ cnt: number | string }>`
          SELECT COUNT(*)::int AS cnt
          FROM submissions s
          JOIN teacher_students ts ON ts.student_id = s.student_id AND ts.teacher_id = ${teacherId}
          WHERE s.status IN ('submitted', 'in_review', 'needs_revision')
        `,
    isAdmin
      ? sql<{ cnt: number | string }>`
          SELECT COUNT(*)::int AS cnt
          FROM users
          WHERE role = 'student' AND active = true
        `
      : sql<{ cnt: number | string }>`
          SELECT COUNT(*)::int AS cnt
          FROM teacher_students ts
          JOIN users u ON u.id = ts.student_id
          WHERE ts.teacher_id = ${teacherId}
            AND u.role = 'student'
            AND u.active = true
        `,
    sql<{ cnt: number | string }>`
      SELECT COUNT(*)::int AS cnt
      FROM jobs
      WHERE queue = ${OCR_QUEUE}
        AND status IN ('pending', 'running')
    `,
    getTelegramUnreadChatCount(sql, user),
  ]);

  const queueCount = Number(queueCountRows[0]?.cnt || 0);
  const studentCount = Number(studentCountRows[0]?.cnt || 0);
  const ocrCount = Number(ocrCountRows[0]?.cnt || 0);
  const roleLabel = isAdmin ? 'администратор' : 'преподаватель';

  const lines = [
    `Здравствуйте, <b>${escapeHtml(user.full_name || 'Коллега')}</b> (${roleLabel}).`,
    '',
    `Работ в очереди проверки: <b>${queueCount}</b>`,
    `Активных учеников: <b>${studentCount}</b>`,
    `Задач OCR в очереди: <b>${ocrCount}</b>`,
    ...(unreadChatCount > 0 ? [`Непрочитанные сообщения: <b>${unreadChatCount}</b>`] : []),
    '',
    'Команды: /queue, /students, /ocr, /lessons, /messages, /settings',
    '',
    formatInlineUrl('Кабинет преподавателя', `${baseUrl}/teacher`),
  ];

  const messagesLabel = unreadChatCount > 0 ? `Сообщения (${unreadChatCount})` : 'Сообщения';
  const keyboard: InlineKeyboard = [
    [
      { text: 'Очередь проверки', callback_data: 'cb:t_queue' },
      { text: 'Мои ученики', callback_data: 'cb:t_students' },
    ],
    [
      { text: 'Статус OCR', callback_data: 'cb:t_ocr' },
      { text: 'Уроки', callback_data: 'cb:lessons' },
    ],
    [
      { text: messagesLabel, callback_data: 'chat:menu' },
      { text: 'Настройки', callback_data: 'cb:settings' },
    ],
    buildActionRow(buildSafeUrlButton('Кабинет преподавателя', `${baseUrl}/teacher`)),
  ].filter((row) => row.length > 0);

  return { text: lines.join('\n'), keyboard };
}

export async function buildTeacherQueueScreen({
  sql,
  baseUrl,
  user,
}: TeacherScreenCtx): Promise<TelegramScreen> {
  const teacherId = String(user.id);
  const isAdmin = isAdminUser(user);

  const rows = isAdmin
    ? await sql`
        SELECT s.id, s.status, s.attempt_no, s.created_at,
               h.title AS homework_title,
               a.title_override,
               u.full_name AS student_name,
               (
                 SELECT r.status
                 FROM submission_ocr_runs r
                 WHERE r.submission_id = s.id
                 ORDER BY r.created_at DESC
                 LIMIT 1
               ) AS ocr_status
        FROM submissions s
        JOIN homework h ON h.id = s.homework_id
        LEFT JOIN assignments a ON a.id = s.assignment_id
        LEFT JOIN users u ON u.id = s.student_id
        WHERE s.status IN ('submitted', 'in_review', 'needs_revision')
        ORDER BY
          CASE WHEN s.status IN ('submitted', 'in_review') THEN 0 ELSE 1 END ASC,
          s.created_at DESC
        LIMIT 8
      `
    : await sql`
        SELECT s.id, s.status, s.attempt_no, s.created_at,
               h.title AS homework_title,
               a.title_override,
               u.full_name AS student_name,
               (
                 SELECT r.status
                 FROM submission_ocr_runs r
                 WHERE r.submission_id = s.id
                 ORDER BY r.created_at DESC
                 LIMIT 1
               ) AS ocr_status
        FROM submissions s
        JOIN teacher_students ts ON ts.student_id = s.student_id AND ts.teacher_id = ${teacherId}
        JOIN homework h ON h.id = s.homework_id
        LEFT JOIN assignments a ON a.id = s.assignment_id
        LEFT JOIN users u ON u.id = s.student_id
        WHERE s.status IN ('submitted', 'in_review', 'needs_revision')
        ORDER BY
          CASE WHEN s.status IN ('submitted', 'in_review') THEN 0 ELSE 1 END ASC,
          s.created_at DESC
        LIMIT 8
      `;

  if (!rows.length) {
    return screenWithMenu(
      [
        '<b>Очередь проверки</b>',
        'Непроверенных работ сейчас нет.',
        '',
        formatInlineUrl('Кабинет преподавателя', `${baseUrl}/teacher`),
      ].join('\n'),
      [
        buildActionRow(
          { text: 'Обновить', callback_data: 'cb:t_queue' },
          buildSafeUrlButton('Открыть кабинет', `${baseUrl}/teacher`),
        ),
      ],
      'Главное меню',
    );
  }

  const lines = [`<b>Очередь проверки (${rows.length}):</b>`];
  for (const row of rows) {
    const studentName = truncateText(row.student_name || 'Ученик', 40);
    const workTitle = truncateText(row.title_override || row.homework_title || 'Работа', 60);
    const statusRu = formatSubmissionStatusRu(row.status);
    const ocrLabel = formatOcrStatusRu(row.ocr_status);
    const dateStr = formatRuDateTime(row.created_at, user.timezone);
    const reviewUrl = `${baseUrl}/teacher/submissions/${encodeURIComponent(String(row.id))}`;

    const metaBits = [statusRu];
    if (ocrLabel) metaBits.push(ocrLabel);
    if (dateStr) metaBits.push(dateStr);

    lines.push(
      [
        `• <b>${escapeHtml(studentName)}</b> — ${escapeHtml(workTitle)}`,
        `  ${escapeHtml(metaBits.join(', '))}`,
        `  ${formatInlineUrl('Проверить работу', reviewUrl)}`,
      ].join('\n'),
    );
  }

  return screenWithMenu(
    lines.join('\n\n'),
    [
      buildActionRow(
        { text: 'Обновить', callback_data: 'cb:t_queue' },
        buildSafeUrlButton('Открыть очередь', `${baseUrl}/teacher`),
      ),
    ],
    'Главное меню',
  );
}

export async function buildTeacherStudentsScreen({
  sql,
  baseUrl,
  user,
}: TeacherScreenCtx): Promise<TelegramScreen> {
  const teacherId = String(user.id);
  const isAdmin = isAdminUser(user);

  const rows = isAdmin
    ? await sql`
        SELECT u.id, u.full_name, u.grade,
               (
                 SELECT COUNT(*)::int
                 FROM assignments a
                 WHERE a.student_id = u.id
                   AND a.status IN ('todo', 'in_progress', 'needs_revision')
               ) AS open_count,
               (
                 SELECT COUNT(*)::int
                 FROM assignments a
                 WHERE a.student_id = u.id
                   AND a.status IN ('todo', 'in_progress', 'needs_revision')
                   AND a.due_at IS NOT NULL
                   AND a.due_at < now()
               ) AS overdue_count,
               (
                 SELECT AVG(tm.mastery_score)
                 FROM topic_mastery tm
                 WHERE tm.user_id = u.id
               ) AS avg_mastery
        FROM users u
        WHERE u.role = 'student'
          AND u.active = true
        ORDER BY u.full_name ASC
        LIMIT 10
      `
    : await sql`
        SELECT u.id, u.full_name, u.grade,
               (
                 SELECT COUNT(*)::int
                 FROM assignments a
                 WHERE a.student_id = u.id
                   AND a.status IN ('todo', 'in_progress', 'needs_revision')
               ) AS open_count,
               (
                 SELECT COUNT(*)::int
                 FROM assignments a
                 WHERE a.student_id = u.id
                   AND a.status IN ('todo', 'in_progress', 'needs_revision')
                   AND a.due_at IS NOT NULL
                   AND a.due_at < now()
               ) AS overdue_count,
               (
                 SELECT AVG(tm.mastery_score)
                 FROM topic_mastery tm
                 WHERE tm.user_id = u.id
               ) AS avg_mastery
        FROM teacher_students ts
        JOIN users u ON u.id = ts.student_id
        WHERE ts.teacher_id = ${teacherId}
          AND u.role = 'student'
          AND u.active = true
        ORDER BY u.full_name ASC
        LIMIT 10
      `;

  if (!rows.length) {
    return screenWithMenu(
      [
        '<b>Ученики</b>',
        isAdmin ? 'Активных учеников пока нет.' : 'У вас пока нет привязанных учеников.',
        '',
        formatInlineUrl('Список учеников', `${baseUrl}/teacher/students`),
      ].join('\n'),
      [buildActionRow(buildSafeUrlButton('Ученики в кабинете', `${baseUrl}/teacher/students`))],
      'Главное меню',
    );
  }

  const lines = [`<b>Ученики (${rows.length}):</b>`];
  for (const row of rows) {
    const name = truncateText(row.full_name || 'Ученик', 50);
    const openCount = Number(row.open_count || 0);
    const overdueCount = Number(row.overdue_count || 0);
    const avgMastery =
      row.avg_mastery !== null && row.avg_mastery !== undefined && Number.isFinite(Number(row.avg_mastery))
        ? `${Math.round(Number(row.avg_mastery))}%`
        : 'нет данных';
    const studentUrl = `${baseUrl}/teacher/students/${encodeURIComponent(String(row.id))}`;
    const openLabel = pluralRu(openCount, 'открытое', 'открытых', 'открытых');
    const overdueStr = overdueCount > 0 ? `, просрочено: ${overdueCount}` : '';
    lines.push(
      `• ${formatInlineUrl(name, studentUrl)} — ${openCount} ${openLabel}${overdueStr}, освоение: ${avgMastery}`,
    );
  }

  lines.push('', formatInlineUrl('Все ученики', `${baseUrl}/teacher/students`));

  return screenWithMenu(
    lines.join('\n'),
    [buildActionRow(buildSafeUrlButton('Ученики в кабинете', `${baseUrl}/teacher/students`))],
    'Главное меню',
  );
}

export async function buildTeacherOcrScreen({
  sql,
  baseUrl,
  user,
}: TeacherScreenCtx): Promise<TelegramScreen> {
  const teacherId = String(user.id);
  const isAdmin = isAdminUser(user);

  const [registry, jobRows, recentRuns] = await Promise.all([
    loadOcrWorkersRegistry(sql),
    sql<{ status: string; cnt: number | string }>`
      SELECT status, COUNT(*)::int AS cnt
      FROM jobs
      WHERE queue = ${OCR_QUEUE}
        AND status IN ('pending', 'running')
      GROUP BY status
    `,
    isAdmin
      ? sql`
          SELECT r.status, r.submission_id, r.worker_id,
                 COALESCE(a.title_override, h.title) AS homework_title,
                 COALESCE(u.full_name, '') AS student_name
          FROM submission_ocr_runs r
          JOIN submissions s ON s.id = r.submission_id
          JOIN homework h ON h.id = s.homework_id
          LEFT JOIN assignments a ON a.id = s.assignment_id
          LEFT JOIN users u ON u.id = s.student_id
          ORDER BY r.created_at DESC
          LIMIT 5
        `
      : sql`
          SELECT r.status, r.submission_id, r.worker_id,
                 COALESCE(a.title_override, h.title) AS homework_title,
                 COALESCE(u.full_name, '') AS student_name
          FROM submission_ocr_runs r
          JOIN submissions s ON s.id = r.submission_id
          JOIN teacher_students ts ON ts.student_id = s.student_id AND ts.teacher_id = ${teacherId}
          JOIN homework h ON h.id = s.homework_id
          LEFT JOIN assignments a ON a.id = s.assignment_id
          LEFT JOIN users u ON u.id = s.student_id
          ORDER BY r.created_at DESC
          LIMIT 5
        `,
  ]);

  const nowMs = Date.now();
  const onlineWorkers = registry.filter((entry) => {
    const ms = Date.parse(entry.seenAt);
    return Number.isFinite(ms) && nowMs - ms <= OCR_BOT_ONLINE_TTL_MS;
  });

  let pendingCount = 0;
  let runningCount = 0;
  for (const row of jobRows) {
    if (row.status === 'pending') pendingCount = Number(row.cnt || 0);
    if (row.status === 'running') runningCount = Number(row.cnt || 0);
  }

  const lines = [
    '<b>Статус распознавания (OCR)</b>',
    `Воркеры онлайн (120 с): <b>${onlineWorkers.length}</b> из ${registry.length}`,
    `Задач в очереди: ожидают <b>${pendingCount}</b>, выполняются <b>${runningCount}</b>`,
  ];

  if (onlineWorkers.length > 0) {
    lines.push('', '<b>Активные воркеры:</b>');
    for (const w of onlineWorkers.slice(0, 4)) {
      const stateRu =
        w.state === 'processing'
          ? 'распознаёт'
          : w.state === 'gpu_busy'
            ? 'GPU занят'
            : 'готов';
      const gpuStr = w.gpuFreeMb !== null ? `, GPU свободно ${w.gpuFreeMb} МБ` : '';
      const modelStr = w.model ? `, ${truncateText(w.model, 32)}` : '';
      lines.push(`• <code>${escapeHtml(w.workerId)}</code> — ${stateRu}${escapeHtml(modelStr)}${gpuStr}`);
    }
  }

  if (recentRuns.length > 0) {
    lines.push('', '<b>Последние запуски:</b>');
    for (const run of recentRuns) {
      const studentName = truncateText(run.student_name || 'Ученик', 30);
      const hwTitle = truncateText(run.homework_title || 'Работа', 45);
      const statusLabel = formatOcrStatusRu(run.status) || String(run.status);
      const link = `${baseUrl}/teacher/submissions/${encodeURIComponent(String(run.submission_id))}`;
      lines.push(`• ${formatInlineUrl(`${studentName} — ${hwTitle}`, link)} (${escapeHtml(statusLabel)})`);
    }
  }

  lines.push('', formatInlineUrl('Монитор OCR', `${baseUrl}/teacher/ocr`));

  return screenWithMenu(
    lines.join('\n'),
    [
      buildActionRow(
        { text: 'Обновить', callback_data: 'cb:t_ocr' },
        buildSafeUrlButton('Монитор OCR', `${baseUrl}/teacher/ocr`),
      ),
    ],
    'Главное меню',
  );
}
