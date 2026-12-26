import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';
import request from 'supertest';
import { auditAndFixI18nTree, comparePlaceholders, extractPlaceholders } from './i18nBatch';

describe('Tree-Preserving Batch i18n Engine (src/lib/i18nBatch.ts)', () => {
  beforeEach(() => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.GROQ_API_KEY;
    delete process.env.MISTRAL_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.LIT_PROVIDERS_JSON;
  });

  it('extracts and validates placeholders across i18next, ICU, printf, and HTML tags', () => {
    const src = 'Привет, {{name}}! У вас {count} сообщений (%d новых) <b>сейчас</b>.';
    expect(extractPlaceholders(src)).toEqual(['{{name}}', '{count}', '%d', '<b>', '</b>']);

    const okDiff = comparePlaceholders(
      src,
      'Hello, {{name}}! You have {count} messages (%d new) <b>now</b>.'
    );
    expect(okDiff.missing).toEqual([]);
    expect(okDiff.extra).toEqual([]);

    const badDiff = comparePlaceholders(
      src,
      'Hello, {user}! You have {count} messages now.'
    );
    expect(badDiff.missing).toEqual(['{{name}}', '%d', '<b>', '</b>']);
    expect(badDiff.extra).toEqual(['{user}']);
  });

  it('preserves nested objects, arrays, numbers, booleans, nulls, and applies safe auto-fixes', async () => {
    const source = {
      meta: { version: 2, enabled: true, empty: null },
      dialog: {
        refusal: 'Да, но нет',
        ok: 'Ну в принципе неплохо',
        missing_in_target: 'Посидим на дорожку',
      },
      list: ['行けたら行く', 'Mañana'],
    };

    const target = {
      meta: { version: 2, enabled: true, empty: null },
      dialog: {
        refusal: 'Yes, but no',
        ok: 'Quite mediocre',
        extra_only_in_target: 'Extra value',
      },
      list: ['I will go if I can', 'Tomorrow'],
    };

    const res = await auditAndFixI18nTree({
      source,
      target,
      targetLanguage: 'en',
      autoFix: true,
    });

    expect(res.mode).toBe('mock');
    expect(res.summary.missing_keys).toEqual(['dialog.missing_in_target']);
    expect(res.summary.extra_keys).toEqual(['dialog.extra_only_in_target']);
    expect(res.summary.flagged_keys).toBe(3); // refusal + 2 array items
    expect(res.summary.fixed_keys).toBe(3);

    // Original target object must NOT be mutated
    expect(target.dialog.refusal).toBe('Yes, but no');

    // Fixed tree preserves full nested structure, non-string types, and untouched keys
    const fixed = res.fixed_target as typeof target;
    expect(fixed.meta).toEqual({ version: 2, enabled: true, empty: null });
    expect(fixed.dialog.ok).toBe('Quite mediocre');
    expect(fixed.dialog.extra_only_in_target).toBe('Extra value');
    expect(fixed.dialog.refusal).toContain('I hear you');
    expect(fixed.list[0]).toContain("won't be able");
    expect(fixed.list[1]).toContain('Sometime in the future');
  });

  it('flags broken placeholders and guards against auto-fixes that drop placeholders', async () => {
    const source = {
      welcome: 'Привет, {{name}}! Да, но нет.',
      broken: 'У вас {{count}} новых писем от {{sender}}',
    };
    const target = {
      welcome: 'Hello, {{name}}! Yes, but no.',
      broken: 'You have {count} new emails',
    };

    const res = await auditAndFixI18nTree({
      source,
      target,
      targetLanguage: 'en',
      autoFix: true,
    });

    expect(res.summary.placeholder_errors).toBe(1);
    const brokenEntry = res.entries.find(e => e.key === 'broken');
    expect(brokenEntry?.placeholder_diff.missing).toEqual(['{{count}}', '{{sender}}']);
    expect(brokenEntry?.score).toBeLessThan(70);

    // Welcome entry must not lose {{name}} placeholder even with autoFix: true
    const fixed = res.fixed_target as typeof target;
    expect(fixed.welcome).toContain('{{name}}');
  });
});

describe('POST /api/i18n/batch HTTP endpoint', () => {
  const originalCwd = process.cwd();
  let tempDir: string;
  let app: import('express').Express;

  beforeEach(async () => {
    vi.resetModules();
    delete process.env.DATABASE_URL;
    delete process.env.POSTGRES_URL;
    delete process.env.GEMINI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    delete process.env.LIT_PROVIDERS_JSON;
    process.env.NODE_ENV = 'test';
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lit-batch-http-'));
    process.chdir(tempDir);
    const server = await import('../../server.ts');
    app = await server.createApp();
  });

  afterEach(() => {
    process.chdir(originalCwd);
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('validates input and returns tree-preserving fixed_target with X-LIT-Batch headers', async () => {
    const bad = await request(app).post('/api/i18n/batch').send({ source: 'not-an-object' });
    expect(bad.status).toBe(400);

    const res = await request(app)
      .post('/api/i18n/batch')
      .send({
        source: { nav: { refuse: 'Да, но нет' }, count: 5 },
        target: { nav: { refuse: 'Yes, but no' }, count: 5 },
        target_language: 'en',
        auto_fix: true,
      });

    expect(res.status).toBe(200);
    expect(res.headers['x-lit-mode']).toBe('mock');
    expect(res.headers['x-lit-batch-checked']).toBe('1');
    expect(res.headers['x-lit-batch-fixed']).toBe('1');
    expect(res.body.fixed_target.count).toBe(5);
    expect(res.body.fixed_target.nav.refuse).toContain('I hear you');
  });
});
