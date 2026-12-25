import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getAppConfig, resetConfigCache } from './config';

describe('config', () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...savedEnv };
    resetConfigCache();
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    resetConfigCache();
  });

  it('returns sensible defaults when env vars are unset', () => {
    delete process.env.PORT;
    delete process.env.APP_URL;
    delete process.env.LIT_ROUTER_STRATEGY;
    process.env.NODE_ENV = 'test';

    const cfg = getAppConfig();
    expect(cfg.port).toBe(3000);
    expect(cfg.publicUrl).toBe('http://localhost:3000');
    expect(cfg.corsOrigin).toBe('*');
    expect(cfg.jsonBodyLimit).toBe('1mb');
    expect(cfg.maxTextChars).toBe(10000);
    expect(cfg.minOptimizeChars).toBe(80);
    expect(cfg.defaultTargetLanguage).toBe('en');
    expect(cfg.defaultProxyReplyLanguage).toBe('Russian');
    expect(cfg.defaultProxyModel).toBe('gpt-4o');
    expect(cfg.llmTimeoutMs).toBe(20000);
    expect(cfg.aliceTimeoutMs).toBe(1600);
    expect(cfg.promptCacheMaxEntries).toBe(500);
    expect(cfg.promptCacheTtlMs).toBe(3600000);
    expect(cfg.rateLimits).toEqual({
      freeIpDaily: 10,
      freeKeyDaily: 50,
      paidKeyDaily: 1000,
      authIpWindowMs: 900000,
      authIpMax: 30,
    });
    expect(cfg.auth.pbkdf2Iterations).toBe(10000);
    expect(cfg.auth.tokenTtlMs).toBe(30 * 24 * 60 * 60 * 1000);
    expect(cfg.auth.allowDemoOAuth).toBe(true);
    expect(cfg.auth.allowSelfServePaidKeys).toBe(true);
    expect(cfg.db).toEqual({
      poolMax: 20,
      idleTimeoutMs: 30000,
      connTimeoutMs: 10000,
      maxLocalLogs: 10000,
      allowLocalFallbackInProd: false,
    });
    expect(cfg.router).toEqual({
      strategy: 'free_first',
      cooldownMs: 60000,
      blockChineseModels: true,
    });
  });

  it('reacts dynamically when process.env changes', () => {
    process.env.PORT = '8080';
    process.env.RATE_LIMIT_FREE_IP = '25';
    process.env.LIT_ROUTER_STRATEGY = 'paid_first';

    const first = getAppConfig();
    expect(first.port).toBe(8080);
    expect(first.publicUrl).toBe('http://localhost:8080');
    expect(first.rateLimits.freeIpDaily).toBe(25);
    expect(first.router.strategy).toBe('paid_first');

    process.env.PORT = '9090';
    process.env.APP_URL = 'https://api.example.com/';
    const second = getAppConfig();
    expect(second.port).toBe(9090);
    expect(second.publicUrl).toBe('https://api.example.com');
  });

  it('treats empty strings in env as unset defaults', () => {
    process.env.PORT = '';
    process.env.APP_URL = '   ';
    process.env.RATE_LIMIT_FREE_IP = '';
    const cfg = getAppConfig();
    expect(cfg.port).toBe(3000);
    expect(cfg.publicUrl).toBe('http://localhost:3000');
    expect(cfg.rateLimits.freeIpDaily).toBe(10);
  });

  it('hardens auth and db defaults in production mode', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.ALLOW_DEMO_OAUTH;
    delete process.env.ALLOW_SELF_SERVE_PAID_KEYS;
    delete process.env.DB_ALLOW_LOCAL_FALLBACK;

    const cfg = getAppConfig();
    expect(cfg.auth.allowDemoOAuth).toBe(false);
    expect(cfg.auth.allowSelfServePaidKeys).toBe(false);
    expect(cfg.db.allowLocalFallbackInProd).toBe(false);
    expect(cfg.router.blockChineseModels).toBe(true);
  });

  it('allows explicit overrides in production when flags are set', () => {
    process.env.NODE_ENV = 'production';
    process.env.ALLOW_DEMO_OAUTH = 'true';
    process.env.ALLOW_SELF_SERVE_PAID_KEYS = 'true';
    process.env.DB_ALLOW_LOCAL_FALLBACK = 'true';

    const cfg = getAppConfig();
    expect(cfg.auth.allowDemoOAuth).toBe(true);
    expect(cfg.auth.allowSelfServePaidKeys).toBe(true);
    expect(cfg.db.allowLocalFallbackInProd).toBe(true);
  });

  it('rejects invalid values via Zod validation', () => {
    process.env.LIT_ROUTER_STRATEGY = 'invalid_strategy';
    expect(() => getAppConfig()).toThrow();

    process.env.LIT_ROUTER_STRATEGY = 'free_first';
    process.env.LIT_ALICE_TIMEOUT_MS = '5000'; // exceeds Yandex 2900ms cap
    expect(() => getAppConfig()).toThrow();
  });
});
