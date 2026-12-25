import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { analyzeText, compareTranslation } from './analyze';
import { resetConfigCache } from './config';
import { ProviderPolicyError } from './modelPolicy';
import { resetRouterState } from './providerRouter';

beforeEach(() => {
  delete process.env.GEMINI_API_KEY;
  delete process.env.GROQ_API_KEY;
  delete process.env.OPENAI_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  resetConfigCache();
  resetRouterState();
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.GEMINI_API_KEY;
  delete process.env.GROQ_API_KEY;
  delete process.env.OPENAI_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  resetConfigCache();
  resetRouterState();
});

describe('analyzeText mock fallback (no API key)', () => {
  it('detects Japanese polite refusal 行けたら行く', async () => {
    const res = await analyzeText('行けたら行く', 'en');
    expect(res.found).toBe(true);
    expect(res.items.length).toBeGreaterThan(0);
    expect(res.items[0].fragment).toContain('行けたら行く');
  });

  it('detects German Jein', async () => {
    const res = await analyzeText('Jein', 'en');
    expect(res.found).toBe(true);
    expect(res.items[0].fragment).toContain('Jein');
  });

  it('detects Russian "Да, но нет"', async () => {
    const res = await analyzeText('Да, но нет', 'en');
    expect(res.found).toBe(true);
    expect(res.items.length).toBeGreaterThan(0);
  });

  it('detects Spanish "mañana"', async () => {
    const res = await analyzeText('Mañana te lo mando', 'en');
    expect(res.found).toBe(true);
  });

  it('returns a well-formed response for arbitrary text', async () => {
    const res = await analyzeText('Привет как дела', 'en');
    expect(res.original).toBe('Привет как дела');
    expect(Array.isArray(res.items)).toBe(true);
    expect(typeof res.literal_translation).toBe('string');
  });
});

describe('compareTranslation mock fallback (no API key)', () => {
  it('flags a literal translation of Japanese polite refusal', async () => {
    const res = await compareTranslation('行けたら行く', 'I will go if I can');
    expect(res.score).not.toBeNull();
    expect(res.score!).toBeLessThan(70);
    expect(res.issues.length).toBeGreaterThan(0);
    expect(res.issues[0].severity).toBe('high');
  });

  it('approves a translation that preserves the meaning', async () => {
    const res = await compareTranslation('行けたら行く', "I probably won't be able to make it");
    expect(res.issues.length).toBe(0);
    expect(res.score).toBe(100);
    expect(res.verdict).toBe('Meaning preserved');
  });

  it('flags Russian "Да, но нет" rendered as "yes, but no"', async () => {
    const res = await compareTranslation('Да, но нет', 'Yes, but no');
    expect(res.issues.length).toBeGreaterThan(0);
  });

  it('returns an unverifiable result for unknown source text', async () => {
    const res = await compareTranslation('Hello world', 'Привет мир');
    expect(res.score).toBeNull();
    expect(res.issues.length).toBe(0);
  });
});

describe('analyze & compare via multi-provider router', () => {
  it('routes analyzeText through non-Chinese provider and attaches provider metadata', async () => {
    process.env.GROQ_API_KEY = 'gsk_test';
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  literal_translation: 'We will sit on the road',
                  found: true,
                  items: [
                    {
                      fragment: 'Посидим на дорожку',
                      short: 'Pre-departure quiet ritual',
                      explanation: 'Traditional Russian pause before travel.',
                      alternative: 'Let us sit quietly for a moment before we head out',
                    },
                  ],
                }),
              },
            },
          ],
          usage: { total_tokens: 88 },
        }),
        { status: 200 }
      )
    );

    const res = await analyzeText('Посидим на дорожку', 'en');
    expect(res.mode).toBe('live');
    expect(res.provider).toBe('groq');
    expect(res.model).toBe('llama-3.3-70b-versatile');
    expect(res.provider_tier).toBe('free');
    expect(res.found).toBe(true);
    expect(res.items[0].fragment).toBe('Посидим на дорожку');
  });

  it('routes compareTranslation through router and falls back to mock with reason on failure', async () => {
    process.env.GROQ_API_KEY = 'gsk_test';
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('Upstream error', { status: 503 }));

    const res = await compareTranslation('行けたら行く', 'I will go if I can', 'en');
    expect(res.mode).toBe('mock');
    expect(res.fallback_reason).toContain('503');
    expect(res.issues.length).toBeGreaterThan(0);
  });

  it('rejects explicit Chinese preferredProvider via ProviderPolicyError', async () => {
    await expect(
      analyzeText('Да, но нет', 'en', { preferredProvider: 'deepseek' })
    ).rejects.toThrow(ProviderPolicyError);
  });
});
