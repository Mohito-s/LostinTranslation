import { describe, it, expect } from 'vitest';
import {
  assertAllowedTranslationTarget,
  CHINESE_HOST_BLOCK_PATTERNS,
  CHINESE_MODEL_BLOCK_PATTERNS,
  isChineseModelOrProvider,
  ProviderPolicyError,
} from './modelPolicy';

describe('modelPolicy (Chinese-origin LLM exclusion)', () => {
  it('exports non-empty block pattern lists', () => {
    expect(CHINESE_MODEL_BLOCK_PATTERNS.length).toBeGreaterThanOrEqual(10);
    expect(CHINESE_HOST_BLOCK_PATTERNS.length).toBeGreaterThanOrEqual(10);
  });

  it.each([
    { model: 'deepseek-chat', label: 'DeepSeek direct' },
    { model: 'deepseekv3', label: 'DeepSeek unseparated V3' },
    { model: 'deepseekr1', label: 'DeepSeek unseparated R1' },
    { model: 'deepseek/deepseek-chat:free', label: 'DeepSeek via OpenRouter' },
    { model: 'deepseek-ai/DeepSeek-R1', label: 'DeepSeek via Hugging Face' },
    { model: 'qwen2.5:7b', label: 'Qwen2.5 on Ollama' },
    { model: 'qwenmax', label: 'QwenMax unseparated' },
    { model: 'qwencoder', label: 'QwenCoder unseparated' },
    { model: 'qwen/qwen-2.5-72b-instruct:free', label: 'Qwen via OpenRouter' },
    { model: 'QwQ-32B', label: 'QwQ reasoning model' },
    { model: '01-ai/yi-large', label: '01-AI Yi Large' },
    { model: 'yi-34b-chat', label: 'Yi 34B' },
    { model: 'glm-4-9b-chat', label: 'GLM-4' },
    { model: 'GLM-Z1-32B', label: 'GLM-Z1-32B' },
    { model: 'THUDM/GLM-Z1-9B', label: 'THUDM/GLM-Z1-9B' },
    { model: 'bigmodel-flash', label: 'bigmodel-flash' },
    { model: 'THUDM/chatglm3-6b', label: 'ChatGLM / THUDM' },
    { model: 'zhipu-glm-4', label: 'Zhipu' },
    { model: 'baichuan2-13b-chat', label: 'Baichuan2' },
    { model: 'moonshot-v1-8k', label: 'Moonshot' },
    { model: 'kimi-k2-instruct', label: 'Kimi' },
    { model: 'minimax/abab6.5s-chat', label: 'MiniMax abab' },
    { model: 'doubao-pro-32k', label: 'Doubao' },
    { model: 'bytedance/seed-oss', label: 'ByteDance' },
    { model: 'ernie-4.0-turbo-8k', label: 'ERNIE' },
    { model: 'baidu/qianfan-llama', label: 'Baidu Qianfan' },
    { model: 'hunyuan-turbo', label: 'Tencent Hunyuan' },
    { model: 'internlm2_5-7b-chat', label: 'InternLM' },
    { model: 'sensetime/sensenova-v5', label: 'SenseTime SenseNova' },
    { model: 'iflytek/sparkdesk-v3.5', label: 'iFlytek SparkDesk' },
    { model: 'stepfun/step-1-8k', label: 'StepFun' },
    { model: 'xiaomi/mimo-7b-rl', label: 'Xiaomi MiMo' },
  ])('blocks Chinese model: $label ($model)', ({ model }) => {
    const res = isChineseModelOrProvider({ providerId: 'openrouter', model });
    expect(res.blocked).toBe(true);
    expect(res.reason).toBeTruthy();

    expect(() =>
      assertAllowedTranslationTarget({ providerId: 'openrouter', model })
    ).toThrow(ProviderPolicyError);
  });

  it.each([
    'https://api.deepseek.com/v1',
    'https://dashscope.aliyuncs.com/compatible-mode/v1',
    'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    'https://open.bigmodel.cn/api/paas/v4',
    'https://api.moonshot.cn/v1',
    'https://api.moonshot.ai/v1',
    'https://api.minimax.chat/v1',
    'https://api.minimax.io/v1',
    'https://api.baichuan-ai.com/v1',
    'https://ark.cn-beijing.volces.com/api/v3',
    'https://qianfan.baidubce.com/v2',
    'https://hunyuan.tencentcloudapi.com',
    'https://api.stepfun.com/v1',
  ])('blocks Chinese API host: %s', baseUrl => {
    const res = isChineseModelOrProvider({
      providerId: 'custom',
      model: 'custom-model',
      baseUrl,
    });
    expect(res.blocked).toBe(true);

    try {
      assertAllowedTranslationTarget({
        providerId: 'custom',
        model: 'custom-model',
        baseUrl,
      });
      expect.unreachable('Expected ProviderPolicyError');
    } catch (err) {
      expect(err).toBeInstanceOf(ProviderPolicyError);
      expect((err as ProviderPolicyError).code).toBe('CHINESE_MODEL_BLOCKED');
    }
  });

  it('blocks Chinese provider IDs directly', () => {
    expect(isChineseModelOrProvider({ providerId: 'deepseek', model: 'default' }).blocked).toBe(true);
    expect(isChineseModelOrProvider({ providerId: 'zhipu', model: 'default' }).blocked).toBe(true);
    expect(isChineseModelOrProvider({ providerId: 'volcengine', model: 'default' }).blocked).toBe(true);
  });

  it.each([
    { providerId: 'gemini', model: 'gemini-2.5-flash' },
    { providerId: 'groq', model: 'llama-3.3-70b-versatile', baseUrl: 'https://api.groq.com/openai/v1' },
    { providerId: 'mistral', model: 'mistral-small-latest', baseUrl: 'https://api.mistral.ai/v1' },
    {
      providerId: 'openrouter',
      model: 'meta-llama/llama-3.3-70b-instruct:free',
      baseUrl: 'https://openrouter.ai/api/v1',
    },
    {
      providerId: 'huggingface',
      model: 'meta-llama/Llama-3.3-70B-Instruct',
      baseUrl: 'https://router.huggingface.co/v1',
    },
    {
      providerId: 'cloudflare',
      model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      baseUrl: 'https://api.cloudflare.com/client/v4/accounts/abc/ai/v1',
    },
    { providerId: 'ollama', model: 'tinyllama', baseUrl: 'http://localhost:11434/v1' },
    { providerId: 'cerebras', model: 'llama-3.3-70b', baseUrl: 'https://api.cerebras.ai/v1' },
    { providerId: 'cohere', model: 'command-r-08-2024', baseUrl: 'https://api.cohere.ai/compatibility/v1' },
    { providerId: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1' },
    { providerId: 'anthropic', model: 'claude-3-5-haiku-latest', baseUrl: 'https://api.anthropic.com/v1' },
    { providerId: 'xai', model: 'grok-3-mini', baseUrl: 'https://api.x.ai/v1' },
    { providerId: 'cohere', model: 'aya-expanse-32b', baseUrl: 'https://api.cohere.ai/compatibility/v1' },
  ])('allows non-Chinese provider $providerId ($model)', candidate => {
    const res = isChineseModelOrProvider(candidate);
    expect(res.blocked).toBe(false);
    expect(() => assertAllowedTranslationTarget(candidate)).not.toThrow();
  });
});
