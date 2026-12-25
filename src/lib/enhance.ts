import { Type } from '@google/genai';
import { encode as encodeO200k } from 'gpt-tokenizer';
import { encode as encodeCl100k } from 'gpt-tokenizer/encoding/cl100k_base';
import { getAppConfig } from './config';
import { ExecutionMode } from './geminiClient';
import { ProviderPolicyError } from './modelPolicy';
import { CULTURAL_PATTERNS } from './patterns';
import {
  dispatchTranslationLlmDetailed,
  getActiveRouteSignature,
  ProviderTier,
} from './providerRouter';

export interface EnhanceResponse {
  enhanced_prompt: string;
  context_added: boolean;
  losses_detected: number;
  mode: ExecutionMode;
  provider?: string;
  model?: string;
  provider_tier?: ProviderTier;
  fallback_reason?: string;
}

export interface TokenStats {
  tokenizer: 'gpt-tokenizer';
  original_claude_tokens: number;
  optimized_claude_tokens: number;
  saved_claude_tokens: number;
  saved_claude_percent: number;
  original_gpt_tokens: number;
  optimized_gpt_tokens: number;
  saved_gpt_tokens: number;
  saved_gpt_percent: number;
  middleware_tokens_used: number;
  net_gpt_tokens_saved: number;
}

export interface OptimizePromptResponse {
  original_prompt: string;
  source_language: string;
  target_output_language: string;
  english_prompt: string;
  system_directive: string;
  full_optimized_prompt: string;
  cultural_nuances_preserved: string[];
  token_stats: TokenStats;
  mode: ExecutionMode;
  cache_hit: boolean;
  provider?: string;
  model?: string;
  provider_tier?: ProviderTier;
  fallback_reason?: string;
}

export interface EnhanceCallOptions {
  preferredProvider?: string;
  timeoutMs?: number;
}

export function countTokens(text: string): { claude: number; gpt: number } {
  if (!text || text.trim().length === 0) return { claude: 0, gpt: 0 };
  return {
    claude: encodeCl100k(text).length,
    gpt: encodeO200k(text).length,
  };
}

export function estimateTokens(text: string, _isCyrillic?: boolean): { claude: number; gpt: number } {
  return countTokens(text);
}

export function computeTokenStats(
  originalText: string,
  englishText: string,
  middlewareTokensUsed: number = 0
): TokenStats {
  const originalTokens = countTokens(originalText);
  const optimizedTokens = countTokens(englishText);

  const savedClaude = Math.max(0, originalTokens.claude - optimizedTokens.claude);
  const savedClaudePercent =
    originalTokens.claude > 0 ? Math.round((savedClaude / originalTokens.claude) * 100) : 0;

  const savedGpt = Math.max(0, originalTokens.gpt - optimizedTokens.gpt);
  const savedGptPercent =
    originalTokens.gpt > 0 ? Math.round((savedGpt / originalTokens.gpt) * 100) : 0;

  return {
    tokenizer: 'gpt-tokenizer',
    original_claude_tokens: originalTokens.claude,
    optimized_claude_tokens: optimizedTokens.claude,
    saved_claude_tokens: savedClaude,
    saved_claude_percent: savedClaudePercent,
    original_gpt_tokens: originalTokens.gpt,
    optimized_gpt_tokens: optimizedTokens.gpt,
    saved_gpt_tokens: savedGpt,
    saved_gpt_percent: savedGptPercent,
    middleware_tokens_used: middlewareTokensUsed,
    net_gpt_tokens_saved: savedGpt - middlewareTokensUsed,
  };
}

const ENHANCE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    enhanced_prompt: { type: 'string' },
    context_added: { type: 'boolean' },
    losses_detected: { type: 'integer' },
  },
  required: ['enhanced_prompt', 'context_added', 'losses_detected'],
};

const OPTIMIZE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    source_language: { type: 'string' },
    english_prompt: { type: 'string' },
    system_directive: { type: 'string' },
    cultural_nuances_preserved: {
      type: 'array',
      items: { type: 'string' },
    },
  },
  required: ['source_language', 'english_prompt', 'system_directive', 'cultural_nuances_preserved'],
};

export async function enhancePrompt(
  prompt: string,
  text: string,
  options?: EnhanceCallOptions
): Promise<EnhanceResponse> {
  const systemInstruction = `
You are a cultural-linguistic middleware layer. Your role is not to translate or answer questions — your role is to silently enrich a developer's prompt with cultural and linguistic context extracted from the source-language text, so that any downstream LLM processes that text with full understanding of its implicit meaning.

You receive:
1. A developer's original prompt (what they want the LLM to do with the text)
2. Source-language text (such as Russian, Japanese, German, Spanish, French, Arabic, etc.) that will be processed by that prompt

Your task:
First, automatically detect the source language of the text.
Then, scan the text for implicit meaning, high-context nuances, or subtext that survives literal translation poorly:
- Diminutives, honorifics, or suffixes revealing emotional attitude or power dynamics.
- Verb aspect, tense, or subjunctive mood affecting actions, completions, or habits.
- Modal particles, fillers, or clitics (e.g. Russian 'же', 'ну'; German modal particles like 'doch', 'ja', 'mal'; Japanese 'yo', 'ne') shifting certainty, tone, or relationship proximity.
- Polite vs casual address/pronouns indicating social distance or hierarchy.
- Word order used as emotional emphasis or prosody.
- Hedging and face-saving constructions (polite avoidance of direct 'no', indirect refusals, or qualified praise).
- Understatement as a cultural default (e.g. 'I'm fine' or 'not bad' indicating dissatisfaction).

Output Format instructions:
You MUST generate a JSON object with:
1. "enhanced_prompt": The fully rewritten prompt. It MUST start with the developer's original instructions, followed by a clearly delimited "[Cultural context for accurate interpretation: ...]" block, and then include the original source text.
2. "context_added": Boolean indicating if any meaningful cultural/linguistic nuances were added.
3. "losses_detected": Integer indicating the number of nuances identified.

CRITICAL RULES FOR "enhanced_prompt" CONTENT:
- State concisely what a native speaker of the source language understands that a literal translation would miss.
- Be specific to THIS text, not generic language facts.
- Use plain language — not academic linguistic terminology — so any downstream LLM can understand and utilize it.
- Do not exceed 5 key observations (quality over quantity).
- End with a plain, clear restatement of the original task and provide the text.
- Never invent context that isn't in the text. If the text is plain and unambiguous, return the original prompt with "context_added" as false and "losses_detected" as 0.
`;

  const userContent = `
DEVELOPER ORIGINAL PROMPT: "${prompt}"
SOURCE TEXT TO PROCESS: "${text}"
`;

  const geminiSchema = {
    type: Type.OBJECT,
    properties: {
      enhanced_prompt: {
        type: Type.STRING,
        description:
          'The final rewritten prompt containing the original task description, the added [Cultural context] block, and the text.',
      },
      context_added: {
        type: Type.BOOLEAN,
        description: 'Whether any specific cultural context or nuances were added.',
      },
      losses_detected: {
        type: Type.INTEGER,
        description: 'The count of distinct cultural/linguistic nuances identified.',
      },
    },
    required: ['enhanced_prompt', 'context_added', 'losses_detected'],
  };

  try {
    const outcome = await dispatchTranslationLlmDetailed<{
      enhanced_prompt?: string;
      context_added?: boolean;
      losses_detected?: number;
    }>({
      task: 'enhance',
      systemInstruction,
      userContent,
      jsonSchema: ENHANCE_JSON_SCHEMA,
      geminiSchema,
      preferredProvider: options?.preferredProvider,
      timeoutMs: options?.timeoutMs,
    });

    if (outcome.result) {
      const parsed = outcome.result.data || {};
      return {
        enhanced_prompt: parsed.enhanced_prompt || `${prompt}\n\nText: ${text}`,
        context_added: parsed.context_added ?? false,
        losses_detected: typeof parsed.losses_detected === 'number' ? parsed.losses_detected : 0,
        mode: 'live',
        provider: outcome.result.provider,
        model: outcome.result.model,
        provider_tier: outcome.result.tier,
      };
    }

    return {
      ...getMockEnhancement(prompt, text),
      mode: 'mock',
      ...(outcome.fallbackReason ? { fallback_reason: outcome.fallbackReason } : {}),
    };
  } catch (error) {
    if (error instanceof ProviderPolicyError) {
      throw error;
    }
    return {
      ...getMockEnhancement(prompt, text),
      mode: 'mock',
      fallback_reason: error instanceof Error ? error.message : 'LLM router call failed',
    };
  }
}

function normalizeForMatch(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/[.,\/#!$%\^&\*;:{}=\-_`~()?"']/g, ' ')
    .replace(/\s+/g, ' ');
}

function getMockEnhancement(
  prompt: string,
  text: string
): Omit<EnhanceResponse, 'mode' | 'fallback_reason'> {
  const normalized = normalizeForMatch(text);

  let bestPattern = null as (typeof CULTURAL_PATTERNS)[number] | null;
  let bestKeyLen = 0;

  for (const pattern of CULTURAL_PATTERNS) {
    for (const key of pattern.keys) {
      const normKey = normalizeForMatch(key);
      if (normKey.length > bestKeyLen && normalized.includes(normKey)) {
        bestPattern = pattern;
        bestKeyLen = normKey.length;
      }
    }
  }

  if (bestPattern) {
    const extraNotes = (bestPattern.extra_items || [])
      .map(item => `"${item.fragment}": ${item.short} (${item.explanation})`)
      .join(' ');
    const contextBlock = [
      `The phrase "${bestPattern.phrase}" (literal: "${bestPattern.literal_translation}") carries cultural subtext: ${bestPattern.short}.`,
      bestPattern.explanation,
      `Accurate equivalent: ${bestPattern.alternative}.`,
      extraNotes,
    ]
      .filter(Boolean)
      .join(' ');

    const lossesDetected = 1 + (bestPattern.extra_items?.length || 0);

    return {
      enhanced_prompt: `${prompt}\n\n[Cultural context for accurate interpretation: ${contextBlock}]\n\nText: ${text}`,
      context_added: true,
      losses_detected: lossesDetected,
    };
  }

  // Generic fallback enhancement when no dataset pattern matches
  return {
    enhanced_prompt: `${prompt}

[Cultural context for accurate interpretation: The speaker uses an indirect phrasing typical of high-context conversational politeness, where direct confrontation is avoided. Diminutives or particles in the text soften the statement's weight, indicating a desire to keep relationship distance comfortable while delivering potentially critical feedback.]

Text: ${text}`,
    context_added: true,
    losses_detected: 1,
  };
}

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

const promptOptimizationCache = new Map<string, CacheEntry<OptimizePromptResponse>>();

function getFromCache(key: string): OptimizePromptResponse | null {
  const entry = promptOptimizationCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    promptOptimizationCache.delete(key);
    return null;
  }
  // Refresh LRU order
  promptOptimizationCache.delete(key);
  promptOptimizationCache.set(key, entry);
  return entry.data;
}

function setToCache(key: string, data: OptimizePromptResponse, maxEntries: number, ttlMs: number): void {
  if (maxEntries <= 0 || ttlMs <= 0) return;
  if (promptOptimizationCache.has(key)) {
    promptOptimizationCache.delete(key);
  }
  while (promptOptimizationCache.size >= maxEntries) {
    const firstKey = promptOptimizationCache.keys().next().value;
    if (!firstKey) break;
    promptOptimizationCache.delete(firstKey);
  }
  promptOptimizationCache.set(key, {
    data,
    expiresAt: Date.now() + ttlMs,
  });
}

export function clearPromptOptimizationCache(): void {
  promptOptimizationCache.clear();
}

export async function optimizePrompt(
  prompt: string,
  targetOutputLanguage?: string,
  options?: EnhanceCallOptions
): Promise<OptimizePromptResponse> {
  const config = getAppConfig();
  const effectiveTargetLang = targetOutputLanguage?.trim() || config.defaultProxyReplyLanguage;
  const routeSignature = options?.preferredProvider
    ? `pref:${options.preferredProvider}::${getActiveRouteSignature()}`
    : getActiveRouteSignature();
  const cacheKey = `${routeSignature}:::${effectiveTargetLang.toLowerCase()}:::${prompt.trim()}`;

  const cached = getFromCache(cacheKey);
  if (cached) {
    return {
      ...cached,
      cache_hit: true,
      token_stats: {
        ...cached.token_stats,
        middleware_tokens_used: 0,
        net_gpt_tokens_saved: cached.token_stats.saved_gpt_tokens,
      },
    };
  }

  const systemInstruction = `
You are an expert AI Linguistic Middleware and Prompt Token Optimizer for LostInTranslation.
The user enters a prompt written in Russian (or another non-English high-context language).
Russian Cyrillic consumes up to 2.5x–3x more tokens in Western LLMs (especially Anthropic Claude and OpenAI models) than concise English.

CRITICAL PRIME OBJECTIVE: MAXIMUM TOKEN COMPRESSION & SAVINGS.
The generated English prompt MUST consume FEWER tokens than the input Russian text.
1. Translate and condense the prompt into ULTRA-COMPACT, punchy, high-density English.
2. Cut all conversational filler, preambles, and meta-commentary. Keep the exact intent, constraints, and cultural tone in concise phrasing.
3. Keep english_prompt significantly shorter in word count than the source.
4. system_directive MUST be concise: "Reply in ${effectiveTargetLang}".
5. Identify 1 to 3 distinct cultural nuances preserved in this translation.

Return a JSON object conforming to the schema.
`;

  const geminiSchema = {
    type: Type.OBJECT,
    properties: {
      source_language: { type: Type.STRING },
      english_prompt: { type: Type.STRING },
      system_directive: { type: Type.STRING },
      cultural_nuances_preserved: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
    },
    required: ['source_language', 'english_prompt', 'system_directive', 'cultural_nuances_preserved'],
  };

  try {
    const outcome = await dispatchTranslationLlmDetailed<{
      source_language?: string;
      english_prompt?: string;
      system_directive?: string;
      cultural_nuances_preserved?: string[];
    }>({
      task: 'optimize',
      systemInstruction,
      userContent: `ORIGINAL PROMPT TO OPTIMIZE: "${prompt}"\nTARGET OUTPUT LANGUAGE: "${effectiveTargetLang}"`,
      jsonSchema: OPTIMIZE_JSON_SCHEMA,
      geminiSchema,
      preferredProvider: options?.preferredProvider,
      timeoutMs: options?.timeoutMs,
    });

    if (outcome.result) {
      const parsed = outcome.result.data || {};
      const englishPrompt = parsed.english_prompt || prompt;
      const systemDirective = parsed.system_directive || `Reply in ${effectiveTargetLang}`;
      const fullOptimized = `${englishPrompt}\n\n[Instruction: ${systemDirective}]`;
      const middlewareTokens = outcome.result.usageTokens ?? 0;
      const tokenStats = computeTokenStats(prompt, fullOptimized, middlewareTokens);

      const result: OptimizePromptResponse = {
        original_prompt: prompt,
        source_language: parsed.source_language || 'ru',
        target_output_language: effectiveTargetLang,
        english_prompt: englishPrompt,
        system_directive: systemDirective,
        full_optimized_prompt: fullOptimized,
        cultural_nuances_preserved:
          Array.isArray(parsed.cultural_nuances_preserved) && parsed.cultural_nuances_preserved.length > 0
            ? parsed.cultural_nuances_preserved
            : ['Семантическое намерение сохранено'],
        token_stats: tokenStats,
        mode: 'live',
        cache_hit: false,
        provider: outcome.result.provider,
        model: outcome.result.model,
        provider_tier: outcome.result.tier,
      };

      setToCache(cacheKey, result, config.promptCacheMaxEntries, config.promptCacheTtlMs);
      return result;
    }

    const mockRes = {
      ...getMockPromptOptimization(prompt, effectiveTargetLang),
      ...(outcome.fallbackReason ? { fallback_reason: outcome.fallbackReason } : {}),
    };
    if (routeSignature === 'mock') {
      setToCache(cacheKey, mockRes, config.promptCacheMaxEntries, config.promptCacheTtlMs);
    }
    return mockRes;
  } catch (error) {
    if (error instanceof ProviderPolicyError) {
      throw error;
    }
    return {
      ...getMockPromptOptimization(prompt, effectiveTargetLang),
      fallback_reason: error instanceof Error ? error.message : 'LLM router call failed',
    };
  }
}

function getMockPromptOptimization(
  prompt: string,
  targetOutputLanguage: string = 'Russian'
): OptimizePromptResponse {
  const norm = prompt.toLowerCase();
  let englishPrompt = '';
  let nuances: string[] = [];

  if (norm.includes('отказ') || norm.includes('отказать') || norm.includes('сжечь мосты')) {
    englishPrompt = 'Decline the contractor politely yet firmly; avoid burning bridges.';
    nuances = [
      'Вежливый непрямой отказ (Face-saving refusal)',
      'Смягчение категоричности без потери твёрдости позиции',
    ];
  } else if (norm.includes('дорожку') || norm.includes('посидим') || norm.includes('вылет')) {
    englishPrompt =
      'Write an evocative scene where characters observe the traditional quiet pause before departure ("posidim na dorozhku").';
    nuances = [
      'Традиционный ритуал паузы перед дорогой (Mindful pause)',
      'Культурный маркер сосредоточения и защиты от тревоги',
    ];
  } else if (norm.includes('да, но нет') || norm.includes('да но нет') || norm.includes('дедлайн')) {
    englishPrompt = "Politely convey hesitation: we likely won't approve the release by Friday's tight deadline.";
    nuances = [
      'Конверсационное согласие-подтверждение + скрытый отказ',
      'Этикетная формула бесконфликтного сомнения',
    ];
  } else if (norm.includes('неплохо') || norm.includes('в принципе') || norm.includes('напильник')) {
    englishPrompt = 'Give reserved feedback: functional draft, but needs hands-on polish for production.';
    nuances = [
      'Сдержанная похвала как сигнал умеренного разочарования',
      'Дистанцирование от открытой конфронтации',
    ];
  } else if (norm.includes('по уму') || norm.includes('на совесть') || norm.includes('авториз')) {
    englishPrompt =
      'Build a production-ready user auth module with robust hashing, HMAC sessions, and strict input validation. No placeholders.';
    nuances = [
      'Идиома "по уму" (Industry best practices & robust architecture)',
      'Идиома "на совесть" (Production-ready, no shortcuts or placeholders)',
    ];
  } else {
    englishPrompt = compactTranslate(prompt);
    nuances = [
      'Семантическая компрессия (High-density English)',
      'Устранение избыточных кириллических байт-токенов',
    ];
  }

  const systemDirective = `Reply in ${targetOutputLanguage || 'Russian'}`;
  const fullOptimized = `${englishPrompt}\n\n[Instruction: ${systemDirective}]`;
  const tokenStats = computeTokenStats(prompt, fullOptimized);

  return {
    original_prompt: prompt,
    source_language: 'ru',
    target_output_language: targetOutputLanguage,
    english_prompt: englishPrompt,
    system_directive: systemDirective,
    full_optimized_prompt: fullOptimized,
    cultural_nuances_preserved: nuances,
    token_stats: tokenStats,
    mode: 'mock',
    cache_hit: false,
  };
}

function compactTranslate(prompt: string): string {
  const norm = prompt.toLowerCase();
  if (norm.includes('код') || norm.includes('скрипт') || norm.includes('функци') || norm.includes('разработ')) {
    return 'Write production-ready, clean code for the requested task. Handle edge cases and optimize performance.';
  }
  if (norm.includes('ошибк') || norm.includes('баг') || norm.includes('исправ')) {
    return 'Debug and fix the issue. Provide root cause analysis and corrected code.';
  }
  if (norm.includes('объясн') || norm.includes('расскажи') || norm.includes('что такое')) {
    return 'Explain the core concept clearly and concisely with practical examples.';
  }
  if (norm.includes('план') || norm.includes('архитектур') || norm.includes('структур')) {
    return 'Design a concise, step-by-step architecture and implementation plan.';
  }
  if (norm.includes('ревью') || norm.includes('провер')) {
    return 'Conduct a thorough code review. Highlight security, performance, and best-practice improvements.';
  }
  return 'Execute the task with high precision and concise phrasing.';
}
