// Load environment variables FIRST, before any module that reads process.env
// at import time (auth.ts reads SESSION_SECRET, db.ts reads DATABASE_URL).
import 'dotenv/config';
import express from 'express';
import path from 'path';
import fs from 'fs';
import cors from 'cors';
import crypto from 'crypto';
import { pathToFileURL, fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import logger from './src/lib/logger';

import swaggerUi from 'swagger-ui-express';
import YAML from 'yamljs';
import helmet from 'helmet';

// Import local business logic
import { getAppConfig } from './src/lib/config';
import {
  generateApiKey,
  revokeApiKey,
  validateApiKey,
  addUsageLog,
  createUser,
  getUserByEmail,
  getUserKeys,
  getUserStatsSummary,
  closeDb
} from './src/lib/db';
import {
  hashPassword,
  verifyPassword,
  generateToken,
  requireAuth,
  optionalAuth,
  AuthenticatedRequest
} from './src/lib/auth';
import { analyzeText, compareTranslation } from './src/lib/analyze';
import { auditAndFixI18nTree } from './src/lib/i18nBatch';
import { enhancePrompt, optimizePrompt } from './src/lib/enhance';
import { hasUpstreamConfig, processChatCompletion } from './src/lib/chatProxy';
import { getGeminiModel } from './src/lib/geminiClient';
import { getCulturalPatterns, getSupportedPatternLanguages } from './src/lib/patterns';
import { getRouterHealthSummary, hasLiveLlmProvider } from './src/lib/providerRouter';
import { checkAuthRateLimit, checkRateLimit } from './src/lib/rateLimit';
import { getBenchmarkSummary, generateMarketingDraft, generateSvgBadge } from './src/lib/growth';
import {
  buildOpenApiJsonDocument,
  getOpenAiModelsList,
  loadOpenApiYamlText
} from './src/lib/symbiosis';
import {
  createIntegrationsRouter,
  extractBearerOrApiKey,
  resolveClientIp,
  resolveRequestOrigin
} from './src/routes/integrations';

function setProviderHeaders(
  res: express.Response,
  meta: { provider?: string; model?: string; provider_tier?: string }
): void {
  if (meta.provider) res.setHeader('X-LIT-Provider', meta.provider);
  if (meta.model) res.setHeader('X-LIT-Model', meta.model);
  if (meta.provider_tier) res.setHeader('X-LIT-Provider-Tier', meta.provider_tier);
}

export async function createApp() {
  const app = express();
  const config = getAppConfig();

  // Security headers (CSP, XSS, clickjacking protection)
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https:'],
        imgSrc: ["'self'", 'data:', 'https:'],
        fontSrc: ["'self'", 'data:', 'https:'],
        connectSrc: ["'self'", 'https:', 'ws:', 'wss:'],
      },
    },
  }));

  // Middleware to parse json bodies
  app.use(express.json({ limit: config.jsonBodyLimit }));

  // Clean 400/413 JSON response on malformed or oversized JSON request bodies (prevent HTML stack traces)
  app.use((err: any, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err instanceof SyntaxError && (err as any).status === 400 && 'body' in err) {
      res.status(400).json({ error: 'Invalid JSON payload' });
      return;
    }
    if (err?.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Invalid JSON payload' });
      return;
    }
    if (err?.type === 'entity.too.large') {
      res.status(413).json({ error: 'Request payload too large' });
      return;
    }
    next(err);
  });

  // CORS: '*' by default (public API), or a comma-separated allowlist via CORS_ORIGIN
  app.use(cors({
    origin: config.corsOrigin === '*' ? true : config.corsOrigin.split(',').map(s => s.trim()),
  }));

  // Trust proxies when running behind Cloud Run / nginx (TRUST_PROXY=true or hop count).
  const trustProxy = process.env.TRUST_PROXY;
  if (trustProxy) {
    app.set(
      'trust proxy',
      trustProxy === 'true' ? true : trustProxy === 'false' ? false : Number(trustProxy) || 1
    );
  }

  // Swagger UI for API docs
  let swaggerDocument: any = null;
  try {
    const candidatePaths = [
      path.join(process.cwd(), 'src/openapi.yaml'),
      path.join(process.cwd(), 'openapi.yaml'),
    ];
    if (typeof import.meta !== 'undefined' && import.meta.url) {
      const dir = path.dirname(fileURLToPath(import.meta.url));
      candidatePaths.push(path.join(dir, 'src/openapi.yaml'));
      candidatePaths.push(path.join(dir, '../src/openapi.yaml'));
      candidatePaths.push(path.join(dir, 'openapi.yaml'));
    }
    const resolvedPath = candidatePaths.find(p => fs.existsSync(p));
    if (resolvedPath) {
      swaggerDocument = YAML.load(resolvedPath);
    }
  } catch (err) {
    logger.warn({ err }, '[docs] Failed to load OpenAPI schema.');
  }
  if (swaggerDocument) {
    app.use('/docs', swaggerUi.serve, swaggerUi.setup(swaggerDocument));
  }

  // OpenAPI JSON (3.1.0 for ChatGPT Custom GPT Actions) & YAML
  app.get('/openapi.json', (req, res) => {
    try {
      res.json(buildOpenApiJsonDocument(resolveRequestOrigin(req)));
    } catch (err) {
      logger.error({ err }, 'Failed to generate /openapi.json');
      res.status(500).json({ error: 'Failed to generate OpenAPI JSON specification' });
    }
  });

  app.get('/openapi.yaml', (_req, res) => {
    try {
      const yamlText = loadOpenApiYamlText();
      res.setHeader('Content-Type', 'application/yaml; charset=utf-8');
      res.send(yamlText);
    } catch (err) {
      logger.error({ err }, 'Failed to load /openapi.yaml');
      res.status(500).json({ error: 'Failed to load OpenAPI YAML specification' });
    }
  });

  // ==========================================
  // HEALTH CHECK & PATTERNS
  // ==========================================

  app.get('/api/health', (_req, res) => {
    const routerSummary = getRouterHealthSummary();
    res.json({
      status: 'ok',
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
      llm_mode: hasLiveLlmProvider() ? 'live' : 'mock',
      gemini_model: getGeminiModel(),
      upstream_configured: hasUpstreamConfig(),
      router: routerSummary,
    });
  });

  // Open cultural patterns catalog (filterable by ?lang=ja&category=polite-refusal)
  app.get('/api/patterns', (req, res) => {
    const language = typeof req.query.lang === 'string' ? req.query.lang : undefined;
    const category = typeof req.query.category === 'string' ? req.query.category : undefined;
    const patterns = getCulturalPatterns({ language, category });
    res.json({
      total: patterns.length,
      languages: getSupportedPatternLanguages(),
      patterns,
    });
  });

  // ==========================================
  // AUTHENTICATION ENDPOINTS
  // ==========================================

  // Register a new developer user
  app.post('/api/auth/register', async (req, res) => {
    try {
      const ip = resolveClientIp(req);
      const authLimit = checkAuthRateLimit(ip);
      if (!authLimit.allowed) {
        if (authLimit.retryAfterSeconds) {
          res.setHeader('Retry-After', String(authLimit.retryAfterSeconds));
        }
        res.status(429).json({
          error: 'Too many authentication attempts. Please try again later.',
          retryAfterSeconds: authLimit.retryAfterSeconds,
        });
        return;
      }

      const { email, password } = req.body;
      if (!email || !password || typeof email !== 'string' || typeof password !== 'string') {
        res.status(400).json({ error: 'Email and password are required' });
        return;
      }
      const trimmedEmail = email.trim().toLowerCase();
      if (trimmedEmail.length > 255 || !trimmedEmail.includes('@')) {
        res.status(400).json({ error: 'Valid email under 255 characters is required' });
        return;
      }
      if (password.length < 6 || password.length > 128) {
        res.status(400).json({ error: 'Password must be between 6 and 128 characters' });
        return;
      }
      const existing = await getUserByEmail(trimmedEmail);
      if (existing) {
        res.status(409).json({ error: 'A user with this email already exists' });
        return;
      }
      const passwordHash = await hashPassword(password);
      const newUser = await createUser(trimmedEmail, passwordHash);
      res.status(201).json({
        success: true,
        user: { id: newUser.id, email: newUser.email }
      });
    } catch (error: any) {
      logger.error({ err: error }, 'Error registering user');
      res.status(500).json({ error: 'Failed to register user' });
    }
  });

  // Login developer user
  app.post('/api/auth/login', async (req, res) => {
    try {
      const ip = resolveClientIp(req);
      const authLimit = checkAuthRateLimit(ip);
      if (!authLimit.allowed) {
        if (authLimit.retryAfterSeconds) {
          res.setHeader('Retry-After', String(authLimit.retryAfterSeconds));
        }
        res.status(429).json({
          error: 'Too many authentication attempts. Please try again later.',
          retryAfterSeconds: authLimit.retryAfterSeconds,
        });
        return;
      }

      const { email, password } = req.body;
      if (!email || !password || typeof email !== 'string' || typeof password !== 'string') {
        res.status(400).json({ error: 'Email and password are required' });
        return;
      }
      const trimmedEmail = email.trim().toLowerCase();
      if (trimmedEmail.length > 255 || password.length > 128) {
        res.status(401).json({ error: 'Invalid email or password' });
        return;
      }
      let user = await getUserByEmail(trimmedEmail);
      if (!user) {
        await hashPassword(password);
        res.status(401).json({ error: 'Invalid email or password' });
        return;
      }
      const isMatch = await verifyPassword(password, user.passwordHash);
      if (!isMatch) {
        res.status(401).json({ error: 'Invalid email or password' });
        return;
      }
      const token = generateToken(user.id, user.email);
      res.json({
        success: true,
        token,
        user: { id: user.id, email: user.email }
      });
    } catch (error) {
      logger.error({ err: error }, 'Error logging in');
      res.status(500).json({ error: 'Failed to login' });
    }
  });

  // OAuth fast login / simulation for GitHub, Google, Yandex, Telegram
  app.post('/api/auth/oauth', async (req, res) => {
    try {
      const currentConfig = getAppConfig();
      if (process.env.NODE_ENV === 'production' && !currentConfig.auth.allowDemoOAuth) {
        res.status(403).json({ error: 'Demo OAuth simulation is disabled in production.' });
        return;
      }

      const { provider, email: customEmail } = req.body;
      const validProviders = ['github', 'google', 'yandex', 'telegram'];
      if (!provider || !validProviders.includes(provider)) {
        res.status(400).json({ error: `Invalid provider. Supported: ${validProviders.join(', ')}` });
        return;
      }

      const defaultEmails: Record<string, string> = {
        github: 'developer@github.com',
        google: 'developer@gmail.com',
        yandex: 'developer@yandex.ru',
        telegram: 'telegram_user@t.me'
      };

      const email = customEmail || defaultEmails[provider];
      let user = await getUserByEmail(email);
      if (!user) {
        const dummyHash = await hashPassword(crypto.randomBytes(16).toString('hex'));
        user = await createUser(email, dummyHash);
      }

      const token = generateToken(user.id, user.email);
      res.json({
        success: true,
        token,
        user: { id: user.id, email: user.email },
        provider
      });
    } catch (error) {
      logger.error({ err: error }, 'Error in OAuth login');
      res.status(500).json({ error: 'Failed to process OAuth login' });
    }
  });

  // Get current user profile
  app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ user: req.user });
  });

  // ==========================================
  // MULTISYMBIOSIS INTEGRATIONS & /v1/models
  // ==========================================

  app.use('/api/integrations', createIntegrationsRouter());

  app.get('/v1/models', (_req, res) => {
    res.json(getOpenAiModelsList());
  });

  // ==========================================
  // API ENDPOINTS
  // ==========================================

  // 1. POST /api/analyze - Analyze text for cultural losses
  app.post('/api/analyze', optionalAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const currentConfig = getAppConfig();
      const { text, target_language } = req.body;
      const targetLang = target_language || currentConfig.defaultTargetLanguage;

      if (!text || typeof text !== 'string') {
        res.status(400).json({ error: 'Text field is required and must be a string' });
        return;
      }
      if (text.length > currentConfig.maxTextChars) {
        res.status(400).json({ error: `Text exceeds maximum length of ${currentConfig.maxTextChars} characters` });
        return;
      }

      // Check for API key in header or body
      const apiKeyString = extractBearerOrApiKey(req);

      let activeKeyObj = null;
      if (apiKeyString) {
        activeKeyObj = await validateApiKey(apiKeyString);
        if (!activeKeyObj) {
          res.status(401).json({ error: 'Invalid or revoked API key' });
          return;
        }
      }

      // Check Rate Limit
      const ip = resolveClientIp(req);
      const limitCheck = await checkRateLimit(ip, activeKeyObj);

      if (!limitCheck.allowed) {
        res.status(429).json({
          error: 'Rate limit exceeded',
          limit: limitCheck.limit,
          remaining: limitCheck.remaining,
          resetHours: limitCheck.resetHours,
          message: activeKeyObj
            ? `Your API key has hit its limit of ${limitCheck.limit} requests per 24 hours.`
            : `Your anonymous IP has hit its daily demo limit of ${limitCheck.limit} requests. Please register for a free API key on the Developer Dashboard to continue.`
        });
        return;
      }

      // Call multi-provider translation router
      const result = await analyzeText(text, targetLang);

      // Save to usage log
      await addUsageLog({
        userId: activeKeyObj ? activeKeyObj.userId : (req.user ? req.user.id : null),
        apiKey: activeKeyObj ? activeKeyObj.key : 'free',
        endpoint: 'analyze',
        textLength: text.length,
        lossesDetected: result.items.length,
        success: true,
        ipAddress: ip
      });

      // Append rate limit, mode & provider headers
      res.setHeader('X-LIT-Mode', result.mode);
      setProviderHeaders(res, result);
      res.setHeader('X-RateLimit-Limit', limitCheck.limit);
      res.setHeader('X-RateLimit-Remaining', Math.max(0, limitCheck.remaining - 1));

      res.json(result);
    } catch (error) {
      logger.error({ err: error }, 'Error in /api/analyze');
      res.status(500).json({ error: 'Internal server error analyzing text' });
    }
  });

  // 2. POST /api/compare - Cultural QA: compare a translation against the source
  app.post('/api/compare', optionalAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const currentConfig = getAppConfig();
      const { source_text, target_text, target_language } = req.body;
      const targetLang = target_language || currentConfig.defaultTargetLanguage;

      if (!source_text || typeof source_text !== 'string' || !target_text || typeof target_text !== 'string') {
        res.status(400).json({
          error: 'source_text and target_text are required and must be strings'
        });
        return;
      }
      if (source_text.length > currentConfig.maxTextChars || target_text.length > currentConfig.maxTextChars) {
        res.status(400).json({
          error: `source_text and target_text must each be at most ${currentConfig.maxTextChars} characters`
        });
        return;
      }

      // Check for API key in header or body
      const apiKeyString = extractBearerOrApiKey(req);

      let activeKeyObj = null;
      if (apiKeyString) {
        activeKeyObj = await validateApiKey(apiKeyString);
        if (!activeKeyObj) {
          res.status(401).json({ error: 'Invalid or revoked API key' });
          return;
        }
      }

      // Check Rate Limit
      const ip = resolveClientIp(req);
      const limitCheck = await checkRateLimit(ip, activeKeyObj);

      if (!limitCheck.allowed) {
        res.status(429).json({
          error: 'Rate limit exceeded',
          limit: limitCheck.limit,
          remaining: limitCheck.remaining,
          resetHours: limitCheck.resetHours,
          message: activeKeyObj
            ? `Your API key has hit its limit of ${limitCheck.limit} requests per 24 hours.`
            : `Your anonymous IP has hit its daily demo limit of ${limitCheck.limit} requests. Please register for a free API key on the Developer Dashboard to continue.`
        });
        return;
      }

      const result = await compareTranslation(source_text, target_text, targetLang);

      // Save to usage log
      await addUsageLog({
        userId: activeKeyObj ? activeKeyObj.userId : (req.user ? req.user.id : null),
        apiKey: activeKeyObj ? activeKeyObj.key : 'free',
        endpoint: 'compare',
        textLength: source_text.length + target_text.length,
        lossesDetected: result.issues.length,
        success: true,
        ipAddress: ip
      });

      // Append rate limit, mode & provider headers
      res.setHeader('X-LIT-Mode', result.mode);
      setProviderHeaders(res, result);
      res.setHeader('X-RateLimit-Limit', limitCheck.limit);
      res.setHeader('X-RateLimit-Remaining', Math.max(0, limitCheck.remaining - 1));

      res.json(result);
    } catch (error) {
      logger.error({ err: error }, 'Error in /api/compare');
      res.status(500).json({ error: 'Internal server error comparing translation' });
    }
  });

  // 2b. POST /api/i18n/batch - Tree-preserving batch Cultural QA + placeholder guard + optional auto-fix
  app.post('/api/i18n/batch', optionalAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const currentConfig = getAppConfig();
      const { source, target, target_language, auto_fix, limit } = req.body || {};

      if (!source || typeof source !== 'object' || !target || typeof target !== 'object') {
        res.status(400).json({
          error: 'source and target must be JSON objects or arrays representing i18n trees',
        });
        return;
      }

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
          message: activeKeyObj
            ? `Your API key has hit its limit of ${limitCheck.limit} requests per 24 hours.`
            : `Your anonymous IP has hit its daily demo limit of ${limitCheck.limit} requests.`,
        });
        return;
      }

      const parsedLimit =
        typeof limit === 'number' && Number.isFinite(limit) ? Math.max(1, Math.min(limit, 500)) : 100;

      const result = await auditAndFixI18nTree({
        source,
        target,
        targetLanguage: typeof target_language === 'string' ? target_language : currentConfig.defaultTargetLanguage,
        autoFix: Boolean(auto_fix),
        limit: parsedLimit,
      });

      await addUsageLog({
        userId: activeKeyObj ? activeKeyObj.userId : (req.user ? req.user.id : null),
        apiKey: activeKeyObj ? activeKeyObj.key : 'free',
        endpoint: 'i18n-batch',
        textLength: JSON.stringify(source).length + JSON.stringify(target).length,
        lossesDetected: result.summary.flagged_keys,
        success: true,
        ipAddress: ip,
      });

      res.setHeader('X-LIT-Mode', result.mode);
      res.setHeader('X-LIT-Batch-Checked', String(result.summary.checked_keys));
      res.setHeader('X-LIT-Batch-Flagged', String(result.summary.flagged_keys));
      res.setHeader('X-LIT-Batch-Fixed', String(result.summary.fixed_keys));
      res.setHeader('X-RateLimit-Limit', limitCheck.limit);
      res.setHeader('X-RateLimit-Remaining', Math.max(0, limitCheck.remaining - 1));

      res.json(result);
    } catch (error) {
      logger.error({ err: error }, 'Error in /api/i18n/batch');
      res.status(500).json({ error: 'Internal server error processing i18n batch' });
    }
  });

  // 3. POST /api/enhance - Main Product: Enrich developer prompt with cultural context block
  app.post('/api/enhance', optionalAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const currentConfig = getAppConfig();
      const { prompt, text } = req.body;

      if (!prompt || typeof prompt !== 'string') {
        res.status(400).json({ error: 'Prompt field is required and must be a string' });
        return;
      }

      if (!text || typeof text !== 'string') {
        res.status(400).json({ error: 'Text field is required and must be a string' });
        return;
      }

      if (prompt.length > currentConfig.maxTextChars || text.length > currentConfig.maxTextChars) {
        res.status(400).json({
          error: `prompt and text must each be at most ${currentConfig.maxTextChars} characters`
        });
        return;
      }

      // API Key is strictly MANDATORY for /api/enhance
      const apiKeyString = extractBearerOrApiKey(req);

      if (!apiKeyString) {
        res.status(403).json({
          error: 'Forbidden',
          message: 'API key is required for prompt enhancement. Please obtain a key from the Developer Dashboard.'
        });
        return;
      }

      const activeKeyObj = await validateApiKey(apiKeyString);
      if (!activeKeyObj) {
        res.status(401).json({ error: 'Invalid or revoked API key' });
        return;
      }

      // Check Rate Limit
      const ip = resolveClientIp(req);
      const limitCheck = await checkRateLimit(ip, activeKeyObj);

      if (!limitCheck.allowed) {
        res.status(429).json({
          error: 'Rate limit exceeded',
          limit: limitCheck.limit,
          remaining: limitCheck.remaining,
          resetHours: limitCheck.resetHours,
          message: `Your API key has hit its limit of ${limitCheck.limit} requests per 24 hours.`
        });
        return;
      }

      const result = await enhancePrompt(prompt, text);

      // Save to usage log
      await addUsageLog({
        userId: activeKeyObj.userId,
        apiKey: activeKeyObj.key,
        endpoint: 'enhance',
        textLength: text.length,
        lossesDetected: result.losses_detected,
        success: true,
        ipAddress: ip
      });

      // Append rate limit, mode & provider headers
      res.setHeader('X-LIT-Mode', result.mode);
      setProviderHeaders(res, result);
      res.setHeader('X-RateLimit-Limit', limitCheck.limit);
      res.setHeader('X-RateLimit-Remaining', Math.max(0, limitCheck.remaining - 1));

      res.json(result);
    } catch (error) {
      logger.error({ err: error }, 'Error in /api/enhance');
      res.status(500).json({ error: 'Internal server error enhancing prompt' });
    }
  });

  // 3b. POST /api/optimize-prompt - Translate Russian prompt to high-density English, preserve cultural nuance & save tokens
  app.post('/api/optimize-prompt', optionalAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const currentConfig = getAppConfig();
      const { prompt, targetLanguage, target_language } = req.body;
      const targetLang = targetLanguage || target_language || currentConfig.defaultProxyReplyLanguage;

      if (!prompt || typeof prompt !== 'string') {
        res.status(400).json({ error: 'Prompt field is required and must be a string' });
        return;
      }
      if (prompt.length > currentConfig.maxTextChars) {
        res.status(400).json({
          error: `Prompt exceeds maximum length of ${currentConfig.maxTextChars} characters`
        });
        return;
      }

      // Check for API key in header or body
      const apiKeyString = extractBearerOrApiKey(req);
      let activeKeyObj = null;
      if (apiKeyString) {
        activeKeyObj = await validateApiKey(apiKeyString);
        if (!activeKeyObj) {
          res.status(401).json({ error: 'Invalid or revoked API key' });
          return;
        }
      }

      // Check Rate Limit
      const ip = resolveClientIp(req);
      const limitCheck = await checkRateLimit(ip, activeKeyObj);

      if (!limitCheck.allowed) {
        res.status(429).json({
          error: 'Rate limit exceeded',
          limit: limitCheck.limit,
          remaining: limitCheck.remaining,
          resetHours: limitCheck.resetHours,
          message: activeKeyObj
            ? `Your API key has hit its limit of ${limitCheck.limit} requests per 24 hours.`
            : `Your anonymous IP has hit its daily demo limit of ${limitCheck.limit} requests.`
        });
        return;
      }

      const result = await optimizePrompt(prompt, targetLang);

      // Save usage log for both authenticated keys and anonymous IP callers
      await addUsageLog({
        userId: activeKeyObj ? activeKeyObj.userId : (req.user ? req.user.id : null),
        apiKey: activeKeyObj ? activeKeyObj.key : 'free',
        endpoint: 'optimize-prompt',
        textLength: prompt.length,
        lossesDetected: result.cultural_nuances_preserved.length,
        tokensSaved: result.token_stats.saved_gpt_tokens,
        success: true,
        ipAddress: ip
      });

      res.setHeader('X-LIT-Mode', result.mode);
      setProviderHeaders(res, result);
      res.setHeader('X-LIT-Cache-Hit', String(result.cache_hit));
      res.setHeader('X-RateLimit-Limit', limitCheck.limit);
      res.setHeader('X-RateLimit-Remaining', Math.max(0, limitCheck.remaining - 1));
      res.json(result);
    } catch (error) {
      logger.error({ err: error }, 'Error in /api/optimize-prompt');
      res.status(500).json({ error: 'Internal server error optimizing prompt' });
    }
  });

  // 3c. POST /v1/chat/completions - OpenAI Drop-in Proxy with Semantic & Token Optimization
  app.post('/v1/chat/completions', optionalAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const currentConfig = getAppConfig();
      const { messages, stream } = req.body;
      if (!messages || !Array.isArray(messages) || messages.length === 0) {
        res.status(400).json({
          error: {
            message: 'Invalid request: "messages" array is required and must not be empty',
            type: 'invalid_request_error',
            param: 'messages',
            code: 'missing_required_parameter'
          }
        });
        return;
      }

      let totalContentLen = 0;
      for (const msg of messages) {
        if (typeof msg?.content === 'string') {
          totalContentLen += msg.content.length;
        }
      }
      if (totalContentLen > currentConfig.maxTextChars) {
        res.status(400).json({
          error: {
            message: `Total message text exceeds maximum length of ${currentConfig.maxTextChars} characters`,
            type: 'invalid_request_error',
            param: 'messages',
            code: 'context_length_exceeded'
          }
        });
        return;
      }

      // Check for API key in header or body
      const apiKeyString = extractBearerOrApiKey(req);
      let activeKeyObj = null;
      if (apiKeyString) {
        activeKeyObj = await validateApiKey(apiKeyString);
        if (!activeKeyObj) {
          res.status(401).json({
            error: {
              message: 'Invalid or revoked API key',
              type: 'invalid_request_error',
              code: 'invalid_api_key'
            }
          });
          return;
        }
      }

      // Check Rate Limit
      const ip = resolveClientIp(req);
      const limitCheck = await checkRateLimit(ip, activeKeyObj);

      if (!limitCheck.allowed) {
        res.status(429).json({
          error: {
            message: activeKeyObj
              ? `Your API key has hit its limit of ${limitCheck.limit} requests per 24 hours.`
              : `Your anonymous IP has hit its daily limit of ${limitCheck.limit} requests.`,
            type: 'insufficient_quota',
            code: 'rate_limit_exceeded'
          }
        });
        return;
      }

      const { completion, optimized, mode, bypassed, bypassReason, upstreamStream } = await processChatCompletion(req.body);

      // Save usage log for both authenticated keys and anonymous IP callers
      await addUsageLog({
        userId: activeKeyObj ? activeKeyObj.userId : (req.user ? req.user.id : null),
        apiKey: activeKeyObj ? activeKeyObj.key : 'free',
        endpoint: 'chat-completions',
        textLength: JSON.stringify(messages).length,
        lossesDetected: optimized?.cultural_nuances_preserved.length || 0,
        tokensSaved: optimized?.token_stats.saved_gpt_tokens || 0,
        success: true,
        ipAddress: ip
      });

      res.setHeader('X-LIT-Mode', mode);
      setProviderHeaders(res, {
        provider: completion.lit_bridge?.provider || optimized?.provider,
        model: completion.lit_bridge?.model || optimized?.model,
        provider_tier: completion.lit_bridge?.provider_tier || optimized?.provider_tier,
      });
      res.setHeader('X-LIT-Bypassed', String(bypassed));
      if (bypassReason) {
        res.setHeader('X-LIT-Bypass-Reason', bypassReason);
      }
      if (optimized) {
        res.setHeader('X-LIT-Tokens-Saved', String(optimized.token_stats.saved_gpt_tokens));
        res.setHeader('X-LIT-Tokens-Saved-Percent', `${optimized.token_stats.saved_gpt_percent}%`);
        res.setHeader('X-LIT-Optimized', 'true');
        res.setHeader('X-LIT-Cache-Hit', String(optimized.cache_hit));
      } else {
        res.setHeader('X-LIT-Optimized', 'false');
      }

      res.setHeader('X-RateLimit-Limit', limitCheck.limit);
      res.setHeader('X-RateLimit-Remaining', Math.max(0, limitCheck.remaining - 1));

      // Handle streaming requests
      if (stream) {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');

        // Pipe real SSE stream from OpenAI-compatible upstream directly with abort on client disconnect
        if (upstreamStream && upstreamStream.body) {
          const reader = upstreamStream.body.getReader();
          let clientClosed = false;
          const onClose = () => {
            clientClosed = true;
            reader.cancel().catch(() => {});
          };
          req.on('close', onClose);
          try {
            while (!clientClosed && !res.writableEnded) {
              const { done, value } = await reader.read();
              if (done || clientClosed || res.writableEnded) break;
              res.write(Buffer.from(value));
            }
          } finally {
            req.off('close', onClose);
            reader.releaseLock();
            if (!res.writableEnded) {
              res.end();
            }
          }
          return;
        }

        const content = completion.choices[0]?.message?.content || '';
        const id = completion.id;
        const created = completion.created;
        const model = completion.model;

        // Chunk 1: Role delta
        res.write(`data: ${JSON.stringify({
          id, object: 'chat.completion.chunk', created, model,
          choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }]
        })}\n\n`);

        // Chunk 2: Full content delta
        res.write(`data: ${JSON.stringify({
          id, object: 'chat.completion.chunk', created, model,
          choices: [{ index: 0, delta: { content }, finish_reason: null }]
        })}\n\n`);

        // Chunk 3: Finish delta
        res.write(`data: ${JSON.stringify({
          id, object: 'chat.completion.chunk', created, model,
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }]
        })}\n\n`);

        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      res.json(completion);
    } catch (error: any) {
      logger.error({ err: error }, 'Error in /v1/chat/completions');
      res.status(500).json({
        error: {
          message: 'Internal server error in chat completions proxy',
          type: 'api_error',
          code: 'internal_error'
        }
      });
    }
  });

  // 4. GET /api/keys - List keys owned by the authenticated developer
  app.get('/api/keys', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const keys = await getUserKeys(req.user!.id);
      res.json(keys);
    } catch (error) {
      res.status(500).json({ error: 'Failed to retrieve keys' });
    }
  });

  // 5. POST /api/keys - Generate a new key for the authenticated developer
  app.post('/api/keys', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const currentConfig = getAppConfig();
      const { name, tier } = req.body;
      const safeName = typeof name === 'string' && name.trim().length > 0
        ? name.trim().slice(0, 100)
        : 'Default Key';
      const keyTier = tier === 'paid' ? 'paid' : 'free';
      if (keyTier === 'paid' && !currentConfig.auth.allowSelfServePaidKeys) {
        res.status(403).json({
          error: 'Self-serve paid API key creation is disabled in production.'
        });
        return;
      }
      const newKey = await generateApiKey(safeName, keyTier, req.user!.id);
      res.status(201).json(newKey);
    } catch (error) {
      logger.error({ err: error }, 'Error generating API key');
      res.status(500).json({ error: 'Failed to generate key' });
    }
  });

  // 6. POST /api/keys/revoke - Revoke a key owned by the authenticated developer
  app.post('/api/keys/revoke', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { key } = req.body;
      if (!key || typeof key !== 'string' || key.length > 100) {
        res.status(400).json({ error: 'Key parameter is required and must be a valid string' });
        return;
      }
      const success = await revokeApiKey(key.trim(), req.user!.id);
      if (success) {
        res.json({ success: true, message: 'API key successfully revoked' });
      } else {
        res.status(404).json({ error: 'API key not found or not owned by you' });
      }
    } catch (error) {
      res.status(500).json({ error: 'Failed to revoke key' });
    }
  });

  // 7. GET /api/dashboard/stats - Fetch stats for the authenticated developer's dashboard analytics
  app.get('/api/dashboard/stats', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.user!.id;
      const [keys, summary] = await Promise.all([
        getUserKeys(userId),
        getUserStatsSummary(userId),
      ]);

      res.json({
        totalRequests: summary.totalRequests,
        successRate: summary.successRate,
        lossesAvg: summary.lossesAvg,
        tokensSaved: summary.tokensSaved,
        endpointsUsage: summary.endpointsUsage,
        apiKeys: keys,
        recentLogs: summary.recentLogs,
      });
    } catch (error) {
      logger.error({ err: error }, 'Error fetching stats');
      res.status(500).json({ error: 'Failed to fetch dashboard stats' });
    }
  });

  // ==========================================
  // GROWTH & AUTONOMOUS MARKETING ENDPOINTS
  // ==========================================

  // 1. GET /api/growth/benchmark - Public dataset and LLM ranking
  app.get('/api/growth/benchmark', (_req, res) => {
    try {
      const summary = getBenchmarkSummary();
      res.json(summary);
    } catch (error) {
      logger.error({ err: error }, 'Error generating benchmark summary');
      res.status(500).json({ error: 'Failed to generate benchmark data' });
    }
  });

  // 2. GET /api/growth/draft - Autonomous marketing draft generator
  app.get('/api/growth/draft', (req, res) => {
    try {
      const platform = (req.query.platform || 'habr') as 'habr' | 'vc' | 'dzen' | 'telegram' | 'yandex_direct';
      const validPlatforms = ['habr', 'vc', 'dzen', 'telegram', 'yandex_direct'];
      if (!validPlatforms.includes(platform)) {
        res.status(400).json({ error: `Invalid platform. Supported: ${validPlatforms.join(', ')}` });
        return;
      }
      const draft = generateMarketingDraft(platform);
      res.json(draft);
    } catch (error) {
      logger.error({ err: error }, 'Error generating marketing draft');
      res.status(500).json({ error: 'Failed to generate marketing draft' });
    }
  });

  // 3. GET /api/growth/badge - Dynamic SVG badge for GitHub and docs
  app.get('/api/growth/badge', (req, res) => {
    const status = (req.query.status as string) || 'Passed';
    const score = (req.query.score as string) || '92/100';
    const svg = generateSvgBadge(status, score);
    res.setHeader('Content-Type', 'image/svg+xml');
    res.send(svg);
  });

  // ==========================================
  // JSON 404 FOR UNKNOWN /api/* AND /v1/* BEFORE SPA FALLBACK
  // ==========================================

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  app.use('/v1', (_req, res) => {
    res.status(404).json({
      error: {
        message: 'Unknown v1 endpoint',
        type: 'invalid_request_error',
        code: 'not_found',
      }
    });
  });

  // ==========================================
  // VITE / STATIC SERVING
  // ==========================================

  const publicPath = path.join(process.cwd(), 'public');
  app.use(express.static(publicPath));

  if (process.env.NODE_ENV !== 'production' && process.env.NODE_ENV !== 'test') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (process.env.NODE_ENV === 'production') {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  return app;
}

async function startServer() {
  const config = getAppConfig();
  const app = await createApp();
  const PORT = config.port;
  const server = app.listen(PORT, '0.0.0.0', () => {
    logger.info(`LostInTranslation API listening at http://0.0.0.0:${PORT}`);
  });

  const shutdown = async (signal: string) => {
    logger.info(`Received ${signal}. Shutting down gracefully...`);
    server.close(async () => {
      try {
        await closeDb();
        logger.info('Database connections closed. Exiting process.');
        process.exit(0);
      } catch (err) {
        logger.error({ err }, 'Error during database shutdown');
        process.exit(1);
      }
    });

    setTimeout(() => {
      logger.error('Forced shutdown due to timeout');
      process.exit(1);
    }, 10000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

const isMain =
  (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) ||
  (Boolean(process.argv[1]) && typeof import.meta !== 'undefined' && Boolean(import.meta.url) && import.meta.url === pathToFileURL(process.argv[1]).href);
if (isMain) {
  startServer();
}
