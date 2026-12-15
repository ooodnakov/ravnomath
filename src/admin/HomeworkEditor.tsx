import { useEffect, useId, useMemo, useState } from 'react';
import { Field } from '@base-ui/react/field';
import { Tabs } from '@base-ui/react/tabs';
import { ArrowLeft, Plus, X } from 'lucide-react';
import { AppSelect } from '../components/AppSelect';
import { showToast } from '../components/AppToaster';
import { ApiError, publishHomework, updateHomework } from '../api';
import type { ContentApiMode } from '../api';
import { isDiagramKind } from '../math/diagram';
import { parseExpression } from '../math/expression';
import { formatIntervalLatex, parseIntervalSet } from '../math/interval';
import { MathFormula, MathText } from '../math/MathText';
import {
  QuestionSolutionBlock,
  QuestionVisualBlock,
  draftToVisual,
  emptyVisualDraft,
  previewVisualFromDraft,
  visualToDraft,
} from '../math/QuestionVisualBlock';
import type { VisualDraft, VisualDraftKind } from '../math/QuestionVisualBlock';
import {
  LEAF_QUESTION_TYPE_LABELS,
  QUESTION_TYPE_LABELS,
  defaultSubNumber,
  formatNumberSetValue,
  isQuestionGroup,
  parseNumberSetInput,
  resolveHomeworkFormat,
} from '../questions';
import type { HomeworkFormat } from '../questions';
import type {
  AdminHomeworkRow,
  AdminLeafQuestion,
  AnswerValue,
  GradingMode,
  QuestionType,
  QuestionVisual,
} from '../types';
import './editor.css';

const MAX_TITLE = 160;
const MAX_NUMBER = 24;
const MIN_OPTIONS = 2;
const MAX_OPTIONS = 10;
const MIN_MATCH_ITEMS = 2;
const MAX_MATCH_ITEMS = 12;
const MAX_SUBQUESTIONS = 50;
const GENERIC_PUBLISH_ERROR = 'Не получилось опубликовать работу. Попробуйте ещё раз.';
const GENERIC_SAVE_ERROR = 'Не получилось сохранить работу. Попробуйте ещё раз.';
const INTEGER_PATTERN = /^[+-]?\d+$/;
const FRACTION_PATTERN = /^\s*([+-]?\d+)\s*\/\s*([+-]?\d+)\s*$/;

const EXAMPLE_HOMEWORK = {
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

type EditorLeafType = QuestionType;
type EditorQuestionType = EditorLeafType | 'group';

const LEAF_TYPE_LABELS: Record<EditorLeafType, string> = LEAF_QUESTION_TYPE_LABELS;

const TOP_TYPE_LABELS: Record<EditorQuestionType, string> = QUESTION_TYPE_LABELS;

interface OptionDraft {
  key: string;
  text: string;
}

interface MatchingLeftDraft {
  key: string;
  text: string;
  rightKey: string;
}

interface LeafDraft {
  key: string;
  originalId?: string;
  number: string;
  prompt: string;
  type: EditorLeafType;
  topic: string;
  hint: string;
  solution: string;
  visual: VisualDraft;
  options: OptionDraft[];
  answerId: string;
  multiAnswerIds: string[];
  numberAnswer: string;
  numberSetAnswer: string;
  numerator: string;
  denominator: string;
  intervalAnswer: string;
  intervalPlaceholder: string;
  expressionAnswer: string;
  variablesText: string;
  expressionPlaceholder: string;
  matchLeft: MatchingLeftDraft[];
  matchRight: OptionDraft[];
  openAnswer: string;
  rubric: string;
  maxPoints: string;
}

interface QuestionDraft extends Omit<LeafDraft, 'type'> {
  type: EditorQuestionType;
  subquestions: LeafDraft[];
}

interface PublishLeafQuestion {
  id: string;
  type: EditorLeafType;
  prompt: string;
  number?: string;
  topic?: string;
  hint?: string;
  solution?: string;
  visual?: QuestionVisual;
  options?: string[];
  left?: string[];
  right?: string[];
  answer?: AnswerValue;
  variables?: string[];
  placeholder?: string;
  rubric?: string;
  maxPoints?: number;
}

interface PublishGroupQuestion {
  id: string;
  type: 'group';
  prompt: string;
  number?: string;
  topic?: string;
  hint?: string;
  solution?: string;
  visual?: QuestionVisual;
  subquestions: PublishLeafQuestion[];
}

type PublishQuestion = PublishLeafQuestion | PublishGroupQuestion;

interface PublishBody {
  title: string;
  description: string;
  questions: PublishQuestion[];
  gradingMode?: string;
  allowAttachments?: boolean;
  moduleId?: string | null;
}

let draftSeq = 0;

function nextKey(prefix: string): string {
  draftSeq += 1;
  return `${prefix}-${draftSeq}`;
}

function createOption(text = ''): OptionDraft {
  return { key: nextKey('option'), text };
}

function createMatchLeft(text = '', rightKey = ''): MatchingLeftDraft {
  return { key: nextKey('match-left'), text, rightKey };
}

function createLeafDraft(type: EditorLeafType = 'number'): LeafDraft {
  const options = [createOption(), createOption()];
  const matchRight = [createOption(), createOption()];
  const matchLeft = [
    createMatchLeft('', matchRight[0].key),
    createMatchLeft('', matchRight[1].key),
  ];
  return {
    key: nextKey('sub'),
    number: '',
    prompt: '',
    type,
    topic: '',
    hint: '',
    solution: '',
    visual: emptyVisualDraft(),
    options,
    answerId: options[0].key,
    multiAnswerIds: [options[0].key],
    numberAnswer: '',
    numberSetAnswer: '',
    numerator: '',
    denominator: '',
    intervalAnswer: '',
    intervalPlaceholder: '',
    expressionAnswer: '',
    variablesText: 'x',
    expressionPlaceholder: '',
    matchLeft,
    matchRight,
    openAnswer: '',
    rubric: '',
    maxPoints: '',
  };
}

function createQuestion(): QuestionDraft {
  const leaf = createLeafDraft('choice');
  return {
    ...leaf,
    key: nextKey('question'),
    type: 'choice',
    subquestions: [createLeafDraft('number'), createLeafDraft('number')],
  };
}

function parseFractionParts(answer: AnswerValue | undefined): {
  numerator: string;
  denominator: string;
} {
  if (
    answer &&
    typeof answer === 'object' &&
    !Array.isArray(answer) &&
    'numerator' in answer &&
    'denominator' in answer
  ) {
    return {
      numerator: String(answer.numerator),
      denominator: String(answer.denominator),
    };
  }
  if (typeof answer === 'string') {
    const match = FRACTION_PATTERN.exec(answer);
    if (match) {
      return { numerator: match[1], denominator: match[2] };
    }
    if (answer.includes('/')) {
      const [num, den] = answer.split('/');
      return { numerator: (num ?? '').trim(), denominator: (den ?? '').trim() };
    }
  }
  return { numerator: '', denominator: '' };
}

function leafToDraft(q: AdminLeafQuestion): LeafDraft {
  const validType: EditorLeafType =
    q.type === 'choice' ||
    q.type === 'multi_choice' ||
    q.type === 'number' ||
    q.type === 'number_set' ||
    q.type === 'fraction' ||
    q.type === 'interval' ||
    q.type === 'expression' ||
    q.type === 'matching' ||
    q.type === 'open'
      ? q.type
      : 'number';

  const base = createLeafDraft(validType);
  const originalId = typeof q.id === 'string' && q.id.trim() ? q.id.trim() : undefined;
  const maxPoints =
    typeof q.maxPoints === 'number' && Number.isInteger(q.maxPoints)
      ? String(q.maxPoints)
      : '';

  const draft: LeafDraft = {
    ...base,
    originalId,
    number: typeof q.number === 'string' ? q.number : '',
    prompt: typeof q.prompt === 'string' ? q.prompt : '',
    topic: typeof q.topic === 'string' ? q.topic : '',
    hint: typeof q.hint === 'string' ? q.hint : '',
    solution: typeof q.solution === 'string' ? q.solution : '',
    visual: visualToDraft(q.visual),
    maxPoints,
  };

  if (validType === 'choice') {
    const rawOptions = q.type === 'choice' && Array.isArray(q.options) ? q.options : [];
    const options = rawOptions.map((opt) => createOption(String(opt)));
    while (options.length < MIN_OPTIONS) {
      options.push(createOption());
    }
    const expected = typeof q.answer === 'string' ? q.answer : '';
    const matched =
      options.find((opt) => opt.text === expected) ??
      options.find((opt) => opt.text.trim() === expected.trim());
    draft.options = options;
    draft.answerId = matched ? matched.key : options[0].key;
  } else if (validType === 'multi_choice') {
    const rawOptions = q.type === 'multi_choice' && Array.isArray(q.options) ? q.options : [];
    const options = rawOptions.map((opt) => createOption(String(opt)));
    while (options.length < MIN_OPTIONS) {
      options.push(createOption());
    }
    const expectedSet = new Set(
      Array.isArray(q.answer)
        ? q.answer.filter((item): item is string => typeof item === 'string')
        : [],
    );
    const matchedIds = options
      .filter((opt) => expectedSet.has(opt.text) || expectedSet.has(opt.text.trim()))
      .map((opt) => opt.key);
    draft.options = options;
    draft.multiAnswerIds = matchedIds.length > 0 ? matchedIds : [options[0].key];
  } else if (validType === 'number') {
    draft.numberAnswer =
      q.answer !== undefined && q.answer !== null && typeof q.answer !== 'object'
        ? String(q.answer)
        : '';
  } else if (validType === 'number_set') {
    if (Array.isArray(q.answer)) {
      const nums = q.answer.filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
      draft.numberSetAnswer = formatNumberSetValue(nums);
    }
  } else if (validType === 'fraction') {
    const { numerator, denominator } = parseFractionParts(q.answer);
    draft.numerator = numerator;
    draft.denominator = denominator;
  } else if (validType === 'interval') {
    draft.intervalAnswer = typeof q.answer === 'string' ? q.answer : '';
    draft.intervalPlaceholder =
      q.type === 'interval' && typeof q.placeholder === 'string' ? q.placeholder : '';
  } else if (validType === 'expression') {
    draft.expressionAnswer =
      typeof q.answer === 'string'
        ? q.answer
        : typeof q.correct === 'string'
          ? q.correct
          : '';
    draft.variablesText =
      q.type === 'expression' && Array.isArray(q.variables) ? q.variables.join(', ') : '';
    draft.expressionPlaceholder =
      q.type === 'expression' && typeof q.placeholder === 'string' ? q.placeholder : '';
  } else if (validType === 'matching') {
    const rawRight = q.type === 'matching' && Array.isArray(q.right) ? q.right : [];
    const rightDrafts = rawRight.map((text) => createOption(String(text)));
    while (rightDrafts.length < MIN_MATCH_ITEMS) {
      rightDrafts.push(createOption());
    }
    const rawLeft = q.type === 'matching' && Array.isArray(q.left) ? q.left : [];
    const answerRecord =
      q.answer && typeof q.answer === 'object' && !Array.isArray(q.answer)
        ? (q.answer as Record<string, string>)
        : {};
    const leftDrafts = rawLeft.map((text) => {
      const targetRightText = answerRecord[String(text)] ?? '';
      const foundRight =
        rightDrafts.find((r) => r.text === targetRightText) ??
        rightDrafts.find((r) => r.text.trim() === targetRightText.trim());
      return createMatchLeft(String(text), foundRight ? foundRight.key : rightDrafts[0].key);
    });
    while (leftDrafts.length < MIN_MATCH_ITEMS) {
      leftDrafts.push(createMatchLeft('', rightDrafts[0].key));
    }
    draft.matchRight = rightDrafts;
    draft.matchLeft = leftDrafts;
  } else if (validType === 'open') {
    draft.openAnswer =
      typeof q.answer === 'string'
        ? q.answer
        : typeof q.modelAnswer === 'string'
          ? q.modelAnswer
          : '';
    draft.rubric = typeof q.rubric === 'string' ? q.rubric : '';
  }

  return draft;
}

export function homeworkToDrafts(data: AdminHomeworkRow['data']): QuestionDraft[] {
  if (!data || !Array.isArray(data.questions) || data.questions.length === 0) {
    return [createQuestion()];
  }

  return data.questions.map((q) => {
    if (isQuestionGroup(q)) {
      const subs = Array.isArray(q.subquestions) ? q.subquestions.map(leafToDraft) : [];
      const base = createLeafDraft('number');
      return {
        ...base,
        key: nextKey('question'),
        originalId: typeof q.id === 'string' && q.id.trim() ? q.id.trim() : undefined,
        type: 'group',
        number: typeof q.number === 'string' ? q.number : '',
        prompt: typeof q.prompt === 'string' ? q.prompt : '',
        topic: typeof q.topic === 'string' ? q.topic : '',
        hint: typeof q.hint === 'string' ? q.hint : '',
        solution: typeof q.solution === 'string' ? q.solution : '',
        visual: visualToDraft(q.visual),
        subquestions: subs.length > 0 ? subs : [createLeafDraft('number')],
      };
    }

    const leaf = leafToDraft(q);
    return {
      ...leaf,
      key: nextKey('question'),
      subquestions: [createLeafDraft('number'), createLeafDraft('number')],
    };
  });
}

function validateAndBuildLeaf(
  draft: LeafDraft,
  id: string,
  nextErrors: Record<string, string>,
): PublishLeafQuestion {
  const prompt = draft.prompt.trim();
  if (!prompt) {
    nextErrors[`${draft.key}.prompt`] = 'Напишите условие задания.';
  }

  const cleanNumber = draft.number.trim();
  if (cleanNumber.length > MAX_NUMBER) {
    nextErrors[`${draft.key}.customNumber`] = `Номер не длиннее ${MAX_NUMBER} символов.`;
  }

  const visualResult = draftToVisual(draft.visual);
  if (!visualResult.ok) {
    nextErrors[`${draft.key}.visual`] = visualResult.error;
  }

  const solution = draft.solution.trim();
  if (solution.length > 6000) {
    nextErrors[`${draft.key}.solution`] = 'Пошаговое решение не длиннее 6000 символов.';
  }

  const maxPointsPreserved = (() => {
    const raw = draft.maxPoints.trim();
    if (!raw || draft.type === 'open') return undefined;
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed >= 1 && parsed <= 100 ? parsed : undefined;
  })();

  const base: PublishLeafQuestion = {
    id,
    type: draft.type,
    prompt,
    ...(cleanNumber ? { number: cleanNumber } : {}),
    ...(draft.topic.trim() ? { topic: draft.topic.trim() } : {}),
    ...(draft.hint.trim() ? { hint: draft.hint.trim() } : {}),
    ...(solution ? { solution } : {}),
    ...(visualResult.ok && visualResult.visual ? { visual: visualResult.visual } : {}),
    ...(maxPointsPreserved !== undefined ? { maxPoints: maxPointsPreserved } : {}),
  };

  if (draft.type === 'choice') {
    const optionTexts = draft.options.map((option) => option.text.trim());
    if (optionTexts.length < MIN_OPTIONS) {
      nextErrors[`${draft.key}.options`] = 'Нужно не меньше двух вариантов.';
    } else if (optionTexts.some((text) => !text)) {
      nextErrors[`${draft.key}.options`] = 'Заполните все варианты ответа.';
    } else if (new Set(optionTexts).size !== optionTexts.length) {
      nextErrors[`${draft.key}.options`] = 'Варианты не должны повторяться.';
    }

    const selected = draft.options.find((option) => option.key === draft.answerId);
    if (!selected || !selected.text.trim()) {
      nextErrors[`${draft.key}.answer`] = 'Выберите правильный вариант.';
    }

    return {
      ...base,
      options: optionTexts,
      answer: selected ? selected.text.trim() : '',
    };
  }

  if (draft.type === 'multi_choice') {
    const optionTexts = draft.options.map((option) => option.text.trim());
    if (optionTexts.length < MIN_OPTIONS) {
      nextErrors[`${draft.key}.options`] = 'Нужно не меньше двух вариантов.';
    } else if (optionTexts.some((text) => !text)) {
      nextErrors[`${draft.key}.options`] = 'Заполните все варианты ответа.';
    } else if (new Set(optionTexts).size !== optionTexts.length) {
      nextErrors[`${draft.key}.options`] = 'Варианты не должны повторяться.';
    }

    const selectedSet = new Set(draft.multiAnswerIds);
    const chosen = draft.options
      .filter((opt) => selectedSet.has(opt.key) && opt.text.trim())
      .map((opt) => opt.text.trim());
    if (chosen.length === 0) {
      nextErrors[`${draft.key}.answer`] = 'Отметьте хотя бы один правильный вариант.';
    }

    return {
      ...base,
      options: optionTexts,
      answer: chosen,
    };
  }

  if (draft.type === 'number') {
    const raw = draft.numberAnswer.trim();
    const normalized = raw.replace(',', '.');
    const parsed = Number(normalized);
    if (!raw) {
      nextErrors[`${draft.key}.number`] = 'Введите правильный ответ числом.';
    } else if (
      !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalized) ||
      !Number.isFinite(parsed)
    ) {
      nextErrors[`${draft.key}.number`] = 'Ответ должен быть конечным числом.';
    }
    return { ...base, answer: parsed };
  }

  if (draft.type === 'number_set') {
    const parsed = parseNumberSetInput(draft.numberSetAnswer);
    if (!parsed.ok) {
      nextErrors[`${draft.key}.numberSet`] = parsed.error;
    }
    return { ...base, answer: parsed.ok ? parsed.values : [] };
  }

  if (draft.type === 'interval') {
    const raw = draft.intervalAnswer.trim();
    const parsed = raw ? parseIntervalSet(raw) : null;
    if (!raw || !parsed || !parsed.ok) {
      nextErrors[`${draft.key}.interval`] =
        parsed && !parsed.ok ? parsed.error : 'Укажите корректный числовой промежуток.';
    }
    return {
      ...base,
      answer: raw,
      ...(draft.intervalPlaceholder.trim()
        ? { placeholder: draft.intervalPlaceholder.trim() }
        : {}),
    };
  }

  if (draft.type === 'matching') {
    const leftTexts = draft.matchLeft.map((item) => item.text.trim());
    const rightTexts = draft.matchRight.map((item) => item.text.trim());
    if (leftTexts.length < MIN_MATCH_ITEMS || leftTexts.some((t) => !t)) {
      nextErrors[`${draft.key}.matching`] = 'Заполните не меньше двух пунктов слева.';
    } else if (new Set(leftTexts).size !== leftTexts.length) {
      nextErrors[`${draft.key}.matching`] = 'Пункты слева не должны повторяться.';
    } else if (rightTexts.length < MIN_MATCH_ITEMS || rightTexts.some((t) => !t)) {
      nextErrors[`${draft.key}.matching`] = 'Заполните не меньше двух вариантов справа.';
    } else if (new Set(rightTexts).size !== rightTexts.length) {
      nextErrors[`${draft.key}.matching`] = 'Варианты справа не должны повторяться.';
    }

    const rightByKey = new Map(draft.matchRight.map((r) => [r.key, r.text.trim()]));
    const answerMap: Record<string, string> = {};
    for (const leftItem of draft.matchLeft) {
      const lText = leftItem.text.trim();
      const rText = rightByKey.get(leftItem.rightKey) ?? '';
      if (!lText || !rText) {
        if (!nextErrors[`${draft.key}.matching`]) {
          nextErrors[`${draft.key}.matching`] =
            'Для каждого пункта слева выберите соответствие справа.';
        }
      } else {
        answerMap[lText] = rText;
      }
    }

    return {
      ...base,
      left: leftTexts,
      right: rightTexts,
      answer: answerMap,
    };
  }

  if (draft.type === 'expression') {
    const raw = draft.expressionAnswer.trim();
    if (!raw) {
      nextErrors[`${draft.key}.expression`] = 'Введите эталонное выражение.';
    } else if (!parseExpression(raw).ok) {
      nextErrors[`${draft.key}.expression`] = 'Не удалось разобрать выражение.';
    }
    const variables = draft.variablesText
      .split(/[\s,;]+/)
      .map((v) => v.trim())
      .filter(Boolean)
      .slice(0, 12);
    return {
      ...base,
      answer: raw,
      ...(variables.length > 0 ? { variables } : {}),
      ...(draft.expressionPlaceholder.trim()
        ? { placeholder: draft.expressionPlaceholder.trim() }
        : {}),
    };
  }

  if (draft.type === 'open') {
    const maxPtsRaw = draft.maxPoints.trim();
    let maxPoints: number | undefined;
    if (maxPtsRaw) {
      const parsed = Number(maxPtsRaw);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
        nextErrors[`${draft.key}.maxPoints`] = 'Укажите целое число от 1 до 100.';
      } else {
        maxPoints = parsed;
      }
    }
    return {
      ...base,
      ...(draft.openAnswer.trim() ? { answer: draft.openAnswer.trim() } : {}),
      ...(draft.rubric.trim() ? { rubric: draft.rubric.trim() } : {}),
      ...(maxPoints !== undefined ? { maxPoints } : {}),
    };
  }

  const numeratorRaw = draft.numerator.trim();
  const denominatorRaw = draft.denominator.trim();
  const numerator = Number(numeratorRaw);
  const denominator = Number(denominatorRaw);

  if (!INTEGER_PATTERN.test(numeratorRaw)) {
    nextErrors[`${draft.key}.numerator`] = 'Введите целое число.';
  }
  if (!INTEGER_PATTERN.test(denominatorRaw)) {
    nextErrors[`${draft.key}.denominator`] = 'Введите целое число.';
  } else if (denominator === 0) {
    nextErrors[`${draft.key}.denominator`] = 'Знаменатель не может быть нулём.';
  }

  return { ...base, answer: `${numerator}/${denominator}` };
}

function VisualDraftSection({
  idPrefix,
  visual,
  error,
  onChange,
}: {
  idPrefix: string;
  visual: VisualDraft;
  error?: string;
  onChange: (next: VisualDraft) => void;
}) {
  const preview = previewVisualFromDraft(visual);
  return (
    <div className="editor-visual-section">
      <div className="editor-grid">
        <Field.Root className="field">
          <Field.Label htmlFor={`${idPrefix}-visual-kind`}>Иллюстрация</Field.Label>
          <AppSelect
            id={`${idPrefix}-visual-kind`}
            className="editor-select"
            value={visual.kind}
            onValueChange={(nextValue) =>
              onChange({ ...visual, kind: nextValue as VisualDraftKind })
            }
            options={[
              { value: '', label: 'Без иллюстрации' },
              { value: 'plot', label: 'График функции (plot)' },
              { value: 'geometry', label: 'Геометрический чертёж (geometry)' },
              { value: 'numberline', label: 'Числовая прямая (numberline)' },
              { value: 'chart', label: 'Диаграмма (chart)' },
              { value: 'image', label: 'Изображение по ссылке (image)' },
            ]}
          />
        </Field.Root>

        {visual.kind ? (
          <Field.Root className="field">
            <Field.Label htmlFor={`${idPrefix}-visual-caption`}>Подпись (необяз.)</Field.Label>
            <input
              id={`${idPrefix}-visual-caption`}
              className="input"
              type="text"
              maxLength={300}
              value={visual.caption}
              placeholder="Например: Рис. 1"
              onChange={(event) => onChange({ ...visual, caption: event.target.value })}
            />
          </Field.Root>
        ) : null}
      </div>

      {isDiagramKind(visual.kind) ? (
        <Field.Root className="field">
          <Field.Label htmlFor={`${idPrefix}-visual-spec`}>
            {visual.kind === 'plot'
              ? 'Описание графика'
              : visual.kind === 'geometry'
                ? 'Описание чертежа'
                : visual.kind === 'numberline'
                  ? 'Описание числовой прямой'
                  : 'Описание диаграммы'}
          </Field.Label>
          <textarea
            id={`${idPrefix}-visual-spec`}
            className="input editor-textarea editor-mono"
            rows={4}
            value={visual.spec}
            placeholder={
              visual.kind === 'plot'
                ? 'x: -5..5\ny: -5..5\nfn: x^2 - 2'
                : visual.kind === 'geometry'
                  ? 'point: A 0 0\npoint: B 4 0\npoint: C 0 3\npolygon: A B C'
                  : visual.kind === 'numberline'
                    ? 'range: -5..5\ninterval: (-inf..2]\npoint: -1 open "A"'
                    : 'chart: bar\nvalues: true\nbar: "Янв", 12\nbar: "Фев", 18'
            }
            onChange={(event) => onChange({ ...visual, spec: event.target.value })}
          />
        </Field.Root>
      ) : visual.kind === 'image' ? (
        <div className="editor-grid">
          <Field.Root className="field">
            <Field.Label htmlFor={`${idPrefix}-visual-url`}>URL изображения</Field.Label>
            <input
              id={`${idPrefix}-visual-url`}
              className="input"
              type="text"
              maxLength={1000}
              value={visual.url}
              placeholder="/uploads/diagram.png или https://..."
              onChange={(event) => onChange({ ...visual, url: event.target.value })}
            />
          </Field.Root>

          <Field.Root className="field">
            <Field.Label htmlFor={`${idPrefix}-visual-alt`}>Описание alt (необяз.)</Field.Label>
            <input
              id={`${idPrefix}-visual-alt`}
              className="input"
              type="text"
              maxLength={300}
              value={visual.alt}
              placeholder="Краткое описание изображения"
              onChange={(event) => onChange({ ...visual, alt: event.target.value })}
            />
          </Field.Root>
        </div>
      ) : null}

      {error ? <p className="field__error">{error}</p> : null}
      {preview ? <QuestionVisualBlock visual={preview} /> : null}
    </div>
  );
}

function LeafAnswerFields({
  draft,
  errors,
  onPatch,
  onClearError,
  onOptionText,
  onAddOption,
  onRemoveOption,
}: {
  draft: LeafDraft;
  errors: Record<string, string>;
  onPatch: (patch: Partial<LeafDraft>) => void;
  onClearError: (key: string) => void;
  onOptionText: (optionKey: string, text: string) => void;
  onAddOption: () => void;
  onRemoveOption: (optionKey: string) => void;
}) {
  const optionsError = errors[`${draft.key}.options`];
  const answerError = errors[`${draft.key}.answer`];
  const numberError = errors[`${draft.key}.number`];
  const numberSetError = errors[`${draft.key}.numberSet`];
  const numeratorError = errors[`${draft.key}.numerator`];
  const denominatorError = errors[`${draft.key}.denominator`];
  const intervalError = errors[`${draft.key}.interval`];
  const matchingError = errors[`${draft.key}.matching`];
  const expressionError = errors[`${draft.key}.expression`];
  const maxPointsError = errors[`${draft.key}.maxPoints`];

  if (draft.type === 'choice' || draft.type === 'multi_choice') {
    const selectedMulti = new Set(draft.multiAnswerIds);
    return (
      <>
        <fieldset className="editor-options">
          <legend className="field__label">
            {draft.type === 'multi_choice'
              ? 'Варианты ответа (отметьте все правильные)'
              : 'Варианты ответа'}
          </legend>
          {draft.options.map((option, optionIndex) => {
            const isChecked = selectedMulti.has(option.key);
            return (
              <div className="editor-option" key={option.key}>
                {draft.type === 'multi_choice' ? (
                  <label
                    className="editor-option__check"
                    title="Отметить как правильный вариант"
                  >
                    <input
                      type="checkbox"
                      checked={isChecked}
                      aria-label={`Правильный вариант ${optionIndex + 1}`}
                      onChange={(event) => {
                        const checked = event.target.checked;
                        const nextIds = checked
                          ? [...draft.multiAnswerIds, option.key]
                          : draft.multiAnswerIds.filter((k) => k !== option.key);
                        onPatch({ multiAnswerIds: nextIds });
                        onClearError(`${draft.key}.answer`);
                      }}
                    />
                  </label>
                ) : null}
                <div className="editor-option__field">
                  <input
                    className="input"
                    type="text"
                    value={option.text}
                    placeholder={`Вариант ${optionIndex + 1}`}
                    aria-label={`Вариант ${optionIndex + 1}`}
                    onChange={(event) => onOptionText(option.key, event.target.value)}
                  />
                  {option.text.includes('$') ? (
                    <div className="editor-option__preview">
                      <MathText className="editor-preview__value" text={option.text} />
                    </div>
                  ) : null}
                </div>
                <button
                  className="btn btn--quiet editor-option__remove"
                  type="button"
                  aria-label={`Удалить вариант ${optionIndex + 1}`}
                  onClick={() => onRemoveOption(option.key)}
                  disabled={draft.options.length <= MIN_OPTIONS}
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </div>
            );
          })}
          <button
            className="btn btn--secondary editor-option__add"
            type="button"
            onClick={onAddOption}
            disabled={draft.options.length >= MAX_OPTIONS}
          >
            <Plus size={16} aria-hidden="true" />
            Добавить вариант
          </button>
          {optionsError ? <p className="field__error">{optionsError}</p> : null}
          {draft.type === 'multi_choice' && answerError ? (
            <p className="field__error">{answerError}</p>
          ) : null}
        </fieldset>

        {draft.type === 'choice' ? (
          <Field.Root className="field">
            <Field.Label htmlFor={`${draft.key}-answer`}>Правильный ответ</Field.Label>
            <AppSelect
              id={`${draft.key}-answer`}
              className="editor-select"
              value={draft.answerId}
              onValueChange={(nextValue) => {
                onPatch({ answerId: nextValue });
                onClearError(`${draft.key}.answer`);
              }}
              ariaInvalid={Boolean(answerError)}
              options={draft.options.map((option, optionIndex) => ({
                value: option.key,
                label: option.text.trim() || `Вариант ${optionIndex + 1}`,
              }))}
            />
            {answerError ? <p className="field__error">{answerError}</p> : null}
          </Field.Root>
        ) : null}
      </>
    );
  }

  if (draft.type === 'number') {
    return (
      <Field.Root className="field">
        <Field.Label htmlFor={`${draft.key}-number`}>Правильный ответ</Field.Label>
        <input
          id={`${draft.key}-number`}
          className="input"
          type="text"
          inputMode="decimal"
          value={draft.numberAnswer}
          onChange={(event) => {
            onPatch({ numberAnswer: event.target.value });
            onClearError(`${draft.key}.number`);
          }}
          aria-invalid={numberError ? true : undefined}
        />
        {numberError ? (
          <p className="field__error">{numberError}</p>
        ) : (
          <p className="field__hint">Например, 60 или 0,35.</p>
        )}
      </Field.Root>
    );
  }

  if (draft.type === 'number_set') {
    const parsed = draft.numberSetAnswer.trim()
      ? parseNumberSetInput(draft.numberSetAnswer)
      : null;
    return (
      <Field.Root className="field">
        <Field.Label htmlFor={`${draft.key}-numset`}>Набор правильных чисел</Field.Label>
        <input
          id={`${draft.key}-numset`}
          className="input num"
          type="text"
          value={draft.numberSetAnswer}
          placeholder="Например: -2; 5 или ±3"
          onChange={(event) => {
            onPatch({ numberSetAnswer: event.target.value });
            onClearError(`${draft.key}.numberSet`);
          }}
          aria-invalid={numberSetError ? true : undefined}
        />
        {parsed && parsed.ok ? (
          <p className="field__hint num">
            Распознано чисел ({parsed.values.length}): {formatNumberSetValue(parsed.values)}
          </p>
        ) : numberSetError ? (
          <p className="field__error">{numberSetError}</p>
        ) : (
          <p className="field__hint">Порядок чисел при проверке не важен.</p>
        )}
      </Field.Root>
    );
  }

  if (draft.type === 'interval') {
    const parsed = draft.intervalAnswer.trim()
      ? parseIntervalSet(draft.intervalAnswer.trim())
      : null;
    return (
      <div className="editor-grid">
        <Field.Root className="field">
          <Field.Label htmlFor={`${draft.key}-interval`}>Эталонный промежуток</Field.Label>
          <input
            id={`${draft.key}-interval`}
            className="input"
            type="text"
            value={draft.intervalAnswer}
            placeholder="Например: (-∞; 2] ∪ (4; +∞)"
            onChange={(event) => {
              onPatch({ intervalAnswer: event.target.value });
              onClearError(`${draft.key}.interval`);
            }}
            aria-invalid={intervalError ? true : undefined}
          />
          {parsed ? (
            parsed.ok ? (
              <div className="editor-preview">
                <span className="meta">Запись</span>
                <MathFormula value={formatIntervalLatex(parsed)} />
              </div>
            ) : (
              <p className="field__error">{parsed.error}</p>
            )
          ) : intervalError ? (
            <p className="field__error">{intervalError}</p>
          ) : null}
        </Field.Root>

        <Field.Root className="field">
          <Field.Label htmlFor={`${draft.key}-iv-placeholder`}>Пример ввода</Field.Label>
          <input
            id={`${draft.key}-iv-placeholder`}
            className="input"
            type="text"
            maxLength={160}
            value={draft.intervalPlaceholder}
            placeholder="Необязательно"
            onChange={(event) => onPatch({ intervalPlaceholder: event.target.value })}
          />
        </Field.Root>
      </div>
    );
  }

  if (draft.type === 'matching') {
    return (
      <div className="editor-fields">
        <fieldset className="editor-options">
          <legend className="field__label">Варианты справа (значения)</legend>
          {draft.matchRight.map((rightItem, rIdx) => (
            <div className="editor-option" key={rightItem.key}>
              <div className="editor-option__field">
                <input
                  className="input"
                  type="text"
                  value={rightItem.text}
                  placeholder={`Вариант справа ${rIdx + 1}`}
                  aria-label={`Вариант справа ${rIdx + 1}`}
                  onChange={(event) => {
                    const nextRight = draft.matchRight.map((it) =>
                      it.key === rightItem.key ? { ...it, text: event.target.value } : it,
                    );
                    onPatch({ matchRight: nextRight });
                    onClearError(`${draft.key}.matching`);
                  }}
                />
              </div>
              <button
                className="btn btn--quiet editor-option__remove"
                type="button"
                aria-label={`Удалить вариант справа ${rIdx + 1}`}
                disabled={draft.matchRight.length <= MIN_MATCH_ITEMS}
                onClick={() => {
                  const nextRight = draft.matchRight.filter((it) => it.key !== rightItem.key);
                  const fallbackKey = nextRight[0]?.key ?? '';
                  const nextLeft = draft.matchLeft.map((l) =>
                    l.rightKey === rightItem.key ? { ...l, rightKey: fallbackKey } : l,
                  );
                  onPatch({ matchRight: nextRight, matchLeft: nextLeft });
                }}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
          ))}
          <button
            className="btn btn--secondary editor-option__add"
            type="button"
            disabled={draft.matchRight.length >= MAX_MATCH_ITEMS}
            onClick={() =>
              onPatch({ matchRight: [...draft.matchRight, createOption()] })
            }
          >
            <Plus size={16} aria-hidden="true" />
            Добавить вариант справа
          </button>
        </fieldset>

        <fieldset className="editor-options">
          <legend className="field__label">Пункты слева и правильное соответствие</legend>
          {draft.matchLeft.map((leftItem, lIdx) => (
            <div className="editor-match-pair" key={leftItem.key}>
              <input
                className="input"
                type="text"
                value={leftItem.text}
                placeholder={`Пункт слева ${lIdx + 1}`}
                aria-label={`Пункт слева ${lIdx + 1}`}
                onChange={(event) => {
                  const nextLeft = draft.matchLeft.map((it) =>
                    it.key === leftItem.key ? { ...it, text: event.target.value } : it,
                  );
                  onPatch({ matchLeft: nextLeft });
                  onClearError(`${draft.key}.matching`);
                }}
              />
              <AppSelect
                className="editor-select"
                ariaLabel={`Соответствие для пункта ${lIdx + 1}`}
                value={leftItem.rightKey}
                onValueChange={(nextValue) => {
                  const nextLeft = draft.matchLeft.map((it) =>
                    it.key === leftItem.key ? { ...it, rightKey: nextValue } : it,
                  );
                  onPatch({ matchLeft: nextLeft });
                  onClearError(`${draft.key}.matching`);
                }}
                options={draft.matchRight.map((r, rIdx) => ({
                  value: r.key,
                  label: r.text.trim() || `Вариант ${rIdx + 1}`,
                }))}
              />
              <button
                className="btn btn--quiet editor-option__remove"
                type="button"
                aria-label={`Удалить пункт слева ${lIdx + 1}`}
                disabled={draft.matchLeft.length <= MIN_MATCH_ITEMS}
                onClick={() =>
                  onPatch({
                    matchLeft: draft.matchLeft.filter((it) => it.key !== leftItem.key),
                  })
                }
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
          ))}
          <button
            className="btn btn--secondary editor-option__add"
            type="button"
            disabled={draft.matchLeft.length >= MAX_MATCH_ITEMS}
            onClick={() =>
              onPatch({
                matchLeft: [
                  ...draft.matchLeft,
                  createMatchLeft('', draft.matchRight[0]?.key ?? ''),
                ],
              })
            }
          >
            <Plus size={16} aria-hidden="true" />
            Добавить пункт слева
          </button>
          {matchingError ? <p className="field__error">{matchingError}</p> : null}
        </fieldset>
      </div>
    );
  }

  if (draft.type === 'fraction') {
    return (
      <div className="editor-fraction">
        <Field.Root className="field">
          <Field.Label htmlFor={`${draft.key}-numerator`}>Числитель</Field.Label>
          <input
            id={`${draft.key}-numerator`}
            className="input"
            type="text"
            inputMode="numeric"
            value={draft.numerator}
            onChange={(event) => {
              onPatch({ numerator: event.target.value });
              onClearError(`${draft.key}.numerator`);
            }}
            aria-invalid={numeratorError ? true : undefined}
          />
          {numeratorError ? <p className="field__error">{numeratorError}</p> : null}
        </Field.Root>

        <span className="editor-fraction__slash" aria-hidden="true">
          /
        </span>

        <Field.Root className="field">
          <Field.Label htmlFor={`${draft.key}-denominator`}>Знаменатель</Field.Label>
          <input
            id={`${draft.key}-denominator`}
            className="input"
            type="text"
            inputMode="numeric"
            value={draft.denominator}
            onChange={(event) => {
              onPatch({ denominator: event.target.value });
              onClearError(`${draft.key}.denominator`);
            }}
            aria-invalid={denominatorError ? true : undefined}
          />
          {denominatorError ? <p className="field__error">{denominatorError}</p> : null}
        </Field.Root>
      </div>
    );
  }

  if (draft.type === 'expression') {
    return (
      <div className="editor-grid">
        <Field.Root className="field">
          <Field.Label htmlFor={`${draft.key}-expr`}>Эталонное выражение</Field.Label>
          <input
            id={`${draft.key}-expr`}
            className="input"
            type="text"
            value={draft.expressionAnswer}
            placeholder="Например: 5x + 6"
            onChange={(event) => {
              onPatch({ expressionAnswer: event.target.value });
              onClearError(`${draft.key}.expression`);
            }}
            aria-invalid={expressionError ? true : undefined}
          />
          {expressionError ? <p className="field__error">{expressionError}</p> : null}
        </Field.Root>

        <Field.Root className="field">
          <Field.Label htmlFor={`${draft.key}-vars`}>Переменные</Field.Label>
          <input
            id={`${draft.key}-vars`}
            className="input"
            type="text"
            value={draft.variablesText}
            placeholder="x, y"
            onChange={(event) => onPatch({ variablesText: event.target.value })}
          />
        </Field.Root>
      </div>
    );
  }

  return (
    <div className="editor-fields">
      <div className="editor-grid">
        <Field.Root className="field">
          <Field.Label htmlFor={`${draft.key}-open-ans`}>Эталонный ответ</Field.Label>
          <textarea
            id={`${draft.key}-open-ans`}
            className="input editor-textarea editor-textarea--short"
            rows={2}
            value={draft.openAnswer}
            onChange={(event) => onPatch({ openAnswer: event.target.value })}
          />
          <p className="field__hint">Необязательно. Виден преподавателю и после проверки.</p>
        </Field.Root>

        <Field.Root className="field">
          <Field.Label htmlFor={`${draft.key}-maxpts`}>Максимум баллов</Field.Label>
          <input
            id={`${draft.key}-maxpts`}
            className="input"
            type="text"
            inputMode="numeric"
            placeholder="2"
            value={draft.maxPoints}
            onChange={(event) => {
              onPatch({ maxPoints: event.target.value });
              onClearError(`${draft.key}.maxPoints`);
            }}
            aria-invalid={maxPointsError ? true : undefined}
          />
          {maxPointsError ? <p className="field__error">{maxPointsError}</p> : null}
        </Field.Root>
      </div>

      <Field.Root className="field">
        <Field.Label htmlFor={`${draft.key}-rubric`}>Критерии проверки</Field.Label>
        <textarea
          id={`${draft.key}-rubric`}
          className="input editor-textarea editor-textarea--short"
          rows={2}
          value={draft.rubric}
          onChange={(event) => onPatch({ rubric: event.target.value })}
        />
        <p className="field__hint">Необязательно. Видны только преподавателю.</p>
      </Field.Root>
    </div>
  );
}

export interface HomeworkEditorProps {
  secret: string;
  topics: string[];
  apiMode?: ContentApiMode;
  initialHomework?: AdminHomeworkRow | null;
  onCancel?: () => void;
  onSaved?: (homework?: AdminHomeworkRow) => void;
  onPublished?: () => void;
}

export function HomeworkEditor({
  secret,
  topics,
  apiMode = 'admin',
  initialHomework = null,
  onCancel,
  onSaved,
  onPublished,
}: HomeworkEditorProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const topicsListId = `${uid}-topics`;
  const isEditing = Boolean(initialHomework);
  const showHeader = Boolean(onCancel || initialHomework);

  const [initialState] = useState(() => ({
    title: initialHomework ? initialHomework.data.title || initialHomework.title || '' : '',
    description: initialHomework ? (initialHomework.data.description ?? '') : '',
    drafts: initialHomework ? homeworkToDrafts(initialHomework.data) : [createQuestion()],
    homeworkFormat: initialHomework
      ? resolveHomeworkFormat({
          gradingMode: initialHomework.grading_mode ?? initialHomework.data.gradingMode,
          allowAttachments:
            initialHomework.data.allowAttachments ?? initialHomework.allow_attachments,
          questions: initialHomework.data.questions,
        })
      : ('test' as HomeworkFormat),
    alwaysManualReview: initialHomework
      ? (initialHomework.grading_mode ?? initialHomework.data.gradingMode) === 'manual'
      : false,
    jsonText: initialHomework ? JSON.stringify(initialHomework.data, null, 2) : '',
  }));

  const [title, setTitle] = useState(initialState.title);
  const [description, setDescription] = useState(initialState.description);
  const [drafts, setDrafts] = useState<QuestionDraft[]>(initialState.drafts);
  const [homeworkFormat, setHomeworkFormat] = useState<HomeworkFormat>(initialState.homeworkFormat);
  const [alwaysManualReview, setAlwaysManualReview] = useState<boolean>(
    initialState.alwaysManualReview,
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);

  const [jsonText, setJsonText] = useState(initialState.jsonText);
  const [jsonError, setJsonError] = useState<string | null>(null);

  const [savedSnapshot, setSavedSnapshot] = useState(() => ({
    constructor: JSON.stringify({
      title: initialState.title,
      description: initialState.description,
      drafts: initialState.drafts,
      homeworkFormat: initialState.homeworkFormat,
      alwaysManualReview: initialState.alwaysManualReview,
    }),
    json: initialState.jsonText,
  }));

  const currentConstructorSnapshot = useMemo(
    () =>
      JSON.stringify({
        title,
        description,
        drafts,
        homeworkFormat,
        alwaysManualReview,
      }),
    [title, description, drafts, homeworkFormat, alwaysManualReview],
  );

  const isDirty =
    currentConstructorSnapshot !== savedSnapshot.constructor ||
    jsonText !== savedSnapshot.json;

  useEffect(() => {
    if (!isDirty || publishing) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isDirty, publishing]);

  const clearError = (key: string) => {
    setErrors((current) => {
      if (!(key in current)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  };

  const updateDraft = (key: string, patch: Partial<QuestionDraft>) => {
    setDrafts((current) =>
      current.map((draft) => (draft.key === key ? { ...draft, ...patch } : draft)),
    );
  };

  const updateSubDraft = (groupKey: string, subKey: string, patch: Partial<LeafDraft>) => {
    setDrafts((current) =>
      current.map((draft) => {
        if (draft.key !== groupKey) return draft;
        return {
          ...draft,
          subquestions: draft.subquestions.map((sub) =>
            sub.key === subKey ? { ...sub, ...patch } : sub,
          ),
        };
      }),
    );
  };

  const updateOptionText = (questionKey: string, optionKey: string, text: string) => {
    setDrafts((current) =>
      current.map((draft) => {
        if (draft.key !== questionKey) return draft;
        return {
          ...draft,
          options: draft.options.map((option) =>
            option.key === optionKey ? { ...option, text } : option,
          ),
        };
      }),
    );
  };

  const addOption = (questionKey: string) => {
    setDrafts((current) =>
      current.map((draft) => {
        if (draft.key !== questionKey || draft.options.length >= MAX_OPTIONS) return draft;
        return { ...draft, options: [...draft.options, createOption()] };
      }),
    );
  };

  const removeOption = (questionKey: string, optionKey: string) => {
    setDrafts((current) =>
      current.map((draft) => {
        if (draft.key !== questionKey || draft.options.length <= MIN_OPTIONS) return draft;
        const options = draft.options.filter((option) => option.key !== optionKey);
        const answerId = draft.answerId === optionKey ? options[0].key : draft.answerId;
        const multiAnswerIds = draft.multiAnswerIds.filter((k) => k !== optionKey);
        return { ...draft, options, answerId, multiAnswerIds };
      }),
    );
    clearError(`${questionKey}.options`);
    clearError(`${questionKey}.answer`);
  };

  const updateSubOptionText = (
    groupKey: string,
    subKey: string,
    optionKey: string,
    text: string,
  ) => {
    setDrafts((current) =>
      current.map((draft) => {
        if (draft.key !== groupKey) return draft;
        return {
          ...draft,
          subquestions: draft.subquestions.map((sub) => {
            if (sub.key !== subKey) return sub;
            return {
              ...sub,
              options: sub.options.map((opt) =>
                opt.key === optionKey ? { ...opt, text } : opt,
              ),
            };
          }),
        };
      }),
    );
  };

  const addSubOption = (groupKey: string, subKey: string) => {
    setDrafts((current) =>
      current.map((draft) => {
        if (draft.key !== groupKey) return draft;
        return {
          ...draft,
          subquestions: draft.subquestions.map((sub) =>
            sub.key === subKey && sub.options.length < MAX_OPTIONS
              ? { ...sub, options: [...sub.options, createOption()] }
              : sub,
          ),
        };
      }),
    );
  };

  const removeSubOption = (groupKey: string, subKey: string, optionKey: string) => {
    setDrafts((current) =>
      current.map((draft) => {
        if (draft.key !== groupKey) return draft;
        return {
          ...draft,
          subquestions: draft.subquestions.map((sub) => {
            if (sub.key !== subKey || sub.options.length <= MIN_OPTIONS) return sub;
            const options = sub.options.filter((opt) => opt.key !== optionKey);
            const answerId = sub.answerId === optionKey ? options[0].key : sub.answerId;
            const multiAnswerIds = sub.multiAnswerIds.filter((k) => k !== optionKey);
            return { ...sub, options, answerId, multiAnswerIds };
          }),
        };
      }),
    );
    clearError(`${subKey}.options`);
    clearError(`${subKey}.answer`);
  };

  const addSubquestion = (groupKey: string) => {
    setDrafts((current) =>
      current.map((draft) => {
        if (draft.key !== groupKey || draft.subquestions.length >= MAX_SUBQUESTIONS) return draft;
        const lastType =
          draft.subquestions[draft.subquestions.length - 1]?.type ?? 'number';
        return {
          ...draft,
          subquestions: [...draft.subquestions, createLeafDraft(lastType)],
        };
      }),
    );
  };

  const removeSubquestion = (groupKey: string, subKey: string) => {
    setDrafts((current) =>
      current.map((draft) => {
        if (draft.key !== groupKey || draft.subquestions.length <= 1) return draft;
        return {
          ...draft,
          subquestions: draft.subquestions.filter((sub) => sub.key !== subKey),
        };
      }),
    );
    setErrors({});
  };

  const addQuestion = () => {
    setDrafts((current) => [...current, createQuestion()]);
    setErrors({});
    setFormError(null);
  };

  const removeQuestion = (key: string) => {
    setDrafts((current) =>
      current.length <= 1 ? current : current.filter((draft) => draft.key !== key),
    );
    setErrors({});
    setFormError(null);
  };

  const resetConstructor = () => {
    const freshDrafts = [createQuestion()];
    setTitle('');
    setDescription('');
    setDrafts(freshDrafts);
    setHomeworkFormat('test');
    setAlwaysManualReview(false);
    setErrors({});
    setFormError(null);
    setSavedSnapshot((prev) => ({
      ...prev,
      constructor: JSON.stringify({
        title: '',
        description: '',
        drafts: freshDrafts,
        homeworkFormat: 'test' as HomeworkFormat,
        alwaysManualReview: false,
      }),
    }));
  };

  const draftsHaveOpen = drafts.some((draft) =>
    draft.type === 'group'
      ? draft.subquestions.some((sub) => sub.type === 'open')
      : draft.type === 'open',
  );
  const effectiveFormat: HomeworkFormat = draftsHaveOpen ? 'solution' : homeworkFormat;

  const buildPayload = (): PublishBody | null => {
    const nextErrors: Record<string, string> = {};

    if (!title.trim()) {
      nextErrors.title = 'Укажите название работы.';
    }

    const reservedIds = new Set<string>();
    for (const draft of drafts) {
      const existingId = draft.originalId?.trim();
      if (existingId) reservedIds.add(existingId);
      if (draft.type === 'group') {
        for (const sub of draft.subquestions) {
          const existingSubId = sub.originalId?.trim();
          if (existingSubId) reservedIds.add(existingSubId);
        }
      }
    }

    const usedIds = new Set<string>();
    const allocateId = (
      originalId: string | undefined,
      fallbackPrefix: string,
      startIndex: number,
    ): string => {
      const clean = originalId?.trim();
      if (clean && !usedIds.has(clean)) {
        usedIds.add(clean);
        return clean;
      }
      let n = startIndex;
      let candidate = `${fallbackPrefix}${n}`;
      while (usedIds.has(candidate) || reservedIds.has(candidate)) {
        n += 1;
        candidate = `${fallbackPrefix}${n}`;
      }
      usedIds.add(candidate);
      return candidate;
    };

    const questions: PublishQuestion[] = drafts.map((draft, index) => {
      const topId = allocateId(draft.originalId, 'q', index + 1);
      if (draft.type === 'group') {
        const prompt = draft.prompt.trim();
        if (!prompt) {
          nextErrors[`${draft.key}.prompt`] = 'Напишите общее условие группы заданий.';
        }
        const cleanNumber = draft.number.trim();
        if (cleanNumber.length > MAX_NUMBER) {
          nextErrors[`${draft.key}.customNumber`] = `Номер не длиннее ${MAX_NUMBER} символов.`;
        }
        const groupVisualRes = draftToVisual(draft.visual);
        if (!groupVisualRes.ok) {
          nextErrors[`${draft.key}.visual`] = groupVisualRes.error;
        }
        const groupSolution = draft.solution.trim();
        if (groupSolution.length > 6000) {
          nextErrors[`${draft.key}.solution`] = 'Пошаговое решение не длиннее 6000 символов.';
        }
        const subquestions = draft.subquestions.map((sub, subIdx) =>
          validateAndBuildLeaf(
            sub,
            allocateId(sub.originalId, `${topId}_`, subIdx + 1),
            nextErrors,
          ),
        );
        return {
          id: topId,
          type: 'group',
          prompt,
          ...(cleanNumber ? { number: cleanNumber } : {}),
          ...(draft.topic.trim() ? { topic: draft.topic.trim() } : {}),
          ...(draft.hint.trim() ? { hint: draft.hint.trim() } : {}),
          ...(groupSolution ? { solution: groupSolution } : {}),
          ...(groupVisualRes.ok && groupVisualRes.visual
            ? { visual: groupVisualRes.visual }
            : {}),
          subquestions,
        };
      }

      return validateAndBuildLeaf(
        { ...draft, type: draft.type },
        topId,
        nextErrors,
      );
    });

    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      return null;
    }

    setErrors({});

    let hasOpen = false;
    let hasAuto = false;
    for (const q of questions) {
      if (q.type === 'group') {
        for (const sub of q.subquestions) {
          if (sub.type === 'open') hasOpen = true;
          else hasAuto = true;
        }
      } else if (q.type === 'open') {
        hasOpen = true;
      } else {
        hasAuto = true;
      }
    }
    const isTest = effectiveFormat === 'test' && !hasOpen;
    const gradingMode: GradingMode = isTest
      ? 'auto'
      : alwaysManualReview
        ? 'manual'
        : hasOpen && hasAuto
          ? 'mixed'
          : hasOpen
            ? 'manual'
            : 'mixed';
    const allowAttachments = !isTest;
    const initialModuleId =
      initialHomework?.data.moduleId !== undefined
        ? initialHomework.data.moduleId
        : initialHomework?.module_id;

    return {
      title: title.trim(),
      description: description.trim(),
      questions,
      gradingMode,
      allowAttachments,
      ...(initialModuleId !== undefined && initialModuleId !== null
        ? { moduleId: initialModuleId }
        : {}),
    };
  };

  const handlePublish = async () => {
    if (publishing) return;
    setFormError(null);

    const payload = buildPayload();
    if (!payload) return;

    setPublishing(true);
    try {
      if (isEditing && initialHomework) {
        const response = await updateHomework(secret, initialHomework.id, payload, apiMode);
        setSavedSnapshot({ constructor: currentConstructorSnapshot, json: jsonText });
        showToast({ title: 'Работа сохранена', type: 'success', timeout: 4000 });
        onSaved?.(response.homework);
        onPublished?.();
      } else {
        const response = await publishHomework(secret, payload, apiMode);
        showToast({ title: 'Работа опубликована', type: 'success', timeout: 4000 });
        if (!onCancel) {
          resetConstructor();
        } else {
          setSavedSnapshot({ constructor: currentConstructorSnapshot, json: jsonText });
        }
        onSaved?.(response.homework);
        onPublished?.();
      }
    } catch (error) {
      setFormError(
        error instanceof ApiError && error.message
          ? error.message
          : isEditing
            ? GENERIC_SAVE_ERROR
            : GENERIC_PUBLISH_ERROR,
      );
    } finally {
      setPublishing(false);
    }
  };

  const handleLoadExample = () => {
    setJsonText(JSON.stringify(EXAMPLE_HOMEWORK, null, 2));
    setJsonError(null);
  };

  const handleJsonPublish = async () => {
    if (publishing) return;
    setJsonError(null);

    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonText);
    } catch (error) {
      const detail = error instanceof Error ? error.message : '';
      setJsonError(detail ? `JSON содержит ошибку. ${detail}` : 'JSON содержит ошибку.');
      return;
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      setJsonError('JSON должен содержать объект работы.');
      return;
    }

    setPublishing(true);
    try {
      if (isEditing && initialHomework) {
        const response = await updateHomework(secret, initialHomework.id, parsed, apiMode);
        setSavedSnapshot({ constructor: currentConstructorSnapshot, json: jsonText });
        showToast({ title: 'Работа сохранена', type: 'success', timeout: 4000 });
        setJsonError(null);
        onSaved?.(response.homework);
        onPublished?.();
      } else {
        const response = await publishHomework(secret, parsed, apiMode);
        showToast({ title: 'Работа опубликована', type: 'success', timeout: 4000 });
        if (!onCancel) {
          setJsonText('');
          setSavedSnapshot((prev) => ({ ...prev, json: '' }));
        } else {
          setSavedSnapshot({ constructor: currentConstructorSnapshot, json: jsonText });
        }
        setJsonError(null);
        onSaved?.(response.homework);
        onPublished?.();
      }
    } catch (error) {
      setJsonError(
        error instanceof ApiError && error.message
          ? error.message
          : isEditing
            ? GENERIC_SAVE_ERROR
            : GENERIC_PUBLISH_ERROR,
      );
    } finally {
      setPublishing(false);
    }
  };

  const errorCount = Object.keys(errors).length;
  const submitLabel = publishing
    ? isEditing
      ? 'Сохраняем…'
      : 'Публикуем…'
    : isEditing
      ? 'Сохранить'
      : 'Опубликовать';

  return (
    <div className={showHeader ? 'editor editor--managed' : 'editor'}>
      {showHeader ? (
        <div className="editor__top">
          {onCancel ? (
            <button
              type="button"
              className="btn btn--quiet editor__back"
              onClick={onCancel}
              disabled={publishing}
            >
              <ArrowLeft size={17} aria-hidden="true" />
              Все задания
            </button>
          ) : null}
          <h2 className="editor__heading">
            {isEditing ? 'Редактирование работы' : 'Новая работа'}
          </h2>
        </div>
      ) : (
        <h2 className="sr-only">
          {isEditing ? 'Редактирование работы' : 'Конструктор домашней работы'}
        </h2>
      )}

      <Tabs.Root defaultValue="constructor">
      <Tabs.List className="editor-modes" aria-label="Режим редактирования">
        <Tabs.Tab className="editor-mode" value="constructor">
          Конструктор
        </Tabs.Tab>
        <Tabs.Tab className="editor-mode" value="json">
          JSON
        </Tabs.Tab>
      </Tabs.List>

      <datalist id={topicsListId}>
        {topics.map((topic, index) => (
          <option key={`${topic}-${index}`} value={topic} />
        ))}
      </datalist>

      <Tabs.Panel className="sheet editor-panel" value="constructor">
        <div className="editor-fields">
          <Field.Root className="field">
            <Field.Label htmlFor={`${uid}-title`}>Название работы</Field.Label>
            <input
              id={`${uid}-title`}
              className="input"
              type="text"
              maxLength={MAX_TITLE}
              value={title}
              onChange={(event) => {
                setTitle(event.target.value);
                clearError('title');
              }}
              aria-invalid={errors.title ? true : undefined}
              aria-describedby={errors.title ? `${uid}-title-error` : undefined}
            />
            {errors.title ? (
              <p className="field__error" id={`${uid}-title-error`}>
                {errors.title}
              </p>
            ) : null}
          </Field.Root>

          <Field.Root className="field">
            <Field.Label htmlFor={`${uid}-description`}>Описание</Field.Label>
            <textarea
              id={`${uid}-description`}
              className="input editor-textarea"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              rows={3}
            />
            <p className="field__hint">Необязательно. Видно перед началом работы.</p>
          </Field.Root>

          <div className="field">
            <span className="field__label">Формат работы</span>
            <div className="hw-format-picker" role="group" aria-label="Формат домашней работы">
              <button
                type="button"
                className={`hw-format-option${effectiveFormat === 'test' ? ' hw-format-option--active' : ''}`}
                aria-pressed={effectiveFormat === 'test'}
                disabled={draftsHaveOpen}
                onClick={() => {
                  setHomeworkFormat('test');
                  setAlwaysManualReview(false);
                }}
              >
                <span className="hw-format-option__title">Тест</span>
                <span className="hw-format-option__desc">
                  Автопроверка без фото, ученик сразу видит результат
                </span>
              </button>
              <button
                type="button"
                className={`hw-format-option${effectiveFormat === 'solution' ? ' hw-format-option--active' : ''}`}
                aria-pressed={effectiveFormat === 'solution'}
                onClick={() => setHomeworkFormat('solution')}
              >
                <span className="hw-format-option__title">С решением</span>
                <span className="hw-format-option__desc">
                  Можно прикреплять фото, PDF и развёрнутые ответы
                </span>
              </button>
            </div>
            {draftsHaveOpen ? (
              <p className="field__hint">
                В работе есть задание с развёрнутым ответом — формат «Тест» недоступен.
              </p>
            ) : effectiveFormat === 'solution' ? (
              <label className="editor-manual-check">
                <input
                  type="checkbox"
                  checked={alwaysManualReview}
                  onChange={(event) => setAlwaysManualReview(event.target.checked)}
                />
                <span>
                  Всегда отправлять на ручную проверку, даже если ученик не прикрепил фото
                </span>
              </label>
            ) : null}
          </div>
        </div>

        <hr className="editor-rule" />

        {errorCount > 0 ? (
          <div className="notice notice--error editor-summary" role="alert">
            Проверьте выделенные поля.
          </div>
        ) : null}

        <ol className="editor-questions">
          {drafts.map((draft, index) => {
            const promptError = errors[`${draft.key}.prompt`];
            const customNumberError = errors[`${draft.key}.customNumber`];
            const headingNumber = draft.number.trim() || String(index + 1);

            return (
              <li className="editor-question" key={draft.key}>
                <div className="editor-question__head">
                  <h3 className="editor-question__title num">
                    {draft.type === 'group' ? `Группа ${headingNumber}` : `Задание ${headingNumber}`}
                  </h3>
                  <button
                    className="btn btn--quiet editor-remove"
                    type="button"
                    onClick={() => removeQuestion(draft.key)}
                    disabled={drafts.length <= 1}
                  >
                    <X size={16} aria-hidden="true" />
                    Удалить
                  </button>
                </div>

                <div className="editor-fields">
                  <div className="editor-grid editor-grid--meta">
                    <Field.Root className="field">
                      <Field.Label htmlFor={`${draft.key}-custom-number`}>Номер</Field.Label>
                      <input
                        id={`${draft.key}-custom-number`}
                        className="input num"
                        type="text"
                        maxLength={MAX_NUMBER}
                        placeholder={String(index + 1)}
                        value={draft.number}
                        onChange={(event) => {
                          updateDraft(draft.key, { number: event.target.value });
                          clearError(`${draft.key}.customNumber`);
                        }}
                        aria-invalid={customNumberError ? true : undefined}
                      />
                      {customNumberError ? (
                        <p className="field__error">{customNumberError}</p>
                      ) : null}
                    </Field.Root>

                    <Field.Root className="field">
                      <Field.Label htmlFor={`${draft.key}-type`}>Тип задания</Field.Label>
                      <AppSelect
                        id={`${draft.key}-type`}
                        className="editor-select"
                        value={draft.type}
                        onValueChange={(nextValue) => {
                          const nextType = nextValue as EditorQuestionType;
                          updateDraft(draft.key, {
                            type: nextType,
                            ...(nextType === 'group' && draft.subquestions.length === 0
                              ? { subquestions: [createLeafDraft('number')] }
                              : {}),
                          });
                          setErrors({});
                        }}
                        options={(Object.keys(TOP_TYPE_LABELS) as EditorQuestionType[]).map(
                          (type) => ({
                            value: type,
                            label: TOP_TYPE_LABELS[type],
                          }),
                        )}
                      />
                    </Field.Root>

                    <Field.Root className="field">
                      <Field.Label htmlFor={`${draft.key}-topic`}>Тема</Field.Label>
                      <input
                        id={`${draft.key}-topic`}
                        className="input"
                        type="text"
                        list={topicsListId}
                        autoComplete="off"
                        value={draft.topic}
                        onChange={(event) =>
                          updateDraft(draft.key, { topic: event.target.value })
                        }
                      />
                    </Field.Root>
                  </div>

                  <Field.Root className="field">
                    <Field.Label htmlFor={`${draft.key}-prompt`}>
                      {draft.type === 'group' ? 'Общее условие' : 'Условие'}
                    </Field.Label>
                    <textarea
                      id={`${draft.key}-prompt`}
                      className="input editor-textarea"
                      value={draft.prompt}
                      onChange={(event) => {
                        updateDraft(draft.key, { prompt: event.target.value });
                        clearError(`${draft.key}.prompt`);
                      }}
                      aria-invalid={promptError ? true : undefined}
                      aria-describedby={promptError ? `${draft.key}-prompt-error` : undefined}
                      rows={2}
                    />
                    <p className="field__hint">
                      Формулы пишите в <code>$...$</code>, например{' '}
                      <MathText text={'$\\frac{1}{2}$'} />.
                    </p>
                    {draft.prompt.trim() ? (
                      <div className="editor-preview">
                        <span className="meta">Предпросмотр</span>
                        <MathText className="editor-preview__value" text={draft.prompt} />
                      </div>
                    ) : null}
                    {promptError ? (
                      <p className="field__error" id={`${draft.key}-prompt-error`}>
                        {promptError}
                      </p>
                    ) : null}
                  </Field.Root>

                  <VisualDraftSection
                    idPrefix={draft.key}
                    visual={draft.visual}
                    error={errors[`${draft.key}.visual`]}
                    onChange={(nextVisual) => {
                      updateDraft(draft.key, { visual: nextVisual });
                      clearError(`${draft.key}.visual`);
                    }}
                  />

                  <Field.Root className="field">
                    <Field.Label htmlFor={`${draft.key}-solution`}>
                      Пошаговое решение (необязательно)
                    </Field.Label>
                    <textarea
                      id={`${draft.key}-solution`}
                      className="input editor-textarea editor-textarea--short"
                      value={draft.solution}
                      placeholder="Разбор решения для показа после проверки…"
                      onChange={(event) => {
                        updateDraft(draft.key, { solution: event.target.value });
                        clearError(`${draft.key}.solution`);
                      }}
                      rows={2}
                    />
                    {errors[`${draft.key}.solution`] ? (
                      <p className="field__error">{errors[`${draft.key}.solution`]}</p>
                    ) : null}
                    {draft.solution.trim() ? (
                      <QuestionSolutionBlock solution={draft.solution} />
                    ) : null}
                  </Field.Root>

                  <Field.Root className="field">
                    <Field.Label htmlFor={`${draft.key}-hint`}>Подсказка</Field.Label>
                    <textarea
                      id={`${draft.key}-hint`}
                      className="input editor-textarea editor-textarea--short"
                      value={draft.hint}
                      onChange={(event) =>
                        updateDraft(draft.key, { hint: event.target.value })
                      }
                      rows={2}
                    />
                    <p className="field__hint">Необязательно.</p>
                    {draft.hint.trim() ? (
                      <div className="editor-preview">
                        <span className="meta">Предпросмотр</span>
                        <MathText className="editor-preview__value" text={draft.hint} />
                      </div>
                    ) : null}
                  </Field.Root>

                  {draft.type === 'group' ? (
                    <div className="editor-subquestions">
                      <p className="field__label">Подзадания</p>
                      <ol className="editor-sublist">
                        {draft.subquestions.map((sub, subIdx) => {
                          const subLabel = sub.number.trim() || defaultSubNumber(subIdx);
                          const subPromptError = errors[`${sub.key}.prompt`];
                          const subNumberError = errors[`${sub.key}.customNumber`];

                          return (
                            <li key={sub.key} className="editor-subcard">
                              <div className="editor-subcard__head">
                                <span className="editor-subcard__title num">
                                  Пункт {subLabel}
                                </span>
                                <button
                                  className="btn btn--quiet editor-remove"
                                  type="button"
                                  onClick={() => removeSubquestion(draft.key, sub.key)}
                                  disabled={draft.subquestions.length <= 1}
                                >
                                  <X size={15} aria-hidden="true" />
                                  Удалить
                                </button>
                              </div>

                              <div className="editor-fields">
                                <div className="editor-grid editor-grid--meta">
                                  <Field.Root className="field">
                                    <Field.Label htmlFor={`${sub.key}-custom-number`}>
                                      Номер пункта
                                    </Field.Label>
                                    <input
                                      id={`${sub.key}-custom-number`}
                                      className="input num"
                                      type="text"
                                      maxLength={MAX_NUMBER}
                                      placeholder={defaultSubNumber(subIdx)}
                                      value={sub.number}
                                      onChange={(event) => {
                                        updateSubDraft(draft.key, sub.key, {
                                          number: event.target.value,
                                        });
                                        clearError(`${sub.key}.customNumber`);
                                      }}
                                      aria-invalid={subNumberError ? true : undefined}
                                    />
                                    {subNumberError ? (
                                      <p className="field__error">{subNumberError}</p>
                                    ) : null}
                                  </Field.Root>

                                  <Field.Root className="field">
                                    <Field.Label htmlFor={`${sub.key}-type`}>Тип</Field.Label>
                                    <AppSelect
                                      id={`${sub.key}-type`}
                                      className="editor-select"
                                      value={sub.type}
                                      onValueChange={(nextValue) => {
                                        updateSubDraft(draft.key, sub.key, {
                                          type: nextValue as EditorLeafType,
                                        });
                                        setErrors({});
                                      }}
                                      options={(
                                        Object.keys(LEAF_TYPE_LABELS) as EditorLeafType[]
                                      ).map((type) => ({
                                        value: type,
                                        label: LEAF_TYPE_LABELS[type],
                                      }))}
                                    />
                                  </Field.Root>

                                  <Field.Root className="field">
                                    <Field.Label htmlFor={`${sub.key}-topic`}>
                                      Тема (необяз.)
                                    </Field.Label>
                                    <input
                                      id={`${sub.key}-topic`}
                                      className="input"
                                      type="text"
                                      list={topicsListId}
                                      autoComplete="off"
                                      placeholder={draft.topic.trim() || 'Наследуется от группы'}
                                      value={sub.topic}
                                      onChange={(event) =>
                                        updateSubDraft(draft.key, sub.key, {
                                          topic: event.target.value,
                                        })
                                      }
                                    />
                                  </Field.Root>
                                </div>

                                <Field.Root className="field">
                                  <Field.Label htmlFor={`${sub.key}-prompt`}>
                                    Условие пункта
                                  </Field.Label>
                                  <textarea
                                    id={`${sub.key}-prompt`}
                                    className="input editor-textarea editor-textarea--short"
                                    rows={2}
                                    value={sub.prompt}
                                    onChange={(event) => {
                                      updateSubDraft(draft.key, sub.key, {
                                        prompt: event.target.value,
                                      });
                                      clearError(`${sub.key}.prompt`);
                                    }}
                                    aria-invalid={subPromptError ? true : undefined}
                                  />
                                  {sub.prompt.trim() ? (
                                    <div className="editor-preview">
                                      <span className="meta">Предпросмотр</span>
                                      <MathText
                                        className="editor-preview__value"
                                        text={sub.prompt}
                                      />
                                    </div>
                                  ) : null}
                                  {subPromptError ? (
                                    <p className="field__error">{subPromptError}</p>
                                  ) : null}
                                </Field.Root>

                                <LeafAnswerFields
                                  draft={sub}
                                  errors={errors}
                                  onPatch={(patch) => updateSubDraft(draft.key, sub.key, patch)}
                                  onClearError={clearError}
                                  onOptionText={(optKey, text) =>
                                    updateSubOptionText(draft.key, sub.key, optKey, text)
                                  }
                                  onAddOption={() => addSubOption(draft.key, sub.key)}
                                  onRemoveOption={(optKey) =>
                                    removeSubOption(draft.key, sub.key, optKey)
                                  }
                                />

                                <VisualDraftSection
                                  idPrefix={sub.key}
                                  visual={sub.visual}
                                  error={errors[`${sub.key}.visual`]}
                                  onChange={(nextVisual) => {
                                    updateSubDraft(draft.key, sub.key, { visual: nextVisual });
                                    clearError(`${sub.key}.visual`);
                                  }}
                                />

                                <Field.Root className="field">
                                  <Field.Label htmlFor={`${sub.key}-solution`}>
                                    Пошаговое решение (необяз.)
                                  </Field.Label>
                                  <textarea
                                    id={`${sub.key}-solution`}
                                    className="input editor-textarea editor-textarea--short"
                                    rows={2}
                                    placeholder="Разбор решения для показа после проверки…"
                                    value={sub.solution}
                                    onChange={(event) => {
                                      updateSubDraft(draft.key, sub.key, {
                                        solution: event.target.value,
                                      });
                                      clearError(`${sub.key}.solution`);
                                    }}
                                  />
                                  {errors[`${sub.key}.solution`] ? (
                                    <p className="field__error">{errors[`${sub.key}.solution`]}</p>
                                  ) : null}
                                </Field.Root>

                                <Field.Root className="field">
                                  <Field.Label htmlFor={`${sub.key}-hint`}>
                                    Подсказка к пункту
                                  </Field.Label>
                                  <input
                                    id={`${sub.key}-hint`}
                                    className="input"
                                    type="text"
                                    placeholder="Необязательно"
                                    value={sub.hint}
                                    onChange={(event) =>
                                      updateSubDraft(draft.key, sub.key, {
                                        hint: event.target.value,
                                      })
                                    }
                                  />
                                </Field.Root>
                              </div>
                            </li>
                          );
                        })}
                      </ol>

                      <button
                        className="btn btn--secondary"
                        type="button"
                        onClick={() => addSubquestion(draft.key)}
                        disabled={draft.subquestions.length >= MAX_SUBQUESTIONS}
                      >
                        <Plus size={16} aria-hidden="true" />
                        Добавить подзадание
                      </button>
                    </div>
                  ) : (
                    <LeafAnswerFields
                      draft={{ ...draft, type: draft.type }}
                      errors={errors}
                      onPatch={(patch) => updateDraft(draft.key, patch)}
                      onClearError={clearError}
                      onOptionText={(optKey, text) =>
                        updateOptionText(draft.key, optKey, text)
                      }
                      onAddOption={() => addOption(draft.key)}
                      onRemoveOption={(optKey) => removeOption(draft.key, optKey)}
                    />
                  )}
                </div>
              </li>
            );
          })}
        </ol>

        <div className="editor-add">
          <button className="btn btn--secondary" type="button" onClick={addQuestion}>
            <Plus size={16} aria-hidden="true" />
            Добавить задание
          </button>
        </div>

        {formError ? (
          <div className="notice notice--error editor-summary" role="alert">
            {formError}
          </div>
        ) : null}

        <div className="editor-publish">
          <button
            className="btn"
            type="button"
            onClick={() => void handlePublish()}
            disabled={publishing}
          >
            {submitLabel}
          </button>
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
      </Tabs.Panel>

      <Tabs.Panel className="sheet editor-panel" value="json">
        <div className="editor-json">
          <Field.Root className="field">
            <Field.Label htmlFor={`${uid}-json`}>JSON работы</Field.Label>
            <textarea
              id={`${uid}-json`}
              className="textarea editor-json__area"
              value={jsonText}
              onChange={(event) => {
                setJsonText(event.target.value);
                if (jsonError) setJsonError(null);
              }}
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
              onClick={() => void handleJsonPublish()}
              disabled={publishing}
            >
              {submitLabel}
            </button>
            {!isEditing ? (
              <button
                className="btn btn--secondary"
                type="button"
                onClick={handleLoadExample}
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
      </Tabs.Root>
    </div>
  );
}
