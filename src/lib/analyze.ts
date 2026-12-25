import { Type } from '@google/genai';
import logger from './logger';
import { ExecutionMode, getGeminiClient, getGeminiModel } from './geminiClient';
import { CULTURAL_PATTERNS } from './patterns';

function safeJsonParse(raw: string | undefined | null, fallback: any = {}): any {
  if (!raw || typeof raw !== 'string') return fallback;
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    return fallback;
  }
}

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
  fallback_reason?: string;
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

export async function analyzeText(text: string, targetLanguage: string = 'en'): Promise<AnalyzeResponse> {
  const ai = getGeminiClient();
  if (!ai) {
    return { ...getMockAnalysis(text, targetLanguage), mode: 'mock' };
  }

  try {
    const systemInstruction = `
You are a brilliant multi-lingual cultural and linguistic expert. Your job is to analyze any input text (such as Russian, Japanese, German, Spanish, French, Arabic, etc.) and identify "losses of meaning" that occur when translating literally to the target language (${targetLanguage}).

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
3. For each fragment, a short bullet point summary of what is lost (e.g., "signals polite hesitation", "covert disappointment"), a deep detailed cultural or linguistic explanation, and an emotionally and contextually accurate alternative in ${targetLanguage}.

If the text is simple, plain, and carries absolutely no hidden cultural context or nuance, set "found" to false and return an empty list of items.
`;

    const response = await ai.models.generateContent({
      model: getGeminiModel(),
      contents: `Analyze the following text: "${text}"`,
      config: {
        systemInstruction,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            literal_translation: {
              type: Type.STRING,
              description: 'A simple, direct, literal translation of the whole text to the target language.'
            },
            found: {
              type: Type.BOOLEAN,
              description: 'Whether any cultural translation losses or subtext fragments were found.'
            },
            items: {
              type: Type.ARRAY,
              description: 'List of fragments where translation loses the hidden cultural/emotional meaning.',
              items: {
                type: Type.OBJECT,
                properties: {
                  fragment: {
                    type: Type.STRING,
                    description: 'The exact source word or phrase fragment (e.g. "行けたら行く" or "Да, но нет").'
                  },
                  short: {
                    type: Type.STRING,
                    description: 'A 1-sentence quick explanation of what it actually conveys culturally (e.g. "A polite way of saying no").'
                  },
                  explanation: {
                    type: Type.STRING,
                    description: 'Deep linguistic or cultural explanation of why literal translation fails here.'
                  },
                  alternative: {
                    type: Type.STRING,
                    description: 'The best semantic, equivalent phrase in the target language (e.g. "I probably cannot make it").'
                  }
                },
                required: ['fragment', 'short', 'explanation', 'alternative']
              }
            }
          },
          required: ['literal_translation', 'found', 'items']
        }
      }
    });

    const parsed = safeJsonParse(response.text, {});
    return {
      original: text,
      literal_translation: parsed.literal_translation || 'Translation unavailable',
      found: parsed.found ?? false,
      items: parsed.items || [],
      mode: 'live',
    };
  } catch (error) {
    logger.error({ err: error }, 'Error calling Gemini API in analyzeText:');
    return {
      ...getMockAnalysis(text, targetLanguage),
      mode: 'mock',
      fallback_reason: error instanceof Error ? error.message : 'Gemini API call failed',
    };
  }
}

export async function compareTranslation(
  source: string,
  target: string,
  targetLanguage: string = 'en'
): Promise<CompareResponse> {
  const ai = getGeminiClient();
  if (!ai) {
    return { ...getMockComparison(source, target), mode: 'mock' };
  }

  try {
    const systemInstruction = `
You are a localization QA expert. Your job is to compare a source-language text with a human or machine translation into ${targetLanguage} and detect "losses of meaning": places where the translation flattens cultural, emotional, modal, or politeness nuance that a native speaker of the source language would understand.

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
TRANSLATION INTO ${targetLanguage}: "${target}"
`;

    const response = await ai.models.generateContent({
      model: getGeminiModel(),
      contents: userContent,
      config: {
        systemInstruction,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            score: {
              type: Type.INTEGER,
              description: '0-100 faithfulness score, higher is better.'
            },
            verdict: {
              type: Type.STRING,
              description: 'Short verdict label for the translation quality.'
            },
            issues: {
              type: Type.ARRAY,
              description: 'Lost-meaning issues found in the translation.',
              items: {
                type: Type.OBJECT,
                properties: {
                  fragment: {
                    type: Type.STRING,
                    description: 'The exact source fragment whose meaning was lost.'
                  },
                  short: {
                    type: Type.STRING,
                    description: 'One-sentence summary of what is lost.'
                  },
                  explanation: {
                    type: Type.STRING,
                    description: 'Why the literal translation fails here.'
                  },
                  alternative: {
                    type: Type.STRING,
                    description: 'A translation that preserves the intended meaning.'
                  },
                  severity: {
                    type: Type.STRING,
                    description: 'One of: high, medium, low.'
                  }
                },
                required: ['fragment', 'short', 'explanation', 'alternative', 'severity']
              }
            }
          },
          required: ['score', 'verdict', 'issues']
        }
      }
    });

    const parsed = safeJsonParse(response.text, {});
    const rawIssues = Array.isArray(parsed.issues) ? parsed.issues : [];
    const issues: CompareIssue[] = rawIssues.map((item: Record<string, any>) => ({
      fragment: String(item.fragment || ''),
      short: String(item.short || ''),
      explanation: String(item.explanation || ''),
      alternative: String(item.alternative || ''),
      severity: (item.severity === 'high' || item.severity === 'medium' || item.severity === 'low')
        ? item.severity
        : 'medium',
    }));
    const score = typeof parsed.score === 'number'
      ? Math.max(0, Math.min(100, Math.round(parsed.score)))
      : computeScore(issues);
    return {
      source,
      target,
      score,
      verdict: parsed.verdict || (issues.length === 0 ? 'Meaning preserved' : getVerdict(score)),
      issues,
      mode: 'live',
    };
  } catch (error) {
    logger.error({ err: error }, 'Error calling Gemini API in compareTranslation:');
    return {
      ...getMockComparison(source, target),
      mode: 'mock',
      fallback_reason: error instanceof Error ? error.message : 'Gemini API call failed',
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
        explanation: 'В этом фрагменте используется типичная для живой речи эмоциональная окраска. Буквальный перевод упускает тонкий баланс между вежливостью и дистанцией.',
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
