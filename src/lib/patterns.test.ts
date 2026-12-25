import { describe, it, expect, beforeEach } from 'vitest';
import { CULTURAL_PATTERNS, getCulturalPatterns, getSupportedPatternLanguages } from './patterns';
import { analyzeText, compareTranslation } from './analyze';

beforeEach(() => {
  delete process.env.GEMINI_API_KEY;
});

describe('Open Cultural Patterns Dataset (data/cultural-patterns.json)', () => {
  it('contains valid, unique entries covering at least 8 languages', () => {
    expect(CULTURAL_PATTERNS.length).toBeGreaterThanOrEqual(20);

    const languages = getSupportedPatternLanguages();
    expect(languages.length).toBeGreaterThanOrEqual(8);
    expect(languages).toEqual(expect.arrayContaining(['ru', 'ja', 'de', 'es', 'fr', 'en', 'zh', 'ko']));

    const ids = new Set<string>();
    for (const pattern of CULTURAL_PATTERNS) {
      expect(pattern.id).toMatch(/^[a-z]{2}-[a-z0-9-]+$/);
      expect(ids.has(pattern.id)).toBe(false);
      ids.add(pattern.id);

      expect(pattern.phrase.trim().length).toBeGreaterThan(0);
      expect(pattern.keys.length).toBeGreaterThan(0);
      expect(pattern.literal_translation.trim().length).toBeGreaterThan(0);
      expect(pattern.short.trim().length).toBeGreaterThan(0);
      expect(pattern.explanation.trim().length).toBeGreaterThan(0);
      expect(pattern.alternative.trim().length).toBeGreaterThan(0);
      expect(['low', 'medium', 'high']).toContain(pattern.severity);
      expect(Array.isArray(pattern.lossy_targets)).toBe(true);
      expect(Array.isArray(pattern.preserved_targets)).toBe(true);
    }
  });

  it('filters patterns cleanly by language and category', () => {
    const ja = getCulturalPatterns({ language: 'ja' });
    expect(ja.length).toBeGreaterThanOrEqual(3);
    expect(ja.every(p => p.language === 'ja')).toBe(true);

    const refusals = getCulturalPatterns({ category: 'polite-refusal' });
    expect(refusals.length).toBeGreaterThanOrEqual(2);
    expect(refusals.every(p => p.category === 'polite-refusal')).toBe(true);
  });

  it('powers analyzeText and compareTranslation for new multi-language patterns', async () => {
    const ru = await analyzeText('Давайте посидим на дорожку', 'en');
    expect(ru.found).toBe(true);
    expect(ru.items[0].fragment).toBe('Посидим на дорожку');

    const zh = await compareTranslation('差不多', 'Not much difference');
    expect(zh.score).toBeLessThan(90);
    expect(zh.issues[0].fragment).toBe('差不多');

    const ko = await compareTranslation('눈치', 'Social tact and reading the room');
    expect(ko.score).toBe(100);
    expect(ko.issues).toHaveLength(0);
  });
});
