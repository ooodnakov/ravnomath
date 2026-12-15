import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { GetPromptResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

function promptResult(text: string): GetPromptResult {
  return { messages: [{ role: 'user', content: { type: 'text', text } }] };
}

const GRADING_GUIDE = `# Правила проверки

## Баллы по умолчанию
- Если у задания не указано поле \`maxPoints\`, максимальный балл равен 1.
- Для задания с \`maxPoints\` максимальный балл берётся из работы; указывайте его в поле \`max_points\` отзыва.
- Итоговый балл работы — сумма баллов по заданиям с учётом автопроверки закрытых заданий.

## Вердикты review_submission
- \`correct\` — ответ верный; по умолчанию баллы равны максимальному баллу задания.
- \`partial\` — решение частично верное; баллы нужно указать явно (от 0 до максимального балла).
- \`incorrect\` — ответ неверный; по умолчанию 0 баллов.
- \`revision\` — решение нужно доработать; баллы нужно указать явно.

Если для \`partial\` или \`revision\` баллы не переданы, \`review_submission\` вернёт ошибку и попросит указать \`points\`. Для \`correct\` без \`points\` подставляется максимум, для \`incorrect\` без \`points\` — ноль.

## reviewed и needs_revision
- \`reviewed\` фиксирует проверку: работа закрыта, баллы и комментарии сохранены, ученик видит вердикты.
- \`needs_revision\` возвращает работу ученику на доработку: замечания сохраняются, но работа не считается завершённой и доступна для новой попытки.
- \`in_review\` отмечает, что проверка начата, и не финализирует работу.
- Если \`status\` не передан, обновляются только отзывы, а текущий статус работы сохраняется.

## Освоение тем
- Освоение тем обновляется один раз при финализации проверки (переход в \`reviewed\` или \`needs_revision\`), а не при каждом промежуточном вызове \`review_submission\`.
- Проверяйте статус сдачи через \`get_submission\` перед финализацией: повторная финализация не должна дважды учитывать тему.

## Проверка по фото
1. \`get_submission\` — задания, ответы, прошлые попытки, вложения и OCR-текст.
2. \`get_submission_photos\` — снимки: JPEG, PNG и WEBP до 8 МБ приходят inline image-блоками, PDF и файлы больше 8 МБ доступны по подписанной ссылке.
3. \`review_submission\` — вердикты, баллы, комментарии и финализация \`reviewed\` или \`needs_revision\`.
4. \`annotate_submission_photo\` — пометки \`pin\` или \`rect\` поверх снимка для ошибок.

OCR — только подсказка, чтобы быстрее найти нужный шаг на фото, а не вердикт. Рукописные формулы, индексы и знаки распознаются с ошибками, поэтому спорные места проверяйте по самому изображению. Если OCR-фрагмент привязан к заданию, его \`questionId\` совпадает с \`id\` задания из \`get_submission\`.`;

const HOMEWORK_SCHEMA_GUIDE = `# Схема домашней работы

\`publish_homework\` принимает объект \`homework\`: \`{ title, description?, allowAttachments?, questions[] }\`.

## Обязательные поля задания
- \`id\` — уникальный идентификатор задания внутри работы (строка).
- \`type\` — тип задания.
- \`prompt\` — условие задания (текст, можно с формулами KaTeX в \`$...$\`).

## Необязательные поля задания
- \`topic\` — тема для статистики и освоения.
- \`hint\` — подсказка ученику.
- \`maxPoints\` — максимальный балл, по умолчанию 1.
- \`number\` — номер задания для отображения (строка).
- \`options\` — варианты ответа для \`choice\` и \`multi_choice\`.
- \`left\` и \`right\` — столбцы для \`matching\`.
- \`answer\` — эталонный ответ; ученику до проверки не показывается.
- \`rubric\` — критерии проверки для открытых и развёрнутых заданий.
- \`modelAnswer\` — образец полного решения.
- \`visual\` — иллюстрация: \`{ kind: plot | geometry | numberline | chart | image, spec?, url?, alt?, caption? }\`.

## Типы заданий
- \`choice\` — один вариант из \`options\`.
- \`multi_choice\` — несколько вариантов из \`options\`.
- \`number\` — числовой ответ.
- \`number_set\` — несколько чисел.
- \`fraction\` — обыкновенная дробь.
- \`interval\` — промежуток.
- \`expression\` — алгебраическое выражение.
- \`matching\` — сопоставление \`left\` и \`right\`.
- \`open\` — развёрнутый ответ с \`rubric\` и \`modelAnswer\`.
- \`group\` (без \`type\` или \`type: "group"\`) — составное задание с \`subquestions\` (массив заданий тех же типов); поддерживает собственный \`number\` и \`topic\`.

## Пример
\`\`\`json
{
  "homework": {
    "title": "Дроби и уравнения",
    "description": "Практика за неделю",
    "allowAttachments": true,
    "questions": [
      {
        "id": "q1",
        "type": "number",
        "topic": "Алгебра",
        "prompt": "Решите $3x = 12$",
        "hint": "Разделите обе части на 3",
        "answer": 4
      },
      {
        "id": "q2",
        "type": "choice",
        "topic": "Дроби",
        "prompt": "Выберите верное равенство",
        "options": ["$1/2 = 2/4$", "$1/2 = 2/3$"],
        "answer": "$1/2 = 2/4$"
      },
      {
        "id": "q3",
        "type": "open",
        "topic": "Геометрия",
        "prompt": "Докажите равенство треугольников",
        "maxPoints": 2,
        "rubric": "2 балла за полное доказательство",
        "modelAnswer": "Треугольники равны по двум сторонам и углу между ними"
      }
    ]
  }
}
\`\`\``;

const REVIEW_SCHEMA_GUIDE = `# Схема проверки и сдачи

## Последовательность проверки по фото
1. \`get_submission\` (\`submission_id\`) — задания, ответы, прошлые попытки, вложения и OCR.
2. \`get_submission_photos\` (\`submission_id\`, опционально \`question_id\` и \`limit\`) — снимки тетради.
3. \`review_submission\` (\`submission_id\`, \`reviews[]\`, \`status\`, \`summary_comment\`) — вердикты \`correct\` / \`partial\` / \`incorrect\` / \`revision\`, баллы и финализация \`reviewed\` или \`needs_revision\`.
4. \`annotate_submission_photo\` (\`attachment_id\`, \`kind\`, координаты, \`comment_md\`, \`color\`) — пометки ошибок на снимке.

## Вложения и изображения
- JPEG, PNG и WEBP размером до 8 МБ возвращаются inline image-блоками.
- PDF и файлы больше 8 МБ не встраиваются: возвращаются подписанная ссылка \`url\` и причина \`skippedReason\`.
- Для каждого вложения доступны \`id\`, \`mimeType\`, размер и привязка к заданию.

## Аннотации на фото
- \`kind: "pin"\` — точка, задаётся \`x\` и \`y\`.
- \`kind: "rect"\` — рамка, задаётся \`x\`, \`y\`, \`w\` и \`h\`.
- Координаты \`x\`, \`y\`, \`w\`, \`h\` задаются в долях от 0 до 1 от ширины и высоты изображения.
- \`comment_md\` — короткое пояснение к ошибке; \`color\` — цвет в hex, по умолчанию \`#1f4fd8\`.

## Статусы сдачи
- \`submitted\` — ученик отправил работу, проверка ещё не начата.
- \`in_review\` — проверка начата или приостановлена.
- \`needs_revision\` — работа возвращена на доработку с замечаниями.
- \`reviewed\` — проверка завершена, баллы и комментарии зафиксированы.`;

interface ResourceDefinition {
  name: string;
  uri: string;
  title: string;
  description: string;
  text: string;
}

const MCP_RESOURCES: ResourceDefinition[] = [
  {
    name: 'methodology-grading',
    uri: 'anymath://methodology/grading',
    title: 'Методика проверки',
    description: 'Правила выставления баллов и вердиктов, семантика reviewed и needs_revision, обновление освоения тем и порядок проверки по фото.',
    text: GRADING_GUIDE,
  },
  {
    name: 'schema-homework',
    uri: 'anymath://schema/homework',
    title: 'Схема домашней работы',
    description: 'Типы заданий, обязательные и необязательные поля, группировка подвопросов и пример JSON для publish_homework.',
    text: HOMEWORK_SCHEMA_GUIDE,
  },
  {
    name: 'schema-review',
    uri: 'anymath://schema/review',
    title: 'Схема проверки и сдачи',
    description: 'Последовательность проверки по фото, правила вложений и изображений, геометрия аннотаций и статусы сдачи.',
    text: REVIEW_SCHEMA_GUIDE,
  },
];

export function registerMcpPrompts(server: McpServer, mode: 'staff' | 'student'): void {
  if (mode === 'staff') {
    server.registerPrompt(
      'review-photo-homework',
      {
        title: 'Проверить работу по фото',
        description: 'Пошаговая инструкция: открыть сдачу, посмотреть снимки, выставить вердикты и баллы, финализировать работу и отметить ошибки на фото.',
        argsSchema: {
          submission_id: z.string().min(1).describe('id сдачи из list_review_queue или list_submissions'),
        },
      },
      ({ submission_id }) =>
        promptResult(
          `Проверь домашнюю работу по фотографиям сдачи ${submission_id}.

Порядок действий:
1. Вызови get_submission с submission_id "${submission_id}" и изучи задания, ответы ученика, прошлые попытки и OCR-текст. OCR — только подсказка для поиска шагов на снимке, а не вердикт: рукописные формулы и индексы распознаются с ошибками, спорные места проверяй по самому фото.
2. Вызови get_submission_photos с submission_id "${submission_id}", чтобы получить снимки тетради. Для JPEG, PNG и WEBP приходят inline image-блоки; PDF и файлы больше 8 МБ доступны по подписанной ссылке.
3. Разбери каждое задание и сформируй reviews для review_submission: question_id, verdict (correct, partial, incorrect или revision), points, max_points и comment_md. По умолчанию maxPoints задания равен 1. Для вердикта correct баллы по умолчанию равны max_points, для incorrect — 0; для partial и revision явно укажи points.
4. Вызови review_submission с submission_id "${submission_id}", массивом reviews и status: reviewed (работа завершена) или needs_revision (вернуть ученику на доработку). При необходимости добавь summary_comment и поясни, что исправить.
5. Для ошибок на снимке вызови annotate_submission_photo с attachment_id из get_submission: kind pin для точки или rect с полями w и h для рамки, координаты x, y, w, h в долях от 0 до 1, comment_md с коротким пояснением и цветом в hex.`,
        ),
    );

    server.registerPrompt(
      'explain-mistakes',
      {
        title: 'Объяснить ошибки ученика',
        description: 'Разбор слабых тем по освоению и сдачам ученика с предложением практических шагов.',
        argsSchema: {
          student_id: z.string().min(1).describe('id ученика из list_students'),
        },
      },
      ({ student_id }) =>
        promptResult(
          `Разбери ошибки ученика ${student_id} и предложи, что тренировать.

1. Вызови get_student_mastery с student_id "${student_id}" и найди темы с низким masteryScore, низкой точностью или просроченным повторением.
2. Вызови list_submissions (limit и offset при необходимости), найди сдачи этого ученика и разбери вердикты, комментарии, пропущенные задания и статистику по темам. Выдача инструмента ограничена доступными учениками.
3. Выдели 2–4 слабые темы и типичные ошибки, кратко отметь, что уже получается самостоятельно.
4. Предложи конкретные шаги для практики: темы, номера заданий или подобные упражнения. При желании оформи их в учебном плане через manage_study_plan.`,
        ),
    );

    server.registerPrompt(
      'plan-week',
      {
        title: 'Составить план на неделю',
        description: 'План занятий на неделю по освоению тем, назначениям и текущему учебному плану ученика.',
        argsSchema: {
          student_id: z.string().min(1).describe('id ученика из list_students'),
        },
      },
      ({ student_id }) =>
        promptResult(
          `Составь учебный план на неделю для ученика ${student_id}.

1. Вызови get_student_mastery с student_id "${student_id}" и определи темы, которые требуют повторения или закрепления.
2. Вызови list_assignments с student_id "${student_id}" и посмотри активные назначения, сроки и статусы.
3. Вызови manage_study_plan с action "list" и student_id "${student_id}", чтобы увидеть текущие планы и пункты.
4. Предложи план на неделю: 3–5 пунктов с уроками, назначениями или вехами. Создай новый план через manage_study_plan (action "create_plan", student_id, title) или добавь пункты в существующий через action "add_item" с kind lesson, assignment или milestone, due_at и sort_order.`,
        ),
    );
    return;
  }

  server.registerPrompt(
    'homework-help',
    {
      title: 'Помощь с домашним заданием',
      description: 'Пошаговое объяснение задания без готового ответа с опорой на условие, подсказки и черновик.',
      argsSchema: {
        assignment_id: z.string().min(1).describe('id назначения из list_my_assignments'),
      },
    },
    ({ assignment_id }) =>
      promptResult(
        `Помоги разобраться с заданием ${assignment_id} по шагам.

1. Вызови get_my_assignment с assignment_id "${assignment_id}" и прочитай условия, темы, подсказки, черновик и прошлые попытки. Правильных ответов до проверки в инструменте нет, поэтому не выдумывай их и не ссылайся на недоступные эталоны.
2. Объясняй решение пошагово: сначала разбери условие и идею, затем предложи ученику выполнить следующий шаг самому.
3. Не давай окончательный ответ сразу — задавай наводящие вопросы, проверяй промежуточные шаги и указывай на ошибку мягко.
4. Если ученик просит готовый ответ, коротко объясни, что смысл в самостоятельном решении, и продолжи наводящими шагами.
5. Когда ответ получен, предложи проверить его подстановкой или оценкой и напомни записать решение в тетради для отправки на проверку.`,
      ),
  );

  server.registerPrompt(
    'lesson-review',
    {
      title: 'Повторение урока',
      description: 'Повторение урока по тексту, прогрессу и личным заметкам с сохранением итоговой выжимки.',
      argsSchema: {
        lesson_id: z.string().min(1).describe('id урока из list_lessons'),
      },
    },
    ({ lesson_id }) =>
      promptResult(
        `Проведи повторение урока ${lesson_id} вместе с учеником.

1. Вызови get_lesson с id "${lesson_id}" и изучи текст урока, прогресс и личные заметки.
2. Вызови list_my_lesson_notes с lesson_id "${lesson_id}", чтобы увидеть уже сохранённые заметки и не повторяться.
3. Кратко перескажи ключевые идеи урока, затем задай 3–5 вопросов на понимание и разбери ответы ученика.
4. Сохрани итоговую выжимку или новые важные мысли через save_my_lesson_note: укажи lesson_id "${lesson_id}" для новой заметки, content с текстом заметки и при желании quote с цитатой из урока. Для правки существующей заметки передай note_id из list_my_lesson_notes.`,
      ),
  );
}

export function registerMcpResources(server: McpServer): void {
  for (const resource of MCP_RESOURCES) {
    server.registerResource(
      resource.name,
      resource.uri,
      {
        title: resource.title,
        description: resource.description,
        mimeType: 'text/markdown',
      },
      async (uri) => ({
        contents: [{ uri: uri.href, mimeType: 'text/markdown', text: resource.text }],
      }),
    );
  }
}
