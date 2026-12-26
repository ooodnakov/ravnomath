import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { AnswerValue, LeafQuestion, QuestionType, QuestionVisual } from '../../lib.ts';
import { isDiagramKind, parseDiagram } from '../../shared/math/diagram.ts';
import { expressionsEquivalent, parseExpression } from '../../shared/math/expression.ts';
import { intervalsEquivalent, parseIntervalSet } from '../../shared/math/interval.ts';
import { loadLessonEnv, type EnvRecord } from '../lessons/env.ts';
import {
  buildDeterministicBankId,
  computePromptFingerprint,
  deriveExamTags,
  isEnrichedBankRecord,
  normalizeBankGrade,
  type BankOutputItem,
  type EnrichedBankRecord,
  type StagedCandidate,
  type ValidationIssue,
} from './schema.ts';
import {
  listCanonicalTopics,
  mapToCanonicalTopic,
  sanitizeTopicLabel,
  type LoadTopicCatalogOptions,
} from './topics.ts';
import {
  detectOcrGarbage,
  detectOrphanFigureRef,
  hasEmoji,
  validateTextField,
} from './validate.ts';

export type BankLlmProviderName = 'polza' | 'routerai' | 'deepseek' | 'zai' | 'openrouter' | 'local';

export interface LlmPresetSpec {
  name: BankLlmProviderName;
  baseUrl: string;
  defaultModel: string;
  apiKeyEnvVars: readonly string[];
  requiresApiKey: boolean;
  /** Approximate pricing in USD per 1M input/output tokens for `--dry-run` cost estimates. */
  inputUsdPer1M: number;
  outputUsdPer1M: number;
}

export const USD_TO_RUB_RATE = 92;

export const LLM_PROVIDER_PRESETS: Readonly<Record<BankLlmProviderName, LlmPresetSpec>> = {
  polza: {
    name: 'polza',
    baseUrl: 'https://api.polza.ai/api/v1',
    defaultModel: 'deepseek/deepseek-v4.1-flash-1017',
    apiKeyEnvVars: ['POLZA_API_KEY', 'LLM_API_KEY'],
    requiresApiKey: true,
    inputUsdPer1M: 0.14,
    outputUsdPer1M: 0.28,
  },
  routerai: {
    name: 'routerai',
    baseUrl: 'https://routerai.ru/api/v1',
    defaultModel: 'anthropic/claude-haiku-5.5',
    apiKeyEnvVars: ['ROUTERAI_API_KEY', 'LLM_API_KEY'],
    requiresApiKey: true,
    inputUsdPer1M: 0.8,
    outputUsdPer1M: 4.0,
  },
  deepseek: {
    name: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    apiKeyEnvVars: ['DEEPSEEK_API_KEY', 'LLM_API_KEY'],
    requiresApiKey: true,
    inputUsdPer1M: 0.27,
    outputUsdPer1M: 1.1,
  },
  zai: {
    name: 'zai',
    baseUrl: 'https://api.z.ai/api/paas/v4',
    defaultModel: 'glm-4.7-flash',
    apiKeyEnvVars: ['ZAI_API_KEY', 'LLM_API_KEY'],
    requiresApiKey: true,
    inputUsdPer1M: 0.1,
    outputUsdPer1M: 0.2,
  },
  openrouter: {
    name: 'openrouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'google/gemma-4-31b-it:free',
    apiKeyEnvVars: ['OPENROUTER_API_KEY', 'LLM_API_KEY'],
    requiresApiKey: true,
    inputUsdPer1M: 0,
    outputUsdPer1M: 0,
  },
  local: {
    name: 'local',
    baseUrl: 'http://127.0.0.1:8080/v1',
    defaultModel: 'local-model',
    apiKeyEnvVars: ['LOCAL_LLM_API_KEY', 'LLM_API_KEY'],
    requiresApiKey: false,
    inputUsdPer1M: 0,
    outputUsdPer1M: 0,
  },
};

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface ResolvedLlmConfig {
  provider: BankLlmProviderName;
  baseUrl: string;
  apiKey: string;
  model: string;
  requiresApiKey: boolean;
  inputUsdPer1M: number;
  outputUsdPer1M: number;
}

export interface DryRunEstimate {
  provider: BankLlmProviderName;
  baseUrl: string;
  model: string;
  candidateCount: number;
  alreadyCheckpointed: number;
  pendingCount: number;
  batchCount: number;
  batchSize: number;
  estimatedPromptTokens: number;
  estimatedCompletionTokens: number;
  estimatedUsd: number;
  estimatedRub: number;
}

export interface FilteredCandidateRecord {
  candidate_id: string;
  reason: string;
}

export interface ConvertedFigureRecord {
  candidate_id: string;
  category: 'diagram_dsl' | 'formula_katex' | 'complex_raster' | string;
  dsl_valid?: boolean;
  visual?: {
    kind?: string;
    spec?: string;
    alt?: string;
    caption?: string;
  } | null;
  extracted_latex?: string | null;
  fallback?: string;
  reason?: string;
}

export interface LlmCleanupOverrideRecord {
  candidate_id: string;
  reason?: string;
  prompt?: string | null;
  raw_answer?: string | null;
  solution?: string | null;
  hint?: string | null;
  options?: string[] | null;
  katex_valid?: boolean;
  model?: string;
}

export interface NormalizeCandidatesOptions extends LoadTopicCatalogOptions {
  deterministicOnly?: boolean;
  includeNeedsCleanup?: boolean;
  figuresPath?: string;
  figuresMap?: ReadonlyMap<string, ConvertedFigureRecord> | Record<string, ConvertedFigureRecord>;
  cleanupOverridesPath?: string;
  cleanupOverridesMap?:
    | ReadonlyMap<string, LlmCleanupOverrideRecord>
    | Record<string, LlmCleanupOverrideRecord>;
  provider?: BankLlmProviderName;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  envFile?: string;
  env?: EnvRecord;
  batchSize?: number;
  concurrency?: number;
  limit?: number;
  resume?: boolean;
  checkpointPath?: string;
  dryRun?: boolean;
  maxRetries?: number;
  baseDelayMs?: number;
  requestTimeoutMs?: number;
  temperature?: number;
  fetchImpl?: FetchLike;
  onBatchComplete?: (info: {
    batchIndex: number;
    totalBatches: number;
    produced: number;
    promptTokens: number;
    completionTokens: number;
  }) => void;
}

export interface NormalizeCandidatesResult {
  mode: 'deterministic' | 'llm';
  records: EnrichedBankRecord[];
  filtered: FilteredCandidateRecord[];
  errors: string[];
  resumedCount: number;
  processedCount: number;
  promptTokens: number;
  completionTokens: number;
  dryRunEstimate?: DryRunEstimate;
}

const EMOJI_RE = /[\p{Extended_Pictographic}\u2600-\u27BF\uFE0F\u200D]/gu;
const FRACTION_RE = /^(-?\d+)\s*\/\s*(-?\d+)$/;
const LATEX_FRAC_ONLY_RE = /^\\(?:d|t)?frac\s*\{\s*(-?\d+)\s*\}\s*\{\s*(-?\d+)\s*\}$/;
const MARKDOWN_IMAGE_RE = /!\[[^\]]*\]\([^)]+\)/;
const MARKDOWN_IMAGE_GLOBAL_RE = /!\[[^\]]*\]\([^)]+\)/g;
const HTML_IMG_RE = /<img\b[^>]*>/i;
const MAX_VISUAL_SPEC_LEN = 8000;
const MAX_VISUAL_TEXT_LEN = 300;
const DEFAULT_OPEN_RUBRIC =
  '1 балл — верно выбран ход решения и выполнены основные преобразования; 1 балл — решение доведено до верного обоснованного ответа.';

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function clampDifficulty(value: unknown, fallback = 2): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(5, Math.round(n)));
}

const HARD_STAR_EX_RE = /\*\s*$/;
const HARD_EGE_THEME_RE = /(?:^|\s)Тип\s+(\d{1,2})(?=\s|$)/iu;
const HARD_PROOF_AND_COMPUTE_RE =
  /(?:^|[^\p{L}\p{N}_])(?:а|1)\)[\s\S]{0,400}докаж[\s\S]{0,600}(?:^|[^\p{L}\p{N}_])(?:б|2)\)/iu;

/**
 * Calibrates task difficulty to a realistic 1..5 scale so genuinely hard problems
 * (EGE #18 parameters, #19 number theory, #14/#17 multi-part geometry, OGE #25,
 * starred textbook exercises `*`, Prasolov/olympiad tasks) earn difficulty 5 (~3-8% of bank).
 */
export function calibrateDifficulty(
  candidate: Pick<
    StagedCandidate,
    'difficulty_hint' | 'source' | 'source_id' | 'source_ref' | 'exam' | 'grade' | 'exercise_number' | 'topic_hint' | 'prompt'
  >,
  canonicalTopic: string,
): number {
  let diff = clampDifficulty(candidate.difficulty_hint, 2);
  const exam = String(candidate.exam || '').trim().toLowerCase();
  const sourceRef = String(candidate.source_ref || '');
  const sourceId = String(candidate.source_id || '').toLowerCase();
  const exNum = String(candidate.exercise_number || '').trim();
  const prompt = String(candidate.prompt || '');
  const topicHint = String(candidate.topic_hint || '');

  if (exam === 'ege') {
    const m = HARD_EGE_THEME_RE.exec(sourceRef);
    const themeNum = m ? Number(m[1]) : null;
    if (themeNum === 18 || themeNum === 19 || canonicalTopic === 'Задачи с параметром' || canonicalTopic === 'Теория чисел (№19)') {
      return 5;
    }
    if (themeNum === 14 || themeNum === 17) {
      return prompt.length >= 380 && HARD_PROOF_AND_COMPUTE_RE.test(prompt) ? 5 : Math.max(diff, 4);
    }
    if (themeNum !== null && themeNum >= 13) {
      return Math.max(diff, 4);
    }
    if (themeNum !== null && themeNum <= 12) {
      return Math.min(diff, 3);
    }
  } else if (exam === 'egeb') {
    const m = HARD_EGE_THEME_RE.exec(sourceRef);
    const themeNum = m ? Number(m[1]) : null;
    if (themeNum !== null) {
      if (themeNum >= 19) return 3;
      return 2;
    }
    return Math.min(diff, 3);
  } else if (exam === 'oge') {
    const m = HARD_EGE_THEME_RE.exec(sourceRef);
    const themeNum = m ? Number(m[1]) : null;
    if (themeNum === 25) return 5;
    if (themeNum !== null && themeNum >= 20) return Math.max(diff, 4);
    if (themeNum !== null && themeNum <= 19) return Math.min(diff, 3);
  }

  // Starred textbook exercises (`*`) or explicitly marked повышенная трудность / Prasolov
  const isStarred =
    HARD_STAR_EX_RE.test(exNum) ||
    /повышенн\p{L}*\s+(?:трудност|сложност)|олимпиадн/iu.test(topicHint);
  if (candidate.source === 'textbook_ocr') {
    if (sourceId.includes('prasolov')) {
      return Math.max(diff, isStarred ? 5 : 4);
    }
    if (isStarred) {
      const g = candidate.grade ?? 8;
      return g >= 9 ? 5 : g >= 7 ? Math.max(diff, 4) : Math.max(diff, 3);
    }
  }

  if (canonicalTopic === 'Избранные теоремы планиметрии') {
    diff = Math.max(diff, 4);
  }

  return clampDifficulty(diff, 2);
}

function findNextUnescapedDollar(input: string, from: number): number {
  let pos = from;
  while (pos < input.length) {
    if (input[pos] === '\\') {
      pos += 2;
      continue;
    }
    if (input[pos] === '$') {
      return pos;
    }
    pos += 1;
  }
  return input.length;
}

/**
 * Deterministically repairs unambiguous OCR/LaTeX syntax slips inside `$...$` / `$$...$$`
 * math bodies without guessing on truncated or semantically ambiguous formulas.
 */
export function sanitizeKatexMath(rawMath: string): string {
  let m = rawMath
    .replace(/\\text\s*\{([^}]*)\}/g, (_all, txt: string) => `\\text{${txt.replace(/!/g, '.')}}`)
    // `\begin{cases} ... \end{case}` typo -> `\end{cases}`
    .replace(/\\begin\{case\}/g, '\\begin{cases}')
    .replace(/\\end\{case\}/g, '\\end{cases}')
    // Russian TeX line-break macro `\hm` (from problems.ru)
    .replace(/\\hm(?=\s|[+\-=<>,.;:\\]|$)/g, '')
    // Duplicate `\operatorname \operatorname{...}`
    .replace(/\\operatorname\s+\\operatorname\b/g, '\\operatorname')
    // Legacy TeX `\mathop\rm ctg\nolimits` and redundant `\mbox \text{...}`
    .replace(/\\mathop\s*\\rm\s+([a-zA-Z]+)(?:\s*\\nolimits)?\b/g, '\\operatorname{$1}')
    .replace(/\\mbox\s+(?=\\text\s*\{)/g, '')
    // Unambiguous OCR/TeX escape typos (`\·`, `\∞`, `\+`, `\-`, `\tng`, `\rigth`, `\nbsp`)
    .replace(/\\·/g, ' \\cdot ')
    .replace(/\\∞/g, '\\infty')
    .replace(/\\([+-])/g, '$1')
    .replace(/\\tng\b/g, '\\tg')
    .replace(/\\rigth\b/g, '\\right')
    .replace(/\\nbsp\b/g, '~')
    // Glued unambiguous geometry/math/trig commands (`\angleABC`, `\overlineabcd`, `\overlinexy9z`, `\mathcalE`, `\boldsymbola`, `\ctgx`)
    .replace(/\\angle([A-Z]{2,4})\b/g, '\\angle $1')
    .replace(/\\overline([a-zA-Z0-9]{2,8})\b/g, '\\overline{$1}')
    .replace(/\\mathcal([A-Z])\b/g, '\\mathcal{$1}')
    .replace(/\\boldsymbol([a-zA-Z])\b/g, '\\boldsymbol{$1}')
    .replace(/\\(sin|cos|tg|ctg|tan|cot)([xyz])\b/g, '\\$1 $2')
    // KaTeX requires braces around `\frac`/`\sqrt` argument of `\sqrt[n]` and around `\sqrt`/`\frac` subscript (allowing 1 nested brace level)
    .replace(/\\sqrt(\[[^\]]*\])\s*(\\(?:d|t)?frac\{(?:[^{}]|\{[^{}]*\})*\}\{(?:[^{}]|\{[^{}]*\})*\})/g, '\\sqrt$1{$2}')
    .replace(/\\sqrt(\[[^\]]*\])\s*(\\sqrt(?:\[[^\]]*\])?\{(?:[^{}]|\{[^{}]*\})*\})/g, '\\sqrt$1{$2}')
    .replace(/_\s*\\sqrt(\[[^\]]*\])?\{((?:[^{}]|\{[^{}]*\})*)\}/g, '_{\\sqrt$1{$2}}')
    .replace(/_\s*(\\(?:d|t)?frac\{(?:[^{}]|\{[^{}]*\})*\}\{(?:[^{}]|\{[^{}]*\})*\})/g, '_{$1}');

  // Repair stereometry & formula double-subscript chains:
  // `ABCDA_{1B}_{1C}_{1D}_1` -> `ABCDA_1B_1C_1D_1`, `d_{1d}_2` -> `d_1d_2`, `p_{1V}_1` -> `p_1V_1`, `a_{2024a}_{2025}` -> `a_{2024}a_{2025}`
  for (let pass = 0; pass < 8; pass += 1) {
    const next = m.replace(
      /([a-zA-Z])_\{(\d+|[ijkmn])([a-zA-Z]+)\}_/g,
      (_all, base: string, sub: string, tail: string) =>
        sub.length === 1 ? `${base}_${sub}${tail}_` : `${base}_{${sub}}${tail}_`,
    );
    if (next === m) break;
    m = next;
  }

  // Repair `\left|` / `\left |` where closing bar lacked `\right` (only when bars are balanced)
  if (/\\left\s*\|/.test(m) && !/\\right\s*\|/.test(m)) {
    const withoutLeft = m.replace(/\\left\s*\|/g, '|');
    const barCount = (withoutLeft.match(/(?<!\\)\|/g) || []).length;
    if (barCount >= 2 && barCount % 2 === 0) {
      m = withoutLeft;
    }
  }

  return m.trim();
}

/**
 * Converts `\(...\)` -> `$...$` and `\[...\]` -> `$$...$$`, normalizes whitespace,
 * strips emoji, and replaces prose `!` outside math delimiters with `.` while keeping
 * valid factorials like `$5!$` and escaped `\$` intact.
 */
export function normalizeCopyAndMath(raw: string): string {
  let s = String(raw || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(EMOJI_RE, '');

  // Convert \( ... \) and \[ ... \] to AnyMath $ ... $ and $$ ... $$; drop empty delimiters
  s = s.replace(/\\\[([\s\S]*?)\\\]/g, (_m, inner: string) => {
    const trimmed = inner.trim();
    return trimmed ? `$$${trimmed}$$` : '';
  });
  s = s.replace(/\\\(([\s\S]*?)\\\)/g, (_m, inner: string) => {
    const trimmed = inner.trim();
    return trimmed ? `$${trimmed}$` : '';
  });

  // Walk segments so we clean prose without breaking math expressions, factorials, or escaped `\$`
  const parts: string[] = [];
  let index = 0;
  while (index < s.length) {
    const ch = s[index];
    if (ch === '$') {
      const display = s[index + 1] === '$';
      const delim = display ? '$$' : '$';
      const start = index + delim.length;
      let end = -1;
      let pos = start;
      while (pos < s.length) {
        const hit = s.indexOf(delim, pos);
        if (hit === -1) break;
        let bs = 0;
        for (let k = hit - 1; k >= start && s[k] === '\\'; k -= 1) bs += 1;
        if (bs % 2 === 0) {
          end = hit;
          break;
        }
        pos = hit + 1;
      }
      if (end !== -1) {
        const mathBody = sanitizeKatexMath(s.slice(start, end));
        if (mathBody) {
          parts.push(`${delim}${mathBody}${delim}`);
        }
        index = end + delim.length;
        continue;
      }
      // Unclosed `$` / `$$`: keep literally so validation gate catches it transparently
      parts.push(delim);
      index = start;
      continue;
    }

    // Consume prose until the next unescaped `$` (skipping `\$` and `\\` pairs atomically)
    const nextDollar = findNextUnescapedDollar(s, index);
    let prose = s
      .slice(index, nextDollar)
      .replace(/!+/g, '.')
      .replace(/[ \t]+/g, ' ');
    if (parts.length > 0 && parts[parts.length - 1].endsWith(' ') && prose.startsWith(' ')) {
      prose = prose.replace(/^[ \t]+/, '');
    }
    if (prose) {
      parts.push(prose);
    }
    index = nextDollar;
  }

  return parts
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/(?<!\.)\.\.(?!\.)/g, '.')
    .trim();
}

function stripOuterMath(raw: string): string {
  let s = String(raw || '').trim();
  if (s.startsWith('$$') && s.endsWith('$$') && s.length > 4) {
    s = s.slice(2, -2).trim();
  } else if (s.startsWith('$') && s.endsWith('$') && s.length > 2) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

function parseFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value !== 'string') return null;
  const cleaned = stripOuterMath(value)
    .replace(/\{,\}/g, '.')
    .replace(/,/g, '.')
    .replace(/[−–—]/g, '-')
    .replace(/\s+/g, '');
  if (!/^-?(?:\d+\.?\d*|\.\d+)$/.test(cleaned)) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function parseCanonicalFraction(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = stripOuterMath(value).replace(/[−–—]/g, '-').trim();
  const fracMatch = FRACTION_RE.exec(cleaned);
  if (fracMatch) {
    const num = Number(fracMatch[1]);
    const den = Number(fracMatch[2]);
    if (Number.isSafeInteger(num) && Number.isSafeInteger(den) && den !== 0) {
      return `${num}/${den}`;
    }
    return null;
  }
  const latexMatch = LATEX_FRAC_ONLY_RE.exec(cleaned);
  if (latexMatch) {
    const num = Number(latexMatch[1]);
    const den = Number(latexMatch[2]);
    if (Number.isSafeInteger(num) && Number.isSafeInteger(den) && den !== 0) {
      return `${num}/${den}`;
    }
  }
  return null;
}

function parseNumberSet(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > 20) return null;
  const nums: number[] = [];
  for (const item of value) {
    const n = parseFiniteNumber(item);
    if (n === null) return null;
    nums.push(n);
  }
  nums.sort((a, b) => a - b);
  const deduped: number[] = [];
  for (const n of nums) {
    if (deduped.length === 0 || Math.abs(n - deduped[deduped.length - 1]) > 1e-8) {
      deduped.push(Object.is(n, -0) ? 0 : n);
    }
  }
  return deduped.length >= 1 && deduped.length <= 20 ? deduped : null;
}

function parseCanonicalInterval(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = stripOuterMath(value).trim();
  if (!cleaned || cleaned.length > 500) return null;
  const parsed = parseIntervalSet(cleaned);
  if (!parsed.ok) return null;
  if (!intervalsEquivalent(cleaned, cleaned)) return null;
  return cleaned;
}

function sanitizeSubject(subject: string | null | undefined): string {
  return String(subject || '')
    .replace(EMOJI_RE, '')
    .replace(/!/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    .trim();
}

function buildCleanSolution(rawSolution: string | null | undefined): string | undefined {
  if (!rawSolution || !String(rawSolution).trim()) return undefined;
  const cleaned = normalizeCopyAndMath(rawSolution);
  if (!cleaned || cleaned.length > 6000) return undefined;
  const probeIssues: ValidationIssue[] = [];
  validateTextField('solution', cleaned, probeIssues, { checkFigureRef: false });
  return probeIssues.length === 0 ? cleaned : undefined;
}

function combinePromptWithParent(parentPrompt: string | null | undefined, prompt: string): string {
  const cleanPrompt = normalizeCopyAndMath(prompt);
  const cleanParent = parentPrompt ? normalizeCopyAndMath(parentPrompt) : '';
  if (!cleanParent) return cleanPrompt;
  if (!cleanPrompt) return cleanParent;

  const lowerPrompt = cleanPrompt.toLowerCase();
  const lowerParent = cleanParent.toLowerCase().replace(/[:.\s]+$/, '');
  if (lowerParent && lowerPrompt.startsWith(lowerParent)) {
    return cleanPrompt;
  }
  const sep = /[:?.\u2026]$/.test(cleanParent) ? ' ' : ': ';
  return `${cleanParent}${sep}${cleanPrompt}`.trim();
}

export function generateRuleBasedHint(
  type: QuestionType,
  topic: string,
  prompt: string,
): string {
  const hay = `${topic} ${prompt}`.toLowerCase();

  if (type === 'fraction') {
    if (/сократ|несократим/.test(hay)) {
      return 'Найдите наибольший общий делитель числителя и знаменателя и разделите на него обе части дроби.';
    }
    return 'Приведите дроби к общему знаменателю, выполните действия и сократите итоговую дробь.';
  }

  if (type === 'expression') {
    if (/скобк|разлож|множител/.test(hay)) {
      return 'Примените распределительный закон или формулы сокращённого умножения и приведите подобные слагаемые.';
    }
    return 'Выполните алгебраические преобразования по шагам и проверьте результат подстановкой простого значения переменной.';
  }

  if (type === 'choice') {
    return 'Выполните ключевой шаг вычисления или проверки свойств и исключите неподходящие варианты ответа.';
  }

  if (type === 'multi_choice') {
    return 'Проверьте каждое утверждение отдельно и отметьте все верные варианты ответа.';
  }

  if (type === 'number_set') {
    return 'Найдите все корни или подходящие числа и запишите их через точку с запятой.';
  }

  if (type === 'interval') {
    return 'Найдите граничные точки, проверьте знаки на каждом промежутке и учтите строгие и нестрогие неравенства.';
  }

  if (type === 'matching') {
    return 'Сопоставьте ключевые свойства или значения слева с соответствующими элементами справа.';
  }

  if (type === 'open') {
    if (/докаж/.test(hay)) {
      return 'Запишите условие и цель доказательства, затем последовательно обоснуйте каждый переход известными теоремами или тождествами.';
    }
    return 'Запишите краткое условие, выполните решение по шагам и проверьте полученный ответ по смыслу задачи.';
  }

  // type === 'number' (and topic-specific hints)
  if (/квадратн\p{L}*\s+уравнен|дискриминант/u.test(hay)) {
    return 'Приведите уравнение к стандартному виду и найдите корни через дискриминант или теорему Виета.';
  }
  if (/уравнен/u.test(hay)) {
    return 'Перенесите слагаемые с неизвестной в одну часть уравнения, числа в другую и выполните проверку корня.';
  }
  if (/процент|скидк|раствор|сплав/u.test(hay)) {
    return 'Выразите проценты в виде десятичной дроби и аккуратно определите величину, принятую за $100\\%$.';
  }
  if (/логарифм|\\log|\\ln|\\lg/u.test(hay)) {
    return 'Учтите область допустимых значений и примените определение и основные свойства логарифмов.';
  }
  if (/треугольник|площад|окружност|угол|трапец|параллелограмм|призм|пирамид|цилиндр|конус|шар/u.test(hay)) {
    return 'Запишите известные элементы фигуры, выберите подходящую формулу или теорему и проверьте единицы измерения.';
  }
  if (/вероятност|комбинаторик|сочетан|перестановк/u.test(hay)) {
    return 'Подсчитайте число благоприятных и всех равновозможных исходов, затем найдите их отношение.';
  }
  if (/производн|экстремум|касательн/u.test(hay)) {
    return 'Найдите производную функции, определите критические точки и проверьте знаки производной на промежутках.';
  }
  return 'Выполните действия в верном порядке и проверьте промежуточные вычисления.';
}

function buildQuestionFromCandidate(
  candidate: StagedCandidate,
  id: string,
  topic: string,
  overrides?: {
    prompt?: string;
    hint?: string;
    rubric?: string;
    options?: string[];
    answer?: AnswerValue;
    solution?: string;
  },
): LeafQuestion | null {
  const prompt = overrides?.prompt
    ? normalizeCopyAndMath(overrides.prompt)
    : combinePromptWithParent(candidate.parent_prompt, candidate.prompt);

  if (!prompt || prompt.length > 2000) return null;

  const rawType = candidate.inferred_type;
  const candidateAns =
    candidate.normalized_answer !== null && candidate.normalized_answer !== undefined
      ? candidate.normalized_answer
      : candidate.raw_answer;

  const cleanList = (items: string[] | null | undefined, minLen: number, maxLen: number): string[] | null => {
    if (!Array.isArray(items)) return null;
    const seen = new Set<string>();
    const out: string[] = [];
    for (const entry of items) {
      const cleaned = normalizeCopyAndMath(String(entry ?? '')).slice(0, 300);
      if (!cleaned || seen.has(cleaned)) continue;
      seen.add(cleaned);
      out.push(cleaned);
    }
    return out.length >= minLen && out.length <= maxLen ? out : null;
  };

  let effectiveType: QuestionType | null = rawType;
  const opts = cleanList(overrides?.options ?? candidate.options, 2, 10);
  const leftItems = cleanList(candidate.left, 2, 12);
  const rightItems = cleanList(candidate.right, 2, 12);

  if (!effectiveType) {
    if (opts && Array.isArray(candidateAns) && candidateAns.every((v) => typeof v === 'string')) {
      effectiveType = 'multi_choice';
    } else if (opts && typeof candidateAns === 'string' && opts.includes(normalizeCopyAndMath(candidateAns))) {
      effectiveType = 'choice';
    } else if (leftItems && rightItems && isRecord(candidateAns)) {
      effectiveType = 'matching';
    } else if (parseNumberSet(candidateAns)) {
      effectiveType = 'number_set';
    } else if (parseCanonicalFraction(candidateAns)) {
      effectiveType = 'fraction';
    } else if (parseFiniteNumber(candidateAns) !== null) {
      effectiveType = 'number';
    } else if (parseCanonicalInterval(candidateAns)) {
      effectiveType = 'interval';
    } else if (typeof candidateAns === 'string' && stripOuterMath(candidateAns)) {
      const stripped = stripOuterMath(candidateAns);
      const parsed = parseExpression(
        stripped,
        candidate.variables.length ? { variables: candidate.variables } : undefined,
      );
      if (
        parsed.ok &&
        parsed.variables.length > 0 &&
        expressionsEquivalent(
          stripped,
          stripped,
          candidate.variables.length ? { variables: candidate.variables } : undefined,
        )
      ) {
        effectiveType = 'expression';
      } else {
        effectiveType = 'open';
      }
    } else {
      effectiveType = 'open';
    }
  }

  const rawHint = overrides?.hint ?? candidate.hint ?? '';
  const cleanedHint = rawHint ? normalizeCopyAndMath(rawHint) : '';
  const hint = cleanedHint || generateRuleBasedHint(effectiveType, topic, prompt);
  const solution = buildCleanSolution(overrides?.solution ?? candidate.solution);
  const visual = candidate.visual ?? undefined;
  const commonExtras = {
    ...(visual ? { visual } : {}),
    ...(solution ? { solution } : {}),
  };

  if (effectiveType === 'choice') {
    const rawChoiceAnswer =
      typeof candidateAns === 'string' && candidateAns.trim()
        ? normalizeCopyAndMath(candidateAns)
        : typeof overrides?.answer === 'string'
          ? normalizeCopyAndMath(overrides.answer)
          : '';
    if (opts && rawChoiceAnswer && opts.includes(rawChoiceAnswer)) {
      return {
        id,
        type: 'choice',
        topic,
        prompt,
        options: opts,
        answer: rawChoiceAnswer,
        hint,
        ...commonExtras,
      };
    }
    effectiveType = 'open';
  }

  if (effectiveType === 'multi_choice') {
    const rawArr = Array.isArray(candidateAns)
      ? candidateAns
      : Array.isArray(overrides?.answer)
        ? overrides.answer
        : null;
    if (opts && rawArr) {
      const seen = new Set<string>();
      const validAnswers: string[] = [];
      for (const entry of rawArr) {
        if (typeof entry !== 'string') continue;
        const cleaned = normalizeCopyAndMath(entry);
        if (opts.includes(cleaned) && !seen.has(cleaned)) {
          seen.add(cleaned);
          validAnswers.push(cleaned);
        }
      }
      if (validAnswers.length >= 1 && validAnswers.length <= opts.length) {
        return {
          id,
          type: 'multi_choice',
          topic,
          prompt,
          options: opts,
          answer: validAnswers,
          hint,
          ...commonExtras,
        };
      }
    }
    effectiveType = 'open';
  }

  if (effectiveType === 'matching') {
    const rawMap = isRecord(candidateAns)
      ? candidateAns
      : isRecord(overrides?.answer)
        ? overrides.answer
        : null;
    if (leftItems && rightItems && rawMap) {
      const cleanMap: Record<string, string> = {};
      let allMatched = true;
      for (const leftKey of leftItems) {
        const direct = rawMap[leftKey];
        const val = typeof direct === 'string' ? normalizeCopyAndMath(direct) : '';
        if (!val || !rightItems.includes(val)) {
          allMatched = false;
          break;
        }
        cleanMap[leftKey] = val;
      }
      if (allMatched && Object.keys(cleanMap).length === leftItems.length) {
        return {
          id,
          type: 'matching',
          topic,
          prompt,
          left: leftItems,
          right: rightItems,
          answer: cleanMap,
          hint,
          ...commonExtras,
        };
      }
    }
    effectiveType = 'open';
  }

  if (effectiveType === 'number') {
    const num = parseFiniteNumber(candidateAns) ?? parseFiniteNumber(overrides?.answer);
    if (num !== null) {
      return {
        id,
        type: 'number',
        topic,
        prompt,
        answer: num,
        hint,
        ...commonExtras,
      };
    }
    effectiveType = 'open';
  }

  if (effectiveType === 'number_set') {
    const numSet = parseNumberSet(candidateAns) ?? parseNumberSet(overrides?.answer);
    if (numSet) {
      return {
        id,
        type: 'number_set',
        topic,
        prompt,
        answer: numSet,
        placeholder: 'Введите числа через точку с запятой',
        hint,
        ...commonExtras,
      };
    }
    effectiveType = 'open';
  }

  if (effectiveType === 'fraction') {
    const frac = parseCanonicalFraction(candidateAns) ?? parseCanonicalFraction(overrides?.answer);
    if (frac) {
      return {
        id,
        type: 'fraction',
        topic,
        prompt,
        answer: frac,
        hint,
        ...commonExtras,
      };
    }
    effectiveType = 'open';
  }

  if (effectiveType === 'interval') {
    const iv = parseCanonicalInterval(candidateAns) ?? parseCanonicalInterval(overrides?.answer);
    if (iv) {
      return {
        id,
        type: 'interval',
        topic,
        prompt,
        answer: iv,
        placeholder: 'Например: (-inf; 2] U (5; +inf)',
        hint,
        ...commonExtras,
      };
    }
    effectiveType = 'open';
  }

  if (effectiveType === 'expression') {
    const rawExpr =
      typeof candidateAns === 'string' && candidateAns.trim()
        ? stripOuterMath(candidateAns)
        : typeof overrides?.answer === 'string'
          ? stripOuterMath(overrides.answer)
          : '';
    const candidateVars = Array.isArray(candidate.variables)
      ? candidate.variables.map((v) => String(v).trim()).filter((v) => v.length > 0 && v.length <= 16).slice(0, 12)
      : [];
    const exprOpts = candidateVars.length > 0 ? { variables: candidateVars } : undefined;
    const parsed = rawExpr ? parseExpression(rawExpr, exprOpts) : null;
    if (parsed && parsed.ok && expressionsEquivalent(rawExpr, rawExpr, exprOpts)) {
      const vars = candidateVars.length > 0 ? candidateVars : parsed.variables.slice(0, 12);
      return {
        id,
        type: 'expression',
        topic,
        prompt,
        answer: rawExpr,
        ...(vars.length > 0 ? { variables: vars } : {}),
        placeholder: vars.length > 0 ? `Введите выражение через ${vars.join(', ')}` : 'Введите математическое выражение',
        hint,
        ...commonExtras,
      };
    }
    effectiveType = 'open';
  }

  // Open question
  const openAnsRaw =
    typeof overrides?.answer === 'string' && overrides.answer.trim()
      ? overrides.answer
      : typeof candidateAns === 'string' && candidateAns.trim()
        ? candidateAns
        : typeof candidateAns === 'number'
          ? String(candidateAns)
          : Array.isArray(candidateAns)
            ? candidateAns.join('; ')
            : solution || '';
  const openAns = openAnsRaw ? normalizeCopyAndMath(openAnsRaw).slice(0, 4000) : '';
  const rubricRaw = overrides?.rubric ? normalizeCopyAndMath(overrides.rubric).slice(0, 2000) : '';
  const rubric = rubricRaw || DEFAULT_OPEN_RUBRIC;

  return {
    id,
    type: 'open',
    topic,
    prompt,
    ...(openAns ? { answer: openAns } : {}),
    rubric,
    maxPoints: 2,
    hint: cleanedHint || generateRuleBasedHint('open', topic, prompt),
    ...commonExtras,
  };
}

/**
 * Loads `figures-converted.jsonl` produced by `scripts/bank/convert_figures.py`, keyed by `candidate_id`.
 */
export function loadConvertedFigures(filePath: string): Map<string, ConvertedFigureRecord> {
  const map = new Map<string, ConvertedFigureRecord>();
  const resolved = path.resolve(filePath);
  if (!existsSync(resolved)) return map;

  const raw = readFileSync(resolved, 'utf8');
  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (!isRecord(parsed)) continue;
      const cid = typeof parsed.candidate_id === 'string' ? parsed.candidate_id.trim() : '';
      const category = typeof parsed.category === 'string' ? parsed.category.trim().toLowerCase() : '';
      if (!cid || !category) continue;
      map.set(cid, {
        ...(parsed as unknown as ConvertedFigureRecord),
        candidate_id: cid,
        category,
      });
    } catch {
      // Skip malformed/partial JSONL line safely
    }
  }
  return map;
}

function resolveFiguresMap(
  options: Pick<NormalizeCandidatesOptions, 'figuresMap' | 'figuresPath'>,
): ReadonlyMap<string, ConvertedFigureRecord> {
  if (options.figuresMap) {
    if (options.figuresMap instanceof Map) {
      return options.figuresMap;
    }
    const map = new Map<string, ConvertedFigureRecord>();
    for (const [key, value] of Object.entries(options.figuresMap)) {
      if (key && value) map.set(key, value);
    }
    return map;
  }
  if (options.figuresPath && options.figuresPath.trim()) {
    return loadConvertedFigures(options.figuresPath.trim());
  }
  return new Map<string, ConvertedFigureRecord>();
}

/**
 * Loads `llm-cleanup-overrides.jsonl` (produced by local Qwen4 cleanup pass), keyed by `candidate_id`.
 * Only entries with `katex_valid === true` are accepted.
 */
export function loadCleanupOverrides(filePath: string): Map<string, LlmCleanupOverrideRecord> {
  const map = new Map<string, LlmCleanupOverrideRecord>();
  const resolved = path.resolve(filePath);
  if (!existsSync(resolved)) return map;

  const raw = readFileSync(resolved, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (!isRecord(parsed)) continue;
      const cid = typeof parsed.candidate_id === 'string' ? parsed.candidate_id.trim() : '';
      if (!cid || parsed.katex_valid !== true) continue;
      map.set(cid, {
        ...(parsed as unknown as LlmCleanupOverrideRecord),
        candidate_id: cid,
      });
    } catch {
      // Skip partial/malformed JSONL line safely
    }
  }
  return map;
}

function resolveCleanupOverridesMap(
  options: Pick<NormalizeCandidatesOptions, 'cleanupOverridesMap' | 'cleanupOverridesPath'>,
): ReadonlyMap<string, LlmCleanupOverrideRecord> {
  if (options.cleanupOverridesMap) {
    if (options.cleanupOverridesMap instanceof Map) {
      return options.cleanupOverridesMap;
    }
    const map = new Map<string, LlmCleanupOverrideRecord>();
    for (const [key, value] of Object.entries(options.cleanupOverridesMap)) {
      if (key && value && value.katex_valid === true) map.set(key, value);
    }
    return map;
  }
  if (options.cleanupOverridesPath && options.cleanupOverridesPath.trim()) {
    return loadCleanupOverrides(options.cleanupOverridesPath.trim());
  }
  return new Map<string, LlmCleanupOverrideRecord>();
}

function applyCleanupOverride(
  candidate: StagedCandidate,
  override: LlmCleanupOverrideRecord | undefined,
): StagedCandidate {
  if (!override || override.katex_valid !== true) return candidate;
  const next: StagedCandidate = {
    ...candidate,
    needs_llm_math_cleanup: false,
  };
  if (typeof override.prompt === 'string' && override.prompt.trim()) {
    next.prompt = override.prompt;
  }
  if (typeof override.raw_answer === 'string' && override.raw_answer.trim()) {
    next.raw_answer = override.raw_answer;
  }
  if (typeof override.solution === 'string' && override.solution.trim()) {
    next.solution = override.solution;
  }
  if (typeof override.hint === 'string' && override.hint.trim()) {
    next.hint = override.hint;
  }
  if (Array.isArray(override.options) && override.options.length > 0) {
    next.options = override.options.filter((o): o is string => typeof o === 'string' && Boolean(o.trim()));
  }
  return next;
}

function sanitizeOptionalVisualText(raw: unknown, field: string): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const cleaned = normalizeCopyAndMath(raw).slice(0, MAX_VISUAL_TEXT_LEN).trim();
  if (!cleaned) return undefined;
  const issues: ValidationIssue[] = [];
  validateTextField(field, cleaned, issues, { checkFigureRef: false });
  return issues.length === 0 ? cleaned : undefined;
}

function validateConvertedDiagramVisual(
  rawVisual: ConvertedFigureRecord['visual'],
): QuestionVisual | null {
  if (!isRecord(rawVisual)) return null;
  const kind = rawVisual.kind;
  if (!isDiagramKind(kind)) return null;
  if (typeof rawVisual.spec !== 'string') return null;
  const spec = rawVisual.spec.trim();
  if (!spec || spec.length > MAX_VISUAL_SPEC_LEN) return null;
  if (spec.includes('!') || hasEmoji(spec)) return null;

  const parsed = parseDiagram(kind, spec);
  if (!parsed.ok) return null;

  const alt = sanitizeOptionalVisualText(rawVisual.alt, 'visual.alt');
  const caption = sanitizeOptionalVisualText(rawVisual.caption, 'visual.caption');

  return {
    kind,
    spec,
    ...(alt ? { alt } : {}),
    ...(caption ? { caption } : {}),
  };
}

function applyConvertedFigure(
  candidate: StagedCandidate,
  figure: ConvertedFigureRecord | undefined,
): { candidate: StagedCandidate; rescuedFigure: boolean } {
  if (!figure) {
    return { candidate, rescuedFigure: false };
  }

  const category = String(figure.category || '').trim().toLowerCase();

  if (category === 'diagram_dsl' && figure.dsl_valid === true && figure.visual) {
    const visual = validateConvertedDiagramVisual(figure.visual);
    if (!visual) {
      return { candidate, rescuedFigure: false };
    }
    const cleanedPrompt = String(candidate.prompt || '').replace(MARKDOWN_IMAGE_GLOBAL_RE, ' ').trim();
    const cleanedParent =
      typeof candidate.parent_prompt === 'string'
        ? candidate.parent_prompt.replace(MARKDOWN_IMAGE_GLOBAL_RE, ' ').trim() || null
        : candidate.parent_prompt;
    return {
      candidate: {
        ...candidate,
        prompt: cleanedPrompt || candidate.prompt,
        parent_prompt: cleanedParent,
        visual,
      },
      rescuedFigure: true,
    };
  }

  if (
    category === 'formula_katex' &&
    typeof figure.extracted_latex === 'string' &&
    figure.extracted_latex.trim()
  ) {
    let cleanedLatex = normalizeCopyAndMath(figure.extracted_latex);
    if (!cleanedLatex) {
      return { candidate, rescuedFigure: false };
    }
    if (!cleanedLatex.includes('$')) {
      cleanedLatex = `$${cleanedLatex}$`;
    }
    const latexIssues: ValidationIssue[] = [];
    validateTextField('extracted_latex', cleanedLatex, latexIssues, { checkFigureRef: true });
    if (latexIssues.length > 0) {
      return { candidate, rescuedFigure: false };
    }

    const rawPrompt = String(candidate.prompt || '');
    let nextPrompt = rawPrompt;
    if (MARKDOWN_IMAGE_RE.test(rawPrompt)) {
      nextPrompt = rawPrompt.replace(MARKDOWN_IMAGE_RE, cleanedLatex);
    } else if (!rawPrompt.includes('$') && !rawPrompt.includes('\\(') && !rawPrompt.includes('\\[')) {
      nextPrompt = `${rawPrompt.trim()} ${cleanedLatex}`.trim();
    }

    const normalizedPrompt = normalizeCopyAndMath(nextPrompt);
    const combined = combinePromptWithParent(candidate.parent_prompt, normalizedPrompt);
    if (!combined || HTML_IMG_RE.test(combined)) {
      return { candidate, rescuedFigure: false };
    }
    if (detectOcrGarbage(combined) !== null || detectOrphanFigureRef(combined) !== null) {
      return { candidate, rescuedFigure: false };
    }
    const promptIssues: ValidationIssue[] = [];
    validateTextField('prompt', combined, promptIssues, { checkFigureRef: true });
    if (promptIssues.length > 0) {
      return { candidate, rescuedFigure: false };
    }

    return {
      candidate: {
        ...candidate,
        prompt: normalizedPrompt,
      },
      rescuedFigure: true,
    };
  }

  // `complex_raster`, invalid/unverified `diagram_dsl`, or unrecognized categories keep `has_figure` filtering active
  return { candidate, rescuedFigure: false };
}

function filterCandidate(
  candidate: StagedCandidate,
  mode: 'deterministic' | 'llm',
  includeNeedsCleanup: boolean,
  rescuedFigure: boolean,
): string | null {
  if (!candidate || typeof candidate !== 'object') return 'invalid_candidate';
  if (!String(candidate.prompt || '').trim()) return 'empty_prompt';
  if (candidate.has_figure && !rescuedFigure) return 'has_figure';
  if (candidate.has_dirty_ocr) return 'has_dirty_ocr';
  if (candidate.sympy_status === 'mismatch') return 'sympy_mismatch';
  if (mode === 'deterministic' && candidate.needs_llm_math_cleanup && !includeNeedsCleanup) {
    return 'needs_llm_math_cleanup';
  }
  return null;
}

/**
 * Resolves OpenAI-compatible provider URL, model, API key, and pricing metadata
 * from explicit options, `loadLessonEnv`, and built-in cheap presets.
 */
export function resolveLlmConfig(
  options: Pick<NormalizeCandidatesOptions, 'provider' | 'baseUrl' | 'apiKey' | 'model' | 'envFile' | 'env'> = {},
): ResolvedLlmConfig {
  const env = options.env ?? loadLessonEnv({ envFile: options.envFile });
  const rawProvider = (options.provider || (env.LLM_PROVIDER as BankLlmProviderName | undefined) || 'polza')
    .trim()
    .toLowerCase() as BankLlmProviderName;

  const preset = LLM_PROVIDER_PRESETS[rawProvider];
  if (!preset) {
    throw new Error(
      `Неизвестный провайдер LLM «${rawProvider}». Доступны: ${Object.keys(LLM_PROVIDER_PRESETS).join(', ')}.`,
    );
  }

  let envApiKey = '';
  for (const keyName of preset.apiKeyEnvVars) {
    const val = env[keyName]?.trim();
    if (val) {
      envApiKey = val;
      break;
    }
  }

  const providerBaseOverride = rawProvider === 'local' ? env.LOCAL_LLM_BASE_URL?.trim() : undefined;
  const baseUrl = (
    options.baseUrl?.trim() ||
    env.LLM_BASE_URL?.trim() ||
    providerBaseOverride ||
    preset.baseUrl
  ).replace(/\/+$/, '');

  const apiKey =
    options.apiKey?.trim() ||
    env.LLM_API_KEY?.trim() ||
    envApiKey ||
    (preset.requiresApiKey ? '' : 'local-no-key');

  const model = options.model?.trim() || env.LLM_MODEL?.trim() || preset.defaultModel;

  return {
    provider: preset.name,
    baseUrl,
    apiKey,
    model,
    requiresApiKey: preset.requiresApiKey,
    inputUsdPer1M: preset.inputUsdPer1M,
    outputUsdPer1M: preset.outputUsdPer1M,
  };
}

function estimateTokens(text: string): number {
  // Russian + LaTeX averages ~3.0 characters per token across BPE tokenizers
  return Math.max(1, Math.ceil(String(text || '').length / 3));
}

function buildSystemPrompt(canonicalTopics: readonly string[]): string {
  const topicList = canonicalTopics.join('; ');
  return [
    'Ты редактор школьного банка задач по математике (5–11 классы, AnyMath).',
    'Для каждой входной задачи выполни следующие шаги:',
    '1. Исправь опечатки OCR и переведи словесные формулы, [[tex: ...]] и \\(...\\) в чистый KaTeX $...$ или $$...$$.',
    '2. Слегка переформулируй условие оригинальным ясным русским языком, сохранив ВСЕ числа, переменные, математический смысл и ответ строго неизменными.',
    '3. Выбери строго одну каноническую тему из списка ниже (не придумывай новые).',
    '4. Назначь целую сложность difficulty от 1 до 5.',
    '5. Напиши короткую полезную подсказку hint на русском языке.',
    '6. Для задач типа open напиши краткие критерии проверки rubric (до 2 баллов).',
    'Строгие правила: НЕ используй эмодзи; НЕ используй восклицательный знак (!) вне формул $...$ (факториалы вроде $5!$ внутри формул допустимы).',
    `Список канонических тем: ${topicList}.`,
    'Верни ТОЛЬКО валидный JSON вида {"items":[{"candidate_id":"...","prompt":"...","topic":"...","difficulty":2,"hint":"...","rubric":"..."}]} без пояснений. Все обратные слеши LaTeX в JSON экранируй двойным слешем (\\\\frac, \\\\sqrt, \\\\cdot).',
  ].join('\n');
}

function buildBatchUserPrompt(batch: readonly StagedCandidate[]): string {
  const compact = batch.map((c) => ({
    candidate_id: c.candidate_id,
    grade: c.grade,
    subject: c.subject,
    topic_hint: c.topic_hint,
    difficulty_hint: c.difficulty_hint,
    type: c.inferred_type ?? 'open',
    prompt: combinePromptWithParent(c.parent_prompt, c.prompt),
    answer: c.normalized_answer ?? c.raw_answer,
    ...(c.options ? { options: c.options } : {}),
    ...(c.hint ? { hint: c.hint } : {}),
  }));
  return JSON.stringify({ tasks: compact });
}

interface LlmNormalizedEntry {
  candidate_id: string;
  prompt?: string;
  topic?: string;
  difficulty?: number;
  hint?: string;
  rubric?: string;
  options?: string[];
  answer?: string | number;
}

/**
 * Repairs unescaped LaTeX backslashes inside JSON strings (e.g. `\frac` -> `\\frac`)
 * while preserving valid JSON escapes (`\"`, `\\`, `\/`, `\n`, `\uXXXX`).
 */
function repairLatexBackslashesInJson(raw: string): string {
  let out = '';
  let inString = false;
  let i = 0;

  while (i < raw.length) {
    const ch = raw[i];
    if (!inString) {
      if (ch === '"') inString = true;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = false;
      out += ch;
      i += 1;
      continue;
    }

    if (ch !== '\\') {
      if (ch === '\n') out += '\\n';
      else if (ch === '\r') out += '\\r';
      else if (ch === '\t') out += '\\t';
      else if (ch === '\f') out += '\\f';
      else if (ch === '\b') out += '\\b';
      else out += ch;
      i += 1;
      continue;
    }

    const next = raw[i + 1];
    if (next === undefined) {
      out += '\\\\';
      i += 1;
      continue;
    }

    if (next === '"' || next === '\\' || next === '/') {
      out += `\\${next}`;
      i += 2;
      continue;
    }

    if (next === 'u' && /^[0-9a-fA-F]{4}/.test(raw.slice(i + 2, i + 6))) {
      out += raw.slice(i, i + 6);
      i += 6;
      continue;
    }

    // Detect LaTeX commands starting with f/t/b/r/n followed by letters (e.g. \frac, \times, \beta, \right, \neq)
    const rest = raw.slice(i + 1);
    if (
      /^(?:frac|forall|times|text|tfrac|tan|tg|theta|to|triangle|beta|binom|bmod|bar|right|rho|neq|ne|nu|nabla|notin|natural)\b/.test(
        rest,
      )
    ) {
      out += `\\\\${next}`;
      i += 2;
      continue;
    }

    if (next === 'n' || next === 'r' || next === 't' || next === 'b' || next === 'f') {
      out += `\\${next}`;
      i += 2;
      continue;
    }

    // Any other `\x` (like `\cdot`, `\sqrt`, `\pi`, `\left`, `\,`) is invalid JSON escape -> escape backslash
    out += `\\\\${next}`;
    i += 2;
  }

  return out;
}

function restoreControlEscapedLatex(value: string): string {
  return value
    .replace(/\f(rac|orall)\b/g, '\\f$1')
    .replace(/\t(imes|ext|frac|an|g|heta|o|riangle)\b/g, '\\t$1')
    .replace(/\x08(eta|inom|mod|ar)\b/g, '\\b$1')
    .replace(/\r(ight|ho)\b/g, '\\r$1')
    .replace(/\n(eq|abla|otin)\b/g, '\\n$1');
}

/**
 * Strictly parses an LLM JSON batch response, handling markdown fences and common LaTeX escaping slips.
 */
export function parseLlmBatchJson(raw: string): LlmNormalizedEntry[] {
  let cleaned = String(raw || '').replace(/^\uFEFF/, '').trim();
  const fenceMatch = /```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```/i.exec(cleaned);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  } else {
    const firstObj = cleaned.indexOf('{');
    const firstArr = cleaned.indexOf('[');
    const start =
      firstObj !== -1 && firstArr !== -1
        ? Math.min(firstObj, firstArr)
        : firstObj !== -1
          ? firstObj
          : firstArr;
    if (start > 0) {
      cleaned = cleaned.slice(start);
    }
    const lastObj = cleaned.lastIndexOf('}');
    const lastArr = cleaned.lastIndexOf(']');
    const end = Math.max(lastObj, lastArr);
    if (end !== -1 && end < cleaned.length - 1) {
      cleaned = cleaned.slice(0, end + 1);
    }
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const repaired = repairLatexBackslashesInJson(cleaned);
    parsed = JSON.parse(repaired);
  }

  const list = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed) && Array.isArray(parsed.items)
      ? parsed.items
      : isRecord(parsed) && Array.isArray(parsed.tasks)
        ? parsed.tasks
        : null;

  if (!list) {
    throw new Error('Ответ LLM не содержит массив items.');
  }

  const out: LlmNormalizedEntry[] = [];
  for (const entry of list) {
    if (!isRecord(entry)) continue;
    const candidateId = typeof entry.candidate_id === 'string' ? entry.candidate_id.trim() : '';
    if (!candidateId) continue;
    const fixStr = (v: unknown): string | undefined =>
      typeof v === 'string' ? restoreControlEscapedLatex(v) : undefined;
    out.push({
      candidate_id: candidateId,
      prompt: fixStr(entry.prompt),
      topic: fixStr(entry.topic),
      difficulty: typeof entry.difficulty === 'number' ? entry.difficulty : undefined,
      hint: fixStr(entry.hint),
      rubric: fixStr(entry.rubric),
      options: Array.isArray(entry.options)
        ? entry.options.filter((o): o is string => typeof o === 'string').map(restoreControlEscapedLatex)
        : undefined,
      answer:
        typeof entry.answer === 'string'
          ? restoreControlEscapedLatex(entry.answer)
          : typeof entry.answer === 'number'
            ? entry.answer
            : undefined,
    });
  }
  return out;
}

function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  const sec = Number(trimmed);
  if (Number.isFinite(sec) && sec >= 0) {
    return Math.min(60_000, Math.round(sec * 1000));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const diff = dateMs - Date.now();
    if (diff > 0) return Math.min(60_000, diff);
  }
  return null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface BatchCompletionResponse {
  entries: LlmNormalizedEntry[];
  promptTokens: number;
  completionTokens: number;
}

async function callLlmBatchWithRetry(
  config: ResolvedLlmConfig,
  systemPrompt: string,
  userPrompt: string,
  options: {
    fetchImpl: FetchLike;
    maxRetries: number;
    baseDelayMs: number;
    requestTimeoutMs: number;
    temperature: number;
  },
): Promise<BatchCompletionResponse> {
  let lastError: unknown;

  for (let attempt = 0; attempt <= options.maxRetries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.requestTimeoutMs);

    try {
      const res = await options.fetchImpl(`${config.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          'Content-Type': 'application/json',
          'X-Title': 'AnyMath Question Bank Normalizer',
        },
        body: JSON.stringify({
          model: config.model,
          temperature: options.temperature,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const body = await res.text().catch(() => '');
        const nonRetryableAuth = res.status === 401 || res.status === 403;
        const retryable = !nonRetryableAuth && (res.status === 429 || res.status >= 500 || res.status === 408);
        const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'));
        const err = Object.assign(
          new Error(`LLM HTTP ${res.status} (${config.provider}/${config.model}): ${body.slice(0, 240)}`),
          { retryable, retryAfterMs, fatalAuth: nonRetryableAuth },
        );
        throw err;
      }

      const json = (await res.json()) as {
        choices?: Array<{ message?: { content?: string | null } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
        error?: { message?: string };
      };

      if (json.error?.message) {
        throw Object.assign(new Error(`Ошибка API LLM: ${json.error.message}`), { retryable: true });
      }

      const content = json.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || !content.trim()) {
        throw Object.assign(new Error('LLM вернула пустой content.'), { retryable: true });
      }

      const entries = parseLlmBatchJson(content);
      return {
        entries,
        promptTokens: json.usage?.prompt_tokens ?? estimateTokens(systemPrompt + userPrompt),
        completionTokens: json.usage?.completion_tokens ?? estimateTokens(content),
      };
    } catch (err) {
      lastError = err;
      const meta = err as { retryable?: boolean; retryAfterMs?: number | null; fatalAuth?: boolean };
      if (meta.fatalAuth) throw err;
      const canRetry = meta.retryable !== false && attempt < options.maxRetries;
      if (canRetry) {
        const delay = meta.retryAfterMs ?? options.baseDelayMs * Math.pow(2, attempt);
        await sleep(delay);
        continue;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Не удалось выполнить запрос к LLM.');
}

function loadCheckpointRecords(checkpointPath: string): Map<string, EnrichedBankRecord> {
  const map = new Map<string, EnrichedBankRecord>();
  if (!existsSync(checkpointPath)) return map;
  const raw = readFileSync(checkpointPath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isEnrichedBankRecord(parsed)) {
        const key = parsed.meta.candidate_id || parsed.item.id;
        if (key) map.set(key, parsed);
      }
    } catch {
      // Ignore partial trailing line from an interrupted run
    }
  }
  return map;
}

function appendCheckpointRecords(checkpointPath: string, records: readonly EnrichedBankRecord[]): void {
  if (records.length === 0) return;
  mkdirSync(path.dirname(path.resolve(checkpointPath)), { recursive: true });
  const lines = records.map((r) => JSON.stringify(r)).join('\n') + '\n';
  appendFileSync(checkpointPath, lines, 'utf8');
}

function normalizeTextbookAttribution(candidate: StagedCandidate): {
  textbookId: string | null;
  sectionRef: string | null;
  exerciseNumber: string | null;
} {
  let textbookId: string | null = null;
  const rawTb = typeof candidate.textbook_id === 'string' ? candidate.textbook_id.trim().toLowerCase() : '';
  if (rawTb && /^[a-z0-9][a-z0-9_-]{0,79}$/.test(rawTb)) {
    textbookId = rawTb;
  } else if (candidate.source === 'textbook_ocr' && typeof candidate.source_id === 'string') {
    const derived = candidate.source_id
      .trim()
      .toLowerCase()
      .replace(/-gpu-ocr$/, '');
    if (derived && /^[a-z0-9][a-z0-9_-]{0,79}$/.test(derived)) {
      textbookId = derived;
    }
  }

  let sectionRef: string | null = null;
  const rawSection =
    typeof candidate.section_ref === 'string' && candidate.section_ref.trim()
      ? candidate.section_ref
      : textbookId && typeof candidate.topic_hint === 'string' && candidate.topic_hint.trim()
        ? candidate.topic_hint
        : '';
  if (rawSection) {
    const cleanSection = rawSection
      .replace(EMOJI_RE, '')
      .replace(/!/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 200)
      .trim();
    if (cleanSection) sectionRef = cleanSection;
  }

  let exerciseNumber: string | null = null;
  if (textbookId && typeof candidate.exercise_number === 'string' && candidate.exercise_number.trim()) {
    const baseEx = candidate.exercise_number
      .replace(EMOJI_RE, '')
      .replace(/!/g, '')
      .replace(/^№\s*/u, '')
      .replace(/\*+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    const sub =
      typeof candidate.sub_label === 'string' && candidate.sub_label.trim()
        ? candidate.sub_label.replace(EMOJI_RE, '').replace(/!/g, '').trim()
        : '';
    const formatted = baseEx ? (sub ? `${baseEx} ${sub})` : baseEx).slice(0, 60).trim() : '';
    if (formatted) exerciseNumber = formatted;
  }

  return { textbookId, sectionRef, exerciseNumber };
}

function buildEnrichedRecord(
  candidate: StagedCandidate,
  item: BankOutputItem,
  rephrased: boolean,
): EnrichedBankRecord {
  const attr = normalizeTextbookAttribution(candidate);
  return {
    item,
    meta: {
      candidate_id: candidate.candidate_id,
      source: candidate.source,
      source_id: candidate.source_id,
      source_ref: candidate.source_ref,
      ...(attr.textbookId ? { textbook_id: attr.textbookId } : {}),
      ...(attr.sectionRef ? { section_ref: attr.sectionRef } : {}),
      ...(attr.exerciseNumber ? { exercise_number: attr.exerciseNumber } : {}),
      url: candidate.url,
      grade: candidate.grade,
      grades: Array.isArray(candidate.grades) ? candidate.grades : candidate.grade !== null ? [candidate.grade] : [],
      subject: candidate.subject || '',
      exam: candidate.exam,
      solution: candidate.solution,
      sympy_status: candidate.sympy_status,
      fingerprint: candidate.fingerprint || computePromptFingerprint(item.question.prompt),
      rephrased,
    },
  };
}

function buildBankOutputItem(
  candidate: StagedCandidate,
  id: string,
  topic: string,
  difficulty: number,
  question: LeafQuestion,
): BankOutputItem {
  const grade = normalizeBankGrade(candidate.grade, candidate.grades);
  const subject = sanitizeSubject(candidate.subject);
  const tags = deriveExamTags(candidate.exam);
  const source = String(candidate.source || '').trim().slice(0, 60);
  const fingerprint = (candidate.fingerprint || computePromptFingerprint(question.prompt)).trim().slice(0, 80);
  const verified = candidate.sympy_status === 'verified';
  const attr = normalizeTextbookAttribution(candidate);

  return {
    id,
    topic,
    difficulty,
    ...(grade !== null ? { grade } : {}),
    ...(subject ? { subject } : {}),
    ...(tags.length > 0 ? { tags } : {}),
    ...(source ? { source } : {}),
    ...(fingerprint ? { fingerprint } : {}),
    verified,
    ...(attr.textbookId ? { textbookId: attr.textbookId } : {}),
    ...(attr.sectionRef ? { sectionRef: attr.sectionRef } : {}),
    ...(attr.exerciseNumber ? { exerciseNumber: attr.exerciseNumber } : {}),
    question,
  };
}

function buildDeterministicRecord(
  candidate: StagedCandidate,
  topicOpts: LoadTopicCatalogOptions,
): EnrichedBankRecord | null {
  const topic = mapToCanonicalTopic(
    {
      grade: candidate.grade,
      grades: candidate.grades,
      subject: candidate.subject,
      exam: candidate.exam,
      source: candidate.source,
      source_ref: candidate.source_ref,
      topic_hint: candidate.topic_hint,
      prompt: candidate.prompt,
    },
    topicOpts,
  );
  const id = buildDeterministicBankId(candidate);
  const question = buildQuestionFromCandidate(candidate, id, topic);
  if (!question) return null;

  const item = buildBankOutputItem(
    candidate,
    id,
    topic,
    calibrateDifficulty(candidate, topic),
    question,
  );
  return buildEnrichedRecord(candidate, item, false);
}

/**
 * Normalizes staged candidates into `EnrichedBankRecord[]` in either:
 * - `--deterministic-only` mode (zero API calls, fast verified build), or
 * - OpenAI-compatible batched LLM mode (presets: polza, routerai, deepseek, zai, openrouter, local)
 *   with strict JSON parsing, exponential-backoff retries, `--resume` JSONL checkpoints,
 *   concurrency pool, and `--dry-run` token/cost estimation.
 */
export async function normalizeCandidates(
  candidates: readonly StagedCandidate[],
  options: NormalizeCandidatesOptions = {},
): Promise<NormalizeCandidatesResult> {
  const mode: 'deterministic' | 'llm' = options.deterministicOnly ? 'deterministic' : 'llm';
  const includeNeedsCleanup = Boolean(options.includeNeedsCleanup);
  const topicOpts: LoadTopicCatalogOptions = {
    curriculumPath: options.curriculumPath,
    starterBankPath: options.starterBankPath,
  };

  const figuresMap = resolveFiguresMap(options);
  const cleanupOverridesMap = resolveCleanupOverridesMap(options);
  const filtered: FilteredCandidateRecord[] = [];
  const eligible: StagedCandidate[] = [];

  for (const cand of candidates) {
    const overrideEntry =
      cand && typeof cand.candidate_id === 'string'
        ? cleanupOverridesMap.get(cand.candidate_id)
        : undefined;
    const overriddenCand = cand ? applyCleanupOverride(cand, overrideEntry) : cand;
    const figureEntry =
      overriddenCand && typeof overriddenCand.candidate_id === 'string'
        ? figuresMap.get(overriddenCand.candidate_id)
        : undefined;
    const { candidate: effectiveCand, rescuedFigure } = overriddenCand
      ? applyConvertedFigure(overriddenCand, figureEntry)
      : { candidate: overriddenCand, rescuedFigure: false };
    const reason = filterCandidate(effectiveCand, mode, includeNeedsCleanup, rescuedFigure);
    if (reason) {
      filtered.push({
        candidate_id: cand?.candidate_id || 'unknown',
        reason,
      });
    } else {
      eligible.push(effectiveCand);
    }
  }

  const limited =
    typeof options.limit === 'number' && options.limit > 0
      ? eligible.slice(0, options.limit)
      : eligible;

  if (mode === 'deterministic') {
    const records: EnrichedBankRecord[] = [];
    for (const cand of limited) {
      const rec = buildDeterministicRecord(cand, topicOpts);
      if (rec) {
        records.push(rec);
      } else {
        filtered.push({ candidate_id: cand.candidate_id, reason: 'unbuildable_question' });
      }
    }
    return {
      mode: 'deterministic',
      records,
      filtered,
      errors: [],
      resumedCount: 0,
      processedCount: records.length,
      promptTokens: 0,
      completionTokens: 0,
    };
  }

  // LLM mode
  const config = resolveLlmConfig(options);
  const canonicalTopics = listCanonicalTopics(topicOpts);
  const canonicalTopicByLower = new Map(canonicalTopics.map((t) => [t.toLowerCase(), t]));
  const systemPrompt = buildSystemPrompt(canonicalTopics);
  const batchSize = Math.max(1, Math.min(32, Math.trunc(options.batchSize ?? 8)));
  const concurrency = Math.max(1, Math.min(16, Math.trunc(options.concurrency ?? 2)));

  const checkpointPath = options.checkpointPath?.trim() || undefined;
  const checkpointMap =
    options.resume && checkpointPath ? loadCheckpointRecords(checkpointPath) : new Map<string, EnrichedBankRecord>();

  const resumedRecords: EnrichedBankRecord[] = [];
  const pending: StagedCandidate[] = [];
  for (const cand of limited) {
    const existing = checkpointMap.get(cand.candidate_id);
    if (existing) {
      resumedRecords.push(existing);
    } else {
      pending.push(cand);
    }
  }

  const batches: StagedCandidate[][] = [];
  for (let i = 0; i < pending.length; i += batchSize) {
    batches.push(pending.slice(i, i + batchSize));
  }

  // Dry-run estimate (zero API calls)
  if (options.dryRun) {
    const sysTokens = estimateTokens(systemPrompt);
    let estPromptTokens = 0;
    for (const batch of batches) {
      estPromptTokens += sysTokens + estimateTokens(buildBatchUserPrompt(batch));
    }
    const estCompletionTokens = pending.length * 220;
    const estUsd =
      (estPromptTokens / 1_000_000) * config.inputUsdPer1M +
      (estCompletionTokens / 1_000_000) * config.outputUsdPer1M;
    const estRub = estUsd * USD_TO_RUB_RATE;

    return {
      mode: 'llm',
      records: resumedRecords,
      filtered,
      errors: [],
      resumedCount: resumedRecords.length,
      processedCount: 0,
      promptTokens: 0,
      completionTokens: 0,
      dryRunEstimate: {
        provider: config.provider,
        baseUrl: config.baseUrl,
        model: config.model,
        candidateCount: limited.length,
        alreadyCheckpointed: resumedRecords.length,
        pendingCount: pending.length,
        batchCount: batches.length,
        batchSize,
        estimatedPromptTokens: estPromptTokens,
        estimatedCompletionTokens: estCompletionTokens,
        estimatedUsd: Number(estUsd.toFixed(6)),
        estimatedRub: Number(estRub.toFixed(2)),
      },
    };
  }

  if (config.requiresApiKey && !config.apiKey) {
    throw new Error(
      `Не задан API-ключ для провайдера «${config.provider}». Укажите ${LLM_PROVIDER_PRESETS[config.provider].apiKeyEnvVars.join(' или ')} в .env или передайте --api-key (либо запустите с --deterministic-only).`,
    );
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const maxRetries = options.maxRetries ?? 3;
  const baseDelayMs = options.baseDelayMs ?? 800;
  const requestTimeoutMs = options.requestTimeoutMs ?? 120_000;
  const temperature = options.temperature ?? 0.2;

  const batchOutputs: EnrichedBankRecord[][] = Array.from({ length: batches.length }, () => []);
  const errors: string[] = [];
  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;
  let nextBatchIdx = 0;

  const worker = async (): Promise<void> => {
    while (true) {
      const batchIndex = nextBatchIdx;
      nextBatchIdx += 1;
      if (batchIndex >= batches.length) return;

      const batch = batches[batchIndex];
      const userPrompt = buildBatchUserPrompt(batch);

      try {
        const resp = await callLlmBatchWithRetry(config, systemPrompt, userPrompt, {
          fetchImpl,
          maxRetries,
          baseDelayMs,
          requestTimeoutMs,
          temperature,
        });

        totalPromptTokens += resp.promptTokens;
        totalCompletionTokens += resp.completionTokens;

        const byId = new Map(resp.entries.map((e) => [e.candidate_id, e]));
        const produced: EnrichedBankRecord[] = [];

        for (const cand of batch) {
          const llmEntry = byId.get(cand.candidate_id);
          if (!llmEntry) {
            errors.push(`Батч ${batchIndex + 1}: LLM не вернула запись для ${cand.candidate_id}.`);
            continue;
          }

          const rawTopic = sanitizeTopicLabel(llmEntry.topic || '');
          const matchedCanonical = rawTopic ? canonicalTopicByLower.get(rawTopic.toLowerCase()) : undefined;
          const topic =
            matchedCanonical ||
            mapToCanonicalTopic(
              {
                grade: cand.grade,
                grades: cand.grades,
                subject: cand.subject,
                exam: cand.exam,
                source: cand.source,
                source_ref: cand.source_ref,
                topic_hint: rawTopic || cand.topic_hint,
                prompt: llmEntry.prompt || cand.prompt,
              },
              topicOpts,
            );

          const id = buildDeterministicBankId(cand);
          const question = buildQuestionFromCandidate(cand, id, topic, {
            prompt: llmEntry.prompt,
            hint: llmEntry.hint,
            rubric: llmEntry.rubric,
            options: llmEntry.options,
            answer: llmEntry.answer,
          });
          if (!question) {
            errors.push(`Батч ${batchIndex + 1}: не удалось собрать задание ${cand.candidate_id}.`);
            continue;
          }

          const item = buildBankOutputItem(
            cand,
            id,
            topic,
            clampDifficulty(llmEntry.difficulty ?? cand.difficulty_hint, 2),
            question,
          );
          produced.push(buildEnrichedRecord(cand, item, true));
        }

        batchOutputs[batchIndex] = produced;
        if (checkpointPath && produced.length > 0) {
          appendCheckpointRecords(checkpointPath, produced);
        }
        options.onBatchComplete?.({
          batchIndex,
          totalBatches: batches.length,
          produced: produced.length,
          promptTokens: resp.promptTokens,
          completionTokens: resp.completionTokens,
        });
      } catch (err) {
        if ((err as { fatalAuth?: boolean })?.fatalAuth) {
          throw err;
        }
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(`Батч ${batchIndex + 1}: ${msg}`);
      }
    }
  };

  const workerCount = Math.min(concurrency, Math.max(1, batches.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const newlyProduced = batchOutputs.flat();
  const records = [...resumedRecords, ...newlyProduced];

  return {
    mode: 'llm',
    records,
    filtered,
    errors,
    resumedCount: resumedRecords.length,
    processedCount: newlyProduced.length,
    promptTokens: totalPromptTokens,
    completionTokens: totalCompletionTokens,
  };
}
