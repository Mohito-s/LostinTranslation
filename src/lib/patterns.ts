import rawPatterns from '../../data/cultural-patterns.json';
import type { LossItem, Severity } from './analyze';

export interface CulturalPattern {
  id: string;
  language: string;
  category?: string;
  phrase: string;
  keys: string[];
  literal_translation: string;
  short: string;
  explanation: string;
  alternative: string;
  severity: Severity;
  lossy_targets: string[];
  preserved_targets: string[];
  extra_items?: LossItem[];
}

export const CULTURAL_PATTERNS: CulturalPattern[] = rawPatterns as CulturalPattern[];

export function getCulturalPatterns(filters?: {
  language?: string;
  category?: string;
}): CulturalPattern[] {
  let result = CULTURAL_PATTERNS;
  if (filters?.language) {
    const lang = filters.language.trim().toLowerCase();
    result = result.filter(p => p.language.toLowerCase() === lang);
  }
  if (filters?.category) {
    const cat = filters.category.trim().toLowerCase();
    result = result.filter(p => (p.category || '').toLowerCase() === cat);
  }
  return result;
}

export function getSupportedPatternLanguages(): string[] {
  return Array.from(new Set(CULTURAL_PATTERNS.map(p => p.language))).sort();
}
