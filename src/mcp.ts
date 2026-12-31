import dotenv from 'dotenv';
import path from 'path';
import { pathToFileURL } from 'url';

// Keep stdio strictly clean JSON-RPC: route all pino logs to stderr (FD 2)
process.env.LIT_MCP_STDIO = '1';

// Load .env silently so stdout stays strictly pure JSON-RPC for stdio MCP clients
dotenv.config({ quiet: true } as dotenv.DotenvConfigOptions);
if (process.argv[1]) {
  dotenv.config({
    path: path.resolve(path.dirname(process.argv[1]), '..', '.env'),
    quiet: true,
  } as dotenv.DotenvConfigOptions);
}
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { analyzeText, compareTranslation } from './lib/analyze';
import { auditAndFixI18nTree } from './lib/i18nBatch';
import { enhancePrompt, optimizePrompt } from './lib/enhance';
import { getCulturalPatterns, getSupportedPatternLanguages } from './lib/patterns';
import { getActiveRouteSignature, hasLiveLlmProvider } from './lib/providerRouter';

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

  server.registerTool(
    'lit_optimize_prompt',
    {
      title: 'Optimize Prompt & Save Tokens',
      description: 'Compress a Russian or high-context prompt into high-density English while preserving cultural nuances and saving tokens.',
      inputSchema: {
        prompt: z.string().min(1).describe('Original prompt text to optimize.'),
        target_language: z.string().optional().default('Russian').describe('Target reply language directive (default: Russian).'),
      },
    },
    async ({ prompt, target_language }) => {
      const result = await optimizePrompt(prompt, target_language || 'Russian');
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  server.registerTool(
    'lit_get_cultural_patterns',
    {
      title: 'Get Open Cultural Patterns Catalog',
      description: 'Retrieve curated cultural nuance patterns from the open LostInTranslation dataset, optionally filtered by language or category.',
      inputSchema: {
        language: z.string().optional().describe('Filter by ISO language code (e.g. ru, ja, de, es, fr, en).'),
        category: z.string().optional().describe('Filter by pattern category (e.g. polite-refusal, modal-particle, understatement).'),
      },
    },
    async ({ language, category }) => {
      const patterns = getCulturalPatterns({ language, category });
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                total: patterns.length,
                languages: getSupportedPatternLanguages(),
                patterns,
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  server.registerTool(
    'lit_audit_i18n_batch',
    {
      title: 'Tree-Preserving Batch i18n Cultural QA',
      description: 'Audit nested i18n JSON trees for cultural meaning loss and placeholder mismatches ({{var}}, {count}, %s, <tag>), optionally returning a tree-preserving fixed_target JSON.',
      inputSchema: {
        source: z.record(z.string(), z.any()).describe('Source-language nested JSON object.'),
        target: z.record(z.string(), z.any()).describe('Target-language nested JSON object to audit/fix.'),
        target_language: z.string().optional().default('en').describe('Target language code (default: en).'),
        auto_fix: z.boolean().optional().default(false).describe('Return fixed_target with safe tree-preserving replacements applied.'),
        limit: z.number().int().min(1).max(500).optional().default(100).describe('Max leaf keys to check.'),
      },
    },
    async ({ source, target, target_language, auto_fix, limit }) => {
      const result = await auditAndFixI18nTree({
        source,
        target,
        targetLanguage: target_language || 'en',
        autoFix: Boolean(auto_fix),
        limit: limit ?? 100,
      });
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
    `[LostInTranslation MCP] Ready (mode=${hasLiveLlmProvider() ? 'live' : 'mock'}, route=${getActiveRouteSignature()})`
  );
}

// Only start stdio transport when mcp.ts is invoked directly (never when bundled into dist/server.cjs)
const isDirectRun =
  process.env.NODE_ENV !== 'test' &&
  Boolean(process.argv[1]) &&
  /(?:^|[\\/])mcp\.(?:ts|js|cjs|mjs)$/.test(process.argv[1]);
if (isDirectRun) {
  main().catch(err => {
    console.error('[LostInTranslation MCP] Fatal error:', err);
    process.exit(1);
  });
}
