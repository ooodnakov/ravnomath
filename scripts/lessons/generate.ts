import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  resolveSuggestedInteractive,
  resolveTargetFilePath,
  type CurriculumLesson,
} from './curriculum.ts';
import type { InteractiveKind } from './interactive-schema.ts';
import { GEOMETRY_CONSTRUCTIONS } from '../../shared/math/geometry.ts';
import type { ChatMessage, LlmProvider } from './providers.ts';
import {
  formatRetrievedContext,
  type LessonRagStore,
  type RagMode,
  type RetrievedChunk,
} from './rag.ts';
import {
  formatValidationFeedback,
  sanitizeGeneratedMarkdown,
  validateLessonMarkdown,
  type LessonValidationResult,
} from './validate.ts';

export interface GenerateLessonOptions {
  lesson: CurriculumLesson;
  provider: LlmProvider;
  retrievedChunks: readonly RetrievedChunk[];
  model?: string;
  temperature?: number;
  maxTokens?: number;
  maxRepairPasses?: number;
  minWords?: number;
  requireExpectedVisual?: boolean;
  interactive?: boolean;
  minInteractive?: number;
}

export interface GenerateLessonResult {
  ok: boolean;
  lessonId: string;
  markdown: string;
  validation: LessonValidationResult;
  attempts: number;
  model: string;
  provider: 'openrouter' | 'local';
  promptTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  cost: number;
  latencyMs: number;
  retrievedChunksCount: number;
  error?: string;
}

export interface BatchStateEntry {
  lessonId: string;
  status: 'generated' | 'failed';
  targetPath: string;
  model: string;
  provider: string;
  attempts: number;
  wordCount: number;
  mathCount: number;
  diagramCount: number;
  interactiveCount?: number;
  cost: number;
  updatedAt: string;
  error?: string;
}

export interface BatchStateFile {
  version: 1;
  updatedAt: string;
  lessons: Record<string, BatchStateEntry>;
}

export interface RunBatchOptions {
  lessons: readonly CurriculumLesson[];
  provider: LlmProvider;
  ragStore?: LessonRagStore | null;
  ragMode?: RagMode;
  voyageApiKey?: string;
  voyageBaseUrl?: string;
  voyageEmbedModel?: string;
  voyageRerankModel?: string;
  topK?: number;
  outDir: string;
  outFile?: string;
  stateFile?: string | null;
  force?: boolean;
  dryRun?: boolean;
  concurrency?: number;
  model?: string;
  temperature?: number;
  maxTokens?: number;
  maxRepairPasses?: number;
  minWords?: number;
  interactive?: boolean;
  minInteractive?: number;
  onProgress?: (event: BatchProgressEvent) => void;
}

export interface BatchProgressEvent {
  index: number;
  total: number;
  lesson: CurriculumLesson;
  status: 'starting' | 'generated' | 'skipped' | 'failed' | 'dry_run';
  targetPath: string;
  result?: GenerateLessonResult;
  error?: string;
}

export interface BatchSummary {
  total: number;
  generated: number;
  skipped: number;
  failed: number;
  dryRun: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalReasoningTokens: number;
  totalCost: number;
  elapsedMs: number;
  results: Array<{
    lessonId: string;
    status: 'generated' | 'skipped' | 'failed' | 'dry_run';
    targetPath: string;
    attempts?: number;
    model?: string;
    wordCount?: number;
    error?: string;
  }>;
}

function buildInteractiveExample(kind: InteractiveKind): string {
  if (kind === 'check') {
    const example = {
      title: 'Проверь себя',
      prompt: 'Найди корень уравнения $2x - 5 = 7$.',
      type: 'number',
      answer: 6,
      hint: 'Перенеси $-5$ в правую часть с противоположным знаком.',
      explain: 'Получаем $2x = 12$, откуда $x = 6$.',
    };
    return [
      'Блок ```check (мини-проверка понимания; type: "choice" | "number" | "fraction" | "expression"; для "choice" обязательно options из 2–8 вариантов и answer, точно совпадающий с одним из options):',
      '```check',
      JSON.stringify(example, null, 2),
      '```',
    ].join('\n');
  }
  if (kind === 'steps') {
    const example = {
      title: 'Пошаговый разбор',
      prompt: 'Решим уравнение $3(x - 2) = 12$.',
      steps: [
        {
          title: 'Шаг 1. Раскрываем скобки',
          body: 'Умножим $3$ на каждое слагаемое в скобках: $3x - 6 = 12$.',
        },
        {
          title: 'Шаг 2. Находим неизвестное',
          body: 'Перенесём $-6$ вправо: $3x = 18$.',
          check: {
            prompt: 'Чему равно $x$?',
            type: 'number',
            answer: 6,
            hint: 'Раздели обе части уравнения на $3$.',
          },
        },
      ],
    };
    return [
      'Блок ```steps (пошаговый разбор с постепенным раскрытием, 2–12 шагов, опциональный micro-check на шаге):',
      '```steps',
      JSON.stringify(example, null, 2),
      '```',
    ].join('\n');
  }
  if (kind === 'explore') {
    const example = {
      title: 'Исследуй модель',
      prompt: 'Поменяй параметры $k$ и $b$ и проследи за положением прямой $y = kx + b$.',
      x: [-6, 6],
      y: [-6, 6],
      sliders: [
        { name: 'k', label: 'Угловой коэффициент k', min: -4, max: 4, step: 0.5, default: 1 },
        { name: 'b', label: 'Свободный член b', min: -4, max: 4, step: 0.5, default: 0 },
      ],
      fns: [{ fn: 'k*x + b', label: 'y = kx + b' }],
      points: [{ x: 0, y: 'b', label: '(0; b)' }],
      readouts: [{ label: 'Значение при x = 2', expr: '2*k + b', precision: 1 }],
      goal: {
        prompt: 'Подбери $k$ и $b$ так, чтобы прямая проходила через $(0; 2)$ с наклоном $k = -1$.',
        condition: 'k == -1 && b == 2',
        explain: 'При $k = -1$ и $b = 2$ прямая $y = -x + 2$ убывает и пересекает ось $Oy$ в точке $(0; 2)$.',
      },
    };
    return [
      'Блок ```explore (интерактивные ползунки + живой график/геометрия/значения; name ползунка — ОДНА латинская буква [a-zA-Z], НЕ "x" при наличии fns и НЕ "e"; поддерживает fns, points, readouts, а также параметрические геометрические примитивы segments [{x1,y1,x2,y2,label?,dashed?,color?}], vectors [{x1,y1,x2,y2,label?,color?}], circles [{cx,cy,r,label?,dashed?,fill?,color?}], polygons [{vertices:[[x,y],...],label?,dashed?,fill?,color?}] и equalAxis: true; в выражениях допустимы только x (для fns), имена ползунков, + - * / ^, sqrt, abs, sin, cos, tan, ln, log, pi; цель goal.condition должна быть достижима в пределах min..max):',
      '```explore',
      JSON.stringify(example, null, 2),
      '```',
    ].join('\n');
  }
  if (kind === 'reactive') {
    const example = {
      title: 'Реактивный разбор дискриминанта',
      prompt: 'Меняй коэффициенты $b$ и $c$ уравнения $x^2 + bx + c = 0$ и следи за дискриминантом.',
      sliders: [
        { name: 'b', label: 'Коэффициент b', min: -6, max: 6, step: 1, default: -4 },
        { name: 'c', label: 'Свободный член c', min: -5, max: 10, step: 1, default: 3 },
      ],
      template:
        'Для $b = {{b}}$ и $c = {{c}}$ вычисляем дискриминант: $D = ({{b}})^2 - 4 \\cdot {{c}} = {{b^2 - 4*c}}$.',
      cases: [
        {
          when: 'b^2 - 4*c > 0',
          text: 'Поскольку $D = {{b^2 - 4*c}} > 0$, уравнение имеет два различных действительных корня.',
          tone: 'ok',
        },
        {
          when: 'b^2 - 4*c == 0',
          text: 'Поскольку $D = 0$, уравнение имеет один корень $x = {{-b / 2 | 2}}$.',
          tone: 'neutral',
        },
        {
          when: 'b^2 - 4*c < 0',
          text: 'Поскольку $D = {{b^2 - 4*c}} < 0$, действительных корней нет.',
          tone: 'warn',
        },
      ],
      readouts: [{ label: 'Дискриминант D', expr: 'b^2 - 4*c', precision: 0 }],
      goal: {
        prompt: 'Подбери $b$ и $c$ так, чтобы дискриминант стал равен нулю.',
        condition: 'b^2 - 4*c == 0',
        explain: 'При $b^2 = 4c$ квадратный трёхчлен сворачивается в полный квадрат и имеет ровно один корень.',
      },
    };
    return [
      'Блок ```reactive (живой текст с ползунками и формулами; sliders 1–6 параметров с однобуквенным name; template — обязательный Markdown+KaTeX шаблон с подстановками {{expr}} или {{expr | precision}} где precision 0..6; необязательные cases [{when, text, tone?: "neutral"|"ok"|"warn"}], readouts и goal):',
      '```reactive',
      JSON.stringify(example, null, 2),
      '```',
    ].join('\n');
  }
  if (kind === 'order') {
    const example = {
      title: 'Собери алгоритм по порядку',
      prompt: 'Расположи шаги решения уравнения $ax + b = c$ ($a \\neq 0$) в правильной последовательности.',
      items: [
        'Перенести свободный член $b$ в правую часть с противоположным знаком',
        'Привести подобные слагаемые в правой части',
        'Разделить обе части уравнения на коэффициент $a$',
        'Проверить найденный корень подстановкой в исходное уравнение',
      ],
      explain: 'Сначала отделяем слагаемое с $x$, затем делим на ненулевой коэффициент и выполняем проверку.',
    };
    return [
      'Блок ```order (сортировка шагов доказательства или алгоритма; items: 3–8 уникальных строк в ПРАВИЛЬНОМ порядке — интерфейс перемешает их сам):',
      '```order',
      JSON.stringify(example, null, 2),
      '```',
    ].join('\n');
  }
  if (kind === 'geometry-interactive') {
    const example = {
      construction: 'triangle-altitudes',
      title: 'Высоты треугольника',
      prompt: 'Перемещай вершины и наблюдай за высотами',
    };
    return [
      `Блок \`\`\`geometry-interactive (обязательное поле construction: ${GEOMETRY_CONSTRUCTIONS.join(', ')}; выбирай построение по теме задания, если подходящего нет — используй другой блок; необязательные title до 120 и prompt до 500 символов — обычный текст; другие поля запрещены):`,
      '```geometry-interactive',
      JSON.stringify(example, null, 2),
      '```',
    ].join('\n');
  }
  const example = {
    title: 'Сопоставь пары',
    prompt: 'Соедини формулу функции со свойством её графика.',
    pairs: [
      { left: '$y = 2x + 1$', right: 'Возрастает и пересекает $Oy$ в $(0; 1)$' },
      { left: '$y = -3x$', right: 'Убывает и проходит через $(0; 0)$' },
      { left: '$y = 4$', right: 'Горизонтальная прямая, параллельная оси $Ox$' },
    ],
    explain: 'Знак $k$ задаёт направление прямой, а $b$ показывает точку пересечения с осью $Oy$.',
  };
  return [
    'Блок ```match (сопоставление 3–6 пар; все left уникальны и все right уникальны):',
    '```match',
    JSON.stringify(example, null, 2),
    '```',
  ].join('\n');
}

export function buildLessonSystemPrompt(
  suggestedVisual: CurriculumLesson['suggestedVisual'],
  suggestedInteractive: readonly InteractiveKind[] = [],
): string {
  const interactiveRules =
    suggestedInteractive.length > 0
      ? [
          '',
          `Интерактивные элементы в духе Brilliant.org (ОБЯЗАТЕЛЬНО включи 2–3 блока, рекомендованы: ${suggestedInteractive.join(', ')}):`,
          '- Встраивай каждый интерактивный блок органично сразу после соответствующего раздела теории (не складывай все блоки в самый конец урока).',
          '- Формат содержимого каждого интерактивного блока — строго валидный JSON-объект { ... }.',
          '- КРИТИЧЕСКОЕ ПРАВИЛО JSON + LaTeX: внутри JSON-строк ВСЕ обратные слэши LaTeX ОБЯЗАТЕЛЬНО удваивай (`"\\\\frac{1}{2}"`, `"\\\\sqrt{x}"`, `"\\\\cdot"`, `"\\\\le"`, `"\\\\ge"`, `"\\\\neq"`, `"\\\\text{ см}"`). Одинарный слэш вроде `"\\frac"` превращается в управляющий символ и ломает JSON.',
          '- Внутри всех русских текстов интерактивных блоков также запрещены `!` и эмодзи.',
          '',
          ...suggestedInteractive.map((kind) => buildInteractiveExample(kind)),
        ].join('\n')
      : '';

  const diagramRules =
    suggestedVisual === 'plot'
      ? `
Наглядная схема (рекомендовано для этой темы — добавь 1 аккуратный блок \`\`\`plot):
\`\`\`plot
title: Парабола y = x² - 2x - 3
x: -3..5
y: -5..6
fn: x^2 - 2*x - 3 "y = x² - 2x - 3"
point: (1, -4) "Вершина (1; -4)"
\`\`\`
Правила блока \`plot\`:
- В \`fn:\` допускается ТОЛЬКО переменная \`x\`, операторы \`+ - * / ^\`, скобки, \`|...|\`, константа \`pi\` и функции \`sqrt\`, \`abs\`, \`sin\`, \`cos\`, \`tan\`, \`ln\`, \`log\` (десятичный логарифм).
- НЕ используй в \`fn:\` \`e\`, \`tg\`, \`ctg\`, \`exp\`, \`lg\`, \`arcsin\` — пиши \`tan(x)\`, \`2.71828^x\` или \`2^x\`.
- Подбери диапазоны \`x:\` и \`y:\` так, чтобы кривая целиком хорошо попадала в кадр.
- В \`title:\` и подписях внутри кавычек пиши обычный текст (без \`$...$\` и без \`!\`).`
      : suggestedVisual === 'geometry'
        ? `
Наглядный чертёж (рекомендовано для этой темы — добавь 1 аккуратный блок \`\`\`geometry):
\`\`\`geometry
title: Прямоугольный треугольник ABC
point: A 40 60
point: C 40 180
point: B 200 180
polygon: A B C
segment: A C "a"
segment: C B "b"
segment: A B "c"
right-angle: A C B
angle: C B A "α"
\`\`\`
Правила блока \`geometry\`:
- Экранные координаты SVG: ось x идёт вправо, ось y идёт ВНИЗ. Используй масштаб координат примерно 40..240.
- Каждая точка, упомянутая в \`polygon\`, \`segment\`, \`dashed\`, \`right-angle\`, \`angle\`, \`circle\`, ОБЯЗАТЕЛЬНО должна быть объявлена строкой \`point: Имя x y\`.
- Для окружности пиши \`circle: O 60 "r"\` (где \`O\` объявлена через \`point:\`).
- В \`title:\` и подписях пиши обычный текст без \`$...$\` и без \`!\`.`
        : `
Для этой темы диаграммы \`plot\`/\`geometry\` не обязательны — сделай упор на ясные формулы, пошаговые примеры и компактную таблицу, если она уместна.`;

  return [
    'Ты — автор и методист учебников по школьной математике для российской образовательной платформы AnyMath («Математика»).',
    'Напиши полный, выверенный, понятный ученику конспект урока в формате Markdown + KaTeX.',
    '',
    'Жёсткие правила оформления и стиля:',
    '1. Начинай файл строго с YAML frontmatter (`--- ... ---`). Не добавляй никакого вступления до `---` и НЕ оборачивай ответ в блок ```markdown ... ```.',
    '2. Спокойный, точный, доброжелательный учебный русский язык. КАТЕГОРИЧЕСКИ запрещены восклицательные знаки (`!`) в тексте, заголовках, подписях и frontmatter (вместо `!` ставь точку). Факториал допустим только внутри формулы, например $n!$.',
    '3. КАТЕГОРИЧЕСКИ запрещены эмодзи, пиктограммы, галочки, звёздочки-эмодзи и сырые HTML-теги (`<br>`, `<div>`, `<sup>` и т. п.). Запрещены Markdown-изображения `![...](...)`.',
    '4. В теле урока используй только заголовки `##` и `###` (НЕ используй `#` первого уровня — заголовок берётся из `title` во frontmatter). Сделай 3–5 логичных разделов `##`.',
    '5. Обязательно включи оформленные выноски:',
    '   - `> **Правило.** ...` (или `> **Определение.**`, `> **Теорема.**`) — ключевые формулировки и формулы;',
    '   - `> **Пример.** ...` — минимум 2 подробно разобранных пошаговых примера;',
    '   - `> **Важно.** ...` — частые ошибки, ограничения ОДЗ или полезный приём проверки;',
    '   - Для сворачиваемых доказательств и подробных решений можно использовать callout-блоки с маркером `-` (свёрнуто по умолчанию) или `+` (открыто по умолчанию) и произвольным заголовком: `> [!proof]- Доказательство теоремы` или `> [!solution]- Подробное решение` (также поддерживаются `[!rule]`, `[!example]`, `[!important]`, `[!note]` и `> **Доказательство.**`). В заголовках после тега также запрещены `!`.',
    '6. Все математические формулы пиши строго в KaTeX через `$...$` (строчные) и `$$...$$` (выключные). НИКОГДА не используй `\\(...\\)` или `\\[...\\]`.',
    '   - Десятичную запятую в формулах оформляй как `{,}` (например, `$3{,}14$`, `$0{,}5$`).',
    '   - Для тангенса и котангенса используй `\\operatorname{tg}` и `\\operatorname{ctg}`, для умножения `\\cdot`, для единиц измерения `\\text{ см}`.',
    '   - Проверяй баланс всех `$` и фигурных скобок `{}` в каждой формуле.',
    '   - Нумерованные выключные формулы и ссылки: к важной формуле можно добавить метку `$$a^2 + b^2 = c^2$$ {#eq:pythagoras}` (или на закрывающей строке `$$ {#eq:pythagoras}`) и ссылаться на неё в тексте как `@eq:pythagoras` (отобразится как `(1)`). Каждая ссылка `@eq:...` обязана вести на существующую метку в этом же уроке.',
    '7. Для быстрых микро-проверок прямо внутри абзаца (в дополнение к блокам) можно использовать инлайн-пропуски и инлайн-выбор:',
    '   - Пропуск с вводом ответа: `[[42]]`, `[[num: -3,5]]`, `[[frac: 3/4]]`, `[[expr: 2x + 1]]`.',
    '   - Инлайн-выбор из 2–4 вариантов: `[[верный вариант | неверный 1 | неверный 2]]` (первый вариант считается верным, платформа перемешает порядок сама; внутри вариантов допускаются формулы `$...$`, но запрещены `!`).',
    '8. Никогда не переноси артефакты OCR из исходных фрагментов учебника (особенно латинские буквы внутри русских слов). Всегда проверяй арифметику в примерах.',
    '9. Объём содержательного текста: примерно 450–850 слов, без воды, с понятной структурой. Если используешь Markdown-таблицу, обязательно пиши строку-разделитель (`| :--- | :---: |`) после шапки и отделяй таблицу пустыми строками.',
    '10. НИКОГДА не копируй примеры формул, графиков или заданий из этой инструкции (они даны только для демонстрации синтаксиса) — все блоки `plot`, `geometry`, `check`, `steps`, `explore`, `reactive`, `order`, `match`, `geometry-interactive` должны строго соответствовать теме текущего урока.',
    '11. НЕ добавляй в конце текста урока раздел `## По учебникам` — ссылки на учебники уже заданы в YAML frontmatter (`textbooks:`) и отображаются платформой отдельной карточкой.',
    diagramRules,
    interactiveRules,
  ].join('\n');
}

function formatPromptYamlScalar(value: string): string {
  const clean = String(value).replace(/\r?\n/g, ' ').trim();
  if (!clean) return '""';
  if (/[:#[\]{}&*!|>'"%@`]|^\s|\s$/.test(clean)) {
    return JSON.stringify(clean);
  }
  return clean;
}

export function buildLessonUserPrompt(
  lesson: CurriculumLesson,
  retrievedChunks: readonly RetrievedChunk[],
): string {
  const textbooksYaml =
    lesson.sourceTextbooks.length > 0
      ? [
          'textbooks:',
          ...lesson.sourceTextbooks.map((tb) => `  - id: ${tb}`),
        ].join('\n')
      : '';

  const frontmatterTemplate = [
    '---',
    `id: ${lesson.id}`,
    `title: ${formatPromptYamlScalar(lesson.title)}`,
    `topic: ${formatPromptYamlScalar(lesson.topic)}`,
    `grade: ${lesson.grade}`,
    `subject: ${formatPromptYamlScalar(lesson.subject)}`,
    `order: ${lesson.order}`,
    `summary: ${formatPromptYamlScalar(lesson.summary)}`,
    ...(textbooksYaml ? [textbooksYaml] : []),
    '---',
  ].join('\n');

  const contextBlock = formatRetrievedContext(retrievedChunks);

  return [
    `Подготовь конспект урока для ${lesson.grade} класса по предмету «${lesson.subject}» (глава «${lesson.topic}»).`,
    '',
    'Точный шаблон YAML frontmatter (используй эти значения полей `id`, `title`, `topic`, `grade`, `subject`, `order`, `summary`; поле `topic` — это чистое название школьной главы без префикса вроде «7 класс · Алгебра», переноси его дословно; в `textbooks` можешь уточнить `section` и `pages`, только если они явно подтверждены фрагментами учебников ниже):',
    frontmatterTemplate,
    '',
    `Ключевые понятия темы: ${lesson.keywords.join(', ')}.`,
    '',
    'Опорные фрагменты из локальной библиотеки учебников (используй для точности определений, последовательности изложения и типовых примеров, очищая возможные опечатки OCR):',
    '',
    contextBlock,
    '',
    'Напиши готовый Markdown-файл урока, начинающийся строго с `---`.',
  ].join('\n');
}

export function buildRepairPrompt(
  lesson: CurriculumLesson,
  previousDraft: string,
  validation: LessonValidationResult,
): string {
  const feedback = formatValidationFeedback(validation);
  return [
    `В сгенерированном уроке «${lesson.title}» (${lesson.id}) автоматическая проверка нашла следующие ошибки:`,
    '',
    feedback,
    '',
    'Исправь ВСЕ перечисленные ошибки и верни ПОЛНЫЙ исправленный Markdown-файл урока от `---` до конца.',
    'Напоминание: ноль восклицательных знаков (`!`) вне факториала в формуле (и `!=` в условии `goal.condition` / `cases[].when` и тегов `[!proof]-`), ноль эмодзи, только `$...$` / `$$...$$` для KaTeX, все ссылки `@eq:...` должны вести на существующие метки `{#eq:...}`, корректный YAML frontmatter, валидный блок `plot`/`geometry` (если есть) и валидный JSON с двойным экранированием LaTeX (`\\\\frac`, `\\\\cdot`, `\\\\sqrt`, `\\\\neq`) в интерактивных блоках `check`/`steps`/`explore`/`reactive`/`order`/`match`/`geometry-interactive`. Не добавляй комментариев от себя и не оборачивай ответ в ```markdown.',
    '',
    'Текущий черновик:',
    previousDraft,
  ].join('\n');
}

export async function generateLesson(options: GenerateLessonOptions): Promise<GenerateLessonResult> {
  const { lesson, provider, retrievedChunks } = options;
  const maxRepairPasses = options.maxRepairPasses ?? 2;
  const minWords = options.minWords ?? 160;
  const temperature = options.temperature ?? 0.3;
  const interactiveEnabled = options.interactive !== false;
  const suggestedInteractive = interactiveEnabled ? resolveSuggestedInteractive(lesson) : [];
  const minInteractive = options.minInteractive ?? (interactiveEnabled ? 2 : 0);

  const systemPrompt = buildLessonSystemPrompt(lesson.suggestedVisual, suggestedInteractive);
  const initialUserPrompt = buildLessonUserPrompt(lesson, retrievedChunks);

  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;
  let totalReasoningTokens = 0;
  let totalCost = 0;
  let totalLatencyMs = 0;
  let lastModel = options.model || '';
  let lastMarkdown = '';
  let lastValidation: LessonValidationResult | null = null;
  let attempts = 0;

  let messages: ChatMessage[] = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: initialUserPrompt },
  ];

  for (let pass = 0; pass <= maxRepairPasses; pass += 1) {
    attempts = pass + 1;
    const completion = await provider.complete({
      messages,
      model: options.model,
      temperature: pass === 0 ? temperature : Math.max(0.15, temperature - 0.1),
      maxTokens: options.maxTokens,
    });

    totalPromptTokens += completion.promptTokens;
    totalCompletionTokens += completion.completionTokens;
    totalReasoningTokens += completion.reasoningTokens;
    totalCost += completion.cost;
    totalLatencyMs += completion.latencyMs;
    lastModel = completion.model;

    lastMarkdown = sanitizeGeneratedMarkdown(completion.content);
    lastValidation = validateLessonMarkdown(lastMarkdown, {
      minWords,
      minHeadings: 2,
      requireCallout: true,
      requireFrontmatter: true,
      expectedVisual: lesson.suggestedVisual,
      requireExpectedVisual: options.requireExpectedVisual,
      minInteractive,
    });

    if (lastValidation.ok) {
      return {
        ok: true,
        lessonId: lesson.id,
        markdown: lastMarkdown,
        validation: lastValidation,
        attempts,
        model: lastModel,
        provider: completion.provider,
        promptTokens: totalPromptTokens,
        completionTokens: totalCompletionTokens,
        reasoningTokens: totalReasoningTokens,
        cost: totalCost,
        latencyMs: totalLatencyMs,
        retrievedChunksCount: retrievedChunks.length,
      };
    }

    if (pass < maxRepairPasses) {
      messages = [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: buildRepairPrompt(lesson, lastMarkdown, lastValidation) },
      ];
    }
  }

  return {
    ok: false,
    lessonId: lesson.id,
    markdown: lastMarkdown,
    validation: lastValidation!,
    attempts,
    model: lastModel,
    provider: provider.name,
    promptTokens: totalPromptTokens,
    completionTokens: totalCompletionTokens,
    reasoningTokens: totalReasoningTokens,
    cost: totalCost,
    latencyMs: totalLatencyMs,
    retrievedChunksCount: retrievedChunks.length,
    error: formatValidationFeedback(lastValidation!),
  };
}

export function loadBatchState(stateFile: string): BatchStateFile {
  const resolved = path.resolve(stateFile);
  if (!existsSync(resolved)) {
    return { version: 1, updatedAt: new Date().toISOString(), lessons: {} };
  }
  try {
    const parsed = JSON.parse(readFileSync(resolved, 'utf8')) as BatchStateFile;
    if (parsed && typeof parsed === 'object' && parsed.lessons && typeof parsed.lessons === 'object') {
      return parsed;
    }
  } catch {
    // Corrupted state file: start fresh
  }
  return { version: 1, updatedAt: new Date().toISOString(), lessons: {} };
}

export function saveBatchState(stateFile: string, state: BatchStateFile): void {
  const resolved = path.resolve(stateFile);
  mkdirSync(path.dirname(resolved), { recursive: true });
  state.updatedAt = new Date().toISOString();
  writeFileSync(resolved, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

export async function runGenerationBatch(options: RunBatchOptions): Promise<BatchSummary> {
  const started = Date.now();
  const concurrency = Math.max(1, Math.min(8, Math.trunc(options.concurrency ?? 1)));
  const state = options.stateFile ? loadBatchState(options.stateFile) : null;

  const summary: BatchSummary = {
    total: options.lessons.length,
    generated: 0,
    skipped: 0,
    failed: 0,
    dryRun: 0,
    totalPromptTokens: 0,
    totalCompletionTokens: 0,
    totalReasoningTokens: 0,
    totalCost: 0,
    elapsedMs: 0,
    results: [],
  };

  if (options.outFile && options.lessons.length > 1) {
    throw new Error('Флаг --out-file можно использовать только для генерации одного урока (используйте --id или --limit 1).');
  }

  let cursor = 0;

  const processOne = async (idx: number): Promise<void> => {
    const lesson = options.lessons[idx];
    const targetPath = options.outFile
      ? path.resolve(options.outFile)
      : resolveTargetFilePath(lesson, options.outDir);

    if (!options.force && !options.outFile && existsSync(targetPath)) {
      summary.skipped += 1;
      summary.results.push({ lessonId: lesson.id, status: 'skipped', targetPath });
      options.onProgress?.({
        index: idx + 1,
        total: options.lessons.length,
        lesson,
        status: 'skipped',
        targetPath,
      });
      return;
    }

    if (options.dryRun) {
      summary.dryRun += 1;
      summary.results.push({ lessonId: lesson.id, status: 'dry_run', targetPath });
      options.onProgress?.({
        index: idx + 1,
        total: options.lessons.length,
        lesson,
        status: 'dry_run',
        targetPath,
      });
      return;
    }

    options.onProgress?.({
      index: idx + 1,
      total: options.lessons.length,
      lesson,
      status: 'starting',
      targetPath,
    });

    try {
      const retrievedChunks = options.ragStore
        ? await options.ragStore.retrieve({
            queryText: `${lesson.title}. ${lesson.summary}`,
            keywords: lesson.keywords,
            sourceTextbooks: lesson.sourceTextbooks,
            sourceDirs: lesson.sourceDirs,
            topK: options.topK ?? 8,
            mode: options.ragMode ?? 'auto',
            voyageApiKey: options.voyageApiKey,
            voyageBaseUrl: options.voyageBaseUrl,
            embedModel: options.voyageEmbedModel,
            rerankModel: options.voyageRerankModel,
          })
        : [];

      const res = await generateLesson({
        lesson,
        provider: options.provider,
        retrievedChunks,
        model: options.model,
        temperature: options.temperature,
        maxTokens: options.maxTokens,
        maxRepairPasses: options.maxRepairPasses,
        minWords: options.minWords,
        interactive: options.interactive,
        minInteractive: options.minInteractive,
      });

      summary.totalPromptTokens += res.promptTokens;
      summary.totalCompletionTokens += res.completionTokens;
      summary.totalReasoningTokens += res.reasoningTokens;
      summary.totalCost += res.cost;

      if (res.ok) {
        mkdirSync(path.dirname(targetPath), { recursive: true });
        writeFileSync(targetPath, res.markdown, 'utf8');
        summary.generated += 1;
        summary.results.push({
          lessonId: lesson.id,
          status: 'generated',
          targetPath,
          attempts: res.attempts,
          model: res.model,
          wordCount: res.validation.stats.wordCount,
        });
        if (state && options.stateFile) {
          state.lessons[lesson.id] = {
            lessonId: lesson.id,
            status: 'generated',
            targetPath,
            model: res.model,
            provider: res.provider,
            attempts: res.attempts,
            wordCount: res.validation.stats.wordCount,
            mathCount: res.validation.stats.mathCount,
            diagramCount: res.validation.stats.diagramCount,
            interactiveCount: res.validation.stats.interactiveCount,
            cost: res.cost,
            updatedAt: new Date().toISOString(),
          };
          saveBatchState(options.stateFile, state);
        }
        options.onProgress?.({
          index: idx + 1,
          total: options.lessons.length,
          lesson,
          status: 'generated',
          targetPath,
          result: res,
        });
      } else {
        summary.failed += 1;
        summary.results.push({
          lessonId: lesson.id,
          status: 'failed',
          targetPath,
          attempts: res.attempts,
          model: res.model,
          wordCount: res.validation.stats.wordCount,
          error: res.error,
        });
        if (state && options.stateFile) {
          state.lessons[lesson.id] = {
            lessonId: lesson.id,
            status: 'failed',
            targetPath,
            model: res.model,
            provider: res.provider,
            attempts: res.attempts,
            wordCount: res.validation.stats.wordCount,
            mathCount: res.validation.stats.mathCount,
            diagramCount: res.validation.stats.diagramCount,
            interactiveCount: res.validation.stats.interactiveCount,
            cost: res.cost,
            updatedAt: new Date().toISOString(),
            error: res.error,
          };
          saveBatchState(options.stateFile, state);
        }
        options.onProgress?.({
          index: idx + 1,
          total: options.lessons.length,
          lesson,
          status: 'failed',
          targetPath,
          result: res,
          error: res.error,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      summary.failed += 1;
      summary.results.push({
        lessonId: lesson.id,
        status: 'failed',
        targetPath,
        error: msg,
      });
      if (state && options.stateFile) {
        state.lessons[lesson.id] = {
          lessonId: lesson.id,
          status: 'failed',
          targetPath,
          model: options.model || '',
          provider: options.provider.name,
          attempts: 0,
          wordCount: 0,
          mathCount: 0,
          diagramCount: 0,
          cost: 0,
          updatedAt: new Date().toISOString(),
          error: msg,
        };
        saveBatchState(options.stateFile, state);
      }
      options.onProgress?.({
        index: idx + 1,
        total: options.lessons.length,
        lesson,
        status: 'failed',
        targetPath,
        error: msg,
      });
    }
  };

  const workers: Array<Promise<void>> = [];
  for (let w = 0; w < Math.min(concurrency, options.lessons.length); w += 1) {
    workers.push(
      (async () => {
        while (true) {
          const next = cursor;
          cursor += 1;
          if (next >= options.lessons.length) break;
          await processOne(next);
        }
      })(),
    );
  }
  await Promise.all(workers);

  summary.elapsedMs = Date.now() - started;
  return summary;
}
