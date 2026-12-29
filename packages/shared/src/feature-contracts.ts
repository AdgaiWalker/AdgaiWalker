/**
 * Shared error codes, feature telemetry keys/fail-codes, rate limits, and upload limits.
 */
export type ErrorCode =
  | 'guest-quota-exceeded'
  | 'rate-limited'
  | 'storage-unavailable'
  | 'missing-clue'
  | 'validation-error';

export const RATE_LIMITS = {
  guestPerWindow: 20,
  userPerWindow: 60,
  assistantAnonPerWindow: 30,
  assistantInteractionPerWindow: 120,
  journeyPerWindow: 120,
  intakeIpDaily: 25,
  intakeShortPerWindow: 5,
  windowSeconds: 600,
  dailyWindowSeconds: 86_400,
} as const;

export const GUEST_INTAKE_QUOTA = 15;
export const RATE_WINDOW_MINUTES = RATE_LIMITS.windowSeconds / 60;

export const ASSISTANT_INTERACTION_FEATURE_KEY = 'assistant.interaction';

const FEATURE_KEYS = {
  'nav.home': '首页主壳渲染',
  'post.list': '文章列表',
  'post.read': '文章详情',
  'search.query': '搜索提交',
  'match.intake': '问答 intake 成功并返回 nextStep',
  'tools.resource_click': '资源链接点击',
  'like.click': '点赞成功',
  'auth.login': '登录成功',
  'clue.create_manual': 'admin 手动建线索',
  'seed.promote': '主选成功',
  'execution.review': '检验写入成功',
  'content.feedback': '内容反馈提交成功',
  'assistant.ask': '站内助手问答',
  [ASSISTANT_INTERACTION_FEATURE_KEY]: '站内助手部件交互',
  'agent.mcp': '判断代理工具调用（外部 agent 经 MCP）',
  'journey.raw': '访客行为原子轨迹',
} as const;

export type FeatureKey = keyof typeof FEATURE_KEYS;

export function isFeatureKey(value: string): value is FeatureKey {
  return value in FEATURE_KEYS;
}

export const FEATURE_FAIL_CODES = {
  storageUnavailable: 'storage-unavailable',
  rateLimited: 'rate-limited',
  guestQuotaExceeded: 'guest-quota-exceeded',
  validationError: 'validation-error',
  missingClue: 'missing-clue',
} as const satisfies Record<string, ErrorCode>;

type FeatureFailCode = (typeof FEATURE_FAIL_CODES)[number extends keyof typeof FEATURE_FAIL_CODES ? never : keyof typeof FEATURE_FAIL_CODES];

const LEGACY_FAIL_CODE_ALIASES: Record<string, FeatureFailCode> = {
  server_error: FEATURE_FAIL_CODES.storageUnavailable,
  rate_limited: FEATURE_FAIL_CODES.rateLimited,
  quota_exceeded: FEATURE_FAIL_CODES.guestQuotaExceeded,
  validation_error: FEATURE_FAIL_CODES.validationError,
};

export function normalizeFeatureFailCode(code: string): string {
  return LEGACY_FAIL_CODE_ALIASES[code] ?? code;
}
