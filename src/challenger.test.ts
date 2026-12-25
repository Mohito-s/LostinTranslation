import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Express } from 'express';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import request from 'supertest';

const originalCwd = process.cwd();
const originalEnv = { ...process.env };

let tempDir: string;
let app: Express;
let configModule: typeof import('./lib/config');
let rateLimitModule: typeof import('./lib/rateLimit');
let routerModule: typeof import('./lib/providerRouter');
let policyModule: typeof import('./lib/modelPolicy');
let analyzeModule: typeof import('./lib/analyze');
let enhanceModule: typeof import('./lib/enhance');

const ENV_CLEANUP_KEYS = [
  'DATABASE_URL',
  'POSTGRES_URL',
  'SEED_DEMO_KEYS',
  'GEMINI_API_KEY',
  'GEMINI_MODEL',
  'GROQ_API_KEY',
  'OPENROUTER_API_KEY',
  'OPENAI_API_KEY',
  'HF_TOKEN',
  'LIT_PROVIDERS_JSON',
  'LIT_ALICE_TIMEOUT_MS',
  'RATE_LIMIT_FREE_IP',
  'RATE_LIMIT_FREE_KEY',
  'RATE_LIMIT_PAID_KEY',
];

describe('Gate 2 Challenger Regression & Adversarial Probes', () => {
  beforeEach(async () => {
    vi.resetModules();
    process.env = { ...originalEnv };
    for (const key of ENV_CLEANUP_KEYS) {
      delete process.env[key];
    }
    process.env.NODE_ENV = 'test';

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lit-challenger-'));
    process.chdir(tempDir);

    configModule = await import('./lib/config');
    rateLimitModule = await import('./lib/rateLimit');
    routerModule = await import('./lib/providerRouter');
    policyModule = await import('./lib/modelPolicy');
    analyzeModule = await import('./lib/analyze');
    enhanceModule = await import('./lib/enhance');
    const serverModule = await import('../server');

    configModule.resetConfigCache();
    rateLimitModule.resetRateLimitState();
    routerModule.resetRouterState();
    app = await serverModule.createApp();
  });

  afterEach(() => {
    process.chdir(originalCwd);
    fs.rmSync(tempDir, { recursive: true, force: true });
    process.env = { ...originalEnv };
    configModule.resetConfigCache();
    rateLimitModule.resetRateLimitState();
    routerModule.resetRouterState();
  });

  describe('1. Chinese-model policy & router bypasses', () => {
    it('blocks tricky mixed-case, slash-prefixed, unseparated, and GLM-Z1 Chinese model variants', () => {
      const variants = [
        'DeepSeek-V3',
        'QWEN2.5-72B',
        'openrouter/deepseek/deepseek-r1:free',
        'hf:Qwen/Qwen3-32B',
        'accounts/fireworks/models/qwen2p5-72b-instruct',
        'GLM-Z1-32B',
        'THUDM/GLM-Z1-9B',
        'deepseekv3',
        'deepseekr1',
        'qwenmax',
        'qwencoder',
        'bigmodel-flash',
      ];

      for (const model of variants) {
        const res = policyModule.isChineseModelOrProvider({ model });
        expect(res.blocked, `Expected model "${model}" to be blocked`).toBe(true);
      }
    });

    it('blocks Chinese-origin host URLs even when passed as preferredProvider', async () => {
      await expect(
        analyzeModule.analyzeText('Да нет наверное', 'en', {
          preferredProvider: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
        })
      ).rejects.toThrow(policyModule.ProviderPolicyError);

      await expect(
        enhanceModule.enhancePrompt('Translate politely', 'Да нет наверное', {
          preferredProvider: 'https://api.moonshot.ai/v1',
        })
      ).rejects.toThrow(policyModule.ProviderPolicyError);
    });
  });

  describe('2. Concurrency & rate-limit race protection', () => {
    it('enforces RATE_LIMIT_FREE_IP=5 strictly under 15 concurrent Promise.all requests', async () => {
      process.env.RATE_LIMIT_FREE_IP = '5';
      configModule.resetConfigCache();

      const responses = await Promise.all(
        Array.from({ length: 15 }, (_, i) =>
          request(app)
            .post('/api/analyze')
            .set('X-Forwarded-For', '198.51.100.77')
            .send({ text: `Да нет наверное ${i}`, target_language: 'en' })
        )
      );

      const okCount = responses.filter(r => r.status === 200).length;
      const rlCount = responses.filter(r => r.status === 429).length;
      expect(okCount).toBe(5);
      expect(rlCount).toBe(10);
    });
  });

  describe('3. MultiSymbiosis boundary & malformed input probes', () => {
    it('Alice handles empty body, >1024-char truncation, and >1600ms slow upstream timeout cleanly', async () => {
      const emptyRes = await request(app).post('/api/integrations/alice').send({});
      expect(emptyRes.status).toBe(200);
      expect(emptyRes.body.version).toBe('1.0');
      expect(emptyRes.body.response.text.length).toBeGreaterThan(0);

      const hugeText = 'Очень длинная фраза для проверки лимита Алисы '.repeat(40);
      const hugeRes = await request(app)
        .post('/api/integrations/alice')
        .send({
          session: { new: false, session_id: 's-huge', message_id: 1, user_id: 'u-huge' },
          request: { command: hugeText, original_utterance: hugeText, type: 'SimpleUtterance' },
          version: '1.0',
        });
      expect(hugeRes.status).toBe(200);
      expect(hugeRes.body.response.text.length).toBeLessThanOrEqual(1024);
      expect(hugeRes.body.response.tts.length).toBeLessThanOrEqual(900);

      const slowServer = http.createServer((_req, res) => {
        setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ choices: [{ message: { content: '{}' } }] }));
        }, 2500);
      });
      await new Promise<void>(resolve => slowServer.listen(0, '127.0.0.1', resolve));
      const port = (slowServer.address() as any).port;

      process.env.LIT_PROVIDERS_JSON = JSON.stringify([
        {
          id: 'slow-upstream',
          kind: 'openai_compatible',
          tier: 'free',
          priority: 1,
          baseUrl: `http://127.0.0.1:${port}/v1`,
          apiKey: 'sk-slow',
          model: 'gpt-4o-mini',
        },
      ]);
      process.env.LIT_ALICE_TIMEOUT_MS = '1600';
      configModule.resetConfigCache();
      routerModule.resetRouterState();

      try {
        const t0 = Date.now();
        const slowRes = await request(app)
          .post('/api/integrations/alice')
          .send({
            session: { new: false, session_id: 's-slow', message_id: 2, user_id: 'u-slow' },
            request: { command: 'разбери да нет наверное', original_utterance: 'разбери да нет наверное' },
            version: '1.0',
          });
        const elapsed = Date.now() - t0;
        expect(slowRes.status).toBe(200);
        expect(elapsed).toBeLessThan(2200);
        expect(slowRes.body.response.text.length).toBeGreaterThan(0);
      } finally {
        await new Promise<void>(resolve => slowServer.close(() => resolve()));
      }
    });

    it('Alice ButtonPressed with invalid or empty payload falls back to help/welcome instead of analyzing ""', async () => {
      const invalidActionRes = await request(app)
        .post('/api/integrations/alice')
        .send({
          session: { new: false, session_id: 's-btn', message_id: 3, user_id: 'u-btn' },
          request: {
            type: 'ButtonPressed',
            command: '',
            original_utterance: '',
            payload: { action: 'unknown_action', foo: 123 },
          },
          version: '1.0',
        });

      expect(invalidActionRes.status).toBe(200);
      expect(invalidActionRes.body.response.text).not.toContain('Фраза «»');

      const whitespaceAnalyzeRes = await request(app)
        .post('/api/integrations/alice')
        .send({
          session: { new: false, session_id: 's-btn-2', message_id: 4, user_id: 'u-btn' },
          request: {
            type: 'ButtonPressed',
            command: '',
            original_utterance: '',
            payload: { action: 'analyze', text: '   ' },
          },
          version: '1.0',
        });

      expect(whitespaceAnalyzeRes.status).toBe(200);
      expect(whitespaceAnalyzeRes.body.response.text).not.toContain('Фраза «   »');
    });

    it('DeepSeek mode="post" scrubs nested <think> tags completely', async () => {
      const res = await request(app)
        .post('/api/integrations/deepseek/middleware')
        .send({
          mode: 'post',
          source_text: 'Привет',
          output_text: '<think>outer reasoning <think>inner reasoning</think> STILL LEAKED</think>Hello there!',
          target_language: 'en',
        });

      expect(res.status).toBe(200);
      expect(res.body.cleaned_text).toBe('Hello there!');
      expect(res.body.cleaned_text).not.toContain('</think>');
      expect(res.body.think_blocks_removed).toBeGreaterThanOrEqual(1);
    });

    it('DeepSeek mode="post" catches subtle CJK punctuation & Ext-A leaks without false-flagging target_language="zh"', async () => {
      const punctRes = await request(app)
        .post('/api/integrations/deepseek/middleware')
        .send({
          mode: 'post',
          source_text: 'Привет, как дела?',
          output_text: 'Hello，how are you。',
          target_language: 'en',
        });
      expect(punctRes.status).toBe(200);
      expect(punctRes.body.cjk_leakage.detected).toBe(true);
      expect(punctRes.body.artifacts_detected).toBe(true);

      const extARes = await request(app)
        .post('/api/integrations/deepseek/middleware')
        .send({
          mode: 'post',
          source_text: 'Привет',
          output_text: 'Hello 㐀 world',
          target_language: 'en',
        });
      expect(extARes.status).toBe(200);
      expect(extARes.body.cjk_leakage.detected).toBe(true);

      const zhRes = await request(app)
        .post('/api/integrations/deepseek/middleware')
        .send({
          mode: 'post',
          source_text: 'Привет, мир!',
          output_text: '你好，世界！',
          target_language: 'zh',
        });
      expect(zhRes.status).toBe(200);
      expect(zhRes.body.cjk_leakage.detected).toBe(false);
      expect(zhRes.body.artifacts_detected).toBe(false);

      const placeholderRes = await request(app)
        .post('/api/integrations/deepseek/middleware')
        .send({
          mode: 'post',
          source_text: 'У вас {{count}} новых сообщений',
          output_text: 'You have {count} new messages',
          target_language: 'en',
        });
      expect(placeholderRes.status).toBe(200);
      expect(placeholderRes.body.placeholder_check.ok).toBe(false);
      expect(placeholderRes.body.artifacts_detected).toBe(true);
    });

    it('Claude MCP Streamable HTTP handles initialize + tools/call, and Gemini rejects unknown tool with 404', async () => {
      const initRes = await request(app)
        .post('/api/integrations/claude/mcp')
        .set('Accept', 'application/json, text/event-stream')
        .send({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'challenger-test', version: '1.0.0' },
          },
        });
      expect(initRes.status).toBe(200);
      expect(initRes.body?.result?.serverInfo?.name).toBe('lost-in-translation');

      const callRes = await request(app)
        .post('/api/integrations/claude/mcp')
        .set('Accept', 'application/json, text/event-stream')
        .send({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'lit_analyze_nuances',
            arguments: { text: 'Да нет наверное', target_language: 'en' },
          },
        });
      expect(callRes.status).toBe(200);
      expect(Array.isArray(callRes.body?.result?.content)).toBe(true);

      const geminiUnknown = await request(app)
        .post('/api/integrations/gemini/function-call')
        .send({ name: 'nonexistent_tool', args: {} });
      expect(geminiUnknown.status).toBe(404);
      expect(typeof geminiUnknown.body?.error).toBe('string');
    });
  });

  describe('4. Auth & security edge probes', () => {
    it('returns clean 400 JSON (never HTML stack trace) for invalid JSON on /api/auth/register, /api/auth/login, and /api/keys', async () => {
      const regRes = await request(app)
        .post('/api/auth/register')
        .set('Content-Type', 'application/json')
        .send('{bad json');
      expect(regRes.status).toBe(400);
      expect(regRes.headers['content-type']).toMatch(/application\/json/);
      expect(typeof regRes.body?.error).toBe('string');
      expect(regRes.text).not.toContain('<!DOCTYPE html>');

      const loginRes = await request(app)
        .post('/api/auth/login')
        .set('Content-Type', 'application/json')
        .send('{bad json');
      expect(loginRes.status).toBe(400);
      expect(loginRes.headers['content-type']).toMatch(/application\/json/);
      expect(typeof loginRes.body?.error).toBe('string');
      expect(loginRes.text).not.toContain('<!DOCTYPE html>');

      const email = `sec-${Date.now()}@example.com`;
      await request(app).post('/api/auth/register').send({ email, password: 'Password123!' });
      const auth = await request(app).post('/api/auth/login').send({ email, password: 'Password123!' });

      const keysRes = await request(app)
        .post('/api/keys')
        .set('Authorization', `Bearer ${auth.body.token}`)
        .set('Content-Type', 'application/json')
        .send('{bad json');
      expect(keysRes.status).toBe(400);
      expect(keysRes.headers['content-type']).toMatch(/application\/json/);
      expect(typeof keysRes.body?.error).toBe('string');
      expect(keysRes.text).not.toContain('<!DOCTYPE html>');
    });

    it('GET /api/health never leaks raw API keys', async () => {
      process.env.GEMINI_API_KEY = 'AIzaSySECRET_TEST_GEMINI_KEY';
      process.env.GROQ_API_KEY = 'gsk_SECRET_TEST_GROQ_KEY';
      process.env.OPENAI_API_KEY = 'sk-proj-SECRET_TEST_OPENAI_KEY';
      process.env.LIT_PROVIDERS_JSON = JSON.stringify([
        {
          id: 'custom-probe',
          kind: 'openai_compatible',
          tier: 'free',
          priority: 5,
          baseUrl: 'https://example.com/v1',
          apiKey: 'sk-SECRET-CUSTOM-KEY',
          model: 'llama-3.3-70b',
        },
      ]);

      const healthRes = await request(app).get('/api/health');
      expect(healthRes.status).toBe(200);
      const serialized = JSON.stringify(healthRes.body);
      expect(serialized).not.toContain('AIzaSySECRET_TEST_GEMINI_KEY');
      expect(serialized).not.toContain('gsk_SECRET_TEST_GROQ_KEY');
      expect(serialized).not.toContain('sk-proj-SECRET_TEST_OPENAI_KEY');
      expect(serialized).not.toContain('sk-SECRET-CUSTOM-KEY');
    });
  });
});
