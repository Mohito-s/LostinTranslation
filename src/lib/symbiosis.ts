import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import YAML from 'yamljs';
import { analyzeText, compareTranslation, CompareIssue } from './analyze';
import { getAppConfig } from './config';
import { enhancePrompt, optimizePrompt } from './enhance';
import { CULTURAL_PATTERNS, getCulturalPatterns, getSupportedPatternLanguages } from './patterns';
import { getRouterHealthSummary } from './providerRouter';

export class SymbiosisValidationError extends Error {
  public readonly statusCode: number;
  constructor(message: string, statusCode: number = 400) {
    super(message);
    this.name = 'SymbiosisValidationError';
    this.statusCode = statusCode;
  }
}

export interface CanonicalToolParameter {
  type: 'string';
  description: string;
  default?: string;
}

export interface CanonicalToolDefinition {
  name: string;
  title: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, CanonicalToolParameter>;
    required: string[];
    additionalProperties: false;
  };
}

export const SYMBIOSIS_TOOL_CATALOG: readonly CanonicalToolDefinition[] = [
  {
    name: 'lit_analyze_nuances',
    title: 'Analyze Cultural & Semantic Losses',
    description:
      'Detect implicit cultural, emotional, modal, or politeness nuances in source text that literal translation flattens.',
    parameters: {
      type: 'object',
      properties: {
        text: {
          type: 'string',
          description: 'Source text to analyze (e.g. Russian, Japanese, German, Spanish, French).',
        },
        target_language: {
          type: 'string',
          description: 'Target language code (default: en).',
        },
      },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'lit_compare_translation',
    title: 'Compare Translation Quality (Cultural QA)',
    description:
      'Compare a source text against its translation, score cultural faithfulness (0-100), and suggest accurate alternatives.',
    parameters: {
      type: 'object',
      properties: {
        source_text: {
          type: 'string',
          description: 'Original source-language text.',
        },
        target_text: {
          type: 'string',
          description: 'Translated text to evaluate.',
        },
        target_language: {
          type: 'string',
          description: 'Target language code (default: en).',
        },
      },
      required: ['source_text', 'target_text'],
      additionalProperties: false,
    },
  },
  {
    name: 'lit_enhance_prompt',
    title: 'Enhance Prompt with Cultural Context',
    description:
      'Enrich a downstream LLM prompt with a concise [Cultural context] block extracted from the source text.',
    parameters: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description: 'Developer instruction for the downstream LLM.',
        },
        text: {
          type: 'string',
          description: 'Source-language text that the prompt operates on.',
        },
      },
      required: ['prompt', 'text'],
      additionalProperties: false,
    },
  },
  {
    name: 'lit_optimize_prompt',
    title: 'Optimize Prompt & Save Tokens',
    description:
      'Compress a Russian or high-context prompt into high-density English while preserving cultural nuances and saving tokens.',
    parameters: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description: 'Original prompt text to optimize.',
        },
        target_language: {
          type: 'string',
          description: 'Desired reply language for the downstream LLM (default: Russian).',
        },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
  },
  {
    name: 'lit_get_cultural_patterns',
    title: 'Get Cultural Patterns Catalog',
    description:
      'Retrieve curated cultural nuance patterns from the LostInTranslation dataset, optionally filtered by language or category.',
    parameters: {
      type: 'object',
      properties: {
        language: {
          type: 'string',
          description: 'Optional ISO language code filter (e.g. ru, ja, de, es, fr, en).',
        },
        category: {
          type: 'string',
          description: 'Optional category filter (e.g. polite-refusal, modal-particle, understatement).',
        },
      },
      required: [],
      additionalProperties: false,
    },
  },
];

function computeSchemaDepth(schema: any, depth: number = 0): number {
  if (!schema || typeof schema !== 'object') return depth;
  let maxDepth = depth;
  if (schema.properties && typeof schema.properties === 'object') {
    for (const val of Object.values(schema.properties)) {
      maxDepth = Math.max(maxDepth, computeSchemaDepth(val, depth + 1));
    }
  }
  if (schema.items && typeof schema.items === 'object') {
    maxDepth = Math.max(maxDepth, computeSchemaDepth(schema.items, depth + 1));
  }
  return maxDepth;
}

export function assertWithinMaxTextChars(value: string, fieldName: string): void {
  const { maxTextChars } = getAppConfig();
  if (value.length > maxTextChars) {
    throw new SymbiosisValidationError(
      `Field "${fieldName}" exceeds maximum length of ${maxTextChars} characters`,
      400
    );
  }
}

export async function executeSymbiosisTool(
  name: string,
  rawArgs: Record<string, any> = {}
): Promise<any> {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};

  switch (name) {
    case 'lit_analyze_nuances': {
      if (typeof args.text !== 'string' || !args.text.trim()) {
        throw new SymbiosisValidationError('Parameter "text" is required and must be a non-empty string');
      }
      assertWithinMaxTextChars(args.text, 'text');
      const targetLang = typeof args.target_language === 'string' ? args.target_language : undefined;
      return analyzeText(args.text, targetLang);
    }

    case 'lit_compare_translation': {
      if (typeof args.source_text !== 'string' || !args.source_text.trim()) {
        throw new SymbiosisValidationError('Parameter "source_text" is required and must be a non-empty string');
      }
      if (typeof args.target_text !== 'string' || !args.target_text.trim()) {
        throw new SymbiosisValidationError('Parameter "target_text" is required and must be a non-empty string');
      }
      assertWithinMaxTextChars(args.source_text, 'source_text');
      assertWithinMaxTextChars(args.target_text, 'target_text');
      const targetLang = typeof args.target_language === 'string' ? args.target_language : undefined;
      return compareTranslation(args.source_text, args.target_text, targetLang);
    }

    case 'lit_enhance_prompt': {
      if (typeof args.prompt !== 'string' || !args.prompt.trim()) {
        throw new SymbiosisValidationError('Parameter "prompt" is required and must be a non-empty string');
      }
      if (typeof args.text !== 'string' || !args.text.trim()) {
        throw new SymbiosisValidationError('Parameter "text" is required and must be a non-empty string');
      }
      assertWithinMaxTextChars(args.prompt, 'prompt');
      assertWithinMaxTextChars(args.text, 'text');
      return enhancePrompt(args.prompt, args.text);
    }

    case 'lit_optimize_prompt': {
      if (typeof args.prompt !== 'string' || !args.prompt.trim()) {
        throw new SymbiosisValidationError('Parameter "prompt" is required and must be a non-empty string');
      }
      assertWithinMaxTextChars(args.prompt, 'prompt');
      const targetLang =
        typeof args.target_language === 'string'
          ? args.target_language
          : typeof args.targetLanguage === 'string'
            ? args.targetLanguage
            : undefined;
      return optimizePrompt(args.prompt, targetLang);
    }

    case 'lit_get_cultural_patterns': {
      const language = typeof args.language === 'string' ? args.language : undefined;
      const category = typeof args.category === 'string' ? args.category : undefined;
      const patterns = getCulturalPatterns({ language, category });
      return {
        total: patterns.length,
        languages: getSupportedPatternLanguages(),
        patterns,
      };
    }

    default:
      throw new SymbiosisValidationError(`Unknown tool "${name}"`, 404);
  }
}

// ---------------------------------------------------------------------------
// 1. Anthropic Claude Tools & tool_use handler
// ---------------------------------------------------------------------------

export function getClaudeTools() {
  return SYMBIOSIS_TOOL_CATALOG.map(tool => ({
    name: tool.name,
    description: tool.description,
    strict: true,
    input_schema: {
      type: 'object' as const,
      properties: { ...tool.parameters.properties },
      required: [...tool.parameters.required],
      additionalProperties: false as const,
    },
  }));
}

export async function handleClaudeToolUse(body: Record<string, any>) {
  const block = body?.tool_use && typeof body.tool_use === 'object' ? body.tool_use : body;
  const name = typeof block?.name === 'string' ? block.name.trim() : '';
  const toolUseId = typeof block?.id === 'string' ? block.id : 'toolu_lit_default';
  const input = block?.input && typeof block.input === 'object' ? block.input : {};

  if (!name) {
    throw new SymbiosisValidationError('Field "name" is required for Claude tool_use execution');
  }

  const result = await executeSymbiosisTool(name, input);
  return {
    type: 'tool_result' as const,
    tool_use_id: toolUseId,
    content: JSON.stringify(result),
    result,
  };
}

// ---------------------------------------------------------------------------
// 2. Google Gemini Tools (Flat OpenAPI 3.0 subset) & functionCall handler
// ---------------------------------------------------------------------------

export function getGeminiTools() {
  const functionDeclarations = SYMBIOSIS_TOOL_CATALOG.map(tool => {
    const properties: Record<string, { type: string; description: string }> = {};
    for (const [key, prop] of Object.entries(tool.parameters.properties)) {
      properties[key] = {
        type: String(prop.type).toUpperCase(),
        description: prop.description,
      };
    }

    const declaration = {
      name: tool.name,
      description: tool.description,
      parameters: {
        type: 'OBJECT',
        properties,
        ...(tool.parameters.required.length > 0 ? { required: [...tool.parameters.required] } : {}),
      },
    };

    return declaration;
  });

  return { functionDeclarations };
}

export async function handleGeminiFunctionCall(body: Record<string, any>) {
  const call = body?.functionCall && typeof body.functionCall === 'object' ? body.functionCall : body;
  const name = typeof call?.name === 'string' ? call.name.trim() : '';
  const args = call?.args && typeof call.args === 'object' ? call.args : {};

  if (!name) {
    throw new SymbiosisValidationError('Field "name" is required for Gemini functionCall execution');
  }

  const response = await executeSymbiosisTool(name, args);
  return {
    functionResponse: {
      name,
      response,
    },
  };
}

// ---------------------------------------------------------------------------
// 3. OpenAI / ChatGPT Tools, /v1/models & OpenAPI 3.1.0 JSON
// ---------------------------------------------------------------------------

export function getOpenAiTools() {
  return SYMBIOSIS_TOOL_CATALOG.map(tool => ({
    type: 'function' as const,
    function: {
      name: tool.name,
      description: tool.description,
      parameters: {
        type: 'object' as const,
        properties: { ...tool.parameters.properties },
        required: [...tool.parameters.required],
        additionalProperties: false as const,
      },
    },
  }));
}

export function getOpenAiModelsList() {
  const config = getAppConfig();
  const routerSummary = getRouterHealthSummary();
  const nowSec = Math.floor(Date.now() / 1000);

  const seen = new Set<string>();
  const data: Array<{
    id: string;
    object: 'model';
    created: number;
    owned_by: string;
    lit_tier?: string;
  }> = [];

  const addModel = (id: string, ownedBy: string, tier?: string) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    data.push({
      id,
      object: 'model',
      created: nowSec,
      owned_by: ownedBy,
      ...(tier ? { lit_tier: tier } : {}),
    });
  };

  addModel(config.defaultProxyModel, 'lost-in-translation-gateway');
  addModel('gpt-4o', 'openai-compatible-gateway');
  addModel('gpt-4o-mini', 'openai-compatible-gateway');
  addModel('lit-cultural-bridge', 'lost-in-translation');

  for (const provider of routerSummary.providers) {
    addModel(provider.model, provider.id, provider.tier);
  }

  return {
    object: 'list' as const,
    data,
  };
}

let cachedYamlText: string | null = null;

export function loadOpenApiYamlText(): string {
  if (cachedYamlText && process.env.NODE_ENV === 'production') {
    return cachedYamlText;
  }

  const candidatePaths = [
    path.join(process.cwd(), 'src/openapi.yaml'),
    path.join(process.cwd(), 'openapi.yaml'),
  ];
  if (typeof __dirname !== 'undefined') {
    candidatePaths.push(path.resolve(__dirname, '../openapi.yaml'));
    candidatePaths.push(path.resolve(__dirname, '../../src/openapi.yaml'));
    candidatePaths.push(path.resolve(__dirname, '../src/openapi.yaml'));
  }

  const resolved = candidatePaths.find(p => fs.existsSync(p));
  if (!resolved) {
    throw new Error('OpenAPI specification file src/openapi.yaml not found');
  }
  const text = fs.readFileSync(resolved, 'utf8');
  cachedYamlText = text;
  return text;
}

export function buildOpenApiJsonDocument(serverUrl?: string): Record<string, any> {
  const yamlText = loadOpenApiYamlText();
  const doc = YAML.parse(yamlText) as Record<string, any>;
  const config = getAppConfig();
  const resolvedServerUrl = (serverUrl || config.publicUrl || '/').replace(/\/+$/, '') || '/';

  doc.openapi = '3.1.0';
  doc.servers = [{ url: resolvedServerUrl, description: 'LostInTranslation API Server' }];

  // Guarantee operationId on every HTTP method across all paths (required by ChatGPT Actions)
  if (doc.paths && typeof doc.paths === 'object') {
    for (const [routePath, pathItem] of Object.entries<any>(doc.paths)) {
      if (!pathItem || typeof pathItem !== 'object') continue;
      for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
        const op = pathItem[method];
        if (op && typeof op === 'object' && !op.operationId) {
          const cleanPath = routePath
            .replace(/[^a-zA-Z0-9]+/g, '_')
            .replace(/^_+|_+$/g, '');
          op.operationId = `${method}_${cleanPath}`;
        }
      }
    }
  }

  return doc;
}

// ---------------------------------------------------------------------------
// 4. Grok (xAI) Tools with strict xAI constraints validation
// ---------------------------------------------------------------------------

export function getGrokTools() {
  const tools = getOpenAiTools();
  const MAX_TOOLS = 20;
  const MAX_NAME_LEN = 64;
  const MAX_DEPTH = 5;
  const NAME_REGEX = /^[a-zA-Z0-9_-]+$/;

  if (tools.length > MAX_TOOLS) {
    throw new Error(`xAI Grok tool count ${tools.length} exceeds limit of ${MAX_TOOLS}`);
  }

  for (const t of tools) {
    const fn = t.function;
    if (fn.name.length > MAX_NAME_LEN || !NAME_REGEX.test(fn.name)) {
      throw new Error(`xAI Grok tool name "${fn.name}" violates constraints`);
    }
    const depth = computeSchemaDepth(fn.parameters, 0);
    if (depth > MAX_DEPTH) {
      throw new Error(`xAI Grok tool "${fn.name}" nesting depth ${depth} exceeds ${MAX_DEPTH}`);
    }
  }

  return {
    tools,
    system_directive:
      'Use lit_analyze_nuances or lit_compare_translation before translating high-context idioms, modal particles, or polite refusals. Use lit_optimize_prompt for Cyrillic prompt compression.',
    constraints: {
      max_tools: MAX_TOOLS,
      max_name_length: MAX_NAME_LEN,
      max_nesting_depth: MAX_DEPTH,
      validated: true,
    },
  };
}

// ---------------------------------------------------------------------------
// 5. Yandex Alice (Yandex Dialogs Skill Webhook v1.0)
// ---------------------------------------------------------------------------

export interface AliceWebhookRequest {
  meta?: Record<string, any>;
  session?: {
    new?: boolean;
    session_id?: string;
    message_id?: number;
    user_id?: string;
    skill_id?: string;
  };
  state?: {
    session?: Record<string, any>;
  };
  request?: {
    command?: string;
    original_utterance?: string;
    type?: 'SimpleUtterance' | 'ButtonPressed' | 'Startup' | string;
    payload?: Record<string, any>;
  };
  version?: string;
}

export interface AliceButton {
  title: string;
  payload?: Record<string, any>;
  hide?: boolean;
}

export interface AliceWebhookResponse {
  response: {
    text: string;
    tts?: string;
    buttons?: AliceButton[];
    end_session: boolean;
  };
  session_state: Record<string, any>;
  session: {
    session_id: string;
    message_id: number;
    user_id: string;
  };
  version: '1.0';
}

const ALICE_MAX_TEXT_LEN = 1024;

export function truncateAliceText(text: string, maxLen: number = ALICE_MAX_TEXT_LEN): string {
  const clean = String(text || '').trim();
  if (clean.length <= maxLen) return clean;
  return clean.slice(0, maxLen - 1).trimEnd() + '…';
}

function normalizeTextSimple(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[.,\/#!$%\^&\*;:{}=\-_`~()?"'«»]/g, ' ')
    .replace(/\s+/g, ' ');
}

function instantPatternAnalyzeFallback(text: string) {
  const norm = normalizeTextSimple(text);
  const matched = CULTURAL_PATTERNS.find(p =>
    p.keys.some(k => norm.includes(normalizeTextSimple(k)))
  );
  if (matched) {
    return {
      found: true,
      literal_translation: matched.literal_translation,
      items: [
        {
          fragment: matched.phrase,
          short: matched.short,
          explanation: matched.explanation,
          alternative: matched.alternative,
        },
      ],
    };
  }
  return {
    found: true,
    literal_translation: text,
    items: [
      {
        fragment: text,
        short: 'Возможный скрытый контекст вежливости или модальности',
        explanation:
          'Выражение может менять смысл при дословном переводе в зависимости от интонации и культурной дистанции.',
        alternative: 'Подберите нейтрально-вежливый эквивалент с учётом контекста',
      },
    ],
  };
}

function instantPatternCompareFallback(source: string, target: string) {
  const normSrc = normalizeTextSimple(source);
  const normTgt = normalizeTextSimple(target);
  const matched = CULTURAL_PATTERNS.find(p =>
    p.keys.some(k => normSrc.includes(normalizeTextSimple(k)))
  );
  if (matched) {
    const preserved = matched.preserved_targets.some(m => normTgt.includes(normalizeTextSimple(m)));
    const lossy = matched.lossy_targets.some(m => normTgt.includes(normalizeTextSimple(m)));
    if (!preserved && lossy) {
      return {
        score: 60,
        verdict: 'Потерян культурный оттенок',
        issues: [
          {
            fragment: matched.phrase,
            short: matched.short,
            explanation: matched.explanation,
            alternative: matched.alternative,
            severity: matched.severity,
          },
        ],
      };
    }
    return {
      score: 92,
      verdict: 'Смысл сохранён',
      issues: [],
    };
  }
  return {
    score: 80,
    verdict: 'Базовая проверка завершена',
    issues: [],
  };
}

async function raceWithAliceBudget<T>(
  promise: Promise<T>,
  budgetMs: number,
  fallbackFn: () => T
): Promise<{ data: T; timedOut: boolean }> {
  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<{ data: T; timedOut: true }>(resolve => {
    timer = setTimeout(() => {
      resolve({ data: fallbackFn(), timedOut: true });
    }, budgetMs);
    if (typeof timer.unref === 'function') timer.unref();
  });

  try {
    const workPromise = promise
      .then(data => ({ data, timedOut: false as const }))
      .catch(() => ({ data: fallbackFn(), timedOut: false as const }));
    return await Promise.race([workPromise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function extractComparePair(rawCommand: string): { source: string; target: string } | null {
  // Support: сравни "X" и "Y" or сравни X и Y
  const quoted = rawCommand.match(/сравни\s+["«']([^"»']+)["»']\s+и\s+["«']([^"»']+)["»']/i);
  if (quoted) {
    return { source: quoted[1].trim(), target: quoted[2].trim() };
  }
  const plain = rawCommand.match(/сравни\s+(.+?)\s+и\s+(.+)/i);
  if (plain) {
    return { source: plain[1].trim(), target: plain[2].trim() };
  }
  return null;
}

const DEFAULT_ALICE_BUTTONS: AliceButton[] = [
  {
    title: 'Разбери «да нет наверное»',
    payload: { action: 'analyze', text: 'Да нет наверное' },
    hide: true,
  },
  {
    title: 'Сравни «行けたら行く»',
    payload: { action: 'compare', source: '行けたら行く', target: 'I will go if I can' },
    hide: true,
  },
  {
    title: 'Помощь',
    payload: { action: 'help' },
    hide: true,
  },
];

export async function handleAliceWebhook(body: AliceWebhookRequest): Promise<AliceWebhookResponse> {
  const config = getAppConfig();
  const budgetMs = config.aliceTimeoutMs;

  const sessionEcho = {
    session_id: String(body?.session?.session_id || 'unknown-session'),
    message_id: typeof body?.session?.message_id === 'number' ? body.session.message_id : 0,
    user_id: String(body?.session?.user_id || 'unknown-user'),
  };

  const prevState =
    body?.state?.session && typeof body.state.session === 'object' ? { ...body.state.session } : {};

  const reqType = body?.request?.type || 'SimpleUtterance';
  const payload = body?.request?.payload && typeof body.request.payload === 'object' ? body.request.payload : undefined;
  const rawUtterance = String(body?.request?.original_utterance || body?.request?.command || '').trim();
  const commandLower = rawUtterance.toLowerCase();

  // Handle button press action overrides
  let action: 'welcome' | 'help' | 'exit' | 'compare' | 'analyze' = 'analyze';
  let analyzeInput = rawUtterance;
  let comparePair: { source: string; target: string } | null = null;

  if (reqType === 'ButtonPressed') {
    const validObjPayload = payload && !Array.isArray(payload) ? payload : undefined;
    let handledButton = false;

    if (validObjPayload?.action === 'help') {
      action = 'help';
      handledButton = true;
    } else if (validObjPayload?.action === 'exit') {
      action = 'exit';
      handledButton = true;
    } else if (
      validObjPayload?.action === 'compare' &&
      typeof validObjPayload.source === 'string' &&
      validObjPayload.source.trim().length > 0 &&
      typeof validObjPayload.target === 'string' &&
      validObjPayload.target.trim().length > 0
    ) {
      action = 'compare';
      comparePair = {
        source: validObjPayload.source.trim().slice(0, config.maxTextChars),
        target: validObjPayload.target.trim().slice(0, config.maxTextChars),
      };
      handledButton = true;
    } else if (
      validObjPayload?.action === 'analyze' &&
      typeof validObjPayload.text === 'string' &&
      validObjPayload.text.trim().length > 0
    ) {
      action = 'analyze';
      analyzeInput = validObjPayload.text.trim();
      handledButton = true;
    }

    if (!handledButton) {
      if (rawUtterance.length > 0) {
        const pair = extractComparePair(rawUtterance);
        if (pair) {
          action = 'compare';
          comparePair = pair;
        } else {
          analyzeInput = rawUtterance.replace(/^(разбери|проанализируй|объясни)\s+/i, '').trim() || rawUtterance;
          action = 'analyze';
        }
      } else {
        action = 'help';
      }
    }
  } else if (body?.session?.new || !rawUtterance) {
    action = 'welcome';
  } else if (/^(выход|хватит|стоп|пока|закончить|до свидания)(?:$|\s|[.,!?])/i.test(commandLower)) {
    action = 'exit';
  } else if (/^(помощь|что ты умеешь|справка|help)(?:$|\s|[.,!?])/i.test(commandLower)) {
    action = 'help';
  } else {
    const pair = extractComparePair(rawUtterance);
    if (pair) {
      action = 'compare';
      comparePair = pair;
    } else {
      // Strip optional trigger verbs like "разбери ..." or "проанализируй ..."
      analyzeInput = rawUtterance.replace(/^(разбери|проанализируй|объясни)\s+/i, '').trim() || rawUtterance;
    }
  }

  if (action === 'welcome') {
    const text =
      'Привет! Я навык LostInTranslation. Помогаю находить скрытый смысл и культурные оттенки, которые теряются при дословном переводе. Скажите, например: «разбери да нет наверное» или «сравни "行けたら行く" и "Я приду если смогу"».';
    return {
      response: {
        text: truncateAliceText(text),
        tts: 'Привет! Я навык Лост ин Транслейшн. Назовите фразу для разбора подтекста или попросите сравнить перевод.',
        buttons: DEFAULT_ALICE_BUTTONS,
        end_session: false,
      },
      session_state: { ...prevState, last_action: 'welcome', turns: (prevState.turns || 0) + 1 },
      session: sessionEcho,
      version: '1.0',
    };
  }

  if (action === 'help') {
    const text =
      'Я могу разобрать скрытый смысл фразы на любом языке или проверить качество перевода. Примеры команд: «разбери да нет наверное», «сравни "行けたら行く" и "I will go if I can"». Чтобы закончить, скажите «хватит».';
    return {
      response: {
        text: truncateAliceText(text),
        tts: 'Скажите любую фразу для анализа подтекста или фразу сравни оригинал и перевод.',
        buttons: DEFAULT_ALICE_BUTTONS,
        end_session: false,
      },
      session_state: { ...prevState, last_action: 'help', turns: (prevState.turns || 0) + 1 },
      session: sessionEcho,
      version: '1.0',
    };
  }

  if (action === 'exit') {
    return {
      response: {
        text: 'До встречи! Возвращайтесь, когда понадобится проверить культурный контекст перевода.',
        tts: 'До встречи!',
        end_session: true,
      },
      session_state: { ...prevState, last_action: 'exit', turns: (prevState.turns || 0) + 1 },
      session: sessionEcho,
      version: '1.0',
    };
  }

  if (action === 'compare' && comparePair) {
    const { source, target } = comparePair;
    const { data: cmp } = await raceWithAliceBudget(
      compareTranslation(source, target, 'ru', { timeoutMs: Math.max(300, budgetMs - 100) }),
      budgetMs,
      () => instantPatternCompareFallback(source, target)
    );

    const firstIssue = cmp.issues?.[0];
    const scoreText = cmp.score !== null && cmp.score !== undefined ? `${cmp.score}/100` : 'без числовой оценки';
    const rawText = firstIssue
      ? `Оценка перевода (${scoreText}): ${cmp.verdict}. Потерян нюанс в «${firstIssue.fragment}»: ${firstIssue.short}. Рекомендуемый вариант: «${firstIssue.alternative}».`
      : `Оценка перевода (${scoreText}): ${cmp.verdict}. Существенных потерь культурного смысла не найдено.`;

    return {
      response: {
        text: truncateAliceText(rawText),
        tts: truncateAliceText(rawText, 900),
        buttons: DEFAULT_ALICE_BUTTONS,
        end_session: false,
      },
      session_state: {
        ...prevState,
        last_action: 'compare',
        last_source: source.slice(0, 120),
        turns: (prevState.turns || 0) + 1,
      },
      session: sessionEcho,
      version: '1.0',
    };
  }

  // Default: analyze phrase
  const safeInput = analyzeInput.slice(0, config.maxTextChars);
  const { data: analysis } = await raceWithAliceBudget(
    analyzeText(safeInput, 'en', { timeoutMs: Math.max(300, budgetMs - 100) }),
    budgetMs,
    () => instantPatternAnalyzeFallback(safeInput)
  );

  const topItem = analysis.items?.[0];
  const rawReply = topItem
    ? `Фраза «${topItem.fragment}» (буквально: «${analysis.literal_translation}»). Скрытый смысл: ${topItem.short}. ${topItem.explanation} Лучший вариант: «${topItem.alternative}».`
    : `Буквальный перевод: «${analysis.literal_translation}». Значимых скрытых культурных потерь не обнаружено.`;

  return {
    response: {
      text: truncateAliceText(rawReply),
      tts: truncateAliceText(
        topItem ? `${topItem.short}. Лучше перевести как ${topItem.alternative}.` : rawReply,
        900
      ),
      buttons: DEFAULT_ALICE_BUTTONS,
      end_session: false,
    },
    session_state: {
      ...prevState,
      last_action: 'analyze',
      last_phrase: safeInput.slice(0, 120),
      turns: (prevState.turns || 0) + 1,
    },
    session: sessionEcho,
    version: '1.0',
  };
}

// ---------------------------------------------------------------------------
// 6. DeepSeek External Client Middleware (pre-compression + post-audit)
// ---------------------------------------------------------------------------

export interface DeepSeekMiddlewareRequest {
  mode: 'pre' | 'post';
  prompt?: string;
  source_text?: string;
  output_text?: string;
  target_text?: string;
  target_language?: string;
  enhance_context?: boolean;
  context_text?: string;
}

function extractPlaceholders(text: string): string[] {
  const matches = text.match(/\{\{[^{}]+\}\}|\{[a-zA-Z0-9_.-]+\}|%\d*\$?[sdif]/g) || [];
  return Array.from(new Set(matches)).sort();
}

const CJK_LEAKAGE_REGEX = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u3000-\u303F\uFF01-\uFF60]+/g;

function scrubThinkBlocks(raw: string): { cleaned: string; removedCount: number } {
  let cleaned = raw;
  let removedCount = 0;

  // Iteratively strip innermost <think>...</think> pairs to handle arbitrary nesting
  const innermostThinkRe = /<think>(?:(?!<think>)[\s\S])*?<\/think>/gi;
  while (true) {
    const matches = cleaned.match(innermostThinkRe);
    if (!matches || matches.length === 0) break;
    removedCount += matches.length;
    cleaned = cleaned.replace(innermostThinkRe, '');
  }

  // Handle any unclosed trailing <think> tag
  if (/<think>/i.test(cleaned)) {
    removedCount += 1;
    cleaned = cleaned.replace(/<think>[\s\S]*$/gi, '');
  }

  // Strip any stray unmatched closing </think> tag
  if (/<\/think>/i.test(cleaned)) {
    removedCount += 1;
    cleaned = cleaned.replace(/<\/think>/gi, '');
  }

  return {
    cleaned: cleaned.replace(/\n{3,}/g, '\n\n').trim(),
    removedCount,
  };
}
function isTargetCjkAllowed(targetLanguage: string): boolean {
  const norm = targetLanguage.trim().toLowerCase();
  return (
    norm === 'zh' ||
    norm.startsWith('zh-') ||
    norm.startsWith('zh_') ||
    norm === 'chinese' ||
    norm === 'ja' ||
    norm.startsWith('ja-') ||
    norm === 'japanese'
  );
}

export async function handleDeepSeekMiddleware(body: DeepSeekMiddlewareRequest) {
  const mode = body?.mode;
  if (mode !== 'pre' && mode !== 'post') {
    throw new SymbiosisValidationError('Field "mode" must be either "pre" or "post"');
  }

  const targetLanguage =
    typeof body.target_language === 'string' && body.target_language.trim()
      ? body.target_language.trim()
      : 'Russian';

  if (mode === 'pre') {
    const prompt = typeof body.prompt === 'string' ? body.prompt : body.source_text;
    if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
      throw new SymbiosisValidationError('Field "prompt" (or "source_text") is required for mode="pre"');
    }
    assertWithinMaxTextChars(prompt, 'prompt');

    // Uses internal non-Chinese providerRouter strictly (never calls DeepSeek!)
    const optimized = await optimizePrompt(prompt, targetLanguage);
    let enhancedPrompt: string | undefined;
    let contextAdded = false;

    const contextText =
      typeof body.context_text === 'string' && body.context_text.trim()
        ? body.context_text
        : body.enhance_context
          ? prompt
          : undefined;

    if (contextText) {
      assertWithinMaxTextChars(contextText, 'context_text');
      const enhanced = await enhancePrompt(optimized.english_prompt, contextText);
      enhancedPrompt = enhanced.enhanced_prompt;
      contextAdded = enhanced.context_added;
    }

    return {
      middleware_mode: 'pre' as const,
      deepseek_client_boundary: 'external_only' as const,
      internal_router_provider: optimized.provider || 'mock',
      internal_router_model: optimized.model || 'deterministic-mock',
      optimized_prompt: enhancedPrompt || optimized.full_optimized_prompt,
      english_prompt: optimized.english_prompt,
      system_directive: optimized.system_directive,
      context_added: contextAdded,
      cultural_nuances_preserved: optimized.cultural_nuances_preserved,
      token_stats: optimized.token_stats,
      mode: optimized.mode,
    };
  }

  // mode === 'post': deterministic scrubber + Cultural QA validation
  const rawOutput =
    typeof body.output_text === 'string'
      ? body.output_text
      : typeof body.target_text === 'string'
        ? body.target_text
        : '';

  if (!rawOutput.trim()) {
    throw new SymbiosisValidationError('Field "output_text" (or "target_text") is required for mode="post"');
  }
  assertWithinMaxTextChars(rawOutput, 'output_text');

  const sourceText = typeof body.source_text === 'string' ? body.source_text : '';
  if (sourceText) {
    assertWithinMaxTextChars(sourceText, 'source_text');
  }

  // 1. Scrub nested/unclosed <think>...</think> reasoning leaks
  const { cleaned: cleanedText, removedCount: thinkBlocksCount } = scrubThinkBlocks(rawOutput);

  // 2. Detect CJK (Unified, Ext-A, Compatibility, CJK & Fullwidth punctuation) leakage when target language is not zh/ja
  const cjkMatches = !isTargetCjkAllowed(targetLanguage)
    ? cleanedText.match(CJK_LEAKAGE_REGEX) || []
    : [];
  const cjkLeakageDetected = cjkMatches.length > 0;

  // 3. Check placeholder parity if source_text provided
  const sourcePlaceholders = sourceText ? extractPlaceholders(sourceText) : [];
  const targetPlaceholders = extractPlaceholders(cleanedText);
  const missingPlaceholders = sourcePlaceholders.filter(p => !targetPlaceholders.includes(p));
  const extraPlaceholders = sourceText
    ? targetPlaceholders.filter(p => !sourcePlaceholders.includes(p))
    : [];
  const placeholderMismatch = missingPlaceholders.length > 0 || extraPlaceholders.length > 0;

  // 4. Cultural QA comparison on cleaned text
  const issues: CompareIssue[] = [];
  let baseScore = 100;
  let compareMode: 'live' | 'mock' = 'mock';
  let compareProvider: string | undefined;
  let compareModel: string | undefined;

  if (sourceText.trim()) {
    const qa = await compareTranslation(sourceText, cleanedText, targetLanguage);
    compareMode = qa.mode;
    compareProvider = qa.provider;
    compareModel = qa.model;
    issues.push(...qa.issues);
    if (typeof qa.score === 'number') {
      baseScore = qa.score;
    }
  }

  if (thinkBlocksCount > 0) {
    issues.push({
      fragment: '<think>...</think>',
      short: 'Leaked internal reasoning block from DeepSeek model',
      explanation:
        'DeepSeek R1/Reasoner models sometimes emit raw <think> tags into output text. Removed deterministically.',
      alternative: cleanedText,
      severity: 'medium',
    });
    baseScore -= 15;
  }

  if (cjkLeakageDetected) {
    issues.push({
      fragment: cjkMatches.slice(0, 3).join(', '),
      short: `Unexpected CJK characters leaked into "${targetLanguage}" output`,
      explanation:
        'DeepSeek intermittently leaks Chinese tokens or CJK punctuation into non-CJK target translations. Manual or non-Chinese regeneration recommended.',
      alternative: cleanedText.replace(CJK_LEAKAGE_REGEX, '').replace(/\s{2,}/g, ' ').trim(),
      severity: 'high',
    });
    baseScore -= 30;
  }

  if (placeholderMismatch) {
    issues.push({
      fragment: [...missingPlaceholders, ...extraPlaceholders].join(', '),
      short: 'Template placeholder parity mismatch',
      explanation: `Missing placeholders: [${missingPlaceholders.join(', ')}]; Extra placeholders: [${extraPlaceholders.join(', ')}].`,
      alternative: cleanedText,
      severity: 'high',
    });
    baseScore -= 25;
  }

  const finalScore = Math.max(0, Math.min(100, baseScore));
  const artifactsDetected = thinkBlocksCount > 0 || cjkLeakageDetected || placeholderMismatch;

  const verdict =
    finalScore >= 90
      ? 'Clean output'
      : finalScore >= 70
        ? 'Minor artifacts or nuance drift'
        : finalScore >= 50
          ? 'Significant DeepSeek output issues'
          : 'Critical leakage or meaning loss';

  return {
    middleware_mode: 'post' as const,
    deepseek_client_boundary: 'external_only' as const,
    artifacts_detected: artifactsDetected,
    think_blocks_removed: thinkBlocksCount,
    cjk_leakage: {
      detected: cjkLeakageDetected,
      count: cjkMatches.length,
      samples: cjkMatches.slice(0, 5),
    },
    placeholder_check: {
      ok: !placeholderMismatch,
      missing: missingPlaceholders,
      extra: extraPlaceholders,
    },
    cleaned_text: cleanedText,
    score: finalScore,
    verdict,
    issues,
    mode: compareMode,
    ...(compareProvider ? { provider: compareProvider, model: compareModel } : {}),
  };
}

// ---------------------------------------------------------------------------
// 7. Unified MultiSymbiosis Manifest
// ---------------------------------------------------------------------------

export function getIntegrationsManifest(baseUrl?: string) {
  const origin = (baseUrl || getAppConfig().publicUrl).replace(/\/+$/, '');

  return {
    service: 'LostInTranslation MultiSymbiosis Gateway',
    version: '1.0.0',
    base_url: origin,
    openapi_yaml: `${origin}/openapi.yaml`,
    openapi_json: `${origin}/openapi.json`,
    platforms: {
      claude: {
        name: 'Anthropic Claude (MCP Streamable HTTP + Tool Use)',
        mcp_endpoint: `${origin}/api/integrations/claude/mcp`,
        tools_schema: `${origin}/api/integrations/claude/tools`,
        tool_use_endpoint: `${origin}/api/integrations/claude/tool-use`,
        transport: 'streamable-http',
        stdio_command: 'npm run mcp',
        config_snippet: {
          mcpServers: {
            'lost-in-translation': {
              type: 'http',
              url: `${origin}/api/integrations/claude/mcp`,
            },
          },
        },
      },
      gemini: {
        name: 'Google Gemini (Function Declarations)',
        tools_schema: `${origin}/api/integrations/gemini/tools`,
        function_call_endpoint: `${origin}/api/integrations/gemini/function-call`,
        schema_profile: 'Flat OpenAPI 3.0 subset (max depth <= 3, no $schema / top-level anyOf)',
      },
      chatgpt: {
        name: 'ChatGPT / OpenAI (Custom GPT Actions + SDK Drop-in)',
        openapi_url: `${origin}/openapi.json`,
        openapi_version: '3.1.0',
        tools_schema: `${origin}/api/integrations/openai/tools`,
        openai_base_url: `${origin}/v1`,
        models_endpoint: `${origin}/v1/models`,
        chat_completions_endpoint: `${origin}/v1/chat/completions`,
      },
      grok: {
        name: 'xAI Grok (Tool Calling + Drop-in Proxy)',
        tools_schema: `${origin}/api/integrations/grok/tools`,
        xai_base_url: 'https://api.x.ai/v1',
        gateway_base_url: `${origin}/v1`,
        constraints: {
          max_tools: 20,
          max_name_length: 64,
          max_nesting_depth: 5,
        },
      },
      alice: {
        name: 'Яндекс Алиса (Yandex Dialogs Skill v1.0)',
        webhook_url: `${origin}/api/integrations/alice`,
        protocol_version: '1.0',
        max_text_chars: ALICE_MAX_TEXT_LEN,
        timeout_budget_ms: getAppConfig().aliceTimeoutMs,
      },
      deepseek: {
        name: 'DeepSeek External Client Middleware (Pre/Post Guard)',
        middleware_endpoint: `${origin}/api/integrations/deepseek/middleware`,
        boundary: 'external_client_only (never used inside LIT internal translation router)',
        modes: ['pre', 'post'],
      },
    },
  };
}
