/**
 * 提供方目录（站主 2026-09-23 决定：复用 dsh 原生管理，不自建）。
 * 本模块只做纯解析与校验：把 `$DSH_HOME/settings.yaml` 与凭据引用名归一成目录快照。
 */
import { asNonEmptyString, asRecord } from './guards.js';
import {
  KNOWN_PROVIDER_INTERFACES,
  findWireProtocol,
  type WireProtocol,
} from './model-catalog-data.js';

export * from './model-catalog-data.js';

export interface ModelDirectoryModel {
  id: string;
  name: string;
}

export interface ModelDirectoryProvider {
  id: string;
  interfaceName: string;
  protocol: WireProtocol;
  baseURL: string;
  apiKeyRef: string;
  hasCredential: boolean;
  models: ModelDirectoryModel[];
}

export interface ModelDirectorySnapshot {
  generatedAt: string;
  home: string;
  defaultProvider: string | null;
  defaultModel: string | null;
  providers: ModelDirectoryProvider[];
}

export interface ParseModelDirectoryInput {
  settings: unknown;
  credentialRefs: readonly string[];
  home: string;
  now?: string;
}

/** 解析模型目录项：只接受有非空 id 的条目，名称缺省回落到 id。 */
export function parseModelDirectoryModels(raw: unknown): ModelDirectoryModel[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const models: ModelDirectoryModel[] = [];
  for (const item of raw) {
    const record = asRecord(item);
    const id = record ? asNonEmptyString(record.id) : null;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    models.push({ id, name: (record && asNonEmptyString(record.name)) ?? id });
  }
  return models;
}

/** 把 dsh 的 settings + 凭据引用名归一成目录快照（fail-closed：坏形状不猜测，跳过该段）。 */
export function parseModelDirectory(input: ParseModelDirectoryInput): ModelDirectorySnapshot {
  const settings = asRecord(input.settings) ?? {};
  const refs = new Set(input.credentialRefs);

  const providers: ModelDirectoryProvider[] = KNOWN_PROVIDER_INTERFACES.map((known) => {
    const root = asRecord(settings[known.settingsSection]);
    const section = known.settingsSection === 'llm-pi-ai'
      ? asRecord(asRecord(root?.providers)?.[known.route])
      : root;
    const apiKeyRef = (section && asNonEmptyString(section.apiKeyEnv)) ?? known.defaultApiKeyRef;
    const rawProtocol = section && asNonEmptyString(section.api);
    return {
      id: known.route,
      interfaceName: known.settingsSection,
      protocol: (rawProtocol && findWireProtocol(rawProtocol) ? rawProtocol : known.protocol) as WireProtocol,
      baseURL: (section && asNonEmptyString(section.baseURL)) ?? known.defaultBaseURL,
      apiKeyRef,
      hasCredential: refs.has(apiKeyRef),
      models: parseModelDirectoryModels(section?.models),
    };
  });

  const defaultModelSection = asRecord(settings['agent-default-model']);
  return {
    generatedAt: input.now ?? new Date().toISOString(),
    home: input.home,
    defaultProvider: (defaultModelSection && asNonEmptyString(defaultModelSection.provider)) ?? null,
    defaultModel: (defaultModelSection && asNonEmptyString(defaultModelSection.model)) ?? null,
    providers,
  };
}

/** 按 id 找提供方。 */
export function findProvider(
  snapshot: ModelDirectorySnapshot,
  id: string,
): ModelDirectoryProvider | null {
  return snapshot.providers.find((provider) => provider.id === id) ?? null;
}

/** 选择用于真实调用的提供方：显式指定优先，否则默认提供方（须有凭据），再否则第一个有凭据的提供方。 */
export function pickUsableProvider(
  snapshot: ModelDirectorySnapshot,
  preferred?: { provider?: string | null; model?: string | null },
): { provider: ModelDirectoryProvider; model: string | null } | null {
  const usable = (provider: ModelDirectoryProvider | null) =>
    provider && provider.hasCredential ? provider : null;

  if (preferred?.provider) {
    const explicit = findProvider(snapshot, preferred.provider);
    if (explicit && explicit.hasCredential) {
      return { provider: explicit, model: preferred.model ?? null };
    }
    return null;
  }

  const byDefault = usable(
    snapshot.defaultProvider ? findProvider(snapshot, snapshot.defaultProvider) : null,
  );
  if (byDefault) {
    return { provider: byDefault, model: snapshot.defaultModel ?? preferred?.model ?? null };
  }

  const firstCredentialed = snapshot.providers.find((provider) => provider.hasCredential) ?? null;
  if (firstCredentialed) {
    return { provider: firstCredentialed, model: preferred?.model ?? null };
  }
  return null;
}

/** 管理端（Agent 编辑）用的提供方视图：直接来自 dsh 目录，不落自有数据库。 */
export interface AgentModelProviderView {
  id: string;
  interfaceName: string;
  protocol: WireProtocol;
  protocolLabel: string;
  baseURL: string;
  apiKeyRef: string;
  hasCredential: boolean;
  isDefault: boolean;
  models: ModelDirectoryModel[];
}

export interface AgentModelCatalog {
  source: 'dsh';
  home: string;
  defaultProvider: string | null;
  defaultModel: string | null;
  providers: AgentModelProviderView[];
}

/** 把目录快照整理成 Agent 编辑页可用的形态。 */
export function buildAgentModelCatalog(snapshot: ModelDirectorySnapshot): AgentModelCatalog {
  return {
    source: 'dsh',
    home: snapshot.home,
    defaultProvider: snapshot.defaultProvider,
    defaultModel: snapshot.defaultModel,
    providers: snapshot.providers.map((provider) => {
      const isDefault = snapshot.defaultProvider === provider.id;
      const models = [...provider.models];
      if (isDefault && snapshot.defaultModel && !models.some((m) => m.id === snapshot.defaultModel)) {
        models.unshift({ id: snapshot.defaultModel, name: snapshot.defaultModel });
      }
      return {
        id: provider.id,
        interfaceName: provider.interfaceName,
        protocol: provider.protocol,
        protocolLabel: findWireProtocol(provider.protocol)?.label ?? provider.protocol,
        baseURL: provider.baseURL,
        apiKeyRef: provider.apiKeyRef,
        hasCredential: provider.hasCredential,
        isDefault,
        models,
      };
    }),
  };
}
