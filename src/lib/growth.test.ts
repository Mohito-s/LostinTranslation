import { describe, it, expect, afterEach } from 'vitest';
import { 
  getBenchmarkSummary, 
  generateMarketingDraft, 
  generateSvgBadge,
  CULTURAL_BENCHMARK_CASES 
} from './growth';
import { resetConfigCache } from './config';

describe('Growth & Autonomous Marketing API', () => {
  const savedAppUrl = process.env.APP_URL;

  afterEach(() => {
    if (savedAppUrl === undefined) {
      delete process.env.APP_URL;
    } else {
      process.env.APP_URL = savedAppUrl;
    }
    resetConfigCache();
  });

  it('returns valid benchmark data with rankings', () => {
    const summary = getBenchmarkSummary();
    expect(summary.cases.length).toBeGreaterThan(0);
    expect(summary.rankings.length).toBeGreaterThan(0);
    expect(summary.rankings[0].averageScore).toBeGreaterThanOrEqual(summary.rankings[1].averageScore);
  });

  it('contains expected cultural trap test cases', () => {
    const ids = CULTURAL_BENCHMARK_CASES.map(c => c.id);
    expect(ids).toContain('ru-da-net-navernoe');
    expect(ids).toContain('ja-iketara-iku');
  });

  it('generates marketing drafts for all platforms', () => {
    const platforms: ('habr' | 'vc' | 'dzen' | 'telegram' | 'yandex_direct')[] = [
      'habr', 
      'vc', 
      'dzen', 
      'telegram', 
      'yandex_direct'
    ];

    for (const p of platforms) {
      const draft = generateMarketingDraft(p);
      expect(draft.platform).toBe(p);
      expect(draft.title.length).toBeGreaterThan(5);
      expect(draft.content.length).toBeGreaterThan(10);
      expect(draft.callToAction.length).toBeGreaterThan(5);
      if (p === 'yandex_direct') {
        expect(draft.directAdDetails).toBeDefined();
        expect(draft.directAdDetails?.quickLinks.length).toBeGreaterThan(0);
        expect(draft.directAdDetails?.negativeKeywords.length).toBeGreaterThan(0);
      }
    }
  });

  it('generates an SVG badge', () => {
    const badge = generateSvgBadge('Passed', '95/100');
    expect(badge).toContain('<svg');
    expect(badge).toContain('cultural QA');
    expect(badge).toContain('Passed 95/100');
  });

  it('escapes XML/HTML characters in generateSvgBadge to prevent SVG XSS', () => {
    const badge = generateSvgBadge('</text><script>alert("xss")</script>', "99&'<>");
    expect(badge).not.toContain('<script>');
    expect(badge).toContain('&lt;/text&gt;&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    expect(badge).toContain('99&amp;&#39;&lt;&gt;');
  });

  it('uses publicUrl from config in marketing drafts', () => {
    process.env.APP_URL = 'https://lit.custom-domain.example';
    resetConfigCache();
    const draft = generateMarketingDraft('habr');
    expect(draft.content).toContain('https://lit.custom-domain.example');
  });
});
