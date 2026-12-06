const text = (x, max = 1000) => typeof x === 'string' && x.trim().length > 0 && x.length <= max;
const FRACTION_RE = /^(-?\d+)\s*\/\s*(-?\d+)$/;

function parseFraction(value) {
  const m = typeof value === 'string' ? FRACTION_RE.exec(value) : null;
  if (!m) return null;
  const numerator = Number(m[1]);
  const denominator = Number(m[2]);
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator) || denominator === 0) return null;
  return { numerator, denominator };
}

export function validateHomework(h) {
  if (!h || !text(h.title, 160) || !Array.isArray(h.questions) || h.questions.length < 1 || h.questions.length > 100) {
    return 'Нужны название и от 1 до 100 заданий';
  }
  const ids = new Set();
  for (const q of h.questions) {
    if (!q || !text(q.id, 80) || ids.has(q.id) || !text(q.prompt) || !['choice', 'number', 'fraction', 'open'].includes(q.type)) {
      return 'Проверьте id, условие и тип задания';
    }
    ids.add(q.id);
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
  }
  return null;
}

export function sanitizeHomework(h) {
  return {
    title: h.title,
    description: typeof h.description === 'string' ? h.description : '',
    questions: h.questions.map(({ id, type, prompt, options, topic, hint, maxPoints }) => ({
      id,
      type,
      prompt,
      ...(options ? { options } : {}),
      ...(typeof topic === 'string' && topic.trim() ? { topic: topic.trim() } : {}),
      ...(hint ? { hint } : {}),
      ...(Number.isInteger(maxPoints) ? { maxPoints } : {}),
    })),
  };
}

export function grade(h, answers, skipped = []) {
  if (!Array.isArray(skipped)) return { error: 'Некорректные данные' };
  const known = new Set(h.questions.map(q => q.id));
  const skip = [...new Set(skipped.filter(id => typeof id === 'string' && known.has(id)))];
  const skipSet = new Set(skip);
  const clean = {};
  const results = {};

  for (const q of h.questions) {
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
