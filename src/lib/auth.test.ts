import { describe, it, expect, afterEach } from 'vitest';
import { hashPassword, verifyPassword, generateToken, verifyToken } from './auth';
import { resetConfigCache } from './config';

describe('password hashing (PBKDF2)', () => {
  const savedEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...savedEnv };
    resetConfigCache();
  });

  it('hashes and verifies a correct password', async () => {
    const hash = await hashPassword('sup3r-secret');
    expect(hash).toContain(':');
    expect(await verifyPassword('sup3r-secret', hash)).toBe(true);
  });

  it('rejects a wrong password', async () => {
    const hash = await hashPassword('right-password');
    expect(await verifyPassword('wrong-password', hash)).toBe(false);
  });

  it('uses a unique salt per hash', async () => {
    expect(await hashPassword('same')).not.toBe(await hashPassword('same'));
  });

  it('returns false for a malformed stored hash', async () => {
    expect(await verifyPassword('x', 'not-a-valid-hash')).toBe(false);
  });

  it('supports configurable PBKDF2_ITERATIONS while keeping legacy 10000 hashes verifiable', async () => {
    const legacyHash = await hashPassword('legacy-pass');
    process.env.PBKDF2_ITERATIONS = '15000';
    resetConfigCache();
    const newHash = await hashPassword('new-pass');

    expect(await verifyPassword('new-pass', newHash)).toBe(true);
    expect(await verifyPassword('legacy-pass', legacyHash)).toBe(true);
    expect(await verifyPassword('wrong', legacyHash)).toBe(false);
  });
});

describe('session tokens (HMAC)', () => {
  const savedEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...savedEnv };
    resetConfigCache();
  });

  it('issues a token that verifies', () => {
    const token = generateToken(42, 'dev@example.com');
    const user = verifyToken(token);
    expect(user).not.toBeNull();
    expect(user!.id).toBe(42);
    expect(user!.email).toBe('dev@example.com');
  });

  it('respects configurable SESSION_SECRET and SESSION_TTL_MS', () => {
    process.env.SESSION_SECRET = 'custom-test-secret-value';
    process.env.SESSION_TTL_MS = '120000';
    resetConfigCache();

    const token = generateToken(99, 'ttl@example.com');
    const user = verifyToken(token);
    expect(user).toEqual({ id: 99, email: 'ttl@example.com' });

    const decoded = Buffer.from(token, 'base64').toString('utf-8');
    const payload = decoded.slice(0, decoded.lastIndexOf('.'));
    const expiresAt = Number(payload.split(':')[2]);
    expect(expiresAt - Date.now()).toBeLessThanOrEqual(120000);
    expect(expiresAt - Date.now()).toBeGreaterThan(60000);
  });

  it('rejects a tampered token', () => {
    const token = generateToken(42, 'dev@example.com');
    const flipped = token.endsWith('=') ? token.slice(0, -2) + 'AA=' : token + 'AAAA';
    expect(verifyToken(flipped)).toBeNull();
  });

  it('rejects garbage input', () => {
    expect(verifyToken('not-a-token')).toBeNull();
    expect(verifyToken('')).toBeNull();
  });
});