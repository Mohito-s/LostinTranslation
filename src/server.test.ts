import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';
import request from 'supertest';

const originalCwd = process.cwd();

let tempDir: string;
let app: import('express').Express;

beforeEach(async () => {
  vi.resetModules();
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.SEED_DEMO_KEYS;
  delete process.env.GEMINI_API_KEY;
  process.env.NODE_ENV = 'test';
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lit-http-'));
  process.chdir(tempDir);
  const server = await import('../server.ts');
  app = await server.createApp();
});

afterEach(() => {
  process.chdir(originalCwd);
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('HTTP API', () => {
  it('registers, logs in and reads the profile', async () => {
    const reg = await request(app)
      .post('/api/auth/register')
      .send({ email: 'dev@example.com', password: 'secret123' });
    expect(reg.status).toBe(201);

    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'dev@example.com', password: 'secret123' });
    expect(login.status).toBe(200);
    expect(login.body.token).toBeTruthy();

    const me = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${login.body.token}`);
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe('dev@example.com');
  });

  it('rejects login with a wrong password', async () => {
    await request(app)
      .post('/api/auth/register')
      .send({ email: 'dev@example.com', password: 'secret123' });

    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'dev@example.com', password: 'wrong-password' });
    expect(login.status).toBe(401);
  });

  it('authenticates via OAuth simulation endpoint', async () => {
    const oauth = await request(app)
      .post('/api/auth/oauth')
      .send({ provider: 'github' });
    expect(oauth.status).toBe(200);
    expect(oauth.body.token).toBeTruthy();
    expect(oauth.body.user.email).toBe('developer@github.com');
  });

  it('validates request bodies', async () => {
    const res = await request(app).post('/api/analyze').send({});
    expect(res.status).toBe(400);
  });

  it('analyze returns mock results without a key', async () => {
    const res = await request(app).post('/api/analyze').send({ text: '行けたら行く' });
    expect(res.status).toBe(200);
    expect(res.body.found).toBe(true);
    expect(res.body.items[0].fragment).toContain('行けたら行く');
  });

  it('analyze rejects an invalid API key', async () => {
    const res = await request(app)
      .post('/api/analyze')
      .set('x-api-key', 'ltk_invalidkey1234567890ab')
      .send({ text: 'hello' });
    expect(res.status).toBe(401);
  });

  it('compare flags meaning loss without a key', async () => {
    const res = await request(app)
      .post('/api/compare')
      .send({ source_text: '行けたら行く', target_text: 'I will go if I can' });
    expect(res.status).toBe(200);
    expect(res.body.score).toBeLessThan(70);
    expect(res.body.issues.length).toBeGreaterThan(0);
  });

  it('compare validates its body', async () => {
    const res = await request(app).post('/api/compare').send({ source_text: 'only source' });
    expect(res.status).toBe(400);
  });

  it('enhance requires an API key (403 without)', async () => {
    const res = await request(app)
      .post('/api/enhance')
      .send({ prompt: 'summarize', text: 'Да, но нет' });
    expect(res.status).toBe(403);
  });

  it('full flow: register -> create key -> enhance -> dashboard stats', async () => {
    const reg = await request(app)
      .post('/api/auth/register')
      .send({ email: 'k@example.com', password: 'secret123' });
    expect(reg.status).toBe(201);

    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'k@example.com', password: 'secret123' });
    const token = login.body.token;

    const created = await request(app)
      .post('/api/keys')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'test', tier: 'free' });
    expect(created.status).toBe(201);
    const apiKey = created.body.key;
    expect(apiKey).toMatch(/^ltk_[0-9a-f]{24}$/);

    const enhanced = await request(app)
      .post('/api/enhance')
      .set('x-api-key', apiKey)
      .send({ prompt: 'Translate and summarize', text: '行けたら行く' });
    expect(enhanced.status).toBe(200);
    expect(enhanced.body.enhanced_prompt).toContain('行けたら行く');

    const stats = await request(app)
      .get('/api/dashboard/stats')
      .set('Authorization', `Bearer ${token}`);
    expect(stats.status).toBe(200);
    expect(stats.body.totalRequests).toBeGreaterThanOrEqual(1);
    expect(stats.body.apiKeys).toHaveLength(1);
  });

  it('serves growth benchmark and draft endpoints', async () => {
    const bench = await request(app).get('/api/growth/benchmark');
    expect(bench.status).toBe(200);
    expect(bench.body.cases).toBeDefined();
    expect(bench.body.rankings.length).toBeGreaterThan(0);

    const draft = await request(app).get('/api/growth/draft?platform=habr');
    expect(draft.status).toBe(200);
    expect(draft.body.platform).toBe('habr');
    expect(draft.body.title).toContain('Cultural QA');

    const invalid = await request(app).get('/api/growth/draft?platform=invalid');
    expect(invalid.status).toBe(400);

    const badge = await request(app).get('/api/growth/badge?status=Tested&score=100');
    expect(badge.status).toBe(200);
    expect(badge.headers['content-type']).toContain('image/svg+xml');
    const svgContent = badge.text || (badge.body && badge.body.toString());
    expect(svgContent).toContain('Tested 100');
  });

  it('exposes llm_mode and gemini-2.5-flash default in /api/health and X-LIT-Mode headers', async () => {
    const health = await request(app).get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body.llm_mode).toBe('mock');
    expect(health.body.gemini_model).toBe('gemini-2.5-flash');
    expect(health.body.upstream_configured).toBe(false);

    const analyze = await request(app).post('/api/analyze').send({ text: 'Jein' });
    expect(analyze.status).toBe(200);
    expect(analyze.headers['x-lit-mode']).toBe('mock');
    expect(analyze.body.mode).toBe('mock');

    const chat = await request(app)
      .post('/v1/chat/completions')
      .send({ messages: [{ role: 'user', content: 'Привет!' }] });
    expect(chat.status).toBe(200);
    expect(chat.headers['x-lit-mode']).toBe('mock');
    expect(chat.headers['x-lit-bypassed']).toBe('true');
    expect(chat.headers['x-lit-bypass-reason']).toBe('below_min_length');

    const patterns = await request(app).get('/api/patterns?lang=ja');
    expect(patterns.status).toBe(200);
    expect(patterns.body.total).toBeGreaterThanOrEqual(3);
    expect(patterns.body.languages).toContain('ja');
    expect(patterns.body.patterns.every((p: any) => p.language === 'ja')).toBe(true);
    expect(health.body.router).toBeDefined();
    expect(health.body.router.strategy).toBe('free_first');
  });

  it('enforces maxTextChars validation (400) across text endpoints', async () => {
    const { resetConfigCache } = await import('./lib/config.ts');
    process.env.LIT_MAX_TEXT_CHARS = '100';
    resetConfigCache();

    const longText = 'x'.repeat(120);
    const analyzeRes = await request(app).post('/api/analyze').send({ text: longText });
    expect(analyzeRes.status).toBe(400);

    const compareRes = await request(app)
      .post('/api/compare')
      .send({ source_text: longText, target_text: 'ok' });
    expect(compareRes.status).toBe(400);

    const optRes = await request(app).post('/api/optimize-prompt').send({ prompt: longText });
    expect(optRes.status).toBe(400);

    const chatRes = await request(app)
      .post('/v1/chat/completions')
      .send({ messages: [{ role: 'user', content: longText }] });
    expect(chatRes.status).toBe(400);

    delete process.env.LIT_MAX_TEXT_CHARS;
    resetConfigCache();
  });

  it('enforces anonymous IP rate limits on /api/optimize-prompt and /v1/chat/completions', async () => {
    const { resetConfigCache } = await import('./lib/config.ts');
    const { resetRateLimitState } = await import('./lib/rateLimit.ts');
    process.env.RATE_LIMIT_FREE_IP = '2';
    resetConfigCache();
    resetRateLimitState();

    const r1 = await request(app).post('/api/optimize-prompt').send({ prompt: 'Сделай отказ' });
    expect(r1.status).toBe(200);
    expect(r1.headers['x-ratelimit-remaining']).toBe('1');

    const r2 = await request(app)
      .post('/v1/chat/completions')
      .send({ messages: [{ role: 'user', content: 'Привет' }] });
    expect(r2.status).toBe(200);
    expect(r2.headers['x-ratelimit-remaining']).toBe('0');

    const r3 = await request(app).post('/api/optimize-prompt').send({ prompt: 'Ещё раз' });
    expect(r3.status).toBe(429);

    delete process.env.RATE_LIMIT_FREE_IP;
    resetConfigCache();
    resetRateLimitState();
  });

  it('enforces auth rate limiting, paid key guard, OAuth prod guard, and JSON 404 for unknown /api/* & /v1/*', async () => {
    const { resetConfigCache } = await import('./lib/config.ts');
    const { resetRateLimitState } = await import('./lib/rateLimit.ts');

    // 1. JSON 404 for unknown /api/* and /v1/*
    const api404 = await request(app).get('/api/unknown-route-check');
    expect(api404.status).toBe(404);
    expect(api404.body.error).toBe('API endpoint not found');

    const v1404 = await request(app).get('/v1/unknown-route-check');
    expect(v1404.status).toBe(404);
    expect(v1404.body.error.code).toBe('not_found');

    // 2. Paid key blocked when ALLOW_SELF_SERVE_PAID_KEYS=false
    process.env.ALLOW_SELF_SERVE_PAID_KEYS = 'false';
    resetConfigCache();

    await request(app).post('/api/auth/register').send({ email: 'paidguard@example.com', password: 'secret123' });
    const login = await request(app).post('/api/auth/login').send({ email: 'paidguard@example.com', password: 'secret123' });
    const token = login.body.token;

    const paidKeyRes = await request(app)
      .post('/api/keys')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Paid Attempt', tier: 'paid' });
    expect(paidKeyRes.status).toBe(403);

    // 3. OAuth blocked in production unless ALLOW_DEMO_OAUTH=true
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    delete process.env.ALLOW_DEMO_OAUTH;
    resetConfigCache();

    const prodOauth = await request(app).post('/api/auth/oauth').send({ provider: 'github' });
    expect(prodOauth.status).toBe(403);

    process.env.NODE_ENV = prevNodeEnv;
    delete process.env.ALLOW_SELF_SERVE_PAID_KEYS;

    // 4. Auth rate limiting
    process.env.RATE_LIMIT_AUTH_MAX = '2';
    resetConfigCache();
    resetRateLimitState();

    await request(app).post('/api/auth/login').send({ email: 'a@b.com', password: 'wrongpassword' });
    await request(app).post('/api/auth/login').send({ email: 'a@b.com', password: 'wrongpassword' });
    const limited = await request(app).post('/api/auth/login').send({ email: 'a@b.com', password: 'wrongpassword' });
    expect(limited.status).toBe(429);

    delete process.env.RATE_LIMIT_AUTH_MAX;
    resetConfigCache();
    resetRateLimitState();
  });
});