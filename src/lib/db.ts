import pg from 'pg';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import logger from './logger';
import { getAppConfig } from './config';

// Define DB Interfaces
export interface ApiKey {
  id: string;
  userId?: number | string | null;
  key: string;
  maskedKey?: string;
  name: string;
  status: 'active' | 'revoked';
  createdAt: string;
  tier: 'free' | 'paid';
  usageCount: number;
}

export interface UsageLog {
  id: string;
  userId?: number | string | null;
  apiKey: string; // 'free' or actual key
  endpoint:
    | 'analyze'
    | 'enhance'
    | 'compare'
    | 'optimize-prompt'
    | 'chat-completions'
    | 'alice'
    | 'deepseek'
    | 'integrations'
    | string;
  timestamp: string;
  textLength: number;
  lossesDetected: number;
  tokensSaved?: number;
  success: boolean;
  ipAddress?: string;
}

export interface User {
  id: number | string;
  email: string;
  passwordHash: string;
  createdAt: string;
}

export interface DbSchema {
  users: User[];
  apiKeys: ApiKey[];
  usageLogs: UsageLog[];
}

export interface UserStatsSummary {
  totalRequests: number;
  successRate: number;
  lossesAvg: number;
  tokensSaved: number;
  endpointsUsage: Record<string, number> & {
    enhance: number;
    analyze: number;
    compare: number;
    'optimize-prompt': number;
    'chat-completions': number;
    alice: number;
    deepseek: number;
    integrations: number;
  };
  recentLogs: UsageLog[];
}

export function maskApiKey(key: string): string {
  if (!key || typeof key !== 'string') return '***';
  if (key.length <= 10) return `${key.slice(0, 4)}***`;
  return `${key.slice(0, 8)}...${key.slice(-4)}`;
}

function withMaskedKey(apiKey: ApiKey): ApiKey {
  return {
    ...apiKey,
    maskedKey: apiKey.maskedKey || maskApiKey(apiKey.key),
  };
}

const LOCAL_DB_PATH = path.join(process.cwd(), 'local_db.json');

// Initialize Connection Pool for Postgres if DATABASE_URL is set
const dbUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
let pool: pg.Pool | null = null;
let isPostgres = false;

function shouldAllowLocalFallback(): boolean {
  if (!dbUrl) return true;
  if (process.env.NODE_ENV !== 'production') return true;
  return getAppConfig().db.allowLocalFallbackInProd;
}

if (dbUrl) {
  try {
    const dbCfg = getAppConfig().db;
    pool = new pg.Pool({
      connectionString: dbUrl,
      max: dbCfg.poolMax,
      idleTimeoutMillis: dbCfg.idleTimeoutMs,
      connectionTimeoutMillis: dbCfg.connTimeoutMs,
      ssl: dbUrl.includes('supabase') || dbUrl.includes('neon') || dbUrl.includes('render')
        ? { rejectUnauthorized: false }
        : false,
    });

    pool.on('error', (err) => {
      logger.error({ err }, 'Unexpected error on idle PostgreSQL client');
    });

    isPostgres = true;
    logger.info('PostgreSQL/Supabase pool configured. Running on Postgres mode.');
  } catch (err) {
    if (!shouldAllowLocalFallback()) {
      logger.error({ err }, 'Failed to configure PostgreSQL pool in production with DB_ALLOW_LOCAL_FALLBACK=false.');
      throw err;
    }
    logger.error({ err }, 'Failed to configure PostgreSQL pool, falling back to local file:');
    isPostgres = false;
  }
} else {
  logger.info('No DATABASE_URL found. Running on Local File Database mode.');
}

export async function closeDb(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
    isPostgres = false;
  }
}

// Database bootstrapping on startup/first use
let dbBootstrapped = false;

async function bootstrapDb() {
  if (dbBootstrapped) return;
  dbBootstrapped = true;

  if (isPostgres && pool) {
    try {
      const client = await pool.connect();
      try {
        logger.info('Bootstrapping PostgreSQL tables...');
        await client.query(`
          CREATE TABLE IF NOT EXISTS users (
            id SERIAL PRIMARY KEY,
            email TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
          );
        `);

        await client.query(`
          CREATE TABLE IF NOT EXISTS api_keys (
            id TEXT PRIMARY KEY,
            user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
            key TEXT UNIQUE NOT NULL,
            name TEXT NOT NULL,
            status TEXT DEFAULT 'active',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            tier TEXT DEFAULT 'free',
            usage_count INTEGER DEFAULT 0
          );
        `);

        await client.query(`
          CREATE TABLE IF NOT EXISTS usage_logs (
            id TEXT PRIMARY KEY,
            user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
            api_key TEXT NOT NULL,
            endpoint TEXT NOT NULL,
            timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            text_length INTEGER NOT NULL,
            losses_detected INTEGER NOT NULL,
            tokens_saved INTEGER DEFAULT 0,
            success BOOLEAN NOT NULL,
            ip_address TEXT
          );
        `);

        await client.query(`ALTER TABLE usage_logs ADD COLUMN IF NOT EXISTS tokens_saved INTEGER DEFAULT 0;`);
        await client.query(`ALTER TABLE usage_logs ADD COLUMN IF NOT EXISTS ip_address TEXT;`);

        await client.query(`CREATE INDEX IF NOT EXISTS idx_api_keys_user_id ON api_keys(user_id);`);
        await client.query(`CREATE INDEX IF NOT EXISTS idx_usage_logs_user_id ON usage_logs(user_id);`);
        await client.query(`CREATE INDEX IF NOT EXISTS idx_usage_logs_api_key ON usage_logs(api_key);`);
        await client.query(`CREATE INDEX IF NOT EXISTS idx_usage_logs_ip_address ON usage_logs(ip_address);`);
        await client.query(`CREATE INDEX IF NOT EXISTS idx_usage_logs_timestamp ON usage_logs(timestamp);`);

        logger.info('PostgreSQL database bootstrapping completed successfully.');
      } finally {
        client.release();
      }
    } catch (err) {
      if (!shouldAllowLocalFallback()) {
        dbBootstrapped = false;
        logger.error({ err }, 'PostgreSQL bootstrap failed in production (local fallback disabled).');
        throw err;
      }
      logger.error({ err }, 'Failed to bootstrap PostgreSQL tables, falling back to local file mode.');
      isPostgres = false;
    }
  }

  // Handle local file initialization if in local mode
  if (!isPostgres) {
    if (!fs.existsSync(LOCAL_DB_PATH)) {
      const seedDemoKeys = process.env.SEED_DEMO_KEYS === 'true';
      if (seedDemoKeys) {
        logger.warn('SEED_DEMO_KEYS=true: seeding publicly-known demo API keys. Disable this in production!');
      }
      const initialDb: DbSchema = {
        users: [],
        apiKeys: seedDemoKeys
          ? [
              withMaskedKey({
                id: 'key_default_1',
                key: 'ltk_demokey12345',
                name: 'Default Production Key',
                status: 'active',
                createdAt: new Date().toISOString(),
                tier: 'paid',
                usageCount: 0,
                userId: null
              }),
              withMaskedKey({
                id: 'key_default_2',
                key: 'ltk_freekey98765',
                name: 'Sandbox Free Key',
                status: 'active',
                createdAt: new Date().toISOString(),
                tier: 'free',
                usageCount: 0,
                userId: null
              })
            ]
          : [],
        usageLogs: []
      };
      fs.writeFileSync(LOCAL_DB_PATH, JSON.stringify(initialDb, null, 2), 'utf-8');
      logger.info({ path: LOCAL_DB_PATH }, 'Initialized clean local database');
    }
  }
}

// -------------------------------------------------------------
// Core Database APIs
// -------------------------------------------------------------

// Read entire DB (mainly for rate-limit and dashboard compatibility)
export async function getDb(): Promise<DbSchema> {
  await bootstrapDb();

  if (isPostgres && pool) {
    try {
      const maxLogs = getAppConfig().db.maxLocalLogs;
      const usersRes = await pool.query('SELECT * FROM users ORDER BY id ASC');
      const keysRes = await pool.query('SELECT * FROM api_keys ORDER BY created_at DESC');
      const logsRes = await pool.query('SELECT * FROM usage_logs ORDER BY timestamp DESC LIMIT $1', [maxLogs]);

      const users: User[] = usersRes.rows.map(r => ({
        id: r.id,
        email: r.email,
        passwordHash: r.password_hash,
        createdAt: new Date(r.created_at).toISOString()
      }));

      const apiKeys: ApiKey[] = keysRes.rows.map(r =>
        withMaskedKey({
          id: r.id,
          userId: r.user_id,
          key: r.key,
          name: r.name,
          status: r.status as 'active' | 'revoked',
          createdAt: new Date(r.created_at).toISOString(),
          tier: r.tier as 'free' | 'paid',
          usageCount: r.usage_count || 0
        })
      );

      const usageLogs: UsageLog[] = logsRes.rows.map(r => ({
        id: r.id,
        userId: r.user_id,
        apiKey: r.api_key,
        endpoint: r.endpoint as UsageLog['endpoint'],
        timestamp: new Date(r.timestamp).toISOString(),
        textLength: r.text_length,
        lossesDetected: r.losses_detected,
        tokensSaved: r.tokens_saved ?? 0,
        success: r.success,
        ipAddress: r.ip_address
      }));

      return { users, apiKeys, usageLogs };
    } catch (err) {
      if (!shouldAllowLocalFallback()) {
        logger.error({ err }, 'Error fetching data from PostgreSQL in production (local fallback disabled).');
        throw err;
      }
      logger.error({ err }, 'Error fetching data from PostgreSQL, falling back to local file:');
    }
  }

  // Fallback to local file read
  try {
    const raw = fs.readFileSync(LOCAL_DB_PATH, 'utf-8');
    const parsed = JSON.parse(raw) as DbSchema;
    return {
      users: parsed.users || [],
      apiKeys: (parsed.apiKeys || []).map(withMaskedKey),
      usageLogs: parsed.usageLogs || [],
    };
  } catch (err) {
    logger.error({ err }, 'Failed to read local DB, returning empty schema:');
    return { users: [], apiKeys: [], usageLogs: [] };
  }
}

export interface RecentLogsStats {
  count: number;
  oldestTimestamp?: string;
}

export async function getRecentLogsStats(filter: {
  apiKey?: string;
  ipAddress?: string;
  since: Date;
}): Promise<RecentLogsStats> {
  await bootstrapDb();

  if (isPostgres && pool) {
    try {
      if (filter.apiKey) {
        const res = await pool.query(
          'SELECT COUNT(*)::int AS count, MIN(timestamp) AS oldest FROM usage_logs WHERE api_key = $1 AND timestamp > $2',
          [filter.apiKey, filter.since.toISOString()]
        );
        return {
          count: res.rows[0]?.count || 0,
          oldestTimestamp: res.rows[0]?.oldest ? new Date(res.rows[0].oldest).toISOString() : undefined,
        };
      } else if (filter.ipAddress) {
        const res = await pool.query(
          `SELECT COUNT(*)::int AS count, MIN(timestamp) AS oldest FROM usage_logs 
           WHERE (api_key IS NULL OR api_key = 'free') AND ip_address = $1 AND timestamp > $2`,
          [filter.ipAddress, filter.since.toISOString()]
        );
        return {
          count: res.rows[0]?.count || 0,
          oldestTimestamp: res.rows[0]?.oldest ? new Date(res.rows[0].oldest).toISOString() : undefined,
        };
      }
    } catch (err) {
      if (!shouldAllowLocalFallback()) {
        logger.error({ err }, 'Error querying recent log stats from PostgreSQL in production.');
        throw err;
      }
      logger.error({ err }, 'Error querying recent log stats from PostgreSQL:');
    }
  }

  // Fallback to local
  const db = await getDb();
  if (filter.apiKey) {
    const keyLogs = db.usageLogs.filter(
      l => l.apiKey === filter.apiKey && new Date(l.timestamp) > filter.since
    );
    return {
      count: keyLogs.length,
      oldestTimestamp: keyLogs.length > 0 ? keyLogs[0].timestamp : undefined,
    };
  } else if (filter.ipAddress) {
    const anonLogs = db.usageLogs.filter(
      l => (!l.apiKey || l.apiKey === 'free') && l.ipAddress === filter.ipAddress && new Date(l.timestamp) > filter.since
    );
    return {
      count: anonLogs.length,
      oldestTimestamp: anonLogs.length > 0 ? anonLogs[0].timestamp : undefined,
    };
  }

  return { count: 0 };
}

// Write helper for local file database (Atomic write)
function saveLocalDb(data: DbSchema): void {
  try {
    const tempPath = `${LOCAL_DB_PATH}.tmp.${crypto.randomBytes(4).toString('hex')}`;
    fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), 'utf-8');
    fs.renameSync(tempPath, LOCAL_DB_PATH);
  } catch (err) {
    logger.error({ err }, 'Failed to save local database:');
  }
}

// Concurrency lock for local DB operations
let localDbLock = Promise.resolve();
async function withLocalDbLock<T>(fn: () => Promise<T>): Promise<T> {
  const currentLock = localDbLock;
  let resolveLock!: () => void;
  localDbLock = new Promise(resolve => { resolveLock = resolve; });

  await currentLock;
  try {
    return await fn();
  } finally {
    resolveLock();
  }
}

// -------------------------------------------------------------
// Authentication / User Queries
// -------------------------------------------------------------

export async function createUser(email: string, passwordHash: string): Promise<User> {
  await bootstrapDb();
  const emailLower = email.trim().toLowerCase();

  if (isPostgres && pool) {
    try {
      const res = await pool.query(
        'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING *',
        [emailLower, passwordHash]
      );
      const row = res.rows[0];
      return {
        id: row.id,
        email: row.email,
        passwordHash: row.password_hash,
        createdAt: new Date(row.created_at).toISOString()
      };
    } catch (err) {
      logger.error({ err }, 'Error in Postgres createUser:');
      throw err;
    }
  }

  // Local Mode
  return withLocalDbLock(async () => {
    const db = await getDb();
    const existing = db.users.find(u => u.email === emailLower);
    if (existing) {
      throw new Error('User already exists');
    }

    const maxNumericId = db.users.reduce((max, u) => {
      const n = typeof u.id === 'number' ? u.id : Number(u.id);
      return Number.isFinite(n) && n > max ? n : max;
    }, 0);
    const id = maxNumericId + 1;

    const newUser: User = {
      id,
      email: emailLower,
      passwordHash,
      createdAt: new Date().toISOString()
    };

    db.users.push(newUser);
    saveLocalDb(db);
    return newUser;
  });
}

export async function getUserByEmail(email: string): Promise<User | null> {
  await bootstrapDb();
  const emailLower = email.trim().toLowerCase();

  if (isPostgres && pool) {
    try {
      const res = await pool.query('SELECT * FROM users WHERE email = $1 LIMIT 1', [emailLower]);
      if (res.rows.length === 0) return null;
      const row = res.rows[0];
      return {
        id: row.id,
        email: row.email,
        passwordHash: row.password_hash,
        createdAt: new Date(row.created_at).toISOString()
      };
    } catch (err) {
      logger.error({ err }, 'Error in Postgres getUserByEmail:');
      if (!shouldAllowLocalFallback()) throw err;
      return null;
    }
  }

  // Local Mode
  const db = await getDb();
  const user = db.users.find(u => u.email === emailLower);
  return user || null;
}

export async function getUserById(id: number | string): Promise<User | null> {
  await bootstrapDb();

  if (isPostgres && pool) {
    try {
      const res = await pool.query('SELECT * FROM users WHERE id = $1 LIMIT 1', [id]);
      if (res.rows.length === 0) return null;
      const row = res.rows[0];
      return {
        id: row.id,
        email: row.email,
        passwordHash: row.password_hash,
        createdAt: new Date(row.created_at).toISOString()
      };
    } catch (err) {
      logger.error({ err }, 'Error in Postgres getUserById:');
      if (!shouldAllowLocalFallback()) throw err;
      return null;
    }
  }

  // Local Mode
  const db = await getDb();
  const user = db.users.find(u => String(u.id) === String(id));
  return user || null;
}

// -------------------------------------------------------------
// API Key Queries
// -------------------------------------------------------------

export async function generateApiKey(name: string, tier: 'free' | 'paid', userId: number | string): Promise<ApiKey> {
  await bootstrapDb();
  const id = 'key_' + crypto.randomBytes(6).toString('hex');

  // Generate 24 hex characters (12 random bytes) for the token
  const key = `ltk_${crypto.randomBytes(12).toString('hex')}`;

  const newKey: ApiKey = withMaskedKey({
    id,
    userId,
    key,
    name: name || 'Key',
    status: 'active',
    createdAt: new Date().toISOString(),
    tier,
    usageCount: 0
  });

  if (isPostgres && pool) {
    try {
      await pool.query(
        'INSERT INTO api_keys (id, user_id, key, name, status, tier, usage_count) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [id, userId, key, newKey.name, 'active', tier, 0]
      );
      return newKey;
    } catch (err) {
      logger.error({ err }, 'Error in Postgres generateApiKey:');
      throw err;
    }
  }

  // Local Mode
  return withLocalDbLock(async () => {
    const db = await getDb();
    db.apiKeys.push(newKey);
    saveLocalDb(db);
    return newKey;
  });
}

export async function revokeApiKey(keyString: string, userId: number | string): Promise<boolean> {
  await bootstrapDb();

  if (isPostgres && pool) {
    try {
      const res = await pool.query(
        "UPDATE api_keys SET status = 'revoked' WHERE key = $1 AND user_id = $2 RETURNING id",
        [keyString, userId]
      );
      return res.rows.length > 0;
    } catch (err) {
      logger.error({ err }, 'Error in Postgres revokeApiKey:');
      if (!shouldAllowLocalFallback()) throw err;
      return false;
    }
  }

  // Local Mode
  return withLocalDbLock(async () => {
    const db = await getDb();
    const index = db.apiKeys.findIndex(k => k.key === keyString && String(k.userId) === String(userId));
    if (index !== -1) {
      db.apiKeys[index].status = 'revoked';
      saveLocalDb(db);
      return true;
    }
    return false;
  });
}

export async function validateApiKey(keyString: string): Promise<ApiKey | null> {
  if (!keyString || typeof keyString !== 'string' || keyString.length > 100) {
    return null;
  }
  await bootstrapDb();

  if (isPostgres && pool) {
    try {
      const res = await pool.query(
        "SELECT * FROM api_keys WHERE key = $1 AND status = 'active' LIMIT 1",
        [keyString]
      );
      if (res.rows.length === 0) return null;
      const row = res.rows[0];
      return withMaskedKey({
        id: row.id,
        userId: row.user_id,
        key: row.key,
        name: row.name,
        status: row.status as 'active' | 'revoked',
        createdAt: new Date(row.created_at).toISOString(),
        tier: row.tier as 'free' | 'paid',
        usageCount: row.usage_count || 0
      });
    } catch (err) {
      logger.error({ err }, 'Error in Postgres validateApiKey:');
      if (!shouldAllowLocalFallback()) throw err;
      return null;
    }
  }

  // Local Mode
  const db = await getDb();
  const keyObj = db.apiKeys.find(k => k.key === keyString && k.status === 'active');
  return keyObj ? withMaskedKey(keyObj) : null;
}

export async function getUserKeys(userId: number | string): Promise<ApiKey[]> {
  await bootstrapDb();

  if (isPostgres && pool) {
    try {
      const res = await pool.query(
        'SELECT * FROM api_keys WHERE user_id = $1 ORDER BY created_at DESC',
        [userId]
      );
      return res.rows.map(row =>
        withMaskedKey({
          id: row.id,
          userId: row.user_id,
          key: row.key,
          name: row.name,
          status: row.status as 'active' | 'revoked',
          createdAt: new Date(row.created_at).toISOString(),
          tier: row.tier as 'free' | 'paid',
          usageCount: row.usage_count || 0
        })
      );
    } catch (err) {
      logger.error({ err }, 'Error in Postgres getUserKeys:');
      if (!shouldAllowLocalFallback()) throw err;
      return [];
    }
  }

  // Local Mode
  const db = await getDb();
  return db.apiKeys.filter(k => String(k.userId) === String(userId)).map(withMaskedKey);
}

// -------------------------------------------------------------
// Usage Log Queries
// -------------------------------------------------------------

export async function addUsageLog(log: Omit<UsageLog, 'id' | 'timestamp'>): Promise<void> {
  await bootstrapDb();
  const id = 'log_' + crypto.randomBytes(6).toString('hex');
  const timestamp = new Date().toISOString();

  // Resolve matching key to find associated user_id if present
  let resolvedUserId = log.userId || null;
  if (!resolvedUserId && log.apiKey && log.apiKey !== 'free') {
    const keyDetails = await validateApiKey(log.apiKey);
    if (keyDetails) {
      resolvedUserId = keyDetails.userId || null;
    }
  }

  if (isPostgres && pool) {
    try {
      // 1. Write the transaction log (including ip_address and tokens_saved)
      await pool.query(
        'INSERT INTO usage_logs (id, user_id, api_key, endpoint, text_length, losses_detected, tokens_saved, success, ip_address) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
        [
          id,
          resolvedUserId,
          log.apiKey,
          log.endpoint,
          log.textLength,
          log.lossesDetected,
          log.tokensSaved ?? 0,
          log.success,
          log.ipAddress || null,
        ]
      );

      // 2. Increment key usage_count if applicable
      if (log.apiKey && log.apiKey !== 'free') {
        await pool.query(
          'UPDATE api_keys SET usage_count = usage_count + 1 WHERE key = $1',
          [log.apiKey]
        );
      }
      return;
    } catch (err) {
      logger.error({ err }, 'Error in Postgres addUsageLog:');
      if (!shouldAllowLocalFallback()) throw err;
    }
  }

  // Local Mode
  await withLocalDbLock(async () => {
    const db = await getDb();
    const newLog: UsageLog = {
      ...log,
      id,
      userId: resolvedUserId,
      tokensSaved: log.tokensSaved ?? 0,
      timestamp
    };
    db.usageLogs.push(newLog);

    const { maxLocalLogs } = getAppConfig().db;
    if (db.usageLogs.length > maxLocalLogs) {
      db.usageLogs = db.usageLogs.slice(-maxLocalLogs);
    }

    // Increment usage count locally
    if (log.apiKey && log.apiKey !== 'free') {
      const kIdx = db.apiKeys.findIndex(k => k.key === log.apiKey);
      if (kIdx !== -1) {
        db.apiKeys[kIdx].usageCount = (db.apiKeys[kIdx].usageCount || 0) + 1;
      }
    }

    saveLocalDb(db);
  });
}

export async function getUserLogs(userId: number | string): Promise<UsageLog[]> {
  await bootstrapDb();

  if (isPostgres && pool) {
    try {
      const res = await pool.query(
        'SELECT * FROM usage_logs WHERE user_id = $1 ORDER BY timestamp DESC LIMIT 50',
        [userId]
      );
      return res.rows.map(row => ({
        id: row.id,
        userId: row.user_id,
        apiKey: row.api_key,
        endpoint: row.endpoint as UsageLog['endpoint'],
        timestamp: new Date(row.timestamp).toISOString(),
        textLength: row.text_length,
        lossesDetected: row.losses_detected,
        tokensSaved: row.tokens_saved ?? 0,
        success: row.success,
        ipAddress: row.ip_address
      }));
    } catch (err) {
      logger.error({ err }, 'Error in Postgres getUserLogs:');
      if (!shouldAllowLocalFallback()) throw err;
      return [];
    }
  }

  // Local Mode
  const db = await getDb();
  return db.usageLogs.filter(log => String(log.userId) === String(userId));
}

function createEmptyEndpointsUsage(): UserStatsSummary['endpointsUsage'] {
  return {
    enhance: 0,
    analyze: 0,
    compare: 0,
    'optimize-prompt': 0,
    'chat-completions': 0,
    alice: 0,
    deepseek: 0,
    integrations: 0,
  };
}

export async function getUserStatsSummary(userId: number | string): Promise<UserStatsSummary> {
  await bootstrapDb();
  const endpointsUsage = createEmptyEndpointsUsage();

  if (isPostgres && pool) {
    try {
      const aggRes = await pool.query(
        `SELECT
           COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE success)::int AS success_count,
           COALESCE(SUM(losses_detected), 0)::int AS total_losses,
           COALESCE(SUM(tokens_saved), 0)::int AS total_tokens_saved
         FROM usage_logs
         WHERE user_id = $1`,
        [userId]
      );

      const epRes = await pool.query(
        `SELECT endpoint, COUNT(*)::int AS count
         FROM usage_logs
         WHERE user_id = $1
         GROUP BY endpoint`,
        [userId]
      );

      const recentRes = await pool.query(
        'SELECT * FROM usage_logs WHERE user_id = $1 ORDER BY timestamp DESC LIMIT 15',
        [userId]
      );

      const row = aggRes.rows[0] || {};
      const totalRequests = Number(row.total) || 0;
      const successCount = Number(row.success_count) || 0;
      const totalLosses = Number(row.total_losses) || 0;
      const tokensSaved = Number(row.total_tokens_saved) || 0;

      for (const epRow of epRes.rows) {
        const epName = String(epRow.endpoint || '');
        if (epName) {
          endpointsUsage[epName] = (endpointsUsage[epName] || 0) + (Number(epRow.count) || 0);
        }
      }

      const recentLogs: UsageLog[] = recentRes.rows.map(r => ({
        id: r.id,
        userId: r.user_id,
        apiKey: r.api_key,
        endpoint: r.endpoint as UsageLog['endpoint'],
        timestamp: new Date(r.timestamp).toISOString(),
        textLength: r.text_length,
        lossesDetected: r.losses_detected,
        tokensSaved: r.tokens_saved ?? 0,
        success: r.success,
        ipAddress: r.ip_address
      }));

      return {
        totalRequests,
        successRate: totalRequests > 0 ? Math.round((successCount / totalRequests) * 100) : 100,
        lossesAvg: totalRequests > 0 ? parseFloat((totalLosses / totalRequests).toFixed(1)) : 0,
        tokensSaved,
        endpointsUsage,
        recentLogs,
      };
    } catch (err) {
      logger.error({ err }, 'Error in Postgres getUserStatsSummary:');
      if (!shouldAllowLocalFallback()) throw err;
    }
  }

  // Local Mode
  const db = await getDb();
  const userLogs = db.usageLogs.filter(log => String(log.userId) === String(userId));
  const totalRequests = userLogs.length;
  const successCount = userLogs.filter(l => l.success).length;
  const totalLosses = userLogs.reduce((sum, l) => sum + (l.lossesDetected || 0), 0);
  const tokensSaved = userLogs.reduce((sum, l) => sum + (l.tokensSaved || 0), 0);

  for (const log of userLogs) {
    const ep = String(log.endpoint || '');
    if (ep) {
      endpointsUsage[ep] = (endpointsUsage[ep] || 0) + 1;
    }
  }

  const recentLogs = [...userLogs]
    .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
    .slice(0, 15);

  return {
    totalRequests,
    successRate: totalRequests > 0 ? Math.round((successCount / totalRequests) * 100) : 100,
    lossesAvg: totalRequests > 0 ? parseFloat((totalLosses / totalRequests).toFixed(1)) : 0,
    tokensSaved,
    endpointsUsage,
    recentLogs,
  };
}
