import { Field } from '@base-ui/react/field';
import { Tabs } from '@base-ui/react/tabs';

export const EXAMPLE_HOMEWORK = {
  title: 'Пример домашней работы',
  description: 'Небольшая тренировка с подзаданиями и собственной нумерацией',
  questions: [
    {
      id: 'q1',
      number: '1.1',
      type: 'choice',
      topic: 'Дроби',
      prompt: 'Какая дробь больше?',
      options: ['$\\frac{3}{4}$', '$\\frac{2}{3}$'],
      answer: '$\\frac{3}{4}$',
      hint: 'Приведи дроби к общему знаменателю.',
    },
    {
      id: 'q2',
      number: '1.2',
      type: 'group',
      topic: 'Дроби и проценты',
      prompt: 'Представь дробь $\\frac{7}{20}$ в двух формах:',
      subquestions: [
        {
          id: 'q2a',
          number: 'а',
          type: 'number',
          prompt: 'В виде десятичного числа',
          answer: 0.35,
        },
        {
          id: 'q2b',
          number: 'б',
          type: 'number',
          prompt: 'В процентах (только число)',
          answer: 35,
        },
      ],
    },
  ],
};

export interface HomeworkJsonTabProps {
  uid: string;
  jsonText: string;
  jsonError: string | null;
  publishing: boolean;
  isEditing: boolean;
  submitLabel: string;
  onJsonChange: (value: string) => void;
  onPublish: () => void;
  onLoadExample: () => void;
  onCancel?: () => void;
}

export function HomeworkJsonTab({
  uid,
  jsonText,
  jsonError,
  publishing,
  isEditing,
  submitLabel,
  onJsonChange,
  onPublish,
  onLoadExample,
  onCancel,
}: HomeworkJsonTabProps) {
  return (
    <Tabs.Panel className="sheet editor-panel" value="json">
      <div className="editor-json">
        <Field.Root className="field">
          <Field.Label htmlFor={`${uid}-json`}>JSON работы</Field.Label>
          <textarea
            id={`${uid}-json`}
            className="textarea editor-json__area"
            value={jsonText}
            onChange={(event) => onJsonChange(event.target.value)}
            aria-invalid={jsonError ? true : undefined}
            aria-describedby={`${uid}-json-hint${jsonError ? ` ${uid}-json-error` : ''}`}
            spellCheck={false}
          />
          <p className="field__hint" id={`${uid}-json-hint`}>
            Типы заданий: choice, multi_choice, number, number_set, fraction, interval,
            expression, matching, open или group (с массивом subquestions). Поддерживаются
            поля visual (plot, geometry, image), solution и собственный номер в поле number
            (до 24 символов, например «1.2», «а», «6.4*»).
          </p>
          {jsonError ? (
            <p className="field__error" id={`${uid}-json-error`} role="alert">
              {jsonError}
            </p>
          ) : null}
        </Field.Root>

        <div className="editor-json__actions">
          <button
            className="btn"
            type="button"
            onClick={onPublish}
            disabled={publishing}
          >
            {submitLabel}
          </button>
          {!isEditing ? (
            <button
              className="btn btn--secondary"
              type="button"
              onClick={onLoadExample}
              disabled={publishing}
            >
              Загрузить пример
            </button>
          ) : null}
          {onCancel ? (
            <button
              className="btn btn--secondary"
              type="button"
              onClick={onCancel}
              disabled={publishing}
            >
              Отмена
            </button>
          ) : null}
        </div>
      </div>
    </Tabs.Panel>
  );
}
