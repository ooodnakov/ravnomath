import { TOPIC_FALLBACK } from '../format';
import { countMarkdownSections, formatNoteMarkdown, slugifyFilename } from '../../shared/math/frontmatter';
import type { Note, NoteInput } from '../types';

export interface SnippetAction {
  label: string;
  title: string;
  before: string;
  after?: string;
  placeholder: string;
  block?: boolean;
}

export const BOLD_SNIPPET: SnippetAction = {
  label: 'Жирный',
  title: 'Выделить полужирным (Ctrl+B)',
  before: '**',
  after: '**',
  placeholder: 'важная мысль',
};

export const SNIPPETS: SnippetAction[] = [
  {
    label: 'Заголовок',
    title: 'Вставить подзаголовок',
    before: '## ',
    placeholder: 'Название раздела',
    block: true,
  },
  BOLD_SNIPPET,
  {
    label: 'Список',
    title: 'Вставить маркированный список',
    before: '- ',
    placeholder: 'Пункт списка',
    block: true,
  },
  {
    label: 'Правило',
    title: 'Вставить блок правила',
    before: '> **Правило.** ',
    placeholder: 'Сформулируйте правило',
    block: true,
  },
  {
    label: 'Пример',
    title: 'Вставить блок примера',
    before: '> **Пример.** ',
    placeholder: 'Разбор примера',
    block: true,
  },
  {
    label: 'Важно',
    title: 'Вставить блок важного замечания',
    before: '> **Важно.** ',
    placeholder: 'Обратите внимание на это условие',
    block: true,
  },
  {
    label: 'Формула',
    title: 'Вставить строчную формулу KaTeX',
    before: '$',
    after: '$',
    placeholder: '\\frac{a}{b}',
  },
  {
    label: 'Блок формулы',
    title: 'Вставить вынесенную формулу KaTeX',
    before: '$$\n',
    after: '\n$$',
    placeholder: 'a^2 + b^2 = c^2',
    block: true,
  },
  {
    label: 'Таблица',
    title: 'Вставить таблицу Markdown',
    before: '| Показатель | Значение |\n| :--- | :---: |\n| ',
    after: ' | $1$ |',
    placeholder: 'Пример',
    block: true,
  },
];

export function noteTopic(note: Note): string {
  const trimmed = note.topic.trim();
  return trimmed ? trimmed : TOPIC_FALLBACK;
}

export function countNoteSections(content: string): number {
  return countMarkdownSections(content);
}

export function emptyDraft(): NoteInput {
  return { title: '', topic: '', summary: '', grade: null, subject: '', content: '', textbooks: [] };
}

export function isMarkdownFile(file: File): boolean {
  return /\.(md|markdown)$/i.test(file.name) || file.type === 'text/markdown';
}

export function parseOrderInput(raw: string): { value: number | null; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { value: null };
  if (!/^-?\d+$/.test(trimmed)) {
    return { value: null, error: 'Укажите целое число от -100000 до 100000' };
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || Math.abs(parsed) > 100000) {
    return { value: null, error: 'Число от -100000 до 100000' };
  }
  return { value: parsed };
}

export function downloadNoteMarkdown(note: {
  id?: string;
  title: string;
  topic?: string;
  summary?: string;
  order?: number | null;
  grade?: number | null;
  subject?: string;
  content: string;
  textbooks?: ReadonlyArray<{ textbookId: string; section?: string; pages?: string }>;
}): void {
  const markdown = formatNoteMarkdown(note);
  const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${slugifyFilename(note.title)}.md`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function sortAdminNotes(list: Note[]): Note[] {
  return [...list].sort((a, b) => {
    const orderDiff = (a.order ?? 1000) - (b.order ?? 1000);
    if (orderDiff !== 0) return orderDiff;
    const timeA = Date.parse(a.updatedAt || a.createdAt || '');
    const timeB = Date.parse(b.updatedAt || b.createdAt || '');
    if (Number.isFinite(timeA) && Number.isFinite(timeB) && timeB !== timeA) {
      return timeB - timeA;
    }
    return a.title.localeCompare(b.title, 'ru');
  });
}

export function validateDraft(draft: NoteInput, orderInput?: string): Record<string, string> {
  const errors: Record<string, string> = {};
  const title = draft.title.trim();
  const topic = draft.topic.trim();
  const summary = draft.summary.trim();

  if (!title) errors.title = 'Укажите название урока';
  else if (title.length > 160) errors.title = 'Не больше 160 символов';

  if (topic.length > 60) errors.topic = 'Не больше 60 символов';
  if (summary.length > 300) errors.summary = 'Не больше 300 символов';

  if (
    draft.grade !== undefined &&
    draft.grade !== null &&
    (typeof draft.grade !== 'number' ||
      !Number.isInteger(draft.grade) ||
      draft.grade < 5 ||
      draft.grade > 11)
  ) {
    errors.grade = 'Выберите класс от 5 до 11';
  }
  if (typeof draft.subject === 'string' && draft.subject.trim().length > 80) {
    errors.subject = 'Не больше 80 символов';
  }

  if (orderInput !== undefined) {
    const parsedOrder = parseOrderInput(orderInput);
    if (parsedOrder.error) errors.order = parsedOrder.error;
  } else if (
    draft.order !== undefined &&
    draft.order !== null &&
    (typeof draft.order !== 'number' ||
      !Number.isFinite(draft.order) ||
      Math.abs(draft.order) > 100000)
  ) {
    errors.order = 'Число от -100000 до 100000';
  }

  if (!draft.content.trim()) errors.content = 'Добавьте текст урока';
  else if (draft.content.length > 40000) errors.content = 'Текст урока слишком длинный';

  if (draft.textbooks && draft.textbooks.length > 0) {
    if (draft.textbooks.length > 20) {
      errors.textbooks = 'К одному уроку можно привязать не более 20 учебников';
    } else {
      for (const ref of draft.textbooks) {
        const id = ref.textbookId.trim();
        if (!id || !/^[a-z0-9][a-z0-9_-]{0,79}$/.test(id)) {
          errors.textbooks =
            'Выберите учебник или укажите корректный идентификатор (латинские строчные буквы, цифры, дефис)';
          break;
        }
        if ((ref.section ?? '').trim().length > 200) {
          errors.textbooks = 'Раздел учебника не должен превышать 200 символов';
          break;
        }
        if ((ref.pages ?? '').trim().length > 80) {
          errors.textbooks = 'Поле страниц не должно превышать 80 символов';
          break;
        }
      }
    }
  }

  return errors;
}
