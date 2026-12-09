import { ApiError } from '../api';

export interface GeneratePracticeOptions {
  topics?: string[];
  count?: number;
  lessonId?: string;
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

const GENERIC_ERROR = 'Не получилось создать тренировку. Попробуйте ещё раз.';
const NETWORK_ERROR = 'Нет соединения с сервером. Проверьте интернет.';

function extractError(data: unknown, status: number): string {
  if (data && typeof data === 'object' && 'error' in data) {
    const value = (data as { error?: unknown }).error;
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  if (status === 401) return 'Требуется вход в систему.';
  if (status === 429) return 'Слишком много запросов. Попробуйте через пару минут.';
  if (status >= 500) return 'Сервер не ответил. Попробуйте ещё раз через минуту.';
  return GENERIC_ERROR;
}

export async function generatePractice(
  options: GeneratePracticeOptions = {},
): Promise<GeneratePracticeResponse> {
  const payload: {
    topics?: string[];
    count?: number;
    lessonId?: string;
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
  if (options.autoOnly) {
    payload.autoOnly = true;
  }

  let response: Response;
  try {
    response = await fetch('/api/me/practice/generate', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: options.signal,
    });
  } catch (error: unknown) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error;
    }
    throw new ApiError(NETWORK_ERROR, 0);
  }

  const raw = await response.text();
  let data: unknown = null;
  if (raw) {
    try {
      data = JSON.parse(raw);
    } catch {
      data = null;
    }
  }

  if (!response.ok) {
    throw new ApiError(extractError(data, response.status), response.status);
  }

  if (!data || typeof data !== 'object') {
    throw new ApiError('Сервер вернул неожиданный ответ.', response.status);
  }

  const obj = data as Record<string, unknown>;
  const assignmentId = typeof obj.assignmentId === 'string' ? obj.assignmentId : '';
  const homeworkId = typeof obj.homeworkId === 'string' ? obj.homeworkId : '';
  if (!assignmentId || !homeworkId) {
    throw new ApiError('Сервер вернул неполный ответ о тренировке.', response.status);
  }

  return {
    ok: Boolean(obj.ok ?? true),
    assignmentId,
    homeworkId,
    title: typeof obj.title === 'string' ? obj.title : 'Тренировка',
    topics: Array.isArray(obj.topics)
      ? obj.topics.filter((t): t is string => typeof t === 'string')
      : [],
    questionCount: Number(obj.questionCount ?? 0),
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
  let response: Response;
  try {
    response = await fetch('/api/me/practice/feedback', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        homeworkId: input.homeworkId,
        questionId: input.questionId,
        ...(input.assignmentId ? { assignmentId: input.assignmentId } : {}),
        ...(input.submissionId ? { submissionId: input.submissionId } : {}),
        reason: input.reason ?? 'off_topic',
        ...(input.note ? { note: input.note } : {}),
      }),
    });
  } catch {
    throw new ApiError(NETWORK_ERROR, 0);
  }

  const raw = await response.text();
  let data: unknown = null;
  if (raw) {
    try {
      data = JSON.parse(raw);
    } catch {
      data = null;
    }
  }
  if (!response.ok) {
    throw new ApiError(extractError(data, response.status), response.status);
  }
  const obj = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  return {
    ok: true,
    id: typeof obj.id === 'string' ? obj.id : '',
    recorded: Boolean(obj.recorded ?? true),
  };
}
