/**
 * Harness 沙箱策略与子进程隔离环境构造：
 * 禁用非只读通用工具，限制父进程环境变量与凭据注入范围。
 */
import { createHash } from 'node:crypto';
import { resolveModelHomeDir } from './dsh-home-paths';
import { CREDENTIAL_REF_PATTERN, readCredential } from './dsh-credentials-file';

export const READ_ONLY_PROFILE = { id: 'read-only', version: 1 } as const;

/** 与 @deepseek-ai/dsh-subprocess 的 SENSITIVE_ENV_PATTERN 相同。白名单结果再用它拒绝凭据形名字。 */
const SENSITIVE_ENV_PATTERN = /KEY|PASSWORD|SECRET|TOKEN/i;

const DENIED_ENV_NAMES = ['WALKER_ADMIN_TOKEN', 'WALKER_CREDENTIAL_MASTER_KEY', 'DATABASE_URL'] as const;

export { CREDENTIAL_REF_PATTERN } from './dsh-credentials-file';

/** Node 启动和出网代理所需。其余父进程变量不进入子进程。 */
const PROCESS_ENV_ALLOWLIST = [
  'PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC',
  'TEMP', 'TMP', 'TMPDIR',
  'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH',
  'LANG', 'LC_ALL', 'LC_CTYPE',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY',
  'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy',
] as const;

/**
 * dsh-base `cordis.patch.yml` 里对模型可见的通用工具。
 * MCP：sdk profile 不挂载 @deepseek-ai/dsh-mcp-client，patch 不插入它。
 */
export const DISABLED_HARNESS_PLUGINS = [
  'tool-bash',
  'tool-pwsh',
  'tool-jobs',
  'tool-fs',
  'tool-fs-search',
  'tool-skill',
  'skill-filesystem',
  'agent-instructions',
  'tool-web',
  'web',
  'web-search-deepseek',
  'web-fetch-http',
] as const;

export type HarnessAudience = 'public' | 'admin';

export interface ProviderCredential {
  envName: string;
  value: string;
}

/** 启动一个提供方所需的全部事实，来自 dsh 原生目录（settings + credentials）。 */
export interface HarnessProviderFacts {
  /** 适配器路由 id，如 deepseek-official。 */
  route: string;
  /** 承载它的设置段名，如 llm-deepseek。 */
  settingsSection: string;
  /** API 网址；写进子进程 home 的 settings。 */
  baseURL: string;
  /** pi-ai route wire protocol. */
  api?: string;
  /** 凭据引用名（环境变量名形态）。 */
  apiKeyRef: string;
  /** 模型目录（id + name）；空表示适配器内置目录。 */
  models: readonly { id: string; name: string }[];
}

export interface HarnessToolProfile {
  id: typeof READ_ONLY_PROFILE.id;
  version: typeof READ_ONLY_PROFILE.version;
  configHash: string;
}

/** 未配置目录时的兜底事实：等价于 dsh-llm-deepseek 的公开默认。 */
export const DEFAULT_PROVIDER_FACTS: HarnessProviderFacts = {
  route: 'deepseek-official',
  settingsSection: 'llm-deepseek',
  baseURL: 'https://api.deepseek.com',
  apiKeyRef: 'DEEPSEEK_API_KEY',
  models: [],
};

/** 把一段用户文本转成安全的 YAML 字面块（缩进 6 空格）。 */
function yamlBlock(text: string, indent = '      '): string[] {
  return text.split(/\r?\n/).map((line) => indent + line);
}

export function readOnlyToolPatch(persona?: string | null): string {
  const lines = [
    '# Walker read-only tool profile. 沙箱模式是字面量 read-only。',
    '# 不插入 @deepseek-ai/dsh-mcp-client。',
    ...DISABLED_HARNESS_PLUGINS.flatMap((id) => ['- id: ' + id, '  disabled: true']),
    '- id: sandbox-policy',
    '  config:',
    '    mode: read-only',
    '    workspaceRoot: !!js process.env.WALKER_MATERIALS_DIR',
    '- id: approval',
    '  config:',
    '    policy: ask',
  ];

  // Agent 提示词 → dsh 系统提示词的唯一通道（R32）
  const text = persona?.trim();
  if (text) {
    lines.push(
      '- id: system-prompt',
      '  config:',
      '    personaPrefix: |-',
      ...yamlBlock(text),
    );
  }

  lines.push('');
  return lines.join('\n');
}

export const HARNESS_TOOL_PROFILE: HarnessToolProfile = {
  id: READ_ONLY_PROFILE.id,
  version: READ_ONLY_PROFILE.version,
  configHash: createHash('sha256').update(readOnlyToolPatch()).digest('hex'),
};

export function readEnv(parent: NodeJS.ProcessEnv, name: string): string | undefined {
  const direct = parent[name];
  if (typeof direct === 'string' && direct.length > 0) return direct;
  const target = name.toUpperCase();
  for (const [key, value] of Object.entries(parent)) {
    if (key.toUpperCase() === target && typeof value === 'string' && value.length > 0) return value;
  }
  return undefined;
}

/** 优先级：显式传入 > 该 Agent 自己的 Key > 环境变量 > 共享层（全局）Key。 */
export function providerCredential(
  facts: HarnessProviderFacts,
  parent: NodeJS.ProcessEnv,
  explicit: ProviderCredential | null | undefined,
  agentHomeDir?: string | null,
  modelHomeDir?: string | null,
): ProviderCredential | null {
  const envName = facts.apiKeyRef;
  if (!CREDENTIAL_REF_PATTERN.test(envName)) return null;
  if (explicit === null) return null;
  if (explicit) {
    if (explicit.envName !== envName || explicit.value.trim() === '') return null;
    return { envName, value: explicit.value };
  }
  if (agentHomeDir) {
    const own = readCredential(agentHomeDir, envName);
    if (own) return { envName, value: own };
  }
  const fromEnv = readEnv(parent, envName);
  if (fromEnv) return { envName, value: fromEnv };
  const fromFile = readCredential(modelHomeDir ?? resolveModelHomeDir(parent), envName);
  return fromFile ? { envName, value: fromFile } : null;
}

export function harnessChildEnv(input: {
  parent: NodeJS.ProcessEnv;
  dshHome: string;
  materialsDir: string;
  provider?: string;
  facts?: HarnessProviderFacts | null;
  credential?: ProviderCredential | null;
  agentHome?: string | null;
  modelHomeDir?: string | null;
}): Record<string, string> {
  const allowed = new Set<string>(PROCESS_ENV_ALLOWLIST.map((name) => name.toUpperCase()));
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(input.parent)) {
    if (typeof value === 'string' && allowed.has(key.toUpperCase())) env[key] = value;
  }
  env.DSH_HOME = input.dshHome;
  env.WALKER_MATERIALS_DIR = input.materialsDir;
  if (!input.parent.DSH_TELEMETRY_ENABLED_OVERRIDE) env.DSH_TELEMETRY_DISABLED = '1';
  const facts = input.facts ?? DEFAULT_PROVIDER_FACTS;
  const routeMatches = input.provider === undefined || input.provider === facts.route;
  const credential = routeMatches
    ? providerCredential(facts, input.parent, input.credential, input.agentHome, input.modelHomeDir)
    : null;
  if (credential) env[credential.envName] = credential.value;
  for (const name of Object.keys(env)) {
    const denied = DENIED_ENV_NAMES.some((item) => item.toUpperCase() === name.toUpperCase());
    const sensitive = SENSITIVE_ENV_PATTERN.test(name) && name !== credential?.envName;
    if (denied || sensitive) throw new Error(`harness child env refused ${name}`);
  }
  return env;
}
