import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { flattenTranslations, formatMarkdownSummary, runI18nQa } from '../../scripts/qa-i18n';
import { createLitMcpServer } from '../mcp';

let tempDir: string;

beforeEach(() => {
  delete process.env.GEMINI_API_KEY;
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lit-qa-'));
});

afterEach(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('i18n Cultural QA CLI (scripts/qa-i18n.ts)', () => {
  it('flattens nested translation JSON objects', () => {
    const flat = flattenTranslations({
      common: {
        greeting: 'Привет',
        nested: { refusal: 'Да, но нет' },
      },
      plain: 'Ок',
    });
    expect(flat).toEqual({
      'common.greeting': 'Привет',
      'common.nested.refusal': 'Да, но нет',
      plain: 'Ок',
    });
  });

  it('flags literal translations that lose cultural meaning and passes preserved ones', async () => {
    const srcPath = path.join(tempDir, 'ru.json');
    const tgtPath = path.join(tempDir, 'en.json');

    fs.writeFileSync(
      srcPath,
      JSON.stringify({
        dialog: {
          refusal: 'Да, но нет',
          feedback: 'Ну в принципе неплохо',
          schedule: 'Mañana',
        },
      }),
      'utf8'
    );
    fs.writeFileSync(
      tgtPath,
      JSON.stringify({
        dialog: {
          refusal: 'Yes, but no',
          feedback: 'Quite mediocre',
          schedule: 'Tomorrow',
        },
      }),
      'utf8'
    );

    const report = await runI18nQa({
      sourceFile: srcPath,
      targetFile: tgtPath,
      targetLanguage: 'en',
    });

    expect(report.totalMatchedKeys).toBe(3);
    expect(report.checkedKeys).toBe(3);
    expect(report.flaggedCount).toBe(2); // refusal + schedule flagged, feedback preserved
    expect(report.averageScore).not.toBeNull();
    expect(report.entries.every(e => e.result.mode === 'mock')).toBe(true);
  });

  it('audits the bundled examples/locales pair and renders a Markdown summary', async () => {
    const repoRoot = path.resolve(__dirname, '../..');
    const report = await runI18nQa({
      sourceFile: path.join(repoRoot, 'examples/locales/ru.json'),
      targetFile: path.join(repoRoot, 'examples/locales/en.json'),
      targetLanguage: 'en',
    });

    expect(report.checkedKeys).toBe(8);
    expect(report.flaggedCount).toBe(4);
    expect(report.averageScore).not.toBeNull();

    const md = formatMarkdownSummary(report);
    expect(md).toContain('LostInTranslation i18n Cultural QA');
    expect(md).toContain('dialog.polite_refusal');
    expect(md).toContain('feedback.work_ethic');
  });
});

describe('LostInTranslation MCP Server (src/mcp.ts)', () => {
  it('creates an MCP server instance with all 5 registered tools', async () => {
    const server = createLitMcpServer();
    expect(server).toBeDefined();

    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '1.0.0' });

    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);

    const { tools } = await client.listTools();
    const names = tools.map(t => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'lit_analyze_nuances',
        'lit_compare_translation',
        'lit_enhance_prompt',
        'lit_optimize_prompt',
        'lit_get_cultural_patterns',
      ])
    );

    const patternsCall = await client.callTool({
      name: 'lit_get_cultural_patterns',
      arguments: { language: 'ja' },
    });
    expect((patternsCall.content as any[])[0].text).toContain('行けたら行く');

    await client.close();
    await server.close();
  });
});
