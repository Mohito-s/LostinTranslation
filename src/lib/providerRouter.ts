import { getAppConfig, RouterStrategy } from './config';
import { getGeminiClient, getGeminiModel, hasLiveGeminiKey } from './geminiClient';
import logger from './logger';
import {
  assertAllowedTranslationTarget,
  isChineseModelOrProvider,
  ProviderPolicyError,
} from './modelPolicy';

export type ProviderTier = 'free' | 'trial' | 'paid';
export type ProviderKind = 'gemini' | 'openai_compatible' | 'anthropic' | 'deepl' | 'google_translate';

export interface TranslationProviderConfig {
  id: string;
  kind: ProviderKind;
  tier: ProviderTier;
  priority: number;
  baseUrl?: string;
  apiKey?: string;
  model: string;
  enabled: boolean;
  extraHeaders?: Record<string, string>;
}

export interface StructuredLlmRequest {
  task: 'analyze' | 'compare' | 'enhance' | 'optimize' | 'chat';
  systemInstruction: string;
  userContent: string;
  jsonSchema?: Record<string, any>;
  geminiSchema?: any;
  preferredProvider?: string;
  timeoutMs?: number;
  expectJson?: boolean;
  providersOverride?: TranslationProviderConfig[];
}

export interface StructuredLlmAttempt {
  provider: string;
  model: string;
  status: 'ok' | 'failed' | 'blocked';
  error?: string;
}

export interface StructuredLlmResult<T = any> {
  data: T;
  provider: string;
  model: string;
  tier: ProviderTier;
  usageTokens: number;
  latencyMs: number;
  attempts: StructuredLlmAttempt[];
}

export interface DispatchOutcome<T = any> {
  result: StructuredLlmResult<T> | null;
  attempts: StructuredLlmAttempt[];
  fallbackReason?: string;
}

interface CooldownEntry {
  until: number;
  lastError?: string;
}

const cooldownMap = new Map<string, CooldownEntry>();
let roundRobinCursor = 0;

function nonEmpty(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseTier(value: string | undefined, fallback: ProviderTier): ProviderTier {
  const norm = nonEmpty(value)?.toLowerCase();
  if (norm === 'free' || norm === 'trial' || norm === 'paid') {
    return norm;
  }
  return fallback;
}

export function safeJsonParse<T = any>(raw: string | undefined | null, fallback: T = {} as T): T {
  if (!raw || typeof raw !== 'string') return fallback;
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();

  try {
    return JSON.parse(cleaned) as T;
  } catch {
    // Attempt extracting outermost JSON object or array from surrounding prose
    const firstObj = cleaned.indexOf('{');
    const lastObj = cleaned.lastIndexOf('}');
    if (firstObj !== -1 && lastObj > firstObj) {
      const slice = cleaned.slice(firstObj, lastObj + 1);
      try {
        return JSON.parse(slice) as T;
      } catch {
        // Attempt trailing comma repair before final fallback
        try {
          return JSON.parse(slice.replace(/,\s*([}\]])/g, '$1')) as T;
        } catch {
          // continue
        }
      }
    }

    const firstArr = cleaned.indexOf('[');
    const lastArr = cleaned.lastIndexOf(']');
    if (firstArr !== -1 && lastArr > firstArr) {
      const slice = cleaned.slice(firstArr, lastArr + 1);
      try {
        return JSON.parse(slice) as T;
      } catch {
        // continue
      }
    }

    return fallback;
  }
}

export function recordProviderFailure(
  providerId: string,
  error?: string,
  cooldownMs: number = getAppConfig().router.cooldownMs
): void {
  const ttl = Math.max(0, cooldownMs);
  cooldownMap.set(providerId, {
    until: Date.now() + ttl,
    lastError: error,
  });
}

export function isProviderInCooldown(providerId: string, now: number = Date.now()): boolean {
  const entry = cooldownMap.get(providerId);
  if (!entry) return false;
  if (now >= entry.until) {
    cooldownMap.delete(providerId);
    return false;
  }
  return true;
}

export function clearProviderCooldown(providerId: string): void {
  cooldownMap.delete(providerId);
}

export function resetRouterState(): void {
  cooldownMap.clear();
  roundRobinCursor = 0;
}

interface RegistryInspection {
  providers: TranslationProviderConfig[];
  blocked: Array<{ id: string; model: string; reason: string }>;
}

function inspectProviderRegistry(env: NodeJS.ProcessEnv = process.env): RegistryInspection {
  const candidates: TranslationProviderConfig[] = [];
  const blocked: Array<{ id: string; model: string; reason: string }> = [];

  // 1. Google Gemini (AI Studio Free / Paid)
  if (hasLiveGeminiKey(env)) {
    candidates.push({
      id: 'gemini',
      kind: 'gemini',
      tier: parseTier(env.GEMINI_TIER, 'free'),
      priority: 10,
      apiKey: env.GEMINI_API_KEY!.trim(),
      model: getGeminiModel(env),
      enabled: true,
    });
  }

  // 2. Groq (Free Tier / Paid)
  const groqKey = nonEmpty(env.GROQ_API_KEY);
  if (groqKey) {
    candidates.push({
      id: 'groq',
      kind: 'openai_compatible',
      tier: parseTier(env.GROQ_TIER, 'free'),
      priority: 20,
      baseUrl: (nonEmpty(env.GROQ_BASE_URL) || 'https://api.groq.com/openai/v1').replace(/\/+$/, ''),
      apiKey: groqKey,
      model: nonEmpty(env.GROQ_MODEL) || 'llama-3.3-70b-versatile',
      enabled: true,
    });
  }

  // 3. Mistral (Experiment Free Tier / Paid)
  const mistralKey = nonEmpty(env.MISTRAL_API_KEY);
  if (mistralKey) {
    candidates.push({
      id: 'mistral',
      kind: 'openai_compatible',
      tier: parseTier(env.MISTRAL_TIER, 'free'),
      priority: 30,
      baseUrl: (nonEmpty(env.MISTRAL_BASE_URL) || 'https://api.mistral.ai/v1').replace(/\/+$/, ''),
      apiKey: mistralKey,
      model: nonEmpty(env.MISTRAL_MODEL) || 'mistral-small-latest',
      enabled: true,
    });
  }

  // 4. OpenRouter (Non-Chinese :free or Paid models)
  const openrouterKey = nonEmpty(env.OPENROUTER_API_KEY);
  if (openrouterKey) {
    candidates.push({
      id: 'openrouter',
      kind: 'openai_compatible',
      tier: parseTier(env.OPENROUTER_TIER, 'free'),
      priority: 40,
      baseUrl: (nonEmpty(env.OPENROUTER_BASE_URL) || 'https://openrouter.ai/api/v1').replace(/\/+$/, ''),
      apiKey: openrouterKey,
      model: nonEmpty(env.OPENROUTER_MODEL) || 'meta-llama/llama-3.3-70b-instruct:free',
      enabled: true,
      extraHeaders: {
        'HTTP-Referer': getAppConfig(env).publicUrl,
        'X-Title': 'LostInTranslation API',
      },
    });
  }

  // 5. Hugging Face Inference Providers (router.huggingface.co/v1)
  const hfToken = nonEmpty(env.HF_TOKEN);
  if (hfToken) {
    candidates.push({
      id: 'huggingface',
      kind: 'openai_compatible',
      tier: parseTier(env.HF_TIER, 'free'),
      priority: 50,
      baseUrl: (nonEmpty(env.HF_BASE_URL) || 'https://router.huggingface.co/v1').replace(/\/+$/, ''),
      apiKey: hfToken,
      model: nonEmpty(env.HF_MODEL) || 'meta-llama/Llama-3.3-70B-Instruct',
      enabled: true,
    });
  }

  // 6. Cloudflare Workers AI
  const cfToken = nonEmpty(env.CLOUDFLARE_API_TOKEN);
  const cfAccount = nonEmpty(env.CLOUDFLARE_ACCOUNT_ID);
  if (cfToken && cfAccount) {
    candidates.push({
      id: 'cloudflare',
      kind: 'openai_compatible',
      tier: parseTier(env.CLOUDFLARE_TIER, 'free'),
      priority: 60,
      baseUrl: `https://api.cloudflare.com/client/v4/accounts/${cfAccount}/ai/v1`,
      apiKey: cfToken,
      model: nonEmpty(env.CLOUDFLARE_MODEL) || '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      enabled: true,
    });
  }

  // 7. Local Ollama (Self-Hosted Free, Non-Chinese models in translation contour)
  const ollamaUrl = nonEmpty(env.OLLAMA_BASE_URL);
  const ollamaModel = nonEmpty(env.OLLAMA_MODEL);
  if (ollamaUrl || ollamaModel) {
    candidates.push({
      id: 'ollama',
      kind: 'openai_compatible',
      tier: 'free',
      priority: 70,
      baseUrl: (ollamaUrl || 'http://localhost:11434/v1').replace(/\/+$/, ''),
      apiKey: nonEmpty(env.OLLAMA_API_KEY),
      model: ollamaModel || 'llama3.2',
      enabled: true,
    });
  }

  // 8. Cerebras (default: trial)
  const cerebrasKey = nonEmpty(env.CEREBRAS_API_KEY);
  if (cerebrasKey) {
    candidates.push({
      id: 'cerebras',
      kind: 'openai_compatible',
      tier: parseTier(env.CEREBRAS_TIER, 'trial'),
      priority: 80,
      baseUrl: (nonEmpty(env.CEREBRAS_BASE_URL) || 'https://api.cerebras.ai/v1').replace(/\/+$/, ''),
      apiKey: cerebrasKey,
      model: nonEmpty(env.CEREBRAS_MODEL) || 'llama-3.3-70b',
      enabled: true,
    });
  }

  // 9. Cohere (default: trial)
  const cohereKey = nonEmpty(env.COHERE_API_KEY);
  if (cohereKey) {
    candidates.push({
      id: 'cohere',
      kind: 'openai_compatible',
      tier: parseTier(env.COHERE_TIER, 'trial'),
      priority: 90,
      baseUrl: (nonEmpty(env.COHERE_BASE_URL) || 'https://api.cohere.ai/compatibility/v1').replace(/\/+$/, ''),
      apiKey: cohereKey,
      model: nonEmpty(env.COHERE_MODEL) || 'command-r-08-2024',
      enabled: true,
    });
  }

  // 10. OpenAI (Paid)
  const openaiKey = nonEmpty(env.OPENAI_TRANSLATION_API_KEY) || nonEmpty(env.OPENAI_API_KEY);
  if (openaiKey) {
    candidates.push({
      id: 'openai',
      kind: 'openai_compatible',
      tier: parseTier(env.OPENAI_TIER, 'paid'),
      priority: 100,
      baseUrl: (nonEmpty(env.OPENAI_BASE_URL) || 'https://api.openai.com/v1').replace(/\/+$/, ''),
      apiKey: openaiKey,
      model: nonEmpty(env.OPENAI_MODEL) || 'gpt-4o-mini',
      enabled: true,
    });
  }

  // 11. Anthropic Claude (Paid)
  const anthropicKey = nonEmpty(env.ANTHROPIC_API_KEY);
  if (anthropicKey) {
    candidates.push({
      id: 'anthropic',
      kind: 'anthropic',
      tier: parseTier(env.ANTHROPIC_TIER, 'paid'),
      priority: 110,
      baseUrl: (nonEmpty(env.ANTHROPIC_BASE_URL) || 'https://api.anthropic.com/v1').replace(/\/+$/, ''),
      apiKey: anthropicKey,
      model: nonEmpty(env.ANTHROPIC_MODEL) || 'claude-3-5-haiku-latest',
      enabled: true,
    });
  }

  // 12. xAI Grok (Paid)
  const xaiKey = nonEmpty(env.XAI_API_KEY);
  if (xaiKey) {
    candidates.push({
      id: 'xai',
      kind: 'openai_compatible',
      tier: parseTier(env.XAI_TIER, 'paid'),
      priority: 120,
      baseUrl: (nonEmpty(env.XAI_BASE_URL) || 'https://api.x.ai/v1').replace(/\/+$/, ''),
      apiKey: xaiKey,
      model: nonEmpty(env.XAI_MODEL) || 'grok-3-mini',
      enabled: true,
    });
  }

  // 13. DeepL NMT (Optional baseline/draft)
  const deeplKey = nonEmpty(env.DEEPL_API_KEY);
  if (deeplKey) {
    candidates.push({
      id: 'deepl',
      kind: 'deepl',
      tier: parseTier(env.DEEPL_TIER, 'free'),
      priority: 130,
      baseUrl: (nonEmpty(env.DEEPL_API_URL) || 'https://api-free.deepl.com/v2/translate').replace(/\/+$/, ''),
      apiKey: deeplKey,
      model: 'deepl-nmt',
      enabled: true,
    });
  }

  // 14. Google Cloud Translation NMT (Optional baseline)
  const googleTranslateKey = nonEmpty(env.GOOGLE_TRANSLATE_API_KEY);
  if (googleTranslateKey) {
    candidates.push({
      id: 'google_translate',
      kind: 'google_translate',
      tier: parseTier(env.GOOGLE_TRANSLATE_TIER, 'free'),
      priority: 140,
      baseUrl: 'https://translation.googleapis.com/language/translate/v2',
      apiKey: googleTranslateKey,
      model: 'google-nmt',
      enabled: true,
    });
  }

  // 15. Declarative LIT_PROVIDERS_JSON
  const customJson = nonEmpty(env.LIT_PROVIDERS_JSON);
  if (customJson) {
    try {
      const parsed = JSON.parse(customJson);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (!item || typeof item !== 'object') continue;
          const id = nonEmpty(String(item.id || ''));
          const model = nonEmpty(String(item.model || ''));
          if (!id || !model) {
            logger.warn({ item }, 'Skipping invalid entry in LIT_PROVIDERS_JSON (missing id or model)');
            continue;
          }
          if (id.toLowerCase() === 'github_models') {
            logger.warn({ id }, 'Ignoring retired github_models provider in LIT_PROVIDERS_JSON');
            continue;
          }
          const kindRaw = String(item.kind || 'openai_compatible');
          const allowedKinds: ProviderKind[] = ['gemini', 'openai_compatible', 'anthropic', 'deepl', 'google_translate'];
          if (!allowedKinds.includes(kindRaw as ProviderKind)) {
            logger.warn({ id, kind: kindRaw }, 'Skipping unsupported provider kind in LIT_PROVIDERS_JSON');
            continue;
          }
          const enabled = item.enabled !== false;
          if (!enabled) continue;

          candidates.push({
            id,
            kind: kindRaw as ProviderKind,
            tier: parseTier(item.tier, 'free'),
            priority: typeof item.priority === 'number' && Number.isFinite(item.priority) ? item.priority : 50,
            baseUrl: nonEmpty(item.baseUrl)?.replace(/\/+$/, ''),
            apiKey: nonEmpty(item.apiKey),
            model,
            enabled: true,
            extraHeaders: item.extraHeaders && typeof item.extraHeaders === 'object' ? item.extraHeaders : undefined,
          });
        }
      } else {
        logger.warn('LIT_PROVIDERS_JSON must be a JSON array');
      }
    } catch (err) {
      logger.warn({ err }, 'Failed to parse LIT_PROVIDERS_JSON');
    }
  }

  // Gate #1: Exclude any Chinese-origin models/providers/hosts
  const allowed: TranslationProviderConfig[] = [];
  for (const candidate of candidates) {
    if (!candidate.enabled) continue;
    const policyCheck = isChineseModelOrProvider({
      providerId: candidate.id,
      model: candidate.model,
      baseUrl: candidate.baseUrl,
    });
    if (policyCheck.blocked) {
      const reason = policyCheck.reason || 'Blocked by Chinese model policy';
      logger.warn({ providerId: candidate.id, model: candidate.model, baseUrl: candidate.baseUrl }, reason);
      blocked.push({ id: candidate.id, model: candidate.model, reason });
      continue;
    }
    allowed.push(candidate);
  }

  return { providers: allowed, blocked };
}

export function loadProviderRegistry(env: NodeJS.ProcessEnv = process.env): TranslationProviderConfig[] {
  return inspectProviderRegistry(env).providers;
}

const FREE_FIRST_RANK: Record<ProviderTier, number> = { free: 0, trial: 1, paid: 2 };
const PAID_FIRST_RANK: Record<ProviderTier, number> = { paid: 0, trial: 1, free: 2 };

export function sortProvidersByStrategy(
  providers: TranslationProviderConfig[],
  strategy: RouterStrategy,
  advanceRoundRobin: boolean = false
): TranslationProviderConfig[] {
  const list = [...providers];
  if (list.length <= 1) return list;

  if (strategy === 'free_first') {
    return list.sort(
      (a, b) =>
        FREE_FIRST_RANK[a.tier] - FREE_FIRST_RANK[b.tier] ||
        a.priority - b.priority ||
        a.id.localeCompare(b.id)
    );
  }

  if (strategy === 'paid_first') {
    return list.sort(
      (a, b) =>
        PAID_FIRST_RANK[a.tier] - PAID_FIRST_RANK[b.tier] ||
        a.priority - b.priority ||
        a.id.localeCompare(b.id)
    );
  }

  if (strategy === 'priority') {
    return list.sort(
      (a, b) =>
        a.priority - b.priority ||
        FREE_FIRST_RANK[a.tier] - FREE_FIRST_RANK[b.tier] ||
        a.id.localeCompare(b.id)
    );
  }

  // round_robin: sort by priority, then rotate start offset
  const baseSorted = list.sort(
    (a, b) =>
      a.priority - b.priority ||
      FREE_FIRST_RANK[a.tier] - FREE_FIRST_RANK[b.tier] ||
      a.id.localeCompare(b.id)
  );
  const offset = roundRobinCursor % baseSorted.length;
  if (advanceRoundRobin) {
    roundRobinCursor = (roundRobinCursor + 1) % baseSorted.length;
  }
  if (offset === 0) return baseSorted;
  return [...baseSorted.slice(offset), ...baseSorted.slice(0, offset)];
}

function isLlmProvider(p: TranslationProviderConfig): boolean {
  return p.kind === 'gemini' || p.kind === 'openai_compatible' || p.kind === 'anthropic';
}

export function hasLiveLlmProvider(env: NodeJS.ProcessEnv = process.env): boolean {
  return loadProviderRegistry(env).some(isLlmProvider);
}

export function getActiveRouteSignature(env: NodeJS.ProcessEnv = process.env): string {
  const config = getAppConfig(env);
  const llmProviders = loadProviderRegistry(env).filter(isLlmProvider);
  if (llmProviders.length === 0) return 'mock';
  const sorted = sortProvidersByStrategy(llmProviders, config.router.strategy, false);
  return `${config.router.strategy}:${sorted.map(p => `${p.id}@${p.model}`).join(',')}`;
}

export function getRouterHealthSummary(env: NodeJS.ProcessEnv = process.env): {
  strategy: RouterStrategy;
  active_providers: number;
  total_configured: number;
  blocked_count: number;
  cooldown_providers: string[];
  providers: Array<{
    id: string;
    kind: ProviderKind;
    tier: ProviderTier;
    priority: number;
    model: string;
    in_cooldown: boolean;
  }>;
} {
  const config = getAppConfig(env);
  const { providers, blocked } = inspectProviderRegistry(env);
  const sorted = sortProvidersByStrategy(providers, config.router.strategy, false);
  const now = Date.now();
  const cooldownProviders: string[] = [];

  const summaryList = sorted.map(p => {
    const inCooldown = isProviderInCooldown(p.id, now);
    if (inCooldown) cooldownProviders.push(p.id);
    return {
      id: p.id,
      kind: p.kind,
      tier: p.tier,
      priority: p.priority,
      model: p.model,
      in_cooldown: inCooldown,
    };
  });

  const activeProviders = summaryList.filter(p => !p.in_cooldown).length;

  return {
    strategy: config.router.strategy,
    active_providers: activeProviders,
    total_configured: summaryList.length,
    blocked_count: blocked.length,
    cooldown_providers: cooldownProviders,
    providers: summaryList,
  };
}

function buildJsonSystemInstruction(req: StructuredLlmRequest): string {
  if (req.expectJson === false) {
    return req.systemInstruction;
  }
  const schemaHint = req.jsonSchema
    ? `\nRequired JSON schema structure:\n${JSON.stringify(req.jsonSchema)}`
    : '';
  return `${req.systemInstruction.trim()}\n\nOUTPUT REQUIREMENT: Respond strictly with a single valid JSON object (no markdown fences, no commentary outside JSON).${schemaHint}`;
}

async function callWithTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`${label} timed out after ${timeoutMs}ms`);
      err.name = 'TimeoutError';
      reject(err);
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function invokeGeminiProvider(
  provider: TranslationProviderConfig,
  req: StructuredLlmRequest,
  timeoutMs: number
): Promise<{ rawText: string; usageTokens: number }> {
  const ai = getGeminiClient(provider.apiKey);
  if (!ai) {
    throw new Error('Gemini client unavailable (missing GEMINI_API_KEY)');
  }

  const expectJson = req.expectJson !== false;
  const config: Record<string, any> = {
    systemInstruction: req.systemInstruction,
    abortSignal: AbortSignal.timeout(timeoutMs),
  };

  if (expectJson) {
    config.responseMimeType = 'application/json';
    if (req.geminiSchema) {
      config.responseSchema = req.geminiSchema;
    }
  }

  const response = await callWithTimeout(
    ai.models.generateContent({
      model: provider.model,
      contents: req.userContent,
      config,
    }),
    timeoutMs,
    `Gemini (${provider.model})`
  );

  const rawText = response.text || '';
  if (!rawText.trim()) {
    throw new Error('Gemini returned empty response');
  }
  return {
    rawText,
    usageTokens: response.usageMetadata?.totalTokenCount ?? 0,
  };
}

async function invokeOpenAiCompatibleProvider(
  provider: TranslationProviderConfig,
  req: StructuredLlmRequest,
  timeoutMs: number
): Promise<{ rawText: string; usageTokens: number }> {
  if (!provider.baseUrl) {
    throw new Error(`Provider "${provider.id}" is missing baseUrl`);
  }

  const expectJson = req.expectJson !== false;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(provider.extraHeaders || {}),
  };
  if (provider.apiKey) {
    headers['Authorization'] = `Bearer ${provider.apiKey}`;
  }

  const systemContent = buildJsonSystemInstruction(req);

  const sendRequest = async (withResponseFormat: boolean) => {
    const body: Record<string, any> = {
      model: provider.model,
      messages: [
        { role: 'system', content: systemContent },
        { role: 'user', content: req.userContent },
      ],
      temperature: 0.2,
    };
    if (expectJson && withResponseFormat) {
      body.response_format = { type: 'json_object' };
    }

    return fetch(`${provider.baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  };

  let res = await sendRequest(expectJson);

  // Some OpenAI-compatible endpoints (e.g. certain HF/Ollama models) reject response_format=json_object with 400
  if (!res.ok && res.status === 400 && expectJson) {
    const errText = await res.text().catch(() => '');
    if (/response_format|json_object/i.test(errText)) {
      res = await sendRequest(false);
    } else {
      throw new Error(`HTTP 400 from ${provider.id}: ${errText.slice(0, 200)}`);
    }
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status} from ${provider.id}: ${errText.slice(0, 200)}`);
  }

  const payload = (await res.json()) as Record<string, any>;
  const content = payload?.choices?.[0]?.message?.content;
  const rawText = typeof content === 'string' ? content : '';
  if (!rawText.trim()) {
    throw new Error(`Provider "${provider.id}" returned empty message content`);
  }

  const usageTokens = Number(payload?.usage?.total_tokens ?? 0) || 0;
  return { rawText, usageTokens };
}

async function invokeAnthropicProvider(
  provider: TranslationProviderConfig,
  req: StructuredLlmRequest,
  timeoutMs: number
): Promise<{ rawText: string; usageTokens: number }> {
  const baseUrl = (provider.baseUrl || 'https://api.anthropic.com/v1').replace(/\/+$/, '');
  if (!provider.apiKey) {
    throw new Error('Anthropic provider missing apiKey');
  }

  const res = await fetch(`${baseUrl}/messages`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': provider.apiKey,
      'anthropic-version': '2023-06-01',
      ...(provider.extraHeaders || {}),
    },
    body: JSON.stringify({
      model: provider.model,
      max_tokens: 2048,
      temperature: 0.2,
      system: buildJsonSystemInstruction(req),
      messages: [{ role: 'user', content: req.userContent }],
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status} from anthropic: ${errText.slice(0, 200)}`);
  }

  const payload = (await res.json()) as Record<string, any>;
  const blocks = Array.isArray(payload?.content) ? payload.content : [];
  const rawText = blocks
    .filter((b: any) => b?.type === 'text' && typeof b.text === 'string')
    .map((b: any) => b.text)
    .join('\n');

  if (!rawText.trim()) {
    throw new Error('Anthropic returned empty content');
  }

  const inputTokens = Number(payload?.usage?.input_tokens ?? 0) || 0;
  const outputTokens = Number(payload?.usage?.output_tokens ?? 0) || 0;
  return { rawText, usageTokens: inputTokens + outputTokens };
}

export async function dispatchTranslationLlmDetailed<T = any>(
  req: StructuredLlmRequest,
  env: NodeJS.ProcessEnv = process.env
): Promise<DispatchOutcome<T>> {
  const config = getAppConfig(env);
  const timeoutMs = req.timeoutMs ?? config.llmTimeoutMs;
  const expectJson = req.expectJson !== false;
  const attempts: StructuredLlmAttempt[] = [];

  // Gate #2 (explicit preferredProvider check): reject Chinese-origin override immediately (including URL hosts)
  if (req.preferredProvider) {
    assertAllowedTranslationTarget({
      providerId: req.preferredProvider,
      model: req.preferredProvider,
      baseUrl: req.preferredProvider,
    });
  }

  const sourcePool = req.providersOverride
    ? req.providersOverride.filter(p => p.enabled && isLlmProvider(p))
    : loadProviderRegistry(env).filter(isLlmProvider);

  // Filter out providers currently in circuit-breaker cooldown
  const now = Date.now();
  const eligible = sourcePool.filter(p => !isProviderInCooldown(p.id, now));

  if (eligible.length === 0) {
    const inCooldownNames = sourcePool.filter(p => isProviderInCooldown(p.id, now)).map(p => p.id);
    return {
      result: null,
      attempts,
      fallbackReason:
        inCooldownNames.length > 0
          ? `All configured providers in cooldown: ${inCooldownNames.join(', ')}`
          : undefined,
    };
  }

  let ordered = sortProvidersByStrategy(eligible, config.router.strategy, true);

  if (req.preferredProvider) {
    const prefLower = req.preferredProvider.toLowerCase();
    const prefMatch = ordered.find(p => p.id.toLowerCase() === prefLower);
    if (prefMatch) {
      ordered = [prefMatch, ...ordered.filter(p => p.id !== prefMatch.id)];
    }
  }

  let lastError: string | undefined;

  for (const provider of ordered) {
    // Gate #2 (per-attempt policy assertion): guarantee zero Chinese-origin calls even if pool was overridden
    try {
      assertAllowedTranslationTarget({
        providerId: provider.id,
        model: provider.model,
        baseUrl: provider.baseUrl,
      });
    } catch (err) {
      if (err instanceof ProviderPolicyError) {
        attempts.push({
          provider: provider.id,
          model: provider.model,
          status: 'blocked',
          error: err.message,
        });
        throw err;
      }
      throw err;
    }

    const start = Date.now();
    try {
      let rawResult: { rawText: string; usageTokens: number };
      if (provider.kind === 'gemini') {
        rawResult = await invokeGeminiProvider(provider, req, timeoutMs);
      } else if (provider.kind === 'anthropic') {
        rawResult = await invokeAnthropicProvider(provider, req, timeoutMs);
      } else {
        rawResult = await invokeOpenAiCompatibleProvider(provider, req, timeoutMs);
      }

      let parsedData: T;
      if (expectJson) {
        const sentinel = Symbol('parse_failed');
        const parsed = safeJsonParse<any>(rawResult.rawText, sentinel);
        if (parsed === sentinel || parsed === null || typeof parsed !== 'object') {
          throw new Error(`Provider "${provider.id}" returned invalid JSON payload`);
        }
        parsedData = parsed as T;
      } else {
        parsedData = rawResult.rawText as unknown as T;
      }

      clearProviderCooldown(provider.id);
      attempts.push({
        provider: provider.id,
        model: provider.model,
        status: 'ok',
      });

      return {
        result: {
          data: parsedData,
          provider: provider.id,
          model: provider.model,
          tier: provider.tier,
          usageTokens: rawResult.usageTokens,
          latencyMs: Date.now() - start,
          attempts,
        },
        attempts,
      };
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      lastError = errorMsg;
      recordProviderFailure(provider.id, errorMsg, config.router.cooldownMs);
      attempts.push({
        provider: provider.id,
        model: provider.model,
        status: 'failed',
        error: errorMsg,
      });
      logger.warn(
        { provider: provider.id, model: provider.model, err: errorMsg },
        'Translation provider attempt failed; trying next fallback'
      );
    }
  }

  return {
    result: null,
    attempts,
    fallbackReason: lastError || 'All configured LLM providers failed',
  };
}

export async function dispatchTranslationLlm<T = any>(
  req: StructuredLlmRequest,
  env: NodeJS.ProcessEnv = process.env
): Promise<StructuredLlmResult<T> | null> {
  const outcome = await dispatchTranslationLlmDetailed<T>(req, env);
  return outcome.result;
}

export async function translateWithNmt(
  text: string,
  targetLanguage: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<{ translatedText: string; provider: 'deepl' | 'google_translate'; tier: ProviderTier } | null> {
  const config = getAppConfig(env);
  const nmtProviders = loadProviderRegistry(env).filter(
    p => p.kind === 'deepl' || p.kind === 'google_translate'
  );
  if (nmtProviders.length === 0) return null;

  for (const provider of nmtProviders) {
    if (isProviderInCooldown(provider.id)) continue;
    try {
      if (provider.kind === 'deepl' && provider.apiKey) {
        const endpoint = provider.baseUrl || 'https://api-free.deepl.com/v2/translate';
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `DeepL-Auth-Key ${provider.apiKey}`,
          },
          body: JSON.stringify({
            text: [text],
            target_lang: targetLanguage.toUpperCase(),
          }),
          signal: AbortSignal.timeout(config.llmTimeoutMs),
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} from deepl`);
        }
        const json = (await res.json()) as { translations?: Array<{ text?: string }> };
        const translated = json.translations?.[0]?.text;
        if (translated) {
          clearProviderCooldown(provider.id);
          return { translatedText: translated, provider: 'deepl', tier: provider.tier };
        }
      } else if (provider.kind === 'google_translate' && provider.apiKey) {
        const endpoint = `${provider.baseUrl || 'https://translation.googleapis.com/language/translate/v2'}?key=${encodeURIComponent(provider.apiKey)}`;
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            q: text,
            target: targetLanguage,
            format: 'text',
          }),
          signal: AbortSignal.timeout(config.llmTimeoutMs),
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} from google_translate`);
        }
        const json = (await res.json()) as { data?: { translations?: Array<{ translatedText?: string }> } };
        const translated = json.data?.translations?.[0]?.translatedText;
        if (translated) {
          clearProviderCooldown(provider.id);
          return { translatedText: translated, provider: 'google_translate', tier: provider.tier };
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      recordProviderFailure(provider.id, msg, config.router.cooldownMs);
      logger.warn({ provider: provider.id, err: msg }, 'NMT baseline translation failed');
    }
  }

  return null;
}
