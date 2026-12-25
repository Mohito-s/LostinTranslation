import crypto from 'crypto';
import { getAppConfig } from './config';
import { countTokens, optimizePrompt, OptimizePromptResponse } from './enhance';
import { ExecutionMode } from './geminiClient';
import logger from './logger';
import { dispatchTranslationLlmDetailed, ProviderTier } from './providerRouter';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | Array<Record<string, any>> | null;
  name?: string;
  tool_call_id?: string;
  tool_calls?: any[];
}

export interface ChatCompletionRequest {
  model?: string;
  messages: ChatMessage[];
  temperature?: number;
  max_tokens?: number;
  stream?: boolean;
  tools?: any[];
  tool_choice?: any;
  response_format?: Record<string, any>;
  target_output_language?: string;
  targetOutputLanguage?: string;
  reply_language?: string;
}

export type UpstreamEngine = 'openai-compatible' | 'gemini' | 'router' | 'mock';

export interface LitBridgeMetadata {
  mode: ExecutionMode;
  upstream: UpstreamEngine;
  bypassed: boolean;
  bypass_reason?: string;
  original_prompt?: string;
  optimized_prompt?: string;
  tokens_saved: number;
  saved_percent: number;
  middleware_tokens_used: number;
  net_tokens_saved: number;
  cache_hit: boolean;
  cultural_nuances: string[];
  provider?: string;
  model?: string;
  provider_tier?: ProviderTier;
}

export interface ChatCompletionResponse {
  id: string;
  object: 'chat.completion';
  created: number;
  model: string;
  choices: Array<{
    index: number;
    message: {
      role: 'assistant';
      content: string | null;
      tool_calls?: any[];
    };
    finish_reason: 'stop' | 'length' | 'tool_calls';
  }>;
  usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
  lit_bridge?: LitBridgeMetadata;
}

export interface UpstreamConfig {
  baseUrl: string;
  apiKey: string;
}

export function getUpstreamConfig(): UpstreamConfig | null {
  const rawBaseUrl = process.env.UPSTREAM_BASE_URL?.trim();
  const apiKey = (process.env.UPSTREAM_API_KEY || process.env.OPENAI_API_KEY || '').trim();

  if (!rawBaseUrl && !apiKey) {
    return null;
  }

  const baseUrl = (rawBaseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
  return { baseUrl, apiKey };
}

export function hasUpstreamConfig(): boolean {
  return getUpstreamConfig() !== null;
}

export function shouldOptimizeMessage(text: string): { optimize: boolean; reason?: string } {
  const trimmed = text.trim();
  const minChars = getAppConfig().minOptimizeChars;

  if (trimmed.length < minChars) {
    return { optimize: false, reason: 'below_min_length' };
  }

  // Skip raw JSON payloads or messages dominated by fenced code blocks
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    return { optimize: false, reason: 'code_or_json' };
  }

  const codeBlocks = trimmed.match(/```[\s\S]*?```/g);
  if (codeBlocks) {
    const codeLen = codeBlocks.reduce((sum, block) => sum + block.length, 0);
    if (codeLen / trimmed.length > 0.5) {
      return { optimize: false, reason: 'code_or_json' };
    }
  }

  // Skip predominantly Latin / English prompts (no Cyrillic/CJK/etc. token penalty)
  const nonAsciiCount = (trimmed.match(/[^\x00-\x7F]/g) || []).length;
  if (nonAsciiCount / trimmed.length < 0.15) {
    return { optimize: false, reason: 'already_latin' };
  }

  return { optimize: true };
}

function resolveReplyLanguage(reqBody: ChatCompletionRequest, messages: ChatMessage[], fallbackLang: string): string {
  const explicit =
    reqBody.target_output_language?.trim() ||
    reqBody.targetOutputLanguage?.trim() ||
    reqBody.reply_language?.trim();
  if (explicit) return explicit;

  for (const msg of messages) {
    if (msg.role === 'system' && typeof msg.content === 'string') {
      const match = msg.content.match(/(?:reply|respond|answer)\s+in\s+([A-Za-z][A-Za-z\s-]{1,30})/i);
      if (match?.[1]) {
        return match[1].trim();
      }
    }
  }

  return fallbackLang;
}

function getMockCompletionResponse(promptText: string): string {
  const norm = promptText.toLowerCase();
  if (norm.includes('отказ') || norm.includes('отказать') || norm.includes('decline')) {
    return 'Здравствуйте! Благодарим вас за детальное предложение и проделанную работу. В настоящий момент мы приняли решение выбрать другое решение для текущей стадии проекта. При этом мы высоко ценим ваш профессионализм и будем рады сохранить контакт для возможных совместных задач в будущем.';
  }
  if (norm.includes('код') || norm.includes('авториз') || norm.includes('auth') || norm.includes('code')) {
    return 'Вот надежная реализация авторизации с хешированием паролей и валидацией токенов по лучшим практикам безопасности:\n\n```typescript\nimport crypto from "crypto";\n\nexport async function hashPassword(password: string): Promise<string> {\n  const salt = crypto.randomBytes(16).toString("hex");\n  return new Promise((resolve, reject) => {\n    crypto.pbkdf2(password, salt, 100000, 64, "sha512", (err, derived) => {\n      if (err) reject(err);\n      resolve(`${salt}:${derived.toString("hex")}`);\n    });\n  });\n}\n```';
  }
  if (norm.includes('дорожку') || norm.includes('посидим') || norm.includes('pause')) {
    return 'Они молча присели на чемоданы у прихожей. В комнате повисла та самая тишина — когда слова уже сказаны, чемоданы собраны, а впереди долгий путь. Несколько секунд сосредоточенного спокойствия перед дорогой вернули уверенность, и они поднялись с легким сердцем.';
  }
  return 'Ваш запрос успешно обработан через семантический шлюз LostInTranslation. Задача выполнена с полным сохранением исходного намерения и культурного регистра.';
}

function buildBridgeMetadata(
  mode: ExecutionMode,
  upstream: UpstreamEngine,
  optimized: OptimizePromptResponse | null,
  bypassReason?: string,
  routerInfo?: { provider?: string; model?: string; tier?: ProviderTier }
): LitBridgeMetadata {
  const providerMeta = routerInfo?.provider
    ? {
        provider: routerInfo.provider,
        model: routerInfo.model,
        provider_tier: routerInfo.tier,
      }
    : optimized?.provider
      ? {
          provider: optimized.provider,
          model: optimized.model,
          provider_tier: optimized.provider_tier,
        }
      : {};

  if (optimized) {
    return {
      mode,
      upstream,
      bypassed: false,
      original_prompt: optimized.original_prompt,
      optimized_prompt: optimized.full_optimized_prompt,
      tokens_saved: optimized.token_stats.saved_gpt_tokens,
      saved_percent: optimized.token_stats.saved_gpt_percent,
      middleware_tokens_used: optimized.token_stats.middleware_tokens_used,
      net_tokens_saved: optimized.token_stats.net_gpt_tokens_saved,
      cache_hit: optimized.cache_hit,
      cultural_nuances: optimized.cultural_nuances_preserved,
      ...providerMeta,
    };
  }
  return {
    mode,
    upstream,
    bypassed: true,
    bypass_reason: bypassReason || 'no_user_string_message',
    tokens_saved: 0,
    saved_percent: 0,
    middleware_tokens_used: 0,
    net_tokens_saved: 0,
    cache_hit: false,
    cultural_nuances: [],
    ...providerMeta,
  };
}

export async function processChatCompletion(
  reqBody: ChatCompletionRequest
): Promise<{
  completion: ChatCompletionResponse;
  optimized: OptimizePromptResponse | null;
  mode: ExecutionMode;
  bypassed: boolean;
  bypassReason?: string;
  upstreamStream?: Response;
}> {
  if (!reqBody.messages || !Array.isArray(reqBody.messages) || reqBody.messages.length === 0) {
    throw new Error('Messages array is required and must not be empty');
  }

  const config = getAppConfig();
  const model = reqBody.model || config.defaultProxyModel;
  const messagesClone = reqBody.messages.map(m => ({ ...m }));
  const replyLanguage = resolveReplyLanguage(reqBody, messagesClone, config.defaultProxyReplyLanguage);

  // Find the last user message and decide whether to optimize or bypass
  // Internal prompt optimization strictly enforces non-Chinese modelPolicy via enhance -> providerRouter
  let optimized: OptimizePromptResponse | null = null;
  let bypassed = false;
  let bypassReason: string | undefined;
  const lastUserIndex = messagesClone.map(m => m.role).lastIndexOf('user');

  if (lastUserIndex !== -1 && typeof messagesClone[lastUserIndex].content === 'string') {
    const rawUserText = messagesClone[lastUserIndex].content as string;
    const check = shouldOptimizeMessage(rawUserText);
    if (check.optimize) {
      optimized = await optimizePrompt(rawUserText, replyLanguage);
      messagesClone[lastUserIndex].content = optimized.full_optimized_prompt;
    } else {
      bypassed = true;
      bypassReason = check.reason;
    }
  } else {
    bypassed = true;
    bypassReason = 'no_user_string_message';
  }

  // 1. Downstream OpenAI-compatible upstream (OpenAI / OpenRouter / Ollama / user-supplied endpoint)
  // NOTE: Intentionally does NOT block caller-requested reqBody.model (supports user local models & R5 external clients).
  const upstreamConfig = getUpstreamConfig();
  if (upstreamConfig) {
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (upstreamConfig.apiKey) {
        headers['Authorization'] = `Bearer ${upstreamConfig.apiKey}`;
      }

      const upstreamPayload: Record<string, any> = {
        model,
        messages: messagesClone,
        temperature: reqBody.temperature ?? 0.7,
      };
      if (reqBody.max_tokens !== undefined) upstreamPayload.max_tokens = reqBody.max_tokens;
      if (reqBody.tools !== undefined) upstreamPayload.tools = reqBody.tools;
      if (reqBody.tool_choice !== undefined) upstreamPayload.tool_choice = reqBody.tool_choice;
      if (reqBody.response_format !== undefined) upstreamPayload.response_format = reqBody.response_format;
      if (reqBody.stream) upstreamPayload.stream = true;

      const upstreamRes = await fetch(`${upstreamConfig.baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(upstreamPayload),
        signal: AbortSignal.timeout(config.llmTimeoutMs),
      });

      if (upstreamRes.ok) {
        if (reqBody.stream && upstreamRes.body) {
          const placeholder: ChatCompletionResponse = {
            id: `chatcmpl-${crypto.randomBytes(12).toString('hex')}`,
            object: 'chat.completion',
            created: Math.floor(Date.now() / 1000),
            model,
            choices: [],
            usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
            lit_bridge: buildBridgeMetadata('live', 'openai-compatible', optimized, bypassReason),
          };
          return {
            completion: placeholder,
            optimized,
            mode: 'live',
            bypassed,
            bypassReason,
            upstreamStream: upstreamRes,
          };
        }

        const data = (await upstreamRes.json()) as ChatCompletionResponse;
        data.lit_bridge = buildBridgeMetadata('live', 'openai-compatible', optimized, bypassReason);
        return {
          completion: data,
          optimized,
          mode: 'live',
          bypassed,
          bypassReason,
        };
      }
      logger.warn(
        { status: upstreamRes.status, baseUrl: upstreamConfig.baseUrl },
        'Upstream returned non-OK status, falling back'
      );
    } catch (err) {
      logger.error({ err, baseUrl: upstreamConfig.baseUrl }, 'Error forwarding to upstream in chatProxy, falling back');
    }
  }

  // 2. Internal fallback via non-Chinese providerRouter (Gemini / Groq / Mistral / OpenRouter / etc.)
  let replyContent = '';
  let executionMode: ExecutionMode = 'mock';
  let upstreamEngine: UpstreamEngine = 'mock';
  let routerInfo: { provider?: string; model?: string; tier?: ProviderTier } | undefined;

  const lastUserContent =
    lastUserIndex !== -1 && typeof messagesClone[lastUserIndex].content === 'string'
      ? (messagesClone[lastUserIndex].content as string)
      : '';

  try {
    const contents = messagesClone
      .map(m => `${m.role.toUpperCase()}: ${typeof m.content === 'string' ? m.content : JSON.stringify(m.content)}`)
      .join('\n\n');

    const outcome = await dispatchTranslationLlmDetailed<string>({
      task: 'chat',
      systemInstruction:
        'You are an OpenAI-compatible completion engine. Respond directly with the assistant reply.',
      userContent: contents,
      expectJson: false,
      timeoutMs: config.llmTimeoutMs,
    });

    if (outcome.result && typeof outcome.result.data === 'string' && outcome.result.data.trim()) {
      replyContent = outcome.result.data;
      executionMode = 'live';
      upstreamEngine = outcome.result.provider === 'gemini' ? 'gemini' : 'router';
      routerInfo = {
        provider: outcome.result.provider,
        model: outcome.result.model,
        tier: outcome.result.tier,
      };
    } else {
      replyContent = getMockCompletionResponse(lastUserContent);
    }
  } catch (err) {
    logger.error({ err }, 'Error calling providerRouter in chatProxy, using deterministic fallback');
    replyContent = getMockCompletionResponse(lastUserContent);
  }

  const fullPromptText = messagesClone
    .map(m => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '')))
    .join('\n');
  const promptTokens = Math.max(1, countTokens(fullPromptText).gpt);
  const completionTokens = Math.max(1, countTokens(replyContent).gpt);
  const completionId = `chatcmpl-${crypto.randomBytes(12).toString('hex')}`;

  const completion: ChatCompletionResponse = {
    id: completionId,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: replyContent,
        },
        finish_reason: 'stop',
      },
    ],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
    },
    lit_bridge: buildBridgeMetadata(executionMode, upstreamEngine, optimized, bypassReason, routerInfo),
  };

  return {
    completion,
    optimized,
    mode: executionMode,
    bypassed,
    bypassReason,
  };
}
