import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';

const originalCwd = process.cwd();

type DbModule = typeof import('./db');

let tempDir: string;
let db: DbModule;

beforeEach(async () => {
  vi.resetModules();
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.SEED_DEMO_KEYS;
  delete process.env.LOCAL_DB_MAX_LOGS;
  delete process.env.DB_ALLOW_LOCAL_FALLBACK;
  process.env.NODE_ENV = 'test';
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lit-db-'));
  process.chdir(tempDir);
  db = await import('./db');
});

afterEach(() => {
  vi.doUnmock('pg');
  process.chdir(originalCwd);
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('local file database', () => {
  it('creates users and finds them by email (case-insensitive)', async () => {
    const user = await db.createUser('dev@example.com', 'hash');
    expect(user.id).toBeTruthy();
    expect(user.email).toBe('dev@example.com');

    const found = await db.getUserByEmail('DEV@example.com');
    expect(found?.email).toBe('dev@example.com');
  });

  it('rejects duplicate emails', async () => {
    await db.createUser('dev@example.com', 'hash');
    await expect(db.createUser('dev@example.com', 'hash2')).rejects.toThrow();
  });

  it('does not seed demo keys by default', async () => {
    const all = await db.getDb();
    expect(all.apiKeys).toHaveLength(0);
  });

  it('seeds demo keys only when SEED_DEMO_KEYS=true', async () => {
    vi.resetModules();
    process.env.SEED_DEMO_KEYS = 'true';
    const seededDb = await import('./db');
    const all = await seededDb.getDb();
    expect(all.apiKeys.map(k => k.key)).toContain('ltk_demokey12345');
    expect(all.apiKeys.map(k => k.key)).toContain('ltk_freekey98765');
  });

  it('generates, validates and revokes API keys', async () => {
    const user = await db.createUser('dev@example.com', 'hash');
    const key = await db.generateApiKey('Test Key', 'free', user.id);
    expect(key.key).toMatch(/^ltk_[0-9a-f]{24}$/);

    const valid = await db.validateApiKey(key.key);
    expect(valid?.name).toBe('Test Key');

    const revoked = await db.revokeApiKey(key.key, user.id);
    expect(revoked).toBe(true);
    expect(await db.validateApiKey(key.key)).toBeNull();
  });

  it('cannot revoke a key owned by another user', async () => {
    const owner = await db.createUser('owner@example.com', 'hash');
    const attacker = await db.createUser('attacker@example.com', 'hash');
    const key = await db.generateApiKey('K', 'free', owner.id);

    const revoked = await db.revokeApiKey(key.key, attacker.id);
    expect(revoked).toBe(false);
    expect(await db.validateApiKey(key.key)).not.toBeNull();
  });

  it('usage log increments the key usage count', async () => {
    const user = await db.createUser('dev@example.com', 'hash');
    const key = await db.generateApiKey('K', 'free', user.id);

    await db.addUsageLog({
      userId: user.id, apiKey: key.key, endpoint: 'analyze',
      textLength: 10, lossesDetected: 2, success: true, ipAddress: '127.0.0.1'
    });
    await db.addUsageLog({
      userId: user.id, apiKey: key.key, endpoint: 'enhance',
      textLength: 5, lossesDetected: 0, success: true, ipAddress: '127.0.0.1'
    });

    const updated = await db.validateApiKey(key.key);
    expect(updated?.usageCount).toBe(2);
  });

  it('lists only the logs of the given user', async () => {
    const user = await db.createUser('dev@example.com', 'hash');
    const other = await db.createUser('other@example.com', 'hash');

    await db.addUsageLog({
      userId: user.id, apiKey: 'free', endpoint: 'analyze',
      textLength: 3, lossesDetected: 1, success: true, ipAddress: '127.0.0.1'
    });
    await db.addUsageLog({
      userId: other.id, apiKey: 'free', endpoint: 'enhance',
      textLength: 3, lossesDetected: 1, success: true, ipAddress: '127.0.0.1'
    });

    const logs = await db.getUserLogs(user.id);
    expect(logs).toHaveLength(1);
    expect(logs[0].endpoint).toBe('analyze');
  });

  it('safely handles non-string or malformed API keys in validateApiKey', async () => {
    expect(await db.validateApiKey('')).toBeNull();
    expect(await db.validateApiKey(null as unknown as string)).toBeNull();
    expect(await db.validateApiKey(12345 as unknown as string)).toBeNull();
    expect(await db.validateApiKey('a'.repeat(200))).toBeNull();
  });

  it('adds additive maskedKey field while preserving raw key', async () => {
    const user = await db.createUser('mask@example.com', 'hash');
    const created = await db.generateApiKey('Masked Key', 'free', user.id);
    expect(created.key).toMatch(/^ltk_[0-9a-f]{24}$/);
    expect(created.maskedKey).toBe(`${created.key.slice(0, 8)}...${created.key.slice(-4)}`);

    const list = await db.getUserKeys(user.id);
    expect(list[0].key).toBe(created.key);
    expect(list[0].maskedKey).toBe(created.maskedKey);
  });

  it('generates monotonic user IDs even after user deletion', async () => {
    const u1 = await db.createUser('u1@example.com', 'hash');
    const u2 = await db.createUser('u2@example.com', 'hash');
    expect(u1.id).toBe(1);
    expect(u2.id).toBe(2);

    // Simulate deleting u1 from local_db.json
    const dbPath = path.join(tempDir, 'local_db.json');
    const raw = JSON.parse(fs.readFileSync(dbPath, 'utf-8'));
    raw.users = raw.users.filter((u: any) => u.id !== 1);
    fs.writeFileSync(dbPath, JSON.stringify(raw, null, 2), 'utf-8');

    const u3 = await db.createUser('u3@example.com', 'hash');
    expect(u3.id).toBe(3);
  });

  it('caps local usageLogs according to LOCAL_DB_MAX_LOGS', async () => {
    process.env.LOCAL_DB_MAX_LOGS = '12';
    const user = await db.createUser('cap@example.com', 'hash');

    for (let i = 0; i < 20; i++) {
      await db.addUsageLog({
        userId: user.id,
        apiKey: 'free',
        endpoint: 'analyze',
        textLength: i + 1,
        lossesDetected: 1,
        success: true,
        ipAddress: '127.0.0.1',
      });
    }

    const all = await db.getDb();
    expect(all.usageLogs).toHaveLength(12);
    expect(all.usageLogs[0].textLength).toBe(9);
    expect(all.usageLogs[11].textLength).toBe(20);
  });

  it('computes getUserStatsSummary across all endpoints without 50-log truncation', async () => {
    const user = await db.createUser('stats@example.com', 'hash');
    const key = await db.generateApiKey('Stats Key', 'free', user.id);

    for (let i = 0; i < 55; i++) {
      await db.addUsageLog({
        userId: user.id,
        apiKey: key.key,
        endpoint: i % 2 === 0 ? 'optimize-prompt' : 'chat-completions',
        textLength: 20,
        lossesDetected: 2,
        tokensSaved: 10,
        success: i !== 0,
        ipAddress: '10.0.0.2',
      });
    }
    await db.addUsageLog({
      userId: user.id,
      apiKey: key.key,
      endpoint: 'alice',
      textLength: 15,
      lossesDetected: 1,
      success: true,
      ipAddress: '10.0.0.2',
    });

    const summary = await db.getUserStatsSummary(user.id);
    expect(summary.totalRequests).toBe(56);
    expect(summary.endpointsUsage['optimize-prompt']).toBe(28);
    expect(summary.endpointsUsage['chat-completions']).toBe(27);
    expect(summary.endpointsUsage.alice).toBe(1);
    expect(summary.tokensSaved).toBe(550);
    expect(summary.recentLogs).toHaveLength(15);
  });
});

describe('postgres mode guarantees', () => {
  it('inserts ip_address in Postgres addUsageLog and prevents silent local fallback in production', async () => {
    vi.resetModules();
    const queries: Array<{ sql: string; params?: any[] }> = [];
    let failConnect = false;

    vi.doMock('pg', () => {
      class MockPool {
        on() {}
        async connect() {
          if (failConnect) {
            throw new Error('pg connection refused');
          }
          return {
            async query(sql: string, params?: any[]) {
              queries.push({ sql, params });
              return { rows: [] };
            },
            release() {},
          };
        }
        async query(sql: string, params?: any[]) {
          queries.push({ sql, params });
          return { rows: [] };
        }
        async end() {}
      }
      return { default: { Pool: MockPool } };
    });

    process.env.DATABASE_URL = 'postgresql://user:pass@localhost:5432/lit';
    process.env.NODE_ENV = 'production';
    delete process.env.DB_ALLOW_LOCAL_FALLBACK;

    const pgDb = await import('./db');
    await pgDb.addUsageLog({
      userId: 7,
      apiKey: 'free',
      endpoint: 'optimize-prompt',
      textLength: 42,
      lossesDetected: 1,
      tokensSaved: 12,
      success: true,
      ipAddress: '203.0.113.5',
    });

    const insertLogQuery = queries.find(q => q.sql.includes('INSERT INTO usage_logs'));
    expect(insertLogQuery).toBeDefined();
    expect(insertLogQuery!.sql).toContain('ip_address');
    expect(insertLogQuery!.params).toContain('203.0.113.5');
    await pgDb.closeDb();

    // Now simulate Postgres failure during bootstrap in production without DB_ALLOW_LOCAL_FALLBACK
    vi.resetModules();
    failConnect = true;
    const failingPgDb = await import('./db');
    await expect(failingPgDb.getDb()).rejects.toThrow('pg connection refused');
    await failingPgDb.closeDb();
  });
});