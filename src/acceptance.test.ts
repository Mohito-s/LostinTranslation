import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Express } from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';

const originalCwd = process.cwd();
const originalEnv = { ...process.env };

let tempDir: string;
let app: Express;
let serverModule: typeof import('../server');
let configModule: typeof import('./lib/config');
let rateLimitModule: typeof import('./lib/rateLimit');
let routerModule: typeof import('./lib/providerRouter');
let policyModule: typeof import('./lib/modelPolicy');

const ENV_CLEANUP_KEYS = [
  'DATABASE_URL',
  'POSTGRES_URL',
  'SEED_DEMO_KEYS',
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
  'OPENROUTER_TIER',
  'HF_TOKEN',
  'HF_MODEL',
  'CLOUDFLARE_API_TOKEN',
  'CLOUDFLARE_ACCOUNT_ID',
  'OLLAMA_BASE_URL',
  'OLLAMA_MODEL',
  'CEREBRAS_API_KEY',
  'CEREBRAS_MODEL',
  'CEREBRAS_TIER',
  'COHERE_API_KEY',
  'COHERE_MODEL',
  'OPENAI_API_KEY',
  'OPENAI_TRANSLATION_API_KEY',
  'OPENAI_MODEL',
  'OPENAI_TIER',
  'ANTHROPIC_API_KEY',
  'XAI_API_KEY',
  'DEEPL_API_KEY',
  'GOOGLE_TRANSLATE_API_KEY',
  'LIT_PROVIDERS_JSON',
  'LIT_ROUTER_STRATEGY',
  'LIT_PROVIDER_COOLDOWN_MS',
  'LIT_MAX_TEXT_CHARS',
  'RATE_LIMIT_FREE_IP',
  'RATE_LIMIT_FREE_KEY',
  'RATE_LIMIT_PAID_KEY',
  'RATE_LIMIT_AUTH_MAX',
  'RATE_LIMIT_AUTH_WINDOW_MS',
  'ALLOW_DEMO_OAUTH',
  'ALLOW_SELF_SERVE_PAID_KEYS',
  'UPSTREAM_BASE_URL',
  'UPSTREAM_API_KEY',
  'LIT_ALICE_TIMEOUT_MS',
  'SESSION_SECRET',
];

function clearTestEnv() {
  for (const key of ENV_CLEANUP_KEYS) {
    delete process.env[key];
  }
}

function getSchemaMaxDepth(schema: any, depth: number = 0): number {
  if (!schema || typeof schema !== 'object') return depth;
  let max = depth;
  if (schema.properties && typeof schema.properties === 'object') {
    for (const val of Object.values(schema.properties)) {
      max = Math.max(max, getSchemaMaxDepth(val, depth + 1));
    }
  }
  if (schema.items && typeof schema.items === 'object') {
    max = Math.max(max, getSchemaMaxDepth(schema.items, depth + 1));
  }
  return max;
}

function collectSchemaKeys(node: any, keys: Set<string> = new Set()): Set<string> {
  if (!node || typeof node !== 'object') return keys;
  if (Array.isArray(node)) {
    for (const item of node) collectSchemaKeys(item, keys);
    return keys;
  }
  for (const [k, v] of Object.entries(node)) {
    keys.add(k);
    collectSchemaKeys(v, keys);
  }
  return keys;
}

function collectSchemaTypes(node: any, types: string[] = []): string[] {
  if (!node || typeof node !== 'object') return types;
  if (Array.isArray(node)) {
    for (const item of node) collectSchemaTypes(item, types);
    return types;
  }
  if (typeof node.type === 'string') {
    types.push(node.type);
  }
  for (const v of Object.values(node)) {
    collectSchemaTypes(v, types);
  }
  return types;
}

async function registerAndLogin(targetApp: Express, email: string, password: string = 'secret123') {
  const reg = await request(targetApp)
    .post('/api/auth/register')
    .send({ email, password });
  expect(reg.status).toBe(201);

  const login = await request(targetApp)
    .post('/api/auth/login')
    .send({ email, password });
  expect(login.status).toBe(200);
  expect(login.body.token).toBeTruthy();
  return login.body.token as string;
}

beforeEach(async () => {
  vi.resetModules();
  process.env = { ...originalEnv };
  clearTestEnv();
  process.env.NODE_ENV = 'test';

  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lit-accept-'));
  process.chdir(tempDir);

  configModule = await import('./lib/config');
  rateLimitModule = await import('./lib/rateLimit');
  routerModule = await import('./lib/providerRouter');
  policyModule = await import('./lib/modelPolicy');
  serverModule = await import('../server');

  configModule.resetConfigCache();
  rateLimitModule.resetRateLimitState();
  routerModule.resetRouterState();
  app = await serverModule.createApp();
});

afterEach(() => {
  vi.restoreAllMocks();
  process.chdir(originalCwd);
  fs.rmSync(tempDir, { recursive: true, force: true });
  process.env = { ...originalEnv };
  configModule?.resetConfigCache();
  rateLimitModule?.resetRateLimitState();
  routerModule?.resetRouterState();
});

describe('Black-Box Acceptance Tests', () => {
  // =========================================================================
  // 1. R3 Endpoints, Validation, Security & Non-Hardcoding
  // =========================================================================
  describe('R3: Endpoints, Validation, Security & Non-Hardcoding', () => {
    it('returns 404 JSON (never 200 HTML) for unknown /api/* and /v1/* routes even in production', async () => {
      process.env.NODE_ENV = 'production';
      configModule.resetConfigCache();
      const prodApp = await serverModule.createApp();

      const apiRes = await request(prodApp).get('/api/nonexistent-route');
      expect(apiRes.status).toBe(404);
      expect(apiRes.headers['content-type']).toContain('application/json');
      expect(apiRes.body.error).toBeTruthy();

      const v1Res = await request(prodApp).post('/v1/nonexistent').send({});
      expect(v1Res.status).toBe(404);
      expect(v1Res.headers['content-type']).toContain('application/json');
      expect(v1Res.body.error?.code).toBe('not_found');
    });

    it('rejects oversized input (> LIT_MAX_TEXT_CHARS) with 400 on analyze, enhance, optimize-prompt, and deepseek/middleware', async () => {
      const token = await registerAndLogin(app, 'maxlen@example.com');
      const keyRes = await request(app)
        .post('/api/keys')
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'maxlen-key', tier: 'free' });
      expect(keyRes.status).toBe(201);
      const apiKey = keyRes.body.key as string;

      process.env.LIT_MAX_TEXT_CHARS = '120';
      configModule.resetConfigCache();

      const oversized = 'x'.repeat(121);

      const analyzeRes = await request(app)
        .post('/api/analyze')
        .send({ text: oversized });
      expect(analyzeRes.status).toBe(400);

      const enhancePromptTooLong = await request(app)
        .post('/api/enhance')
        .set('x-api-key', apiKey)
        .send({ prompt: oversized, text: 'short text' });
      expect(enhancePromptTooLong.status).toBe(400);

      const enhanceTextTooLong = await request(app)
        .post('/api/enhance')
        .set('x-api-key', apiKey)
        .send({ prompt: 'short prompt', text: oversized });
      expect(enhanceTextTooLong.status).toBe(400);

      const optRes = await request(app)
        .post('/api/optimize-prompt')
        .send({ prompt: oversized });
      expect(optRes.status).toBe(400);

      const dsPreRes = await request(app)
        .post('/api/integrations/deepseek/middleware')
        .send({ mode: 'pre', prompt: oversized });
      expect(dsPreRes.status).toBe(400);

      const dsPostRes = await request(app)
        .post('/api/integrations/deepseek/middleware')
        .send({ mode: 'post', output_text: oversized });
      expect(dsPostRes.status).toBe(400);
    });

    it('enforces persisted anonymous IP rate limits on /api/optimize-prompt and /v1/chat/completions via addUsageLog', async () => {
      process.env.RATE_LIMIT_FREE_IP = '3';
      configModule.resetConfigCache();
      rateLimitModule.resetRateLimitState();

      const r1 = await request(app)
        .post('/api/optimize-prompt')
        .send({ prompt: 'Сделай мне вежливый отказ клиенту' });
      expect(r1.status).toBe(200);
      expect(Number(r1.headers['x-ratelimit-remaining'])).toBe(2);
      expect(Number(r1.headers['x-ratelimit-remaining'])).toBeGreaterThanOrEqual(0);

      const r2 = await request(app)
        .post('/v1/chat/completions')
        .send({ messages: [{ role: 'user', content: 'Привет!' }] });
      expect(r2.status).toBe(200);
      expect(Number(r2.headers['x-ratelimit-remaining'])).toBe(1);
      expect(Number(r2.headers['x-ratelimit-remaining'])).toBeGreaterThanOrEqual(0);

      const r3 = await request(app)
        .post('/api/optimize-prompt')
        .send({ prompt: 'Поясни фразу да нет наверное' });
      expect(r3.status).toBe(200);
      expect(Number(r3.headers['x-ratelimit-remaining'])).toBe(0);
      expect(Number(r3.headers['x-ratelimit-remaining'])).toBeGreaterThanOrEqual(0);

      // 4th request exceeds limit of 3
      const r4 = await request(app)
        .post('/v1/chat/completions')
        .send({ messages: [{ role: 'user', content: 'Четвёртый запрос' }] });
      expect(r4.status).toBe(429);

      // Verify addUsageLog actually persisted anonymous IP entries to DB (not just in-memory bucket)
      const persistedDb = JSON.parse(fs.readFileSync(path.join(tempDir, 'local_db.json'), 'utf8'));
      expect(persistedDb.usageLogs).toHaveLength(3);
      expect(persistedDb.usageLogs.every((l: any) => l.apiKey === 'free' && Boolean(l.ipAddress))).toBe(true);

      // Even after clearing in-memory rate-limit grants, DB log count still triggers 429
      rateLimitModule.resetRateLimitState();
      const r5 = await request(app)
        .post('/api/optimize-prompt')
        .send({ prompt: 'После сброса памяти' });
      expect(r5.status).toBe(429);
    });

    it('returns 429 when auth rate limit is exceeded on /api/auth/register and /api/auth/login', async () => {
      process.env.RATE_LIMIT_AUTH_MAX = '2';
      configModule.resetConfigCache();
      rateLimitModule.resetRateLimitState();

      const reg1 = await request(app)
        .post('/api/auth/register')
        .send({ email: 'auth1@example.com', password: 'password123' });
      expect(reg1.status).toBe(201);

      const login1 = await request(app)
        .post('/api/auth/login')
        .send({ email: 'auth1@example.com', password: 'password123' });
      expect(login1.status).toBe(200);

      const regBlocked = await request(app)
        .post('/api/auth/register')
        .send({ email: 'auth2@example.com', password: 'password123' });
      expect(regBlocked.status).toBe(429);
      expect(regBlocked.headers['retry-after']).toBeDefined();

      const loginBlocked = await request(app)
        .post('/api/auth/login')
        .send({ email: 'auth1@example.com', password: 'password123' });
      expect(loginBlocked.status).toBe(429);
      expect(loginBlocked.headers['retry-after']).toBeDefined();
    });

    it('blocks OAuth in production without ALLOW_DEMO_OAUTH=true and blocks self-serve paid keys when ALLOW_SELF_SERVE_PAID_KEYS=false', async () => {
      process.env.SESSION_SECRET = 'acceptance-prod-session-secret';
      const token = await registerAndLogin(app, 'prodguard@example.com');

      process.env.NODE_ENV = 'production';
      delete process.env.ALLOW_DEMO_OAUTH;
      process.env.ALLOW_SELF_SERVE_PAID_KEYS = 'false';
      configModule.resetConfigCache();

      const oauthRes = await request(app)
        .post('/api/auth/oauth')
        .send({ provider: 'github' });
      expect(oauthRes.status).toBe(403);

      const paidKeyRes = await request(app)
        .post('/api/keys')
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Attempted Paid Key', tier: 'paid' });
      expect(paidKeyRes.status).toBe(403);

      // Free keys remain allowed
      const freeKeyRes = await request(app)
        .post('/api/keys')
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Allowed Free Key', tier: 'free' });
      expect(freeKeyRes.status).toBe(201);
      expect(freeKeyRes.body.tier).toBe('free');
    });

    it('escapes XML/XSS characters cleanly in GET /api/growth/badge', async () => {
      const res = await request(app)
        .get('/api/growth/badge')
        .query({
          status: '<script>alert(1)</script>',
          score: '99"onload="x',
        });

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('image/svg+xml');
      const svg = res.text || res.body?.toString('utf8') || '';
      expect(svg).not.toContain('<script>');
      expect(svg).not.toContain('"onload="');
      expect(svg).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(svg).toContain('99&quot;onload=&quot;x');
    });

    it('aggregates > 50 logs accurately in GET /api/dashboard/stats including optimize-prompt and chat-completions', async () => {
      process.env.RATE_LIMIT_FREE_KEY = '200';
      configModule.resetConfigCache();

      const token = await registerAndLogin(app, 'stats50@example.com');
      const keyRes = await request(app)
        .post('/api/keys')
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'High Volume Free Key', tier: 'free' });
      expect(keyRes.status).toBe(201);
      const apiKey = keyRes.body.key as string;

      // Send 26 optimize-prompt + 26 chat-completions = 52 logged requests (> 50)
      for (let i = 0; i < 26; i++) {
        const opt = await request(app)
          .post('/api/optimize-prompt')
          .set('x-api-key', apiKey)
          .send({ prompt: `Сделай вежливый отказ клиенту №${i}` });
        expect(opt.status).toBe(200);

        const chat = await request(app)
          .post('/v1/chat/completions')
          .set('Authorization', `Bearer ${apiKey}`)
          .send({ messages: [{ role: 'user', content: `Запрос #${i}` }] });
        expect(chat.status).toBe(200);
      }

      const stats = await request(app)
        .get('/api/dashboard/stats')
        .set('Authorization', `Bearer ${token}`);
      expect(stats.status).toBe(200);
      expect(stats.body.totalRequests).toBeGreaterThan(50);
      expect(stats.body.totalRequests).toBe(52);
      expect(stats.body.endpointsUsage['optimize-prompt']).toBe(26);
      expect(stats.body.endpointsUsage['chat-completions']).toBe(26);
      expect(stats.body.recentLogs).toHaveLength(15);
    });
  });

  // =========================================================================
  // 2. R4 Paid & Free API Router + Chinese-Model Exclusion
  // =========================================================================
  describe('R4: Paid & Free API Router + Chinese-Model Exclusion', () => {
    it('escalates free -> trial -> paid on 429/failure, exposes X-LIT-Provider/Model/Tier headers on /api/analyze, and falls back to mock if all fail', async () => {
      process.env.LIT_ROUTER_STRATEGY = 'free_first';
      process.env.GROQ_API_KEY = 'gsk_test_key';
      process.env.CEREBRAS_API_KEY = 'cer_test_key';
      process.env.OPENAI_API_KEY = 'sk_paid_test_key';
      configModule.resetConfigCache();
      routerModule.resetRouterState();

      const attemptOrder: string[] = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
        const u = String(url);
        if (u.includes('api.groq.com')) {
          attemptOrder.push('groq:free');
          return new Response('Too Many Requests', { status: 429 });
        }
        if (u.includes('api.cerebras.ai')) {
          attemptOrder.push('cerebras:trial');
          return new Response('Trial upstream unavailable', { status: 503 });
        }
        if (u.includes('api.openai.com')) {
          attemptOrder.push('openai:paid');
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      literal_translation: 'I will go if I can go',
                      found: true,
                      items: [
                        {
                          fragment: '行けたら行く',
                          short: 'Polite indirect refusal',
                          explanation: 'Japanese face-saving hedging signaling likely non-attendance.',
                          alternative: 'I probably will not be able to make it',
                        },
                      ],
                    }),
                  },
                },
              ],
              usage: { total_tokens: 77 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        throw new Error(`Unexpected URL called: ${u}`);
      });

      const paidSuccess = await request(app)
        .post('/api/analyze')
        .send({ text: '行けたら行く', target_language: 'en' });

      expect(paidSuccess.status).toBe(200);
      expect(attemptOrder).toEqual(['groq:free', 'cerebras:trial', 'openai:paid']);
      expect(paidSuccess.headers['x-lit-mode']).toBe('live');
      expect(paidSuccess.headers['x-lit-provider']).toBe('openai');
      expect(paidSuccess.headers['x-lit-model']).toBe('gpt-4o-mini');
      expect(paidSuccess.headers['x-lit-provider-tier']).toBe('paid');
      expect(paidSuccess.body.mode).toBe('live');
      expect(paidSuccess.body.provider).toBe('openai');
      expect(paidSuccess.body.provider_tier).toBe('paid');

      // Now reset cooldowns and fail all tiers -> verify mock fallback
      routerModule.resetRouterState();
      vi.restoreAllMocks();
      const allFailOrder: string[] = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
        const u = String(url);
        if (u.includes('api.groq.com')) allFailOrder.push('groq:free');
        else if (u.includes('api.cerebras.ai')) allFailOrder.push('cerebras:trial');
        else if (u.includes('api.openai.com')) allFailOrder.push('openai:paid');
        return new Response('Rate limited / failed', { status: 429 });
      });

      const mockFallback = await request(app)
        .post('/api/analyze')
        .send({ text: '行けたら行く', target_language: 'en' });

      expect(mockFallback.status).toBe(200);
      expect(allFailOrder).toEqual(['groq:free', 'cerebras:trial', 'openai:paid']);
      expect(mockFallback.headers['x-lit-mode']).toBe('mock');
      expect(mockFallback.headers['x-lit-provider']).toBeUndefined();
      expect(mockFallback.body.mode).toBe('mock');
      expect(mockFallback.body.fallback_reason).toBeTruthy();
      expect(mockFallback.body.found).toBe(true);
    });

    it('blocks and excludes Chinese models/hosts across env, aggregators, LIT_PROVIDERS_JSON, and runtime dispatch', async () => {
      process.env.OPENROUTER_API_KEY = 'or_test';
      process.env.OPENROUTER_MODEL = 'deepseek/deepseek-chat:free';
      process.env.GROQ_API_KEY = 'gsk_test';
      process.env.GROQ_MODEL = 'qwen/qwen3-32b';
      process.env.HF_TOKEN = 'hf_test';
      process.env.HF_MODEL = 'Qwen/Qwen2.5-72B-Instruct';
      process.env.LIT_PROVIDERS_JSON = JSON.stringify([
        { id: 'cn-glm', kind: 'openai_compatible', tier: 'free', priority: 1, baseUrl: 'https://example.com/v1', apiKey: 'k', model: 'glm-4-plus' },
        { id: 'cn-yi', kind: 'openai_compatible', tier: 'free', priority: 2, baseUrl: 'https://example.com/v1', apiKey: 'k', model: 'yi-large' },
        { id: 'cn-moonshot', kind: 'openai_compatible', tier: 'free', priority: 3, baseUrl: 'https://example.com/v1', apiKey: 'k', model: 'moonshot/moonshot-v1-8k' },
        { id: 'cn-minimax', kind: 'openai_compatible', tier: 'free', priority: 4, baseUrl: 'https://example.com/v1', apiKey: 'k', model: 'minimax/abab6.5-chat' },
        { id: 'cn-ds-host', kind: 'openai_compatible', tier: 'paid', priority: 5, baseUrl: 'https://api.deepseek.com/v1', apiKey: 'k', model: 'custom-translator' },
      ]);
      configModule.resetConfigCache();
      routerModule.resetRouterState();

      const fetchSpy = vi.spyOn(globalThis, 'fetch');

      expect(routerModule.loadProviderRegistry()).toEqual([]);

      const health = await request(app).get('/api/health');
      expect(health.status).toBe(200);
      expect(health.body.llm_mode).toBe('mock');
      expect(health.body.router.active_providers).toBe(0);
      expect(health.body.router.total_configured).toBe(0);
      expect(health.body.router.blocked_count).toBe(8);

      // /api/analyze must never invoke fetch on any blocked Chinese provider and falls back to mock
      const analyzeRes = await request(app)
        .post('/api/analyze')
        .send({ text: 'Да, но нет' });
      expect(analyzeRes.status).toBe(200);
      expect(analyzeRes.body.mode).toBe('mock');
      expect(fetchSpy).not.toHaveBeenCalled();

      // Direct runtime Gate #2 enforcement
      const blockedTargets = [
        { providerId: 'openrouter', model: 'deepseek/deepseek-r1:free', baseUrl: 'https://openrouter.ai/api/v1' },
        { providerId: 'groq', model: 'qwen/qwen-2.5-72b', baseUrl: 'https://api.groq.com/openai/v1' },
        { providerId: 'huggingface', model: 'glm-4-9b-chat', baseUrl: 'https://router.huggingface.co/v1' },
        { providerId: 'custom', model: 'yi-large', baseUrl: 'https://example.com/v1' },
        { providerId: 'custom', model: 'moonshot/v1', baseUrl: 'https://example.com/v1' },
        { providerId: 'custom', model: 'minimax/text-01', baseUrl: 'https://example.com/v1' },
        { providerId: 'custom', model: 'generic-chat', baseUrl: 'https://api.deepseek.com/v1' },
      ];

      for (const target of blockedTargets) {
        expect(policyModule.isChineseModelOrProvider(target).blocked).toBe(true);
        await expect(
          routerModule.dispatchTranslationLlm({
            task: 'analyze',
            systemInstruction: 'sys',
            userContent: 'user',
            providersOverride: [
              {
                id: target.providerId,
                kind: 'openai_compatible',
                tier: 'free',
                priority: 1,
                baseUrl: target.baseUrl,
                apiKey: 'k',
                model: target.model,
                enabled: true,
              },
            ],
          })
        ).rejects.toThrow(policyModule.ProviderPolicyError);
      }
    });

    it('proxies POST /v1/chat/completions with UPSTREAM_BASE_URL and model qwen2.5:7b while keeping internal compression non-Chinese', async () => {
      process.env.UPSTREAM_BASE_URL = 'https://mock-ollama.local/v1';
      process.env.UPSTREAM_API_KEY = 'local_token';
      // Blocked Chinese model on OpenRouter must be ignored; non-Chinese Groq handles internal compression
      process.env.OPENROUTER_API_KEY = 'or_blocked';
      process.env.OPENROUTER_MODEL = 'deepseek/deepseek-chat:free';
      process.env.GROQ_API_KEY = 'gsk_allowed';
      process.env.GROQ_MODEL = 'llama-3.3-70b-versatile';
      configModule.resetConfigCache();
      routerModule.resetRouterState();

      const calledEndpoints: string[] = [];
      let upstreamReceivedModel = '';

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
        const u = String(url);
        calledEndpoints.push(u);

        if (u.includes('openrouter.ai')) {
          throw new Error('Blocked Chinese model on OpenRouter must never be called');
        }

        if (u.includes('api.groq.com/openai/v1/chat/completions')) {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      english_prompt: 'Write a polite yet firm refusal to a vendor without burning bridges.',
                      system_directive: 'Respond in Russian preserving polite firmness.',
                      cultural_nuances_preserved: ['softened refusal'],
                    }),
                  },
                },
              ],
              usage: { total_tokens: 30 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }

        if (u === 'https://mock-ollama.local/v1/chat/completions') {
          const parsedBody = JSON.parse(String(init?.body || '{}'));
          upstreamReceivedModel = parsedBody.model;
          return new Response(
            JSON.stringify({
              id: 'chatcmpl-upstream-qwen',
              object: 'chat.completion',
              created: 1700000000,
              model: parsedBody.model,
              choices: [
                {
                  index: 0,
                  message: { role: 'assistant', content: 'Благодарим за предложение, но вынуждены отказаться.' },
                  finish_reason: 'stop',
                },
              ],
              usage: { prompt_tokens: 18, completion_tokens: 14, total_tokens: 32 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }

        throw new Error(`Unexpected fetch URL: ${u}`);
      });

      const russianLongPrompt =
        'Пожалуйста, напиши очень деликатный, но твёрдый отказ подрядчику по нашему проекту, чтобы не сжечь мосты и сохранить хорошие отношения.';

      const res = await request(app)
        .post('/v1/chat/completions')
        .send({
          model: 'qwen2.5:7b',
          messages: [{ role: 'user', content: russianLongPrompt }],
        });

      expect(res.status).toBe(200);
      expect(upstreamReceivedModel).toBe('qwen2.5:7b');
      expect(res.body.model).toBe('qwen2.5:7b');
      expect(res.body.choices[0].message.content).toContain('Благодарим за предложение');
      expect(res.body.lit_bridge.mode).toBe('live');
      expect(res.body.lit_bridge.upstream).toBe('openai-compatible');
      expect(res.body.lit_bridge.bypassed).toBe(false);
      expect(res.body.lit_bridge.provider).toBe('groq');
      expect(res.body.lit_bridge.model).toBe('llama-3.3-70b-versatile');
      expect(calledEndpoints.some(u => u.includes('openrouter.ai'))).toBe(false);
      expect(calledEndpoints).toContain('https://api.groq.com/openai/v1/chat/completions');
      expect(calledEndpoints).toContain('https://mock-ollama.local/v1/chat/completions');
    });
  });

  // =========================================================================
  // 3. R5 MultiSymbiosis Contracts
  // =========================================================================
  describe('R5: MultiSymbiosis Contracts', () => {
    it('GET /api/integrations/manifest lists all 6 platforms', async () => {
      const res = await request(app).get('/api/integrations/manifest');
      expect(res.status).toBe(200);
      expect(Object.keys(res.body.platforms).sort()).toEqual([
        'alice',
        'chatgpt',
        'claude',
        'deepseek',
        'gemini',
        'grok',
      ]);
    });

    it('Claude: GET /claude/tools (strict: true), POST /claude/tool-use, and POST /claude/mcp (tools/list JSON-RPC 2.0)', async () => {
      const toolsRes = await request(app).get('/api/integrations/claude/tools');
      expect(toolsRes.status).toBe(200);
      expect(toolsRes.body.strict).toBe(true);
      expect(toolsRes.body.tools.length).toBeGreaterThanOrEqual(5);
      for (const tool of toolsRes.body.tools) {
        expect(tool.strict).toBe(true);
        expect(tool.input_schema?.additionalProperties).toBe(false);
      }

      const toolUseRes = await request(app)
        .post('/api/integrations/claude/tool-use')
        .send({
          id: 'toolu_accept_1',
          name: 'lit_analyze_nuances',
          input: { text: 'Да нет наверное', target_language: 'en' },
        });
      expect(toolUseRes.status).toBe(200);
      expect(toolUseRes.body.type).toBe('tool_result');
      expect(toolUseRes.body.tool_use_id).toBe('toolu_accept_1');
      expect(toolUseRes.body.result.found).toBe(true);

      const mcpListRes = await request(app)
        .post('/api/integrations/claude/mcp')
        .send({
          jsonrpc: '2.0',
          id: 42,
          method: 'tools/list',
          params: {},
        });
      expect(mcpListRes.status).toBe(200);
      expect(mcpListRes.body.jsonrpc).toBe('2.0');
      expect(mcpListRes.body.id).toBe(42);
      expect(Array.isArray(mcpListRes.body.result?.tools)).toBe(true);
      expect(mcpListRes.body.result.tools.map((t: any) => t.name)).toContain('lit_optimize_prompt');
    });

    it('Gemini: GET /gemini/tools (flat schema, no $schema/anyOf/oneOf, uppercase OpenAPI types) and POST /gemini/function-call', async () => {
      const toolsRes = await request(app).get('/api/integrations/gemini/tools');
      expect(toolsRes.status).toBe(200);
      expect(Array.isArray(toolsRes.body.functionDeclarations)).toBe(true);
      expect(toolsRes.body.functionDeclarations.length).toBeGreaterThanOrEqual(5);

      const uppercaseOpenApiTypes = new Set(['OBJECT', 'STRING', 'NUMBER', 'INTEGER', 'BOOLEAN', 'ARRAY']);

      for (const fn of toolsRes.body.functionDeclarations) {
        const keys = collectSchemaKeys(fn.parameters);
        expect(keys.has('$schema')).toBe(false);
        expect(keys.has('anyOf')).toBe(false);
        expect(keys.has('oneOf')).toBe(false);
        expect(getSchemaMaxDepth(fn.parameters)).toBeLessThanOrEqual(3);

        const types = collectSchemaTypes(fn.parameters);
        expect(types.length).toBeGreaterThan(0);
        for (const t of types) {
          expect(uppercaseOpenApiTypes.has(t)).toBe(true);
        }
      }

      const callRes = await request(app)
        .post('/api/integrations/gemini/function-call')
        .send({
          name: 'lit_compare_translation',
          args: {
            source_text: '行けたら行く',
            target_text: 'I will go if I can',
            target_language: 'en',
          },
        });
      expect(callRes.status).toBe(200);
      expect(callRes.body.functionResponse?.name).toBe('lit_compare_translation');
      expect(callRes.body.functionResponse?.response?.score).toBeLessThan(70);
    });

    it('ChatGPT/OpenAI: GET /openapi.json (OpenAPI 3.1.0, operationId on all operations, root servers, /v1/chat/completions) and GET /v1/models', async () => {
      const openapiRes = await request(app).get('/openapi.json');
      expect(openapiRes.status).toBe(200);
      expect(openapiRes.body.openapi).toBe('3.1.0');
      expect(Array.isArray(openapiRes.body.servers)).toBe(true);
      expect(openapiRes.body.servers.length).toBeGreaterThanOrEqual(1);
      expect(openapiRes.body.servers[0].url).toMatch(/^https?:\/\/[^/]+$/);
      expect(openapiRes.body.paths['/v1/chat/completions']).toBeDefined();
      expect(openapiRes.body.paths['/v1/chat/completions'].post).toBeDefined();

      for (const [routePath, pathItem] of Object.entries<any>(openapiRes.body.paths)) {
        for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
          if (pathItem?.[method]) {
            expect(pathItem[method].operationId, `Missing operationId for ${method.toUpperCase()} ${routePath}`).toBeTruthy();
          }
        }
      }

      const modelsRes = await request(app).get('/v1/models');
      expect(modelsRes.status).toBe(200);
      expect(modelsRes.body.object).toBe('list');
      expect(Array.isArray(modelsRes.body.data)).toBe(true);
      expect(modelsRes.body.data.length).toBeGreaterThanOrEqual(3);
    });

    it('Grok (xAI): GET /grok/tools enforces <= 20 tools, names <= 64 chars, and nesting <= 5', async () => {
      const res = await request(app).get('/api/integrations/grok/tools');
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.tools)).toBe(true);
      expect(res.body.tools.length).toBeLessThanOrEqual(20);
      for (const tool of res.body.tools) {
        expect(tool.function.name.length).toBeLessThanOrEqual(64);
        expect(getSchemaMaxDepth(tool.function.parameters)).toBeLessThanOrEqual(5);
      }
    });

    it('Yandex Alice: handles session.new welcome, ButtonPressed, помощь, выход (end_session: true), phrase analysis <= 1024 chars, echoed session, version 1.0', async () => {
      const session = { session_id: 'accept-alice-sess', message_id: 10, user_id: 'accept-alice-user' };

      const welcome = await request(app)
        .post('/api/integrations/alice')
        .send({
          session: { ...session, new: true },
          request: { type: 'SimpleUtterance', command: '' },
          version: '1.0',
        });
      expect(welcome.status).toBe(200);
      expect(welcome.body.version).toBe('1.0');
      expect(welcome.body.session).toEqual(session);
      expect(welcome.body.response.end_session).toBe(false);
      expect(welcome.body.response.text.length).toBeLessThanOrEqual(1024);

      const btn = await request(app)
        .post('/api/integrations/alice')
        .send({
          session: { ...session, message_id: 11, new: false },
          state: { session: welcome.body.session_state },
          request: {
            type: 'ButtonPressed',
            payload: { action: 'analyze', text: 'Да нет наверное' },
          },
          version: '1.0',
        });
      expect(btn.status).toBe(200);
      expect(btn.body.version).toBe('1.0');
      expect(btn.body.session).toEqual({ ...session, message_id: 11 });
      expect(btn.body.response.end_session).toBe(false);
      expect(btn.body.response.text.length).toBeLessThanOrEqual(1024);

      const help = await request(app)
        .post('/api/integrations/alice')
        .send({
          session: { ...session, message_id: 12, new: false },
          request: { type: 'SimpleUtterance', command: 'помощь' },
          version: '1.0',
        });
      expect(help.status).toBe(200);
      expect(help.body.version).toBe('1.0');
      expect(help.body.session).toEqual({ ...session, message_id: 12 });
      expect(help.body.response.end_session).toBe(false);

      const phrase = await request(app)
        .post('/api/integrations/alice')
        .send({
          session: { ...session, message_id: 13, new: false },
          request: { type: 'SimpleUtterance', command: 'Да нет наверное '.repeat(120) },
          version: '1.0',
        });
      expect(phrase.status).toBe(200);
      expect(phrase.body.version).toBe('1.0');
      expect(phrase.body.session).toEqual({ ...session, message_id: 13 });
      expect(phrase.body.response.end_session).toBe(false);
      expect(phrase.body.response.text.length).toBeLessThanOrEqual(1024);

      const exit = await request(app)
        .post('/api/integrations/alice')
        .send({
          session: { ...session, message_id: 14, new: false },
          request: { type: 'SimpleUtterance', command: 'выход' },
          version: '1.0',
        });
      expect(exit.status).toBe(200);
      expect(exit.body.version).toBe('1.0');
      expect(exit.body.session).toEqual({ ...session, message_id: 14 });
      expect(exit.body.response.end_session).toBe(true);
    });

    it('DeepSeek Middleware: mode=pre optimizes prompt; mode=post strips <think>, flags stray CJK for target_language=ru, and checks placeholder parity', async () => {
      const preRes = await request(app)
        .post('/api/integrations/deepseek/middleware')
        .send({
          mode: 'pre',
          prompt: 'Напиши вежливый отказ клиенту, сохранив деловой тон и мягкость',
          target_language: 'ru',
        });
      expect(preRes.status).toBe(200);
      expect(preRes.body.middleware_mode).toBe('pre');
      expect(preRes.body.optimized_prompt).toBeTruthy();
      expect(preRes.body.english_prompt).toBeTruthy();

      const postDirty = await request(app)
        .post('/api/integrations/deepseek/middleware')
        .send({
          mode: 'post',
          source_text: 'Hello {{name}}, count={count}, status=%s',
          output_text: '<think>reasoning chain</think>Привет {{name}}, статус: 完成, items=%s',
          target_language: 'ru',
        });
      expect(postDirty.status).toBe(200);
      expect(postDirty.body.middleware_mode).toBe('post');
      expect(postDirty.body.artifacts_detected).toBe(true);
      expect(postDirty.body.think_blocks_removed).toBe(1);
      expect(postDirty.body.cleaned_text).not.toContain('<think>');
      expect(postDirty.body.cleaned_text).not.toContain('reasoning chain');
      expect(postDirty.body.cjk_leakage.detected).toBe(true);
      expect(postDirty.body.cjk_leakage.samples).toContain('完成');
      expect(postDirty.body.placeholder_check.ok).toBe(false);
      expect(postDirty.body.placeholder_check.missing).toContain('{count}');

      const postClean = await request(app)
        .post('/api/integrations/deepseek/middleware')
        .send({
          mode: 'post',
          source_text: 'Hello {{name}}, count={count}',
          output_text: 'Привет {{name}}, количество={count}',
          target_language: 'ru',
        });
      expect(postClean.status).toBe(200);
      expect(postClean.body.artifacts_detected).toBe(false);
      expect(postClean.body.cjk_leakage.detected).toBe(false);
      expect(postClean.body.placeholder_check.ok).toBe(true);
    });
  });
});
