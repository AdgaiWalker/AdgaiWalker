/**
 * 已知提供方接口、线协议元数据与预置模型目录（纯静态定义）。
 */

export type WireProtocol =
  | 'openai-completions'      // 事实标准：/chat/completions
  | 'openai-responses'        // OpenAI 新的 /responses
  | 'anthropic-messages'      // Claude 原生 /v1/messages
  | 'google-generative-ai'    // Gemini 原生
  | 'mistral-conversations'   // Mistral 原生
  | 'azure-openai-responses'
  | 'openai-codex-responses'
  | 'bedrock-converse-stream'
  | 'google-vertex';

/** 协议元数据：给界面如实标注「这是哪家的协议」。 */
export interface WireProtocolInfo {
  id: WireProtocol;
  /** 界面上显示的协议名。 */
  label: string;
  /** 归属家族，用于分组与排错。 */
  family: 'openai' | 'anthropic' | 'google' | 'mistral' | 'aws';
}

export const WIRE_PROTOCOLS: readonly WireProtocolInfo[] = [
  { id: 'openai-completions', label: 'OpenAI Chat Completions', family: 'openai' },
  { id: 'openai-responses', label: 'OpenAI Responses', family: 'openai' },
  { id: 'anthropic-messages', label: 'Anthropic Messages（Claude）', family: 'anthropic' },
  { id: 'google-generative-ai', label: 'Google Generative AI（Gemini）', family: 'google' },
  { id: 'mistral-conversations', label: 'Mistral Conversations', family: 'mistral' },
  { id: 'azure-openai-responses', label: 'Azure OpenAI Responses', family: 'openai' },
  { id: 'openai-codex-responses', label: 'OpenAI Codex Responses', family: 'openai' },
  { id: 'bedrock-converse-stream', label: 'AWS Bedrock Converse', family: 'aws' },
  { id: 'google-vertex', label: 'Google Vertex AI', family: 'google' },
] as const;

export function findWireProtocol(id: string): WireProtocolInfo | null {
  return WIRE_PROTOCOLS.find((item) => item.id === id) ?? null;
}

/** 已知提供方接口：路由 id → 设置段名 + 协议 + 默认 API 网址 + 默认凭据引用。 */
export interface KnownProviderInterface {
  route: string;
  settingsSection: string;
  protocol: WireProtocol;
  defaultBaseURL: string;
  defaultApiKeyRef: string;
  label: string;
}

export const KNOWN_PROVIDER_INTERFACES: readonly KnownProviderInterface[] = [
  {
    route: 'deepseek-official',
    settingsSection: 'llm-deepseek',
    protocol: 'openai-completions',
    defaultBaseURL: 'https://api.deepseek.com',
    defaultApiKeyRef: 'DEEPSEEK_API_KEY',
    label: 'DeepSeek 官方（直连）',
  },
  {
    route: 'anthropic',
    settingsSection: 'llm-pi-ai',
    protocol: 'anthropic-messages',
    defaultBaseURL: 'https://api.anthropic.com',
    defaultApiKeyRef: 'ANTHROPIC_API_KEY',
    label: 'Anthropic（Claude 原生协议）',
  },
  {
    route: 'openai',
    settingsSection: 'llm-pi-ai',
    protocol: 'openai-completions',
    defaultBaseURL: 'https://api.openai.com/v1',
    defaultApiKeyRef: 'OPENAI_API_KEY',
    label: 'OpenAI',
  },
  {
    route: 'google',
    settingsSection: 'llm-pi-ai',
    protocol: 'google-generative-ai',
    defaultBaseURL: 'https://generativelanguage.googleapis.com',
    defaultApiKeyRef: 'GEMINI_API_KEY',
    label: 'Google Gemini',
  },
  {
    route: 'zai',
    settingsSection: 'llm-pi-ai',
    protocol: 'openai-completions',
    defaultBaseURL: 'https://open.bigmodel.cn/api/paas/v4',
    defaultApiKeyRef: 'ZAI_API_KEY',
    label: '智谱 GLM',
  },
  {
    route: 'moonshotai',
    settingsSection: 'llm-pi-ai',
    protocol: 'openai-completions',
    defaultBaseURL: 'https://api.moonshot.cn/v1',
    defaultApiKeyRef: 'MOONSHOT_API_KEY',
    label: '月之暗面 Kimi',
  },
  {
    route: 'xai',
    settingsSection: 'llm-pi-ai',
    protocol: 'openai-responses',
    defaultBaseURL: 'https://api.x.ai/v1',
    defaultApiKeyRef: 'XAI_API_KEY',
    label: 'xAI Grok',
  },
  {
    route: 'minimax',
    settingsSection: 'llm-pi-ai',
    protocol: 'anthropic-messages',
    defaultBaseURL: 'https://api.minimax.io/anthropic',
    defaultApiKeyRef: 'MINIMAX_API_KEY',
    label: 'MiniMax（Anthropic 协议）',
  },
  {
    route: 'mistral',
    settingsSection: 'llm-pi-ai',
    protocol: 'mistral-conversations',
    defaultBaseURL: 'https://api.mistral.ai/v1',
    defaultApiKeyRef: 'MISTRAL_API_KEY',
    label: 'Mistral',
  },
  {
    route: 'openrouter',
    settingsSection: 'llm-pi-ai',
    protocol: 'openai-completions',
    defaultBaseURL: 'https://openrouter.ai/api/v1',
    defaultApiKeyRef: 'OPENROUTER_API_KEY',
    label: 'OpenRouter（聚合网关）',
  },
] as const;

export interface ModelPreset {
  id: string;
  name: string;
  protocol: WireProtocol;
  contextWindow?: number;
  note?: string;
}

/** 按提供方路由分组的预置模型（每厂商 3 个代表作）。 */
export const MODEL_PRESETS_BY_PROVIDER: Readonly<Record<string, readonly ModelPreset[]>> = {
  'deepseek-official': [
    { id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash', protocol: 'openai-completions', contextWindow: 1_000_000, note: '最新，支持图像输入' },
    { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro-0813', protocol: 'openai-completions', contextWindow: 1_000_000 },
    { id: 'deepseek-v4-flash-vision-exp', name: 'DeepSeek-V4-Flash-Vision-Exp', protocol: 'openai-completions', contextWindow: 1_000_000, note: '已下线，请求由 V4.1-Flash 提供' },
  ],
  anthropic: [
    { id: 'claude-opus-5', name: 'Claude Opus 5', protocol: 'anthropic-messages', contextWindow: 1_000_000 },
    { id: 'claude-sonnet-5', name: 'Claude Sonnet 5', protocol: 'anthropic-messages', contextWindow: 1_000_000 },
    { id: 'claude-haiku-4-5', name: 'Claude Haiku 4.5', protocol: 'anthropic-messages', contextWindow: 200_000 },
  ],
  openai: [
    { id: 'gpt-5.6-terra', name: 'GPT-5.6 Terra', protocol: 'openai-responses', contextWindow: 1_050_000 },
    { id: 'gpt-5.6-sol', name: 'GPT-5.6 Sol', protocol: 'openai-responses', contextWindow: 1_050_000 },
    { id: 'gpt-5.6-luna', name: 'GPT-5.6 Luna', protocol: 'openai-responses', contextWindow: 1_050_000 },
  ],
  google: [
    { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', protocol: 'google-generative-ai', contextWindow: 1_048_576 },
    { id: 'gemini-3.5-flash', name: 'Gemini 3.5 Flash', protocol: 'google-generative-ai', contextWindow: 1_048_576 },
    { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', protocol: 'google-generative-ai', contextWindow: 1_048_576 },
  ],
  zai: [
    { id: 'glm-5.3', name: 'GLM-5.3', protocol: 'openai-completions', contextWindow: 1_000_000 },
    { id: 'glm-5.3-flash', name: 'GLM-5.3-Flash', protocol: 'openai-completions', contextWindow: 1_000_000, note: '支持图像输入' },
    { id: 'glm-5.2', name: 'GLM-5.2', protocol: 'openai-completions', contextWindow: 1_000_000 },
  ],
  moonshotai: [
    { id: 'kimi-k3', name: 'Kimi K3', protocol: 'openai-completions', contextWindow: 1_048_576 },
    { id: 'kimi-k2.7-code', name: 'Kimi K2.7 Code', protocol: 'openai-completions', contextWindow: 262_144 },
    { id: 'kimi-k2.6', name: 'Kimi K2.6', protocol: 'openai-completions', contextWindow: 262_144 },
  ],
  xai: [
    { id: 'grok-4.6', name: 'Grok 4.6', protocol: 'openai-responses', contextWindow: 500_000 },
    { id: 'grok-4.5', name: 'Grok 4.5', protocol: 'openai-responses', contextWindow: 500_000 },
    { id: 'grok-4.3', name: 'Grok 4.3', protocol: 'openai-responses', contextWindow: 1_000_000 },
  ],
  minimax: [
    { id: 'MiniMax-M3', name: 'MiniMax M3', protocol: 'anthropic-messages', contextWindow: 1_048_576 },
    { id: 'MiniMax-M2.7', name: 'MiniMax M2.7', protocol: 'anthropic-messages', contextWindow: 204_800 },
    { id: 'MiniMax-M2.7-highspeed', name: 'MiniMax M2.7 HighSpeed', protocol: 'anthropic-messages', contextWindow: 204_800 },
  ],
  mistral: [
    { id: 'mistral-large-latest', name: 'Mistral Large', protocol: 'mistral-conversations', contextWindow: 262_144 },
    { id: 'devstral-latest', name: 'Devstral', protocol: 'mistral-conversations', contextWindow: 262_144 },
    { id: 'codestral-latest', name: 'Codestral', protocol: 'mistral-conversations', contextWindow: 256_000 },
  ],
  openrouter: [
    { id: 'deepseek/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash（经 OpenRouter）', protocol: 'openai-completions', contextWindow: 1_048_576 },
    { id: 'anthropic/claude-sonnet-5', name: 'Claude Sonnet 5（经 OpenRouter）', protocol: 'anthropic-messages', contextWindow: 1_000_000 },
    { id: 'openai/gpt-5.6-terra', name: 'GPT-5.6 Terra（经 OpenRouter）', protocol: 'openai-completions', contextWindow: 1_050_000 },
  ],
};

/** 取某个提供方的预置模型；未登记则返回空数组（界面仍允许手填）。 */
export function modelPresetsFor(providerId: string): readonly ModelPreset[] {
  return MODEL_PRESETS_BY_PROVIDER[providerId] ?? [];
}
