import katex from 'katex';
import { isQuestionGroup, validateHomework, type LeafQuestion } from '../../lib.ts';
import { expressionsEquivalent, parseExpression } from '../../src/math/expression.ts';
import {
  computePromptFingerprint,
  isEnrichedBankRecord,
  type BankOutputItem,
  type EnrichedBankRecord,
  type RejectedBankRecord,
  type ValidationIssue,
  type ValidationSummary,
} from './schema.ts';

export interface MathSegment {
  value: string;
  display: boolean;
}

export interface MathExtractionResult {
  segments: MathSegment[];
  proseParts: string[];
  unbalanced: boolean;
  emptySegments: number;
}

export interface ItemValidationResult {
  ok: boolean;
  item: BankOutputItem | null;
  issues: ValidationIssue[];
}

export interface ValidateBatchOptions {
  /** Also deduplicate by `meta.fingerprint` in addition to normalized prompt fingerprint. */
  dedupeByMetaFingerprint?: boolean;
}

export interface ValidateBatchResult {
  valid: BankOutputItem[];
  enrichedValid: EnrichedBankRecord[];
  rejected: RejectedBankRecord[];
  summary: ValidationSummary;
}

const EMOJI_RE = /[\p{Extended_Pictographic}\u2600-\u27BF\uFE0F\u200D]/u;
const UNSUPPORTED_LATEX_DELIM_RE = /\\(?:\(|\)|\[|\])/;
const MATH_TEXT_EXCLAMATION_RE = /\\text\s*\{[^}]*![^}]*\}/;
const PUA_OR_REPLACEMENT_RE = /[\uE000-\uF8FF\uFFFD]/;
const PDF_GLYPH_GARBAGE_RE = /\/(?:g\d{2,}|mat\d+)\b/i;
const OCR_REPEAT_WORD_RE = /(?<![A-Za-z])repeat(?![A-Za-z])/i;
const OCR_REPEATED_TOKEN_LOOP_RE = /(?<![\p{L}_])(\p{L}{2,})(?:\s+\1){3,}(?![\p{L}_])/iu;
const MARKDOWN_IMAGE_RE = /!\[[^\]]*\]\([^)]+\)/;
const UNCONVERTED_TEX_PLACEHOLDER_RE = /\[\[\s*tex\s*:/i;
const ORPHAN_FIGURE_RE =
  /(?<![\p{L}\p{N}_])(?:(?:см\.?\s*)?рис\.\s*\d+|на\s+рис\.|на\s+(?:данном\s+|привед[её]нном\s+|этом\s+)?рисунке|по\s+(?:данному\s+|привед[её]нному\s+)?рисунку|на\s+(?:данном\s+|привед[её]нном\s+|этом\s+)?чертеже|по\s+(?:данному\s+|привед[её]нному\s+)?чертежу|изображ[её]н(?:о|а|ы|н(?:ый|ая|ое|ые))?\s+на)(?![\p{L}\p{N}_])/iu;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isEscaped(input: string, pos: number, minIndex: number): boolean {
  let backslashes = 0;
  for (let i = pos - 1; i >= minIndex && input[i] === '\\'; i -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

function findClosingDelimiter(input: string, start: number, delimiter: '$' | '$$'): number {
  let pos = start;
  while (pos < input.length) {
    const idx = input.indexOf(delimiter, pos);
    if (idx === -1) return -1;
    if (!isEscaped(input, idx, start)) {
      return idx;
    }
    pos = idx + 1;
  }
  return -1;
}

/**
 * Extracts all `$...$` and `$$...$$` math segments and outer prose parts,
 * reporting unbalanced delimiters and empty math blocks.
 */
export function extractMathSegments(input: string): MathExtractionResult {
  const segments: MathSegment[] = [];
  const proseParts: string[] = [];
  let buffer = '';
  let index = 0;
  let unbalanced = false;
  let emptySegments = 0;

  const flushProse = (): void => {
    if (buffer) {
      proseParts.push(buffer);
      buffer = '';
    }
  };

  while (index < input.length) {
    const ch = input[index];
    if (ch === '\\' && input[index + 1] === '$') {
      buffer += '$';
      index += 2;
      continue;
    }
    if (ch !== '$') {
      buffer += ch;
      index += 1;
      continue;
    }

    const display = input[index + 1] === '$';
    const delimiter: '$' | '$$' = display ? '$$' : '$';
    const start = index + delimiter.length;
    const end = findClosingDelimiter(input, start, delimiter);

    if (end === -1) {
      unbalanced = true;
      buffer += input.slice(index);
      break;
    }

    flushProse();
    const rawExpr = input.slice(start, end);
    if (!rawExpr.trim()) {
      emptySegments += 1;
    } else {
      segments.push({ value: rawExpr, display });
    }
    index = end + delimiter.length;
  }

  flushProse();
  return { segments, proseParts, unbalanced, emptySegments };
}

export function hasEmoji(text: string): boolean {
  return EMOJI_RE.test(text);
}

/**
 * Returns true if `!` appears outside `$...$`/`$$...$$` (or inside `\text{...}` in math).
 * Mathematical factorials inside math (e.g. `$5!$`, `$n!$`) return false.
 */
export function hasProseExclamation(text: string): boolean {
  const { segments, proseParts } = extractMathSegments(text);
  for (const prose of proseParts) {
    if (prose.includes('!')) return true;
  }
  for (const seg of segments) {
    if (MATH_TEXT_EXCLAMATION_RE.test(seg.value)) return true;
  }
  return false;
}

export function detectOcrGarbage(text: string): string | null {
  const pua = PUA_OR_REPLACEMENT_RE.exec(text);
  if (pua) return `некорректный символ OCR (U+${pua[0].charCodeAt(0).toString(16).toUpperCase()})`;
  const glyph = PDF_GLYPH_GARBAGE_RE.exec(text);
  if (glyph) return `артефакт PDF-глифа «${glyph[0]}»`;
  if (OCR_REPEAT_WORD_RE.test(text)) return 'артефакт OCR «repeat»';
  const loop = OCR_REPEATED_TOKEN_LOOP_RE.exec(text);
  if (loop) return `повтор токенов OCR «${loop[0].slice(0, 48)}»`;
  if (UNCONVERTED_TEX_PLACEHOLDER_RE.test(text)) return 'непреобразованный маркер [[tex: ...]]';
  if (MARKDOWN_IMAGE_RE.test(text)) return 'Markdown-изображение в тексте задания';
  return null;
}

export function detectOrphanFigureRef(text: string): string | null {
  const match = ORPHAN_FIGURE_RE.exec(text);
  return match ? match[0] : null;
}

function validateTextField(
  field: string,
  value: string,
  issues: ValidationIssue[],
  options: { checkFigureRef?: boolean } = {},
): void {
  if (hasEmoji(value)) {
    const m = EMOJI_RE.exec(value);
    issues.push({
      code: 'emoji_forbidden',
      field,
      message: `Поле ${field} содержит запрещённый эмодзи или пиктограмму.`,
      detail: m?.[0],
    });
  }

  const ocrReason = detectOcrGarbage(value);
  if (ocrReason) {
    issues.push({
      code: 'ocr_garbage',
      field,
      message: `Поле ${field} содержит артефакт OCR: ${ocrReason}.`,
      detail: value.slice(0, 120),
    });
  }

  if (options.checkFigureRef) {
    const figRef = detectOrphanFigureRef(value);
    if (figRef) {
      issues.push({
        code: 'orphan_figure_ref',
        field,
        message: `Поле ${field} ссылается на отсутствующий рисунок или чертёж («${figRef}»).`,
        detail: value.slice(0, 120),
      });
    }
  }

  const extracted = extractMathSegments(value);
  if (extracted.unbalanced) {
    issues.push({
      code: 'unbalanced_math_delimiter',
      field,
      message: `Поле ${field} содержит незакрытый разделитель формулы ($ или $$).`,
      detail: value.slice(0, 120),
    });
  }
  if (extracted.emptySegments > 0) {
    issues.push({
      code: 'empty_math_segment',
      field,
      message: `Поле ${field} содержит пустой блок формулы.`,
      detail: value.slice(0, 120),
    });
  }

  let reportedExcl = false;
  for (const prose of extracted.proseParts) {
    if (!reportedExcl && prose.includes('!')) {
      reportedExcl = true;
      issues.push({
        code: 'exclamation_forbidden',
        field,
        message: `Поле ${field} содержит восклицательный знак вне математической формулы.`,
        detail: prose.trim().slice(0, 120),
      });
    }
    if (UNSUPPORTED_LATEX_DELIM_RE.test(prose)) {
      issues.push({
        code: 'unsupported_latex_delimiter',
        field,
        message: `Поле ${field} использует \\(...\\) или \\[...\\] вместо $...$ / $$...$$.`,
        detail: prose.trim().slice(0, 120),
      });
    }
  }

  for (const seg of extracted.segments) {
    if (!reportedExcl && MATH_TEXT_EXCLAMATION_RE.test(seg.value)) {
      reportedExcl = true;
      issues.push({
        code: 'exclamation_forbidden',
        field,
        message: `Поле ${field} содержит восклицательный знак в тексте внутри \\text{...}.`,
        detail: seg.value.slice(0, 120),
      });
    }
    try {
      katex.renderToString(seg.value, {
        trust: false,
        throwOnError: true,
        strict: 'ignore',
        displayMode: seg.display,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      issues.push({
        code: 'katex_error',
        field,
        message: `Ошибка KaTeX в поле ${field}: ${msg}`,
        detail: seg.value.slice(0, 140),
      });
    }
  }
}

/**
 * Authoritative AnyMath validation gate for a single `BankOutputItem`.
 * Verifies flat leaf structure, `validateHomework`, `expression.ts` parse & self-equivalence,
 * strict KaTeX rendering, Russian copy invariants (no prose `!`, no emoji), OCR hygiene,
 * and absence of orphan figure references.
 */
export function validateBankItem(rawItem: unknown): ItemValidationResult {
  const issues: ValidationIssue[] = [];

  if (!isRecord(rawItem)) {
    issues.push({
      code: 'invalid_item_object',
      message: 'Элемент банка заданий должен быть JSON-объектом.',
    });
    return { ok: false, item: null, issues };
  }

  const rawId = typeof rawItem.id === 'string' ? rawItem.id.trim() : '';
  if (!rawId || rawId.length > 80) {
    issues.push({
      code: 'invalid_id',
      field: 'id',
      message: 'Поле id должно быть непустой строкой длиной от 1 до 80 символов.',
    });
  } else if (hasEmoji(rawId)) {
    issues.push({
      code: 'emoji_forbidden',
      field: 'id',
      message: 'Поле id не должно содержать эмодзи.',
    });
  }

  const rawTopic = typeof rawItem.topic === 'string' ? rawItem.topic.trim() : '';
  if (!rawTopic || rawTopic.length > 60) {
    issues.push({
      code: 'invalid_topic',
      field: 'topic',
      message: 'Поле topic должно быть непустой строкой длиной от 1 до 60 символов.',
    });
  } else {
    if (rawTopic.includes('!')) {
      issues.push({
        code: 'exclamation_forbidden',
        field: 'topic',
        message: 'Поле topic не должно содержать восклицательный знак.',
        detail: rawTopic,
      });
    }
    if (hasEmoji(rawTopic)) {
      issues.push({
        code: 'emoji_forbidden',
        field: 'topic',
        message: 'Поле topic не должно содержать эмодзи.',
        detail: rawTopic,
      });
    }
  }

  const difficulty = rawItem.difficulty;
  if (typeof difficulty !== 'number' || !Number.isInteger(difficulty) || difficulty < 1 || difficulty > 5) {
    issues.push({
      code: 'invalid_difficulty',
      field: 'difficulty',
      message: `Поле difficulty должно быть целым числом от 1 до 5 (получено: ${String(difficulty)}).`,
    });
  }

  if (!isRecord(rawItem.question)) {
    issues.push({
      code: 'missing_question',
      field: 'question',
      message: 'Отсутствует объект question.',
    });
    return { ok: false, item: null, issues };
  }

  const rawQuestion = rawItem.question;

  // 1. Flat bank compatibility: reject QuestionGroup
  if (isQuestionGroup(rawQuestion)) {
    issues.push({
      code: 'question_group_forbidden',
      field: 'question',
      message: 'Элемент банка должен быть одиночным заданием, а не группой подзаданий.',
    });
    return { ok: false, item: null, issues };
  }

  // 2. Authoritative lib.ts homework schema validation
  const hwErr = validateHomework({
    title: 'bank-gate',
    questions: [rawQuestion as unknown as LeafQuestion],
  });
  if (hwErr) {
    issues.push({
      code: 'lib_validate_homework',
      field: 'question',
      message: `Ошибка схемы задания (validateHomework): ${hwErr}`,
    });
  }

  const q = rawQuestion as unknown as LeafQuestion;

  // 3. Expression engine verification (`parseExpression` + self-equivalence)
  if (q.type === 'expression') {
    const expected = typeof q.answer === 'string' ? q.answer : typeof q.correct === 'string' ? q.correct : '';
    const variables = Array.isArray(q.variables)
      ? q.variables.filter((v): v is string => typeof v === 'string' && Boolean(v.trim()))
      : undefined;
    const exprOpts = variables && variables.length > 0 ? { variables } : undefined;

    const parsed = parseExpression(expected, exprOpts);
    if (!parsed.ok) {
      issues.push({
        code: 'expression_parse_error',
        field: 'question.answer',
        message: `Выражение не распознано парсером expression.ts: ${parsed.error}`,
        detail: expected.slice(0, 120),
      });
    } else if (!expressionsEquivalent(expected, expected, exprOpts)) {
      issues.push({
        code: 'expression_not_self_equivalent',
        field: 'question.answer',
        message: 'Выражение не проходит проверку самоэквивалентности в expression.ts (возможно, пустая область определения).',
        detail: expected.slice(0, 120),
      });
    }
  }

  // 4, 5, 6. Math delimiters, KaTeX rendering, copy invariants, OCR hygiene, figure refs
  if (typeof q.prompt === 'string') {
    validateTextField('question.prompt', q.prompt, issues, { checkFigureRef: true });
  }
  if (typeof q.answer === 'string') {
    validateTextField('question.answer', q.answer, issues, { checkFigureRef: false });
  }
  if (typeof q.hint === 'string') {
    validateTextField('question.hint', q.hint, issues, { checkFigureRef: true });
  }
  if (typeof q.rubric === 'string') {
    validateTextField('question.rubric', q.rubric, issues, { checkFigureRef: false });
  }
  if (typeof q.modelAnswer === 'string') {
    validateTextField('question.modelAnswer', q.modelAnswer, issues, { checkFigureRef: false });
  }
  if (typeof q.placeholder === 'string') {
    validateTextField('question.placeholder', q.placeholder, issues, { checkFigureRef: false });
  }
  if (typeof q.topic === 'string') {
    if (q.topic.includes('!')) {
      issues.push({
        code: 'exclamation_forbidden',
        field: 'question.topic',
        message: 'Поле question.topic не должно содержать восклицательный знак.',
      });
    }
    if (hasEmoji(q.topic)) {
      issues.push({
        code: 'emoji_forbidden',
        field: 'question.topic',
        message: 'Поле question.topic не должно содержать эмодзи.',
      });
    }
  }
  if (Array.isArray(q.options)) {
    for (let i = 0; i < q.options.length; i += 1) {
      const opt = q.options[i];
      if (typeof opt === 'string') {
        validateTextField(`question.options[${i}]`, opt, issues, { checkFigureRef: true });
      }
    }
  }

  if (issues.length > 0) {
    return { ok: false, item: null, issues };
  }

  const normalizedItem: BankOutputItem = {
    id: rawId,
    topic: rawTopic,
    difficulty: difficulty as number,
    question: q,
  };
  return { ok: true, item: normalizedItem, issues: [] };
}

function bump(map: Record<string, number>, key: string): void {
  map[key] = (map[key] ?? 0) + 1;
}

/**
 * Validates and deduplicates a batch of `BankOutputItem` or `EnrichedBankRecord` entries
 * (unique `id` and unique normalized prompt fingerprint).
 */
export function validateBankBatch(
  records: ReadonlyArray<BankOutputItem | EnrichedBankRecord | unknown>,
  options: ValidateBatchOptions = {},
): ValidateBatchResult {
  const valid: BankOutputItem[] = [];
  const enrichedValid: EnrichedBankRecord[] = [];
  const rejected: RejectedBankRecord[] = [];

  const seenIds = new Set<string>();
  const seenPromptFingerprints = new Set<string>();
  const seenMetaFingerprints = new Set<string>();

  const summary: ValidationSummary = {
    total: records.length,
    valid: 0,
    rejected: 0,
    byReason: {},
    byType: {},
    byDifficulty: {},
    byTopic: {},
    bySource: {},
    byGrade: {},
    bySubject: {},
  };

  for (let i = 0; i < records.length; i += 1) {
    const rawEntry = records[i];
    const enriched = isEnrichedBankRecord(rawEntry) ? rawEntry : null;
    const rawItem = enriched ? enriched.item : rawEntry;

    const fallbackId =
      isRecord(rawItem) && typeof rawItem.id === 'string' && rawItem.id.trim()
        ? rawItem.id.trim()
        : `item-${i + 1}`;
    const candidateId = enriched?.meta.candidate_id || fallbackId;

    const res = validateBankItem(rawItem);
    const issues = [...res.issues];

    if (res.ok && res.item) {
      if (seenIds.has(res.item.id)) {
        issues.push({
          code: 'duplicate_id',
          field: 'id',
          message: `Дублируется идентификатор задания «${res.item.id}».`,
        });
      }

      const promptFp = computePromptFingerprint(res.item.question.prompt);
      if (seenPromptFingerprints.has(promptFp)) {
        issues.push({
          code: 'duplicate_prompt_fingerprint',
          field: 'question.prompt',
          message: `Обнаружен дубликат условия задания (fingerprint=${promptFp}).`,
        });
      }

      const metaFp = enriched?.meta.fingerprint?.trim() || '';
      if (options.dedupeByMetaFingerprint && metaFp && seenMetaFingerprints.has(metaFp)) {
        issues.push({
          code: 'duplicate_meta_fingerprint',
          field: 'meta.fingerprint',
          message: `Обнаружен дубликат исходного кандидата (fingerprint=${metaFp}).`,
        });
      }

      if (issues.length === 0) {
        seenIds.add(res.item.id);
        seenPromptFingerprints.add(promptFp);
        if (metaFp) seenMetaFingerprints.add(metaFp);

        const finalRecord: EnrichedBankRecord = enriched
          ? {
              item: res.item,
              meta: {
                ...enriched.meta,
                fingerprint: enriched.meta.fingerprint || promptFp,
              },
            }
          : {
              item: res.item,
              meta: {
                candidate_id: res.item.id,
                source: 'bank_json',
                source_id: 'bank_json',
                source_ref: res.item.id,
                grade: null,
                grades: [],
                subject: '',
                exam: null,
                solution: null,
                sympy_status: 'skipped',
                fingerprint: promptFp,
                rephrased: false,
              },
            };

        valid.push(res.item);
        enrichedValid.push(finalRecord);

        summary.valid += 1;
        bump(summary.byType, res.item.question.type);
        summary.byDifficulty[res.item.difficulty] = (summary.byDifficulty[res.item.difficulty] ?? 0) + 1;
        bump(summary.byTopic, res.item.topic);
        bump(summary.bySource, finalRecord.meta.source || 'unknown');
        const gradeKey =
          finalRecord.meta.grade !== null && finalRecord.meta.grade !== undefined
            ? String(finalRecord.meta.grade)
            : finalRecord.meta.grades.length > 0
              ? finalRecord.meta.grades.join(',')
              : 'unknown';
        bump(summary.byGrade, gradeKey);
        bump(summary.bySubject, finalRecord.meta.subject || 'unknown');
        continue;
      }
    }

    summary.rejected += 1;
    const uniqueCodes = new Set(issues.map((iss) => iss.code));
    for (const code of uniqueCodes) {
      bump(summary.byReason, code);
    }
    rejected.push({
      candidate_id: candidateId,
      id: fallbackId,
      reasons: issues,
    });
  }

  return { valid, enrichedValid, rejected, summary };
}
