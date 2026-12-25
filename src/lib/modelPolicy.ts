export const CHINESE_MODEL_BLOCK_PATTERNS: readonly RegExp[] = [
  /(?:^|[^a-z0-9])deepseek/i,
  /(?:^|[^a-z0-9])qwen/i,
  /(?:^|[^a-z0-9])qwq/i,
  /(?:^|[^a-z0-9])tongyi/i,
  /(?:^|[^a-z0-9])(01-ai|lingyiwanwu|yi-(?:large|medium|spark|vision|coder|lightning|\d+(?:\.\d+)?b?))(?:$|[^a-z])/i,
  /(?:^|[^a-z0-9])(chatglm|glm(?:$|[^a-z]|-?(?:z\d+|\d+))|zhipu|thudm|cogview|codegeex|bigmodel)/i,
  /(?:^|[^a-z0-9])baichuan/i,
  /(?:^|[^a-z0-9])(moonshot|kimi(?:$|[^a-z]))/i,
  /(?:^|[^a-z0-9])(minimax|abab\d+)/i,
  /(?:^|[^a-z0-9])(doubao|skylark|bytedance|volcengine)/i,
  /(?:^|[^a-z0-9])(ernie(?:$|[^a-z])|wenxin|baidu(?:$|[^a-z])|qianfan)/i,
  /(?:^|[^a-z0-9])(hunyuan|tencent)/i,
  /(?:^|[^a-z0-9])(internlm|sensenova|sensetime)/i,
  /(?:^|[^a-z0-9])(sparkdesk|iflytek|stepfun|step-\d+(?:$|[^a-z])|mimo(?:$|[^a-z])|xiaomi)/i,
];

export const CHINESE_HOST_BLOCK_PATTERNS: readonly RegExp[] = [
  /api\.deepseek\.com/i,
  /dashscope(?:-intl)?\.aliyuncs\.com/i,
  /(?:open\.)?bigmodel\.cn/i,
  /api\.moonshot\.(cn|ai)/i,
  /api\.minimax(?:i)?\.(chat|io|com)/i,
  /api\.baichuan-ai\.com/i,
  /(?:^|\.)volces\.com/i,
  /(?:^|\.)baidubce\.com/i,
  /(?:^|\.)tencentcloudapi\.com/i,
  /api\.stepfun\.com/i,
  /api\.lingyiwanwu\.com/i,
  /api\.xiaomimimo\.com/i,
  /spark-api(?:-open)?\.xf-yun\.com/i,
];

export class ProviderPolicyError extends Error {
  public readonly code = 'CHINESE_MODEL_BLOCKED';
  public readonly providerId?: string;
  public readonly model?: string;
  public readonly baseUrl?: string;

  constructor(
    message: string,
    details: { providerId?: string; model?: string; baseUrl?: string } = {}
  ) {
    super(message);
    this.name = 'ProviderPolicyError';
    this.providerId = details.providerId;
    this.model = details.model;
    this.baseUrl = details.baseUrl;
  }
}

export function isChineseModelOrProvider(input: {
  providerId?: string;
  model?: string;
  baseUrl?: string;
}): { blocked: boolean; reason?: string } {
  const providerId = (input.providerId || '').trim();
  const model = (input.model || '').trim();
  const baseUrl = (input.baseUrl || '').trim();

  if (baseUrl) {
    let hostToCheck = baseUrl;
    try {
      const parsed = new URL(baseUrl);
      hostToCheck = `${parsed.hostname}${parsed.pathname}`;
    } catch {
      // Keep raw baseUrl if not a full URL
    }

    for (const pattern of CHINESE_HOST_BLOCK_PATTERNS) {
      if (pattern.test(hostToCheck) || pattern.test(baseUrl)) {
        return {
          blocked: true,
          reason: `Blocked Chinese-origin LLM host (${pattern.source}) in baseUrl "${baseUrl}"`,
        };
      }
    }
  }

  for (const field of [
    { name: 'providerId', value: providerId },
    { name: 'model', value: model },
  ]) {
    if (!field.value) continue;
    for (const pattern of CHINESE_MODEL_BLOCK_PATTERNS) {
      if (pattern.test(field.value)) {
        return {
          blocked: true,
          reason: `Blocked Chinese-origin model/provider (${pattern.source}) in ${field.name} "${field.value}"`,
        };
      }
    }
  }

  return { blocked: false };
}

export function assertAllowedTranslationTarget(candidate: {
  providerId: string;
  model: string;
  baseUrl?: string;
}): void {
  const check = isChineseModelOrProvider(candidate);
  if (check.blocked) {
    throw new ProviderPolicyError(
      check.reason || `Translation target "${candidate.providerId}/${candidate.model}" is blocked by policy.`,
      candidate
    );
  }
}
