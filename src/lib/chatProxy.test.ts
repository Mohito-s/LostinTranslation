import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { processChatCompletion, shouldOptimizeMessage } from './chatProxy';
import { clearPromptOptimizationCache } from './enhance';

beforeEach(() => {
  delete process.env.OPENAI_API_KEY;
  delete process.env.UPSTREAM_BASE_URL;
  delete process.env.UPSTREAM_API_KEY;
  delete process.env.GEMINI_API_KEY;
  delete process.env.LIT_MIN_OPTIMIZE_CHARS;
  clearPromptOptimizationCache();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('chatProxy (OpenAI Drop-in Proxy)', () => {
  it('throws error if messages array is missing or empty', async () => {
    // @ts-expect-error testing invalid payload
    await expect(processChatCompletion({})).rejects.toThrow('Messages array is required');
    await expect(processChatCompletion({ messages: [] })).rejects.toThrow('Messages array is required');
  });

  it('processes user message, optimizes tokens and returns OpenAI compatible response', async () => {
    const res = await processChatCompletion({
      model: 'gpt-4o',
      messages: [
        { role: 'user', content: 'Сделай мне вежливый, но твердый отказ подрядчику, чтобы не обидеть человека и не сжечь мосты' }
      ]
    });

    expect(res.completion.object).toBe('chat.completion');
    expect(res.completion.id).toMatch(/^chatcmpl-/);
    expect(res.completion.model).toBe('gpt-4o');
    expect(res.completion.choices).toHaveLength(1);
    expect(res.completion.choices[0].message.role).toBe('assistant');
    expect(res.completion.choices[0].message.content).toBeTruthy();
    expect(res.completion.usage.prompt_tokens).toBeGreaterThan(0);
    expect(res.completion.usage.completion_tokens).toBeGreaterThan(0);

    // Check LIT Bridge enrichment metadata
    expect(res.optimized).toBeTruthy();
    expect(res.completion.lit_bridge).toBeDefined();
    expect(res.completion.lit_bridge?.tokens_saved).toBeGreaterThan(0);
    expect(res.completion.lit_bridge?.saved_percent).toBeGreaterThan(0);
    expect(res.completion.lit_bridge?.cultural_nuances.length).toBeGreaterThan(0);
  });

  it('handles multi-turn conversation and targets the last user message', async () => {
    const res = await processChatCompletion({
      messages: [
        { role: 'system', content: 'You are an executive assistant.' },
        { role: 'user', content: 'Привет' },
        { role: 'assistant', content: 'Здравствуйте! Чем могу помочь?' },
        { role: 'user', content: 'Напиши надежный модуль авторизации с хешированием паролей по уму, сессионными токенами, валидацией всех полей и защитой от перебора. Без заглушек, чисто и на совесть.' }
      ]
    });

    expect(res.completion.choices[0].message.content).toBeTruthy();
    expect(res.completion.lit_bridge?.tokens_saved).toBeGreaterThan(20);
    expect(res.completion.lit_bridge?.saved_percent).toBeGreaterThan(30);
    expect(res.mode).toBe('mock');
    expect(res.bypassed).toBe(false);
  });

  it('bypasses short, English, or code-heavy messages without wasting an LLM call', async () => {
    expect(shouldOptimizeMessage('Привет').optimize).toBe(false);
    expect(shouldOptimizeMessage('Please refactor this TypeScript service and add full unit tests for every single helper function.').optimize).toBe(false);
    expect(shouldOptimizeMessage('{"key": "value", "items": [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]}').optimize).toBe(false);

    const shortRes = await processChatCompletion({
      messages: [{ role: 'user', content: 'Привет, как дела?' }]
    });
    expect(shortRes.bypassed).toBe(true);
    expect(shortRes.bypassReason).toBe('below_min_length');
    expect(shortRes.optimized).toBeNull();
    expect(shortRes.completion.lit_bridge?.bypassed).toBe(true);
  });

  it('forwards tools and messages to custom UPSTREAM_BASE_URL (OpenRouter / Ollama)', async () => {
    process.env.UPSTREAM_BASE_URL = 'http://localhost:11434/v1/';
    process.env.UPSTREAM_API_KEY = 'test-key';

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: 'chatcmpl-upstream-1',
          object: 'chat.completion',
          created: 1700000000,
          model: 'qwen2.5:7b',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: 'Upstream reply' },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 15, completion_tokens: 5, total_tokens: 20 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const tools = [{ type: 'function', function: { name: 'get_weather', parameters: {} } }];
    const res = await processChatCompletion({
      model: 'qwen2.5:7b',
      messages: [{ role: 'user', content: 'Check weather in Moscow right now please using the provided tool function call in JSON format.' }],
      tools,
      tool_choice: 'auto',
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('http://localhost:11434/v1/chat/completions');
    const sentBody = JSON.parse(String(init?.body));
    expect(sentBody.tools).toEqual(tools);
    expect(sentBody.tool_choice).toBe('auto');
    expect(res.mode).toBe('live');
    expect(res.completion.lit_bridge?.upstream).toBe('openai-compatible');
    expect(res.completion.choices[0].message.content).toBe('Upstream reply');
  });
});
