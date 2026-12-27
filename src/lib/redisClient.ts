import net from 'net';
import tls from 'tls';
import logger from './logger';

export interface RedisWindowCount {
  count: number;
  ttlMs: number;
}

export interface RedisRateLimitAdapter {
  incrementWindow(key: string, windowMs: number): Promise<RedisWindowCount>;
}

function encodeRespCommand(args: string[]): string {
  const parts = [`*${args.length}\r\n`];
  for (const arg of args) {
    const byteLen = Buffer.byteLength(arg, 'utf8');
    parts.push(`$${byteLen}\r\n${arg}\r\n`);
  }
  return parts.join('');
}

function parseRespSimpleLine(raw: string): { value: string | number; consumed: number } | null {
  const idx = raw.indexOf('\r\n');
  if (idx === -1) return null;
  const prefix = raw[0];
  const payload = raw.slice(1, idx);
  if (prefix === '-') {
    throw new Error(`Redis error: ${payload}`);
  }
  if (prefix === ':') {
    return { value: Number(payload), consumed: idx + 2 };
  }
  if (prefix === '+') {
    return { value: payload, consumed: idx + 2 };
  }
  return { value: payload, consumed: idx + 2 };
}

async function runTcpRedisPipeline(redisUrl: string, commands: string[][], timeoutMs = 1500): Promise<Array<string | number>> {
  const parsed = new URL(redisUrl);
  const isTls = parsed.protocol === 'rediss:';
  const host = parsed.hostname || '127.0.0.1';
  const port = Number(parsed.port) || 6379;
  const password = parsed.password ? decodeURIComponent(parsed.password) : '';
  const username = parsed.username ? decodeURIComponent(parsed.username) : '';

  const fullCommands: string[][] = [];
  if (password) {
    fullCommands.push(username ? ['AUTH', username, password] : ['AUTH', password]);
  }
  fullCommands.push(...commands);

  const authOffset = password ? 1 : 0;
  const expectedCount = fullCommands.length;

  return new Promise((resolve, reject) => {
    const socket = isTls
      ? tls.connect({ host, port, servername: host })
      : net.connect({ host, port });

    let buffer = '';
    const results: Array<string | number> = [];
    let settled = false;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) reject(err);
      else resolve(results.slice(authOffset));
    };

    socket.setTimeout(timeoutMs, () => finish(new Error('Redis connection timed out')));
    socket.on('error', err => finish(err));

    socket.on('connect', () => {
      const payload = fullCommands.map(encodeRespCommand).join('');
      socket.write(payload);
    });

    socket.on('data', chunk => {
      buffer += chunk.toString('utf8');
      try {
        while (results.length < expectedCount && buffer.length > 0) {
          const parsedLine = parseRespSimpleLine(buffer);
          if (!parsedLine) break;
          results.push(parsedLine.value);
          buffer = buffer.slice(parsedLine.consumed);
        }
        if (results.length >= expectedCount) {
          finish();
        }
      } catch (err) {
        finish(err instanceof Error ? err : new Error(String(err)));
      }
    });
  });
}

async function incrementViaUpstashRest(
  restUrl: string,
  restToken: string,
  key: string,
  windowMs: number
): Promise<RedisWindowCount> {
  const baseUrl = restUrl.replace(/\/+$/, '');
  const res = await fetch(`${baseUrl}/pipeline`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${restToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify([
      ['INCR', key],
      ['PTTL', key],
    ]),
  });

  if (!res.ok) {
    throw new Error(`Upstash Redis REST returned HTTP ${res.status}`);
  }
  const data = (await res.json()) as Array<{ result?: number; error?: string }>;
  const count = Number(data?.[0]?.result ?? 1);
  let ttlMs = Number(data?.[1]?.result ?? -1);

  if (count === 1 || ttlMs < 0) {
    await fetch(`${baseUrl}/pipeline`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${restToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify([['PEXPIRE', key, String(windowMs)]]),
    });
    ttlMs = windowMs;
  }

  return { count, ttlMs };
}

let customAdapterOverride: RedisRateLimitAdapter | null = null;

export function setRedisRateLimitAdapterForTests(adapter: RedisRateLimitAdapter | null): void {
  customAdapterOverride = adapter;
}

export function isRedisConfigured(): boolean {
  if (customAdapterOverride) return true;
  if (process.env.UPSTASH_REDIS_REST_URL?.trim() && process.env.UPSTASH_REDIS_REST_TOKEN?.trim()) {
    return true;
  }
  return Boolean(process.env.REDIS_URL?.trim());
}

export async function incrementRedisWindow(key: string, windowMs: number): Promise<RedisWindowCount | null> {
  if (customAdapterOverride) {
    return customAdapterOverride.incrementWindow(key, windowMs);
  }

  const upstashUrl = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const upstashToken = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (upstashUrl && upstashToken) {
    try {
      return await incrementViaUpstashRest(upstashUrl, upstashToken, key, windowMs);
    } catch (err) {
      logger.warn({ err }, 'Upstash Redis rate limit failed, falling back to local memory');
      return null;
    }
  }

  const redisUrl = process.env.REDIS_URL?.trim();
  if (redisUrl) {
    try {
      const [countRaw, ttlRaw] = await runTcpRedisPipeline(redisUrl, [
        ['INCR', key],
        ['PTTL', key],
      ]);
      const count = Number(countRaw);
      let ttlMs = Number(ttlRaw);
      if (count === 1 || ttlMs < 0) {
        await runTcpRedisPipeline(redisUrl, [['PEXPIRE', key, String(windowMs)]]);
        ttlMs = windowMs;
      }
      return { count, ttlMs };
    } catch (err) {
      logger.warn({ err }, 'TCP Redis rate limit failed, falling back to local memory');
      return null;
    }
  }

  return null;
}
