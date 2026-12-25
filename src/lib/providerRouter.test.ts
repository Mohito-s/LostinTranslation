import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { resetConfigCache } from './config';
import { ProviderPolicyError } from './modelPolicy';
import {
  dispatchTranslationLlm,
  dispatchTranslationLlmDetailed,
  getRouterHealthSummary,
  isProviderInCooldown,
  loadProviderRegistry,
  resetRouterState,
  safeJsonParse,
  translateWithNmt,
} from './providerRouter';

const ENV_KEYS = [
  'GEMINI_API_KEY',
  'GEMINI_MODEL',
  'GEMINI_TIER',
  'GROQ_API_KEY',
  'GROQ_MODEL',
  'GROQ_TIER',
  'MISTRAL_API_KEY',
  'MISTRAL_MODEL',
  'OPENROUTER_API_KEY',
  'OPENROUTER_MODEL',
  'HF_TOKEN',
  'HF_MODEL',
  'CLOUDFLARE_API_TOKEN',
  'CLOUDFLARE_ACCOUNT_ID',
  'CLOUDFLARE_MODEL',
  'OLLAMA_BASE_URL',
  'OLLAMA_MODEL',
  'CEREBRAS_API_KEY',
  'CEREBRAS_MODEL',
  'CEREBRAS_TIER',
  'COHERE_API_KEY',
  'COHERE_MODEL',
  'COHERE_TIER',
  'OPENAI_API_KEY',
  'OPENAI_TRANSLATION_API_KEY',
  'OPENAI_MODEL',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_MODEL',
  'XAI_API_KEY',
  'XAI_MODEL',
  'DEEPL_API_KEY',
  'DEEPL_API_URL',
  'GOOGLE_TRANSLATE_API_KEY',
  'LIT_PROVIDERS_JSON',
  'LIT_ROUTER_STRATEGY',
  'LIT_PROVIDER_COOLDOWN_MS',
  'LIT_LLM_TIMEOUT_MS',
  'GITHUB_TOKEN',
];

function clearRouterEnv() {
  for (const key of ENV_KEYS) {
    delete process.env[key];
  }
}

beforeEach(() => {
  clearRouterEnv();
  resetConfigCache();
  resetRouterState();
});

afterEach(() => {
  vi.restoreAllMocks();
  clearRouterEnv();
  resetConfigCache();
  resetRouterState();
});

describe('providerRouter', () => {
  it('loads all configured non-Chinese providers with expected default tiers and no github_models', () => {
    process.env.GROQ_API_KEY = 'gsk_test';
    process.env.HF_TOKEN = 'hf_test';
    process.env.CEREBRAS_API_KEY = 'cer_test';
    process.env.COHERE_API_KEY = 'coh_test';
    process.env.OPENAI_API_KEY = 'sk_test';
    process.env.ANTHROPIC_API_KEY = 'ant_test';
    process.env.XAI_API_KEY = 'xai_test';
    process.env.DEEPL_API_KEY = 'deepl_test';
    process.env.GITHUB_TOKEN = 'ghp_ignored';

    const reg = loadProviderRegistry();
    const byId = Object.fromEntries(reg.map(p => [p.id, p]));

    expect(byId.groq.tier).toBe('free');
    expect(byId.huggingface.tier).toBe('free');
    expect(byId.huggingface.baseUrl).toBe('https://router.huggingface.co/v1');
    expect(byId.cerebras.tier).toBe('trial');
    expect(byId.cohere.tier).toBe('trial');
    expect(byId.openai.tier).toBe('paid');
    expect(byId.anthropic.tier).toBe('paid');
    expect(byId.anthropic.kind).toBe('anthropic');
    expect(byId.xai.tier).toBe('paid');
    expect(byId.deepl.kind).toBe('deepl');
    expect(byId['github_models']).toBeUndefined();
  });

  it('Gate #1: filters out Chinese models and hosts during loadProviderRegistry', () => {
    process.env.OPENROUTER_API_KEY = 'or_test';
    process.env.OPENROUTER_MODEL = 'deepseek/deepseek-chat:free';
    process.env.OLLAMA_BASE_URL = 'http://localhost:11434/v1';
    process.env.OLLAMA_MODEL = 'qwen2.5:7b';
    process.env.GROQ_API_KEY = 'gsk_test';
    process.env.LIT_PROVIDERS_JSON = JSON.stringify([
      {
        id: 'custom-cn',
        kind: 'openai_compatible',
        tier: 'free',
        priority: 1,
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'ds_key',
        model: 'custom-model',
      },
      {
        id: 'github_models',
        kind: 'openai_compatible',
        tier: 'free',
        priority: 2,
        baseUrl: 'https://models.inference.ai.azure.com',
        apiKey: 'gh_key',
        model: 'gpt-4o',
      },
    ]);

    const reg = loadProviderRegistry();
    expect(reg.map(p => p.id)).toEqual(['groq']);

    const health = getRouterHealthSummary();
    expect(health.blocked_count).toBe(3);
    expect(health.total_configured).toBe(1);
  });

  it('Gate #2: throws ProviderPolicyError when preferredProvider or override targets a Chinese model', async () => {
    process.env.GROQ_API_KEY = 'gsk_test';

    await expect(
      dispatchTranslationLlm({
        task: 'analyze',
        systemInstruction: 'sys',
        userContent: 'user',
        preferredProvider: 'deepseek/deepseek-chat:free',
      })
    ).rejects.toThrow(ProviderPolicyError);

    await expect(
      dispatchTranslationLlm({
        task: 'analyze',
        systemInstruction: 'sys',
        userContent: 'user',
        preferredProvider: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
      })
    ).rejects.toThrow(ProviderPolicyError);

    await expect(
      dispatchTranslationLlm({
        task: 'analyze',
        systemInstruction: 'sys',
        userContent: 'user',
        providersOverride: [
          {
            id: 'openrouter',
            kind: 'openai_compatible',
            tier: 'free',
            priority: 1,
            baseUrl: 'https://openrouter.ai/api/v1',
            apiKey: 'k',
            model: 'qwen/qwen-2.5-72b-instruct:free',
            enabled: true,
          },
        ],
      })
    ).rejects.toThrow(ProviderPolicyError);
  });

  it('follows free -> trial -> paid fallback order in free_first strategy and applies cooldown', async () => {
    process.env.LIT_ROUTER_STRATEGY = 'free_first';
    process.env.GROQ_API_KEY = 'gsk_test';
    process.env.CEREBRAS_API_KEY = 'cer_test';
    process.env.OPENAI_API_KEY = 'sk_test';

    const calledUrls: string[] = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
      const u = String(url);
      calledUrls.push(u);
      if (u.includes('api.groq.com')) {
        return new Response('Rate limited', { status: 429 });
      }
      if (u.includes('api.cerebras.ai')) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: '```json\n{"ok":true,"source":"cerebras"}\n```' } }],
            usage: { total_tokens: 42 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('Should not reach OpenAI', { status: 500 });
    });

    const result = await dispatchTranslationLlm<{ ok: boolean; source: string }>({
      task: 'analyze',
      systemInstruction: 'Analyze',
      userContent: 'Test',
    });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(calledUrls[0]).toContain('api.groq.com');
    expect(calledUrls[1]).toContain('api.cerebras.ai');
    expect(result?.provider).toBe('cerebras');
    expect(result?.tier).toBe('trial');
    expect(result?.data).toEqual({ ok: true, source: 'cerebras' });
    expect(result?.usageTokens).toBe(42);
    expect(isProviderInCooldown('groq')).toBe(true);

    // Second call skips cooled-down groq completely and goes straight to cerebras
    calledUrls.length = 0;
    const second = await dispatchTranslationLlm({
      task: 'analyze',
      systemInstruction: 'Analyze',
      userContent: 'Test 2',
    });
    expect(calledUrls).toHaveLength(1);
    expect(calledUrls[0]).toContain('api.cerebras.ai');
    expect(second?.provider).toBe('cerebras');
  });

  it('follows paid -> trial -> free order in paid_first strategy and supports Anthropic adapter', async () => {
    process.env.LIT_ROUTER_STRATEGY = 'paid_first';
    process.env.GROQ_API_KEY = 'gsk_test';
    process.env.CEREBRAS_API_KEY = 'cer_test';
    process.env.ANTHROPIC_API_KEY = 'ant_test';

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const u = String(url);
      expect(u).toBe('https://api.anthropic.com/v1/messages');
      const headers = init?.headers as Record<string, string>;
      expect(headers['x-api-key']).toBe('ant_test');
      expect(headers['anthropic-version']).toBe('2023-06-01');
      return new Response(
        JSON.stringify({
          content: [{ type: 'text', text: '{"verdict":"Meaning preserved","score":98}' }],
          usage: { input_tokens: 20, output_tokens: 15 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const res = await dispatchTranslationLlm({
      task: 'compare',
      systemInstruction: 'Compare',
      userContent: 'Source vs Target',
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(res?.provider).toBe('anthropic');
    expect(res?.tier).toBe('paid');
    expect(res?.usageTokens).toBe(35);
    expect(res?.data).toEqual({ verdict: 'Meaning preserved', score: 98 });
  });

  it('rotates providers under round_robin strategy', async () => {
    process.env.LIT_ROUTER_STRATEGY = 'round_robin';
    process.env.GROQ_API_KEY = 'gsk_test';
    process.env.MISTRAL_API_KEY = 'mis_test';

    vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
      const u = String(url);
      const id = u.includes('groq') ? 'groq' : 'mistral';
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ provider: id }) } }],
        }),
        { status: 200 }
      );
    });

    const first = await dispatchTranslationLlm({
      task: 'analyze',
      systemInstruction: 's',
      userContent: 'u',
    });
    const second = await dispatchTranslationLlm({
      task: 'analyze',
      systemInstruction: 's',
      userContent: 'u',
    });

    expect(first?.provider).toBe('groq');
    expect(second?.provider).toBe('mistral');
  });

  it('retries without response_format if OpenAI-compatible provider rejects json_object with 400', async () => {
    process.env.HF_TOKEN = 'hf_test';
    let callCount = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      callCount++;
      const body = JSON.parse(String(init?.body));
      if (callCount === 1) {
        expect(body.response_format).toEqual({ type: 'json_object' });
        return new Response('response_format json_object is not supported for this model', { status: 400 });
      }
      expect(body.response_format).toBeUndefined();
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Here is the result:\n{"found": false, "items": []}' } }],
        }),
        { status: 200 }
      );
    });

    const res = await dispatchTranslationLlm({
      task: 'analyze',
      systemInstruction: 's',
      userContent: 'u',
    });

    expect(callCount).toBe(2);
    expect(res?.provider).toBe('huggingface');
    expect(res?.data).toEqual({ found: false, items: [] });
  });

  it('returns null with fallbackReason when all providers fail or time out', async () => {
    process.env.GROQ_API_KEY = 'gsk_test';
    process.env.LIT_LLM_TIMEOUT_MS = '500';

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      expect(init?.signal).toBeDefined();
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    });

    const outcome = await dispatchTranslationLlmDetailed({
      task: 'analyze',
      systemInstruction: 's',
      userContent: 'u',
      timeoutMs: 100,
    });

    expect(outcome.result).toBeNull();
    expect(outcome.attempts).toHaveLength(1);
    expect(outcome.attempts[0].status).toBe('failed');
    expect(outcome.fallbackReason).toContain('aborted');
  });

  it('supports DeepL NMT baseline via translateWithNmt', async () => {
    process.env.DEEPL_API_KEY = 'deepl_secret';
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ translations: [{ text: 'I will go if I can' }] }), { status: 200 })
    );

    const nmt = await translateWithNmt('行けたら行く', 'en');
    expect(nmt).toEqual({
      translatedText: 'I will go if I can',
      provider: 'deepl',
      tier: 'free',
    });
  });

  it('safely extracts JSON from fenced and prose-wrapped outputs', () => {
    expect(safeJsonParse('```json\n{"a":1,"b":[2,]}\n```')).toEqual({ a: 1, b: [2] });
    expect(safeJsonParse('Sure! Here is the JSON:\n{"hello":"world"}\nDone.')).toEqual({ hello: 'world' });
    expect(safeJsonParse('not json at all', { fallback: true })).toEqual({ fallback: true });
  });
});
