import type { AuthUser, CheckAccessFn, DbRow, SqlClient } from '../../types.ts';
import {
  checkAccess as defaultCheckAccess,
  getAccessibleLessonIds,
} from '../../shared/entitlements.ts';
import { writeAuditLog } from '../auth.ts';
import { formatMasteryRow, generatePracticeWorkoutForUser } from '../mastery.ts';
import { getNoteTextbooksMap } from '../textbooks.ts';
import { getTelegramUnreadChatCount } from './chat.ts';
import {
  buildSafeUrlButton,
  escapeHtml,
  type InlineKeyboard,
  type InlineKeyboardButton,
} from './api.ts';
import {
  buildActionRow,
  formatInlineUrl,
  formatRuDateTime,
  formatSubmissionStatusRu,
  pluralRu,
  safeCallbackData,
  screenWithMenu,
  truncateText,
  type TelegramScreen,
} from './format.ts';
import {
  paginateTelegramHtml,
  renderMarkdownToTelegramHtml,
  truncateTelegramHtml,
} from './markdown.ts';
import {
  listDraftAttachmentsForTarget,
  listUploadTargets,
  MAX_DRAFT_ATTACHMENTS_PER_WORK,
  resolveUploadTarget,
} from './media.ts';

interface MasterySummaryItem {
  topic: string;
  masteryScore: number;
  retrievability: number;
  dueForReview: boolean;
}

interface LessonGroup {
  topic: string;
  lessons: Array<{
    id: string;
    title: string;
    summary: string;
  }>;
}

export interface StudentScreenCtx {
  sql: SqlClient;
  baseUrl: string;
  user: DbRow;
  starterBankPath?: string;
  checkAccess?: CheckAccessFn;
}

function toCheckAccessUser(user: DbRow): Pick<AuthUser, 'id' | 'role' | 'active'> {
  return {
    id: String(user.id),
    role: user.role === 'admin' || user.role === 'teacher' ? user.role : 'student',
    active: user.active !== false,
  };
}

export async function buildStudentMenuScreen({
  sql,
  baseUrl,
  user,
  notice = '',
}: StudentScreenCtx & { notice?: string }): Promise<TelegramScreen> {
  const userId = String(user.id);
  const [openAssignRows, masteryRows, activeTarget, unreadChatCount] = await Promise.all([
    sql<{ cnt: number | string }>`
      SELECT COUNT(*)::int AS cnt
      FROM assignments
      WHERE student_id = ${userId}
        AND archived_at IS NULL
        AND status IN ('todo', 'in_progress', 'needs_revision')
    `,
    sql`
      SELECT *
      FROM topic_mastery
      WHERE user_id = ${userId}
    `,
    resolveUploadTarget(sql, userId, baseUrl),
    getTelegramUnreadChatCount(sql, user),
  ]);

  const openCount = Number(openAssignRows[0]?.cnt || 0);
  const nowMs = Date.now();
  const dueCount = masteryRows.filter((row) => formatMasteryRow(row, nowMs).dueForReview).length;

  const greeting = user.full_name
    ? `Здравствуйте, <b>${escapeHtml(user.full_name)}</b>.`
    : 'Здравствуйте.';

  const lines: string[] = [];
  if (notice) {
    lines.push(escapeHtml(notice), '');
  }
  lines.push(greeting, '');
  lines.push(`Открытые задания: <b>${openCount}</b>`);
  lines.push(`Темы для повторения: <b>${dueCount}</b>`);
  if (unreadChatCount > 0) {
    lines.push(`Непрочитанные сообщения: <b>${unreadChatCount}</b>`);
  }
  if (activeTarget) {
    lines.push(
      `Текущая работа для фото: <b>«${escapeHtml(truncateText(activeTarget.title, 60))}»</b>`,
    );
  }
  lines.push(
    '',
    'Отправьте фото или PDF тетради в этот чат — файл прикрепится к выбранной работе.',
    'Команды: /plan, /due, /practice, /upload, /grades, /lessons, /messages, /ask, /settings',
    '',
    formatInlineUrl('Открыть кабинет', `${baseUrl}/plan`),
  );

  const messagesLabel = unreadChatCount > 0 ? `Сообщения (${unreadChatCount})` : 'Сообщения';
  const keyboard: InlineKeyboard = [
    [
      { text: 'План и задания', callback_data: 'cb:plan' },
      { text: 'Повторение тем', callback_data: 'cb:due' },
    ],
    [
      { text: 'Прикрепить фото', callback_data: 'cb:upload' },
      { text: 'Тренировка FSRS', callback_data: 'cb:practice' },
    ],
    [
      { text: 'Оценки и проверка', callback_data: 'cb:grades' },
      { text: 'Уроки', callback_data: 'cb:lessons' },
    ],
    [
      { text: messagesLabel, callback_data: 'chat:menu' },
      { text: 'Настройки', callback_data: 'cb:settings' },
    ],
    buildActionRow(buildSafeUrlButton('Открыть кабинет', `${baseUrl}/plan`)),
  ].filter((row) => row.length > 0);

  return {
    text: lines.join('\n'),
    keyboard,
  };
}

export async function buildStudentPlanScreen({
  sql,
  baseUrl,
  user,
}: StudentScreenCtx): Promise<TelegramScreen> {
  const userId = String(user.id);
  const [assignments, planItems] = await Promise.all([
    sql`
      SELECT a.id, a.title_override, a.due_at, a.status, h.title AS homework_title, h.allow_attachments
      FROM assignments a
      JOIN homework h ON h.id = a.homework_id
      WHERE a.student_id = ${userId}
        AND a.archived_at IS NULL
        AND a.status IN ('todo', 'in_progress', 'needs_revision')
      ORDER BY
        CASE WHEN a.due_at IS NULL THEN 1 ELSE 0 END ASC,
        a.due_at ASC,
        a.created_at DESC
      LIMIT 8
    `,
    sql`
      SELECT pi.id, pi.kind, pi.lesson_id, pi.assignment_id, pi.title, pi.due_at, pi.status
      FROM plan_items pi
      JOIN study_plans sp ON sp.id = pi.plan_id
      LEFT JOIN assignments a ON a.id = pi.assignment_id
      WHERE sp.student_id = ${userId}
        AND sp.active = true
        AND pi.status NOT IN ('done', 'submitted')
        AND (pi.assignment_id IS NULL OR a.archived_at IS NULL)
      ORDER BY pi.sort_order ASC, pi.created_at ASC
      LIMIT 8
    `,
  ]);

  const listedAssignmentIds = new Set(assignments.map((a) => a.id));
  const extraPlanItems = planItems.filter(
    (item) => !item.assignment_id || !listedAssignmentIds.has(item.assignment_id),
  );

  if (!assignments.length && !extraPlanItems.length) {
    return screenWithMenu(
      [
        'Сейчас нет открытых заданий и незавершённых пунктов плана.',
        '',
        formatInlineUrl('Учебный план', `${baseUrl}/plan`),
      ].join('\n'),
      [
        buildActionRow(
          buildSafeUrlButton('Открыть план', `${baseUrl}/plan`),
          { text: 'Тренировка FSRS', callback_data: 'cb:practice' },
        ),
      ],
      'Назад в меню',
    );
  }

  const lines: string[] = [];
  const rows: InlineKeyboard = [];

  if (assignments.length) {
    lines.push('<b>Открытые задания:</b>');
    for (const row of assignments) {
      const title = truncateText(row.title_override || row.homework_title || 'Задание', 80);
      const statusSuffix = row.status === 'needs_revision' ? ' (на доработке)' : '';
      const dueStr = row.due_at
        ? `, срок до ${formatRuDateTime(row.due_at, user.timezone)}`
        : '';
      const url = `${baseUrl}/assignment/${row.id}`;
      lines.push(`• ${escapeHtml(title)}${statusSuffix}${escapeHtml(dueStr)}`);
      lines.push(`  ${formatInlineUrl('Открыть задание', url)}`);
    }

    const pickRows: InlineKeyboardButton[] = [];
    for (const row of assignments.slice(0, 4)) {
      if (row.allow_attachments === false) continue;
      const cb = safeCallbackData('cb:pick:a:', String(row.id));
      if (!cb) continue;
      const label = `Фото: ${truncateText(row.title_override || row.homework_title || 'Задание', 24)}`;
      pickRows.push({ text: label, callback_data: cb });
    }
    for (let i = 0; i < pickRows.length; i += 2) {
      rows.push(pickRows.slice(i, i + 2));
    }
  }

  if (extraPlanItems.length) {
    if (lines.length) lines.push('');
    lines.push('<b>Пункты учебного плана:</b>');
    for (const item of extraPlanItems) {
      const title = truncateText(item.title || 'Пункт плана', 80);
      const dueStr = item.due_at
        ? ` (до ${formatRuDateTime(item.due_at, user.timezone)})`
        : '';
      let itemUrl = '';
      if (item.kind === 'lesson' && item.lesson_id) {
        itemUrl = `${baseUrl}/notes/${item.lesson_id}`;
      } else if (item.assignment_id) {
        itemUrl = `${baseUrl}/assignment/${item.assignment_id}`;
      }
      lines.push(`• ${escapeHtml(title)}${escapeHtml(dueStr)}`);
      if (itemUrl) {
        lines.push(`  ${formatInlineUrl('Перейти', itemUrl)}`);
      }
    }
  }

  lines.push('', formatInlineUrl('Весь план', `${baseUrl}/plan`));
  const planBtnRow = buildActionRow(buildSafeUrlButton('Открыть план', `${baseUrl}/plan`));
  if (planBtnRow.length) rows.push(planBtnRow);

  return screenWithMenu(lines.join('\n'), rows, 'Назад в меню');
}

export async function buildStudentDueScreen({
  sql,
  baseUrl,
  user,
}: StudentScreenCtx): Promise<TelegramScreen> {
  const userId = String(user.id);
  const rows = await sql`
    SELECT *
    FROM topic_mastery
    WHERE user_id = ${userId}
    ORDER BY mastery_score ASC, topic ASC
  `;

  if (!rows.length) {
    return screenWithMenu(
      [
        'Пока нет статистики по темам. После первых выполненных заданий здесь появятся темы для повторения.',
        '',
        formatInlineUrl('Прогресс по темам', `${baseUrl}/mastery`),
      ].join('\n'),
      [
        buildActionRow(
          { text: 'Запустить тренировку', callback_data: 'cb:practice' },
          buildSafeUrlButton('Прогресс по темам', `${baseUrl}/mastery`),
        ),
      ],
      'Меню',
    );
  }

  const nowMs = Date.now();
  const formatted: MasterySummaryItem[] = rows.map((row) => formatMasteryRow(row, nowMs));
  const due = formatted
    .filter((item) => item.dueForReview)
    .sort((a, b) => a.retrievability - b.retrievability || a.masteryScore - b.masteryScore);

  if (!due.length) {
    return screenWithMenu(
      [
        'Все изученные темы сейчас в хорошем состоянии, срочного повторения не требуется.',
        '',
        formatInlineUrl('Прогресс по темам', `${baseUrl}/mastery`),
      ].join('\n'),
      [
        buildActionRow(
          { text: 'Тренировка FSRS', callback_data: 'cb:practice' },
          buildSafeUrlButton('Прогресс по темам', `${baseUrl}/mastery`),
        ),
      ],
      'Меню',
    );
  }

  const lines = [
    `<b>Темы для повторения</b> (${due.length} ${pluralRu(due.length, 'тема', 'темы', 'тем')}):`,
  ];
  for (const item of due.slice(0, 10)) {
    const masteryPct = Math.round(item.masteryScore);
    const memoryPct = Math.round(item.retrievability * 100);
    lines.push(`• ${escapeHtml(item.topic)} — освоение ${masteryPct}%, память ${memoryPct}%`);
  }
  if (due.length > 10) {
    const rest = due.length - 10;
    lines.push(`И ещё ${rest} ${pluralRu(rest, 'тема', 'темы', 'тем')} в кабинете.`);
  }
  lines.push('', formatInlineUrl('Повторить темы', `${baseUrl}/mastery`));

  return screenWithMenu(
    lines.join('\n'),
    [
      buildActionRow(
        { text: 'Запустить тренировку', callback_data: 'cb:practice' },
        buildSafeUrlButton('Открыть темы', `${baseUrl}/mastery`),
      ),
    ],
    'Меню',
  );
}

export async function buildStudentPracticeScreen({
  sql,
  baseUrl,
  user,
  starterBankPath,
}: StudentScreenCtx): Promise<TelegramScreen> {
  const result = await generatePracticeWorkoutForUser(sql, String(user.id), {
    count: 5,
    starterBankPath,
  });

  if (!result.ok) {
    return screenWithMenu(
      [
        '<b>Не удалось создать тренировку</b>',
        escapeHtml(result.error),
      ].join('\n'),
      [[{ text: 'Повторение тем', callback_data: 'cb:due' }]],
      'Главное меню',
    );
  }

  const practiceUrl = `${baseUrl}/assignment/${result.assignmentId}`;
  const tasksLabel = pluralRu(result.questionCount, 'задание', 'задания', 'заданий');
  const pickCb = safeCallbackData('cb:pick:a:', result.assignmentId);

  const lines = [
    `<b>${escapeHtml(result.title)}</b>`,
    `Собрано ${result.questionCount} ${tasksLabel} (${result.isDiagnostic ? 'диагностика уровня' : 'повторение по FSRS'}).`,
    `Темы: ${escapeHtml(result.topics.join(', '))}`,
    '',
    formatInlineUrl('Открыть тренировку', practiceUrl),
  ];

  const rows: InlineKeyboard = [
    buildActionRow(
      buildSafeUrlButton('Открыть тренировку', practiceUrl),
      pickCb ? { text: 'Выбрать для фото', callback_data: pickCb } : null,
    ),
    [{ text: 'Темы к повторению', callback_data: 'cb:due' }],
  ].filter((row) => row.length > 0);

  return screenWithMenu(lines.join('\n'), rows, 'Главное меню');
}

function formatCommentHtml(rawComment: string): string {
  const rendered = renderMarkdownToTelegramHtml(rawComment.trim());
  return truncateTelegramHtml(rendered, 320);
}

export async function buildStudentGradesScreen({
  sql,
  baseUrl,
  user,
}: StudentScreenCtx): Promise<TelegramScreen> {
  const userId = String(user.id);
  const rows = await sql`
    SELECT s.id, s.attempt_no, s.status,
           s.auto_score, s.manual_score, s.max_score, s.summary_comment,
           s.created_at, s.reviewed_at,
           h.title AS homework_title,
           a.title_override
    FROM submissions s
    JOIN homework h ON h.id = s.homework_id
    LEFT JOIN assignments a ON a.id = s.assignment_id
    WHERE s.student_id = ${userId}
    ORDER BY s.created_at DESC
    LIMIT 6
  `;

  if (!rows.length) {
    return screenWithMenu(
      [
        '<b>Оценки и проверка</b>',
        'У вас пока нет отправленных работ.',
        '',
        formatInlineUrl('Открыть учебный план', `${baseUrl}/plan`),
      ].join('\n'),
      [buildActionRow(buildSafeUrlButton('Открыть кабинет', `${baseUrl}/plan`))],
      'Главное меню',
    );
  }

  const lines = ['<b>Последние проверки и отправки:</b>'];
  for (const row of rows) {
    const title = truncateText(row.title_override || row.homework_title || 'Работа', 70);
    const status = String(row.status || 'submitted');
    const statusRu = formatSubmissionStatusRu(status);
    const dateLabel = formatRuDateTime(row.reviewed_at || row.created_at, user.timezone);
    const attemptStr = Number(row.attempt_no || 1) > 1 ? `, попытка ${row.attempt_no}` : '';

    const parts = [
      `• <b>${escapeHtml(title)}</b>${escapeHtml(attemptStr)}`,
      `  Статус: ${escapeHtml(statusRu)}${dateLabel ? ` (${escapeHtml(dateLabel)})` : ''}`,
    ];

    // Strict grading visibility: NEVER reveal auto_score / auto-verdicts before finalized as 'reviewed'.
    if (status === 'reviewed') {
      const score =
        row.manual_score !== null && row.manual_score !== undefined
          ? Number(row.manual_score)
          : row.auto_score !== null && row.auto_score !== undefined
            ? Number(row.auto_score)
            : null;
      const maxScore =
        row.max_score !== null && row.max_score !== undefined ? Number(row.max_score) : null;
      if (score !== null && maxScore !== null) {
        parts.push(`  Результат: ${score} из ${maxScore}`);
      }
      if (typeof row.summary_comment === 'string' && row.summary_comment.trim()) {
        const commentHtml = formatCommentHtml(row.summary_comment);
        if (commentHtml) {
          parts.push(
            commentHtml.includes('\n')
              ? `  Комментарий:\n${commentHtml}`
              : `  Комментарий: ${commentHtml}`,
          );
        }
      }
    } else if (status === 'needs_revision') {
      if (row.manual_score !== null && row.manual_score !== undefined && row.max_score !== null) {
        parts.push(`  Предварительно: ${Number(row.manual_score)} из ${Number(row.max_score)}`);
      }
      if (typeof row.summary_comment === 'string' && row.summary_comment.trim()) {
        const commentHtml = formatCommentHtml(row.summary_comment);
        if (commentHtml) {
          parts.push(
            commentHtml.includes('\n')
              ? `  Замечание:\n${commentHtml}`
              : `  Замечание: ${commentHtml}`,
          );
        }
      }
    }

    parts.push(`  ${formatInlineUrl('Открыть разбор', `${baseUrl}/submission/${row.id}`)}`);
    lines.push(parts.join('\n'));
  }

  return screenWithMenu(
    truncateTelegramHtml(lines.join('\n\n'), 3900),
    [buildActionRow(buildSafeUrlButton('Открыть кабинет', `${baseUrl}/plan`))],
    'Главное меню',
  );
}

async function loadVisibleLessonGroups(
  sql: SqlClient,
  user: DbRow,
  checkAccess?: CheckAccessFn,
): Promise<LessonGroup[]> {
  const rows = await sql`
    SELECT id, title, topic, summary, module_id, is_public
    FROM notes
    ORDER BY sort_order ASC, updated_at DESC, created_at DESC
    LIMIT 1000
  `;

  const accessUser = toCheckAccessUser(user);
  const isStaff = accessUser.role === 'admin' || accessUser.role === 'teacher';
  const useBatchAccess = !isStaff && (!checkAccess || checkAccess === defaultCheckAccess);
  const allowedIds = useBatchAccess
    ? await getAccessibleLessonIds({
        sql,
        user: accessUser,
        lessons: rows.map((row) => ({
          id: String(row.id),
          moduleId: row.module_id ? String(row.module_id) : null,
          isPublic: row.is_public !== false,
        })),
      })
    : null;
  const groupsMap = new Map<string, LessonGroup>();

  for (const row of rows) {
    if (!isStaff) {
      if (allowedIds !== null) {
        if (!allowedIds.has(String(row.id))) continue;
      } else if (checkAccess) {
        const allowed = await checkAccess({
          sql,
          user: accessUser,
          scopeType: 'lesson',
          scopeId: String(row.id),
        });
        if (!allowed) continue;
      }
    }

    const topicName =
      typeof row.topic === 'string' && row.topic.trim() ? row.topic.trim() : 'Без темы';
    let group = groupsMap.get(topicName);
    if (!group) {
      group = { topic: topicName, lessons: [] };
      groupsMap.set(topicName, group);
    }
    group.lessons.push({
      id: String(row.id),
      title: String(row.title || 'Урок'),
      summary: typeof row.summary === 'string' ? row.summary : '',
    });
  }

  return [...groupsMap.values()];
}

export async function buildStudentLessonsTopicsScreen({
  sql,
  baseUrl,
  user,
  checkAccess,
}: StudentScreenCtx): Promise<TelegramScreen> {
  const groups = await loadVisibleLessonGroups(sql, user, checkAccess);
  if (!groups.length) {
    return screenWithMenu(
      [
        '<b>Каталог уроков</b>',
        'Доступных уроков пока нет.',
        '',
        formatInlineUrl('Все уроки', `${baseUrl}/notes`),
      ].join('\n'),
      [buildActionRow(buildSafeUrlButton('Открыть уроки', `${baseUrl}/notes`))],
      'Главное меню',
    );
  }

  const shown = groups.slice(0, 10);
  const lines = ['<b>Темы уроков:</b>', 'Выберите тему, чтобы открыть список конспектов и учебников.'];
  for (const grp of shown) {
    const label = pluralRu(grp.lessons.length, 'урок', 'урока', 'уроков');
    lines.push(`• ${escapeHtml(grp.topic)} — ${grp.lessons.length} ${label}`);
  }
  if (groups.length > shown.length) {
    lines.push(`И ещё ${groups.length - shown.length} ${pluralRu(groups.length - shown.length, 'тема', 'темы', 'тем')} на сайте.`);
  }
  lines.push('', formatInlineUrl('Все уроки', `${baseUrl}/notes`));

  const keyboard: InlineKeyboard = [];
  const topicButtons: InlineKeyboardButton[] = shown.map((grp, idx) => ({
    text: truncateText(grp.topic, 26),
    callback_data: `cb:ltopic:${idx}`,
  }));
  for (let i = 0; i < topicButtons.length; i += 2) {
    keyboard.push(topicButtons.slice(i, i + 2));
  }
  const openBtn = buildActionRow(buildSafeUrlButton('Открыть уроки', `${baseUrl}/notes`));
  if (openBtn.length) keyboard.push(openBtn);

  return screenWithMenu(lines.join('\n'), keyboard, 'Главное меню');
}

function buildLessonReadCallback(noteId: string, page: number): string | null {
  const longCb = safeCallbackData('cb:lread:', `${noteId}:${page}`);
  if (longCb) return longCb;
  return safeCallbackData('cb:lr:', `${noteId}:${page}`);
}

export async function buildStudentLessonsByTopicScreen({
  sql,
  baseUrl,
  user,
  checkAccess,
  topicIndex,
}: StudentScreenCtx & { topicIndex: number }): Promise<TelegramScreen> {
  const groups = await loadVisibleLessonGroups(sql, user, checkAccess);
  if (!Number.isInteger(topicIndex) || topicIndex < 0 || topicIndex >= groups.length) {
    return buildStudentLessonsTopicsScreen({ sql, baseUrl, user, checkAccess });
  }

  const group = groups[topicIndex];
  const shownLessons = group.lessons.slice(0, 8);
  const textbooksMap = await getNoteTextbooksMap(
    sql,
    shownLessons.map((lesson) => lesson.id),
  );

  const lines = [`<b>Уроки по теме «${escapeHtml(group.topic)}»:</b>`];
  const readButtons: InlineKeyboardButton[] = [];

  for (const lesson of shownLessons) {
    const lessonUrl = `${baseUrl}/notes/${encodeURIComponent(lesson.id)}`;
    const parts = [`• ${formatInlineUrl(truncateText(lesson.title, 70), lessonUrl)}`];
    if (lesson.summary) {
      parts.push(`  ${escapeHtml(truncateText(lesson.summary, 90))}`);
    }
    const refs = textbooksMap.get(lesson.id) ?? [];
    if (refs.length > 0) {
      const tbSummary = refs
        .slice(0, 2)
        .map((ref) => {
          const bits = [truncateText(ref.title, 40)];
          if (ref.section) bits.push(truncateText(ref.section, 25));
          if (ref.pages) bits.push(`стр. ${truncateText(ref.pages, 16)}`);
          return bits.join(', ');
        })
        .join('; ');
      parts.push(`  Учебник: ${escapeHtml(tbSummary)}`);
    }
    lines.push(parts.join('\n'));

    const readCb = buildLessonReadCallback(lesson.id, 0);
    if (readCb) {
      readButtons.push({
        text: `Читать: ${truncateText(lesson.title, 24)}`,
        callback_data: readCb,
      });
    }
  }

  if (group.lessons.length > shownLessons.length) {
    lines.push(`И ещё ${group.lessons.length - shownLessons.length} в полном каталоге.`);
  }
  if (readButtons.length > 0) {
    lines.push('', 'Выберите урок ниже, чтобы открыть конспект прямо в чате.');
  }
  lines.push('', formatInlineUrl('Все уроки', `${baseUrl}/notes`));

  const keyboard: InlineKeyboard = [];
  for (let i = 0; i < readButtons.length; i += 2) {
    keyboard.push(readButtons.slice(i, i + 2));
  }
  const openRow = buildActionRow(buildSafeUrlButton('Открыть уроки', `${baseUrl}/notes`));
  if (openRow.length > 0) {
    keyboard.push(openRow);
  }
  keyboard.push([
    { text: 'Все темы уроков', callback_data: 'cb:lessons' },
    { text: 'Главное меню', callback_data: 'cb:menu' },
  ]);

  return { text: lines.join('\n'), keyboard };
}

export async function buildStudentLessonReaderScreen({
  sql,
  baseUrl,
  user,
  checkAccess,
  noteId,
  page = 0,
}: StudentScreenCtx & { noteId: string; page?: number }): Promise<TelegramScreen> {
  const cleanNoteId = String(noteId || '').trim();
  if (!cleanNoteId) {
    return buildStudentLessonsTopicsScreen({ sql, baseUrl, user, checkAccess });
  }

  const rows = await sql<{
    id: string;
    title: string;
    topic: string;
    summary: string;
    content: string;
    module_id: string | null;
    is_public: boolean | null;
  }>`
    SELECT id, title, topic, summary, content, module_id, is_public
    FROM notes
    WHERE id = ${cleanNoteId}
    LIMIT 1
  `;

  if (!rows.length) {
    return {
      text: '<b>Урок не найден</b>\nКонспект не найден или был удалён.',
      keyboard: [
        [
          { text: 'К темам', callback_data: 'cb:lessons' },
          { text: 'Главное меню', callback_data: 'cb:menu' },
        ],
      ],
    };
  }

  const row = rows[0];
  const accessUser = toCheckAccessUser(user);
  const isStaff = accessUser.role === 'admin' || accessUser.role === 'teacher';
  if (!isStaff) {
    const accessCheck = checkAccess ?? defaultCheckAccess;
    const allowed = await accessCheck({
      sql,
      user: accessUser,
      scopeType: 'lesson',
      scopeId: String(row.id),
    });
    if (!allowed) {
      return {
        text: '<b>Доступ ограничен</b>\nЭтот урок недоступен для вашего аккаунта.',
        keyboard: [
          [
            { text: 'К темам', callback_data: 'cb:lessons' },
            { text: 'Главное меню', callback_data: 'cb:menu' },
          ],
        ],
      };
    }
  }

  const lessonId = String(row.id);
  const lessonUrl = `${baseUrl}/notes/${encodeURIComponent(lessonId)}`;
  const textbooksMap = await getNoteTextbooksMap(sql, [lessonId]);
  const refs = textbooksMap.get(lessonId) ?? [];

  const headerLines = [`<b>${escapeHtml(String(row.title || 'Урок'))}</b>`];
  if (typeof row.topic === 'string' && row.topic.trim()) {
    headerLines.push(`<i>Тема: ${escapeHtml(row.topic.trim())}</i>`);
  }
  const headerText = headerLines.join('\n');

  const footerLines: string[] = [];
  if (refs.length > 0) {
    const tbSummary = refs
      .slice(0, 3)
      .map((ref) => {
        const bits = [truncateText(ref.title, 48)];
        if (ref.section) bits.push(truncateText(ref.section, 32));
        if (ref.pages) bits.push(`стр. ${truncateText(ref.pages, 16)}`);
        return bits.join(', ');
      })
      .join('; ');
    footerLines.push(`Учебник: ${escapeHtml(tbSummary)}`);
  }
  footerLines.push(formatInlineUrl('Открыть на сайте', lessonUrl));
  const footerText = footerLines.join('\n');

  const renderedBody = renderMarkdownToTelegramHtml(String(row.content || ''), {
    collapsibleExamples: true,
    diagramLink: lessonUrl,
  });

  const overhead = headerText.length + footerText.length + 64;
  const bodyBudget = Math.max(600, 3800 - overhead);
  const rawPages = renderedBody
    ? paginateTelegramHtml(renderedBody, bodyBudget)
    : ['<i>Конспект пока пуст.</i>'];
  const pages = rawPages.length > 0 ? rawPages : ['<i>Конспект пока пуст.</i>'];

  const parsedPage = Number.isFinite(page) ? Math.trunc(page) : 0;
  const safePage = Math.max(0, Math.min(pages.length - 1, parsedPage));
  const pageMeta =
    pages.length > 1 ? `\n\n<i>Страница ${safePage + 1} из ${pages.length}</i>` : '';

  const text = `${headerText}\n\n${pages[safePage]}${pageMeta}\n\n${footerText}`;

  const keyboard: InlineKeyboard = [];
  const navRow: InlineKeyboardButton[] = [];
  if (safePage > 0) {
    const prevCb = buildLessonReadCallback(lessonId, safePage - 1);
    if (prevCb) navRow.push({ text: 'Назад', callback_data: prevCb });
  }
  navRow.push({ text: `Стр. ${safePage + 1} из ${pages.length}`, callback_data: 'cb:noop' });
  if (safePage < pages.length - 1) {
    const nextCb = buildLessonReadCallback(lessonId, safePage + 1);
    if (nextCb) navRow.push({ text: 'Далее', callback_data: nextCb });
  }
  if (navRow.length > 0) {
    keyboard.push(navRow);
  }

  const openSiteRow = buildActionRow(buildSafeUrlButton('Открыть на сайте', lessonUrl));
  if (openSiteRow.length > 0) {
    keyboard.push(openSiteRow);
  }

  keyboard.push([
    { text: 'К темам', callback_data: 'cb:lessons' },
    { text: 'Главное меню', callback_data: 'cb:menu' },
  ]);

  return { text, keyboard };
}

export async function buildStudentUploadScreen({
  sql,
  baseUrl,
  user,
  notice = '',
}: StudentScreenCtx & { notice?: string }): Promise<TelegramScreen> {
  const userId = String(user.id);
  const [target, targets] = await Promise.all([
    resolveUploadTarget(sql, userId, baseUrl),
    listUploadTargets(sql, userId, baseUrl),
  ]);

  const lines: string[] = [];
  if (notice) {
    lines.push(escapeHtml(notice), '');
  }

  const keyboard: InlineKeyboard = [];

  if (!target) {
    lines.push(
      '<b>Прикрепление фото и PDF</b>',
      'Сейчас нет открытых заданий или работ с разрешёнными вложениями.',
      '',
      formatInlineUrl('Открыть учебный план', `${baseUrl}/plan`),
    );
    const openRow = buildActionRow(buildSafeUrlButton('Открыть план', `${baseUrl}/plan`));
    if (openRow.length) keyboard.push(openRow);
    return screenWithMenu(lines.join('\n'), keyboard, 'Главное меню');
  }

  const draftAtts = await listDraftAttachmentsForTarget(sql, userId, target);
  const filesLabel = pluralRu(draftAtts.totalCount, 'файл', 'файла', 'файлов');

  lines.push(
    `<b>Текущая работа для загрузки:</b> «${escapeHtml(truncateText(target.title, 70))}»`,
    `Вложений в черновике: <b>${draftAtts.totalCount}</b> из ${MAX_DRAFT_ATTACHMENTS_PER_WORK} (${filesLabel}).`,
    formatInlineUrl('Открыть работу', target.url),
  );

  if (draftAtts.items.length > 0) {
    lines.push('', '<b>Последние файлы в черновике:</b>');
    draftAtts.items.forEach((att, idx) => {
      const name = truncateText(att.originalName || 'Вложение', 38);
      const kb = Math.max(1, Math.round(att.sizeBytes / 1024));
      lines.push(`${idx + 1}. ${escapeHtml(name)} (${kb} КБ)`);
    });

    const latestOwned = draftAtts.items.find((att) => att.uploaderId === userId);
    if (latestOwned) {
      const delCb = safeCallbackData('cb:delatt:', latestOwned.id);
      if (delCb) {
        keyboard.push([{ text: 'Удалить последний файл', callback_data: delCb }]);
      }
    }
  }

  lines.push('', 'Отправьте фото или PDF в этот чат, чтобы добавить страницу к выбранной работе.');

  const otherTargets = targets.filter(
    (item) => !(item.kind === target.kind && item.id === target.id),
  );
  if (otherTargets.length > 0) {
    lines.push('Либо переключите работу кнопкой ниже:');
    for (const candidate of otherTargets.slice(0, 5)) {
      const prefix = candidate.kind === 'assignment' ? 'cb:pick:a:' : 'cb:pick:h:';
      const cb = safeCallbackData(prefix, candidate.id);
      if (!cb) continue;
      keyboard.push([
        {
          text: `Выбрать: ${truncateText(candidate.title, 34)}`,
          callback_data: cb,
        },
      ]);
    }
  }

  const openRow = buildActionRow(buildSafeUrlButton('Открыть работу', target.url));
  if (openRow.length) keyboard.push(openRow);

  return screenWithMenu(lines.join('\n'), keyboard, 'Главное меню');
}

export async function toggleStudentReminders(sql: SqlClient, userId: string): Promise<boolean> {
  const rows = await sql<{ telegram_reminders: boolean }>`
    UPDATE users
    SET telegram_reminders = NOT COALESCE(telegram_reminders, true)
    WHERE id = ${userId}
    RETURNING telegram_reminders
  `;
  const nextVal = rows[0]?.telegram_reminders !== false;
  await writeAuditLog(sql, {
    actorId: userId,
    action: 'telegram.reminders_toggle',
    entityType: 'user',
    entityId: userId,
    meta: { telegramReminders: nextVal },
  });
  return nextVal;
}

export async function buildStudentSettingsScreen({
  sql,
  baseUrl,
  user,
  notice = '',
}: StudentScreenCtx & { notice?: string }): Promise<TelegramScreen> {
  const userId = String(user.id);
  const rows = await sql<{
    telegram_id: string | null;
    telegram_username: string | null;
    telegram_reminders: boolean;
    timezone: string | null;
  }>`
    SELECT telegram_id, telegram_username, telegram_reminders, timezone
    FROM users
    WHERE id = ${userId}
    LIMIT 1
  `;

  const row = rows[0];
  const remindersOn = row ? row.telegram_reminders !== false : user.telegram_reminders !== false;
  const tz = row?.timezone || user.timezone || 'Europe/Moscow';
  const username =
    typeof row?.telegram_username === 'string' && row.telegram_username.trim()
      ? `@${row.telegram_username.trim().replace(/^@+/, '')}`
      : row?.telegram_id
        ? `ID ${row.telegram_id}`
        : 'привязан';

  const lines: string[] = [];
  if (notice) {
    lines.push(escapeHtml(notice), '');
  }
  lines.push(
    '<b>Настройки Telegram</b>',
    `Аккаунт Telegram: ${escapeHtml(username)}`,
    `Напоминания о сроках и FSRS: <b>${remindersOn ? 'включены' : 'выключены'}</b>`,
    `Часовой пояс: ${escapeHtml(tz)}`,
    '',
    formatInlineUrl('Профиль на сайте', `${baseUrl}/profile`),
  );

  const keyboard: InlineKeyboard = [
    [
      {
        text: remindersOn ? 'Выключить напоминания' : 'Включить напоминания',
        callback_data: 'cb:toggle_rem',
      },
    ],
    buildActionRow(buildSafeUrlButton('Профиль на сайте', `${baseUrl}/profile`)),
  ].filter((r) => r.length > 0);

  return screenWithMenu(lines.join('\n'), keyboard, 'Главное меню');
}
