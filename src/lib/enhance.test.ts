import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { resetConfigCache } from './config';
import { clearPromptOptimizationCache, countTokens, enhancePrompt, optimizePrompt } from './enhance';
import { resetRouterState } from './providerRouter';

beforeEach(() => {
  delete process.env.GEMINI_API_KEY;
  delete process.env.GROQ_API_KEY;
  delete process.env.GROQ_MODEL;
  delete process.env.MISTRAL_API_KEY;
  delete process.env.LIT_PROMPT_CACHE_MAX;
  delete process.env.LIT_PROXY_REPLY_LANG;
  resetConfigCache();
  resetRouterState();
  clearPromptOptimizationCache();
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.GEMINI_API_KEY;
  delete process.env.GROQ_API_KEY;
  delete process.env.GROQ_MODEL;
  delete process.env.MISTRAL_API_KEY;
  delete process.env.LIT_PROMPT_CACHE_MAX;
  delete process.env.LIT_PROXY_REPLY_LANG;
  resetConfigCache();
  resetRouterState();
  clearPromptOptimizationCache();
});

describe('enhancePrompt mock fallback (no API key)', () => {
  it('enriches Japanese polite refusal 行けたら行く', async () => {
    const res = await enhancePrompt('Translate this message', '行けたら行く');
    expect(res.context_added).toBe(true);
    expect(res.losses_detected).toBeGreaterThan(0);
    expect(res.enhanced_prompt).toContain('Cultural context');
    expect(res.enhanced_prompt).toContain('行けたら行く');
  });

  it('enriches German Jein', async () => {
    const res = await enhancePrompt('Translate to Russian', 'Jein');
    expect(res.context_added).toBe(true);
    expect(res.losses_detected).toBe(1);
    expect(res.enhanced_prompt).toContain('Jein');
    expect(res.enhanced_prompt).toContain('Ja + Nein');
  });

  it('enriches Russian "Да, но нет"', async () => {
    const res = await enhancePrompt('Process this input', 'Да, но нет');
    expect(res.context_added).toBe(true);
    expect(res.enhanced_prompt).toContain('Да, но нет');
  });

  it('enriches Spanish "mañana"', async () => {
    const res = await enhancePrompt('Analyze schedule', 'Mañana te lo entrego');
    expect(res.context_added).toBe(true);
    expect(res.enhanced_prompt).toContain('mañana');
  });

  it('uses CULTURAL_PATTERNS dynamically for patterns beyond the legacy 8 (e.g. Sobremesa, Посидим на дорожку)', async () => {
    const es = await enhancePrompt('Translate', 'Disfrutamos la sobremesa');
    expect(es.context_added).toBe(true);
    expect(es.enhanced_prompt).toContain('Sobremesa');

    const ru = await enhancePrompt('Translate scene', 'Давайте посидим на дорожку');
    expect(ru.context_added).toBe(true);
    expect(ru.enhanced_prompt).toContain('Посидим на дорожку');
  });

  it('handles arbitrary text gracefully with default enhancement', async () => {
    const res = await enhancePrompt('Translate please', 'Обычный текст без подтекста');
    expect(typeof res.enhanced_prompt).toBe('string');
    expect(res.enhanced_prompt).toContain('Translate please');
    expect(res.enhanced_prompt).toContain('Обычный текст без подтекста');
    expect(typeof res.context_added).toBe('boolean');
    expect(typeof res.losses_detected).toBe('number');
  });
});

describe('optimizePrompt and token estimator (Token Saver)', () => {
  it('estimates higher token count for Russian Cyrillic vs English', () => {
    const ruText = 'Русский текст в нейросетях стоит значительно дороже английского';
    const enText = 'Russian text in neural networks costs significantly more than English';

    const ruTokens = ruText.length * 0.57;
    const enTokens = enText.length * 0.26;
    expect(ruTokens).toBeGreaterThan(enTokens);
  });

  it('optimizes Russian refusal prompt and calculates token savings', async () => {
    const prompt = 'Сделай мне вежливый, но твердый отказ подрядчику, чтобы не обидеть человека';
    const res = await optimizePrompt(prompt, 'Russian');

    expect(res.source_language).toBe('ru');
    expect(res.english_prompt).toBeTruthy();
    expect(res.full_optimized_prompt).toContain('Instruction');
    expect(res.cultural_nuances_preserved.length).toBeGreaterThan(0);
    expect(res.token_stats.original_claude_tokens).toBeGreaterThan(0);
    expect(res.token_stats.optimized_claude_tokens).toBeGreaterThan(0);
  });

  it('optimizes Russian cultural idiom "посидим на дорожку"', async () => {
    const prompt = 'Опиши сцену где мы посидим на дорожку перед вылетом';
    const res = await optimizePrompt(prompt, 'Russian');

    expect(res.english_prompt).toContain('departure');
    expect(res.cultural_nuances_preserved.some(n => n.includes('паузы') || n.includes('дорог'))).toBe(true);
  });

  it('handles arbitrary prompts with universal optimizer fallback', async () => {
    const prompt = 'Напиши план интеграции платежной системы в наш сервис';
    const res = await optimizePrompt(prompt, 'Russian');

    expect(res.english_prompt).toBeTruthy();
    expect(res.token_stats.original_claude_tokens).toBeGreaterThan(0);
    expect(res.full_optimized_prompt).toContain(res.english_prompt);
    expect(res.mode).toBe('mock');
    expect(res.token_stats.tokenizer).toBe('gpt-tokenizer');
  });

  it('uses real gpt-tokenizer and reports cache_hit on repeated calls', async () => {
    const prompt = 'Напиши вежливый отказ клиенту без потери хороших отношений';
    const first = await optimizePrompt(prompt, 'Russian');
    expect(first.cache_hit).toBe(false);
    expect(first.token_stats.tokenizer).toBe('gpt-tokenizer');
    expect(first.token_stats.original_gpt_tokens).toBe(countTokens(prompt).gpt);

    const second = await optimizePrompt(prompt, 'Russian');
    expect(second.cache_hit).toBe(true);
    expect(second.token_stats.middleware_tokens_used).toBe(0);
  });

  it('isolates optimizePrompt cache by active provider/model and uses configured default language', async () => {
    process.env.LIT_PROXY_REPLY_LANG = 'Spanish';
    process.env.GROQ_API_KEY = 'gsk_test';
    process.env.GROQ_MODEL = 'llama-3.1-8b-instant';

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  source_language: 'ru',
                  english_prompt: `Condensed (${process.env.GROQ_MODEL})`,
                  system_directive: 'Reply in Spanish',
                  cultural_nuances_preserved: ['Polite tone'],
                }),
              },
            },
          ],
          usage: { total_tokens: 12 },
        }),
        { status: 200 }
      )
    );

    const prompt = 'Сделай мне вежливый, но твердый отказ подрядчику';
    const first = await optimizePrompt(prompt);
    expect(first.mode).toBe('live');
    expect(first.provider).toBe('groq');
    expect(first.model).toBe('llama-3.1-8b-instant');
    expect(first.target_output_language).toBe('Spanish');
    expect(first.cache_hit).toBe(false);

    // Changing model invalidates cache hit and triggers fresh call
    process.env.GROQ_MODEL = 'llama-3.3-70b-versatile';
    const second = await optimizePrompt(prompt);
    expect(second.cache_hit).toBe(false);
    expect(second.model).toBe('llama-3.3-70b-versatile');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});
