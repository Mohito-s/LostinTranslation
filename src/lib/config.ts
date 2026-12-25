import { z } from 'zod';

export type RouterStrategy = 'free_first' | 'paid_first' | 'priority' | 'round_robin';

export interface AppConfig {
  port: number;
  publicUrl: string;
  corsOrigin: string;
  jsonBodyLimit: string;
  maxTextChars: number;
  minOptimizeChars: number;
  defaultTargetLanguage: string;
  defaultProxyReplyLanguage: string;
  defaultProxyModel: string;
  llmTimeoutMs: number;
  aliceTimeoutMs: number;
  promptCacheMaxEntries: number;
  promptCacheTtlMs: number;
  rateLimits: {
    freeIpDaily: number;
    freeKeyDaily: number;
    paidKeyDaily: number;
    authIpWindowMs: number;
    authIpMax: number;
  };
  auth: {
    pbkdf2Iterations: number;
    tokenTtlMs: number;
    allowDemoOAuth: boolean;
    allowSelfServePaidKeys: boolean;
  };
  db: {
    poolMax: number;
    idleTimeoutMs: number;
    connTimeoutMs: number;
    maxLocalLogs: number;
    allowLocalFallbackInProd: boolean;
  };
  router: {
    strategy: RouterStrategy;
    cooldownMs: number;
    blockChineseModels: boolean;
  };
}

const DEFAULT_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

function nonEmpty(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseBoolEnv(value: string | undefined, defaultValue: boolean): boolean {
  const clean = nonEmpty(value)?.toLowerCase();
  if (clean === undefined) return defaultValue;
  if (clean === 'true' || clean === '1' || clean === 'yes') return true;
  if (clean === 'false' || clean === '0' || clean === 'no') return false;
  throw new Error(`Invalid boolean environment value: "${value}"`);
}

const rawEnvSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  APP_URL: z.string().url().optional(),
  CORS_ORIGIN: z.string().min(1).default('*'),
  JSON_BODY_LIMIT: z.string().min(1).default('1mb'),
  LIT_MAX_TEXT_CHARS: z.coerce.number().int().min(100).max(500000).default(10000),
  LIT_MIN_OPTIMIZE_CHARS: z.coerce.number().int().min(0).max(100000).default(80),
  LIT_DEFAULT_TARGET_LANG: z.string().min(1).max(64).default('en'),
  LIT_PROXY_REPLY_LANG: z.string().min(1).max(64).default('Russian'),
  LIT_DEFAULT_PROXY_MODEL: z.string().min(1).max(128).default('gpt-4o'),
  LIT_LLM_TIMEOUT_MS: z.coerce.number().int().min(500).max(300000).default(20000),
  LIT_ALICE_TIMEOUT_MS: z.coerce.number().int().min(200).max(2900).default(1600),
  LIT_PROMPT_CACHE_MAX: z.coerce.number().int().min(0).max(50000).default(500),
  LIT_PROMPT_CACHE_TTL_MS: z.coerce.number().int().min(1000).max(7 * 24 * 60 * 60 * 1000).default(3600000),

  RATE_LIMIT_FREE_IP: z.coerce.number().int().min(1).default(10),
  RATE_LIMIT_FREE_KEY: z.coerce.number().int().min(1).default(50),
  RATE_LIMIT_PAID_KEY: z.coerce.number().int().min(1).default(1000),
  RATE_LIMIT_AUTH_WINDOW_MS: z.coerce.number().int().min(1000).default(900000),
  RATE_LIMIT_AUTH_MAX: z.coerce.number().int().min(1).default(30),

  PBKDF2_ITERATIONS: z.coerce.number().int().min(1000).max(2000000).default(10000),
  SESSION_TTL_MS: z.coerce.number().int().min(60000).default(DEFAULT_TOKEN_TTL_MS),

  DB_POOL_MAX: z.coerce.number().int().min(1).max(200).default(20),
  DB_IDLE_TIMEOUT_MS: z.coerce.number().int().min(500).default(30000),
  DB_CONN_TIMEOUT_MS: z.coerce.number().int().min(500).default(10000),
  LOCAL_DB_MAX_LOGS: z.coerce.number().int().min(10).max(1000000).default(10000),

  LIT_ROUTER_STRATEGY: z.enum(['free_first', 'paid_first', 'priority', 'round_robin']).default('free_first'),
  LIT_PROVIDER_COOLDOWN_MS: z.coerce.number().int().min(1000).max(3600000).default(60000),
});

let cachedConfig: AppConfig | null = null;
let cachedSnapshot = '';

function buildEnvSnapshot(env: NodeJS.ProcessEnv): string {
  const keys = [
    'NODE_ENV',
    'PORT',
    'APP_URL',
    'CORS_ORIGIN',
    'JSON_BODY_LIMIT',
    'LIT_MAX_TEXT_CHARS',
    'LIT_MIN_OPTIMIZE_CHARS',
    'LIT_DEFAULT_TARGET_LANG',
    'LIT_PROXY_REPLY_LANG',
    'LIT_DEFAULT_PROXY_MODEL',
    'LIT_LLM_TIMEOUT_MS',
    'LIT_ALICE_TIMEOUT_MS',
    'LIT_PROMPT_CACHE_MAX',
    'LIT_PROMPT_CACHE_TTL_MS',
    'RATE_LIMIT_FREE_IP',
    'RATE_LIMIT_FREE_KEY',
    'RATE_LIMIT_PAID_KEY',
    'RATE_LIMIT_AUTH_WINDOW_MS',
    'RATE_LIMIT_AUTH_MAX',
    'PBKDF2_ITERATIONS',
    'SESSION_TTL_MS',
    'ALLOW_DEMO_OAUTH',
    'ALLOW_SELF_SERVE_PAID_KEYS',
    'DB_POOL_MAX',
    'DB_IDLE_TIMEOUT_MS',
    'DB_CONN_TIMEOUT_MS',
    'LOCAL_DB_MAX_LOGS',
    'DB_ALLOW_LOCAL_FALLBACK',
    'LIT_ROUTER_STRATEGY',
    'LIT_PROVIDER_COOLDOWN_MS',
  ];
  return keys.map(k => `${k}=${env[k] ?? ''}`).join('\n');
}

export function resetConfigCache(): void {
  cachedConfig = null;
  cachedSnapshot = '';
}

export function getAppConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const snapshot = buildEnvSnapshot(env);
  if (cachedConfig && cachedSnapshot === snapshot) {
    return cachedConfig;
  }

  const normalized = {
    PORT: nonEmpty(env.PORT),
    APP_URL: nonEmpty(env.APP_URL),
    CORS_ORIGIN: nonEmpty(env.CORS_ORIGIN),
    JSON_BODY_LIMIT: nonEmpty(env.JSON_BODY_LIMIT),
    LIT_MAX_TEXT_CHARS: nonEmpty(env.LIT_MAX_TEXT_CHARS),
    LIT_MIN_OPTIMIZE_CHARS: nonEmpty(env.LIT_MIN_OPTIMIZE_CHARS),
    LIT_DEFAULT_TARGET_LANG: nonEmpty(env.LIT_DEFAULT_TARGET_LANG),
    LIT_PROXY_REPLY_LANG: nonEmpty(env.LIT_PROXY_REPLY_LANG),
    LIT_DEFAULT_PROXY_MODEL: nonEmpty(env.LIT_DEFAULT_PROXY_MODEL),
    LIT_LLM_TIMEOUT_MS: nonEmpty(env.LIT_LLM_TIMEOUT_MS),
    LIT_ALICE_TIMEOUT_MS: nonEmpty(env.LIT_ALICE_TIMEOUT_MS),
    LIT_PROMPT_CACHE_MAX: nonEmpty(env.LIT_PROMPT_CACHE_MAX),
    LIT_PROMPT_CACHE_TTL_MS: nonEmpty(env.LIT_PROMPT_CACHE_TTL_MS),
    RATE_LIMIT_FREE_IP: nonEmpty(env.RATE_LIMIT_FREE_IP),
    RATE_LIMIT_FREE_KEY: nonEmpty(env.RATE_LIMIT_FREE_KEY),
    RATE_LIMIT_PAID_KEY: nonEmpty(env.RATE_LIMIT_PAID_KEY),
    RATE_LIMIT_AUTH_WINDOW_MS: nonEmpty(env.RATE_LIMIT_AUTH_WINDOW_MS),
    RATE_LIMIT_AUTH_MAX: nonEmpty(env.RATE_LIMIT_AUTH_MAX),
    PBKDF2_ITERATIONS: nonEmpty(env.PBKDF2_ITERATIONS),
    SESSION_TTL_MS: nonEmpty(env.SESSION_TTL_MS),
    DB_POOL_MAX: nonEmpty(env.DB_POOL_MAX),
    DB_IDLE_TIMEOUT_MS: nonEmpty(env.DB_IDLE_TIMEOUT_MS),
    DB_CONN_TIMEOUT_MS: nonEmpty(env.DB_CONN_TIMEOUT_MS),
    LOCAL_DB_MAX_LOGS: nonEmpty(env.LOCAL_DB_MAX_LOGS),
    LIT_ROUTER_STRATEGY: nonEmpty(env.LIT_ROUTER_STRATEGY),
    LIT_PROVIDER_COOLDOWN_MS: nonEmpty(env.LIT_PROVIDER_COOLDOWN_MS),
  };

  const parsed = rawEnvSchema.parse(normalized);
  const isProd = env.NODE_ENV === 'production';

  const publicUrl = (parsed.APP_URL || `http://localhost:${parsed.PORT}`).replace(/\/+$/, '');

  const config: AppConfig = {
    port: parsed.PORT,
    publicUrl,
    corsOrigin: parsed.CORS_ORIGIN,
    jsonBodyLimit: parsed.JSON_BODY_LIMIT,
    maxTextChars: parsed.LIT_MAX_TEXT_CHARS,
    minOptimizeChars: parsed.LIT_MIN_OPTIMIZE_CHARS,
    defaultTargetLanguage: parsed.LIT_DEFAULT_TARGET_LANG,
    defaultProxyReplyLanguage: parsed.LIT_PROXY_REPLY_LANG,
    defaultProxyModel: parsed.LIT_DEFAULT_PROXY_MODEL,
    llmTimeoutMs: parsed.LIT_LLM_TIMEOUT_MS,
    aliceTimeoutMs: parsed.LIT_ALICE_TIMEOUT_MS,
    promptCacheMaxEntries: parsed.LIT_PROMPT_CACHE_MAX,
    promptCacheTtlMs: parsed.LIT_PROMPT_CACHE_TTL_MS,
    rateLimits: {
      freeIpDaily: parsed.RATE_LIMIT_FREE_IP,
      freeKeyDaily: parsed.RATE_LIMIT_FREE_KEY,
      paidKeyDaily: parsed.RATE_LIMIT_PAID_KEY,
      authIpWindowMs: parsed.RATE_LIMIT_AUTH_WINDOW_MS,
      authIpMax: parsed.RATE_LIMIT_AUTH_MAX,
    },
    auth: {
      pbkdf2Iterations: parsed.PBKDF2_ITERATIONS,
      tokenTtlMs: parsed.SESSION_TTL_MS,
      allowDemoOAuth: parseBoolEnv(env.ALLOW_DEMO_OAUTH, !isProd),
      allowSelfServePaidKeys: parseBoolEnv(env.ALLOW_SELF_SERVE_PAID_KEYS, !isProd),
    },
    db: {
      poolMax: parsed.DB_POOL_MAX,
      idleTimeoutMs: parsed.DB_IDLE_TIMEOUT_MS,
      connTimeoutMs: parsed.DB_CONN_TIMEOUT_MS,
      maxLocalLogs: parsed.LOCAL_DB_MAX_LOGS,
      allowLocalFallbackInProd: parseBoolEnv(env.DB_ALLOW_LOCAL_FALLBACK, false),
    },
    router: {
      strategy: parsed.LIT_ROUTER_STRATEGY,
      cooldownMs: parsed.LIT_PROVIDER_COOLDOWN_MS,
      blockChineseModels: true,
    },
  };

  cachedConfig = config;
  cachedSnapshot = snapshot;
  return config;
}
