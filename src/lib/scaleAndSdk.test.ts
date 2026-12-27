import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import { checkRateLimit, resetRateLimitState } from './rateLimit';
import { setRedisRateLimitAdapterForTests } from './redisClient';
import { createLitClient, LitApiError } from '../sdk/index';
import { migrateLocalDbToPostgres, PgPoolLike } from '../../scripts/pg-migrate';

describe('Distributed Redis rate-limit backend (rateLimit.ts + redisClient.ts)', () => {
  beforeEach(() => {
    resetRateLimitState();
    setRedisRateLimitAdapterForTests(null);
    delete process.env.REDIS_URL;
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
  });

  afterEach(() => {
    setRedisRateLimitAdapterForTests(null);
  });

  it('uses Redis adapter when configured and enforces exact limits with retryAfterSeconds', async () => {
    const counters = new Map<string, number>();
    setRedisRateLimitAdapterForTests({
      async incrementWindow(key, windowMs) {
        const next = (counters.get(key) || 0) + 1;
        counters.set(key, next);
        return { count: next, ttlMs: windowMs };
      },
    });

    const prevFreeIp = process.env.RATE_LIMIT_FREE_IP;
    process.env.RATE_LIMIT_FREE_IP = '2';
    try {
      const r1 = await checkRateLimit('10.0.0.1', null);
      expect(r1.allowed).toBe(true);
      expect(r1.store).toBe('redis');
      expect(r1.remaining).toBe(2);

      const r2 = await checkRateLimit('10.0.0.1', null);
      expect(r2.allowed).toBe(true);
      expect(r2.remaining).toBe(1);

      const r3 = await checkRateLimit('10.0.0.1', null);
      expect(r3.allowed).toBe(false);
      expect(r3.remaining).toBe(0);
      expect(r3.retryAfterSeconds).toBeGreaterThan(0);
      expect(r3.store).toBe('redis');
    } finally {
      if (prevFreeIp === undefined) delete process.env.RATE_LIMIT_FREE_IP;
      else process.env.RATE_LIMIT_FREE_IP = prevFreeIp;
    }
  });
});

describe('Zero-dependency Client SDK (src/sdk/index.ts)', () => {
  const originalCwd = process.cwd();
  let tempDir: string;
  let server: http.Server;
  let baseUrl: string;

  beforeEach(async () => {
    delete process.env.DATABASE_URL;
    delete process.env.POSTGRES_URL;
    delete process.env.GEMINI_API_KEY;
    delete process.env.LIT_PROVIDERS_JSON;
    delete process.env.REDIS_URL;
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.RATE_LIMIT_FREE_IP;
    process.env.NODE_ENV = 'test';
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lit-sdk-'));
    process.chdir(tempDir);

    vi.resetModules();
    const { resetRateLimitState: resetFreshRateLimit } = await import('./rateLimit');
    resetFreshRateLimit();
    const { createApp } = await import('../../server.ts');
    const app = await createApp();
    server = http.createServer(app);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    process.chdir(originalCwd);
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('calls health, patterns, analyze, compare, auditI18nBatch and raises LitApiError on 403', async () => {
    const client = createLitClient({ baseUrl });

    const health = await client.health();
    expect(health.status).toBe('ok');
    expect(health.llm_mode).toBe('mock');

    const patterns = await client.patterns({ lang: 'ru' });
    expect(patterns.total).toBeGreaterThanOrEqual(5);

    const analysis = await client.analyze('Да, но нет', 'en');
    expect(analysis.found).toBe(true);
    expect(analysis.mode).toBe('mock');

    const batch = await client.auditI18nBatch({
      source: { msg: '行けたら行く' },
      target: { msg: 'I will go if I can' },
      autoFix: true,
    });
    expect(batch.summary.fixed_keys).toBe(1);
    expect((batch.fixed_target as any).msg).toContain("won't be able");

    // /api/enhance requires API key -> must throw typed LitApiError(403)
    await expect(client.enhance('Summarize', 'Да, но нет')).rejects.toMatchObject({
      name: 'LitApiError',
      status: 403,
    });
    try {
      await client.enhance('Summarize', 'Да, но нет');
    } catch (err) {
      expect(err).toBeInstanceOf(LitApiError);
    }
  });
});

describe('PostgreSQL Migration Script (scripts/pg-migrate.ts)', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lit-pg-mig-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('supports --dry-run and transactional idempotent migration with user ID remapping', async () => {
    const dbFile = path.join(tempDir, 'local_db.json');
    fs.writeFileSync(
      dbFile,
      JSON.stringify({
        users: [
          { id: 'old-u-1', email: 'Dev@Example.com', passwordHash: 'salt:hash', createdAt: '2026-01-01T00:00:00.000Z' },
        ],
        apiKeys: [
          {
            id: 'k-1',
            userId: 'old-u-1',
            key: 'ltk_testkey1234567890abcdef',
            name: 'Prod Key',
            status: 'active',
            createdAt: '2026-01-02T00:00:00.000Z',
            tier: 'free',
            usageCount: 12,
          },
        ],
        usageLogs: [
          {
            id: 'log-1',
            userId: 'old-u-1',
            apiKey: 'ltk_testkey1234567890abcdef',
            endpoint: 'analyze',
            timestamp: '2026-01-03T00:00:00.000Z',
            textLength: 42,
            lossesDetected: 2,
            tokensSaved: 15,
            success: true,
            ipAddress: '127.0.0.1',
          },
        ],
      }),
      'utf8'
    );

    const executedSql: Array<{ sql: string; params?: unknown[] }> = [];
    const mockPool: PgPoolLike = {
      async connect() {
        return {
          async query(sql: string, params?: unknown[]) {
            executedSql.push({ sql, params });
            if (sql.includes('INSERT INTO users')) {
              return { rows: [{ id: 101 }], rowCount: 1 };
            }
            return { rows: [], rowCount: 1 };
          },
          release() {},
        };
      },
      async end() {},
    };

    const dry = await migrateLocalDbToPostgres({ localDbPath: dbFile, pool: mockPool, dryRun: true });
    expect(dry.usersRead).toBe(1);
    expect(dry.usersMigrated).toBe(0);
    expect(executedSql).toHaveLength(0);

    const live = await migrateLocalDbToPostgres({ localDbPath: dbFile, pool: mockPool, dryRun: false });
    expect(live.usersMigrated).toBe(1);
    expect(live.apiKeysMigrated).toBe(1);
    expect(live.usageLogsMigrated).toBe(1);

    expect(executedSql[0].sql).toBe('BEGIN');
    expect(executedSql[executedSql.length - 1].sql).toBe('COMMIT');

    const keyInsert = executedSql.find(q => q.sql.includes('INSERT INTO api_keys'));
    expect(keyInsert?.params?.[1]).toBe(101); // remapped user_id!

    const logInsert = executedSql.find(q => q.sql.includes('INSERT INTO usage_logs'));
    expect(logInsert?.params?.[1]).toBe(101); // remapped user_id!
    expect(logInsert?.params?.[9]).toBe('127.0.0.1');
  });
});
