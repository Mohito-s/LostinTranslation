import express, { Request, Response } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createLitMcpServer } from '../mcp';
import { getAppConfig } from '../lib/config';
import { addUsageLog, validateApiKey } from '../lib/db';
import logger from '../lib/logger';
import { checkRateLimit } from '../lib/rateLimit';
import {
  getClaudeTools,
  getGeminiTools,
  getGrokTools,
  getIntegrationsManifest,
  getOpenAiTools,
  handleAliceWebhook,
  handleClaudeToolUse,
  handleDeepSeekMiddleware,
  handleGeminiFunctionCall,
  SymbiosisValidationError,
} from '../lib/symbiosis';

export function resolveClientIp(req: Request): string {
  if (process.env.TRUST_PROXY && req.ip) {
    return req.ip;
  }
  return req.ip || req.socket?.remoteAddress || '127.0.0.1';
}

export function extractBearerOrApiKey(req: Request): string {
  const apiKeyHeader = req.headers['x-api-key'] || req.headers['authorization'];
  if (apiKeyHeader && typeof apiKeyHeader === 'string') {
    return apiKeyHeader.replace(/^Bearer\s+/i, '').trim();
  }
  if (req.body && typeof req.body.api_key === 'string') {
    return req.body.api_key.trim();
  }
  return '';
}

export function resolveRequestOrigin(req: Request): string {
  const host = req.get('host');
  if (host) {
    return `${req.protocol}://${host}`.replace(/\/+$/, '');
  }
  return getAppConfig().publicUrl;
}

export function createIntegrationsRouter(): express.Router {
  const router = express.Router();

  // Unified MultiSymbiosis Manifest
  router.get('/manifest', (req: Request, res: Response) => {
    try {
      const origin = resolveRequestOrigin(req);
      res.json(getIntegrationsManifest(origin));
    } catch (err) {
      logger.error({ err }, 'Error building integrations manifest');
      res.status(500).json({ error: 'Failed to build integrations manifest' });
    }
  });

  // -------------------------------------------------------------------------
  // 1. Anthropic Claude (Tools + Tool-Use + Streamable HTTP MCP)
  // -------------------------------------------------------------------------
  router.get('/claude/tools', (_req: Request, res: Response) => {
    res.json({
      provider: 'anthropic',
      strict: true,
      tools: getClaudeTools(),
    });
  });

  router.post('/claude/tool-use', async (req: Request, res: Response) => {
    try {
      const apiKeyString = extractBearerOrApiKey(req);
      let activeKeyObj = null;
      if (apiKeyString) {
        activeKeyObj = await validateApiKey(apiKeyString);
        if (!activeKeyObj) {
          res.status(401).json({ error: 'Invalid or revoked API key' });
          return;
        }
      }

      const ip = resolveClientIp(req);
      const limitCheck = await checkRateLimit(ip, activeKeyObj);
      if (!limitCheck.allowed) {
        res.status(429).json({
          error: 'Rate limit exceeded',
          limit: limitCheck.limit,
          remaining: limitCheck.remaining,
          resetHours: limitCheck.resetHours,
        });
        return;
      }

      const toolResult = await handleClaudeToolUse(req.body || {});
      await addUsageLog({
        userId: activeKeyObj ? activeKeyObj.userId : null,
        apiKey: activeKeyObj ? activeKeyObj.key : 'free',
        endpoint: 'integrations',
        textLength: JSON.stringify(req.body || {}).length,
        lossesDetected: 0,
        success: true,
        ipAddress: ip,
      });

      res.setHeader('X-RateLimit-Limit', limitCheck.limit);
      res.setHeader('X-RateLimit-Remaining', Math.max(0, limitCheck.remaining - 1));
      res.json(toolResult);
    } catch (err) {
      if (err instanceof SymbiosisValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      logger.error({ err }, 'Error in /api/integrations/claude/tool-use');
      res.status(500).json({ error: 'Failed to execute Claude tool_use' });
    }
  });

  router.post('/claude/mcp', async (req: Request, res: Response) => {
    const mcpServer = createLitMcpServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    // Ensure Accept header meets MCP Streamable HTTP requirements even for plain JSON-RPC POST clients
    const currentAccept = String(req.headers.accept || '');
    if (!currentAccept.includes('application/json') || !currentAccept.includes('text/event-stream')) {
      req.headers.accept = 'application/json, text/event-stream';
    }

    res.on('close', () => {
      transport.close().catch(() => {});
      mcpServer.close().catch(() => {});
    });

    try {
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      logger.error({ err }, 'Error handling Streamable HTTP MCP POST request');
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: 'Internal MCP server error' },
          id: null,
        });
      }
    }
  });

  router.get('/claude/mcp', async (req: Request, res: Response) => {
    const mcpServer = createLitMcpServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: false,
      keepAliveMs: 15000,
    });

    res.on('close', () => {
      transport.close().catch(() => {});
      mcpServer.close().catch(() => {});
    });

    try {
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res);
    } catch (err) {
      logger.error({ err }, 'Error handling Streamable HTTP MCP GET request');
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: 'Internal MCP stream error' },
          id: null,
        });
      }
    }
  });

  router.delete('/claude/mcp', (_req: Request, res: Response) => {
    res.status(200).json({ ok: true, stateless: true });
  });

  // -------------------------------------------------------------------------
  // 2. Google Gemini (Flat OpenAPI 3.0 subset + functionCall)
  // -------------------------------------------------------------------------
  router.get('/gemini/tools', (_req: Request, res: Response) => {
    res.json(getGeminiTools());
  });

  router.post('/gemini/function-call', async (req: Request, res: Response) => {
    try {
      const apiKeyString = extractBearerOrApiKey(req);
      let activeKeyObj = null;
      if (apiKeyString) {
        activeKeyObj = await validateApiKey(apiKeyString);
        if (!activeKeyObj) {
          res.status(401).json({ error: 'Invalid or revoked API key' });
          return;
        }
      }

      const ip = resolveClientIp(req);
      const limitCheck = await checkRateLimit(ip, activeKeyObj);
      if (!limitCheck.allowed) {
        res.status(429).json({
          error: 'Rate limit exceeded',
          limit: limitCheck.limit,
          remaining: limitCheck.remaining,
          resetHours: limitCheck.resetHours,
        });
        return;
      }

      const fnResponse = await handleGeminiFunctionCall(req.body || {});
      await addUsageLog({
        userId: activeKeyObj ? activeKeyObj.userId : null,
        apiKey: activeKeyObj ? activeKeyObj.key : 'free',
        endpoint: 'integrations',
        textLength: JSON.stringify(req.body || {}).length,
        lossesDetected: 0,
        success: true,
        ipAddress: ip,
      });

      res.setHeader('X-RateLimit-Limit', limitCheck.limit);
      res.setHeader('X-RateLimit-Remaining', Math.max(0, limitCheck.remaining - 1));
      res.json(fnResponse);
    } catch (err) {
      if (err instanceof SymbiosisValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      logger.error({ err }, 'Error in /api/integrations/gemini/function-call');
      res.status(500).json({ error: 'Failed to execute Gemini function call' });
    }
  });

  // -------------------------------------------------------------------------
  // 3. OpenAI / ChatGPT Tools
  // -------------------------------------------------------------------------
  router.get('/openai/tools', (_req: Request, res: Response) => {
    res.json({
      provider: 'openai',
      tools: getOpenAiTools(),
    });
  });

  // -------------------------------------------------------------------------
  // 4. Grok / xAI Tools
  // -------------------------------------------------------------------------
  router.get('/grok/tools', (_req: Request, res: Response) => {
    res.json({
      provider: 'xai',
      ...getGrokTools(),
    });
  });

  // -------------------------------------------------------------------------
  // 5. Yandex Alice (Yandex Dialogs v1.0 Webhook)
  // -------------------------------------------------------------------------
  router.post('/alice', async (req: Request, res: Response) => {
    try {
      const ip = resolveClientIp(req);
      const limitCheck = await checkRateLimit(ip, null);
      if (!limitCheck.allowed) {
        res.status(429).json({
          error: 'Rate limit exceeded',
          limit: limitCheck.limit,
          remaining: limitCheck.remaining,
          resetHours: limitCheck.resetHours,
        });
        return;
      }

      const aliceResponse = await handleAliceWebhook(req.body || {});
      const utterance = String(req.body?.request?.original_utterance || req.body?.request?.command || '');

      await addUsageLog({
        userId: null,
        apiKey: 'free',
        endpoint: 'alice',
        textLength: utterance.length,
        lossesDetected: 0,
        success: true,
        ipAddress: ip,
      });

      res.setHeader('X-RateLimit-Limit', limitCheck.limit);
      res.setHeader('X-RateLimit-Remaining', Math.max(0, limitCheck.remaining - 1));
      res.json(aliceResponse);
    } catch (err) {
      logger.error({ err }, 'Error in /api/integrations/alice');
      res.status(500).json({ error: 'Failed to process Alice skill webhook' });
    }
  });

  // -------------------------------------------------------------------------
  // 6. DeepSeek External Client Middleware (Pre/Post Guard)
  // -------------------------------------------------------------------------
  router.post('/deepseek/middleware', async (req: Request, res: Response) => {
    try {
      const apiKeyString = extractBearerOrApiKey(req);
      let activeKeyObj = null;
      if (apiKeyString) {
        activeKeyObj = await validateApiKey(apiKeyString);
        if (!activeKeyObj) {
          res.status(401).json({ error: 'Invalid or revoked API key' });
          return;
        }
      }

      const ip = resolveClientIp(req);
      const limitCheck = await checkRateLimit(ip, activeKeyObj);
      if (!limitCheck.allowed) {
        res.status(429).json({
          error: 'Rate limit exceeded',
          limit: limitCheck.limit,
          remaining: limitCheck.remaining,
          resetHours: limitCheck.resetHours,
        });
        return;
      }

      const result = await handleDeepSeekMiddleware(req.body || {});
      const textLen = String(
        req.body?.prompt || req.body?.output_text || req.body?.target_text || req.body?.source_text || ''
      ).length;

      await addUsageLog({
        userId: activeKeyObj ? activeKeyObj.userId : null,
        apiKey: activeKeyObj ? activeKeyObj.key : 'free',
        endpoint: 'deepseek',
        textLength: textLen,
        lossesDetected: Array.isArray((result as any).issues) ? (result as any).issues.length : 0,
        tokensSaved: (result as any).token_stats?.saved_gpt_tokens ?? 0,
        success: true,
        ipAddress: ip,
      });

      res.setHeader('X-LIT-Mode', result.mode);
      res.setHeader('X-RateLimit-Limit', limitCheck.limit);
      res.setHeader('X-RateLimit-Remaining', Math.max(0, limitCheck.remaining - 1));
      res.json(result);
    } catch (err) {
      if (err instanceof SymbiosisValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      logger.error({ err }, 'Error in /api/integrations/deepseek/middleware');
      res.status(500).json({ error: 'Failed to process DeepSeek client middleware' });
    }
  });

  return router;
}
