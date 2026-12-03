/**
 * dsh `settings.yaml` 的安全读写（保留式）。
 *
 * 为什么要独立一份：
 * - 运行时启动（harness-launch）要把 provider 段同步进 home；
 * - 后台配置界面也要写同一个文件。
 * 两处若各写一份合并逻辑，迟早不一致（一处覆盖、一处保留）。
 *
 * **保留式**是硬要求：settings.yaml 还承载 Agent 自己的配置（如 `agent-default-model`），
 * 整文件覆盖会把它们冲掉（R26 前的实现就有这个缺陷）。
 */
import fs from 'node:fs';
import { CORE_SCHEMA, dump, load } from 'js-yaml';
import { atomicWriteFileSync } from '../common/fs-atomic';

export const PI_AI_SECTION = 'llm-pi-ai';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 读取为对象；缺失、空文件或坏形状一律按空文档处理（不猜测）。 */
export function readSettingsObject(file: string): Record<string, unknown> {
  if (!fs.existsSync(file)) return {};
  try {
    const text = fs.readFileSync(file, 'utf8');
    if (!text.trim()) return {};
    const parsed = load(text, { schema: CORE_SCHEMA });
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * 合并写入一个顶层 section：保留其它 section 与该 section 内未提及的字段。
 * 原子写（临时文件 + rename），0600。
 */
export function mergeSettingsSection(
  file: string,
  section: string,
  values: Record<string, unknown>,
): void {
  const existing = readSettingsObject(file);
  const current = isRecord(existing[section]) ? existing[section] : {};
  const next = { ...existing, [section]: { ...current, ...values } };
  writeSettingsObject(file, next);
}

/** Merge one pi-ai route without replacing its sibling providers. */
export function mergeSettingsProviderRoute(file: string, route: string, values: Record<string, unknown>): void {
  const existing = readSettingsObject(file);
  const section = isRecord(existing[PI_AI_SECTION]) ? existing[PI_AI_SECTION] : {};
  const providers = isRecord(section.providers) ? section.providers : {};
  const current = isRecord(providers[route]) ? providers[route] : {};
  writeSettingsObject(file, {
    ...existing,
    [PI_AI_SECTION]: { ...section, providers: { ...providers, [route]: { ...current, ...values } } },
  });
}

/** 按适配器接口形态保留式合并写回单条提供方路由配置。 */
export function writeProviderSettingsRoute(
  file: string,
  interfaceName: string,
  route: string,
  values: Record<string, unknown>,
): void {
  if (interfaceName === PI_AI_SECTION) {
    mergeSettingsProviderRoute(file, route, values);
  } else {
    mergeSettingsSection(file, interfaceName, values);
  }
}

/** 整体写回（仅在本工具内部使用）。 */
export function writeSettingsObject(file: string, value: Record<string, unknown>): void {
  atomicWriteFileSync(file, dump(value, { indent: 2, lineWidth: -1, noRefs: true }), {
    mode: 0o600,
    mkdir: true,
  });
}
