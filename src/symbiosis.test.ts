import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';
import request from 'supertest';
import { resetConfigCache } from './lib/config';
import { resetRateLimitState } from './lib/rateLimit';
import { resetRouterState } from './lib/providerRouter';

const originalCwd = process.cwd();
const originalEnv = { ...process.env };

let tempDir: string;
let app: import('express').Express;

function getSchemaMaxDepth(schema: any, depth: number = 0): number {
  if (!schema || typeof schema !== 'object') return depth;
  let max = depth;
  if (schema.properties && typeof schema.properties === 'object') {
    for (const v of Object.values(schema.properties)) {
      max = Math.max(max, getSchemaMaxDepth(v, depth + 1));
    }
  }
  if (schema.items && typeof schema.items === 'object') {
    max = Math.max(max, getSchemaMaxDepth(schema.items, depth + 1));
  }
  return max;
}

beforeEach(async () => {
  vi.resetModules();
  process.env = { ...originalEnv };
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.SEED_DEMO_KEYS;
  delete process.env.GEMINI_API_KEY;
  delete process.env.GROQ_API_KEY;
  delete process.env.OPENAI_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.HF_TOKEN;
  process.env.NODE_ENV = 'test';
  resetConfigCache();
  resetRateLimitState();
  resetRouterState();

  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lit-symbiosis-'));
  process.chdir(tempDir);
  const server = await import('../server.ts');
  app = await server.createApp();
});

afterEach(() => {
  process.chdir(originalCwd);
  fs.rmSync(tempDir, { recursive: true, force: true });
  process.env = { ...originalEnv };
  resetConfigCache();
  resetRateLimitState();
  resetRouterState();
});

describe('MultiSymbiosis API (R5)', () => {
  it('GET /api/integrations/manifest exposes all 6 AI platforms', async () => {
    const res = await request(app).get('/api/integrations/manifest');
    expect(res.status).toBe(200);
    expect(res.body.platforms).toBeDefined();
    expect(Object.keys(res.body.platforms).sort()).toEqual([
      'alice',
      'chatgpt',
      'claude',
      'deepseek',
      'gemini',
      'grok',
    ]);
    expect(res.body.platforms.claude.mcp_endpoint).toContain('/api/integrations/claude/mcp');
    expect(res.body.platforms.chatgpt.openapi_url).toContain('/openapi.json');
  });

  it('Claude: returns strict tools and executes tool-use', async () => {
    const toolsRes = await request(app).get('/api/integrations/claude/tools');
    expect(toolsRes.status).toBe(200);
    expect(toolsRes.body.strict).toBe(true);
    expect(toolsRes.body.tools).toHaveLength(5);
    for (const tool of toolsRes.body.tools) {
      expect(tool.strict).toBe(true);
      expect(tool.input_schema.type).toBe('object');
      expect(tool.input_schema.additionalProperties).toBe(false);
    }

    const execRes = await request(app)
      .post('/api/integrations/claude/tool-use')
      .send({
        id: 'toolu_01',
        name: 'lit_analyze_nuances',
        input: { text: '行けたら行く', target_language: 'en' },
      });
    expect(execRes.status).toBe(200);
    expect(execRes.body.type).toBe('tool_result');
    expect(execRes.body.tool_use_id).toBe('toolu_01');
    expect(execRes.body.result.found).toBe(true);
    expect(execRes.body.result.items[0].fragment).toContain('行けたら行く');
  });

  it('Claude MCP Streamable HTTP handles initialize, tools/list, and tools/call over JSON-RPC 2.0', async () => {
    const initRes = await request(app)
      .post('/api/integrations/claude/mcp')
      .set('Accept', 'application/json, text/event-stream')
      .send({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'vitest-mcp-client', version: '1.0.0' },
        },
      });
    expect(initRes.status).toBe(200);
    expect(initRes.body.jsonrpc).toBe('2.0');
    expect(initRes.body.result.serverInfo.name).toBe('lost-in-translation');

    const listRes = await request(app)
      .post('/api/integrations/claude/mcp')
      .send({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
        params: {},
      });
    expect(listRes.status).toBe(200);
    const toolNames = listRes.body.result.tools.map((t: any) => t.name);
    expect(toolNames).toEqual(
      expect.arrayContaining([
        'lit_analyze_nuances',
        'lit_compare_translation',
        'lit_enhance_prompt',
        'lit_optimize_prompt',
        'lit_get_cultural_patterns',
      ])
    );
    for (const tool of listRes.body.result.tools) {
      expect(tool.inputSchema).toBeDefined();
      expect(tool.inputSchema.type).toBe('object');
    }

    const callRes = await request(app)
      .post('/api/integrations/claude/mcp')
      .send({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'lit_optimize_prompt',
          arguments: {
            prompt: 'Сделай мне вежливый, но твердый отказ подрядчику',
            target_language: 'Russian',
          },
        },
      });
    expect(callRes.status).toBe(200);
    expect(callRes.body.result.content[0].type).toBe('text');
    const parsedToolOutput = JSON.parse(callRes.body.result.content[0].text);
    expect(parsedToolOutput.english_prompt).toBeTruthy();
    expect(parsedToolOutput.token_stats).toBeDefined();
  });

  it('Google Gemini: returns flat OpenAPI 3.0 functionDeclarations and executes functionCall', async () => {
    const toolsRes = await request(app).get('/api/integrations/gemini/tools');
    expect(toolsRes.status).toBe(200);
    expect(Array.isArray(toolsRes.body.functionDeclarations)).toBe(true);
    expect(toolsRes.body.functionDeclarations).toHaveLength(5);

    for (const fn of toolsRes.body.functionDeclarations) {
      expect(fn.parameters.type).toBe('OBJECT');
      for (const prop of Object.values<any>(fn.parameters.properties || {})) {
        expect(['STRING', 'NUMBER', 'INTEGER', 'BOOLEAN', 'ARRAY', 'OBJECT']).toContain(prop.type);
      }
      expect(fn.parameters).not.toHaveProperty('$schema');
      expect(fn.parameters).not.toHaveProperty('anyOf');
      expect(fn.parameters).not.toHaveProperty('oneOf');
      expect(fn.parameters).not.toHaveProperty('additionalProperties');
      expect(getSchemaMaxDepth(fn.parameters)).toBeLessThanOrEqual(3);
    }

    const callRes = await request(app)
      .post('/api/integrations/gemini/function-call')
      .send({
        name: 'lit_compare_translation',
        args: {
          source_text: '行けたら行く',
          target_text: 'I will go if I can',
          target_language: 'en',
        },
      });
    expect(callRes.status).toBe(200);
    expect(callRes.body.functionResponse.name).toBe('lit_compare_translation');
    expect(callRes.body.functionResponse.response.score).toBeLessThan(70);
  });

  it('OpenAI / ChatGPT: serves tools, /v1/models, and OpenAPI 3.1.0 with operationId and root servers', async () => {
    const toolsRes = await request(app).get('/api/integrations/openai/tools');
    expect(toolsRes.status).toBe(200);
    expect(toolsRes.body.tools).toHaveLength(5);
    expect(toolsRes.body.tools[0].type).toBe('function');

    const modelsRes = await request(app).get('/v1/models');
    expect(modelsRes.status).toBe(200);
    expect(modelsRes.body.object).toBe('list');
    expect(modelsRes.body.data.length).toBeGreaterThanOrEqual(3);
    expect(modelsRes.body.data.some((m: any) => m.id === 'gpt-4o')).toBe(true);

    const specRes = await request(app).get('/openapi.json');
    expect(specRes.status).toBe(200);
    expect(specRes.body.openapi).toBe('3.1.0');
    expect(specRes.body.servers[0].url).toMatch(/^https?:\/\//);
    expect(specRes.body.paths['/v1/chat/completions']).toBeDefined();
    expect(specRes.body.paths['/api/analyze']).toBeDefined();

    for (const [route, item] of Object.entries<any>(specRes.body.paths)) {
      for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
        if (item[method]) {
          expect(item[method].operationId, `Missing operationId on ${method.toUpperCase()} ${route}`).toBeTruthy();
        }
      }
    }
  });

  it('Grok (xAI): enforces <= 20 tools, <= 64-char names, <= 5 nesting depth', async () => {
    const res = await request(app).get('/api/integrations/grok/tools');
    expect(res.status).toBe(200);
    expect(res.body.tools.length).toBeLessThanOrEqual(20);
    expect(res.body.system_directive).toBeTruthy();
    expect(res.body.constraints.validated).toBe(true);
    for (const t of res.body.tools) {
      expect(t.function.name.length).toBeLessThanOrEqual(64);
      expect(t.function.name).toMatch(/^[a-zA-Z0-9_-]+$/);
      expect(getSchemaMaxDepth(t.function.parameters)).toBeLessThanOrEqual(5);
    }
  });

  it('Yandex Alice: handles new session, ButtonPressed, help, compare, exit, <=1024 chars, and timeout fallback', async () => {
    const baseSession = { session_id: 'alice-s1', message_id: 1, user_id: 'alice-u1' };

    // 1. Welcome
    const welcome = await request(app)
      .post('/api/integrations/alice')
      .send({
        session: { ...baseSession, new: true },
        request: { type: 'SimpleUtterance', command: '' },
        version: '1.0',
      });
    expect(welcome.status).toBe(200);
    expect(welcome.body.version).toBe('1.0');
    expect(welcome.body.session).toEqual(baseSession);
    expect(welcome.body.response.end_session).toBe(false);
    expect(welcome.body.response.buttons.length).toBeGreaterThan(0);

    // 2. ButtonPressed
    const btn = await request(app)
      .post('/api/integrations/alice')
      .send({
        session: { ...baseSession, message_id: 2, new: false },
        state: { session: welcome.body.session_state },
        request: {
          type: 'ButtonPressed',
          payload: { action: 'analyze', text: 'Да нет наверное' },
        },
        version: '1.0',
      });
    expect(btn.status).toBe(200);
    expect(btn.body.response.text.length).toBeLessThanOrEqual(1024);
    expect(btn.body.session_state.last_action).toBe('analyze');

    // 3. Compare command
    const cmp = await request(app)
      .post('/api/integrations/alice')
      .send({
        session: { ...baseSession, message_id: 3, new: false },
        request: {
          type: 'SimpleUtterance',
          command: 'сравни "行けたら行く" и "I will go if I can"',
        },
        version: '1.0',
      });
    expect(cmp.status).toBe(200);
    expect(cmp.body.response.text).toContain('/100');

    // 4. Help & Exit
    const help = await request(app)
      .post('/api/integrations/alice')
      .send({
        session: { ...baseSession, message_id: 4, new: false },
        request: { type: 'SimpleUtterance', command: 'помощь' },
        version: '1.0',
      });
    expect(help.status).toBe(200);
    expect(help.body.response.end_session).toBe(false);
    expect(help.body.response.text).toContain('сравни');

    const exit = await request(app)
      .post('/api/integrations/alice')
      .send({
        session: { ...baseSession, message_id: 5, new: false },
        request: { type: 'SimpleUtterance', command: 'хватит' },
        version: '1.0',
      });
    expect(exit.status).toBe(200);
    expect(exit.body.response.end_session).toBe(true);

    // 5. Truncation <= 1024 on long utterance
    const longPhrase = 'Да нет наверное '.repeat(120);
    const longRes = await request(app)
      .post('/api/integrations/alice')
      .send({
        session: { ...baseSession, message_id: 6, new: false },
        request: { type: 'SimpleUtterance', command: longPhrase },
        version: '1.0',
      });
    expect(longRes.status).toBe(200);
    expect(longRes.body.response.text.length).toBeLessThanOrEqual(1024);

    // 6. Timeout fallback within LIT_ALICE_TIMEOUT_MS
    process.env.LIT_ALICE_TIMEOUT_MS = '200';
    resetConfigCache();
    const analyzeMod = await import('./lib/analyze.ts');
    const spy = vi.spyOn(analyzeMod, 'analyzeText').mockImplementation(
      () => new Promise(resolve => setTimeout(() => resolve({
        original: '行けたら行く',
        literal_translation: 'slow',
        found: true,
        items: [],
        mode: 'mock',
      }), 1500))
    );
    const started = Date.now();
    const fastRes = await request(app)
      .post('/api/integrations/alice')
      .send({
        session: { ...baseSession, message_id: 7, new: false },
        request: { type: 'SimpleUtterance', command: 'разбери 行けたら行く' },
        version: '1.0',
      });
    const elapsed = Date.now() - started;
    spy.mockRestore();
    expect(fastRes.status).toBe(200);
    expect(elapsed).toBeLessThan(900);
    expect(fastRes.body.response.text).toContain('行けたら行く');

    // 7. Invalid / empty ButtonPressed payload falls back to help instead of analyzing ""
    const emptyBtnRes = await request(app)
      .post('/api/integrations/alice')
      .send({
        session: { ...baseSession, message_id: 8, new: false },
        request: {
          type: 'ButtonPressed',
          command: '',
          original_utterance: '',
          payload: { action: 'unknown', foo: 1 },
        },
        version: '1.0',
      });
    expect(emptyBtnRes.status).toBe(200);
    expect(emptyBtnRes.body.response.text).not.toContain('Фраза «»');
  });

  it('DeepSeek Client Middleware: pre-compression and post scrubber (<think>, CJK leakage, placeholders)', async () => {
    // 1. Pre-mode
    const preRes = await request(app)
      .post('/api/integrations/deepseek/middleware')
      .send({
        mode: 'pre',
        prompt: 'Сделай мне вежливый, но твердый отказ подрядчику, чтобы не сжечь мосты',
        target_language: 'Russian',
      });
    expect(preRes.status).toBe(200);
    expect(preRes.body.middleware_mode).toBe('pre');
    expect(preRes.body.deepseek_client_boundary).toBe('external_only');
    expect(preRes.body.english_prompt).toBeTruthy();

    // 2. Post-mode with nested <think>, CJK leakage (incl. Ext-A & punctuation), and missing placeholder
    const postRes = await request(app)
      .post('/api/integrations/deepseek/middleware')
      .send({
        mode: 'post',
        source_text: 'Привет, {{user_name}}! Да, но нет.',
        output_text: '<think>Outer <think>Inner</think> leak</think>Hello，! 㐀 是的，但不是。',
        target_language: 'en',
      });
    expect(postRes.status).toBe(200);
    expect(postRes.body.middleware_mode).toBe('post');
    expect(postRes.body.artifacts_detected).toBe(true);
    expect(postRes.body.think_blocks_removed).toBe(2);
    expect(postRes.body.cleaned_text).not.toContain('<think>');
    expect(postRes.body.cleaned_text).not.toContain('</think>');
    expect(postRes.body.cleaned_text).not.toContain('leak');
    expect(postRes.body.cjk_leakage.detected).toBe(true);
    expect(postRes.body.placeholder_check.ok).toBe(false);
    expect(postRes.body.placeholder_check.missing).toContain('{{user_name}}');
    expect(postRes.body.score).toBeLessThan(60);

    // 3. Post-mode targeting Chinese should NOT flag CJK as leakage
    const zhRes = await request(app)
      .post('/api/integrations/deepseek/middleware')
      .send({
        mode: 'post',
        source_text: 'Привет, {{user_name}}!',
        output_text: '你好，{{user_name}}！',
        target_language: 'zh',
      });
    expect(zhRes.status).toBe(200);
    expect(zhRes.body.cjk_leakage.detected).toBe(false);
    expect(zhRes.body.placeholder_check.ok).toBe(true);
    expect(zhRes.body.artifacts_detected).toBe(false);

    // 4. Validation of maxTextChars
    process.env.LIT_MAX_TEXT_CHARS = '100';
    resetConfigCache();
    const tooLongRes = await request(app)
      .post('/api/integrations/deepseek/middleware')
      .send({
        mode: 'pre',
        prompt: 'а'.repeat(150),
      });
    expect(tooLongRes.status).toBe(400);
  });
});
