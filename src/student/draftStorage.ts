import { parseExpression } from '../../shared/math/expression';
import { parseIntervalSet } from '../../shared/math/interval';
import { formatNumberSetValue, parseNumberSetInput } from '../questions';
import type { Answers, SelfCheck } from '../types';
import type {
  DraftPayload,
  PlatformLeafQuestion,
  RevisionDraftContext,
} from '../platform/studentTypes';

const NUMBER_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const INTEGER_PATTERN = /^[+-]?\d+$/;
const NUMBER_ERROR = 'Введите число, например 2,5';
const NUMBER_SET_ERROR = 'Введите числа через точку с запятой, например -2; 5 или ±3';
const CHOICE_ERROR = 'Выберите один из вариантов';
const MULTI_CHOICE_ERROR = 'Выберите один или несколько вариантов';
const FRACTION_ERROR = 'Введите целые числа, знаменатель не 0';
const INTERVAL_ERROR = 'Введите числовой промежуток, например (-∞; 2]';
const INTERVAL_LENGTH_ERROR = 'Запись промежутка должна быть не длиннее 500 символов';
const MATCHING_ERROR = 'Укажите соответствие для каждого пункта';
const OPEN_ERROR = 'Запишите решение или прикрепите фото';
const EXPRESSION_ERROR = 'Введите алгебраическое выражение, например 2(x + 2)';
const EXPRESSION_LENGTH_ERROR = 'Выражение должно быть не длиннее 500 символов';

export const DRAFT_CHANGE_EVENT = 'anymath:draft-change';

export interface Draft {
  answers: Record<string, string>;
  selfChecks: Record<string, SelfCheck>;
  hintsOpened: string[];
  skipped: string[];
}

export type DraftScope = string | null | undefined;

export function normalizeDraftScope(userId?: DraftScope): string {
  const trimmed = typeof userId === 'string' ? userId.trim() : '';
  return trimmed ? `u:${encodeURIComponent(trimmed)}` : 'guest';
}

export function draftKey(storageId: string, userId?: DraftScope): string {
  return `hw-${normalizeDraftScope(userId)}:${storageId}`;
}

export function emptyDraft(): Draft {
  return { answers: {}, selfChecks: {}, hintsOpened: [], skipped: [] };
}

export function isSelfCheck(value: unknown): value is SelfCheck {
  return value === 'alone' || value === 'hint' || value === 'stuck';
}

function stringRecord(value: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result;
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'string') result[key] = item;
  }
  return result;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' && !result.includes(item)) result.push(item);
  }
  return result;
}

export function decodeMultiChoiceDraft(raw: string): string[] {
  if (!raw || !raw.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of parsed) {
      if (typeof item === 'string' && !seen.has(item)) {
        seen.add(item);
        out.push(item);
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function encodeMultiChoiceDraft(selected: readonly string[]): string {
  const unique = [...new Set(selected.filter((item) => typeof item === 'string' && item !== ''))];
  return unique.length === 0 ? '' : JSON.stringify(unique);
}

export function decodeMatchingDraft(raw: string): Record<string, string> {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string' && v !== '') {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function encodeMatchingDraft(pairs: Record<string, string>): string {
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(pairs)) {
    if (typeof v === 'string' && v !== '') {
      clean[k] = v;
    }
  }
  return Object.keys(clean).length === 0 ? '' : JSON.stringify(clean);
}

export function isDraftEmpty(draft: Draft): boolean {
  const hasAnyAnswer = Object.values(draft.answers).some((value) => {
    const trimmed = value.trim();
    if (!trimmed || trimmed === '[]' || trimmed === '{}') return false;
    return trimmed.replace(/\//g, '').trim() !== '';
  });
  if (hasAnyAnswer) return false;
  if (Object.keys(draft.selfChecks).length > 0) return false;
  if (draft.hintsOpened.length > 0) return false;
  if (draft.skipped.length > 0) return false;
  return true;
}

export interface StoredDraftMeta {
  draft: Draft;
  updatedAt: string | null;
  clearedAt: string | null;
}

export function serializeDraftContent(draft: Draft): string {
  return JSON.stringify({
    answers: draft.answers,
    selfChecks: draft.selfChecks,
    hintsOpened: draft.hintsOpened,
    skipped: draft.skipped,
  });
}

export function readDraftWithMeta(storageId: string, userId?: DraftScope): StoredDraftMeta {
  try {
    const raw = localStorage.getItem(draftKey(storageId, userId));
    if (!raw) return { draft: emptyDraft(), updatedAt: null, clearedAt: null };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { draft: emptyDraft(), updatedAt: null, clearedAt: null };
    }
    const record = parsed as Record<string, unknown>;
    const nested = record.answers;
    const legacy =
      !('answers' in record) ||
      !nested ||
      typeof nested !== 'object' ||
      Array.isArray(nested);
    const draft = emptyDraft();
    draft.answers = stringRecord(legacy ? record : nested);
    let updatedAt: string | null = null;
    let clearedAt: string | null = null;
    if (!legacy) {
      const checks = record.selfChecks;
      if (checks && typeof checks === 'object' && !Array.isArray(checks)) {
        for (const [key, value] of Object.entries(checks)) {
          if (isSelfCheck(value)) draft.selfChecks[key] = value;
        }
      }
      draft.hintsOpened = stringList(record.hintsOpened);
      draft.skipped = stringList(record.skipped);
      if (typeof record.updatedAt === 'string' && record.updatedAt.trim()) {
        updatedAt = record.updatedAt;
      }
      if (typeof record.clearedAt === 'string' && record.clearedAt.trim()) {
        clearedAt = record.clearedAt;
      }
    }
    return { draft, updatedAt, clearedAt };
  } catch {
    return { draft: emptyDraft(), updatedAt: null, clearedAt: null };
  }
}

export function readDraft(storageId: string, userId?: DraftScope): Draft {
  return readDraftWithMeta(storageId, userId).draft;
}

function answersToDraftStrings(answers: Answers): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [id, value] of Object.entries(answers)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      if (value.length === 0) continue;
      if (value.every((item) => typeof item === 'number')) {
        result[id] = formatNumberSetValue(value as number[]);
      } else {
        const encoded = encodeMultiChoiceDraft(
          value.filter((item): item is string => typeof item === 'string'),
        );
        if (encoded) result[id] = encoded;
      }
    } else if (typeof value === 'object') {
      if ('numerator' in value && 'denominator' in value) {
        result[id] = `${value.numerator}/${value.denominator}`;
      } else {
        const encoded = encodeMatchingDraft(value as Record<string, string>);
        if (encoded) result[id] = encoded;
      }
    } else if (typeof value === 'number') {
      result[id] = String(value).replace('.', ',');
    } else if (typeof value === 'string') {
      result[id] = value;
    }
  }
  return result;
}

function normalizeServerDraftPayload(payload: DraftPayload | null | undefined): Draft {
  if (!payload) return emptyDraft();
  const selfChecks: Record<string, SelfCheck> = {};
  if (payload.selfChecks) {
    for (const [key, value] of Object.entries(payload.selfChecks)) {
      if (isSelfCheck(value)) selfChecks[key] = value;
    }
  }
  return {
    answers: stringRecord(payload.answers),
    selfChecks,
    hintsOpened: stringList(payload.hintsOpened),
    skipped: stringList(payload.skipped),
  };
}

function parseTimestamp(value: string | null | undefined): number {
  if (!value) return Number.NaN;
  const ts = Date.parse(value);
  return Number.isFinite(ts) ? ts : Number.NaN;
}

function pickNewerDraft(
  local: Draft,
  localUpdatedAt: string | null,
  localClearedAt: string | null,
  server: Draft,
  serverUpdatedAt: string | null,
): Draft {
  const localEmpty = isDraftEmpty(local);
  const serverEmpty = isDraftEmpty(server);
  if (localEmpty && serverEmpty) return emptyDraft();

  const localTs = parseTimestamp(localUpdatedAt);
  const localClearedTs = parseTimestamp(localClearedAt);
  const serverTs = parseTimestamp(serverUpdatedAt);

  if (localEmpty) {
    // Respect an explicit local clear tombstone unless the server draft was saved strictly later.
    if (Number.isFinite(localClearedTs)) {
      if (!Number.isFinite(serverTs) || localClearedTs >= serverTs) {
        return emptyDraft();
      }
    }
    return server;
  }

  if (serverEmpty) {
    // If the server explicitly recorded an empty draft at or after the local draft, keep it cleared.
    if (Number.isFinite(serverTs) && (!Number.isFinite(localTs) || serverTs >= localTs)) {
      return emptyDraft();
    }
    return local;
  }

  if (Number.isFinite(serverTs) && (!Number.isFinite(localTs) || serverTs >= localTs)) {
    return server;
  }
  return local;
}

export interface InitialDraftResolution {
  draft: Draft;
  shouldClearLocal: boolean;
}

export function resolveInitialDraft(
  storageId: string,
  initialDraft?: DraftPayload | null,
  revisionContext?: RevisionDraftContext | null,
  serverDraftUpdatedAt?: string | null,
  userId?: DraftScope,
): InitialDraftResolution {
  const {
    draft: local,
    updatedAt: localUpdatedAt,
    clearedAt: localClearedAt,
  } = readDraftWithMeta(storageId, userId);
  const server = normalizeServerDraftPayload(initialDraft);
  const chosen = pickNewerDraft(
    local,
    localUpdatedAt,
    localClearedAt,
    server,
    serverDraftUpdatedAt ?? null,
  );
  const shouldClearLocal = !isDraftEmpty(local) && isDraftEmpty(chosen);

  if (revisionContext) {
    const prevAnswers = answersToDraftStrings(revisionContext.previousAnswers);
    return {
      draft: {
        ...chosen,
        answers: { ...prevAnswers, ...chosen.answers },
      },
      shouldClearLocal,
    };
  }

  return { draft: chosen, shouldClearLocal };
}

export function buildInitialDraft(
  storageId: string,
  initialDraft?: DraftPayload | null,
  revisionContext?: RevisionDraftContext | null,
  serverDraftUpdatedAt?: string | null,
  userId?: DraftScope,
): Draft {
  return resolveInitialDraft(
    storageId,
    initialDraft,
    revisionContext,
    serverDraftUpdatedAt,
    userId,
  ).draft;
}

export function hasHomeworkDraft(homeworkId: string, userId?: DraftScope): boolean {
  return !isDraftEmpty(readDraft(homeworkId, userId));
}

function notifyDraftChange(storageId: string): void {
  try {
    window.dispatchEvent(new CustomEvent(DRAFT_CHANGE_EVENT, { detail: storageId }));
  } catch {
    // Ignore event dispatch failures in non-browser environments.
  }
}

export function saveDraft(storageId: string, draft: Draft, userId?: DraftScope): string | null {
  try {
    if (isDraftEmpty(draft)) {
      clearDraft(storageId, userId);
      return serializeDraftContent(draft);
    }
    const key = draftKey(storageId, userId);
    const contentSig = serializeDraftContent(draft);
    const existing = readDraftWithMeta(storageId, userId);
    if (
      !existing.clearedAt &&
      serializeDraftContent(existing.draft) === contentSig &&
      existing.updatedAt
    ) {
      return contentSig;
    }
    const envelope = JSON.stringify({
      answers: draft.answers,
      selfChecks: draft.selfChecks,
      hintsOpened: draft.hintsOpened,
      skipped: draft.skipped,
      updatedAt: new Date().toISOString(),
    });
    localStorage.setItem(key, envelope);
    notifyDraftChange(storageId);
    return contentSig;
  } catch {
    return null;
  }
}

export function clearDraft(storageId: string, userId?: DraftScope, clearedAt?: string): void {
  try {
    const key = draftKey(storageId, userId);
    const existingRaw = localStorage.getItem(key);
    const existing = existingRaw ? readDraftWithMeta(storageId, userId) : null;
    const ts = clearedAt && clearedAt.trim() ? clearedAt : new Date().toISOString();
    const existingClearedTs = parseTimestamp(existing?.clearedAt);
    const nextClearedTs = parseTimestamp(ts);
    if (
      existing &&
      isDraftEmpty(existing.draft) &&
      Number.isFinite(existingClearedTs) &&
      Number.isFinite(nextClearedTs) &&
      existingClearedTs >= nextClearedTs
    ) {
      return;
    }
    const envelope = JSON.stringify({
      answers: {},
      selfChecks: {},
      hintsOpened: [],
      skipped: [],
      updatedAt: ts,
      clearedAt: ts,
    });
    localStorage.setItem(key, envelope);
    notifyDraftChange(storageId);
  } catch {
    // Ignore storage failures.
  }
}

export function splitFraction(value: string): [string, string] {
  const slash = value.indexOf('/');
  if (slash === -1) return [value, ''];
  return [value.slice(0, slash), value.slice(slash + 1)];
}

export function joinFraction(numerator: string, denominator: string): string {
  return `${numerator}/${denominator}`;
}

export function hasAnswer(
  question: PlatformLeafQuestion,
  answers: Record<string, string>,
  attachmentsCountByQuestion: ReadonlyMap<string, number>,
): boolean {
  const raw = answers[question.id] ?? '';
  if (question.type === 'fraction') {
    const [numerator, denominator] = splitFraction(raw);
    return numerator.trim() !== '' && denominator.trim() !== '';
  }
  if (question.type === 'multi_choice') {
    return decodeMultiChoiceDraft(raw).some((item) => question.options.includes(item));
  }
  if (question.type === 'matching') {
    if (question.left.length === 0) return false;
    const pairs = decodeMatchingDraft(raw);
    return question.left.every((leftKey) => {
      const mapped = pairs[leftKey];
      return Boolean(mapped && question.right.includes(mapped));
    });
  }
  if (question.type === 'open') {
    return raw.trim() !== '' || (attachmentsCountByQuestion.get(question.id) ?? 0) > 0;
  }
  if (question.type === 'expression' || question.type === 'interval' || question.type === 'number_set') {
    return raw.trim() !== '';
  }
  return raw.trim() !== '';
}

export interface ValidateAnswersOptions {
  allowBlank?: boolean;
}

export function validateAnswers(
  questions: PlatformLeafQuestion[],
  values: Record<string, string>,
  skipped: Set<string>,
  attachmentsCountByQuestion: ReadonlyMap<string, number>,
  options: ValidateAnswersOptions = {},
): { answers: Answers; errors: Record<string, string> } {
  const answers: Answers = {};
  const errors: Record<string, string> = {};
  const allowBlank = Boolean(options.allowBlank);

  for (const question of questions) {
    if (skipped.has(question.id)) continue;
    const raw = values[question.id] ?? '';

    if (question.type === 'open') {
      const trimmed = raw.trim();
      const attCount = attachmentsCountByQuestion.get(question.id) ?? 0;
      if (!trimmed && attCount === 0 && !allowBlank) {
        errors[question.id] = OPEN_ERROR;
      } else {
        answers[question.id] = trimmed;
      }
      continue;
    }

    if (question.type === 'choice') {
      const choice = raw.trim();
      if (!choice) {
        if (!allowBlank) errors[question.id] = CHOICE_ERROR;
      } else if (!question.options.includes(choice)) {
        errors[question.id] = CHOICE_ERROR;
      } else {
        answers[question.id] = choice;
      }
      continue;
    }

    if (question.type === 'multi_choice') {
      const selected = decodeMultiChoiceDraft(raw).filter((item) =>
        question.options.includes(item),
      );
      if (selected.length === 0) {
        if (!allowBlank) errors[question.id] = MULTI_CHOICE_ERROR;
      } else {
        answers[question.id] = selected;
      }
      continue;
    }

    if (question.type === 'number_set') {
      const trimmed = raw.trim();
      if (!trimmed) {
        if (!allowBlank) errors[question.id] = NUMBER_SET_ERROR;
        continue;
      }
      const parsed = parseNumberSetInput(trimmed);
      if (!parsed.ok) {
        errors[question.id] = parsed.error || NUMBER_SET_ERROR;
      } else {
        answers[question.id] = parsed.values;
      }
      continue;
    }

    if (question.type === 'interval') {
      const trimmed = raw.trim();
      if (!trimmed) {
        if (!allowBlank) errors[question.id] = INTERVAL_ERROR;
      } else if (trimmed.length > 500) {
        errors[question.id] = INTERVAL_LENGTH_ERROR;
      } else {
        const parsed = parseIntervalSet(trimmed);
        if (!parsed.ok) {
          errors[question.id] = parsed.error || INTERVAL_ERROR;
        } else {
          answers[question.id] = trimmed;
        }
      }
      continue;
    }

    if (question.type === 'matching') {
      const pairs = decodeMatchingDraft(raw);
      const cleanMap: Record<string, string> = {};
      for (const leftKey of question.left) {
        const mapped = pairs[leftKey];
        if (mapped && question.right.includes(mapped)) {
          cleanMap[leftKey] = mapped;
        }
      }
      const filledCount = Object.keys(cleanMap).length;
      if (filledCount === 0) {
        if (!allowBlank) errors[question.id] = MATCHING_ERROR;
      } else if (filledCount < question.left.length) {
        if (allowBlank) {
          answers[question.id] = cleanMap;
        } else {
          errors[question.id] = MATCHING_ERROR;
        }
      } else {
        answers[question.id] = cleanMap;
      }
      continue;
    }

    if (question.type === 'fraction') {
      const [numeratorText, denominatorText] = splitFraction(raw);
      const numeratorDigits = numeratorText.trim();
      const denominatorDigits = denominatorText.trim();
      if (!numeratorDigits && !denominatorDigits && allowBlank) {
        continue;
      }
      if (
        !INTEGER_PATTERN.test(numeratorDigits) ||
        !INTEGER_PATTERN.test(denominatorDigits)
      ) {
        errors[question.id] = FRACTION_ERROR;
        continue;
      }
      const numerator = Number(numeratorDigits);
      const denominator = Number(denominatorDigits);
      if (
        !Number.isSafeInteger(numerator) ||
        !Number.isSafeInteger(denominator) ||
        denominator === 0
      ) {
        errors[question.id] = FRACTION_ERROR;
        continue;
      }
      answers[question.id] = { numerator, denominator };
      continue;
    }

    if (question.type === 'expression') {
      const trimmed = raw.trim();
      if (!trimmed) {
        if (!allowBlank) errors[question.id] = EXPRESSION_ERROR;
      } else if (trimmed.length > 500) {
        errors[question.id] = EXPRESSION_LENGTH_ERROR;
      } else {
        const parsed = parseExpression(trimmed);
        if (!parsed.ok) {
          errors[question.id] = parsed.error || EXPRESSION_ERROR;
        } else {
          answers[question.id] = trimmed;
        }
      }
      continue;
    }

    const normalized = raw.trim().replace(',', '.');
    if (!normalized && allowBlank) {
      continue;
    }
    if (!NUMBER_PATTERN.test(normalized) || !Number.isFinite(Number(normalized))) {
      errors[question.id] = NUMBER_ERROR;
    } else {
      answers[question.id] = Number(normalized);
    }
  }

  return { answers, errors };
}
