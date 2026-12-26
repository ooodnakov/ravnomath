import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { validateNote } from '../lib.ts';
import { parseNoteMarkdown } from '../shared/math/frontmatter.ts';
import { runCli } from '../scripts/lessons/cli.ts';
import {
  DEFAULT_CURRICULUM_PATH,
  filterCurriculumLessons,
  getSubjectOrderRange,
  loadCurriculum,
  parseGradeSpec,
  summarizeCurriculum,
  validateCurriculumIntegrity,
} from '../scripts/lessons/curriculum.ts';
import {
  buildLessonSystemPrompt,
  buildLessonUserPrompt,
  generateLesson,
  loadBatchState,
  runGenerationBatch,
} from '../scripts/lessons/generate.ts';
import {
  patchNoteCurriculumFrontmatter,
  syncCurriculumMetadata,
} from '../scripts/lessons/sync-meta.ts';
import {
  INTERACTIVE_KINDS,
  validateInteractiveBlock,
} from '../scripts/lessons/interactive-schema.ts';
import {
  DEFAULT_FREE_MODELS,
  LocalOpenAiProvider,
  OpenRouterProvider,
  PaidModelBlockedError,
  verifyOpenRouterModelIsFree,
  type LlmProvider,
  type OpenRouterModelInfo,
} from '../scripts/lessons/providers.ts';
import {
  chunkMarkdownDocument,
  LessonRagStore,
  resolveVoyageBaseUrl,
  VOYAGE_FREE_TOKEN_QUOTA,
} from '../scripts/lessons/rag.ts';
import {
  sanitizeGeneratedMarkdown,
  validateLessonMarkdown,
} from '../scripts/lessons/validate.ts';

function makeValidLessonMarkdown(overrides: {
  id?: string;
  title?: string;
  bodyExtra?: string;
  grade?: string;
  summary?: string;
} = {}): string {
  const id = overrides.id ?? 'g8-alg-test-lesson';
  const title = overrides.title ?? 'Квадратичная функция и её график';
  const grade = overrides.grade ?? '8';
  const summary =
    overrides.summary ??
    'Свойства параболы, нахождение вершины, оси симметрии и точек пересечения с координатными осями.';

  return [
    '---',
    `id: ${id}`,
    `title: ${title}`,
    'topic: 8 класс · Алгебра',
    `grade: ${grade}`,
    'subject: Алгебра',
    'order: 8050',
    `summary: ${summary}`,
    'textbooks:',
    '  - id: makarychev-8',
    '    section: § 5 «Квадратичная функция»',
    '    pages: 42–48',
    '---',
    '',
    '## Определение квадратичной функции',
    '',
    'Квадратичной функцией называется функция вида $y = ax^2 + bx + c$, где $a$, $b$, $c$ — заданные действительные числа и $a \\neq 0$. Областью определения такой функции служит множество всех действительных чисел. Графиком квадратичной функции является парабола, направление ветвей которой зависит от знака старшего коэффициента $a$.',
    '',
    '> **Правило.** Координаты вершины параболы $y = ax^2 + bx + c$ вычисляются по формулам:',
    '> $$',
    '> x_0 = -\\frac{b}{2a}, \\qquad y_0 = y(x_0) = \\frac{4ac - b^2}{4a}',
    '> $$',
    '> Вертикальная прямая $x = x_0$ является осью симметрии параболы.',
    '',
    'При $a > 0$ ветви параболы направлены вверх, и в вершине достигается наименьшее значение функции. При $a < 0$ ветви направлены вниз, и функция принимает наибольшее значение при $x = x_0$. Для проверки факториала в комбинаторике допустима запись $n! = 1 \\cdot 2 \\cdots n$ внутри формулы.',
    '',
    '## Построение графика и разбор примера',
    '',
    'Чтобы уверенно построить график квадратичной функции по контрольным точкам, удобно придерживаться последовательного алгоритма. Сначала определяют направление ветвей, затем находят координаты вершины, после чего вычисляют точки пересечения с осями координат и несколько симметричных точек.',
    '',
    '> **Пример.** Построим параболу $y = x^2 - 2x - 3$. Коэффициенты равны $a = 1$, $b = -2$, $c = -3$.',
    '> Найдём вершину: $x_0 = -\\frac{-2}{2 \\cdot 1} = 1$, $y_0 = 1^2 - 2 \\cdot 1 - 3 = -4$.',
    '> Пересечение с осью $Oy$: точка $(0; -3)$. Корни уравнения $x^2 - 2x - 3 = 0$ равны $x_1 = -1$ и $x_2 = 3$.',
    '',
    '```plot',
    'title: Парабола y = x² - 2x - 3',
    'x: -3..5',
    'y: -5..6',
    'fn: x^2 - 2*x - 3 "y = x² - 2x - 3"',
    'point: (1, -4) "Вершина (1; -4)"',
    '```',
    '',
    '```geometry',
    'title: Прямоугольный треугольник ABC',
    'point: A 40 60',
    'point: C 40 180',
    'point: B 200 180',
    'polygon: A B C',
    'segment: A C "3"',
    'segment: C B "4"',
    'segment: A B "5"',
    'right-angle: A C B',
    '```',
    '',
    '> **Важно.** Если дискриминант $D = b^2 - 4ac$ отрицателен, парабола не пересекает ось $Ox$, но по-прежнему пересекает ось $Oy$ в точке $(0; c)$.',
    ...(overrides.bodyExtra ? ['', overrides.bodyExtra] : []),
    '',
  ].join('\n');
}

const V1_PRESERVED_LESSON_IDS = [
  'g5-naturalnye-chisla-i-shkala',
  'g5-slozhenie-i-vychitanie-naturalnyh',
  'g5-umnozhenie-i-delenie-naturalnyh',
  'g5-stepen-chisla-i-vyrazheniya',
  'g5-delimost-i-prostye-chisla',
  'g5-naglyadnaya-geometriya-otrezki-ugly',
  'g5-ploshchad-pryamougolnika-i-kvadrata',
  'g5-parallelepiped-i-obem',
  'g5-obyknovennye-drobi-osnovy',
  'g5-desyatichnye-drobi-i-deistviya',
  'g5-srednee-arifmeticheskoe-i-procenty',
  'g5-tekstovye-zadachi-dvizhenie-i-stoimost',
  'g5-tablicy-diagrammy-i-kombinatorika',
  'g6-nod-i-nok',
  'g6-osnovnoe-svoistvo-drobi-i-sravnenie',
  'g6-slozhenie-i-vychitanie-drobei',
  'g6-umnozhenie-i-delenie-drobei',
  'g6-zadachi-na-drobi-i-procenty',
  'g6-otnosheniya-masshtab-i-proporcionalnost',
  'g6-proporcii-i-lineinye-uravneniya',
  'g6-okruzhnost-krug-i-simmetriya',
  'g6-polozhitelnye-i-otricatelnye-chisla',
  'g6-slozhenie-i-vychitanie-racionalnyh',
  'g6-umnozhenie-i-delenie-racionalnyh',
  'g6-raskrytie-skobok-i-podobnye',
  'g6-koordinatnaya-ploskost-i-pryamye',
  'g7-alg-vyrazheniya-i-tozhdestva',
  'g7-alg-lineinye-uravneniya',
  'g7-alg-tekstovye-zadachi-uravneniya',
  'g7-alg-funkciya-i-lineinaya-funkciya',
  'g7-alg-stepen-i-odnochleny',
  'g7-alg-mnogochleny-i-deistviya',
  'g7-alg-formuly-sokrashchennogo-umnozheniya',
  'g7-alg-sistemy-lineinyh-uravnenii',
  'g7-geom-nachalnye-svedeniya-ugly',
  'g7-geom-priznaki-ravenstva-treugolnikov',
  'g7-geom-ravnobedrennyi-treugolnik',
  'g7-geom-parallelnye-pryamye',
  'g7-geom-summa-uglov-i-neravenstvo-treugolnika',
  'g7-geom-pryamougolnyi-treugolnik',
  'g7-geom-okruzhnost-i-postroeniya',
  'g7-vis-tablicy-diagrammy-grafiki',
  'g7-vis-opisatelnaya-statistika',
  'g7-vis-sluchainyi-opyt-i-chastota',
  'g7-vis-grafy-osnovy',
  'g8-alg-racionalnye-drobi-slozhenie',
  'g8-alg-racionalnye-drobi-umnozhenie',
  'g8-alg-obratnaya-proporcionalnost-i-funkcii',
  'g8-alg-kvadratnye-korni',
  'g8-alg-kvadratnye-uravneniya-i-vieta',
  'g8-alg-drobno-racionalnye-uravneniya',
  'g8-alg-lineinye-neravenstva-i-sistemy',
  'g8-alg-stepen-s-celym-pokazatelem',
  'g8-alg-uravneniya-i-neravenstva-s-modulem',
  'g8-geom-mnogougolniki-i-parallelogramm',
  'g8-geom-pryamougolnik-romb-kvadrat',
  'g8-geom-trapeciya-fales-srednyaya-liniya',
  'g8-geom-ploshchadi-mnogougolnikov',
  'g8-geom-teorema-pifagora-i-trigonometriya',
  'g8-geom-podobie-treugolnikov',
  'g8-geom-centralnye-i-vpisannye-ugly',
  'g8-geom-vpisannye-i-opisannye-chetyrehugolniki',
  'g8-vis-mnozhestva-i-diagrammy-eilera',
  'g8-vis-dispersiya-i-standartnoe-otklonenie',
  'g8-vis-klassicheskaya-veroyatnost-i-derevo',
  'g8-vis-slozhenie-i-umnozhenie-veroyatnostei',
  'g9-alg-svoistva-funkcii',
  'g9-alg-kvadratichnaya-funkciya',
  'g9-alg-kvadratnye-neravenstva-i-intervaly',
  'g9-alg-uravneniya-vysshih-stepenei',
  'g9-alg-nelineinye-sistemy-uravnenii',
  'g9-alg-stepennaya-funkciya-i-koren-n',
  'g9-alg-posledovatelnosti-i-arifmeticheskaya-progressiya',
  'g9-alg-geometricheskaya-progressiya',
  'g9-alg-deistvitelnye-chisla-i-priblizheniya',
  'g9-geom-vektory-na-ploskosti',
  'g9-geom-metod-koordinat-pryamaya-okruzhnost',
  'g9-geom-trigonometriya-0-180',
  'g9-geom-teoremy-sinusov-i-kosinusov',
  'g9-geom-skalyarnoe-proizvedenie-vektorov',
  'g9-geom-pravilnye-mnogougolniki-i-krug',
  'g9-geom-metrika-okruzhnosti-i-dvizheniya',
  'g9-vis-kombinatorika-perestanovki-sochetaniya',
  'g9-vis-geometricheskaya-veroyatnost',
  'g9-vis-ispytaniya-bernulli',
  'g9-vis-sluchainaya-velichina-i-zbch',
  'g10-alg-korni-i-stepen-s-racionalnym-pokazatelem',
  'g10-alg-stepennaya-i-obratnaya-funkcii',
  'g10-alg-irracionalnye-uravneniya-i-neravenstva',
  'g10-alg-pokazatelnaya-funkciya-i-uravneniya',
  'g10-alg-pokazatelnye-neravenstva-i-sistemy',
  'g10-alg-logarifm-i-svoistva',
  'g10-alg-logarifmicheskaya-funkciya-i-uravneniya',
  'g10-alg-logarifmicheskie-neravenstva',
  'g10-alg-trigonometricheskaya-okruzhnost',
  'g10-alg-formuly-trigonometrii',
  'g10-alg-trigonometricheskie-funkcii-i-arkfunkcii',
  'g10-alg-trigonometricheskie-uravneniya-i-neravenstva',
  'g10-geom-aksiomy-stereometrii',
  'g10-geom-parallelnost-v-prostranstve',
  'g10-geom-tetraedr-parallelepiped-secheniya',
  'g10-geom-perpendikulyarnost-v-prostranstve',
  'g10-geom-dvugrannyi-ugol-i-rasstoyaniya',
  'g10-geom-prizma-piramida-mnogogranniki',
  'g10-vis-kombinatorika-i-binom-nyutona',
  'g10-vis-uslovnaya-veroyatnost-i-baies',
  'g11-alg-predel-i-nepreryvnost',
  'g11-alg-proizvodnaya-i-pravila-differencirovaniya',
  'g11-alg-geometricheskii-i-fizicheskii-smysl',
  'g11-alg-issledovanie-funkcii-i-ekstremumy',
  'g11-alg-naibolshee-i-naimenshee-znacheniya',
  'g11-alg-pervoobraznaya-i-neopredelennyi-integral',
  'g11-alg-opredelennyi-integral-i-ploshchadi',
  'g11-alg-mnogochleny-bezu-i-kompleksnye-chisla',
  'g11-geom-vektory-v-prostranstve',
  'g11-geom-metod-koordinat-v-prostranstve',
  'g11-geom-cilindr-i-konus',
  'g11-geom-sfera-i-shar',
  'g11-geom-obemy-tel',
  'g11-vis-raspredeleniya-veroyatnostei',
  'g11-vis-vyborochnye-issledovaniya-i-regressiya',
  'g11-ege-tekstovye-i-prikladnye-zadachi',
  'g11-ege-ekonomicheskie-zadachi',
  'g11-ege-neravenstva-i-racionalizaciya',
  'g11-ege-planimetriya-chast-2',
  'g11-ege-zadachi-s-parametrom',
  'g11-ege-teoriya-chisel-zadacha-19',
] as const;

test('curriculum-5-11.json passes full v2 integrity, preservation, chapter ordering, lib.ts schema, and filtering checks', () => {
  const manifest = loadCurriculum(DEFAULT_CURRICULUM_PATH);
  assert.ok(manifest.schemaVersion >= 2, 'Expected v2 curriculum manifest');

  const errors = validateCurriculumIntegrity(manifest);
  assert.deepEqual(errors, [], `Curriculum integrity errors: ${errors.join('; ')}`);

  assert.ok(
    manifest.lessons.length >= 300 && manifest.lessons.length <= 400,
    `Expected ~300–400 v2 lessons, got ${manifest.lessons.length}`,
  );

  // Every grade 5..11 must be covered
  const grades = new Set(manifest.lessons.map((l) => l.grade));
  for (let g = 5; g <= 11; g += 1) {
    assert.ok(grades.has(g), `Grade ${g} missing from curriculum`);
  }

  // Dedicated exam prep tracks: ОГЭ in 9th grade, expanded ЕГЭ in 11th grade
  const ogeLessons = manifest.lessons.filter((l) => l.grade === 9 && l.subject === 'Подготовка к ОГЭ');
  const egeLessons = manifest.lessons.filter((l) => l.grade === 11 && l.subject === 'Подготовка к ЕГЭ');
  assert.ok(ogeLessons.length >= 6, `Expected >=6 OGE lessons in grade 9, got ${ogeLessons.length}`);
  assert.ok(egeLessons.length >= 10, `Expected >=10 EGE lessons in grade 11, got ${egeLessons.length}`);

  // All 127 v1 lesson IDs must be preserved
  const lessonIds = new Set(manifest.lessons.map((l) => l.id));
  assert.equal(V1_PRESERVED_LESSON_IDS.length, 127);
  for (const id of V1_PRESERVED_LESSON_IDS) {
    assert.ok(lessonIds.has(id), `Preserved v1 lesson ID missing: ${id}`);
  }

  // Strict uniqueness of id, targetPath, order; clean chapter topic without grade prefix; valid subject order range
  const seenIds = new Set<string>();
  const seenPaths = new Set<string>();
  const seenOrders = new Set<number>();
  const manifestTextbooks = new Set(manifest.textbooks.map((t) => t.id));
  const localTextbooksPath = path.resolve('content', 'textbooks.json');
  const diskTextbooks = existsSync(localTextbooksPath)
    ? new Set((JSON.parse(readFileSync(localTextbooksPath, 'utf8')) as Array<{ id: string }>).map((t) => t.id))
    : null;

  for (const lesson of manifest.lessons) {
    assert.ok(!seenIds.has(lesson.id), `Duplicate id: ${lesson.id}`);
    seenIds.add(lesson.id);
    assert.ok(!seenPaths.has(lesson.targetPath), `Duplicate targetPath: ${lesson.targetPath}`);
    seenPaths.add(lesson.targetPath);
    assert.ok(!seenOrders.has(lesson.order), `Duplicate order: ${lesson.order}`);
    seenOrders.add(lesson.order);

    assert.ok(!/^\d+\s+класс\s*·/i.test(lesson.topic), `Legacy topic prefix in ${lesson.id}: ${lesson.topic}`);
    assert.ok(lesson.topic.length > 0 && lesson.topic.length <= 60, `Invalid topic length in ${lesson.id}`);

    const range = getSubjectOrderRange(lesson.grade, lesson.subject);
    assert.ok(range !== null, `Unrecognized grade/subject range for ${lesson.id}: ${lesson.subject}`);
    assert.ok(
      lesson.order >= range[0] && lesson.order <= range[1],
      `${lesson.id}: order ${lesson.order} outside [${range[0]}, ${range[1]}]`,
    );

    for (const tb of lesson.sourceTextbooks) {
      assert.ok(manifestTextbooks.has(tb), `${lesson.id}: unknown textbook ${tb}`);
      if (diskTextbooks) {
        assert.ok(diskTextbooks.has(tb), `${lesson.id}: textbook ${tb} missing from content/textbooks.json`);
      }
    }

    // Every lesson metadata must satisfy lib.ts validateNote
    const err = validateNote({
      title: lesson.title,
      topic: lesson.topic,
      summary: lesson.summary,
      order: lesson.order,
      grade: lesson.grade,
      subject: lesson.subject,
      content: 'Тестовое содержимое урока.',
      textbooks: lesson.sourceTextbooks.map((textbookId) => ({ textbookId })),
    });
    assert.equal(err, null, `validateNote failed for ${lesson.id}: ${err}`);
  }

  // Zero interleaved chapters within any (grade, subject)
  const byGradeSubject = new Map<string, typeof manifest.lessons>();
  for (const lesson of manifest.lessons) {
    const key = `${lesson.grade}::${lesson.subject}`;
    const list = byGradeSubject.get(key) ?? [];
    list.push(lesson);
    byGradeSubject.set(key, list);
  }
  for (const [key, list] of byGradeSubject.entries()) {
    const sorted = [...list].sort((a, b) => a.order - b.order);
    const closed = new Set<string>();
    let active = '';
    for (const lesson of sorted) {
      if (lesson.topic !== active) {
        assert.ok(!closed.has(lesson.topic), `Interleaved chapter "${lesson.topic}" in ${key}`);
        if (active) closed.add(active);
        active = lesson.topic;
      }
    }
  }

  // validateCurriculumIntegrity rejects interleaved chapters and out-of-range orders
  const brokenManifest = structuredClone(manifest);
  const g7AlgPair = brokenManifest.lessons.filter((l) => l.grade === 7 && l.subject === 'Алгебра');
  const firstTopic = g7AlgPair[0].topic;
  const lastInG7Alg = g7AlgPair[g7AlgPair.length - 1];
  assert.notEqual(lastInG7Alg.topic, firstTopic);
  lastInG7Alg.topic = firstTopic;
  const brokenErrors = validateCurriculumIntegrity(brokenManifest);
  assert.ok(
    brokenErrors.some((e) => e.includes('перемежается')),
    `Expected interleaved-chapter error, got: ${brokenErrors.join('; ')}`,
  );

  // Generation prompt uses clean chapter topic (no "7 класс · " prefix)
  const samplePromptLesson = ogeLessons[0];
  const userPrompt = buildLessonUserPrompt(samplePromptLesson, []);
  assert.ok(
    userPrompt.includes(`topic: ${samplePromptLesson.topic}`) ||
      userPrompt.includes(`topic: ${JSON.stringify(samplePromptLesson.topic)}`),
    `Expected clean chapter topic in user prompt for ${samplePromptLesson.id}`,
  );
  assert.ok(!userPrompt.includes(`topic: ${samplePromptLesson.grade} класс ·`));
  assert.ok(!userPrompt.includes(`topic: "${samplePromptLesson.grade} класс ·`));

  // Grade spec parsing
  assert.deepEqual(parseGradeSpec('7'), [7]);
  assert.deepEqual(parseGradeSpec('5,7-9'), [5, 7, 8, 9]);
  assert.throws(() => parseGradeSpec('4'));
  assert.throws(() => parseGradeSpec('12'));

  // Filtering checks
  const grade7Alg = filterCurriculumLessons(manifest.lessons, {
    grades: [7],
    subject: 'алгебра',
  });
  assert.ok(grade7Alg.length >= 14);
  assert.ok(grade7Alg.every((l) => l.grade === 7 && l.subject.toLowerCase().includes('алгебра')));

  const missingOnly = filterCurriculumLessons(manifest.lessons, { missingOnly: true });
  const summary = summarizeCurriculum(manifest.lessons);
  assert.equal(summary.existingCovered, 18);
  assert.equal(missingOnly.length, manifest.lessons.length - 18);

  // Also skips files already generated on disk in outDir
  const tmpOut = mkdtempSync(path.join(tmpdir(), 'anymath-curr-filter-'));
  try {
    const sample = missingOnly[0];
    const targetAbs = path.join(tmpOut, ...sample.targetPath.split('/'));
    mkdirSync(path.dirname(targetAbs), { recursive: true });
    writeFileSync(targetAbs, 'already generated', 'utf8');
    const afterDisk = filterCurriculumLessons(manifest.lessons, { missingOnly: true }, { outDir: tmpOut });
    assert.equal(afterDisk.length, missingOnly.length - 1);
    assert.ok(!afterDisk.some((l) => l.id === sample.id));
  } finally {
    rmSync(tmpOut, { recursive: true, force: true });
  }
});

test('OpenRouter zero-cost guard blocks paid, dynamic, audio, and unknown models before sending chat requests', async () => {
  const catalogList: OpenRouterModelInfo[] = [
    {
      id: DEFAULT_FREE_MODELS[0],
      pricing: { prompt: '0', completion: '0', request: '0', image: '0' },
      architecture: { output_modalities: ['text'] },
    },
    {
      id: DEFAULT_FREE_MODELS[1],
      pricing: { prompt: '0', completion: '0' },
      architecture: { output_modalities: ['text'] },
    },
    {
      id: 'nvidia/nemotron-3-ultra-550b-a55b',
      pricing: { prompt: '0.00000025', completion: '0.000002' },
      architecture: { output_modalities: ['text'] },
    },
    {
      id: 'nvidia/switchyard',
      pricing: { prompt: '-1', completion: '-1' },
      architecture: { output_modalities: ['text'] },
    },
    {
      id: 'google/lyria-3-pro-preview',
      pricing: { prompt: '0', completion: '0' },
      architecture: { output_modalities: ['audio'] },
    },
    {
      id: 'fake/audio-trick:free',
      pricing: { prompt: '0', completion: '0' },
      architecture: { output_modalities: ['text', 'audio'] },
    },
    {
      id: 'fake/nonzero-request:free',
      pricing: { prompt: '0', completion: '0', request: '0.01' },
      architecture: { output_modalities: ['text'] },
    },
    {
      id: 'fake/dynamic-free:free',
      pricing: { prompt: '-1', completion: '0' },
      architecture: { output_modalities: ['text'] },
    },
  ];
  const catalogMap = new Map(catalogList.map((m) => [m.id, m]));

  // Unit checks on verifyOpenRouterModelIsFree
  assert.equal(verifyOpenRouterModelIsFree(DEFAULT_FREE_MODELS[0], catalogMap).ok, true);
  assert.equal(verifyOpenRouterModelIsFree('nvidia/nemotron-3-ultra-550b-a55b', catalogMap).ok, false);
  assert.equal(verifyOpenRouterModelIsFree('nvidia/switchyard', catalogMap).ok, false);
  assert.equal(verifyOpenRouterModelIsFree('google/lyria-3-pro-preview', catalogMap).ok, false);
  assert.equal(verifyOpenRouterModelIsFree('fake/audio-trick:free', catalogMap).ok, false);
  assert.equal(verifyOpenRouterModelIsFree('fake/nonzero-request:free', catalogMap).ok, false);
  assert.equal(verifyOpenRouterModelIsFree('fake/dynamic-free:free', catalogMap).ok, false);
  assert.equal(verifyOpenRouterModelIsFree('nonexistent/model:free', catalogMap).ok, false);

  let chatCalls = 0;
  let capturedBody: Record<string, unknown> | null = null;
  const mockFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (url.endsWith('/models')) {
      return new Response(JSON.stringify({ data: catalogList }), { status: 200 });
    }
    if (url.endsWith('/chat/completions')) {
      chatCalls += 1;
      capturedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      const model = String(capturedBody.model || '');
      if (model === DEFAULT_FREE_MODELS[0]) {
        return new Response('rate limited', { status: 429, headers: { 'retry-after': '0' } });
      }
      return new Response(
        JSON.stringify({
          model,
          choices: [{ finish_reason: 'stop', message: { content: 'Готовый ответ' } }],
          usage: {
            prompt_tokens: 120,
            completion_tokens: 240,
            cost: 0,
            completion_tokens_details: { reasoning_tokens: 40 },
          },
        }),
        { status: 200 },
      );
    }
    return new Response('not found', { status: 404 });
  };

  // Explicit paid model MUST throw BEFORE any /chat/completions request
  const strictProvider = new OpenRouterProvider({
    apiKey: 'test-key-never-logged',
    cachePath: null,
    fetchImpl: mockFetch,
    maxRetries: 1,
    baseDelayMs: 5,
  });

  await assert.rejects(
    () =>
      strictProvider.complete({
        model: 'nvidia/nemotron-3-ultra-550b-a55b',
        messages: [{ role: 'user', content: 'Тест' }],
      }),
    PaidModelBlockedError,
  );
  assert.equal(chatCalls, 0, 'Paid model must be blocked before calling /chat/completions');

  // Default free chain: primary 429s -> falls back to verified secondary `:free` model, sends usage.include=true
  const fallbackRes = await strictProvider.complete({
    messages: [{ role: 'user', content: 'Тест' }],
  });
  assert.equal(fallbackRes.model, DEFAULT_FREE_MODELS[1]);
  assert.equal(fallbackRes.cost, 0);
  assert.equal(fallbackRes.reasoningTokens, 40);
  assert.deepEqual((capturedBody as Record<string, unknown> | null)?.usage, { include: true });

  // Nonzero reported usage.cost on response aborts immediately when allowPaid=false
  const billedProvider = new OpenRouterProvider({
    apiKey: 'test-key',
    cachePath: null,
    maxRetries: 0,
    fetchImpl: async (input) => {
      const url = String(input);
      if (url.endsWith('/models')) {
        return new Response(JSON.stringify({ data: catalogList }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          model: DEFAULT_FREE_MODELS[0],
          choices: [{ finish_reason: 'stop', message: { content: 'Ответ' } }],
          usage: { prompt_tokens: 10, completion_tokens: 10, cost: 0.002 },
        }),
        { status: 200 },
      );
    },
  });
  await assert.rejects(
    () => billedProvider.complete({ messages: [{ role: 'user', content: 'Тест' }] }),
    PaidModelBlockedError,
  );

  // Explicit allowPaid: true permits paid model
  let paidCallReached = false;
  const paidAllowedProvider = new OpenRouterProvider({
    apiKey: 'test-key',
    allowPaid: true,
    cachePath: null,
    fetchImpl: async () => {
      paidCallReached = true;
      return new Response(
        JSON.stringify({
          model: 'nvidia/nemotron-3-ultra-550b-a55b',
          choices: [{ finish_reason: 'stop', message: { content: 'Платный ответ' } }],
          usage: { prompt_tokens: 10, completion_tokens: 10, cost: 0.001 },
        }),
        { status: 200 },
      );
    },
  });
  const paidRes = await paidAllowedProvider.complete({
    model: 'nvidia/nemotron-3-ultra-550b-a55b',
    messages: [{ role: 'user', content: 'Тест' }],
  });
  assert.equal(paidCallReached, true);
  assert.equal(paidRes.content, 'Платный ответ');

  // Privacy 404 returns actionable privacy URL message
  const privacyProvider = new OpenRouterProvider({
    apiKey: 'test-key',
    cachePath: null,
    maxRetries: 0,
    fetchImpl: async (input) => {
      if (String(input).endsWith('/models')) {
        return new Response(JSON.stringify({ data: catalogList }), { status: 200 });
      }
      return new Response('No endpoints found matching your data policy', { status: 404 });
    },
  });
  await assert.rejects(
    () => privacyProvider.complete({ messages: [{ role: 'user', content: 'Тест' }] }),
    /openrouter\.ai\/settings\/privacy/,
  );

  // Local OpenAI-compatible provider works cleanly offline and does NOT retry non-retryable 4xx errors
  const localProvider = new LocalOpenAiProvider({
    baseUrl: 'http://127.0.0.1:8080/v1',
    model: 'qwen4-local',
    maxRetries: 2,
    baseDelayMs: 5,
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          model: 'qwen4-local',
          choices: [{ finish_reason: 'stop', message: { content: 'Офлайн-ответ' } }],
          usage: { prompt_tokens: 50, completion_tokens: 90 },
        }),
        { status: 200 },
      ),
  });
  const localRes = await localProvider.complete({ messages: [{ role: 'user', content: 'Тест' }] });
  assert.equal(localRes.provider, 'local');
  assert.equal(localRes.cost, 0);
  assert.equal(localRes.content, 'Офлайн-ответ');

  let local400Calls = 0;
  const local400Provider = new LocalOpenAiProvider({
    baseUrl: 'http://127.0.0.1:8080/v1',
    model: 'qwen4-local',
    maxRetries: 3,
    baseDelayMs: 5,
    fetchImpl: async () => {
      local400Calls += 1;
      return new Response('bad request', { status: 400 });
    },
  });
  await assert.rejects(
    () => local400Provider.complete({ messages: [{ role: 'user', content: 'Тест' }] }),
    /HTTP 400/,
  );
  assert.equal(local400Calls, 1, 'LocalOpenAiProvider must not retry non-retryable 4xx errors');

  let local503Calls = 0;
  const local503Provider = new LocalOpenAiProvider({
    baseUrl: 'http://127.0.0.1:8080/v1',
    model: 'qwen4-local',
    maxRetries: 2,
    baseDelayMs: 5,
    fetchImpl: async () => {
      local503Calls += 1;
      if (local503Calls === 1) return new Response('overloaded', { status: 503 });
      return new Response(
        JSON.stringify({
          model: 'qwen4-local',
          choices: [{ finish_reason: 'stop', message: { content: 'Успех после 503' } }],
        }),
        { status: 200 },
      );
    },
  });
  const retryRes = await local503Provider.complete({ messages: [{ role: 'user', content: 'Тест' }] });
  assert.equal(local503Calls, 2);
  assert.equal(retryRes.content, 'Успех после 503');
});

test('SQLite FTS5 BM25 RAG indexes library incrementally, boosts textbook/dir matches, and degrades cleanly without VOYAGE_API_KEY', async () => {
  const libDir = mkdtempSync(path.join(tmpdir(), 'anymath-rag-lib-'));
  const store = new LessonRagStore(':memory:');
  try {
    mkdirSync(path.join(libDir, '01-uchebniki'), { recursive: true });
    mkdirSync(path.join(libDir, '07-geometriya', '100urokov'), { recursive: true });
    mkdirSync(path.join(libDir, '09-podgotovka-k-ege'), { recursive: true });

    writeFileSync(
      path.join(libDir, '01-uchebniki', 'makarychev-7-gpu-ocr.md'),
      [
        '# makarychev-7',
        '',
        '## Страница 1',
        'ISBN 978-5-09-102535-4 УДК 373 ББК 22.1 Все права защищены',
        '',
        '## Страница 94',
        'Определение. Степенью числа a с натуральным показателем n, большим 1, называется произведение n множителей, каждый из которых равен a. При умножении степеней с одинаковыми основаниями показатели складываются, а основание остаётся прежним.',
        '',
        '## Страница 96',
        'Правило возведения степени в степень и произведения в степень. При возведении степени в степень показатели перемножаются: $(a^m)^n = a^{mn}$.',
      ].join('\n'),
      'utf8',
    );

    writeFileSync(
      path.join(libDir, '07-geometriya', '100urokov', '05-ugol.md'),
      [
        '# Смежные и вертикальные углы',
        '',
        'Теорема. Сумма смежных углов равна 180 градусов. Вертикальные углы всегда равны между собой. Если два угла имеют общую сторону, а две другие стороны являются дополнительными лучами, такие углы называют смежными.',
      ].join('\n'),
      'utf8',
    );

    writeFileSync(
      path.join(libDir, '09-podgotovka-k-ege', 'sdamgia-stepeni.md'),
      [
        '# Тренировка по степеням',
        '',
        '### Задача 1',
        'Вычислите значение выражения со степенью натурального показателя и упростите произведение множителей с одинаковыми основаниями.',
      ].join('\n'),
      'utf8',
    );

    // Check de-hyphenation in chunker
    const chunks = chunkMarkdownDocument('## Раздел\n\nНатураль-\nными числами называют числа для счёта предметов и решения базовых арифметических примеров в пятом классе.');
    assert.equal(chunks.length, 1);
    assert.ok(chunks[0].content.includes('Натуральными'));

    // First index
    const first = store.indexLibrary({ libraryDir: libDir });
    assert.equal(first.filesScanned, 3);
    assert.equal(first.filesIndexed, 3);
    assert.equal(first.filesSkippedUnchanged, 0);
    assert.ok(first.totalChunks >= 4);

    // Re-index without edits skips all files
    const second = store.indexLibrary({ libraryDir: libDir });
    assert.equal(second.filesIndexed, 0);
    assert.equal(second.filesSkippedUnchanged, 3);

    // Auto mode without VOYAGE_API_KEY gracefully uses BM25 and boosts preferred textbook
    const results = await store.retrieve({
      queryText: 'Степень с натуральным показателем и умножение степеней',
      keywords: ['степень', 'показатель', 'основание'],
      sourceTextbooks: ['makarychev-7'],
      sourceDirs: ['09-podgotovka-k-ege'],
      mode: 'auto',
      topK: 4,
    });
    assert.ok(results.length >= 2);
    assert.equal(results[0].retrievalSource, 'bm25');
    assert.equal(results[0].sourceSlug, 'makarychev-7');
    assert.equal(results[0].pageNum, 94);

    // Nested sourceDir boosting (07-geometriya/100urokov)
    const geomRes = await store.retrieve({
      queryText: 'Смежные и вертикальные углы',
      keywords: ['смежные углы', 'вертикальные углы'],
      sourceDirs: ['07-geometriya/100urokov'],
      mode: 'bm25',
      topK: 3,
    });
    assert.ok(geomRes.length >= 1);
    assert.equal(geomRes[0].relPath, '07-geometriya/100urokov/05-ugol.md');

    // Prune deleted file
    unlinkSync(path.join(libDir, '09-podgotovka-k-ege', 'sdamgia-stepeni.md'));
    const third = store.indexLibrary({ libraryDir: libDir });
    assert.equal(third.filesPruned, 1);
  } finally {
    store.close();
    rmSync(libDir, { recursive: true, force: true });
  }
});

test('Voyage AI embed/rerank permanently caches embeddings by content_hash, selects host by key prefix, and tracks 200M quota', async () => {
  assert.equal(resolveVoyageBaseUrl('pa-test-token'), 'https://api.voyageai.com/v1');
  assert.equal(resolveVoyageBaseUrl('al-atlas-token'), 'https://ai.mongodb.com/v1');
  assert.equal(resolveVoyageBaseUrl('pa-test', 'https://custom.voyage.local/v1/'), 'https://custom.voyage.local/v1');

  const libDir = mkdtempSync(path.join(tmpdir(), 'anymath-voyage-lib-'));
  const store = new LessonRagStore(':memory:');
  try {
    mkdirSync(path.join(libDir, '01-uchebniki'), { recursive: true });
    writeFileSync(
      path.join(libDir, '01-uchebniki', 'alimov-10-11.md'),
      [
        '## Страница 120',
        'Логарифмом положительного числа b по основанию a называется показатель степени, в которую надо возвести основание a, чтобы получить число b.',
        '',
        '## Страница 124',
        'Основное логарифмическое тождество и свойства логарифмов произведения, частного и степени применяются для преобразования логарифмических выражений.',
      ].join('\n'),
      'utf8',
    );
    store.indexLibrary({ libraryDir: libDir });

    let embedApiCalls = 0;
    let embeddedInputCount = 0;
    let rerankApiCalls = 0;
    const requestedUrls: string[] = [];

    const mockFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      requestedUrls.push(url);
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;

      if (url.endsWith('/embeddings')) {
        embedApiCalls += 1;
        const inputs = body.input as string[];
        embeddedInputCount += inputs.length;
        return new Response(
          JSON.stringify({
            object: 'list',
            model: body.model,
            data: inputs.map((txt, index) => ({
              object: 'embedding',
              index,
              // Deterministic 4D unit-ish vector favoring "тождество"
              embedding: txt.includes('тождество') ? [0.9, 0.4, 0.1, 0.0] : [0.7, 0.2, 0.6, 0.1],
            })),
            usage: { total_tokens: inputs.length * 100 },
          }),
          { status: 200 },
        );
      }

      if (url.endsWith('/rerank')) {
        rerankApiCalls += 1;
        const docs = body.documents as string[];
        // Reverse order to prove reranker score governs final order
        const ranked = docs.map((_doc, index) => ({
          index,
          relevance_score: index === docs.length - 1 ? 0.98 : 0.65 - index * 0.05,
        }));
        ranked.sort((a, b) => b.relevance_score - a.relevance_score);
        return new Response(
          JSON.stringify({
            object: 'list',
            model: body.model,
            data: ranked.slice(0, Number(body.top_k || docs.length)),
            usage: { total_tokens: 450 },
          }),
          { status: 200 },
        );
      }

      return new Response('not found', { status: 404 });
    };

    // First hybrid retrieval embeds query + uncached docs and calls rerank
    const first = await store.retrieve({
      queryText: 'Логарифмы и основное логарифмическое тождество',
      keywords: ['логарифм', 'тождество'],
      sourceTextbooks: ['alimov-10-11'],
      mode: 'hybrid',
      topK: 2,
      voyageApiKey: 'al-mock-atlas-key',
      embedDimension: 4,
      fetchImpl: mockFetch,
    });
    assert.equal(first.length, 2);
    assert.equal(first[0].retrievalSource, 'hybrid');
    assert.equal(first[0].score, 0.98);
    assert.ok(requestedUrls.every((u) => u.startsWith('https://ai.mongodb.com/v1/')));
    assert.equal(embedApiCalls, 2); // 1 query + 1 doc batch
    assert.equal(rerankApiCalls, 1);

    const usageAfterFirst = store.getVoyageUsage();
    assert.equal(usageAfterFirst.embedTokensUsed, embeddedInputCount * 100);
    assert.equal(usageAfterFirst.rerankTokensUsed, 450);
    assert.equal(usageAfterFirst.quotaTokens, VOYAGE_FREE_TOKEN_QUOTA);
    assert.equal(
      usageAfterFirst.remainingTokens,
      VOYAGE_FREE_TOKEN_QUOTA - usageAfterFirst.totalTokensUsed,
    );

    // Second identical hybrid retrieval hits permanent SQLite embedding cache: ZERO new /embeddings calls
    const prevEmbedCalls = embedApiCalls;
    const second = await store.retrieve({
      queryText: 'Логарифмы и основное логарифмическое тождество',
      keywords: ['логарифм', 'тождество'],
      sourceTextbooks: ['alimov-10-11'],
      mode: 'hybrid',
      topK: 2,
      voyageApiKey: 'al-mock-atlas-key',
      embedDimension: 4,
      fetchImpl: mockFetch,
    });
    assert.equal(second.length, 2);
    assert.equal(embedApiCalls, prevEmbedCalls, 'Cached query and chunks must never be re-embedded');
    assert.equal(rerankApiCalls, 2);

    // Exhausting quota blocks further Voyage calls
    store.setMeta('voyage_tokens:voyage-4', String(VOYAGE_FREE_TOKEN_QUOTA));
    await assert.rejects(
      () =>
        store.embedWithCache(
          [{ contentHash: 'brand-new-hash', text: 'Новый некэшированный фрагмент' }],
          {
            apiKey: 'pa-mock',
            model: 'voyage-4',
            dimension: 4,
            inputType: 'document',
            fetchImpl: mockFetch,
          },
        ),
      /200M/,
    );
  } finally {
    store.close();
    rmSync(libDir, { recursive: true, force: true });
  }
});

test('validateLessonMarkdown enforces KaTeX, plot/geometry, editorial rules, and auto-repair flow fixes errors', async () => {
  const cleanMd = makeValidLessonMarkdown();
  const validRes = validateLessonMarkdown(cleanMd, { minWords: 120 });
  assert.equal(validRes.ok, true, `Unexpected errors: ${validRes.errors.map((e) => e.message).join('; ')}`);
  assert.equal(validRes.frontmatterGrade, 8);
  assert.equal(validRes.frontmatterSubject, 'Алгебра');
  assert.equal(validRes.stats.plotCount, 1);
  assert.equal(validRes.stats.geometryCount, 1);
  assert.ok(validRes.stats.mathCount >= 8);

  // Fence sanitizer strips accidental outer ```markdown ... ```
  assert.equal(sanitizeGeneratedMarkdown(`\`\`\`markdown\n${cleanMd}\n\`\`\``), cleanMd);

  // Catches `!` in prose
  const withExcl = validateLessonMarkdown(makeValidLessonMarkdown({ bodyExtra: 'Запомни это правило!' }), {
    minWords: 100,
  });
  assert.equal(withExcl.ok, false);
  assert.ok(withExcl.errors.some((e) => e.code === 'exclamation_forbidden'));

  // Catches emoji
  const withEmoji = validateLessonMarkdown(makeValidLessonMarkdown({ bodyExtra: 'Полезная заметка ✅ для урока.' }), {
    minWords: 100,
  });
  assert.equal(withEmoji.ok, false);
  assert.ok(withEmoji.errors.some((e) => e.code === 'emoji_forbidden'));

  // Catches broken KaTeX
  const brokenKatex = validateLessonMarkdown(
    makeValidLessonMarkdown({ bodyExtra: 'Некорректная дробь $\\frac{1}{2$ в тексте.' }),
    { minWords: 100 },
  );
  assert.equal(brokenKatex.ok, false);
  assert.ok(brokenKatex.errors.some((e) => e.code === 'katex_error'));

  // Catches unsupported \( ... \) delimiters
  const badDelim = validateLessonMarkdown(
    makeValidLessonMarkdown({ bodyExtra: 'Формула \\(x + 1 = 2\\) в тексте.' }),
    { minWords: 100 },
  );
  assert.equal(badDelim.ok, false);
  assert.ok(badDelim.errors.some((e) => e.code === 'unsupported_latex_delimiter'));

  // Catches Latin-in-Cyrillic OCR leaks
  const mixedScript = validateLessonMarkdown(
    makeValidLessonMarkdown({ bodyExtra: 'В учебнике указаны Kontrolные вопросы по теме.' }),
    { minWords: 100 },
  );
  assert.equal(mixedScript.ok, false);
  assert.ok(mixedScript.errors.some((e) => e.code === 'mixed_script_leak'));

  // Catches invalid plot (unknown variable y) and invalid geometry (undefined vertex D)
  const badDiagrams = validateLessonMarkdown(
    makeValidLessonMarkdown({
      bodyExtra: [
        '```plot',
        'x: -3..3',
        'y: -3..3',
        'fn: x + y',
        '```',
        '',
        '```geometry',
        'point: A 40 60',
        'point: B 120 60',
        'segment: A D',
        '```',
      ].join('\n'),
    }),
    { minWords: 100 },
  );
  assert.equal(badDiagrams.ok, false);
  assert.ok(badDiagrams.errors.some((e) => e.code === 'invalid_plot_diagram'));
  assert.ok(badDiagrams.errors.some((e) => e.code === 'geometry_undefined_vertex'));

  // Auto-repair flow: attempt 1 fails -> repair prompt gets exact feedback -> attempt 2 succeeds
  const manifest = loadCurriculum(DEFAULT_CURRICULUM_PATH);
  const sampleLesson = manifest.lessons.find((l) => l.grade === 8 && l.suggestedVisual === 'plot')!;
  let providerCalls = 0;
  let repairPromptReceived = '';

  const repairingProvider: LlmProvider = {
    name: 'openrouter',
    async complete(req) {
      providerCalls += 1;
      if (providerCalls === 1) {
        return {
          content: makeValidLessonMarkdown({
            id: sampleLesson.id,
            title: sampleLesson.title,
            bodyExtra: 'Внимание! Ошибка в формуле $\\frac{1}{$ прямо тут.',
          }),
          model: DEFAULT_FREE_MODELS[0],
          provider: 'openrouter',
          finishReason: 'stop',
          promptTokens: 500,
          completionTokens: 400,
          reasoningTokens: 80,
          cost: 0,
          latencyMs: 120,
        };
      }
      repairPromptReceived = req.messages[req.messages.length - 1]?.content || '';
      return {
        content: makeValidLessonMarkdown({ id: sampleLesson.id, title: sampleLesson.title }),
        model: DEFAULT_FREE_MODELS[0],
        provider: 'openrouter',
        finishReason: 'stop',
        promptTokens: 600,
        completionTokens: 420,
        reasoningTokens: 70,
        cost: 0,
        latencyMs: 110,
      };
    },
  };

  const genRes = await generateLesson({
    lesson: sampleLesson,
    provider: repairingProvider,
    retrievedChunks: [],
    maxRepairPasses: 2,
    minWords: 120,
    interactive: false,
  });
  assert.equal(genRes.ok, true);
  assert.equal(genRes.attempts, 2);
  assert.equal(genRes.cost, 0);
  assert.ok(repairPromptReceived.includes('exclamation_forbidden'));
  assert.ok(repairPromptReceived.includes('katex_error'));

  // Resumable batch runner writes output + state and skips on second run
  const tmpDir = mkdtempSync(path.join(tmpdir(), 'anymath-batch-'));
  try {
    const outDir = path.join(tmpDir, 'notes');
    const stateFile = path.join(tmpDir, 'state.json');
    let calls = 0;
    const batchProvider: LlmProvider = {
      name: 'local',
      async complete() {
        calls += 1;
        return {
          content: makeValidLessonMarkdown({ id: sampleLesson.id, title: sampleLesson.title }),
          model: 'local-test',
          provider: 'local',
          finishReason: 'stop',
          promptTokens: 100,
          completionTokens: 200,
          reasoningTokens: 0,
          cost: 0,
          latencyMs: 20,
        };
      },
    };

    const dry = await runGenerationBatch({
      lessons: [sampleLesson],
      provider: batchProvider,
      outDir,
      stateFile,
      dryRun: true,
      minWords: 120,
      interactive: false,
    });
    assert.equal(dry.dryRun, 1);
    assert.equal(calls, 0);

    const firstRun = await runGenerationBatch({
      lessons: [sampleLesson],
      provider: batchProvider,
      outDir,
      stateFile,
      minWords: 120,
      interactive: false,
    });
    assert.equal(firstRun.generated, 1);
    assert.equal(calls, 1);
    const writtenPath = path.join(outDir, ...sampleLesson.targetPath.split('/'));
    assert.equal(existsSync(writtenPath), true);
    assert.ok(readFileSync(writtenPath, 'utf8').includes(sampleLesson.title));

    const savedState = loadBatchState(stateFile);
    assert.equal(savedState.lessons[sampleLesson.id]?.status, 'generated');

    const secondRun = await runGenerationBatch({
      lessons: [sampleLesson],
      provider: batchProvider,
      outDir,
      stateFile,
      minWords: 120,
      interactive: false,
    });
    assert.equal(secondRun.skipped, 1);
    assert.equal(secondRun.generated, 0);
    assert.equal(calls, 1, 'Resumable batch must skip already generated file');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Brilliant-style interactive blocks (check, steps, explore, order, match) validate schemas, JSON LaTeX escaping, editorial rules, and prompt examples', () => {
  // 1. All 5 prompt examples emitted by buildLessonSystemPrompt must themselves validate cleanly
  const promptWithAll = buildLessonSystemPrompt('plot', [...INTERACTIVE_KINDS]);
  for (const kind of INTERACTIVE_KINDS) {
    const match = new RegExp('```' + kind + '\\n([\\s\\S]*?)\\n```').exec(promptWithAll);
    assert.ok(match, `Prompt missing example for ${kind}`);
    const check = validateInteractiveBlock(kind, match[1]);
    assert.equal(check.ok, true, `Prompt example for ${kind} failed: ${check.errors.join('; ')}`);
  }

  // 2. Full lesson embedding all 5 valid interactive blocks (including != in explore goal.condition)
  const allBlocks = [
    '```check',
    JSON.stringify({
      title: 'Проверь себя',
      prompt: 'Вычисли $\\frac{3}{4} + \\frac{1}{4}$.',
      type: 'fraction',
      answer: '1',
      hint: 'Сложи числители при общем знаменателе.',
      explain: 'Сумма равна $\\frac{4}{4} = 1$.',
    }),
    '```',
    '',
    '```steps',
    JSON.stringify({
      title: 'Пошаговый разбор',
      prompt: 'Решим уравнение $2x + 4 = 10$.',
      steps: [
        { title: 'Шаг 1', body: 'Переносим $4$ вправо: $2x = 6$.' },
        {
          title: 'Шаг 2',
          body: 'Делим на $2$.',
          check: {
            prompt: 'Выбери корень уравнения.',
            type: 'choice',
            options: ['$x = 2$', '$x = 3$', '$x = 4$'],
            answer: '$x = 3$',
          },
        },
      ],
    }),
    '```',
    '',
    '```explore',
    JSON.stringify({
      title: 'Исследуй параболу',
      prompt: 'Изменяй параметры $a$ и $b$.',
      x: [-5, 5],
      y: [-5, 5],
      sliders: [
        { name: 'a', label: 'a', min: -3, max: 3, step: 0.5, default: 1 },
        { name: 'b', label: 'b', min: -4, max: 4, step: 1, default: 0 },
      ],
      fns: [{ fn: 'a*x^2 + b', label: 'y = ax² + b' }],
      points: [{ x: 0, y: 'b', label: 'Вершина' }],
      readouts: [{ label: 'y(1)', expr: 'a + b', precision: 1 }],
      goal: {
        prompt: 'Сделай ветви вверх и вершину в $(0; -2)$.',
        condition: 'a != 0 && a > 0 && b == -2',
        explain: 'При $a > 0$ и $b = -2$ вершина находится в точке $(0; -2)$.',
      },
    }),
    '```',
    '',
    '```order',
    JSON.stringify({
      title: 'Алгоритм',
      prompt: 'Собери шаги по порядку.',
      items: ['Найти ОДЗ', 'Решить уравнение', 'Проверить корни'],
    }),
    '```',
    '',
    '```match',
    JSON.stringify({
      title: 'Сопоставь формулы',
      prompt: 'Соедини выражение и результат.',
      pairs: [
        { left: '$2^3$', right: '$8$' },
        { left: '$3^2$', right: '$9$' },
        { left: '$5^0$', right: '$1$' },
      ],
    }),
    '```',
  ].join('\n');

  const validInteractive = validateLessonMarkdown(makeValidLessonMarkdown({ bodyExtra: allBlocks }), {
    minWords: 100,
    minInteractive: 2,
  });
  assert.equal(
    validInteractive.ok,
    true,
    `Valid interactive lesson failed: ${validInteractive.errors.map((e) => e.message).join('; ')}`,
  );
  assert.equal(validInteractive.stats.interactiveCount, 5);
  assert.equal(validInteractive.stats.interactiveByKind.explore, 1);

  // 3. minInteractive enforcement catches missing interactive blocks
  const missingInteractive = validateLessonMarkdown(makeValidLessonMarkdown(), {
    minWords: 100,
    minInteractive: 2,
  });
  assert.equal(missingInteractive.ok, false);
  assert.ok(missingInteractive.errors.some((e) => e.code === 'too_few_interactive'));

  // 4. Unescaped `\frac` in raw JSON produces control character `\f` and is strictly rejected
  const unescapedJson = '{"prompt": "Найди $\\frac{1}{2}$", "type": "number", "answer": 0.5}'.replace('\\\\frac', '\\frac');
  const unescapedRes = validateInteractiveBlock('check', unescapedJson);
  assert.equal(unescapedRes.ok, false);
  assert.ok(unescapedRes.errors.some((e) => e.includes('управляющий символ')));

  // 5. Invalid choice answer (not in options), invalid explore slider names, duplicate order/match
  const badChoice = validateInteractiveBlock(
    'check',
    JSON.stringify({ prompt: 'Тест', type: 'choice', options: ['A', 'B'], answer: 'C' }),
  );
  assert.equal(badChoice.ok, false);

  const badExplore = validateInteractiveBlock(
    'explore',
    JSON.stringify({
      sliders: [
        { name: 'coef', min: -1, max: 1, default: 0 },
        { name: 'x', min: -2, max: 2, default: 0 },
      ],
      fns: [{ fn: 'x + z' }],
      goal: { prompt: 'Цель', condition: 'unknown == 1' },
    }),
  );
  assert.equal(badExplore.ok, false);
  assert.ok(badExplore.errors.length >= 3);

  const badOrder = validateInteractiveBlock(
    'order',
    JSON.stringify({ prompt: 'Порядок', items: ['Шаг 1', 'Шаг 1', 'Шаг 2'] }),
  );
  assert.equal(badOrder.ok, false);

  const badMatch = validateInteractiveBlock(
    'match',
    JSON.stringify({
      prompt: 'Пары',
      pairs: [
        { left: 'A', right: '1' },
        { left: 'B', right: '1' },
        { left: 'C', right: '2' },
      ],
    }),
  );
  assert.equal(badMatch.ok, false);

  // 6. Exclamation mark and broken KaTeX inside interactive block prose are caught by validateLessonMarkdown
  const badProseInInteractive = validateLessonMarkdown(
    makeValidLessonMarkdown({
      bodyExtra: [
        '```check',
        JSON.stringify({
          prompt: 'Реши задачу! $\\frac{1}{$',
          type: 'number',
          answer: 2,
        }),
        '```',
      ].join('\n'),
    }),
    { minWords: 100 },
  );
  assert.equal(badProseInInteractive.ok, false);
  assert.ok(badProseInInteractive.errors.some((e) => e.code === 'exclamation_forbidden'));
  assert.ok(badProseInInteractive.errors.some((e) => e.code === 'katex_error'));

  // 7. Malformed Markdown table missing `| --- |` separator row is caught
  const badTable = validateLessonMarkdown(
    makeValidLessonMarkdown({
      bodyExtra: '| $x$ | $0$ | $1$ |\n| $y$ | $2$ | $4$ |',
    }),
    { minWords: 100 },
  );
  assert.equal(badTable.ok, false);
  assert.ok(badTable.errors.some((e) => e.code === 'malformed_table'));

  // 8. Function calls ending with `)` inside explore goal.condition are preserved
  const exploreWithFuncGoal = validateInteractiveBlock(
    'explore',
    JSON.stringify({
      title: 'Проверка функции в условии цели',
      sliders: [
        { name: 'a', min: -5, max: 5, step: 0.5, default: 1 },
        { name: 'c', min: -5, max: 5, step: 0.5, default: 1 },
      ],
      readouts: [{ label: 'Середина', expr: '(a + c) / 2' }],
      goal: {
        prompt: 'Подбери параметры.',
        condition: '(abs((a + c) / 2) <= 0.1) && 2*a*sqrt(abs(c)) >= 0',
      },
    }),
  );
  assert.equal(exploreWithFuncGoal.ok, true, exploreWithFuncGoal.errors.join('; '));
});

test('validateLessonMarkdown supports Wave 1 math extensions (collapsible proof/solution, eq labels/refs, inline blanks/choices, reactive, explore geometry) and catches invalid cases', () => {
  // 1. Valid lesson combining all 5 Wave 1 extensions
  const wave1Body = [
    '$$a^2 + b^2 = c^2$$ {#eq:pythagoras}',
    '',
    '$$',
    'D = b^2 - 4ac',
    '$$ {#eq:disc}',
    '',
    'Из равенства @eq:pythagoras и формулы @eq:disc следует, что при катетах $3$ и $4$ гипотенуза равна [[5]], доля равна [[frac: 3/4]], сдвиг [[num: -1,5]], а выражение упрощается до [[expr: 2x + 1]].',
    '',
    'При $a > 0$ ветви параболы направлены [[вверх | вниз | вправо]], а при $x > 0$ верно [[$x^2 > 0$ | $x^2 < 0$]].',
    '',
    '> [!proof]- Доказательство для $n \\ge 1$',
    '> Проверим равенство @eq:pythagoras на прямоугольном треугольнике.',
    '',
    '> [!solution]+ Пошаговое решение',
    '> Подставим $a = 3$ и $b = 4$, получим $c = 5$.',
    '',
    '```reactive',
    JSON.stringify({
      title: 'Реактивный анализ',
      prompt: 'Меняй параметры $b$ и $c$.',
      sliders: [
        { name: 'b', label: 'Параметр $b$', min: -6, max: 6, step: 1, default: -4 },
        { name: 'c', label: 'Параметр $c$', min: -4, max: 8, step: 1, default: 3 },
      ],
      template: 'Дискриминант: $D = ({{b}})^2 - 4 \\cdot {{c}} = {{b^2 - 4*c}}$.',
      cases: [
        {
          when: 'b^2 - 4*c > 0',
          text: 'Два корня, так как $D = {{b^2 - 4*c}} > 0$.',
          tone: 'ok',
        },
        {
          when: 'b^2 - 4*c == 0',
          text: 'Один корень $x = {{-b / 2 | 2}}$.',
          tone: 'neutral',
        },
        {
          when: 'b^2 - 4*c < 0',
          text: 'Корней нет.',
          tone: 'warn',
        },
      ],
      readouts: [{ label: 'Значение D', expr: 'b^2 - 4*c', precision: 0 }],
      goal: {
        prompt: 'Получи $D = 0$.',
        condition: 'b^2 - 4*c == 0',
        explain: 'При $b^2 = 4c$ корень единственный.',
      },
    }),
    '```',
    '',
    '```explore',
    JSON.stringify({
      title: 'Вектор и окружность',
      prompt: 'Поворачивай радиус-вектор.',
      x: [-5, 5],
      y: [-5, 5],
      equalAxis: true,
      sliders: [
        { name: 'a', label: 'Угол $a$', min: 0, max: 6.2, step: 0.1, default: 1 },
        { name: 'r', label: 'Радиус $r$', min: 1, max: 4, step: 0.5, default: 2 },
      ],
      circles: [{ cx: 0, cy: 0, r: 'r', dashed: true, color: 'muted', label: 'Окружность' }],
      vectors: [{ x1: 0, y1: 0, x2: 'r*cos(a)', y2: 'r*sin(a)', color: 'accent', label: '$\\vec{v}$' }],
      segments: [{ x1: 'r*cos(a)', y1: 0, x2: 'r*cos(a)', y2: 'r*sin(a)', dashed: true, color: 'green', label: 'Высота' }],
      polygons: [{ vertices: [[0, 0], ['r*cos(a)', 0], ['r*cos(a)', 'r*sin(a)']], fill: true, color: 'teal', label: 'Треугольник' }],
    }),
    '```',
  ].join('\n');

  const validWave1 = validateLessonMarkdown(makeValidLessonMarkdown({ bodyExtra: wave1Body }), {
    minWords: 100,
    minInteractive: 2,
  });
  assert.equal(
    validWave1.ok,
    true,
    `Wave 1 valid lesson failed: ${validWave1.errors.map((e) => `[${e.code}] ${e.message}`).join('; ')}`,
  );
  assert.equal(validWave1.stats.interactiveByKind.reactive, 1);
  assert.equal(validWave1.stats.interactiveByKind.explore, 1);
  assert.equal(validWave1.stats.inlineInteractiveCount, 6);
  assert.ok(validWave1.stats.calloutCount >= 5);

  // 2. Collapsible proof/solution alone satisfies requireCallout: true
  const proofOnlyLesson = [
    '---',
    'id: g8-geom-proof-callout',
    'title: Теорема о сумме углов',
    'topic: Треугольники',
    'grade: 7',
    'subject: Геометрия',
    'order: 7450',
    'summary: Доказательство теоремы о сумме углов треугольника и разбор задачи.',
    '---',
    '',
    '## Формулировка теоремы',
    '',
    'Сумма углов любого треугольника на евклидовой плоскости равна $180^\\circ$. Это фундаментальное свойство следует из аксиомы параллельных прямых и признаков равенства накрест лежащих углов при пересечении параллельных прямых секущей.',
    '',
    '> [!proof]- Доказательство через параллельную прямую',
    '> Проведём через вершину $B$ прямую, параллельную стороне $AC$. Накрест лежащие углы равны, поэтому сумма углов треугольника совпадает с развёрнутым углом и равна $180^\\circ$.',
    '',
    '## Применение в задачах',
    '',
    'Если известны два угла треугольника, третий угол однозначно находится вычитанием их суммы из $180^\\circ$. Этот приём используется при решении планиметрических задач на равнобедренные и прямоугольные треугольники.',
  ].join('\n');
  const proofOnlyRes = validateLessonMarkdown(proofOnlyLesson, { minWords: 60, requireCallout: true });
  assert.equal(proofOnlyRes.ok, true, proofOnlyRes.errors.map((e) => e.message).join('; '));
  assert.equal(proofOnlyRes.stats.calloutCount, 1);

  // 3. Unresolved @eq: reference emits unresolved_eq_ref
  const badEqRef = validateLessonMarkdown(
    makeValidLessonMarkdown({ bodyExtra: 'Подставим выражение в формулу @eq:nonexistent и упростим.' }),
    { minWords: 100 },
  );
  assert.equal(badEqRef.ok, false);
  assert.ok(badEqRef.errors.some((e) => e.code === 'unresolved_eq_ref'));

  // 4. Invalid reactive block: unknown variable, invalid case tone, broken KaTeX in rendered template, `!` in case text
  const badReactiveUnknownVar = validateInteractiveBlock(
    'reactive',
    JSON.stringify({
      sliders: [{ name: 'a', min: 1, max: 5, default: 2 }],
      template: 'Значение $a + z = {{a + z}}$.',
    }),
  );
  assert.equal(badReactiveUnknownVar.ok, false);

  const badReactiveKatexAndExcl = validateLessonMarkdown(
    makeValidLessonMarkdown({
      bodyExtra: [
        '```reactive',
        JSON.stringify({
          title: 'Тест шаблона',
          sliders: [{ name: 'a', min: 1, max: 5, default: 2 }],
          template: 'Незакрытая дробь $\\frac{1}{ {{a}} $ в шаблоне.',
          cases: [{ when: 'a > 0', text: 'Положительное значение!', tone: 'ok' }],
        }),
        '```',
      ].join('\n'),
    }),
    { minWords: 100 },
  );
  assert.equal(badReactiveKatexAndExcl.ok, false);
  assert.ok(badReactiveKatexAndExcl.errors.some((e) => e.code === 'katex_error'));
  assert.ok(badReactiveKatexAndExcl.errors.some((e) => e.code === 'exclamation_forbidden'));

  // 5. Invalid explore geometry primitives & `!` inside circle label
  const badExploreGeom = validateInteractiveBlock(
    'explore',
    JSON.stringify({
      sliders: [{ name: 'r', min: 1, max: 4, default: 2 }],
      circles: [{ cx: 0, cy: 0, r: 'unknownVar', color: 'not-a-color' }],
    }),
  );
  assert.equal(badExploreGeom.ok, false);

  const badExplorePolygon = validateInteractiveBlock(
    'explore',
    JSON.stringify({
      sliders: [{ name: 'r', min: 1, max: 4, default: 2 }],
      polygons: [{ vertices: [[0, 0], [1, 1]] }],
    }),
  );
  assert.equal(badExplorePolygon.ok, false);

  const badExploreGeomLabel = validateLessonMarkdown(
    makeValidLessonMarkdown({
      bodyExtra: [
        '```explore',
        JSON.stringify({
          sliders: [{ name: 'r', min: 1, max: 4, default: 2 }],
          circles: [{ cx: 0, cy: 0, r: 'r', label: 'Важная окружность!' }],
        }),
        '```',
      ].join('\n'),
    }),
    { minWords: 100 },
  );
  assert.equal(badExploreGeomLabel.ok, false);
  assert.ok(badExploreGeomLabel.errors.some((e) => e.code === 'exclamation_forbidden'));

  // 6. Exclamation mark and broken KaTeX inside collapsible callout title
  const badCollapsibleTitle = validateLessonMarkdown(
    makeValidLessonMarkdown({
      bodyExtra: [
        '> [!proof]- Важное доказательство! $\\frac{1}{$',
        '> Текст доказательства без ошибок.',
      ].join('\n'),
    }),
    { minWords: 100 },
  );
  assert.equal(badCollapsibleTitle.ok, false);
  assert.ok(badCollapsibleTitle.errors.some((e) => e.code === 'exclamation_forbidden'));
  assert.ok(badCollapsibleTitle.errors.some((e) => e.code === 'katex_error'));

  // 7. Exclamation mark, duplicate options, and invalid inline_blank
  const badInlineChoice = validateLessonMarkdown(
    makeValidLessonMarkdown({
      bodyExtra: 'Выбери верный ответ: [[Верно! | Неверно]] и [[$x$ | $x$]].',
    }),
    { minWords: 100 },
  );
  assert.equal(badInlineChoice.ok, false);
  assert.ok(badInlineChoice.errors.some((e) => e.code === 'exclamation_forbidden'));
  assert.ok(badInlineChoice.errors.some((e) => e.code === 'invalid_inline_choice'));

  const badInlineBlanks = validateLessonMarkdown(
    makeValidLessonMarkdown({
      bodyExtra: 'Ошибочные пропуски: [[num: abc]], [[frac: 1/0]] и [[expr: 2 + * 3]].',
    }),
    { minWords: 100 },
  );
  assert.equal(badInlineBlanks.ok, false);
  assert.equal(badInlineBlanks.errors.filter((e) => e.code === 'invalid_inline_blank').length, 3);
});

test('sync-meta updates only topic, grade, subject, and order while preserving id, title, summary, textbooks, and interactive body', async () => {
  const manifest = loadCurriculum(DEFAULT_CURRICULUM_PATH);
  const existingLesson = manifest.lessons.find((l) => l.id === 'g6-osnovnoe-svoistvo-drobi-i-sravnenie')!;
  const targetLesson = manifest.lessons.find((l) => l.id === 'g8-alg-racionalnye-drobi-slozhenie')!;
  const malformedLesson = manifest.lessons.find((l) => l.id === 'g5-naturalnye-chisla-i-shkala')!;

  const tmpNotes = mkdtempSync(path.join(tmpdir(), 'anymath-sync-meta-'));
  try {
    // 1. Seed note matched via existingNotePath (custom id/title/summary/textbooks, legacy topic & old order)
    const existingAbs = path.join(tmpNotes, ...existingLesson.existingNotePath!.split('/'));
    mkdirSync(path.dirname(existingAbs), { recursive: true });
    const existingOrig = [
      '---',
      'id: initial-note-01',
      'title: Дроби и проценты',
      'topic: 6 класс · Математика',
      'grade: 6',
      'subject: Математика',
      'order: 10',
      'summary: Авторское краткое описание для старого урока.',
      'textbooks:',
      '  - id: vilenkin-6',
      '    section: § 7 «Основное свойство дроби»',
      '    pages: 34–38',
      '---',
      '',
      '## Основное свойство дроби',
      '',
      'Числитель и знаменатель дроби можно умножить на ненулевое число $k$: $\\frac{a}{b} = \\frac{ak}{bk}$.',
      '',
      '> **Правило.** Сокращение дроби выполняется делением на $\\text{НОД}(a, b)$.',
      '',
      '```check',
      JSON.stringify(
        {
          title: 'Проверь себя',
          prompt: 'Сократи дробь $\\frac{12}{18}$.',
          type: 'fraction',
          answer: '2/3',
          explain: 'Делим числитель и знаменатель на $6$.',
        },
        null,
        2,
      ),
      '```',
      '',
    ].join('\n');
    writeFileSync(existingAbs, existingOrig, 'utf8');

    // 2. Generated note matched via targetPath (missing grade/subject, legacy topic, plot + steps interactive block)
    const targetAbs = path.join(tmpNotes, ...targetLesson.targetPath.split('/'));
    mkdirSync(path.dirname(targetAbs), { recursive: true });
    const targetInteractive = [
      '```steps',
      JSON.stringify(
        {
          title: 'Пошаговый разбор',
          prompt: 'Сложим дроби $\\frac{1}{x} + \\frac{2}{x}$.',
          steps: [
            { title: 'Шаг 1', body: 'Знаменатели одинаковы: $x \\neq 0$.' },
            {
              title: 'Шаг 2',
              body: 'Складываем числители: $\\frac{1 + 2}{x} = \\frac{3}{x}$.',
              check: {
                prompt: 'Чему равен числитель суммы?',
                type: 'number',
                answer: 3,
              },
            },
          ],
        },
        null,
        2,
      ),
      '```',
    ].join('\n');
    const targetOrig = makeValidLessonMarkdown({
      id: targetLesson.id,
      title: 'Пользовательское название урока о рациональных дробях',
      summary: 'Индивидуальное описание, которое sync-meta обязан сохранить без изменений.',
      bodyExtra: targetInteractive,
    })
      .replace(/^grade: .*\n/m, '')
      .replace(/^subject: .*\n/m, '');
    writeFileSync(targetAbs, targetOrig, 'utf8');

    // Dry-run reports both updates without touching files on disk
    const drySummary = syncCurriculumMetadata({
      lessons: [existingLesson, targetLesson],
      notesDir: tmpNotes,
      dryRun: true,
    });
    assert.equal(drySummary.matched, 2);
    assert.equal(drySummary.dryRun, 2);
    assert.equal(drySummary.updated, 0);
    assert.equal(drySummary.failed, 0);
    assert.equal(readFileSync(existingAbs, 'utf8'), existingOrig);
    assert.equal(readFileSync(targetAbs, 'utf8'), targetOrig);

    // Real run via CLI updates both files atomically
    const exitCode = await runCli([
      'sync-meta',
      tmpNotes,
      '--id',
      `${existingLesson.id},${targetLesson.id}`,
    ]);
    assert.equal(exitCode, 0);

    const existingAfter = readFileSync(existingAbs, 'utf8');
    const existingParsedOrig = parseNoteMarkdown(existingOrig);
    const existingParsedAfter = parseNoteMarkdown(existingAfter);
    assert.equal(existingParsedAfter.topic, existingLesson.topic);
    assert.equal(existingParsedAfter.grade, existingLesson.grade);
    assert.equal(existingParsedAfter.subject, existingLesson.subject);
    assert.equal(existingParsedAfter.order, existingLesson.order);
    assert.equal(existingParsedAfter.id, 'initial-note-01');
    assert.equal(existingParsedAfter.title, existingParsedOrig.title);
    assert.equal(existingParsedAfter.summary, existingParsedOrig.summary);
    assert.deepEqual(existingParsedAfter.textbooks, existingParsedOrig.textbooks);
    assert.equal(existingParsedAfter.content, existingParsedOrig.content);
    assert.equal(validateNote(existingParsedAfter), null);

    const targetAfter = readFileSync(targetAbs, 'utf8');
    const targetParsedOrig = parseNoteMarkdown(targetOrig);
    const targetParsedAfter = parseNoteMarkdown(targetAfter);
    assert.equal(targetParsedAfter.topic, targetLesson.topic);
    assert.equal(targetParsedAfter.grade, targetLesson.grade);
    assert.equal(targetParsedAfter.subject, targetLesson.subject);
    assert.equal(targetParsedAfter.order, targetLesson.order);
    assert.equal(targetParsedAfter.id, targetParsedOrig.id);
    assert.equal(targetParsedAfter.title, targetParsedOrig.title);
    assert.equal(targetParsedAfter.summary, targetParsedOrig.summary);
    assert.deepEqual(targetParsedAfter.textbooks, targetParsedOrig.textbooks);
    assert.equal(targetParsedAfter.content, targetParsedOrig.content);
    const fullCheck = validateLessonMarkdown(targetAfter, { minWords: 100, minInteractive: 1 });
    assert.equal(fullCheck.ok, true, fullCheck.errors.map((e) => e.message).join('; '));

    // Re-running sync-meta is idempotent and leaves zero temp files
    const secondRun = syncCurriculumMetadata({
      lessons: [existingLesson, targetLesson],
      notesDir: tmpNotes,
      dryRun: false,
    });
    assert.equal(secondRun.updated, 0);
    assert.equal(secondRun.unchanged, 2);
    assert.equal(secondRun.failed, 0);
    for (const dir of [path.dirname(existingAbs), path.dirname(targetAbs)]) {
      const leftoverTmp = readdirSync(dir).filter((name) => name.includes('.sync-meta.'));
      assert.deepEqual(leftoverTmp, []);
    }

    // Malformed note without frontmatter is reported as failure and never overwritten
    const badAbs = path.join(tmpNotes, ...malformedLesson.targetPath.split('/'));
    mkdirSync(path.dirname(badAbs), { recursive: true });
    const badContent = '# Заголовок без YAML frontmatter\n\nТекст урока.\n';
    writeFileSync(badAbs, badContent, 'utf8');
    const badRun = syncCurriculumMetadata({
      lessons: [malformedLesson],
      notesDir: tmpNotes,
      dryRun: false,
    });
    assert.equal(badRun.failed, 1);
    assert.equal(readFileSync(badAbs, 'utf8'), badContent);

    // Direct patcher rejects invalid validateNote metadata (e.g. topic > 60 chars)
    const invalidPatch = patchNoteCurriculumFrontmatter(existingOrig, {
      topic: 'Очень длинное название главы превышающее ограничение в шестьдесят символов',
      grade: 6,
      subject: 'Математика',
      order: 6020,
    });
    assert.ok(invalidPatch.error?.includes('validateNote'));
    assert.equal(invalidPatch.changed, false);
  } finally {
    rmSync(tmpNotes, { recursive: true, force: true });
  }
});
