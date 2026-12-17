import { formatNumberSetValue, isQuestionGroup } from '../../questions.ts';
import type { AdminHomeworkRow, AnswerValue } from '../../types.ts';
import { emptyVisualDraft, visualToDraft } from './visualDraftModel.ts';
import {
  FRACTION_PATTERN,
  MAX_MATCH_ITEMS,
  MAX_OPTIONS,
  MIN_MATCH_ITEMS,
  MIN_OPTIONS,
} from './questionDraftTypes.ts';
import type {
  EditorLeafType,
  LeafDraft,
  LeafQuestionLike,
  MatchingLeftDraft,
  OptionDraft,
  QuestionDraft,
} from './questionDraftTypes.ts';

export * from './visualDraftModel.ts';
export * from './questionDraftTypes.ts';
export * from './questionDraftValidation.ts';

let draftSeq = 0;

export function nextDraftKey(prefix: string): string {
  draftSeq += 1;
  return `${prefix}-${draftSeq}`;
}

export function createOption(text = ''): OptionDraft {
  return { key: nextDraftKey('option'), text };
}

export function createMatchLeft(text = '', rightKey = ''): MatchingLeftDraft {
  return { key: nextDraftKey('match-left'), text, rightKey };
}

export function createLeafDraft(type: EditorLeafType = 'number'): LeafDraft {
  const options = [createOption(), createOption()];
  const matchRight = [createOption(), createOption()];
  const matchLeft = [
    createMatchLeft('', matchRight[0].key),
    createMatchLeft('', matchRight[1].key),
  ];
  return {
    key: nextDraftKey('sub'),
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

export function createQuestionDraft(): QuestionDraft {
  const leaf = createLeafDraft('choice');
  return {
    ...leaf,
    key: nextDraftKey('question'),
    type: 'choice',
    subquestions: [createLeafDraft('number'), createLeafDraft('number')],
  };
}

export function patchLeafOptionText<T extends LeafDraft>(
  leaf: T,
  optionKey: string,
  text: string,
): T {
  return {
    ...leaf,
    options: leaf.options.map((opt) => (opt.key === optionKey ? { ...opt, text } : opt)),
  };
}

export function addLeafOption<T extends LeafDraft>(leaf: T): T {
  if (leaf.options.length >= MAX_OPTIONS) return leaf;
  return { ...leaf, options: [...leaf.options, createOption()] };
}

export function removeLeafOption<T extends LeafDraft>(leaf: T, optionKey: string): T {
  if (leaf.options.length <= MIN_OPTIONS) return leaf;
  const options = leaf.options.filter((opt) => opt.key !== optionKey);
  const answerId = leaf.answerId === optionKey ? options[0].key : leaf.answerId;
  const multiAnswerIds = leaf.multiAnswerIds.filter((k) => k !== optionKey);
  return { ...leaf, options, answerId, multiAnswerIds };
}

export function toggleLeafMultiAnswer<T extends LeafDraft>(
  leaf: T,
  optionKey: string,
  checked: boolean,
): T {
  const multiAnswerIds = checked
    ? leaf.multiAnswerIds.includes(optionKey)
      ? leaf.multiAnswerIds
      : [...leaf.multiAnswerIds, optionKey]
    : leaf.multiAnswerIds.filter((k) => k !== optionKey);
  return { ...leaf, multiAnswerIds };
}

export function patchLeafMatchRightText<T extends LeafDraft>(
  leaf: T,
  rightKey: string,
  text: string,
): T {
  return {
    ...leaf,
    matchRight: leaf.matchRight.map((item) =>
      item.key === rightKey ? { ...item, text } : item,
    ),
  };
}

export function addLeafMatchRight<T extends LeafDraft>(leaf: T): T {
  if (leaf.matchRight.length >= MAX_MATCH_ITEMS) return leaf;
  return { ...leaf, matchRight: [...leaf.matchRight, createOption()] };
}

export function removeLeafMatchRight<T extends LeafDraft>(leaf: T, rightKey: string): T {
  if (leaf.matchRight.length <= MIN_MATCH_ITEMS) return leaf;
  const matchRight = leaf.matchRight.filter((item) => item.key !== rightKey);
  const fallbackKey = matchRight[0]?.key ?? '';
  const matchLeft = leaf.matchLeft.map((item) =>
    item.rightKey === rightKey ? { ...item, rightKey: fallbackKey } : item,
  );
  return { ...leaf, matchRight, matchLeft };
}

export function patchLeafMatchLeft<T extends LeafDraft>(
  leaf: T,
  leftKey: string,
  patch: Partial<Pick<MatchingLeftDraft, 'text' | 'rightKey'>>,
): T {
  return {
    ...leaf,
    matchLeft: leaf.matchLeft.map((item) =>
      item.key === leftKey ? { ...item, ...patch } : item,
    ),
  };
}

export function addLeafMatchLeft<T extends LeafDraft>(leaf: T): T {
  if (leaf.matchLeft.length >= MAX_MATCH_ITEMS) return leaf;
  return {
    ...leaf,
    matchLeft: [...leaf.matchLeft, createMatchLeft('', leaf.matchRight[0]?.key ?? '')],
  };
}

export function removeLeafMatchLeft<T extends LeafDraft>(leaf: T, leftKey: string): T {
  if (leaf.matchLeft.length <= MIN_MATCH_ITEMS) return leaf;
  return {
    ...leaf,
    matchLeft: leaf.matchLeft.filter((item) => item.key !== leftKey),
  };
}

export function parseFractionParts(answer: AnswerValue | undefined): {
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

function isEditorLeafType(value: unknown): value is EditorLeafType {
  return (
    value === 'choice' ||
    value === 'multi_choice' ||
    value === 'number' ||
    value === 'number_set' ||
    value === 'fraction' ||
    value === 'interval' ||
    value === 'expression' ||
    value === 'matching' ||
    value === 'open'
  );
}

export function leafToDraft(q: LeafQuestionLike): LeafDraft {
  const validType: EditorLeafType = isEditorLeafType(q.type) ? q.type : 'number';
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
    const rawOptions = Array.isArray(q.options) ? q.options : [];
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
    const rawOptions = Array.isArray(q.options) ? q.options : [];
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
      const nums = q.answer.filter(
        (n): n is number => typeof n === 'number' && Number.isFinite(n),
      );
      draft.numberSetAnswer = formatNumberSetValue(nums);
    }
  } else if (validType === 'fraction') {
    const { numerator, denominator } = parseFractionParts(q.answer);
    draft.numerator = numerator;
    draft.denominator = denominator;
  } else if (validType === 'interval') {
    draft.intervalAnswer = typeof q.answer === 'string' ? q.answer : '';
    draft.intervalPlaceholder = typeof q.placeholder === 'string' ? q.placeholder : '';
  } else if (validType === 'expression') {
    draft.expressionAnswer =
      typeof q.answer === 'string'
        ? q.answer
        : typeof q.correct === 'string'
          ? q.correct
          : '';
    draft.variablesText = Array.isArray(q.variables) ? q.variables.join(', ') : '';
    draft.expressionPlaceholder = typeof q.placeholder === 'string' ? q.placeholder : '';
  } else if (validType === 'matching') {
    const rawRight = Array.isArray(q.right) ? q.right : [];
    const rightDrafts = rawRight.map((text) => createOption(String(text)));
    while (rightDrafts.length < MIN_MATCH_ITEMS) {
      rightDrafts.push(createOption());
    }
    const rawLeft = Array.isArray(q.left) ? q.left : [];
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
    return [createQuestionDraft()];
  }

  return data.questions.map((q) => {
    if (isQuestionGroup(q)) {
      const subs = Array.isArray(q.subquestions) ? q.subquestions.map(leafToDraft) : [];
      const base = createLeafDraft('number');
      return {
        ...base,
        key: nextDraftKey('question'),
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
      key: nextDraftKey('question'),
      subquestions: [createLeafDraft('number'), createLeafDraft('number')],
    };
  });
}
