import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { resolveNotesDir, resolveStarterBankPath } from '../../server/shared/content-paths.ts';
import { parseNoteMarkdown } from '../../shared/math/frontmatter.ts';
import { DEFAULT_CURRICULUM_PATH, loadCurriculum } from '../lessons/curriculum.ts';

export interface CanonicalTopicEntry {
  topic: string;
  normalizedTopic: string;
  grades: number[];
  subjects: string[];
  keywords: string[];
  stems: Map<string, number>;
  source: 'curriculum' | 'starter_bank' | 'both';
}

export interface TopicCatalog {
  entries: CanonicalTopicEntry[];
  topics: string[];
  stemDocFreq: Map<string, number>;
}

export interface LoadTopicCatalogOptions {
  curriculumPath?: string;
  starterBankPath?: string | null;
  notesDir?: string | null;
}

export interface TopicMappingInput {
  grade?: number | null;
  grades?: readonly number[];
  subject?: string | null;
  exam?: string | null;
  source?: string | null;
  source_ref?: string | null;
  topic_hint?: string | null;
  prompt?: string | null;
}

const EMOJI_RE = /[\p{Extended_Pictographic}\u2600-\u27BF\uFE0F\u200D]/gu;
const CHAPTER_PREFIX_RE = /^(?:глава|раздел|тема|параграф|часть|задание|тип|№|§)\s*[0-9ivxlcdmа-яa-z.-]*\s*[:.)-]?\s*/iu;
const LATEX_CMD_NOISE = new Set([
  'frac', 'dfrac', 'tfrac', 'cdot', 'times', 'div', 'left', 'right', 'text',
  'operatorname', 'quad', 'qquad', 'displaystyle', 'sqrt', 'cbrt', 'le', 'ge',
  'leq', 'geq', 'neq', 'approx', 'pm', 'mp', 'infty', 'circ', 'angle',
  'triangle', 'over', 'underline', 'overline', 'begin', 'end', 'cases', 'aligned',
]);
const STOP_WORDS = new Set([
  'или', 'для', 'при', 'над', 'под', 'про', 'без', 'как', 'что', 'это', 'все',
  'его', 'она', 'они', 'если', 'тогда', 'найти', 'найдите', 'вычислите', 'решите',
  'упростите', 'докажите', 'определите', 'запишите', 'ответ', 'число', 'числа',
  'чисел', 'значение', 'выражения', 'выражение', 'задача', 'задачи', 'задач',
  'задание', 'задания', 'класс', 'класса', 'тема', 'глава', 'пусть', 'дано',
  'известно', 'сколько', 'какой', 'какая', 'какое', 'какие', 'чему', 'равен',
  'равна', 'равно', 'равны', 'между', 'через', 'после', 'этого', 'нужно',
  'можно', 'один', 'одна', 'одно', 'двух', 'трех', 'было', 'стало',
]);

/**
 * Targeted mathematical concept rules that bridge textbook/exam phrasing to canonical
 * curriculum chapter names when raw lexical overlap alone might be ambiguous.
 */
const CONCEPT_BOOST_RULES: ReadonlyArray<{
  pattern: RegExp;
  topics: readonly string[];
  weight: number;
}> = [
  { pattern: /обыкновенн\p{L}*\s+дроб|сократ\p{L}*\s+дроб|смешанн\p{L}*\s+числ|общ\p{L}*\s+знаменател/iu, topics: ['Обыкновенные дроби'], weight: 16 },
  { pattern: /десятичн\p{L}*\s+дроб|округлен\p{L}*\s+десятичн/iu, topics: ['Десятичные дроби'], weight: 18 },
  { pattern: /процент|скидк|наценк|сплав|раствор|концентрац/iu, topics: ['Проценты и текстовые задачи', 'Отношения, пропорции и проценты'], weight: 14 },
  { pattern: /пропорц|масштаб|прям\p{L}*\s+пропорциональн|обратн\p{L}*\s+пропорциональн/iu, topics: ['Отношения, пропорции и проценты'], weight: 18 },
  { pattern: /делимост|делител|кратн|признак\p{L}*\s+делимост|прост\p{L}*\s+числ|(?<![\p{L}\p{N}_])(?:нод|нок)(?![\p{L}\p{N}_])/iu, topics: ['Делимость, НОД и НОК', 'Делимость чисел', 'Теория чисел (№19)'], weight: 16 },
  { pattern: /отрицательн\p{L}*\s+числ|модул\p{L}*\s+числ|рациональн\p{L}*\s+числ/iu, topics: ['Рациональные числа'], weight: 15 },
  { pattern: /одночлен|степен\p{L}*\s+с\s+натуральн/iu, topics: ['Степени и одночлены'], weight: 18 },
  { pattern: /многочлен|разложен\p{L}*\s+на\s+множител|вынесен\p{L}*\s+общего\s+множител/iu, topics: ['Многочлены и разложение на множители', 'Многочлены и комплексные числа'], weight: 16 },
  { pattern: /сокращен\p{L}*\s+умножен|разност\p{L}*\s+квадрат|квадрат\p{L}*\s+сумм|квадрат\p{L}*\s+разност|сумм\p{L}*\s+куб|разност\p{L}*\s+куб|(?<![\p{L}\p{N}_])фсу(?![\p{L}\p{N}_])/iu, topics: ['Формулы сокращённого умножения'], weight: 22 },
  { pattern: /систем\p{L}*\s+линейн\p{L}*\s+уравнен|метод\p{L}*\s+подстановк|метод\p{L}*\s+сложен/iu, topics: ['Системы линейных уравнений'], weight: 20 },
  { pattern: /линейн\p{L}*\s+уравнен/iu, topics: ['Выражения и линейные уравнения'], weight: 18 },
  { pattern: /рациональн\p{L}*\s+дроб|алгебраическ\p{L}*\s+дроб/iu, topics: ['Рациональные дроби'], weight: 20 },
  { pattern: /квадратн\p{L}*\s+корн|арифметическ\p{L}*\s+квадратн|извлечен\p{L}*\s+корн|\\sqrt/iu, topics: ['Квадратные корни', 'Корни, степени и иррациональные уравнения'], weight: 14 },
  { pattern: /квадратн\p{L}*\s+уравнен|дискриминант|теорем\p{L}*\s+виет|биквадратн/iu, topics: ['Квадратные уравнения'], weight: 22 },
  { pattern: /степен\p{L}*\s+с\s+цел\p{L}*\s+показател|стандартн\p{L}*\s+вид\p{L}*\s+числ/iu, topics: ['Степень с целым показателем'], weight: 18 },
  { pattern: /метод\p{L}*\s+интервал|квадратн\p{L}*\s+неравенств/iu, topics: ['Неравенства и метод интервалов', 'Неравенства'], weight: 20 },
  { pattern: /неравенств|промежутк/iu, topics: ['Неравенства', 'Неравенства и метод интервалов', 'Неравенства и геометрия ЕГЭ'], weight: 14 },
  { pattern: /прогресс|арифметическ\p{L}*\s+прогресс|геометрическ\p{L}*\s+прогресс|последовательност/iu, topics: ['Числовые последовательности и прогрессии'], weight: 22 },
  { pattern: /парабол|квадратн\p{L}*\s+трехчлен|квадратичн\p{L}*\s+функц|вершин\p{L}*\s+парабол/iu, topics: ['Функции и квадратный трёхчлен', 'Функции и графики'], weight: 18 },
  { pattern: /функц|график|линейн\p{L}*\s+функц|гипербол|област\p{L}*\s+определен/iu, topics: ['Функции и графики', 'Функции и квадратный трёхчлен'], weight: 12 },
  { pattern: /логарифм|\\log|\\ln|\\lg/iu, topics: ['Логарифмы'], weight: 24 },
  { pattern: /показательн\p{L}*\s+(?:уравнен|неравенств|функц)/iu, topics: ['Показательная функция'], weight: 22 },
  { pattern: /иррациональн\p{L}*\s+уравнен|корн\p{L}*\s+n-й\s+степен|степен\p{L}*\s+с\s+рациональн/iu, topics: ['Корни, степени и иррациональные уравнения'], weight: 20 },
  { pattern: /тригонометр|синус|косинус|тангенс|котангенс|\\sin|\\cos|\\tan|\\tg|\\ctg|арксинус|арккосинус|радиан/iu, topics: ['Тригонометрические выражения и формулы', 'Тригонометрические функции и уравнения', 'Тригонометрия прямоугольного треугольника'], weight: 18 },
  { pattern: /производн|касательн\p{L}*\s+к\s+график|точк\p{L}*\s+экстремум|точк\p{L}*\s+максимум|точк\p{L}*\s+минимум|монотонност|наибольш\p{L}*\s+значен\p{L}*\s+функц/iu, topics: ['Производная и исследование функций'], weight: 24 },
  { pattern: /первообразн|интеграл|криволинейн\p{L}*\s+трапец|\\int/iu, topics: ['Первообразная и интеграл'], weight: 24 },
  { pattern: /предел\p{L}*\s+(?:функц|последовательност)|непрерывност|\\lim/iu, topics: ['Пределы и непрерывность'], weight: 22 },
  { pattern: /комплексн\p{L}*\s+числ|мним\p{L}*\s+единиц/iu, topics: ['Многочлены и комплексные числа'], weight: 22 },
  { pattern: /параметр\p{L}*\s+[a-zа-я]|при\s+каких\s+значениях\s+параметр/iu, topics: ['Задачи с параметром'], weight: 24 },
  { pattern: /вклад|кредит|аннуитет|дифференцированн\p{L}*\s+платеж|финансов/iu, topics: ['Прикладные и финансовые задачи'], weight: 20 },
  { pattern: /байес|условн\p{L}*\s+вероятност|полной\s+вероятност/iu, topics: ['Условная вероятность и формула Байеса'], weight: 22 },
  { pattern: /бернулли|геометрическ\p{L}*\s+вероятност|(?:симметричн\p{L}*\s+)?(?:монет\p{L}*|кубик\p{L}*|игральн\p{L}*\s+кост\p{L}*)\s+броса\p{L}*\s+(?:[2-9]|\d{2}|дважды|трижды|четырежды|несколько)|стрелок\s+(?:стреля|производ|в\s+тире)|выстрел\p{L}*\s+по\s+(?:одинаковым\s+)?мишен|наудачу\s+(?:выбира|броса|став)\p{L}*\s+точк|точк\p{L}*\s+(?:наудачу|случайно)\s+(?:выбира|броса|став)|сери\p{L}*\s+независим\p{L}*\s+испытан|испытан\p{L}*\s+бернулли|на\s+отрезк\p{L}*[^.]{0,40}наудачу|внутри\s+(?:квадрат|круг|треугольник)\p{L}*[^.]{0,40}наудачу/iu, topics: ['Геометрическая вероятность и испытания Бернулли'], weight: 110 },
  { pattern: /бином\p{L}*\s+ньютон|сочетан|перестановк|размещен|комбинаторик/iu, topics: ['Комбинаторика и бином Ньютона', 'Комбинаторика', 'Комбинаторика и вероятность'], weight: 16 },
  { pattern: /пуассон|гипергеометрическ|муавр\p{L}*[\s–-]+лаплас|нормальн\p{L}*\s+распределен|плотн\p{L}*\s+распределен|непрерывн\p{L}*\s+(?:случайн|распределен)/iu, topics: ['Дискретные и непрерывные распределения'], weight: 32 },
  { pattern: /случайн\p{L}*\s+величин|математическ\p{L}*\s+ожидан|дисперс\p{L}*\s+случайн|таблиц\p{L}*\s+распределен|ряд\p{L}*\s+распределен|закон\p{L}*\s+распределен|независим\p{L}*\s+случайн\p{L}*\s+величин/iu, topics: ['Случайные величины', 'Дискретные и непрерывные распределения'], weight: 28 },
  { pattern: /корреляц|регресс|доверительн\p{L}*\s+интервал|проверк\p{L}*\s+(?:статистическ\p{L}*\s+)?гипотез|точечн\p{L}*\s+оценк|интервальн\p{L}*\s+оценк|метод\p{L}*\s+наименьших\s+квадрат|несмещенн\p{L}*\s+дисперс|ковариац|закон\p{L}*\s+больших\s+чисел|неравенств\p{L}*\s+чебыш/iu, topics: ['Статистика, корреляция и регрессия'], weight: 36 },
  { pattern: /дисперс|стандартн\p{L}*\s+отклонен|рассеиван|размах/iu, topics: ['Рассеивание данных', 'Описательная статистика'], weight: 18 },
  { pattern: /гистограмм|полигон\p{L}*\s+частот|выборочн\p{L}*\s+(?:исследован|средн|наблюден|дисперс)|генеральн\p{L}*\s+совокупност|статистическ\p{L}*\s+(?:оценк|вероятност|данных|устойчивост)|частотн\p{L}*\s+таблиц/iu, topics: ['Элементы статистики', 'Описательная статистика'], weight: 28 },
  { pattern: /медиан\p{L}*\s+(?:выборк|ряд|набор)|средн\p{L}*\s+арифметическ|мода\s+(?:выборк|ряд)|статистик/iu, topics: ['Описательная статистика', 'Элементы статистики'], weight: 16 },
  { pattern: /(?<![\p{L}\p{N}_])граф(?:а|е|у|ом|ов|ам|ах|ы)?(?![\p{L}\p{N}_])|вершин\p{L}*\s+графа|р[её]бр\p{L}*\s+графа|степен\p{L}*\s+вершин|эйлеров\p{L}*\s+пут|лемм\p{L}*\s+о\s+рукопожат|дерев\p{L}*\s+(?:в\s+теории\s+графов|графа)/iu, topics: ['Графы'], weight: 24 },
  { pattern: /случайн\p{L}*\s+(?:событи|опыт)|относительн\p{L}*\s+частот|частот\p{L}*\s+событи|достоверн\p{L}*\s+и\s+невозможн|равновозможн\p{L}*\s+исход|классическ\p{L}*\s+(?:определен\p{L}*\s+)?вероятност/iu, topics: ['Случайные события и вероятность', 'Комбинаторика и вероятность'], weight: 20 },
  { pattern: /вероятност/iu, topics: ['Случайные события и вероятность', 'Комбинаторика и вероятность'], weight: 12 },
  { pattern: /анализ\s+геометрических\s+высказываний/iu, topics: ['Подготовка к ОГЭ: первая часть'], weight: 28 },
  { pattern: /сложн\p{L}*\s+тригонометрическ\p{L}*\s+уравнен|тригонометрическ\p{L}*\s+уравнен\p{L}*,\s*(?:разложен|сводим|исследован)/iu, topics: ['ЕГЭ Профиль: первая часть и №13'], weight: 26 },
  { pattern: /менела|(?<![\p{L}\p{N}_])чев[аеуы](?![\p{L}\p{N}_])|прям\p{L}*\s+эйлер|окружност\p{L}*\s+(?:девяти\s+точек|эйлер|фейербах)|вневписанн\p{L}*\s+окружност|лемм\p{L}*\s+о\s+трезубц|теорем\p{L}*\s+(?:стюарт|птолеме|дезарг|папп|симсон|симпсон|морле|ван\s+обел|брианшон|паскал|наполеон)|радикальн\p{L}*\s+ос|степен\p{L}*\s+точк\p{L}*\s+относительно\s+окружност|ортоцентр|инцентр|изогональн|антипараллел|гармоническ\p{L}*\s+четверк|инверси\p{L}*\s+(?:относительно\s+окружност|на\s+плоскост)|точки?\s+пересечения\s+высот\s+треугольник|точк\p{L}*\s+торричелли|точк\p{L}*\s+микел|прям\p{L}*\s+симсон/iu, topics: ['Избранные теоремы планиметрии'], weight: 95 },
  { pattern: /множеств|подмножеств|пересечен\p{L}*\s+множеств|объединен\p{L}*\s+множеств|диаграмм\p{L}*\s+эйлер/iu, topics: ['Множества и логика'], weight: 20 },
  { pattern: /пифагор|прямоугольн\p{L}*\s+треугольник|гипотенуз|катет/iu, topics: ['Тригонометрия прямоугольного треугольника', 'Треугольники', 'Площади фигур'], weight: 15 },
  { pattern: /подоб\p{L}*\s+треугольник|коэффициент\p{L}*\s+подоби|теорем\p{L}*\s+фалес/iu, topics: ['Подобие треугольников'], weight: 22 },
  { pattern: /четырехугольник|параллелограмм|трапец|ромб|прямоугольник/iu, topics: ['Четырёхугольники', 'Площади фигур'], weight: 16 },
  { pattern: /площад\p{L}*\s+(?:треугольник|параллелограмм|трапец|ромб|многоугольник|фигур|круга|квадрат)/iu, topics: ['Площади фигур', 'Наглядная геометрия'], weight: 16 },
  { pattern: /окружност|хорд|вписанн\p{L}*\s+угол|центральн\p{L}*\s+угол|касательн\p{L}*\s+к\s+окружност|правильн\p{L}*\s+многоугольник/iu, topics: ['Окружность', 'Окружность и правильные многоугольники', 'Окружность и построения'], weight: 16 },
  { pattern: /параллельн\p{L}*\s+прям|накрест\s+лежащ|соответственн\p{L}*\s+угл|односторонн\p{L}*\s+угл/iu, topics: ['Параллельные прямые'], weight: 20 },
  { pattern: /вектор|скалярн\p{L}*\s+произведен/iu, topics: ['Векторы', 'Векторы и метод координат в пространстве'], weight: 18 },
  { pattern: /уравнен\p{L}*\s+окружност|уравнен\p{L}*\s+прямой|метод\p{L}*\s+координат|расстоян\p{L}*\s+между\s+точк/iu, topics: ['Метод координат', 'Векторы и метод координат в пространстве'], weight: 18 },
  { pattern: /симметр|поворот|параллельн\p{L}*\s+перенос|гомотет|движен\p{L}*\s+плоскост/iu, topics: ['Движения плоскости'], weight: 20 },
  { pattern: /призм|пирамид|тетраэдр|параллелепипед|многогранник|сечен/iu, topics: ['Многогранники и сечения', 'Объёмы и комбинации тел'], weight: 20 },
  { pattern: /цилиндр|конус|шар|сфер|тел\p{L}*\s+вращен/iu, topics: ['Тела вращения', 'Объёмы и комбинации тел'], weight: 20 },
  { pattern: /объем\p{L}*\s+(?:призм|пирамид|цилиндр|конус|шар|параллелепипед|куб|тел)/iu, topics: ['Объёмы и комбинации тел'], weight: 20 },
  { pattern: /перпендикулярност\p{L}*\s+в\s+пространств|трех\s+перпендикуляр|двугранн\p{L}*\s+угол/iu, topics: ['Перпендикулярность в пространстве'], weight: 22 },
  { pattern: /скрещивающ|параллельност\p{L}*\s+(?:прям\p{L}*\s+и\s+плоскост|плоскост)/iu, topics: ['Параллельность в пространстве'], weight: 22 },
  { pattern: /аксиом\p{L}*\s+стереометр|пространств/iu, topics: ['Введение в стереометрию'], weight: 14 },
  { pattern: /смежн\p{L}*\s+угл|вертикальн\p{L}*\s+угл|отрезок|луч|биссектрис\p{L}*\s+угла/iu, topics: ['Начальные геометрические сведения', 'Наглядная геометрия'], weight: 16 },
  { pattern: /равенств\p{L}*\s+треугольник|равнобедренн\p{L}*\s+треугольник|медиан\p{L}*\s+треугольник/iu, topics: ['Треугольники'], weight: 18 },
  { pattern: /сумм\p{L}*\s+углов\s+треугольник|неравенств\p{L}*\s+треугольник|внешн\p{L}*\s+угол\s+треугольник/iu, topics: ['Соотношения в треугольнике', 'Треугольники'], weight: 18 },
];

const catalogCache = new Map<string, TopicCatalog>();

export function sanitizeTopicLabel(topic: string): string {
  return String(topic || '')
    .replace(EMOJI_RE, '')
    .replace(/!/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
    .trim();
}

function normalizeRussianText(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\$+/g, ' ')
    .replace(/\\[a-zA-Z]+/g, (cmd) => {
      const name = cmd.slice(1).toLowerCase();
      return LATEX_CMD_NOISE.has(name) ? ' ' : ` ${name} `;
    })
    .replace(/[^a-zа-я0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeTopicHint(raw: string): string {
  return normalizeRussianText(String(raw || '').replace(CHAPTER_PREFIX_RE, ''));
}

function russianStem(word: string): string {
  if (word.length <= 4) return word;
  // Lightweight Russian inflection trimmer keeping a stable stem of >= 4 chars
  const trimmed = word.replace(
    /(?:иями|ями|ами|ого|его|ому|ему|ыми|ими|ость|ости|ение|ения|ений|ание|ания|аний|ией|иям|иях|ов|ев|ей|ой|ий|ый|ая|яя|ое|ее|ые|ие|ом|ем|ам|ям|ах|ях|ую|юю|ия|ии|ию|ы|и|а|я|о|е|у|ю)$/,
    '',
  );
  return trimmed.length >= 4 ? trimmed : word.slice(0, Math.min(word.length, 6));
}

function tokenizeStems(raw: string): string[] {
  const norm = normalizeRussianText(raw);
  if (!norm) return [];
  const out: string[] = [];
  for (const word of norm.split(' ')) {
    if (word.length < 3 || /^\d+$/.test(word) || STOP_WORDS.has(word)) continue;
    out.push(russianStem(word));
  }
  return out;
}

function normalizeSubjectBucket(subject?: string | null, exam?: string | null): string {
  const s = normalizeRussianText(subject || '');
  const e = normalizeRussianText(exam || '');
  if (e === 'egeb') return 'egeb';
  if (e === 'ege') return 'ege';
  if (e === 'oge') return 'oge';
  if (s.includes('геометр') || s.includes('стереометр') || s.includes('планиметр')) return 'geometry';
  if (s.includes('вероятност') || s.includes('статистик') || s.includes('комбинаторик')) return 'probstat';
  if (s.includes('алгебр')) return 'algebra';
  if (s.includes('огэ')) return 'oge';
  if (s.includes('егэ')) return 'ege';
  if (s.includes('математик')) return 'math';
  return '';
}

function extractExamThemeNumber(sourceRef?: string | null): number | null {
  if (!sourceRef) return null;
  const m = /(?:^|\s)Тип\s+(\d{1,2})\b/iu.exec(sourceRef);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isInteger(n) && n >= 1 && n <= 30 ? n : null;
}

const EGE_BAZA_HINT_RE =
  /анализ\s+утверждени|цифров\p{L}*\s+запис\p{L}*\s+числ|проценты,\s*округлен|подбор\s+комплект|выбор\s+оптимальн|разные\s+задачи|задачи\s+на\s+смекалк|установлен\p{L}*\s+соответств|числовые\s+промежутк|единиц\p{L}*\s+измерен|размер\p{L}*\s+и\s+единиц|определен\p{L}*\s+величин\p{L}*\s+по\s+(?:диаграмм|график|таблиц)|анализ\s+(?:таблиц|график|диаграмм)|прикладн\p{L}*\s+геометр|план\s+местност|клетчат\p{L}*\s+бумаг|простейш\p{L}*\s+текстов|числа\s+и\s+их\s+свойств|формул\p{L}*\s+с\s+(?:одной|двумя|тремя)\s+переменн|скорость\s+изменен\p{L}*\s+величин/iu;

const EGE_BAZA_PROMPT_RE =
  /выберите\s+(?:все\s+)?верн\p{L}*\s+утвержден|какие\s+из\s+(?:следующих|привед[её]нных)\s+утвержден|в\s+ответе\s+запишите\s+номера\s+выбранных\s+утвержден|установите\s+соответствие\s+между\s+(?:величин|неравенств|числам|точками)|на\s+клетчатой\s+бумаге\s+с\s+размером\s+клетки|тр[её]хзначн\p{L}*\s+(?:натуральн\p{L}*\s+)?числ\p{L}*[^.]{0,80}делит|четыр[её]хзначн\p{L}*\s+(?:натуральн\p{L}*\s+)?числ\p{L}*[^.]{0,80}делит|пятизначн\p{L}*\s+(?:натуральн\p{L}*\s+)?числ\p{L}*[^.]{0,80}делит|приведите\s+пример\s+(?:тр[её]х|четыр[её]х|пяти|шести)значного/iu;

function entrySubjectBuckets(subjects: readonly string[]): Set<string> {
  const buckets = new Set<string>();
  for (const subj of subjects) {
    const b = normalizeSubjectBucket(subj);
    if (b) buckets.add(b);
  }
  return buckets;
}

function tryLoadStarterBankTopics(starterBankPath?: string | null): string[] {
  if (starterBankPath === null) return [];
  const candidates: string[] = [];
  if (starterBankPath && starterBankPath.trim()) {
    candidates.push(path.resolve(starterBankPath.trim()));
  } else {
    candidates.push(resolveStarterBankPath());
    candidates.push(path.resolve('content', 'bank', 'starter-bank.json'));
  }

  for (const candidatePath of candidates) {
    if (!existsSync(candidatePath)) continue;
    try {
      const raw = JSON.parse(readFileSync(candidatePath, 'utf8')) as unknown;
      if (!Array.isArray(raw)) continue;
      const topics = new Set<string>();
      for (const item of raw) {
        if (!item || typeof item !== 'object') continue;
        const t = sanitizeTopicLabel(String((item as Record<string, unknown>).topic ?? ''));
        if (t) topics.add(t);
      }
      if (topics.size > 0) return [...topics];
    } catch {
      // Ignore malformed optional starter bank
    }
  }
  return [];
}

interface NoteTopicMeta {
  topic: string;
  grade: number | null;
  subject: string;
  title: string;
  summary: string;
}

function tryLoadNoteTopics(notesDir?: string | null): NoteTopicMeta[] {
  if (notesDir === null) return [];
  const candidates: string[] = [];
  if (notesDir && notesDir.trim()) {
    candidates.push(path.resolve(notesDir.trim()));
  } else {
    candidates.push(resolveNotesDir());
    candidates.push(path.resolve('content', 'notes'));
  }

  let resolvedDir: string | null = null;
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      resolvedDir = candidate;
      break;
    }
  }
  if (!resolvedDir) return [];

  const out: NoteTopicMeta[] = [];
  const walk = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        try {
          const raw = readFileSync(fullPath, 'utf8');
          const parsed = parseNoteMarkdown(raw);
          const topic = sanitizeTopicLabel(parsed.topic || '');
          if (!topic) continue;
          const gradeNum = typeof parsed.grade === 'number' ? parsed.grade : NaN;
          out.push({
            topic,
            grade: Number.isInteger(gradeNum) && gradeNum >= 5 && gradeNum <= 11 ? gradeNum : null,
            subject: (parsed.subject || '').trim(),
            title: (parsed.title || '').trim(),
            summary: (parsed.summary || '').trim(),
          });
        } catch {
          // Ignore unreadable note
        }
      }
    }
  };
  walk(resolvedDir);
  return out;
}

/**
 * Loads canonical AnyMath topics from `scripts/lessons/curriculum-5-11.json`,
 * optional `content/notes/` lesson frontmatter, and optional `starter-bank.json`,
 * indexing stems and metadata for fast mapping.
 */
export function loadTopicCatalog(options: LoadTopicCatalogOptions = {}): TopicCatalog {
  const curriculumPath = path.resolve(options.curriculumPath || DEFAULT_CURRICULUM_PATH);
  const starterKey = options.starterBankPath === null ? 'none' : (options.starterBankPath || 'auto');
  const notesKey = options.notesDir === null ? 'none' : (options.notesDir || 'auto');
  const cacheKey = `${curriculumPath}::${starterKey}::${notesKey}`;
  const cached = catalogCache.get(cacheKey);
  if (cached) return cached;

  const manifest = loadCurriculum(curriculumPath);
  const byTopic = new Map<
    string,
    {
      topic: string;
      grades: Set<number>;
      subjects: Set<string>;
      keywords: Set<string>;
      stems: Map<string, number>;
      source: 'curriculum' | 'starter_bank' | 'both';
    }
  >();

  const addStems = (target: Map<string, number>, text: string, weight: number): void => {
    for (const stem of tokenizeStems(text)) {
      target.set(stem, Math.max(target.get(stem) ?? 0, weight));
    }
  };

  for (const lesson of manifest.lessons) {
    const cleanTopic = sanitizeTopicLabel(lesson.topic);
    if (!cleanTopic) continue;
    let acc = byTopic.get(cleanTopic);
    if (!acc) {
      acc = {
        topic: cleanTopic,
        grades: new Set<number>(),
        subjects: new Set<string>(),
        keywords: new Set<string>(),
        stems: new Map<string, number>(),
        source: 'curriculum',
      };
      addStems(acc.stems, cleanTopic, 3.0);
      byTopic.set(cleanTopic, acc);
    }
    if (Number.isInteger(lesson.grade)) acc.grades.add(lesson.grade);
    if (lesson.subject?.trim()) acc.subjects.add(lesson.subject.trim());
    addStems(acc.stems, lesson.title, 2.0);
    addStems(acc.stems, lesson.summary, 1.0);
    for (const kw of lesson.keywords || []) {
      const cleanKw = normalizeRussianText(kw);
      if (cleanKw) acc.keywords.add(cleanKw);
      addStems(acc.stems, kw, 2.4);
    }
  }

  const UMBRELLA_EXAM_TOPICS = new Set([
    'Подготовка к ОГЭ: первая часть',
    'ЕГЭ Профиль: первая часть и №13',
    'ЕГЭ Базовый уровень',
  ]);
  for (const note of tryLoadNoteTopics(options.notesDir)) {
    let acc = byTopic.get(note.topic);
    if (!acc) {
      acc = {
        topic: note.topic,
        grades: new Set<number>(),
        subjects: new Set<string>(),
        keywords: new Set<string>([normalizeRussianText(note.topic)]),
        stems: new Map<string, number>(),
        source: 'curriculum',
      };
      addStems(acc.stems, note.topic, 3.0);
      byTopic.set(note.topic, acc);
    }
    if (note.grade !== null) acc.grades.add(note.grade);
    if (note.subject) acc.subjects.add(note.subject);
    if (!UMBRELLA_EXAM_TOPICS.has(note.topic)) {
      if (note.title) addStems(acc.stems, note.title, 2.0);
      if (note.summary) addStems(acc.stems, note.summary, 1.0);
    }
  }

  const hasCurriculumTopics = byTopic.size > 0;
  for (const sbTopic of tryLoadStarterBankTopics(options.starterBankPath)) {
    const existing = byTopic.get(sbTopic);
    if (existing) {
      existing.source = 'both';
    } else if (!hasCurriculumTopics) {
      const stems = new Map<string, number>();
      addStems(stems, sbTopic, 3.0);
      const subjects = new Set<string>();
      const grades = new Set<number>();
      if (/геометр|треугольник|площад/iu.test(sbTopic)) {
        subjects.add('Геометрия');
        grades.add(7);
        grades.add(8);
        grades.add(9);
      } else if (/дроб|процент|пропорц/iu.test(sbTopic)) {
        subjects.add('Математика');
        grades.add(5);
        grades.add(6);
      } else {
        subjects.add('Алгебра');
        grades.add(7);
        grades.add(8);
        grades.add(9);
      }
      byTopic.set(sbTopic, {
        topic: sbTopic,
        grades,
        subjects,
        keywords: new Set([normalizeRussianText(sbTopic)]),
        stems,
        source: 'starter_bank',
      });
    }
  }

  const entries: CanonicalTopicEntry[] = [];
  const stemDocFreq = new Map<string, number>();

  for (const acc of byTopic.values()) {
    for (const stem of acc.stems.keys()) {
      stemDocFreq.set(stem, (stemDocFreq.get(stem) ?? 0) + 1);
    }
    entries.push({
      topic: acc.topic,
      normalizedTopic: normalizeRussianText(acc.topic),
      grades: [...acc.grades].sort((a, b) => a - b),
      subjects: [...acc.subjects],
      keywords: [...acc.keywords],
      stems: acc.stems,
      source: acc.source,
    });
  }

  const catalog: TopicCatalog = {
    entries,
    topics: entries.map((e) => e.topic),
    stemDocFreq,
  };
  catalogCache.set(cacheKey, catalog);
  return catalog;
}

/**
 * Returns the full deduplicated list of canonical AnyMath topics (<= 60 chars, no `!`, no emoji).
 */
export function listCanonicalTopics(options: LoadTopicCatalogOptions = {}): string[] {
  return [...loadTopicCatalog(options).topics];
}

function resolveFallbackTopic(
  grade: number | null,
  subjectBucket: string,
  catalog: TopicCatalog,
): string {
  const byName = new Set(catalog.topics);
  const pick = (preferred: string, backup: string): string =>
    byName.has(preferred) ? preferred : byName.has(backup) ? backup : catalog.topics[0] || 'Выражения и уравнения';

  if (subjectBucket === 'geometry') {
    if (grade !== null && grade >= 10) return pick('Введение в стереометрию', 'Треугольники');
    if (grade === 5 || grade === 6) return pick('Наглядная геометрия', 'Начальные геометрические сведения');
    return pick('Треугольники', 'Начальные геометрические сведения');
  }
  if (subjectBucket === 'probstat') {
    if (grade !== null && grade >= 10) return pick('Комбинаторика и бином Ньютона', 'Комбинаторика и вероятность');
    return pick('Комбинаторика и вероятность', 'Описательная статистика');
  }
  if (grade === 5) return pick('Действия с натуральными числами', 'Обыкновенные дроби');
  if (grade === 6) return pick('Рациональные числа', 'Обыкновенные дроби');
  if (grade === 7) return pick('Выражения и линейные уравнения', 'Многочлены и разложение на множители');
  if (grade === 8) return pick('Квадратные уравнения', 'Рациональные дроби');
  if (grade === 9) return pick('Уравнения и системы', 'Функции и квадратный трёхчлен');
  if (grade === 10) return pick('Корни, степени и иррациональные уравнения', 'Тригонометрические выражения и формулы');
  if (grade === 11) return pick('Уравнения и неравенства повышенного уровня', 'Производная и исследование функций');
  return pick('Выражения и уравнения', 'Рациональные числа');
}

/**
 * Maps `(grade, subject, topic_hint, prompt)` to the best canonical AnyMath topic string
 * (`<= 60` chars, zero `!`, zero emoji).
 */
export function mapToCanonicalTopic(
  input: TopicMappingInput,
  options: LoadTopicCatalogOptions = {},
): string {
  const catalog = loadTopicCatalog(options);
  if (catalog.entries.length === 0) {
    return sanitizeTopicLabel(input.topic_hint || '') || 'Выражения и уравнения';
  }

  const grades = new Set<number>();
  if (typeof input.grade === 'number' && Number.isInteger(input.grade)) {
    grades.add(input.grade);
  }
  if (Array.isArray(input.grades)) {
    for (const g of input.grades) {
      if (Number.isInteger(g)) grades.add(g);
    }
  }
  const primaryGrade = grades.size > 0 ? Math.min(...grades) : null;
  const subjectBucket = normalizeSubjectBucket(input.subject, input.exam);

  const hintRaw = String(input.topic_hint || '').trim();
  const promptRaw = String(input.prompt || '').trim();
  const hintNorm = normalizeTopicHint(hintRaw);
  const promptNorm = normalizeRussianText(promptRaw);
  const combinedRaw = `${hintRaw} ${promptRaw}`.trim();
  const examThemeNum = extractExamThemeNumber(input.source_ref);
  const catalogTopicSet = new Set(catalog.topics);

  // Authoritative exam-number routing for explicit OGE / EGE SdamGIA tasks
  if (subjectBucket === 'oge' && examThemeNum !== null) {
    if (examThemeNum >= 23 && examThemeNum <= 25 && catalogTopicSet.has('Геометрия второй части ОГЭ (№23–25)')) {
      return 'Геометрия второй части ОГЭ (№23–25)';
    }
    if (examThemeNum >= 20 && examThemeNum <= 22 && catalogTopicSet.has('Алгебра второй части ОГЭ (№20–22)')) {
      return 'Алгебра второй части ОГЭ (№20–22)';
    }
    if (examThemeNum >= 1 && examThemeNum <= 5 && catalogTopicSet.has('Практические задачи ОГЭ (№1–5)')) {
      return 'Практические задачи ОГЭ (№1–5)';
    }
  }

  if (subjectBucket === 'egeb' && catalogTopicSet.has('ЕГЭ Базовый уровень')) {
    if (
      EGE_BAZA_HINT_RE.test(hintRaw) ||
      EGE_BAZA_PROMPT_RE.test(promptRaw) ||
      (examThemeNum !== null && (examThemeNum === 18 || examThemeNum === 19 || examThemeNum === 20 || examThemeNum === 21))
    ) {
      return 'ЕГЭ Базовый уровень';
    }
  }

  if (subjectBucket === 'ege' && examThemeNum !== null && catalogTopicSet.has('ЕГЭ Профиль: первая часть и №13')) {
    // Authentic EGE Profile Part 1 (#1, #2, #3, #6, #9) route into `ЕГЭ Профиль: первая часть и №13`;
    // keep #4/#5 probability, #7 expressions, #8/#11/#12 calculus, #13 trig, #14-#19 part 2 routed to their rich domain topics
    if (examThemeNum === 1 || examThemeNum === 2 || examThemeNum === 3 || examThemeNum === 6 || examThemeNum === 9) {
      return 'ЕГЭ Профиль: первая часть и №13';
    }
  }

  // Fast path: exact match on canonical topic name (case & ё-insensitive)
  if (hintNorm) {
    const exact = catalog.entries.find((e) => e.normalizedTopic === hintNorm);
    if (exact) return exact.topic;
  }

  const hintStems = new Set(tokenizeStems(hintRaw));
  const promptStems = new Set(tokenizeStems(promptRaw));
  const totalDocs = Math.max(1, catalog.entries.length);

  // Precompute concept boosts from regex rules
  const conceptBoosts = new Map<string, number>();
  for (const rule of CONCEPT_BOOST_RULES) {
    const hintHit = hintRaw ? rule.pattern.test(hintRaw) : false;
    const promptHit = promptRaw ? rule.pattern.test(promptRaw) : false;
    if (!hintHit && !promptHit) continue;
    const boost = hintHit && promptHit ? rule.weight * 1.4 : hintHit ? rule.weight * 1.15 : rule.weight * 0.75;
    for (let i = 0; i < rule.topics.length; i += 1) {
      const topicName = rule.topics[i];
      const rankFactor = i === 0 ? 1 : i === 1 ? 0.85 : 0.72;
      conceptBoosts.set(topicName, (conceptBoosts.get(topicName) ?? 0) + boost * rankFactor);
    }
  }

  let bestEntry: CanonicalTopicEntry | null = null;
  let bestScore = -Infinity;
  let bestLexicalScore = 0;

  for (const entry of catalog.entries) {
    // Strictly isolate exam-specific tracks so unrelated tasks never leak into them
    if (entry.topic === 'Подготовка к ОГЭ: первая часть' && subjectBucket !== 'oge') {
      continue;
    }
    if (entry.topic === 'Геометрия второй части ОГЭ (№23–25)' && subjectBucket !== 'oge') {
      continue;
    }
    if (
      entry.topic === 'Геометрия второй части ОГЭ (№23–25)' &&
      subjectBucket === 'oge' &&
      ((examThemeNum !== null && examThemeNum < 23) || /(?:^|\s)Тип\s+Д\d/iu.test(input.source_ref || ''))
    ) {
      continue;
    }
    if (entry.topic === 'Алгебра второй части ОГЭ (№20–22)' && subjectBucket !== 'oge') {
      continue;
    }
    if (entry.topic === 'Практические задачи ОГЭ (№1–5)' && subjectBucket !== 'oge') {
      continue;
    }
    if (entry.topic === 'ЕГЭ Базовый уровень' && subjectBucket !== 'egeb') {
      continue;
    }
    if (
      entry.topic === 'ЕГЭ Профиль: первая часть и №13' &&
      (subjectBucket !== 'ege' || (examThemeNum !== null && examThemeNum >= 14))
    ) {
      continue;
    }

    let lexicalScore = 0;

    // 1. Substring match between topic_hint and canonical topic
    if (hintNorm && hintNorm.length >= 4) {
      if (hintNorm.includes(entry.normalizedTopic) || entry.normalizedTopic.includes(hintNorm)) {
        lexicalScore += 38;
      }
    }

    // 2. Multi-word keyword phrase matches
    for (const kw of entry.keywords) {
      if (kw.length < 4) continue;
      if (hintNorm && hintNorm.includes(kw)) {
        lexicalScore += kw.includes(' ') ? 18 : 9;
      } else if (promptNorm && promptNorm.includes(kw)) {
        lexicalScore += kw.includes(' ') ? 9 : 4;
      }
    }

    // 3. IDF-weighted stem overlap for topic_hint (3.5x) and prompt (1.0x)
    for (const stem of hintStems) {
      const w = entry.stems.get(stem);
      if (w !== undefined) {
        const df = catalog.stemDocFreq.get(stem) ?? 1;
        const idf = Math.log(1 + totalDocs / df);
        lexicalScore += 3.5 * w * idf;
      }
    }
    for (const stem of promptStems) {
      if (hintStems.has(stem)) continue;
      const w = entry.stems.get(stem);
      if (w !== undefined) {
        const df = catalog.stemDocFreq.get(stem) ?? 1;
        const idf = Math.log(1 + totalDocs / df);
        lexicalScore += 1.0 * w * idf;
      }
    }

    // 4. Domain concept boosts
    lexicalScore += conceptBoosts.get(entry.topic) ?? 0;

    let totalScore = lexicalScore;

    // 5. Subject alignment
    const buckets = entrySubjectBuckets(entry.subjects);
    if (subjectBucket) {
      if (subjectBucket === 'geometry') {
        if (buckets.has('geometry')) totalScore += 18;
        else if (entry.topic === 'Наглядная геометрия') totalScore += 10;
        else totalScore -= 10;
      } else if (subjectBucket === 'probstat') {
        if (buckets.has('probstat')) totalScore += 18;
        else if (entry.topic === 'Таблицы и комбинаторика') totalScore += 10;
        else totalScore -= 10;
      } else if (subjectBucket === 'algebra') {
        if (buckets.has('algebra')) totalScore += 10;
        else if (buckets.has('math')) totalScore += 2;
        else if (buckets.has('geometry') || buckets.has('probstat')) totalScore -= 8;
      } else if (subjectBucket === 'math') {
        if (buckets.has('math')) totalScore += 10;
        else if (buckets.has('algebra')) totalScore += 3;
      } else if (subjectBucket === 'oge') {
        if (entry.grades.some((g) => g >= 7 && g <= 9)) totalScore += 6;
        if (buckets.has('oge') && /огэ|план|участк|шины|листы|тариф|печк/iu.test(combinedRaw)) {
          totalScore += 14;
        }
        if (
          entry.topic === 'Подготовка к ОГЭ: первая часть' &&
          /^(?:разные задачи|анализ геометрических высказываний|числа)$/iu.test(hintRaw)
        ) {
          totalScore += 28;
        }
      } else if (subjectBucket === 'ege' || subjectBucket === 'egeb') {
        if (entry.grades.some((g) => g >= 10 && g <= 11)) totalScore += 5;
        if (
          subjectBucket === 'ege' &&
          entry.topic === 'ЕГЭ Профиль: первая часть и №13' &&
          /сложн\p{L}*\s+тригонометрическ\p{L}*\s+уравнен|тригонометрическ\p{L}*\s+уравнен\p{L}*,\s*(?:разложен|сводим|исследован)/iu.test(
            hintRaw,
          )
        ) {
          totalScore += 24;
        }
      }
    }

    // 6. Grade proximity
    if (grades.size > 0 && entry.grades.length > 0) {
      let minDist = Infinity;
      for (const g of grades) {
        for (const eg of entry.grades) {
          const dist = Math.abs(g - eg);
          if (dist < minDist) minDist = dist;
        }
      }
      if (minDist === 0) totalScore += 11;
      else if (minDist === 1) totalScore += 4;
      else if (minDist >= 3) totalScore -= 12;
      else if (minDist === 2) totalScore -= 3;
    }

    // 7. Gentle preference for curriculum-backed topics on ties
    if (entry.source === 'curriculum' || entry.source === 'both') {
      totalScore += 2.5;
    }

    if (totalScore > bestScore) {
      bestScore = totalScore;
      bestLexicalScore = lexicalScore;
      bestEntry = entry;
    }
  }

  if (!bestEntry || bestLexicalScore < 4) {
    return sanitizeTopicLabel(resolveFallbackTopic(primaryGrade, subjectBucket, catalog));
  }

  return sanitizeTopicLabel(bestEntry.topic);
}
