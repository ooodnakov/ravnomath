import { parseExpression } from '../../../shared/math/expression.ts';
import { parseIntervalSet } from '../../../shared/math/interval.ts';
import { parseNumberSetInput } from '../../questions.ts';
import type { HomeworkFormat } from '../../questions.ts';
import type { GradingMode } from '../../types.ts';
import { draftToVisual } from './visualDraftModel.ts';
import {
  INTEGER_PATTERN,
  MAX_NUMBER,
  MAX_PLACEHOLDER_LEN,
  MAX_PROMPT_LEN,
  MAX_SOLUTION_LEN,
  MIN_MATCH_ITEMS,
  MIN_OPTIONS,
  parseVariablesList,
} from './questionDraftTypes.ts';
import type {
  LeafDraft,
  PublishBody,
  PublishLeafQuestion,
  PublishQuestion,
  QuestionDraft,
  ValidateLeafOptions,
} from './questionDraftTypes.ts';

const DECIMAL_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

export function validateAndBuildLeaf(
  draft: LeafDraft,
  id: string,
  nextErrors: Record<string, string>,
  options: ValidateLeafOptions = {},
): PublishLeafQuestion {
  const mode = options.mode ?? 'homework';
  const isBank = mode === 'bank';

  const prompt = draft.prompt.trim();
  if (!prompt) {
    nextErrors[`${draft.key}.prompt`] = 'Напишите условие задания.';
  } else if (isBank && prompt.length > MAX_PROMPT_LEN) {
    nextErrors[`${draft.key}.prompt`] = 'Условие задания не должно превышать 2000 символов.';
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
  if (solution.length > MAX_SOLUTION_LEN) {
    nextErrors[`${draft.key}.solution`] = isBank
      ? 'Пошаговое решение не должно превышать 6000 символов.'
      : 'Пошаговое решение не длиннее 6000 символов.';
  }

  let resolvedMaxPoints: number | undefined;
  const maxPtsRaw = draft.maxPoints.trim();
  if (isBank) {
    const parsed = Number(maxPtsRaw);
    if (!maxPtsRaw || !Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
      nextErrors[`${draft.key}.maxPoints`] =
        'Максимум баллов должен быть целым числом от 1 до 100.';
    } else {
      resolvedMaxPoints = parsed;
    }
  } else if (draft.type === 'open') {
    if (maxPtsRaw) {
      const parsed = Number(maxPtsRaw);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
        nextErrors[`${draft.key}.maxPoints`] = 'Укажите целое число от 1 до 100.';
      } else {
        resolvedMaxPoints = parsed;
      }
    }
  } else if (maxPtsRaw) {
    const parsed = Number(maxPtsRaw);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 100) {
      resolvedMaxPoints = parsed;
    }
  }

  const base: PublishLeafQuestion = {
    id,
    type: draft.type,
    prompt,
    ...(cleanNumber ? { number: cleanNumber } : {}),
    ...(draft.topic.trim() ? { topic: draft.topic.trim() } : {}),
    ...(draft.hint.trim() ? { hint: draft.hint.trim() } : {}),
    ...(solution ? { solution } : {}),
    ...(visualResult.ok && visualResult.visual ? { visual: visualResult.visual } : {}),
    ...(resolvedMaxPoints !== undefined ? { maxPoints: resolvedMaxPoints } : {}),
  };

  if (draft.type === 'choice' || draft.type === 'multi_choice') {
    const optionTexts = draft.options.map((option) => option.text.trim());
    if (optionTexts.length < MIN_OPTIONS) {
      nextErrors[`${draft.key}.options`] = 'Нужно не меньше двух вариантов.';
    } else if (optionTexts.some((text) => !text)) {
      nextErrors[`${draft.key}.options`] = 'Заполните все варианты ответа.';
    } else if (new Set(optionTexts).size !== optionTexts.length) {
      nextErrors[`${draft.key}.options`] = 'Варианты не должны повторяться.';
    }

    if (draft.type === 'choice') {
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
    } else if (!DECIMAL_PATTERN.test(normalized) || !Number.isFinite(parsed)) {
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
    const placeholder = draft.intervalPlaceholder.trim();
    if (placeholder.length > MAX_PLACEHOLDER_LEN) {
      nextErrors[`${draft.key}.placeholder`] =
        'Пример ввода должен быть не длиннее 160 символов.';
    }
    return {
      ...base,
      answer: raw,
      ...(placeholder ? { placeholder } : {}),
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
    const parsed = raw ? parseExpression(raw) : null;
    if (!raw) {
      nextErrors[`${draft.key}.expression`] = 'Введите эталонное выражение.';
    } else if (!parsed || !parsed.ok) {
      nextErrors[`${draft.key}.expression`] =
        isBank && parsed && !parsed.ok && parsed.error
          ? parsed.error
          : 'Не удалось разобрать выражение.';
    }
    const placeholder = draft.expressionPlaceholder.trim();
    if (placeholder.length > MAX_PLACEHOLDER_LEN) {
      nextErrors[`${draft.key}.placeholder`] =
        'Подсказка в поле ввода должна быть не длиннее 160 символов.';
    }
    const variables = isBank
      ? parsed && parsed.ok
        ? parsed.variables
        : []
      : parseVariablesList(draft.variablesText);
    return {
      ...base,
      answer: raw,
      ...(variables.length > 0 ? { variables } : {}),
      ...(placeholder ? { placeholder } : {}),
    };
  }

  if (draft.type === 'open') {
    return {
      ...base,
      ...(draft.openAnswer.trim() ? { answer: draft.openAnswer.trim() } : {}),
      ...(draft.rubric.trim() ? { rubric: draft.rubric.trim() } : {}),
    };
  }

  const numeratorRaw = draft.numerator.trim();
  const denominatorRaw = draft.denominator.trim();
  const numerator = Number(numeratorRaw);
  const denominator = Number(denominatorRaw);

  if (isBank) {
    if (
      !INTEGER_PATTERN.test(numeratorRaw) ||
      !INTEGER_PATTERN.test(denominatorRaw) ||
      denominator === 0
    ) {
      nextErrors[`${draft.key}.fraction`] =
        'Укажите целые числитель и знаменатель, знаменатель не равен нулю.';
    }
  } else {
    if (!INTEGER_PATTERN.test(numeratorRaw)) {
      nextErrors[`${draft.key}.numerator`] = 'Введите целое число.';
    }
    if (!INTEGER_PATTERN.test(denominatorRaw)) {
      nextErrors[`${draft.key}.denominator`] = 'Введите целое число.';
    } else if (denominator === 0) {
      nextErrors[`${draft.key}.denominator`] = 'Знаменатель не может быть нулём.';
    }
  }

  return { ...base, answer: `${numerator}/${denominator}` };
}

export function validateAndBuildLeafResult(
  draft: LeafDraft,
  id: string,
  options: ValidateLeafOptions = {},
):
  | { ok: true; question: PublishLeafQuestion }
  | { ok: false; errors: Record<string, string>; firstError: string } {
  const errors: Record<string, string> = {};
  const question = validateAndBuildLeaf(draft, id, errors, options);
  const errorValues = Object.values(errors);
  if (errorValues.length > 0) {
    return { ok: false, errors, firstError: errorValues[0] };
  }
  return { ok: true, question };
}

export interface BuildHomeworkPayloadInput {
  title: string;
  description: string;
  drafts: QuestionDraft[];
  effectiveFormat: HomeworkFormat;
  alwaysManualReview: boolean;
  initialModuleId?: string | null;
}

export function buildHomeworkPayload({
  title,
  description,
  drafts,
  effectiveFormat,
  alwaysManualReview,
  initialModuleId,
}: BuildHomeworkPayloadInput):
  | { ok: true; payload: PublishBody }
  | { ok: false; errors: Record<string, string> } {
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
      if (groupSolution.length > MAX_SOLUTION_LEN) {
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
        ...(groupVisualRes.ok && groupVisualRes.visual ? { visual: groupVisualRes.visual } : {}),
        subquestions,
      };
    }

    return validateAndBuildLeaf({ ...draft, type: draft.type }, topId, nextErrors);
  });

  if (Object.keys(nextErrors).length > 0) {
    return { ok: false, errors: nextErrors };
  }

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

  return {
    ok: true,
    payload: {
      title: title.trim(),
      description: description.trim(),
      questions,
      gradingMode,
      allowAttachments,
      ...(initialModuleId !== undefined && initialModuleId !== null
        ? { moduleId: initialModuleId }
        : {}),
    },
  };
}
