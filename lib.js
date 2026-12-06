import { expressionsEquivalent, parseExpression } from './src/math/expression.js';

const text = (x, max = 1000) => typeof x === 'string' && x.trim().length > 0 && x.length <= max;
const FRACTION_RE = /^(-?\d+)\s*\/\s*(-?\d+)$/;
const LEAF_TYPES = new Set(['choice', 'number', 'fraction', 'open', 'expression']);
const MAX_NUMBER_LEN = 24;
const MAX_PROMPT_LEN = 2000;
const MAX_TOP_QUESTIONS = 100;
const MAX_SUBQUESTIONS = 50;
const MAX_TOTAL_LEAVES = 200;
const SUB_LETTERS = [
  'а', 'б', 'в', 'г', 'д', 'е', 'ж', 'з', 'и', 'к',
  'л', 'м', 'н', 'о', 'п', 'р', 'с', 'т', 'у', 'ф',
];

function cleanNumber(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function defaultSubNumber(index) {
  return SUB_LETTERS[index] ?? String(index + 1);
}

export function isQuestionGroup(q) {
  return Boolean(q && typeof q === 'object' && (q.type === 'group' || Array.isArray(q.subquestions)));
}

export function formatFullQuestionNumber(parentNumber, subNumber) {
  const parent = cleanNumber(parentNumber);
  const sub = cleanNumber(subNumber);
  if (!parent) return sub;
  if (!sub) return parent;
  if (sub.startsWith(parent)) return sub;
  if (/^[a-zA-Zа-яА-ЯёЁ]+\)?\*?$/.test(sub)) return `${parent}${sub}`;
  if (/^\d+\)?\*?$/.test(sub)) return `${parent}.${sub}`;
  return `${parent} ${sub}`;
}

export function flattenQuestions(homeworkOrQuestions) {
  const list = Array.isArray(homeworkOrQuestions)
    ? homeworkOrQuestions
    : Array.isArray(homeworkOrQuestions?.questions)
      ? homeworkOrQuestions.questions
      : [];
  const out = [];
  for (let i = 0; i < list.length; i += 1) {
    const q = list[i];
    if (!q || typeof q !== 'object') continue;
    const topNum = cleanNumber(q.number) || String(i + 1);
    if (isQuestionGroup(q)) {
      const subs = Array.isArray(q.subquestions) ? q.subquestions : [];
      const parentTopic = typeof q.topic === 'string' && q.topic.trim() ? q.topic.trim() : undefined;
      const parentHint = typeof q.hint === 'string' && q.hint.trim() ? q.hint.trim() : undefined;
      for (let j = 0; j < subs.length; j += 1) {
        const sub = subs[j];
        if (!sub || typeof sub !== 'object') continue;
        const subNum = cleanNumber(sub.number) || defaultSubNumber(j);
        const ownTopic = typeof sub.topic === 'string' && sub.topic.trim() ? sub.topic.trim() : undefined;
        const effectiveTopic = ownTopic || parentTopic;
        out.push({
          ...sub,
          ...(effectiveTopic ? { topic: effectiveTopic } : {}),
          number: subNum,
          displayNumber: formatFullQuestionNumber(topNum, subNum),
          parentId: q.id,
          parentNumber: topNum,
          parentPrompt: q.prompt,
          ...(parentHint ? { parentHint } : {}),
        });
      }
    } else {
      const existingDisplay = cleanNumber(q.displayNumber);
      out.push({
        ...q,
        number: topNum,
        displayNumber: q.parentId && existingDisplay ? existingDisplay : topNum,
      });
    }
  }
  return out;
}

export function knownQuestionIds(hw) {
  return new Set(flattenQuestions(hw).map((q) => q.id));
}

export function knownHintIds(hw) {
  const list = Array.isArray(hw?.questions) ? hw.questions : [];
  const ids = new Set();
  for (const q of list) {
    if (!q || typeof q !== 'object') continue;
    if (typeof q.id === 'string') ids.add(q.id);
    if (isQuestionGroup(q) && Array.isArray(q.subquestions)) {
      for (const sub of q.subquestions) {
        if (sub && typeof sub.id === 'string') ids.add(sub.id);
      }
    }
  }
  return ids;
}

function parseFraction(value) {
  const m = typeof value === 'string' ? FRACTION_RE.exec(value) : null;
  if (!m) return null;
  const numerator = Number(m[1]);
  const denominator = Number(m[2]);
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator) || denominator === 0) return null;
  return { numerator, denominator };
}

function validateLeafQuestion(q, ids) {
  if (!q || !text(q.id, 80) || ids.has(q.id) || !text(q.prompt, MAX_PROMPT_LEN) || !LEAF_TYPES.has(q.type)) {
    return 'Проверьте id, условие и тип задания';
  }
  ids.add(q.id);
  if (q.number !== undefined && (typeof q.number !== 'string' || q.number.trim().length > MAX_NUMBER_LEN)) {
    return 'Номер задания должен быть строкой до 24 символов';
  }
  if (q.topic !== undefined && (typeof q.topic !== 'string' || q.topic.trim().length > 60)) {
    return 'Проверьте тему задания';
  }
  if (q.hint !== undefined && typeof q.hint !== 'string') {
    return 'Подсказка должна быть текстом';
  }
  if (q.maxPoints !== undefined && (!Number.isInteger(q.maxPoints) || q.maxPoints < 1 || q.maxPoints > 100)) {
    return 'Максимум баллов должен быть целым числом от 1 до 100';
  }
  if (q.type === 'number' && (typeof q.answer !== 'number' || !Number.isFinite(q.answer))) {
    return 'Для числового задания укажите правильный ответ числом';
  }
  if (q.type === 'fraction' && !parseFraction(q.answer)) {
    return 'Для дробного задания укажите ответ вида 1/2';
  }
  if (
    q.type === 'choice' &&
    (
      !Array.isArray(q.options) ||
      q.options.length < 2 ||
      q.options.length > 10 ||
      q.options.some(x => !text(x, 300)) ||
      new Set(q.options).size !== q.options.length ||
      !q.options.includes(q.answer)
    )
  ) {
    return 'У выбора должны быть разные варианты и ответ из списка';
  }
  if (q.type === 'open') {
    if (q.answer !== undefined && (typeof q.answer !== 'string' || q.answer.length > 4000)) {
      return 'Для развёрнутого задания эталонный ответ должен быть текстом до 4000 символов';
    }
    if (q.rubric !== undefined && (typeof q.rubric !== 'string' || q.rubric.length > 2000)) {
      return 'Критерии проверки должны быть текстом до 2000 символов';
    }
  }
  if (q.type === 'expression') {
    const expected = typeof q.answer === 'string' ? q.answer : q.correct;
    if (
      typeof expected !== 'string' ||
      !expected.trim() ||
      expected.length > 500 ||
      !parseExpression(expected).ok
    ) {
      return 'Для алгебраического задания укажите корректное эталонное выражение';
    }
    if (
      q.placeholder !== undefined &&
      (typeof q.placeholder !== 'string' || q.placeholder.length > 160)
    ) {
      return 'Подсказка ввода должна быть текстом до 160 символов';
    }
    if (
      q.variables !== undefined &&
      (!Array.isArray(q.variables) ||
        q.variables.length > 12 ||
        q.variables.some((v) => typeof v !== 'string' || !v.trim() || v.trim().length > 16))
    ) {
      return 'Список переменных должен быть массивом коротких строк';
    }
  }
  return null;
}

export function validateHomework(h) {
  if (!h || !text(h.title, 160) || !Array.isArray(h.questions) || h.questions.length < 1 || h.questions.length > MAX_TOP_QUESTIONS) {
    return 'Нужны название и от 1 до 100 заданий';
  }
  const ids = new Set();
  let totalLeaves = 0;
  for (const q of h.questions) {
    if (isQuestionGroup(q)) {
      if (q.type !== undefined && q.type !== 'group') {
        return 'Группа с подзаданиями должна иметь тип group или не указывать тип';
      }
      if (!text(q.id, 80) || ids.has(q.id) || !text(q.prompt, MAX_PROMPT_LEN)) {
        return 'Проверьте id и общее условие группы заданий';
      }
      ids.add(q.id);
      if (q.number !== undefined && (typeof q.number !== 'string' || q.number.trim().length > MAX_NUMBER_LEN)) {
        return 'Номер задания должен быть строкой до 24 символов';
      }
      if (q.topic !== undefined && (typeof q.topic !== 'string' || q.topic.trim().length > 60)) {
        return 'Проверьте тему задания';
      }
      if (q.hint !== undefined && typeof q.hint !== 'string') {
        return 'Подсказка должна быть текстом';
      }
      if (!Array.isArray(q.subquestions) || q.subquestions.length < 1 || q.subquestions.length > MAX_SUBQUESTIONS) {
        return 'В группе должно быть от 1 до 50 подзаданий';
      }
      for (const sub of q.subquestions) {
        if (isQuestionGroup(sub)) {
          return 'Вложенные группы подзаданий не поддерживаются';
        }
        const subErr = validateLeafQuestion(sub, ids);
        if (subErr) return subErr;
        totalLeaves += 1;
      }
    } else {
      const leafErr = validateLeafQuestion(q, ids);
      if (leafErr) return leafErr;
      totalLeaves += 1;
    }
  }
  if (totalLeaves < 1 || totalLeaves > MAX_TOTAL_LEAVES) {
    return 'В работе должно быть от 1 до 200 заданий с учётом подзаданий';
  }
  return null;
}

function sanitizeLeaf(q, includeAnswers) {
  const { id, type, prompt, options, topic, hint, maxPoints, placeholder, variables, number, answer } = q;
  const cleanNum = cleanNumber(number);
  const cleanVariables = Array.isArray(variables)
    ? variables
        .filter((v) => typeof v === 'string' && v.trim())
        .map((v) => v.trim())
    : [];
  return {
    id,
    type,
    prompt,
    ...(cleanNum ? { number: cleanNum } : {}),
    ...(options ? { options } : {}),
    ...(typeof topic === 'string' && topic.trim() ? { topic: topic.trim() } : {}),
    ...(hint ? { hint } : {}),
    ...(Number.isInteger(maxPoints) ? { maxPoints } : {}),
    ...(typeof placeholder === 'string' && placeholder.trim() ? { placeholder: placeholder.trim() } : {}),
    ...(cleanVariables.length > 0 ? { variables: cleanVariables } : {}),
    ...(includeAnswers && answer !== undefined ? { answer } : {}),
  };
}

export function sanitizeHomework(h, { includeAnswers = false } = {}) {
  return {
    title: h.title,
    description: typeof h.description === 'string' ? h.description : '',
    questions: (Array.isArray(h.questions) ? h.questions : []).map((q) => {
      if (isQuestionGroup(q)) {
        const cleanNum = cleanNumber(q.number);
        const topic = typeof q.topic === 'string' && q.topic.trim() ? q.topic.trim() : '';
        return {
          id: q.id,
          type: 'group',
          prompt: q.prompt,
          ...(cleanNum ? { number: cleanNum } : {}),
          ...(topic ? { topic } : {}),
          ...(q.hint ? { hint: q.hint } : {}),
          subquestions: (Array.isArray(q.subquestions) ? q.subquestions : []).map((sub) =>
            sanitizeLeaf(sub, includeAnswers),
          ),
        };
      }
      return sanitizeLeaf(q, includeAnswers);
    }),
  };
}

export function grade(h, answers, skipped = []) {
  if (!Array.isArray(skipped)) return { error: 'Некорректные данные' };
  const questions = flattenQuestions(h);
  const known = new Set(questions.map(q => q.id));
  const skip = [...new Set(skipped.filter(id => typeof id === 'string' && known.has(id)))];
  const skipSet = new Set(skip);
  const clean = {};
  const results = {};

  for (const q of questions) {
    if (skipSet.has(q.id)) {
      results[q.id] = null;
      continue;
    }
    const value = answers?.[q.id];
    if (q.type === 'open') {
      if (value === undefined || value === null) {
        return { error: 'Ответьте на все задания перед отправкой' };
      }
      if (typeof value !== 'string' || value.length > 10000) {
        return { error: 'Текстовый ответ должен быть строкой до 10000 символов' };
      }
      clean[q.id] = value.trim();
      results[q.id] = null;
      continue;
    }
    if (value === undefined || value === null || value === '') {
      return { error: 'Ответьте на все задания перед отправкой' };
    }
    if (q.type === 'choice') {
      if (typeof value !== 'string' || !Array.isArray(q.options) || !q.options.includes(value)) {
        return { error: 'Выберите один из предложенных вариантов' };
      }
      clean[q.id] = value;
      results[q.id] = value === q.answer;
    } else if (q.type === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return { error: 'Введите число в каждом числовом задании' };
      }
      clean[q.id] = value;
      results[q.id] = Math.abs(value - q.answer) <= 1e-8;
    } else if (q.type === 'expression') {
      if (typeof value !== 'string' || value.length > 500) {
        return { error: 'Введите математическое выражение до 500 символов' };
      }
      const trimmed = value.trim();
      if (!trimmed) {
        return { error: 'Ответьте на все задания перед отправкой' };
      }
      const expected = typeof q.answer === 'string' ? q.answer : q.correct;
      clean[q.id] = trimmed;
      results[q.id] =
        typeof expected === 'string' ? expressionsEquivalent(trimmed, expected) : false;
    } else {
      const numerator = value && typeof value === 'object' ? value.numerator : undefined;
      const denominator = value && typeof value === 'object' ? value.denominator : undefined;
      if (
        typeof value !== 'object' ||
        Array.isArray(value) ||
        !Number.isSafeInteger(numerator) ||
        !Number.isSafeInteger(denominator) ||
        denominator === 0
      ) {
        return { error: 'Введите дробь: целые числитель и знаменатель, знаменатель не 0' };
      }
      const correct = parseFraction(q.answer);
      if (!correct) return { error: 'Для дробного задания укажите ответ вида 1/2' };
      clean[q.id] = { numerator, denominator };
      results[q.id] = BigInt(numerator) * BigInt(correct.denominator) === BigInt(correct.numerator) * BigInt(denominator);
    }
  }
  return { answers: clean, results, skipped: skip };
}

export function validateNote(n) {
  if (!n || typeof n !== 'object' || Array.isArray(n)) return 'Некорректные данные';
  if (typeof n.title !== 'string' || !n.title.trim() || n.title.trim().length > 160) {
    return 'Укажите название конспекта до 160 символов';
  }
  if (n.topic !== undefined && (typeof n.topic !== 'string' || n.topic.trim().length > 60)) {
    return 'Тема должна быть строкой до 60 символов';
  }
  if (n.summary !== undefined && (typeof n.summary !== 'string' || n.summary.trim().length > 300)) {
    return 'Краткое описание должно быть до 300 символов';
  }
  if (n.order !== undefined && n.order !== null && (typeof n.order !== 'number' || !Number.isFinite(n.order) || Math.abs(n.order) > 100000)) {
    return 'Порядок должен быть числом от -100000 до 100000';
  }
  if (typeof n.content !== 'string' || !n.content.trim()) return 'Добавьте текст конспекта';
  if (n.content.length > 40000) return 'Текст конспекта слишком длинный';
  return null;
}

export function normalizeNote(n) {
  return {
    title: n.title.trim(),
    topic: typeof n.topic === 'string' ? n.topic.trim() : '',
    summary: typeof n.summary === 'string' ? n.summary.trim() : '',
    order: typeof n.order === 'number' && Number.isFinite(n.order) ? Math.trunc(n.order) : null,
    content: n.content.replace(/\r\n?/g, '\n').trim(),
  };
}
