import type {
  TextbookSectionSummary,
  TextbookSectionsResponse,
} from '../../shared/contracts/textbooks.ts';
import { ApiError, asArray, asNumber, asRecord, asString, httpJson } from '../http';
import { rpcOptions, textbooksRpc, unwrapRpc } from '../rpc';

export { ApiError };
export type { TextbookSectionSummary, TextbookSectionsResponse };

export interface GeneratePracticeOptions {
  topics?: string[];
  count?: number;
  lessonId?: string;
  textbookId?: string;
  sectionRef?: string;
  autoOnly?: boolean;
  signal?: AbortSignal;
}

export interface GeneratePracticeResponse {
  ok: boolean;
  assignmentId: string;
  homeworkId: string;
  title: string;
  topics: string[];
  questionCount: number;
}

const PRACTICE_DEFAULT_ERROR = 'Не получилось создать тренировку. Попробуйте ещё раз.';
const PRACTICE_STATUS_MESSAGES: Readonly<Record<number, string>> = {
  429: 'Слишком много запросов. Попробуйте через пару минут.',
};

export async function generatePractice(
  options: GeneratePracticeOptions = {},
): Promise<GeneratePracticeResponse> {
  const payload: {
    topics?: string[];
    count?: number;
    lessonId?: string;
    textbookId?: string;
    sectionRef?: string;
    autoOnly?: boolean;
  } = {};
  if (Array.isArray(options.topics) && options.topics.length > 0) {
    payload.topics = options.topics;
  }
  if (typeof options.count === 'number' && Number.isFinite(options.count)) {
    payload.count = options.count;
  }
  if (typeof options.lessonId === 'string' && options.lessonId.trim()) {
    payload.lessonId = options.lessonId.trim();
  }
  if (typeof options.textbookId === 'string' && options.textbookId.trim()) {
    payload.textbookId = options.textbookId.trim();
  }
  if (typeof options.sectionRef === 'string' && options.sectionRef.trim()) {
    payload.sectionRef = options.sectionRef.trim();
  }
  if (options.autoOnly) {
    payload.autoOnly = true;
  }

  const data = await httpJson<unknown>('/api/me/practice/generate', {
    method: 'POST',
    body: payload,
    signal: options.signal,
    statusMessages: PRACTICE_STATUS_MESSAGES,
    defaultError: PRACTICE_DEFAULT_ERROR,
  });

  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new ApiError('Сервер вернул неожиданный ответ.', 200);
  }

  const obj = asRecord(data);
  const assignmentId = asString(obj.assignmentId);
  const homeworkId = asString(obj.homeworkId);
  if (!assignmentId || !homeworkId) {
    throw new ApiError('Сервер вернул неполный ответ о тренировке.', 200);
  }

  return {
    ok: Boolean(obj.ok ?? true),
    assignmentId,
    homeworkId,
    title: asString(obj.title, 'Тренировка'),
    topics: asArray(obj.topics).filter((t): t is string => typeof t === 'string'),
    questionCount: asNumber(obj.questionCount, 0),
  };
}

export interface PracticeFeedbackInput {
  homeworkId: string;
  questionId: string;
  assignmentId?: string | null;
  submissionId?: string | null;
  reason?: 'off_topic' | 'bad_question';
  note?: string;
}

export async function reportPracticeQuestionFeedback(
  input: PracticeFeedbackInput,
): Promise<{ ok: true; id: string; recorded: boolean }> {
  const data = await httpJson<unknown>('/api/me/practice/feedback', {
    method: 'POST',
    body: {
      homeworkId: input.homeworkId,
      questionId: input.questionId,
      ...(input.assignmentId ? { assignmentId: input.assignmentId } : {}),
      ...(input.submissionId ? { submissionId: input.submissionId } : {}),
      reason: input.reason ?? 'off_topic',
      ...(input.note ? { note: input.note } : {}),
    },
    statusMessages: PRACTICE_STATUS_MESSAGES,
    defaultError: PRACTICE_DEFAULT_ERROR,
  });
  const obj = asRecord(data);
  return {
    ok: true,
    id: asString(obj.id),
    recorded: Boolean(obj.recorded ?? true),
  };
}

export function fetchTextbookSections(
  textbookId: string,
  signal?: AbortSignal,
): Promise<TextbookSectionsResponse> {
  return unwrapRpc(
    textbooksRpc.api.textbooks[':id'].sections.$get(
      { param: { id: encodeURIComponent(textbookId.trim()) } },
      rpcOptions({ signal }),
    ),
  );
}
