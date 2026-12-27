import { getRecentLogsStats, ApiKey } from './db';
import { getAppConfig } from './config';
import { incrementRedisWindow, isRedisConfigured } from './redisClient';

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetHours: number;
  retryAfterSeconds?: number;
  store?: 'redis' | 'memory';
  error?: string;
}

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const MAX_IN_MEMORY_BUCKETS = 5000;

// Per-bucket async serialization queue to eliminate TOCTOU races
const bucketLocks = new Map<string, Promise<void>>();
// Short/sliding-window reservation tracker reconciled against DB counts
const recentGrants = new Map<string, number[]>();
// In-memory sliding-window buckets for auth endpoints (/api/auth/login, /api/auth/register)
const authBuckets = new Map<string, number[]>();

async function withBucketLock<T>(bucketKey: string, fn: () => Promise<T>): Promise<T> {
  const prev = bucketLocks.get(bucketKey) || Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>(resolve => {
    release = resolve;
  });
  const tail = prev.then(() => current, () => current);
  bucketLocks.set(bucketKey, tail);

  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (bucketLocks.get(bucketKey) === tail) {
      bucketLocks.delete(bucketKey);
    }
  }
}

function pruneMapIfNeeded(map: Map<string, number[]>, cutoffMs: number): void {
  if (map.size <= MAX_IN_MEMORY_BUCKETS) return;
  for (const [k, list] of map.entries()) {
    const active = list.filter(ts => ts > cutoffMs);
    if (active.length === 0) {
      map.delete(k);
    } else {
      map.set(k, active);
    }
  }
  while (map.size > MAX_IN_MEMORY_BUCKETS) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

export function resetRateLimitState(): void {
  bucketLocks.clear();
  recentGrants.clear();
  authBuckets.clear();
}

/**
 * Checks rate limit for a request.
 * Uses per-key/IP serialization mutex + in-memory grant tracking to prevent TOCTOU races.
 * If apiKey is provided and valid, it uses key limits.
 * Otherwise, it falls back to IP-based rate limiting.
 */
export async function checkRateLimit(ipAddress: string, apiKeyObj: ApiKey | null): Promise<RateLimitResult> {
  const { freeIpDaily, freeKeyDaily, paidKeyDaily } = getAppConfig().rateLimits;

  const isKey = Boolean(apiKeyObj);
  const bucketKey = isKey ? `key:${apiKeyObj!.key}` : `ip:${ipAddress || 'unknown'}`;
  const limit = isKey
    ? (apiKeyObj!.tier === 'paid' ? paidKeyDaily : freeKeyDaily)
    : freeIpDaily;

  // Optional distributed Redis backend (REDIS_URL or UPSTASH_REDIS_REST_URL)
  if (isRedisConfigured()) {
    const redisRes = await incrementRedisWindow(`lit:rl:${bucketKey}`, ONE_DAY_MS);
    if (redisRes) {
      const allowed = redisRes.count <= limit;
      const effectiveUsedBefore = Math.max(0, redisRes.count - 1);
      const remaining = allowed ? Math.max(0, limit - effectiveUsedBefore) : 0;
      const resetHours = Math.max(0.1, parseFloat((Math.max(1000, redisRes.ttlMs) / (1000 * 60 * 60)).toFixed(1)));
      return {
        allowed,
        limit,
        remaining,
        resetHours,
        store: 'redis',
        ...(!allowed ? { retryAfterSeconds: Math.max(1, Math.ceil(redisRes.ttlMs / 1000)) } : {}),
      };
    }
  }

  return withBucketLock(bucketKey, async () => {
    const nowMs = Date.now();
    const oneDayAgoMs = nowMs - ONE_DAY_MS;
    const oneDayAgo = new Date(oneDayAgoMs);

    const stats = isKey
      ? await getRecentLogsStats({ apiKey: apiKeyObj!.key, since: oneDayAgo })
      : await getRecentLogsStats({ ipAddress, since: oneDayAgo });

    const dbCount = Math.max(0, stats.count);
    const grants = (recentGrants.get(bucketKey) || []).filter(ts => ts > oneDayAgoMs);

    // Reconcile pre-existing DB logs (e.g., from prior process or direct addUsageLog calls)
    if (grants.length < dbCount) {
      const oldestMs = stats.oldestTimestamp ? new Date(stats.oldestTimestamp).getTime() : nowMs;
      const missing = dbCount - grants.length;
      for (let i = 0; i < missing; i++) {
        grants.unshift(oldestMs);
      }
    }

    const effectiveCount = Math.max(dbCount, grants.length);
    const allowed = effectiveCount < limit;
    const remaining = Math.max(0, limit - effectiveCount);

    if (allowed) {
      grants.push(nowMs);
      recentGrants.set(bucketKey, grants);
      pruneMapIfNeeded(recentGrants, oneDayAgoMs);
    } else if (grants.length > 0) {
      recentGrants.set(bucketKey, grants);
    }

    let resetHours = 24;
    const oldestTimestampMs = stats.oldestTimestamp
      ? new Date(stats.oldestTimestamp).getTime()
      : (grants.length > 0 ? grants[0] : undefined);

    if (oldestTimestampMs !== undefined && Number.isFinite(oldestTimestampMs)) {
      const msToReset = oldestTimestampMs + ONE_DAY_MS - nowMs;
      resetHours = Math.max(0.1, parseFloat((msToReset / (1000 * 60 * 60)).toFixed(1)));
    }

    return {
      allowed,
      limit,
      remaining,
      resetHours,
      store: 'memory',
    };
  });
}

/**
 * Lightweight sliding-window in-memory rate limiter for /api/auth/register and /api/auth/login.
 */
export function checkAuthRateLimit(ipAddress: string): RateLimitResult {
  const { authIpWindowMs, authIpMax } = getAppConfig().rateLimits;
  const nowMs = Date.now();
  const cutoffMs = nowMs - authIpWindowMs;
  const bucketKey = `auth:${ipAddress || 'unknown'}`;

  const active = (authBuckets.get(bucketKey) || []).filter(ts => ts > cutoffMs);
  const allowed = active.length < authIpMax;

  if (allowed) {
    active.push(nowMs);
    authBuckets.set(bucketKey, active);
    pruneMapIfNeeded(authBuckets, cutoffMs);
    const remaining = Math.max(0, authIpMax - active.length);
    const msToReset = active.length > 0 ? active[0] + authIpWindowMs - nowMs : authIpWindowMs;
    return {
      allowed: true,
      limit: authIpMax,
      remaining,
      resetHours: Math.max(0.1, parseFloat((msToReset / (1000 * 60 * 60)).toFixed(2))),
    };
  }

  authBuckets.set(bucketKey, active);
  const msToReset = active.length > 0 ? Math.max(1000, active[0] + authIpWindowMs - nowMs) : authIpWindowMs;
  return {
    allowed: false,
    limit: authIpMax,
    remaining: 0,
    resetHours: Math.max(0.1, parseFloat((msToReset / (1000 * 60 * 60)).toFixed(2))),
    retryAfterSeconds: Math.max(1, Math.ceil(msToReset / 1000)),
  };
}
