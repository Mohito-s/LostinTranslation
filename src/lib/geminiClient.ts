import { GoogleGenAI } from '@google/genai';

export type ExecutionMode = 'live' | 'mock';

export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';

let cachedClient: GoogleGenAI | null = null;
let cachedApiKey: string | null = null;

export function getGeminiModel(): string {
  return process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
}

export function hasLiveGeminiKey(): boolean {
  const key = process.env.GEMINI_API_KEY?.trim();
  return Boolean(key && key !== 'MY_GEMINI_API_KEY');
}

export function getGeminiClient(): GoogleGenAI | null {
  if (!hasLiveGeminiKey()) {
    return null;
  }
  const apiKey = process.env.GEMINI_API_KEY!.trim();
  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedClient = new GoogleGenAI({ apiKey });
    cachedApiKey = apiKey;
  }
  return cachedClient;
}
