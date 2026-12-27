import type { AnalyzeResponse, CompareResponse } from '../lib/analyze';
import type { EnhanceResponse, OptimizePromptResponse } from '../lib/enhance';
import type { ChatCompletionRequest, ChatCompletionResponse } from '../lib/chatProxy';
import type { I18nBatchResult } from '../lib/i18nBatch';
import type { CulturalPattern } from '../lib/patterns';

export interface LitClientOptions {
  baseUrl?: string;
  apiKey?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class LitApiError extends Error {
  public readonly status: number;
  public readonly body: unknown;

  constructor(status: number, message: string, body?: unknown) {
    super(message);
    this.name = 'LitApiError';
    this.status = status;
    this.body = body;
  }
}

export interface HealthResponse {
  status: string;
  uptime: number;
  timestamp: string;
  llm_mode: 'live' | 'mock';
  gemini_model: string;
  upstream_configured: boolean;
  router?: Record<string, unknown>;
}

export interface PatternsCatalogResponse {
  total: number;
  languages: string[];
  patterns: CulturalPattern[];
}

/**
 * Zero-dependency TypeScript/JavaScript SDK for LostInTranslation API.
 * Works in Node.js 18+ and modern browsers using the standard Fetch API.
 */
export class LostInTranslationClient {
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: LitClientOptions = {}) {
    this.baseUrl = (options.baseUrl || 'http://localhost:3000').replace(/\/+$/, '');
    this.apiKey = options.apiKey;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.fetchImpl = options.fetchImpl || globalThis.fetch.bind(globalThis);
  }

  private async request<T>(method: 'GET' | 'POST', endpoint: string, body?: unknown): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (this.apiKey) {
      headers['x-api-key'] = this.apiKey;
    }

    try {
      const response = await this.fetchImpl(`${this.baseUrl}${endpoint}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });

      const text = await response.text();
      let parsed: any = null;
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = text;
        }
      }

      if (!response.ok) {
        const errMsg =
          (parsed && typeof parsed === 'object' && (parsed.error?.message || parsed.error || parsed.message)) ||
          `HTTP ${response.status}`;
        throw new LitApiError(response.status, String(errMsg), parsed);
      }

      return parsed as T;
    } finally {
      clearTimeout(timer);
    }
  }

  health(): Promise<HealthResponse> {
    return this.request<HealthResponse>('GET', '/api/health');
  }

  patterns(filters?: { lang?: string; category?: string }): Promise<PatternsCatalogResponse> {
    const params = new URLSearchParams();
    if (filters?.lang) params.set('lang', filters.lang);
    if (filters?.category) params.set('category', filters.category);
    const qs = params.toString();
    return this.request<PatternsCatalogResponse>('GET', `/api/patterns${qs ? `?${qs}` : ''}`);
  }

  analyze(text: string, targetLanguage: string = 'en'): Promise<AnalyzeResponse> {
    return this.request<AnalyzeResponse>('POST', '/api/analyze', {
      text,
      target_language: targetLanguage,
    });
  }

  compare(sourceText: string, targetText: string, targetLanguage: string = 'en'): Promise<CompareResponse> {
    return this.request<CompareResponse>('POST', '/api/compare', {
      source_text: sourceText,
      target_text: targetText,
      target_language: targetLanguage,
    });
  }

  enhance(prompt: string, text: string): Promise<EnhanceResponse> {
    return this.request<EnhanceResponse>('POST', '/api/enhance', { prompt, text });
  }

  optimizePrompt(prompt: string, targetLanguage: string = 'Russian'): Promise<OptimizePromptResponse> {
    return this.request<OptimizePromptResponse>('POST', '/api/optimize-prompt', {
      prompt,
      targetLanguage,
    });
  }

  auditI18nBatch(input: {
    source: Record<string, unknown>;
    target: Record<string, unknown>;
    targetLanguage?: string;
    autoFix?: boolean;
    limit?: number;
  }): Promise<I18nBatchResult> {
    return this.request<I18nBatchResult>('POST', '/api/i18n/batch', {
      source: input.source,
      target: input.target,
      target_language: input.targetLanguage || 'en',
      auto_fix: Boolean(input.autoFix),
      limit: input.limit,
    });
  }

  chatCompletions(payload: ChatCompletionRequest): Promise<ChatCompletionResponse> {
    return this.request<ChatCompletionResponse>('POST', '/v1/chat/completions', payload);
  }
}

export function createLitClient(options: LitClientOptions = {}): LostInTranslationClient {
  return new LostInTranslationClient(options);
}
