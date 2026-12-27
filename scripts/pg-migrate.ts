import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import pg from 'pg';
import type { DbSchema } from '../src/lib/db';

export interface PgMigrateSummary {
  sourceFile: string;
  dryRun: boolean;
  usersRead: number;
  usersMigrated: number;
  apiKeysRead: number;
  apiKeysMigrated: number;
  usageLogsRead: number;
  usageLogsMigrated: number;
}

export interface PgClientLike {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number | null }>;
  release(): void;
}

export interface PgPoolLike {
  connect(): Promise<PgClientLike>;
  end(): Promise<void>;
}

const SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  );`,
  `CREATE TABLE IF NOT EXISTS api_keys (
    id TEXT PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    key TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    status TEXT DEFAULT 'active',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    tier TEXT DEFAULT 'free',
    usage_count INTEGER DEFAULT 0
  );`,
  `CREATE TABLE IF NOT EXISTS usage_logs (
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
  );`,
  `ALTER TABLE usage_logs ADD COLUMN IF NOT EXISTS tokens_saved INTEGER DEFAULT 0;`,
  `ALTER TABLE usage_logs ADD COLUMN IF NOT EXISTS ip_address TEXT;`,
  `CREATE INDEX IF NOT EXISTS idx_api_keys_user_id ON api_keys(user_id);`,
  `CREATE INDEX IF NOT EXISTS idx_usage_logs_user_id ON usage_logs(user_id);`,
  `CREATE INDEX IF NOT EXISTS idx_usage_logs_api_key ON usage_logs(api_key);`,
  `CREATE INDEX IF NOT EXISTS idx_usage_logs_ip_address ON usage_logs(ip_address);`,
  `CREATE INDEX IF NOT EXISTS idx_usage_logs_timestamp ON usage_logs(timestamp);`,
];

export async function migrateLocalDbToPostgres(options: {
  localDbPath: string;
  pool: PgPoolLike;
  dryRun?: boolean;
}): Promise<PgMigrateSummary> {
  const dryRun = Boolean(options.dryRun);
  if (!fs.existsSync(options.localDbPath)) {
    throw new Error(`Local DB file not found: ${options.localDbPath}`);
  }

  const raw = fs.readFileSync(options.localDbPath, 'utf8').replace(/^\uFEFF/, '');
  const parsed = JSON.parse(raw) as Partial<DbSchema>;
  const users = Array.isArray(parsed.users) ? parsed.users : [];
  const apiKeys = Array.isArray(parsed.apiKeys) ? parsed.apiKeys : [];
  const usageLogs = Array.isArray(parsed.usageLogs) ? parsed.usageLogs : [];

  const summary: PgMigrateSummary = {
    sourceFile: options.localDbPath,
    dryRun,
    usersRead: users.length,
    usersMigrated: 0,
    apiKeysRead: apiKeys.length,
    apiKeysMigrated: 0,
    usageLogsRead: usageLogs.length,
    usageLogsMigrated: 0,
  };

  if (dryRun) {
    return summary;
  }

  const client = await options.pool.connect();
  try {
    await client.query('BEGIN');

    for (const stmt of SCHEMA_SQL) {
      await client.query(stmt);
    }

    // Map old user IDs (which might be numeric or string) to actual PostgreSQL integer user IDs
    const userIdMap = new Map<string, number>();

    for (const user of users) {
      const normalizedEmail = String(user.email || '').trim().toLowerCase();
      if (!normalizedEmail || !user.passwordHash) continue;

      const inserted = await client.query(
        `INSERT INTO users (email, password_hash, created_at)
         VALUES ($1, $2, COALESCE($3::timestamp, CURRENT_TIMESTAMP))
         ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email
         RETURNING id`,
        [normalizedEmail, user.passwordHash, user.createdAt || null]
      );
      const pgUserId = Number(inserted.rows[0]?.id);
      if (Number.isFinite(pgUserId)) {
        userIdMap.set(String(user.id), pgUserId);
        summary.usersMigrated++;
      }
    }

    for (const keyObj of apiKeys) {
      if (!keyObj.id || !keyObj.key) continue;
      const mappedUserId =
        keyObj.userId !== null && keyObj.userId !== undefined
          ? userIdMap.get(String(keyObj.userId)) ?? null
          : null;

      const res = await client.query(
        `INSERT INTO api_keys (id, user_id, key, name, status, created_at, tier, usage_count)
         VALUES ($1, $2, $3, $4, $5, COALESCE($6::timestamp, CURRENT_TIMESTAMP), $7, $8)
         ON CONFLICT (key) DO NOTHING`,
        [
          String(keyObj.id),
          mappedUserId,
          String(keyObj.key),
          String(keyObj.name || 'Migrated Key'),
          keyObj.status === 'revoked' ? 'revoked' : 'active',
          keyObj.createdAt || null,
          keyObj.tier === 'paid' ? 'paid' : 'free',
          Number(keyObj.usageCount || 0),
        ]
      );
      if ((res.rowCount ?? 1) > 0) {
        summary.apiKeysMigrated++;
      }
    }

    for (const log of usageLogs) {
      if (!log.id || !log.endpoint) continue;
      const mappedUserId =
        log.userId !== null && log.userId !== undefined
          ? userIdMap.get(String(log.userId)) ?? null
          : null;

      const res = await client.query(
        `INSERT INTO usage_logs (id, user_id, api_key, endpoint, timestamp, text_length, losses_detected, tokens_saved, success, ip_address)
         VALUES ($1, $2, $3, $4, COALESCE($5::timestamp, CURRENT_TIMESTAMP), $6, $7, $8, $9, $10)
         ON CONFLICT (id) DO NOTHING`,
        [
          String(log.id),
          mappedUserId,
          String(log.apiKey || 'free'),
          String(log.endpoint),
          log.timestamp || null,
          Number(log.textLength || 0),
          Number(log.lossesDetected || 0),
          Number(log.tokensSaved || 0),
          Boolean(log.success),
          log.ipAddress || null,
        ]
      );
      if ((res.rowCount ?? 1) > 0) {
        summary.usageLogsMigrated++;
      }
    }

    await client.query('COMMIT');
    return summary;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function main() {
  const argv = process.argv.slice(2);
  let filePath = path.join(process.cwd(), 'local_db.json');
  let dryRun = false;

  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dry-run') dryRun = true;
    else if (argv[i] === '--file' && argv[i + 1]) filePath = path.resolve(argv[++i]);
  }

  const dbUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!dryRun && !dbUrl) {
    console.error('DATABASE_URL (or POSTGRES_URL) is required unless --dry-run is specified.');
    process.exit(2);
  }

  const pool = dryRun
    ? ({ connect: async () => { throw new Error('unused in dry-run'); }, end: async () => {} } as PgPoolLike)
    : new pg.Pool({
        connectionString: dbUrl,
        ssl: dbUrl!.includes('supabase') || dbUrl!.includes('neon') || dbUrl!.includes('render')
          ? { rejectUnauthorized: false }
          : false,
      });

  try {
    const summary = await migrateLocalDbToPostgres({ localDbPath: filePath, pool, dryRun });
    console.log('\nLostInTranslation PostgreSQL Migration Summary:');
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await pool.end();
  }
}

const isDirectRun =
  (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) ||
  (process.env.NODE_ENV !== 'test' &&
    Boolean(process.argv[1]) &&
    /(?:^|[\\/])pg-migrate\.(?:ts|js|cjs|mjs)$/.test(process.argv[1]));
if (isDirectRun) {
  main().catch(err => {
    console.error('pg:migrate failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
