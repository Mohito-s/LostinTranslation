import 'dotenv/config';
import path from 'path';
import { pathToFileURL } from 'url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { analyzeText, compareTranslation } from './lib/analyze';
import { enhancePrompt } from './lib/enhance';
import { getGeminiModel, hasLiveGeminiKey } from './lib/geminiClient';

export function createLitMcpServer(): McpServer {
  const server = new McpServer({
    name: 'lost-in-translation',
    version: '1.0.0',
  });

  server.registerTool(
    'lit_analyze_nuances',
    {
      title: 'Analyze Cultural & Semantic Losses',
      description: 'Detect implicit cultural, emotional, modal, or politeness nuances in a text that literal translation flattens.',
      inputSchema: {
        text: z.string().min(1).describe('Source text to analyze (e.g. Russian, Japanese, German, Spanish, French).'),
        target_language: z.string().optional().default('en').describe('Target language code (default: en).'),
      },
    },
    async ({ text, target_language }) => {
      const result = await analyzeText(text, target_language || 'en');
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  server.registerTool(
    'lit_compare_translation',
    {
      title: 'Compare Translation Quality (Cultural QA)',
      description: 'Compare a source text against its translation, score faithfulness (0-100), and suggest culturally accurate alternatives.',
      inputSchema: {
        source_text: z.string().min(1).describe('Original source-language text.'),
        target_text: z.string().min(1).describe('Translated text to evaluate.'),
        target_language: z.string().optional().default('en').describe('Target language code (default: en).'),
      },
    },
    async ({ source_text, target_text, target_language }) => {
      const result = await compareTranslation(source_text, target_text, target_language || 'en');
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  server.registerTool(
    'lit_enhance_prompt',
    {
      title: 'Enhance Prompt with Cultural Context',
      description: 'Enrich an LLM prompt with a concise [Cultural context] block extracted from the source text.',
      inputSchema: {
        prompt: z.string().min(1).describe('Developer instruction for the downstream LLM.'),
        text: z.string().min(1).describe('Source-language text that the prompt operates on.'),
      },
    },
    async ({ prompt, text }) => {
      const result = await enhancePrompt(prompt, text);
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  return server;
}

async function main() {
  const server = createLitMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(
    `[LostInTranslation MCP] Ready (mode=${hasLiveGeminiKey() ? 'live' : 'mock'}, model=${getGeminiModel()})`
  );
}

const isDirectRun = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isDirectRun) {
  main().catch(err => {
    console.error('[LostInTranslation MCP] Fatal error:', err);
    process.exit(1);
  });
}
