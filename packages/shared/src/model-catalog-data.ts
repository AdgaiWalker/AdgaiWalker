/**
 * 已知提供方接口、线协议元数据与预置模型目录（纯静态定义）。
 */

export type WireProtocol =
  | 'openai-completions'
  | 'openai-responses'
  | 'anthropic-messages'
  | 'google-generative-ai'
  | 'mistral-conversations'
  | 'azure-openai-responses'
  | 'openai-codex-responses'
  | 'bedrock-converse-stream'
  | 'google-vertex';

export interface WireProtocolInfo {
  id: WireProtocol;
  label: string;
  family: 'openai' | 'anthropic' | 'google' | 'mistral' | 'aws';
}

export const WIRE_PROTOCOLS: readonly WireProtocolInfo[] = (
  [
    ['openai-completions', 'OpenAI Chat Completions', 'openai'],
    ['openai-responses', 'OpenAI Responses', 'openai'],
    ['anthropic-messages', 'Anthropic Messages（Claude）', 'anthropic'],
    ['google-generative-ai', 'Google Generative AI（Gemini）', 'google'],
    ['mistral-conversations', 'Mistral Conversations', 'mistral'],
    ['azure-openai-responses', 'Azure OpenAI Responses', 'openai'],
    ['openai-codex-responses', 'OpenAI Codex Responses', 'openai'],
    ['bedrock-converse-stream', 'AWS Bedrock Converse', 'aws'],
    ['google-vertex', 'Google Vertex AI', 'google'],
  ] as const
).map(([id, label, family]) => ({ id, label, family }));

export function findWireProtocol(id: string): WireProtocolInfo | null {
  return WIRE_PROTOCOLS.find((item) => item.id === id) ?? null;
}

export interface KnownProviderInterface {
  route: string;
  settingsSection: string;
  protocol: WireProtocol;
  defaultBaseURL: string;
  defaultApiKeyRef: string;
  label: string;
}

export const KNOWN_PROVIDER_INTERFACES: readonly KnownProviderInterface[] = (
  [
    ['deepseek-official', 'llm-deepseek', 'openai-completions', 'https://api.deepseek.com', 'DEEPSEEK_API_KEY', 'DeepSeek 官方（直连）'],
    ['anthropic', 'llm-pi-ai', 'anthropic-messages', 'https://api.anthropic.com', 'ANTHROPIC_API_KEY', 'Anthropic（Claude 原生协议）'],
    ['openai', 'llm-pi-ai', 'openai-completions', 'https://api.openai.com/v1', 'OPENAI_API_KEY', 'OpenAI'],
    ['google', 'llm-pi-ai', 'google-generative-ai', 'https://generativelanguage.googleapis.com', 'GEMINI_API_KEY', 'Google Gemini'],
    ['zai', 'llm-pi-ai', 'openai-completions', 'https://open.bigmodel.cn/api/paas/v4', 'ZAI_API_KEY', '智谱 GLM'],
    ['moonshotai', 'llm-pi-ai', 'openai-completions', 'https://api.moonshot.cn/v1', 'MOONSHOT_API_KEY', '月之暗面 Kimi'],
    ['xai', 'llm-pi-ai', 'openai-responses', 'https://api.x.ai/v1', 'XAI_API_KEY', 'xAI Grok'],
    ['minimax', 'llm-pi-ai', 'anthropic-messages', 'https://api.minimax.io/anthropic', 'MINIMAX_API_KEY', 'MiniMax（Anthropic 协议）'],
    ['mistral', 'llm-pi-ai', 'mistral-conversations', 'https://api.mistral.ai/v1', 'MISTRAL_API_KEY', 'Mistral'],
    ['openrouter', 'llm-pi-ai', 'openai-completions', 'https://openrouter.ai/api/v1', 'OPENROUTER_API_KEY', 'OpenRouter（聚合网关）'],
  ] as const
).map(([route, settingsSection, protocol, defaultBaseURL, defaultApiKeyRef, label]) => ({
  route, settingsSection, protocol, defaultBaseURL, defaultApiKeyRef, label,
}));

export interface ModelPreset {
  id: string;
  name: string;
  protocol: WireProtocol;
  contextWindow?: number;
  note?: string;
}

type PresetTuple = readonly [id: string, name: string, protocol: WireProtocol, contextWindow?: number, note?: string];

const preset = ([id, name, protocol, contextWindow, note]: PresetTuple): ModelPreset => ({
  id,
  name,
  protocol,
  ...(contextWindow !== undefined ? { contextWindow } : {}),
  ...(note !== undefined ? { note } : {}),
});

const RAW_PRESETS: Record<string, readonly PresetTuple[]> = {
  'deepseek-official': [
    ['deepseek-flash', 'DeepSeek-V4.1-Flash', 'openai-completions', 1_000_000, '最新，支持图像输入'],
    ['deepseek-v4-pro', 'DeepSeek-V4-Pro-0813', 'openai-completions', 1_000_000],
    ['deepseek-v4-flash-vision-exp', 'DeepSeek-V4-Flash-Vision-Exp', 'openai-completions', 1_000_000, '已下线，请求由 V4.1-Flash 提供'],
  ],
  anthropic: [
    ['claude-opus-5', 'Claude Opus 5', 'anthropic-messages', 1_000_000],
    ['claude-sonnet-5', 'Claude Sonnet 5', 'anthropic-messages', 1_000_000],
    ['claude-haiku-4-5', 'Claude Haiku 4.5', 'anthropic-messages', 200_000],
  ],
  openai: [
    ['gpt-5.6-terra', 'GPT-5.6 Terra', 'openai-responses', 1_050_000],
    ['gpt-5.6-sol', 'GPT-5.6 Sol', 'openai-responses', 1_050_000],
    ['gpt-5.6-luna', 'GPT-5.6 Luna', 'openai-responses', 1_050_000],
  ],
  google: [
    ['gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite', 'google-generative-ai', 1_048_576, 'Free Tier 稳定低延迟，默认推荐'],
    ['gemini-helium', 'Gemini Helium', 'google-generative-ai', 1_048_576, '高负载时自动回退至 3.5 Flash-Lite'],
    ['gemini-4-hydrogen', 'Gemini 4 Hydrogen', 'google-generative-ai', 1_048_576, '推理较强，高负载时自动回退至 3.5 Flash-Lite'],
  ],
  zai: [
    ['glm-5.3', 'GLM-5.3', 'openai-completions', 1_000_000],
    ['glm-5.3-flash', 'GLM-5.3-Flash', 'openai-completions', 1_000_000, '支持图像输入'],
    ['glm-5.2', 'GLM-5.2', 'openai-completions', 1_000_000],
  ],
  moonshotai: [
    ['kimi-k3', 'Kimi K3', 'openai-completions', 1_048_576],
    ['kimi-k2.7-code', 'Kimi K2.7 Code', 'openai-completions', 262_144],
    ['kimi-k2.6', 'Kimi K2.6', 'openai-completions', 262_144],
  ],
  xai: [
    ['grok-4.6', 'Grok 4.6', 'openai-responses', 500_000],
    ['grok-4.5', 'Grok 4.5', 'openai-responses', 500_000],
    ['grok-4.3', 'Grok 4.3', 'openai-responses', 1_000_000],
  ],
  minimax: [
    ['MiniMax-M3', 'MiniMax M3', 'anthropic-messages', 1_048_576],
    ['MiniMax-M2.7', 'MiniMax M2.7', 'anthropic-messages', 204_800],
    ['MiniMax-M2.7-highspeed', 'MiniMax M2.7 HighSpeed', 'anthropic-messages', 204_800],
  ],
  mistral: [
    ['mistral-large-latest', 'Mistral Large', 'mistral-conversations', 262_144],
    ['devstral-latest', 'Devstral', 'mistral-conversations', 262_144],
    ['codestral-latest', 'Codestral', 'mistral-conversations', 256_000],
  ],
  openrouter: [
    ['deepseek/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash（经 OpenRouter）', 'openai-completions', 1_048_576],
    ['anthropic/claude-sonnet-5', 'Claude Sonnet 5（经 OpenRouter）', 'anthropic-messages', 1_000_000],
    ['openai/gpt-5.6-terra', 'GPT-5.6 Terra（经 OpenRouter）', 'openai-completions', 1_050_000],
  ],
};

const MODEL_PRESETS_BY_PROVIDER: Readonly<Record<string, readonly ModelPreset[]>> = Object.fromEntries(
  Object.entries(RAW_PRESETS).map(([k, list]) => [k, list.map(preset)]),
);

export function modelPresetsFor(providerId: string): readonly ModelPreset[] {
  return MODEL_PRESETS_BY_PROVIDER[providerId] ?? [];
}
