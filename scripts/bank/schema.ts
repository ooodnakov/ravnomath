import { createHash } from 'node:crypto';
import type { AnswerValue, HomeworkQuestion, QuestionType, QuestionVisual } from '../../lib.ts';

export type StagedCandidateSource =
  | 'textbook_ocr'
  | 'sdamgia'
  | 'problems_ru'
  | 'ptlab_vertical'
  | 'vasmirnov_didakt';

export type SympyStatus = 'verified' | 'parsed' | 'mismatch' | 'skipped' | 'error';

/**
 * Shared JSONL input contract produced by `scripts/bank/extract_candidates.py`
 * and enriched by `scripts/bank/verify_sympy.py` into `<lib>/bank-staging/verified.jsonl`.
 */
export interface StagedCandidate {
  candidate_id: string;
  fingerprint: string;
  source: StagedCandidateSource;
  source_id: string;
  source_ref: string;
  textbook_id?: string | null;
  section_ref?: string | null;
  url: string | null;
  grade: number | null;
  grades: number[];
  subject: string;
  exam: string | null;
  topic_hint: string;
  difficulty_hint: number; // 1..5
  exercise_number: string | null;
  sub_label: string | null;
  parent_prompt: string | null;
  prompt: string;
  raw_answer: string;
  options: string[] | null;
  left?: string[] | null;
  right?: string[] | null;
  visual?: QuestionVisual | null;
  hint: string | null;
  solution: string | null;
  has_figure: boolean;
  has_dirty_ocr: boolean;
  needs_llm_math_cleanup: boolean;
  inferred_type: QuestionType | null;
  normalized_answer: AnswerValue | null;
  variables: string[];
  sympy_status: SympyStatus;
  sympy_note: string | null;
  sympy_computed: string | null;
}

/**
 * Exact shape expected by `StarterBankItem` in `server/modules/bank-seed.ts`.
 */
export interface BankOutputItem {
  id: string;
  topic: string;
  difficulty: number;
  grade?: number | null;
  subject?: string;
  tags?: string[];
  source?: string;
  fingerprint?: string | null;
  verified?: boolean;
  textbookId?: string | null;
  sectionRef?: string | null;
  exerciseNumber?: string | null;
  question: HomeworkQuestion;
}

export interface BankRecordMeta {
  candidate_id?: string;
  source: StagedCandidateSource | string;
  source_id: string;
  source_ref: string;
  textbook_id?: string | null;
  section_ref?: string | null;
  exercise_number?: string | null;
  url?: string | null;
  grade: number | null;
  grades: number[];
  subject: string;
  exam: string | null;
  solution: string | null;
  sympy_status: SympyStatus | string;
  fingerprint: string;
  rephrased: boolean;
}

export interface EnrichedBankRecord {
  item: BankOutputItem;
  meta: BankRecordMeta;
}

export interface ValidationIssue {
  code: string;
  field?: string;
  message: string;
  detail?: string;
}

export interface RejectedBankRecord {
  candidate_id: string;
  id: string;
  reasons: ValidationIssue[];
}

export interface ValidationSummary {
  total: number;
  valid: number;
  verified: number;
  rejected: number;
  byReason: Record<string, number>;
  byType: Record<string, number>;
  byDifficulty: Record<number, number>;
  byTopic: Record<string, number>;
  bySource: Record<string, number>;
  byGrade: Record<string, number>;
  bySubject: Record<string, number>;
  byTag: Record<string, number>;
}

const EXAM_TAG_MAP: Readonly<Record<string, string>> = {
  vpr5: 'ВПР 5',
  vpr6: 'ВПР 6',
  vpr7: 'ВПР 7',
  vpr8: 'ВПР 8',
  oge: 'ОГЭ',
  ege: 'ЕГЭ Профиль',
  egeb: 'ЕГЭ База',
};

export function deriveExamTags(exam: string | null | undefined): string[] {
  const key = String(exam || '').trim().toLowerCase();
  if (!key) return [];
  const mapped = EXAM_TAG_MAP[key];
  return mapped ? [mapped] : [];
}

/**
 * Normalizes a candidate's grade to the AnyMath bank range `5..11`, or `null` if outside range.
 */
export function normalizeBankGrade(
  grade: number | null | undefined,
  grades?: readonly number[],
): number | null {
  if (typeof grade === 'number' && Number.isInteger(grade) && grade >= 5 && grade <= 11) {
    return grade;
  }
  if (Array.isArray(grades)) {
    for (const g of grades) {
      if (typeof g === 'number' && Number.isInteger(g) && g >= 5 && g <= 11) {
        return g;
      }
    }
  }
  return null;
}

export function isEnrichedBankRecord(value: unknown): value is EnrichedBankRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  return (
    Boolean(rec.item && typeof rec.item === 'object' && !Array.isArray(rec.item)) &&
    Boolean(rec.meta && typeof rec.meta === 'object' && !Array.isArray(rec.meta))
  );
}

/**
 * Computes a stable 16-hex SHA-256 fingerprint of a normalized prompt string
 * (case-insensitive, ё->е, prose punctuation & whitespace normalized, math operators preserved).
 */
export function computePromptFingerprint(prompt: string): string {
  const normalized = String(prompt || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[.,;:!?«»"'`„“”]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 16);
}

const SOURCE_SLUG_MAP: Record<string, string> = {
  textbook_ocr: 'tb',
  sdamgia: 'sdamgia',
  problems_ru: 'problems',
  ptlab_vertical: 'ptlab',
  vasmirnov_didakt: 'smirnov',
};

/**
 * Builds a deterministic, valid AnyMath bank ID (`qb-<source>-<hash>`, <= 80 chars).
 */
export function buildDeterministicBankId(
  candidate: Pick<StagedCandidate, 'source' | 'candidate_id' | 'fingerprint' | 'prompt'>,
): string {
  const rawSlug = SOURCE_SLUG_MAP[candidate.source] ?? String(candidate.source || 'item');
  const sourceSlug =
    rawSlug
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 20) || 'item';

  const hashInput = `${candidate.source}|${candidate.candidate_id || ''}|${candidate.fingerprint || computePromptFingerprint(candidate.prompt)}`;
  const digest = createHash('sha256').update(hashInput, 'utf8').digest('hex').slice(0, 12);
  return `qb-${sourceSlug}-${digest}`.slice(0, 80);
}
