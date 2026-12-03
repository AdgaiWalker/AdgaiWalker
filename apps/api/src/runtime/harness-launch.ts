/**
 * 公共 Harness 启动配方：home 隔离、配置合并、launch 规划与运行时构造。
 * 沙箱策略与子进程环境变量白名单见 `./harness-sandbox`。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  createRequire } from 'node:module';
import { DeepSeekHarness } from '@deepseek-ai/dsh-sdk-client';
import { agentHomeDir,
  isSafeAgentId } from '@walker/shared';
import { resolveModelHomeDir } from './dsh-home-paths';
import { PI_AI_SECTION, readSettingsObject, writeProviderSettingsRoute } from './dsh-settings-file';
import type { FsModelDirectory,
} from '../adapters/fs-model-directory';
import {
  CREDENTIAL_REF_PATTERN,
  DEFAULT_PROVIDER_FACTS,
  HARNESS_TOOL_PROFILE,
  harnessChildEnv,
  providerCredential,
  readEnv,
  readOnlyToolPatch,
  type HarnessAudience,
  type HarnessProviderFacts,
  type HarnessToolProfile,
  type ProviderCredential,
} from './harness-sandbox';

export {
  DEFAULT_PROVIDER_FACTS,
  DISABLED_HARNESS_PLUGINS,
  HARNESS_TOOL_PROFILE,
  harnessChildEnv,
  readOnlyToolPatch,
  type HarnessAudience,
  type HarnessProviderFacts,
  type HarnessToolProfile,
  type ProviderCredential,
} from './harness-sandbox';

const requireModule = createRequire(__filename);
function resolveDshBinFallback(): string | null {
  try {
    const manifest = requireModule.resolve('@deepseek-ai/dsh/package.json');
    const bin = path.join(path.dirname(manifest), 'lib', 'bin.js');
    return fs.existsSync(bin) ? bin : null;
  } catch {
    return null;
  }
}

export interface HarnessLaunchOptions {
  audience: HarnessAudience;
  /** 该 Agent 的 id：给定则用它的独立 home（`agents/<agentId>`），实现 Agent 间配置隔离。 */
  agentId?: string | null;
  provider?: string;
  model?: string;
  credential?: ProviderCredential | null;
  /** 目录解析出的提供方事实；缺省时按未配置的 deepseek-official 处理。 */
  providerFacts?: HarnessProviderFacts | null;
  modelDirectory?: FsModelDirectory;
  parentEnv?: NodeJS.ProcessEnv;
  homeDir?: string;
  modelHomeDir?: string | null;
  materialsDir?: string;
}

export interface HarnessLaunch {
  audience: HarnessAudience;
  provider: string;
  model: string;
  dshHome: string;
  materialsDir: string;
  cwd: string;
  processCwd: string;
  env: Record<string, string>;
  profile: 'sdk';
  patchPath: string;
  toolProfile: HarnessToolProfile;
  dshBin?: string;
}

export interface HarnessModelSelection {
  providerId?: string | null;
  modelId?: string | null;
}

/**
 * 解析本次运行的 Harness home（R26）：给定 agentId 时隔离到 `agents/<agentId>`，
 * 否则回落到受众级目录，不落在站主个人 `~/`。
 */
export function resolveSessionHome(
  audience: HarnessAudience,
  parent: NodeJS.ProcessEnv,
  homeDir: string,
  agentId?: string | null,
  modelHomeDir?: string,
): string {
  const id = agentId?.trim();
  if (id) {
    if (!isSafeAgentId(id)) throw new Error(`agent-id-unsafe: ${id}`);
    return agentHomeDir(modelHomeDir ?? resolveModelHomeDir(parent), id);
  }
  const override = audience === 'public' ? parent.ASSISTANT_DSH_HOME : parent.WALKER_DSH_ADMIN_HOME;
  const fallback = path.join(homeDir, audience === 'public' ? '.dsh-assistant' : '.dsh-admin');
  const raw = override?.trim();
  if (!raw) return fallback;
  return path.isAbsolute(raw) ? raw : path.resolve(homeDir, raw);
}

/** 保留式合并写回提供方接口段，同时清理可能破坏 sdk profile 的旧 `.credentials.yaml`。 */
export function syncProviderHome(
  dshHome: string,
  facts: HarnessProviderFacts,
): void {
  fs.mkdirSync(dshHome, { recursive: true, mode: 0o700 });
  const settingsPath = path.join(dshHome, 'settings.yaml');

  const section: Record<string, unknown> = {
    apiKeyEnv: facts.apiKeyRef,
    baseURL: facts.baseURL,
    models: facts.models.map((m) => ({ id: m.id, name: m.name })),
  };
  if (facts.settingsSection === PI_AI_SECTION && facts.api) section.api = facts.api;
  writeProviderSettingsRoute(settingsPath, facts.settingsSection, facts.route, section);

  const credentialsPath = path.join(dshHome, '.credentials.yaml');
  if (fs.existsSync(credentialsPath)) fs.rmSync(credentialsPath);
}

export function planHarnessLaunch(options: HarnessLaunchOptions): HarnessLaunch {
  const parent = options.parentEnv ?? process.env;
  const modelHomeDir = options.modelHomeDir ?? options.modelDirectory?.homeDir() ?? resolveModelHomeDir(parent);
  const homeDir = options.homeDir ?? modelHomeDir;
  const facts = options.providerFacts ?? DEFAULT_PROVIDER_FACTS;
  const provider = options.provider ?? facts.route;
  const model = options.model ?? 'deepseek-v4-flash';
  const dshHome = resolveSessionHome(options.audience, parent, homeDir, options.agentId, modelHomeDir);
  const materialsDir = options.materialsDir ? path.resolve(options.materialsDir) : path.join(dshHome, 'materials');
  const bin = readEnv(parent, 'WALKER_DSH_RUNTIME_BIN') ?? resolveDshBinFallback();
  return {
    audience: options.audience,
    provider,
    model,
    dshHome,
    materialsDir,
    cwd: materialsDir,
    processCwd: materialsDir,
    env: harnessChildEnv({
      parent,
      dshHome,
      materialsDir,
      provider,
      facts,
      credential: options.credential,
      agentHome: options.agentId ? dshHome : null,
      modelHomeDir,
    }),
    profile: 'sdk',
    patchPath: path.join(dshHome, 'patches', 'read-only-tools.v1.yml'),
    toolProfile: HARNESS_TOOL_PROFILE,
    ...(bin ? { dshBin: bin } : {}),
  };
}

export function materializeHarnessHome(launch: HarnessLaunch, persona?: string | null): void {
  fs.mkdirSync(launch.materialsDir, { recursive: true });
  fs.mkdirSync(path.dirname(launch.patchPath), { recursive: true });
  const next = readOnlyToolPatch(persona);
  const current = fs.existsSync(launch.patchPath) ? fs.readFileSync(launch.patchPath, 'utf8') : '';
  if (current !== next) fs.writeFileSync(launch.patchPath, next, 'utf8');
}

/** One resolver for launch and release evidence, so a settings/key change invalidates tests. */
export function resolveHarnessConfiguration(options: HarnessLaunchOptions, agentId?: string | null, selection?: HarnessModelSelection) {
  const parent = options.parentEnv ?? process.env;
  const resolvedAgentId = agentId ?? options.agentId ?? null;
  const modelHomeDir = options.modelHomeDir ?? options.modelDirectory?.homeDir() ?? resolveModelHomeDir(parent);
  const ownHome = resolvedAgentId ? agentHomeDir(modelHomeDir, resolvedAgentId) : null;
  const ownSettings = ownHome ? readSettingsObject(path.join(ownHome, 'settings.yaml')) : {};
  const ownDefault = ownSettings['agent-default-model'];
  const ownChoice = ownDefault && typeof ownDefault === 'object' && !Array.isArray(ownDefault)
    ? ownDefault as Record<string, unknown> : {};
  const snapshot = options.modelDirectory?.snapshot();
  const providerId = selection?.providerId ?? (typeof ownChoice.provider === 'string' ? ownChoice.provider : null)
    ?? snapshot?.defaultProvider ?? options.provider ?? DEFAULT_PROVIDER_FACTS.route;
  const selected = snapshot?.providers.find((item) => item.id === providerId);
  if (snapshot && !selected) throw new Error(`model provider unavailable: ${providerId}`);
  if (!snapshot && providerId !== (options.providerFacts ?? DEFAULT_PROVIDER_FACTS).route) {
    throw new Error(`model provider facts unavailable: ${providerId}`);
  }
  const facts: HarnessProviderFacts = selected ? {
    route: selected.id, settingsSection: selected.interfaceName,
    baseURL: selected.baseURL, api: selected.protocol, apiKeyRef: selected.apiKeyRef, models: selected.models,
  } : { ...(options.providerFacts ?? DEFAULT_PROVIDER_FACTS) };
  const ownRoute = facts.settingsSection === PI_AI_SECTION
    ? (ownSettings[PI_AI_SECTION] as { providers?: Record<string, { apiKeyEnv?: unknown }> } | undefined)?.providers?.[providerId]
    : ownSettings[facts.settingsSection] as { apiKeyEnv?: unknown } | undefined;
  if (typeof ownRoute?.apiKeyEnv === 'string' && CREDENTIAL_REF_PATTERN.test(ownRoute.apiKeyEnv)) {
    facts.apiKeyRef = ownRoute.apiKeyEnv;
  }
  const model = (selection?.providerId ? selection.modelId : (typeof ownChoice.model === 'string' ? ownChoice.model : null))
    ?? snapshot?.defaultModel ?? options.model ?? 'deepseek-v4-flash';
  return {
    providerId,
    model,
    facts,
    ownHome,
    credential: providerCredential(facts, parent, options.credential, ownHome, modelHomeDir),
  };
}

/** Construct one runtime with the resolved Agent home, model and read-only profile. */
export function buildHarnessRuntimeFactory(
  options: HarnessLaunchOptions,
): (agentId?: string | null, persona?: string | null, selection?: HarnessModelSelection) => DeepSeekHarness {
  return (agentId?: string | null, persona?: string | null, selection?: HarnessModelSelection) => {
    const resolvedAgentId = agentId ?? options.agentId ?? null;
    const { providerId, model, facts, credential } = resolveHarnessConfiguration(options, resolvedAgentId, selection);
    const launch = planHarnessLaunch({
      ...options,
      agentId: resolvedAgentId,
      provider: providerId,
      model,
      providerFacts: facts,
      credential,
    });
    materializeHarnessHome(launch, persona);
    syncProviderHome(launch.dshHome, facts);
    return new DeepSeekHarness({
      cwd: launch.cwd,
      provider: launch.provider,
      model: launch.model,
      profile: launch.profile,
      patches: [launch.patchPath],
      ...(launch.dshBin ? { dshBin: launch.dshBin } : {}),
      dshHome: launch.dshHome,
      processCwd: launch.processCwd,
      env: launch.env,
      initializeTimeoutMs: 30_000,
      requestTimeoutMs: 60_000,
    });
  };
}
