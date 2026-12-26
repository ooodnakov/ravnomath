import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { GetPromptResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { GEOMETRY_CONSTRUCTIONS } from '../shared/math/geometry.ts';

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

const LESSON_SCHEMA_GUIDE = `# Схема и разметка урока (Markdown + KaTeX + интерактив)

Перед публикацией урока через \`publish_note\` или \`update_note\` проверяйте текст инструментом \`validate_note\`.

## Обязательные и рекомендуемые поля
- \`title\` — название урока (до 160 символов, без восклицательных знаков).
- \`topic\` — школьная глава без префикса класса (до 60 символов, например «Квадратные уравнения»).
- \`grade\` — класс (целое 5–11 или \`null\`).
- \`subject\` — предмет («Математика», «Алгебра», «Геометрия», «Вероятность и статистика»).
- \`summary\` — 1–2 коротких предложения для карточки (до 300 символов, можно с \`$...$\`).
- \`order\` — числовой порядок сортировки (по умолчанию 1000).
- \`textbooks\` — ссылки на учебники из \`list_textbooks\`.
- \`content\` — тело урока в Markdown + KaTeX (до 40 000 символов; используйте заголовки \`##\` и \`###\`, не ставьте \`#\`).

## Редакционные правила
- Спокойный русский язык, без эмодзи и без восклицательных знаков в тексте, заголовках, выносках и JSON-строках (допустим только факториал \`$n!$\` внутри формулы и теги вида \`[!proof]-\`).
- Только \`$...$\` и \`$$...$$\`, без \`\\(...\\)\`, \`\\[...\\]\`, сырого HTML и Markdown-картинок.
- В JSON-блоках удваивайте обратные слэши LaTeX (\`\\\\frac\`, \`\\\\sqrt\`, \`\\\\cdot\`).

## 1. Выноски и сворачиваемые доказательства/решения
Открытые выноски: \`> **Правило.**\`, \`> **Определение.**\`, \`> **Пример.**\`, \`> **Важно.**\`, \`> **Доказательство.**\`.
Теги со сворачиванием: \`[!rule]\`, \`[!example]\`, \`[!important]\`, \`[!note]\`, \`[!proof]\`, \`[!solution]\`.
- Суффикс \`-\` — свёрнуто по умолчанию (идеально для доказательств и решений примеров).
- Суффикс \`+\` — раскрыто по умолчанию с возможностью свернуть.
- После маркера можно указать свой заголовок с KaTeX:
\`\`\`markdown
> [!proof]- Доказательство формулы корней для $a \\ne 0$
> Выделим полный квадрат в уравнении @eq:quad.

> [!solution]- Решение примера 1
> Подставим $a = 1$, $b = -5$, $c = 6$ в @eq:disc.
\`\`\`

## 2. Нумерация формул и ссылки
Добавляйте \`{#eq:label}\` в конце однострочной \`$$...$$ {#eq:label}\` или на закрывающей строке \`$$ {#eq:label}\`, затем ссылайтесь через \`@eq:label\` (отображается как \`(1)\`, \`(2)\`):
\`\`\`markdown
$$ax^2 + bx + c = 0$$ {#eq:quad}

$$
D = b^2 - 4ac
$$ {#eq:disc}

Знак выражения @eq:disc определяет число корней уравнения @eq:quad.
\`\`\`

## 3. Инлайн-пропуски и инлайн-выбор
Вне формул \`$...$\` и обратных кавычек можно вставлять микропроверки \`[[...]]\`:
- Пропуск (число / дробь / выражение): \`[[42]]\`, \`[[3/4]]\`, \`[[x + 2]]\` или с явным типом \`[[num: -2.5]]\`, \`[[frac: 5/6]]\`, \`[[expr: 2x - 1]]\`.
- Выбор (первый вариант верный, порядок перемешивается): \`[[возрастает | убывает | постоянна]]\` или \`[[$D > 0$ | $D = 0$ | $D < 0$]]\`.

## 4. Статические SVG-диаграммы
- \`plot\`: графики функций (\`title:\`, \`x: -5..5\`, \`y: -5..5\`, \`equalAspect: true\`, \`fn: x^2 "y = x²"\`, \`point: (0, 0) "O"\`).
- \`geometry\`: плоский чертёж (\`point: A 0 0\`, \`polygon: A B C fill\`, \`segment: A B "5"\`, \`dashed: C H\`, \`vector: A B\`, \`circle: O 3 dashed\`, \`right-angle: A C B\`, \`angle: C B A "α"\`, \`grid: true\`).
- \`numberline\`: числовая прямая (\`range: -5..5\`, \`interval: (-2, 3]\`, \`point: 1 closed\`).
- \`chart\`: столбчатая или линейная диаграмма (\`type: bar | line\`, \`data:\`).

## 5. Интерактивные блоки (выбирайте 2–4 под тему)
Все выражения вычисляются безопасным парсером без \`eval\`. Имена ползунков — одна латинская буква \`[a-zA-Z]\` (и не \`x\`, если заданы \`fns\`).

### \`reactive\` — живой текст и KaTeX с ползунками
\`\`\`reactive
{
  "title": "Знак дискриминанта",
  "sliders": [
    { "name": "b", "label": "$b$", "min": -6, "max": 6, "step": 1, "default": -4 },
    { "name": "c", "label": "$c$", "min": -5, "max": 10, "step": 1, "default": 3 }
  ],
  "template": "При $b = {{b}}$ и $c = {{c}}$ дискриминант равен $D = {{b^2 - 4*c}}$.",
  "cases": [
    { "when": "b^2 - 4*c > 0", "text": "Два различных корня.", "tone": "ok" },
    { "when": "b^2 - 4*c == 0", "text": "Один корень $x = {{-b / 2 | 2}}$.", "tone": "neutral" },
    { "when": "b^2 - 4*c < 0", "text": "Действительных корней нет.", "tone": "warn" }
  ],
  "readouts": [{ "label": "$D$", "expr": "b^2 - 4*c", "precision": 0 }],
  "goal": { "prompt": "Получите $D = 0$.", "condition": "b^2 - 4*c == 0" }
}
\`\`\`

### \`explore\` — графики функций и декларативная геометрия
Поддерживает \`fns\`, \`points\`, \`segments\` (до 24), \`vectors\` (до 16), \`circles\` (до 12), \`polygons\` (до 12), \`equalAxis: true\`, \`readouts\`, \`goal\`.
\`\`\`explore
{
  "title": "Поворот вектора на окружности",
  "x": [-4, 4],
  "y": [-4, 4],
  "equalAxis": true,
  "sliders": [
    { "name": "a", "label": "Угол $a$", "min": 0, "max": 6.2, "step": 0.1, "default": 1 },
    { "name": "r", "label": "Радиус $r$", "min": 1, "max": 3, "step": 0.5, "default": 2 }
  ],
  "circles": [{ "cx": 0, "cy": 0, "r": "r", "dashed": true, "color": "muted" }],
  "vectors": [{ "x1": 0, "y1": 0, "x2": "r*cos(a)", "y2": "r*sin(a)", "color": "accent", "label": "$\\\\vec{v}$" }],
  "polygons": [{ "vertices": [[0, 0], ["r*cos(a)", 0], ["r*cos(a)", "r*sin(a)"]], "fill": true, "color": "teal" }],
  "readouts": [{ "label": "$x$", "expr": "r*cos(a)", "precision": 2 }]
}
\`\`\`

### \`check\`, \`steps\`, \`order\`, \`match\`
- \`check\`: \`{ title?, prompt, type: "choice"|"number"|"fraction"|"expression", options?, answer, variables?, hint?, explain? }\`.
- \`steps\`: \`{ title?, prompt?, steps: [{ title?, body, check? }] }\` (пошаговый разбор с микропроверками).
- \`order\`: \`{ title?, prompt, items: ["шаг 1", "шаг 2", ...], hint?, explain? }\` (в правильном порядке, интерфейс перемешает).
- \`match\`: \`{ title?, prompt, pairs: [{ left, right }], hint?, explain? }\`.

### \`geometry-interactive\` — готовые JSXGraph-модели
\`{ "construction": "<id>", "title?": "...", "prompt?": "..." }\` (только эти 3 поля).
Доступные значения \`construction\` (${GEOMETRY_CONSTRUCTIONS.length}): ${GEOMETRY_CONSTRUCTIONS.join(', ')}.`;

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
  {
    name: 'schema-lesson',
    uri: 'anymath://schema/lesson',
    title: 'Схема и разметка урока',
    description: 'Полный справочник формата уроков для publish_note, update_note и validate_note: сворачиваемые доказательства/решения, нумерация формул, инлайн-пропуски, reactive, explore с геометрией, диаграммы и список geometry-interactive.',
    text: LESSON_SCHEMA_GUIDE,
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

    server.registerPrompt(
      'write-lesson',
      {
        title: 'Создать или обновить урок',
        description: 'Пошаговый сценарий подготовки интерактивного урока с проверкой разметки через validate_note и публикацией через publish_note.',
        argsSchema: {
          topic: z.string().min(1).describe('Тема или название урока'),
          grade: z.string().optional().describe('Класс (5–11)'),
          subject: z.string().optional().describe('Предмет (Математика, Алгебра, Геометрия, Вероятность и статистика)'),
        },
      },
      ({ topic, grade, subject }) =>
        promptResult(
          `Подготовь и опубликуй урок по теме «${topic}»${grade ? ` (${grade} класс)` : ''}${subject ? `, предмет: ${subject}` : ''}.

Порядок действий:
1. Прочитай ресурс anymath://schema/lesson, чтобы соблюсти точный синтаксис всех расширений и редакционные правила.
2. Вызови list_notes и list_textbooks, чтобы проверить существующие темы, порядок сортировки и ссылки на учебники, не создавая дублей.
3. Напиши структурированный урок с разделами ## / ###, открытыми правилами (> **Правило.**) и 2–4 подходящими инструментами:
   - сворачиваемые доказательства и решения (> [!proof]- и > [!solution]-);
   - нумерация ключевых формул ({#eq:...}) и ссылки (@eq:...);
   - инлайн-пропуски и инлайн-выбор ([[...]] и [[верный | неверный]]);
   - блок reactive для исследования параметров в тексте и формулах;
   - блок explore (графики или декларативная геометрия) либо готовый geometry-interactive, а также check / steps / order / match и SVG-диаграммы (plot, geometry, numberline, chart).
4. Проверь черновик через validate_note и исправь все ошибки (KaTeX, JSON, @eq:, восклицательные знаки, эмодзи).
5. Опубликуй урок через publish_note (или обнови существующий через update_note) и сообщи пользователю id, название и набор добавленных интерактивов.`,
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
