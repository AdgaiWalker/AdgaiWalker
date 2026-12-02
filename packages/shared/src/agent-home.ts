/** 每个 Agent 的独立 Harness 环境（R26，2026-09-23 站主决定）。 */
import { asNonEmptyString, asRecord } from './guards.js';

/** Agent 环境的可公开描述（不含任何凭据值）。 */
export interface AgentHomeView {
  agentId: string;
  /** 该 Agent 的 home 目录（绝对路径，排错用）。 */
  homeDir: string;
  /** 该 Agent 的 Cordis profile 目录（外部插件装在它的 package.json）。 */
  profileDir: string;
  /** 是否已有自己的 settings.yaml（覆盖层）。 */
  hasOwnSettings: boolean;
  /** 解析后的默认提供方 / 模型（Agent 覆盖优先，共享层兜底）。 */
  defaultProvider: string | null;
  defaultModel: string | null;
  /** 实际生效的凭据引用名（Agent 可单独指定，否则用共享层）。 */
  apiKeyRef: string | null;
  /** 该引用是否解析到了值（只看有无，不暴露值）。 */
  hasCredential: boolean;
}

/** Agent id 只允许安全字符，避免路径穿越到共享层之外。 */
export const AGENT_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

export function isSafeAgentId(agentId: string): boolean {
  return AGENT_ID_PATTERN.test(agentId);
}

/** 拼接 Agent 的 home 目录。**fail-closed**：非法 agentId 直接抛错， */
export function agentHomeDir(rootHome: string, agentId: string): string {
  if (!isSafeAgentId(agentId)) throw new Error(`agent-id-unsafe: ${agentId}`);
  return `${rootHome.replace(/[/\\]+$/, '')}/agents/${agentId}`;
}

/** Agent 的 Cordis profile 目录（dsh 的 profile 名固定为 sdk）。 */
export function agentProfileDir(rootHome: string, agentId: string): string {
  return `${agentHomeDir(rootHome, agentId)}/profiles/sdk`;
}

export interface ResolveAgentHomeInput {
  rootHome: string;
  agentId: string;
  /** 共享层 settings.yaml 解析结果。 */
  sharedSettings: unknown;
  /** 该 Agent 自己的 settings.yaml 解析结果（没有则为 null）。 */
  agentSettings: unknown | null;
  /** 共享凭据文档里的 refs 键名。 */
  sharedCredentialRefs: readonly string[];
  /** 该 Agent 自己凭据文档里的 refs 键名（可选，单独配时用）。 */
  agentCredentialRefs?: readonly string[];
  /** 已支持的提供方接口段名，默认 llm-deepseek。 */
  settingsSection?: string;
}

/** 合并「共享层 + Agent 层」得到该 Agent 的有效环境描述。 */
export function resolveAgentHome(input: ResolveAgentHomeInput): AgentHomeView {
  const section = input.settingsSection ?? 'llm-deepseek';
  const shared = asRecord(input.sharedSettings) ?? {};
  const own = asRecord(input.agentSettings) ?? {};

  const sharedSection = asRecord(shared[section]) ?? {};
  const ownSection = asRecord(own[section]) ?? {};

  const apiKeyRef =
    asNonEmptyString(ownSection.apiKeyEnv) ?? asNonEmptyString(sharedSection.apiKeyEnv) ?? null;

  const sharedDefault = asRecord(shared['agent-default-model']);
  const ownDefault = asRecord(own['agent-default-model']);
  const defaultProvider =
    asNonEmptyString(ownDefault?.provider) ?? asNonEmptyString(sharedDefault?.provider) ?? null;
  const defaultModel = asNonEmptyString(ownDefault?.model) ?? asNonEmptyString(sharedDefault?.model) ?? null;

  // 凭据：Agent 自己的凭据文档优先，否则共享层（共用一份的情形）。
  const refs = new Set<string>([
    ...(input.agentCredentialRefs ?? []),
    ...input.sharedCredentialRefs,
  ]);

  return {
    agentId: input.agentId,
    homeDir: agentHomeDir(input.rootHome, input.agentId),
    profileDir: agentProfileDir(input.rootHome, input.agentId),
    hasOwnSettings: input.agentSettings !== null && input.agentSettings !== undefined,
    defaultProvider,
    defaultModel,
    apiKeyRef,
    hasCredential: apiKeyRef !== null && refs.has(apiKeyRef),
  };
}

/** Agent 级模型与凭据配置的写入载荷（PATCH 语义：字段不传表示不改动）。 */
export interface AgentModelConfigInput {
  /** 提供方路由 id（deepseek-official / anthropic / …）。传 null 表示清空为「未连接」。 */
  providerId?: string | null;
  /** 模型 id —— 真正发给上游的标识。 */
  modelId?: string;
  /** 显示名；留空回落到 modelId。 */
  modelName?: string;
  /** 该 Agent 自己的 API Key。 */
  apiKey?: string | null;
  /** 该 Agent 专用凭据的引用名（环境变量名形态）；不传则沿用全局引用名。 */
  apiKeyRef?: string;
}

/** 凭据来源：Agent 自己配的，还是回落全局（诚实展示用）。 */
export type CredentialScope = 'agent' | 'shared' | 'none';

/** Agent 级模型与凭据配置的可公开视图（绝不包含凭据值）。 */
export interface AgentModelConfigView {
  agentId: string;
  /** 该 Agent 的 home 目录（排错用）。 */
  homeDir: string;
  /** 生效的提供方路由。 */
  providerId: string | null;
  /** 生效的模型 id。 */
  modelId: string | null;
  /** 生效的显示名（未设则等于 modelId）。 */
  modelName: string | null;
  /** 生效的提供方 API 地址与线协议（只读；来自共享 dsh 路由）。 */
  baseURL: string | null;
  protocol: string | null;
  /** 上述值是否来自该 Agent 自己的覆盖层（false = 回落共享层）。 */
  providerFromAgent: boolean;
  modelFromAgent: boolean;
  /** 生效的凭据引用名。 */
  apiKeyRef: string | null;
  /** 凭据来源：agent（自己配的）/ shared（回落全局）/ none（都没有）。 */
  credentialScope: CredentialScope;
  /** 该引用当前是否解析到了值（只看有无，不返回值）。 */
  hasCredential: boolean;
  /** 是否已存在该 Agent 自己的凭据（界面据此提示「已单独配置」）。 */
  hasOwnCredential: boolean;
  /** 已登记的提供方路由，供界面下拉。 */
  knownProviders: readonly string[];
}
