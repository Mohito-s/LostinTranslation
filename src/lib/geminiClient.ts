import { GoogleGenAI } from '@google/genai';

export type ExecutionMode = 'live' | 'mock';

export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';

let cachedClient: GoogleGenAI | null = null;
let cachedApiKey: string | null = null;

export function getGeminiModel(env: NodeJS.ProcessEnv = process.env): string {
  return env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
}

export function hasLiveGeminiKey(env: NodeJS.ProcessEnv = process.env): boolean {
  const key = env.GEMINI_API_KEY?.trim();
  return Boolean(key && key !== 'MY_GEMINI_API_KEY');
}

export function getGeminiClient(apiKeyOverride?: string): GoogleGenAI | null {
  const apiKey = apiKeyOverride?.trim() || (hasLiveGeminiKey() ? process.env.GEMINI_API_KEY!.trim() : '');
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedClient = new GoogleGenAI({ apiKey });
    cachedApiKey = apiKey;
  }
  return cachedClient;
}

export function resetGeminiClient(): void {
  cachedClient = null;
  cachedApiKey = null;
}
