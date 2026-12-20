import {
  cleanNumber,
  defaultSubNumber,
  formatFullQuestionNumber,
  isQuestionGroup,
  isRecord,
  isSafeImageUrl,
  VISUAL_KINDS,
  type FlattenedQuestion,
  type HomeworkData,
  type HomeworkExamKind,
  type HomeworkExamMeta,
  type HomeworkExamMode,
  type HomeworkExamSlotMeta,
  type HomeworkLike,
  type HomeworkQuestion,
  type HomeworkSnapshotData,
  type LeafQuestion,
  type QuestionVisual,
  type QuestionVisualKind,
  type SanitizedHomeworkData,
  type SanitizeHomeworkOptions,
} from './types.ts';

export function sanitizeVisual(visual: unknown): QuestionVisual | undefined {
  if (!isRecord(visual)) return undefined;
  if (typeof visual.kind !== 'string' || !VISUAL_KINDS.has(visual.kind)) return undefined;
  const kind = visual.kind as QuestionVisualKind;
  const safeUrl =
    typeof visual.url === 'string' && isSafeImageUrl(visual.url) ? visual.url.trim() : undefined;
  if (kind === 'image' && !safeUrl) return undefined;
  return {
    kind,
    ...(typeof visual.spec === 'string' && visual.spec.trim() ? { spec: visual.spec } : {}),
    ...(safeUrl ? { url: safeUrl } : {}),
    ...(typeof visual.alt === 'string' && visual.alt.trim() ? { alt: visual.alt.trim() } : {}),
    ...(typeof visual.caption === 'string' && visual.caption.trim() ? { caption: visual.caption.trim() } : {}),
  };
}

export function sanitizeLeaf(q: LeafQuestion, includeAnswers: boolean): LeafQuestion {
  const {
    id,
    type,
    prompt,
    options,
    left,
    right,
    visual,
    solution,
    topic,
    hint,
    maxPoints,
    placeholder,
    variables,
    number,
    answer,
    correct,
  } = q;
  const cleanNum = cleanNumber(number);
  const cleanVisual = sanitizeVisual(visual);
  const cleanVariables = Array.isArray(variables)
    ? variables
        .filter((v): v is string => typeof v === 'string' && Boolean(v.trim()))
        .map((v) => v.trim())
    : [];
  return {
    id,
    type,
    prompt,
    ...(cleanNum ? { number: cleanNum } : {}),
    ...(options ? { options } : {}),
    ...(left ? { left } : {}),
    ...(right ? { right } : {}),
    ...(cleanVisual ? { visual: cleanVisual } : {}),
    ...(typeof topic === 'string' && topic.trim() ? { topic: topic.trim() } : {}),
    ...(hint ? { hint } : {}),
    ...(typeof maxPoints === 'number' && Number.isInteger(maxPoints) ? { maxPoints } : {}),
    ...(typeof placeholder === 'string' && placeholder.trim() ? { placeholder: placeholder.trim() } : {}),
    ...(cleanVariables.length > 0 ? { variables: cleanVariables } : {}),
    ...(includeAnswers && answer !== undefined ? { answer } : {}),
    ...(includeAnswers && type === 'expression' && typeof correct === 'string' && correct.trim()
      ? { correct }
      : {}),
    ...(includeAnswers && typeof solution === 'string' && solution.trim() ? { solution } : {}),
  };
}

const VALID_EXAM_KINDS = new Set<HomeworkExamKind>([
  'oge',
  'ege_profile',
  'ege_base',
  'vpr5',
  'vpr6',
  'vpr7',
  'vpr8',
]);

const VALID_EXAM_MODES = new Set<HomeworkExamMode>(['part1', 'full']);

export function sanitizeExamMeta(raw: unknown): HomeworkExamMeta | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  const exam = rec.exam;
  const mode = rec.mode;
  if (typeof exam !== 'string' || !VALID_EXAM_KINDS.has(exam as HomeworkExamKind)) return undefined;
  if (typeof mode !== 'string' || !VALID_EXAM_MODES.has(mode as HomeworkExamMode)) return undefined;

  const durationMinutes = Number(rec.durationMinutes);
  const totalSlots = Number(rec.totalSlots);
  const slotsMatched = Number(rec.slotsMatched);
  const maxPrimaryScore = Number(rec.maxPrimaryScore);
  if (
    !Number.isFinite(durationMinutes) ||
    durationMinutes <= 0 ||
    !Number.isFinite(totalSlots) ||
    totalSlots < 0 ||
    !Number.isFinite(slotsMatched) ||
    slotsMatched < 0 ||
    !Number.isFinite(maxPrimaryScore) ||
    maxPrimaryScore < 0
  ) {
    return undefined;
  }

  const slots: Record<string, HomeworkExamSlotMeta> = {};
  if (rec.slots && typeof rec.slots === 'object' && !Array.isArray(rec.slots)) {
    for (const [qId, slotRaw] of Object.entries(rec.slots as Record<string, unknown>)) {
      if (!qId || !slotRaw || typeof slotRaw !== 'object' || Array.isArray(slotRaw)) continue;
      const slot = slotRaw as Record<string, unknown>;
      const slotNumber = Number(slot.slotNumber);
      const maxPoints = Number(slot.maxPoints);
      if (!Number.isFinite(slotNumber) || slotNumber <= 0) continue;
      if (!Number.isFinite(maxPoints) || maxPoints <= 0) continue;
      slots[qId] = {
        slotNumber: Math.trunc(slotNumber),
        label:
          typeof slot.label === 'string' && slot.label.trim()
            ? slot.label.trim().slice(0, 120)
            : `№${Math.trunc(slotNumber)}`,
        isGeometry: Boolean(slot.isGeometry),
        maxPoints: Math.trunc(maxPoints),
      };
    }
  }

  const seed = typeof rec.seed === 'string' && rec.seed.trim() ? rec.seed.trim().slice(0, 80) : undefined;

  return {
    exam: exam as HomeworkExamKind,
    mode: mode as HomeworkExamMode,
    ...(seed ? { seed } : {}),
    durationMinutes: Math.trunc(durationMinutes),
    totalSlots: Math.trunc(totalSlots),
    slotsMatched: Math.trunc(slotsMatched),
    maxPrimaryScore: Math.trunc(maxPrimaryScore),
    slots,
  };
}

export function sanitizeHomework(
  h: HomeworkData,
  { includeAnswers = false }: SanitizeHomeworkOptions = {},
): SanitizedHomeworkData {
  const cleanExamMeta = sanitizeExamMeta(h.examMeta);
  return {
    title: h.title,
    description: typeof h.description === 'string' ? h.description : '',
    questions: (Array.isArray(h.questions) ? h.questions : []).map((q): HomeworkQuestion => {
      if (isQuestionGroup(q)) {
        const cleanNum = cleanNumber(q.number);
        const topic = typeof q.topic === 'string' && q.topic.trim() ? q.topic.trim() : '';
        const cleanVisual = sanitizeVisual(q.visual);
        return {
          id: q.id,
          type: 'group',
          prompt: q.prompt,
          ...(cleanNum ? { number: cleanNum } : {}),
          ...(topic ? { topic } : {}),
          ...(q.hint ? { hint: q.hint } : {}),
          ...(cleanVisual ? { visual: cleanVisual } : {}),
          ...(includeAnswers && typeof q.solution === 'string' && q.solution.trim()
            ? { solution: q.solution }
            : {}),
          subquestions: (Array.isArray(q.subquestions) ? q.subquestions : []).map((sub) =>
            sanitizeLeaf(sub, includeAnswers),
          ),
        };
      }
      return sanitizeLeaf(q, includeAnswers);
    }),
    ...(cleanExamMeta ? { examMeta: cleanExamMeta } : {}),
  };
}

export function flattenQuestions(
  homeworkOrQuestions:
    | HomeworkLike
    | ReadonlyArray<HomeworkQuestion | FlattenedQuestion>
    | null
    | undefined,
): FlattenedQuestion[] {
  const list: ReadonlyArray<HomeworkQuestion | FlattenedQuestion> = Array.isArray(homeworkOrQuestions)
    ? homeworkOrQuestions
    : homeworkOrQuestions && 'questions' in homeworkOrQuestions && Array.isArray(homeworkOrQuestions.questions)
      ? homeworkOrQuestions.questions
      : [];
  const out: FlattenedQuestion[] = [];
  for (let i = 0; i < list.length; i += 1) {
    const q = list[i];
    if (!q || typeof q !== 'object') continue;
    const topNum = cleanNumber(q.number) || String(i + 1);
    if (isQuestionGroup(q)) {
      const subs = Array.isArray(q.subquestions) ? q.subquestions : [];
      const parentTopic = typeof q.topic === 'string' && q.topic.trim() ? q.topic.trim() : undefined;
      const parentHint = typeof q.hint === 'string' && q.hint.trim() ? q.hint.trim() : undefined;
      const parentVisual = sanitizeVisual(q.visual);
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
          ...(parentVisual ? { parentVisual } : {}),
        });
      }
    } else {
      const maybeFlat = q as FlattenedQuestion;
      const existingDisplay = cleanNumber(maybeFlat.displayNumber);
      out.push({
        ...q,
        number: topNum,
        displayNumber: maybeFlat.parentId && existingDisplay ? existingDisplay : topNum,
      });
    }
  }
  return out;
}

export function knownQuestionIds(hw: HomeworkLike | null | undefined): Set<string> {
  return new Set(flattenQuestions(hw).map((q) => q.id));
}

export function knownHintIds(hw: HomeworkLike | null | undefined): Set<string> {
  const list = Array.isArray(hw?.questions) ? hw.questions : [];
  const ids = new Set<string>();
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

/**
 * Creates a deep JSON clone of a homework definition pinned onto a submission.
 */
export function buildHomeworkSnapshot(
  hw: HomeworkLike | null | undefined,
  fallbackTitle?: string | null,
  gradingMode?: string | null,
): HomeworkSnapshotData {
  const raw = hw && typeof hw === 'object' ? (structuredClone(hw) as Record<string, unknown>) : {};
  const title =
    typeof raw.title === 'string' && raw.title.trim()
      ? raw.title.trim()
      : typeof fallbackTitle === 'string'
        ? fallbackTitle
        : '';
  const questions = Array.isArray(raw.questions) ? (raw.questions as HomeworkQuestion[]) : [];
  const resolvedGradingMode =
    typeof gradingMode === 'string' && gradingMode
      ? gradingMode
      : typeof raw.gradingMode === 'string' && raw.gradingMode
        ? raw.gradingMode
        : undefined;
  return {
    ...(raw as unknown as HomeworkData),
    title,
    questions,
    ...(resolvedGradingMode ? { gradingMode: resolvedGradingMode } : {}),
  };
}

/**
 * Resolves the effective homework definition for an existing submission,
 * preferring the pinned submission snapshot and falling back to current homework data.
 */
export function resolveSubmissionHomework(
  snapshot: unknown,
  fallbackData: unknown,
  fallbackTitle?: string | null,
): HomeworkSnapshotData {
  if (snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)) {
    const snapRec = snapshot as Record<string, unknown>;
    if (Array.isArray(snapRec.questions)) {
      return {
        ...(snapRec as unknown as HomeworkSnapshotData),
        title:
          typeof snapRec.title === 'string' && snapRec.title.trim()
            ? snapRec.title
            : typeof fallbackTitle === 'string'
              ? fallbackTitle
              : '',
        questions: snapRec.questions as HomeworkQuestion[],
      };
    }
  }
  const fb =
    fallbackData && typeof fallbackData === 'object' && !Array.isArray(fallbackData)
      ? (fallbackData as Record<string, unknown>)
      : {};
  return {
    ...(fb as unknown as HomeworkSnapshotData),
    title:
      typeof fb.title === 'string' && fb.title.trim()
        ? fb.title
        : typeof fallbackTitle === 'string'
          ? fallbackTitle
          : '',
    questions: Array.isArray(fb.questions) ? (fb.questions as HomeworkQuestion[]) : [],
  };
}
