import { Type } from '@google/genai';
import { getAppConfig } from './config';
import { ExecutionMode } from './geminiClient';
import { ProviderPolicyError } from './modelPolicy';
import { CULTURAL_PATTERNS } from './patterns';
import { dispatchTranslationLlmDetailed, ProviderTier } from './providerRouter';

export interface LossItem {
  fragment: string;
  short: string;
  explanation: string;
  alternative: string;
}

export interface AnalyzeResponse {
  original: string;
  literal_translation: string;
  found: boolean;
  items: LossItem[];
  mode: ExecutionMode;
  provider?: string;
  model?: string;
  provider_tier?: ProviderTier;
  fallback_reason?: string;
}

export type Severity = 'low' | 'medium' | 'high';

export interface CompareIssue {
  fragment: string;
  short: string;
  explanation: string;
  alternative: string;
  severity: Severity;
}

export interface CompareResponse {
  source: string;
  target: string;
  score: number | null;
  verdict: string;
  issues: CompareIssue[];
  mode: ExecutionMode;
  provider?: string;
  model?: string;
  provider_tier?: ProviderTier;
  fallback_reason?: string;
}

export interface LlmCallOptions {
  preferredProvider?: string;
  timeoutMs?: number;
}

const SEVERITY_WEIGHT: Record<Severity, number> = {
  high: 35,
  medium: 20,
  low: 10,
};

function getVerdict(score: number): string {
  if (score >= 90) return 'Meaning preserved';
  if (score >= 70) return 'Minor meaning loss';
  if (score >= 50) return 'Significant meaning loss';
  return 'Critical meaning loss';
}

const ANALYZE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    literal_translation: { type: 'string' },
    found: { type: 'boolean' },
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          fragment: { type: 'string' },
          short: { type: 'string' },
          explanation: { type: 'string' },
          alternative: { type: 'string' },
        },
        required: ['fragment', 'short', 'explanation', 'alternative'],
      },
    },
  },
  required: ['literal_translation', 'found', 'items'],
};

const COMPARE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    score: { type: 'integer' },
    verdict: { type: 'string' },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          fragment: { type: 'string' },
          short: { type: 'string' },
          explanation: { type: 'string' },
          alternative: { type: 'string' },
          severity: { type: 'string', enum: ['high', 'medium', 'low'] },
        },
        required: ['fragment', 'short', 'explanation', 'alternative', 'severity'],
      },
    },
  },
  required: ['score', 'verdict', 'issues'],
};

export async function analyzeText(
  text: string,
  targetLanguage?: string,
  options?: LlmCallOptions
): Promise<AnalyzeResponse> {
  const effectiveLang = targetLanguage?.trim() || getAppConfig().defaultTargetLanguage;

  const systemInstruction = `
You are a brilliant multi-lingual cultural and linguistic expert. Your job is to analyze any input text (such as Russian, Japanese, German, Spanish, French, Arabic, etc.) and identify "losses of meaning" that occur when translating literally to the target language (${effectiveLang}).

First, detect the source language of the input text automatically.
Then, scan the text for high-context cultural, emotional, modal, or grammatical nuances:
1. Modal particles, special verbs or clitics (e.g., Russian 'же', 'ну', 'ведь'; German 'doch', 'mal', 'ja'; Japanese particles like 'yo', 'ne') that shift certainty, politeness, or emotional register.
2. Hedging/Face-saving (e.g., Japanese '行けたら行く' meaning 'likely not coming'; Russian 'да, но нет'; Spanish 'mañana' indicating indefinitely delayed) encoding reluctant acceptance, polite refusal, or strategic ambiguity.
3. Diminutives, honorifics, or suffixes ('-ito' in Spanish, '-chan/-kun' or honorifics in Japanese, diminutives in Russian) conveying warmth, sarcasm, or power dynamics.
4. Aspectual or tense nuances (perfective vs imperfective, subjunctive moods) that carry hidden intent.
5. Understatement or indirect communication as a cultural norm (e.g. English 'I'm fine' or Russian 'неплохо' indicating dissatisfaction).

Provide:
1. A literal, standard word-for-word translation.
2. A list of specific fragments in the source language where meaning is lost, flattened, or distorted in the literal translation.
3. For each fragment, a short bullet point summary of what is lost (e.g., "signals polite hesitation", "covert disappointment"), a deep detailed cultural or linguistic explanation, and an emotionally and contextually accurate alternative in ${effectiveLang}.

If the text is simple, plain, and carries absolutely no hidden cultural context or nuance, set "found" to false and return an empty list of items.
`;

  const geminiSchema = {
    type: Type.OBJECT,
    properties: {
      literal_translation: {
        type: Type.STRING,
        description: 'A simple, direct, literal translation of the whole text to the target language.',
      },
      found: {
        type: Type.BOOLEAN,
        description: 'Whether any cultural translation losses or subtext fragments were found.',
      },
      items: {
        type: Type.ARRAY,
        description: 'List of fragments where translation loses the hidden cultural/emotional meaning.',
        items: {
          type: Type.OBJECT,
          properties: {
            fragment: {
              type: Type.STRING,
              description: 'The exact source word or phrase fragment (e.g. "行けたら行く" or "Да, но нет").',
            },
            short: {
              type: Type.STRING,
              description: 'A 1-sentence quick explanation of what it actually conveys culturally (e.g. "A polite way of saying no").',
            },
            explanation: {
              type: Type.STRING,
              description: 'Deep linguistic or cultural explanation of why literal translation fails here.',
            },
            alternative: {
              type: Type.STRING,
              description: 'The best semantic, equivalent phrase in the target language (e.g. "I probably cannot make it").',
            },
          },
          required: ['fragment', 'short', 'explanation', 'alternative'],
        },
      },
    },
    required: ['literal_translation', 'found', 'items'],
  };

  try {
    const outcome = await dispatchTranslationLlmDetailed<{
      literal_translation?: string;
      found?: boolean;
      items?: LossItem[];
    }>({
      task: 'analyze',
      systemInstruction,
      userContent: `Analyze the following text: "${text}"`,
      jsonSchema: ANALYZE_JSON_SCHEMA,
      geminiSchema,
      preferredProvider: options?.preferredProvider,
      timeoutMs: options?.timeoutMs,
    });

    if (outcome.result) {
      const parsed = outcome.result.data || {};
      const items: LossItem[] = Array.isArray(parsed.items)
        ? parsed.items.map(item => ({
            fragment: String(item.fragment || ''),
            short: String(item.short || ''),
            explanation: String(item.explanation || ''),
            alternative: String(item.alternative || ''),
          }))
        : [];
      return {
        original: text,
        literal_translation: parsed.literal_translation || 'Translation unavailable',
        found: parsed.found ?? items.length > 0,
        items,
        mode: 'live',
        provider: outcome.result.provider,
        model: outcome.result.model,
        provider_tier: outcome.result.tier,
      };
    }

    return {
      ...getMockAnalysis(text, effectiveLang),
      mode: 'mock',
      ...(outcome.fallbackReason ? { fallback_reason: outcome.fallbackReason } : {}),
    };
  } catch (error) {
    if (error instanceof ProviderPolicyError) {
      throw error;
    }
    return {
      ...getMockAnalysis(text, effectiveLang),
      mode: 'mock',
      fallback_reason: error instanceof Error ? error.message : 'LLM router call failed',
    };
  }
}

export async function compareTranslation(
  source: string,
  target: string,
  targetLanguage?: string,
  options?: LlmCallOptions
): Promise<CompareResponse> {
  const effectiveLang = targetLanguage?.trim() || getAppConfig().defaultTargetLanguage;

  const systemInstruction = `
You are a localization QA expert. Your job is to compare a source-language text with a human or machine translation into ${effectiveLang} and detect "losses of meaning": places where the translation flattens cultural, emotional, modal, or politeness nuance that a native speaker of the source language would understand.

Look for:
1. Modal particles, hedging, face-saving refusals, polite indirectness (e.g. Japanese '行けたら行く', Russian 'да, но нет', Spanish 'mañana') rendered as literal/plain statements.
2. Tone/shift in register: warmth, sarcasm, distance, politeness level destroyed by a neutral translation.
3. Diminutives, honorifics, aspect/tense or subjunctive nuance flattened.
4. Understatement as a cultural default translated too affirmatively (e.g. 'not bad', 'I'm fine').

For each loss found, report:
- "fragment": the source fragment whose meaning was lost.
- "short": a one-sentence summary of what is lost.
- "explanation": why the literal translation fails here.
- "alternative": a target-language phrase that preserves the intended meaning.
- "severity": one of "high" (core meaning/refusal inverted or destroyed), "medium" (tone or politeness flattened), "low" (minor nuance or register shift).

Then compute:
- "score": an integer 0–100 faithfulness score where 100 means the translation fully preserves the source's cultural/emotional meaning.
- "verdict": a short label: "Meaning preserved", "Minor meaning loss", "Significant meaning loss", or "Critical meaning loss".
- "issues": the list of losses (empty if the translation preserves all meaningful nuance).

If the source text is plain and unambiguous, or the translation is accurate, return "issues" as an empty list, "score" close to a high value, and the appropriate verdict.
`;

  const userContent = `
SOURCE TEXT: "${source}"
TRANSLATION INTO ${effectiveLang}: "${target}"
`;

  const geminiSchema = {
    type: Type.OBJECT,
    properties: {
      score: {
        type: Type.INTEGER,
        description: '0-100 faithfulness score, higher is better.',
      },
      verdict: {
        type: Type.STRING,
        description: 'Short verdict label for the translation quality.',
      },
      issues: {
        type: Type.ARRAY,
        description: 'Lost-meaning issues found in the translation.',
        items: {
          type: Type.OBJECT,
          properties: {
            fragment: {
              type: Type.STRING,
              description: 'The exact source fragment whose meaning was lost.',
            },
            short: {
              type: Type.STRING,
              description: 'One-sentence summary of what is lost.',
            },
            explanation: {
              type: Type.STRING,
              description: 'Why the literal translation fails here.',
            },
            alternative: {
              type: Type.STRING,
              description: 'A translation that preserves the intended meaning.',
            },
            severity: {
              type: Type.STRING,
              description: 'One of: high, medium, low.',
            },
          },
          required: ['fragment', 'short', 'explanation', 'alternative', 'severity'],
        },
      },
    },
    required: ['score', 'verdict', 'issues'],
  };

  try {
    const outcome = await dispatchTranslationLlmDetailed<{
      score?: number;
      verdict?: string;
      issues?: Array<Record<string, any>>;
    }>({
      task: 'compare',
      systemInstruction,
      userContent,
      jsonSchema: COMPARE_JSON_SCHEMA,
      geminiSchema,
      preferredProvider: options?.preferredProvider,
      timeoutMs: options?.timeoutMs,
    });

    if (outcome.result) {
      const parsed = outcome.result.data || {};
      const rawIssues = Array.isArray(parsed.issues) ? parsed.issues : [];
      const issues: CompareIssue[] = rawIssues.map((item: Record<string, any>) => ({
        fragment: String(item.fragment || ''),
        short: String(item.short || ''),
        explanation: String(item.explanation || ''),
        alternative: String(item.alternative || ''),
        severity:
          item.severity === 'high' || item.severity === 'medium' || item.severity === 'low'
            ? item.severity
            : 'medium',
      }));
      const score =
        typeof parsed.score === 'number'
          ? Math.max(0, Math.min(100, Math.round(parsed.score)))
          : computeScore(issues);

      return {
        source,
        target,
        score,
        verdict: parsed.verdict || (issues.length === 0 ? 'Meaning preserved' : getVerdict(score)),
        issues,
        mode: 'live',
        provider: outcome.result.provider,
        model: outcome.result.model,
        provider_tier: outcome.result.tier,
      };
    }

    return {
      ...getMockComparison(source, target),
      mode: 'mock',
      ...(outcome.fallbackReason ? { fallback_reason: outcome.fallbackReason } : {}),
    };
  } catch (error) {
    if (error instanceof ProviderPolicyError) {
      throw error;
    }
    return {
      ...getMockComparison(source, target),
      mode: 'mock',
      fallback_reason: error instanceof Error ? error.message : 'LLM router call failed',
    };
  }
}

function computeScore(issues: CompareIssue[]): number {
  const score = 100 - issues.reduce((sum, issue) => sum + (SEVERITY_WEIGHT[issue.severity] || 10), 0);
  return Math.max(0, score);
}

function normalizeForMatch(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/[.,\/#!$%\^&\*;:{}=\-_`~()?"']/g, ' ')
    .replace(/\s+/g, ' ');
}

// Data-driven fallback powered by data/cultural-patterns.json so demo mode and offline i18n QA work out of the box
function getMockAnalysis(text: string, _targetLanguage: string): Omit<AnalyzeResponse, 'mode' | 'fallback_reason'> {
  const normalized = normalizeForMatch(text);

  let bestPattern = null as (typeof CULTURAL_PATTERNS)[number] | null;
  let bestKeyLen = 0;

  for (const pattern of CULTURAL_PATTERNS) {
    for (const key of pattern.keys) {
      const normKey = normalizeForMatch(key);
      if (normKey.length > bestKeyLen && normalized.includes(normKey)) {
        bestPattern = pattern;
        bestKeyLen = normKey.length;
      }
    }
  }

  if (bestPattern) {
    const items: LossItem[] = [
      ...(bestPattern.extra_items || []),
      {
        fragment: bestPattern.phrase,
        short: bestPattern.short,
        explanation: bestPattern.explanation,
        alternative: bestPattern.alternative,
      },
    ];

    return {
      original: text.trim().length > bestPattern.phrase.length ? text : bestPattern.phrase,
      literal_translation: bestPattern.literal_translation,
      found: true,
      items,
    };
  }

  return {
    original: text,
    literal_translation: text.length > 5 ? text + ' (Literal English translation)' : text,
    found: true,
    items: [
      {
        fragment: text.split(' ')[0] || text,
        short: 'Скрытый эмоциональный подтекст',
        explanation:
          'В этом фрагменте используется типичная для живой речи эмоциональная окраска. Буквальный перевод упускает тонкий баланс между вежливостью и дистанцией.',
        alternative: 'Appropriate contextual translation',
      },
    ],
  };
}

function getMockComparison(source: string, target: string): Omit<CompareResponse, 'mode' | 'fallback_reason'> {
  const normSource = normalizeForMatch(source);
  const normTarget = normalizeForMatch(target);

  const issues: CompareIssue[] = [];
  let anyPatternMatched = false;

  for (const rule of CULTURAL_PATTERNS) {
    const sourceMatched = rule.keys.some(key => normSource.includes(normalizeForMatch(key)));
    if (!sourceMatched) continue;
    anyPatternMatched = true;

    const preserved = rule.preserved_targets.some(marker => normTarget.includes(normalizeForMatch(marker)));
    if (preserved) continue;

    const lossy = rule.lossy_targets.some(marker => normTarget.includes(normalizeForMatch(marker)));
    if (!lossy) continue;

    issues.push({
      fragment: rule.phrase,
      short: rule.short,
      explanation: rule.explanation,
      alternative: rule.alternative,
      severity: rule.severity,
    });
  }

  if (issues.length === 0 && !anyPatternMatched) {
    return {
      source,
      target,
      score: null,
      verdict: 'Unable to verify (no known demo pattern matched)',
      issues: [],
    };
  }

  const score = computeScore(issues);
  return {
    source,
    target,
    score,
    verdict: issues.length === 0 ? 'Meaning preserved' : getVerdict(score),
    issues,
  };
}
