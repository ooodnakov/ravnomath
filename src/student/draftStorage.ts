import { parseExpression } from '../math/expression';
import type { Answers, SelfCheck } from '../types';
import type {
  DraftPayload,
  PlatformLeafQuestion,
  RevisionDraftContext,
} from '../platform/studentTypes';

const NUMBER_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const INTEGER_PATTERN = /^[+-]?\d+$/;
const NUMBER_ERROR = 'Введите число, например 2,5';
const CHOICE_ERROR = 'Выберите один из вариантов';
const FRACTION_ERROR = 'Введите целые числа, знаменатель не 0';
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

export function draftKey(storageId: string): string {
  return `hw-${storageId}`;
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

export function isDraftEmpty(draft: Draft): boolean {
  const hasAnyAnswer = Object.values(draft.answers).some(
    (value) => value.replace(/\//g, '').trim() !== '',
  );
  if (hasAnyAnswer) return false;
  if (Object.keys(draft.selfChecks).length > 0) return false;
  if (draft.hintsOpened.length > 0) return false;
  if (draft.skipped.length > 0) return false;
  return true;
}

export interface StoredDraftMeta {
  draft: Draft;
  updatedAt: string | null;
}

export function serializeDraftContent(draft: Draft): string {
  return JSON.stringify({
    answers: draft.answers,
    selfChecks: draft.selfChecks,
    hintsOpened: draft.hintsOpened,
    skipped: draft.skipped,
  });
}

export function readDraftWithMeta(storageId: string): StoredDraftMeta {
  try {
    const raw = localStorage.getItem(draftKey(storageId));
    if (!raw) return { draft: emptyDraft(), updatedAt: null };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { draft: emptyDraft(), updatedAt: null };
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
    }
    return { draft, updatedAt };
  } catch {
    return { draft: emptyDraft(), updatedAt: null };
  }
}

export function readDraft(storageId: string): Draft {
  return readDraftWithMeta(storageId).draft;
}

function answersToDraftStrings(answers: Answers): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [id, value] of Object.entries(answers)) {
    if (value === undefined || value === null) continue;
    if (typeof value === 'object' && 'numerator' in value && 'denominator' in value) {
      result[id] = `${value.numerator}/${value.denominator}`;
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

function pickNewerDraft(
  local: Draft,
  localUpdatedAt: string | null,
  server: Draft,
  serverUpdatedAt: string | null,
): Draft {
  const localEmpty = isDraftEmpty(local);
  const serverEmpty = isDraftEmpty(server);
  if (localEmpty && serverEmpty) return emptyDraft();
  if (localEmpty) return server;
  if (serverEmpty) return local;

  const localTs = localUpdatedAt ? Date.parse(localUpdatedAt) : Number.NaN;
  const serverTs = serverUpdatedAt ? Date.parse(serverUpdatedAt) : Number.NaN;
  if (Number.isFinite(serverTs) && (!Number.isFinite(localTs) || serverTs >= localTs)) {
    return server;
  }
  return local;
}

export function buildInitialDraft(
  storageId: string,
  initialDraft?: DraftPayload | null,
  revisionContext?: RevisionDraftContext | null,
  serverDraftUpdatedAt?: string | null,
): Draft {
  const { draft: local, updatedAt: localUpdatedAt } = readDraftWithMeta(storageId);
  const server = normalizeServerDraftPayload(initialDraft);
  const chosen = pickNewerDraft(local, localUpdatedAt, server, serverDraftUpdatedAt ?? null);

  if (revisionContext) {
    const prevAnswers = answersToDraftStrings(revisionContext.previousAnswers);
    return {
      ...chosen,
      answers: { ...prevAnswers, ...chosen.answers },
    };
  }

  return chosen;
}

export function hasHomeworkDraft(homeworkId: string): boolean {
  return !isDraftEmpty(readDraft(homeworkId));
}

function notifyDraftChange(storageId: string): void {
  try {
    window.dispatchEvent(new CustomEvent(DRAFT_CHANGE_EVENT, { detail: storageId }));
  } catch {
    // Ignore event dispatch failures in non-browser environments.
  }
}

export function saveDraft(storageId: string, draft: Draft): string | null {
  try {
    const key = draftKey(storageId);
    const contentSig = serializeDraftContent(draft);
    const existing = readDraftWithMeta(storageId);
    if (serializeDraftContent(existing.draft) === contentSig && existing.updatedAt) {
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

export function clearDraft(storageId: string): void {
  try {
    const key = draftKey(storageId);
    if (localStorage.getItem(key) === null) return;
    localStorage.removeItem(key);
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
  if (question.type === 'open') {
    return raw.trim() !== '' || (attachmentsCountByQuestion.get(question.id) ?? 0) > 0;
  }
  if (question.type === 'expression') {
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
