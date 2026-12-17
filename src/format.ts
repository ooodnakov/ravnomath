import type { AnswerValue, GrammaticalGender, SelfCheck } from './types';

const MONTHS = [
  'января',
  'февраля',
  'марта',
  'апреля',
  'мая',
  'июня',
  'июля',
  'августа',
  'сентября',
  'октября',
  'ноября',
  'декабря',
];

export const TOPIC_FALLBACK = 'Без темы';

const SELF_CHECK_BY_GENDER: Record<GrammaticalGender, Record<SelfCheck, string>> = {
  female: {
    alone: 'Сама',
    hint: 'С подсказкой',
    stuck: 'Не поняла',
  },
  male: {
    alone: 'Сам',
    hint: 'С подсказкой',
    stuck: 'Не понял',
  },
  neutral: {
    alone: 'Самостоятельно',
    hint: 'С подсказкой',
    stuck: 'Не получилось',
  },
};

export function selfCheckLabels(gender: GrammaticalGender = 'neutral'): Record<SelfCheck, string> {
  return SELF_CHECK_BY_GENDER[gender] ?? SELF_CHECK_BY_GENDER.neutral;
}

export const SELF_CHECK_LABELS: Record<SelfCheck, string> = selfCheckLabels('neutral');

export function plural(count: number, forms: [string, string, string]): string {
  const abs = Math.abs(count) % 100;
  const tail = abs % 10;
  if (abs > 10 && abs < 20) return forms[2];
  if (tail > 1 && tail < 5) return forms[1];
  if (tail === 1) return forms[0];
  return forms[2];
}

export function questionCountLabel(count: number): string {
  return `${count} ${plural(count, ['задание', 'задания', 'заданий'])}`;
}

export function noteCountLabel(count: number): string {
  return `${count} ${plural(count, ['урок', 'урока', 'уроков'])}`;
}

export function lessonNoteCountLabel(count: number): string {
  return `${count} ${plural(count, ['заметка', 'заметки', 'заметок'])}`;
}

export function sectionCountLabel(count: number): string {
  return `${count} ${plural(count, ['раздел', 'раздела', 'разделов'])}`;
}

export function textbookCountLabel(count: number): string {
  return `${count} ${plural(count, ['учебник', 'учебника', 'учебников'])}`;
}

export function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}

export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const time = date.toLocaleTimeString('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
  });
  return `${date.getDate()} ${MONTHS[date.getMonth()]}, ${time}`;
}

export function formatAnswer(value: AnswerValue | undefined): string {
  if (value === undefined || value === null || value === '') return 'нет ответа';
  if (Array.isArray(value)) {
    if (value.length === 0) return 'нет ответа';
    return value
      .map((item) => (typeof item === 'number' ? String(item).replace('.', ',') : String(item)))
      .join('; ');
  }
  if (typeof value === 'object') {
    if ('numerator' in value && 'denominator' in value) {
      return `${value.numerator}/${value.denominator}`;
    }
    const entries = Object.entries(value);
    if (entries.length === 0) return 'нет ответа';
    return entries.map(([k, v]) => `${k} → ${v}`).join('; ');
  }
  if (typeof value === 'number') {
    return String(value).replace('.', ',');
  }
  return String(value);
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 Б';
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} МБ`;
}

export function topicOf(question: { topic?: string }): string {
  const topic = question.topic?.trim();
  return topic ? topic : TOPIC_FALLBACK;
}
