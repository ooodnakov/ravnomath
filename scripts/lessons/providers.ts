import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const DEFAULT_OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
export const DEFAULT_LOCAL_BASE_URL = 'http://127.0.0.1:8080/v1';
export const DEFAULT_MAX_TOKENS = 10_240;

/**
 * Verified zero-cost (`prompt === "0"` and `completion === "0"`) OpenRouter models
 * ordered by Russian mathematical reasoning & exposition quality.
 */
export const DEFAULT_FREE_MODELS = [
  'nvidia/nemotron-3-ultra-550b-a55b:free',
  'nvidia/nemotron-3.5-super-vl:free',
  'google/gemma-4-31b-it:free',
  'nvidia/nemotron-3.5-lightning:free',
  'google/gemma-4-26b-a4b-it:free',
] as const;

export interface OpenRouterModelPricing {
  prompt?: string | number | null;
  completion?: string | number | null;
  request?: string | number | null;
  image?: string | number | null;
  web_search?: string | number | null;
  internal_reasoning?: string | number | null;
  audio?: string | number | null;
  input_cache_read?: string | number | null;
  input_cache_write?: string | number | null;
  [key: string]: unknown;
}

export interface OpenRouterModelArchitecture {
  modality?: string;
  input_modalities?: string[];
  output_modalities?: string[];
}

export interface OpenRouterModelInfo {
  id: string;
  name?: string;
  context_length?: number;
  top_provider?: {
    max_completion_tokens?: number | null;
  };
  pricing?: OpenRouterModelPricing;
  architecture?: OpenRouterModelArchitecture;
}

export interface FreeModelVerificationResult {
  ok: boolean;
  reason?: string;
  model?: OpenRouterModelInfo;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface CompletionRequest {
  messages: ChatMessage[];
  model?: string;
  fallbackModels?: readonly string[];
  temperature?: number;
  maxTokens?: number;
}

export interface CompletionResult {
  content: string;
  model: string;
  provider: 'openrouter' | 'local';
  finishReason: string | null;
  promptTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  cost: number;
  latencyMs: number;
}

export interface OpenRouterKeyQuota {
  isFreeTier: boolean;
  freeDailyUsed: number | null;
  freeDailyLimit: number | null;
  freeDailyRemaining: number | null;
}

export interface LlmProvider {
  readonly name: 'openrouter' | 'local';
  complete(request: CompletionRequest): Promise<CompletionResult>;
}

export class PaidModelBlockedError extends Error {
  readonly modelId: string;

  constructor(modelId: string, reason: string) {
    super(
      `Заблокирован платный или неподтверждённый бесплатный запрос для модели «${modelId}»: ${reason}. Передайте --allow-paid, только если вы осознанно разрешаете платные запросы.`,
    );
    this.name = 'PaidModelBlockedError';
    this.modelId = modelId;
  }
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

const MODEL_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

function isExplicitZeroPrice(value: unknown): boolean {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value === 0;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return false;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed === 0 && !trimmed.startsWith('-');
  }
  return false;
}

function isOptionalZeroPrice(value: unknown): boolean {
  if (value === undefined || value === null || value === '') return true;
  return isExplicitZeroPrice(value);
}

/**
 * Strictly verifies that an OpenRouter model is genuinely zero-cost text generation:
 * 1) `:free` suffix (or `openrouter/free` router),
 * 2) present in OpenRouter `/api/v1/models` catalog,
 * 3) `pricing.prompt === "0"` AND `pricing.completion === "0"` AND no nonzero/dynamic (`-1`) auxiliary pricing,
 * 4) text output modality (never audio-billed models like Lyria).
 */
export function verifyOpenRouterModelIsFree(
  modelId: string,
  catalog: ReadonlyMap<string, OpenRouterModelInfo>,
): FreeModelVerificationResult {
  const id = String(modelId || '').trim();
  if (!id) {
    return { ok: false, reason: 'пустой идентификатор модели' };
  }

  if (!id.endsWith(':free') && id !== 'openrouter/free') {
    return {
      ok: false,
      reason: 'отсутствует суффикс :free (модель может тарифицироваться)',
    };
  }

  const info = catalog.get(id);
  if (!info) {
    return {
      ok: false,
      reason: 'модель не найдена в актуальном каталоге /api/v1/models',
    };
  }

  const pricing = info.pricing;
  if (!pricing || typeof pricing !== 'object') {
    return { ok: false, reason: 'отсутствует блок pricing в каталоге OpenRouter' };
  }

  if (!isExplicitZeroPrice(pricing.prompt) || !isExplicitZeroPrice(pricing.completion)) {
    return {
      ok: false,
      reason: `ненулевая цена токенов (prompt=${String(pricing.prompt)}, completion=${String(pricing.completion)})`,
    };
  }

  for (const [key, val] of Object.entries(pricing)) {
    if (key === 'prompt' || key === 'completion') continue;
    if (!isOptionalZeroPrice(val)) {
      return {
        ok: false,
        reason: `ненулевая или динамическая дополнительная цена pricing.${key}=${String(val)}`,
      };
    }
  }

  const outputModalities = info.architecture?.output_modalities;
  if (Array.isArray(outputModalities) && outputModalities.length > 0) {
    if (!outputModalities.includes('text')) {
      return {
        ok: false,
        reason: `модель не поддерживает текстовый вывод (output_modalities=${outputModalities.join(',')})`,
      };
    }
    if (outputModalities.includes('audio')) {
      return {
        ok: false,
        reason: 'модель включает платный аудио-вывод (audio)',
      };
    }
  }

  return { ok: true, model: info };
}

function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(60_000, Math.round(seconds * 1000));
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

export interface OpenRouterProviderOptions {
  apiKey: string;
  baseUrl?: string;
  defaultModel?: string;
  fallbackModels?: readonly string[];
  allowPaid?: boolean;
  cachePath?: string | null;
  fetchImpl?: FetchLike;
  maxRetries?: number;
  baseDelayMs?: number;
  appTitle?: string;
  requestTimeoutMs?: number;
}

interface DiskModelCache {
  fetchedAt: number;
  models: OpenRouterModelInfo[];
}

export class OpenRouterProvider implements LlmProvider {
  readonly name = 'openrouter' as const;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly defaultModel?: string;
  private readonly fallbackModels: readonly string[];
  private readonly allowPaid: boolean;
  private readonly cachePath: string | null;
  private readonly fetchImpl: FetchLike;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;
  private readonly appTitle: string;
  private readonly requestTimeoutMs: number;
  private catalogCache: Map<string, OpenRouterModelInfo> | null = null;

  constructor(options: OpenRouterProviderOptions) {
    if (!options.apiKey || !options.apiKey.trim()) {
      throw new Error('OPENROUTER_API_KEY не задан.');
    }
    this.apiKey = options.apiKey.trim();
    this.baseUrl = (options.baseUrl || DEFAULT_OPENROUTER_BASE_URL).replace(/\/+$/, '');
    this.defaultModel = options.defaultModel?.trim() || undefined;
    this.fallbackModels = options.fallbackModels ?? DEFAULT_FREE_MODELS;
    this.allowPaid = Boolean(options.allowPaid);
    this.cachePath = options.cachePath === undefined ? path.resolve('.dev', 'openrouter-models-cache.json') : options.cachePath;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.maxRetries = options.maxRetries ?? 3;
    this.baseDelayMs = options.baseDelayMs ?? 1200;
    this.appTitle = options.appTitle ?? 'AnyMath Lesson Pipeline';
    this.requestTimeoutMs = options.requestTimeoutMs ?? 180_000;
  }

  async loadModelCatalog(forceRefresh = false): Promise<Map<string, OpenRouterModelInfo>> {
    if (!forceRefresh && this.catalogCache) {
      return this.catalogCache;
    }

    if (!forceRefresh && this.cachePath && existsSync(this.cachePath)) {
      try {
        const raw = JSON.parse(readFileSync(this.cachePath, 'utf8')) as DiskModelCache;
        if (
          raw &&
          typeof raw.fetchedAt === 'number' &&
          Date.now() - raw.fetchedAt < MODEL_CACHE_TTL_MS &&
          Array.isArray(raw.models) &&
          raw.models.length > 0
        ) {
          this.catalogCache = new Map(raw.models.map((m) => [m.id, m]));
          return this.catalogCache;
        }
      } catch {
        // Ignore stale or corrupted cache and re-fetch
      }
    }

    const res = await this.fetchImpl(`${this.baseUrl}/models`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'X-Title': this.appTitle,
      },
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Не удалось загрузить каталог моделей OpenRouter (HTTP ${res.status}): ${body.slice(0, 240)}`);
    }

    const payload = (await res.json()) as { data?: OpenRouterModelInfo[] };
    const list = Array.isArray(payload.data) ? payload.data : [];
    if (list.length === 0) {
      throw new Error('Каталог моделей OpenRouter (/api/v1/models) вернул пустой список.');
    }

    this.catalogCache = new Map(list.map((m) => [m.id, m]));

    if (this.cachePath) {
      try {
        mkdirSync(path.dirname(this.cachePath), { recursive: true });
        const cacheData: DiskModelCache = { fetchedAt: Date.now(), models: list };
        writeFileSync(this.cachePath, JSON.stringify(cacheData), 'utf8');
      } catch {
        // Non-fatal if cache directory is read-only
      }
    }

    return this.catalogCache;
  }

  async checkKeyQuota(): Promise<OpenRouterKeyQuota | null> {
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/key`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'X-Title': this.appTitle,
        },
      });
      if (!res.ok) return null;
      const json = (await res.json()) as {
        data?: {
          is_free_tier?: boolean;
          free_model_daily_requests?: {
            used?: number;
            limit?: number;
            remaining?: number;
          };
        };
      };
      const data = json.data;
      if (!data) return null;
      return {
        isFreeTier: Boolean(data.is_free_tier),
        freeDailyUsed: typeof data.free_model_daily_requests?.used === 'number' ? data.free_model_daily_requests.used : null,
        freeDailyLimit: typeof data.free_model_daily_requests?.limit === 'number' ? data.free_model_daily_requests.limit : null,
        freeDailyRemaining:
          typeof data.free_model_daily_requests?.remaining === 'number'
            ? data.free_model_daily_requests.remaining
            : null,
      };
    } catch {
      return null;
    }
  }

  async resolveCandidateModels(explicitModel?: string, extraFallbacks?: readonly string[]): Promise<string[]> {
    const requested = explicitModel?.trim() || this.defaultModel;
    const rawCandidates: string[] = [];

    if (requested) {
      rawCandidates.push(requested);
    }
    const fallbacks = extraFallbacks ?? this.fallbackModels;
    for (const m of fallbacks) {
      const trimmed = m.trim();
      if (trimmed && !rawCandidates.includes(trimmed)) {
        rawCandidates.push(trimmed);
      }
    }

    if (this.allowPaid) {
      return rawCandidates;
    }

    const catalog = await this.loadModelCatalog();

    // If caller explicitly named a model, strictly block if that model is NOT verified free
    if (requested) {
      const check = verifyOpenRouterModelIsFree(requested, catalog);
      if (!check.ok) {
        throw new PaidModelBlockedError(requested, check.reason ?? 'модель не прошла проверку нулевой цены');
      }
    }

    const verified: string[] = [];
    const reasons: string[] = [];
    for (const candidate of rawCandidates) {
      const check = verifyOpenRouterModelIsFree(candidate, catalog);
      if (check.ok) {
        verified.push(candidate);
      } else {
        reasons.push(`${candidate}: ${check.reason}`);
      }
    }

    if (verified.length === 0) {
      throw new PaidModelBlockedError(
        rawCandidates[0] || '(нет моделей)',
        `ни одна модель-кандидат не прошла проверку бесплатности (${reasons.join('; ')})`,
      );
    }

    return verified;
  }

  private async requestOnce(
    model: string,
    messages: ChatMessage[],
    temperature: number,
    maxTokens: number,
  ): Promise<CompletionResult> {
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);

    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
          'X-Title': this.appTitle,
        },
        body: JSON.stringify({
          model,
          messages,
          temperature,
          max_tokens: maxTokens,
          usage: { include: true },
        }),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      if (res.status === 404 && /data policy|privacy/i.test(text)) {
        throw Object.assign(
          new Error(
            `OpenRouter отклонил бесплатную модель ${model} из-за настроек приватности (HTTP 404). Включите бесплатные модели на https://openrouter.ai/settings/privacy`,
          ),
          { status: 404, retryable: false, nonFallbackable: true },
        );
      }
      const retryable = res.status === 429 || res.status >= 500 || res.status === 408;
      const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'));
      throw Object.assign(
        new Error(`OpenRouter HTTP ${res.status} (${model}): ${text.slice(0, 260)}`),
        { status: res.status, retryable, retryAfterMs },
      );
    }

    const json = (await res.json()) as {
      model?: string;
      choices?: Array<{
        finish_reason?: string | null;
        message?: {
          content?: string | null;
          reasoning?: string | null;
        };
      }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        cost?: number;
        completion_tokens_details?: {
          reasoning_tokens?: number;
        };
      };
      error?: { message?: string; code?: number };
    };

    if (json.error?.message) {
      throw Object.assign(new Error(`OpenRouter ошибка ответа (${model}): ${json.error.message}`), {
        retryable: true,
      });
    }

    const reportedCost = typeof json.usage?.cost === 'number' ? json.usage.cost : 0;
    if (!this.allowPaid && reportedCost > 0) {
      throw new PaidModelBlockedError(
        model,
        `ответ OpenRouter вернул ненулевую стоимость usage.cost=${reportedCost}; генерация остановлена`,
      );
    }

    const choice = json.choices?.[0];
    const content = typeof choice?.message?.content === 'string' ? choice.message.content.trim() : '';
    const finishReason = choice?.finish_reason ?? null;
    if (!content) {
      throw Object.assign(
        new Error(
          `Модель ${model} вернула пустой content (finish_reason=${String(finishReason)}). Возможно, не хватило max_tokens на reasoning.`,
        ),
        { retryable: true },
      );
    }

    return {
      content,
      model: json.model || model,
      provider: 'openrouter',
      finishReason,
      promptTokens: json.usage?.prompt_tokens ?? 0,
      completionTokens: json.usage?.completion_tokens ?? 0,
      reasoningTokens: json.usage?.completion_tokens_details?.reasoning_tokens ?? 0,
      cost: reportedCost,
      latencyMs: Date.now() - started,
    };
  }

  async complete(request: CompletionRequest): Promise<CompletionResult> {
    const candidates = await this.resolveCandidateModels(request.model, request.fallbackModels);
    const temperature = request.temperature ?? 0.3;
    const maxTokens = request.maxTokens ?? DEFAULT_MAX_TOKENS;

    const errors: string[] = [];

    for (const model of candidates) {
      let attempt = 0;
      while (attempt <= this.maxRetries) {
        try {
          return await this.requestOnce(model, request.messages, temperature, maxTokens);
        } catch (err) {
          if (err instanceof PaidModelBlockedError) {
            throw err;
          }
          const meta = err as { retryable?: boolean; retryAfterMs?: number | null; nonFallbackable?: boolean };
          if (meta.nonFallbackable) {
            throw err;
          }
          const msg = err instanceof Error ? err.message : String(err);
          if (meta.retryable && attempt < this.maxRetries) {
            const backoff = meta.retryAfterMs ?? this.baseDelayMs * Math.pow(2, attempt);
            const jitter = Math.round(backoff * 0.15 * Math.random());
            await sleep(backoff + jitter);
            attempt += 1;
            continue;
          }
          errors.push(`${model}: ${msg}`);
          break;
        }
      }
    }

    throw new Error(`Все модели OpenRouter не смогли сгенерировать ответ:\n${errors.join('\n')}`);
  }
}

export interface LocalProviderOptions {
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  fetchImpl?: FetchLike;
  maxRetries?: number;
  baseDelayMs?: number;
  requestTimeoutMs?: number;
}

export class LocalOpenAiProvider implements LlmProvider {
  readonly name = 'local' as const;
  private readonly baseUrl: string;
  private readonly defaultModel: string;
  private readonly apiKey: string;
  private readonly fetchImpl: FetchLike;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;
  private readonly requestTimeoutMs: number;

  constructor(options: LocalProviderOptions = {}) {
    this.baseUrl = (options.baseUrl || DEFAULT_LOCAL_BASE_URL).replace(/\/+$/, '');
    this.defaultModel = options.model?.trim() || 'local-model';
    this.apiKey = options.apiKey?.trim() || 'local-no-key';
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.maxRetries = options.maxRetries ?? 2;
    this.baseDelayMs = options.baseDelayMs ?? 1000;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 300_000;
  }

  async complete(request: CompletionRequest): Promise<CompletionResult> {
    const model = request.model?.trim() || this.defaultModel;
    const temperature = request.temperature ?? 0.3;
    const maxTokens = request.maxTokens ?? DEFAULT_MAX_TOKENS;

    let lastError: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      const started = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);
      try {
        const res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model,
            messages: request.messages,
            temperature,
            max_tokens: maxTokens,
          }),
          signal: controller.signal,
        });

        if (!res.ok) {
          const text = await res.text().catch(() => '');
          const retryable = res.status === 429 || res.status >= 500;
          const err = new Error(`Local LLM HTTP ${res.status} (${this.baseUrl}): ${text.slice(0, 240)}`);
          if (retryable && attempt < this.maxRetries) {
            await sleep(this.baseDelayMs * Math.pow(2, attempt));
            lastError = err;
            continue;
          }
          throw err;
        }

        const json = (await res.json()) as {
          model?: string;
          choices?: Array<{
            finish_reason?: string | null;
            message?: { content?: string | null };
          }>;
          usage?: {
            prompt_tokens?: number;
            completion_tokens?: number;
          };
        };

        const content = typeof json.choices?.[0]?.message?.content === 'string'
          ? json.choices[0].message.content.trim()
          : '';
        if (!content) {
          throw new Error(`Локальная модель ${model} вернула пустой ответ.`);
        }

        return {
          content,
          model: json.model || model,
          provider: 'local',
          finishReason: json.choices?.[0]?.finish_reason ?? null,
          promptTokens: json.usage?.prompt_tokens ?? 0,
          completionTokens: json.usage?.completion_tokens ?? 0,
          reasoningTokens: 0,
          cost: 0,
          latencyMs: Date.now() - started,
        };
      } catch (err) {
        lastError = err;
        if (attempt < this.maxRetries) {
          await sleep(this.baseDelayMs * Math.pow(2, attempt));
          continue;
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    }

    throw lastError instanceof Error ? lastError : new Error('Ошибка запроса к локальной LLM.');
  }
}

export interface CreateProviderOptions {
  provider?: 'auto' | 'openrouter' | 'local';
  openrouterApiKey?: string;
  openrouterBaseUrl?: string;
  localBaseUrl?: string;
  localApiKey?: string;
  model?: string;
  allowPaid?: boolean;
  cachePath?: string | null;
  fetchImpl?: FetchLike;
}

export function createLlmProvider(options: CreateProviderOptions): LlmProvider {
  const mode = options.provider ?? 'auto';
  const hasOpenRouter = Boolean(options.openrouterApiKey?.trim());

  if (mode === 'openrouter' || (mode === 'auto' && hasOpenRouter)) {
    return new OpenRouterProvider({
      apiKey: options.openrouterApiKey || '',
      baseUrl: options.openrouterBaseUrl,
      defaultModel: options.model,
      allowPaid: options.allowPaid,
      cachePath: options.cachePath,
      fetchImpl: options.fetchImpl,
    });
  }

  return new LocalOpenAiProvider({
    baseUrl: options.localBaseUrl,
    model: options.model,
    apiKey: options.localApiKey,
    fetchImpl: options.fetchImpl,
  });
}
