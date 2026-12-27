import { describe, expect, it } from 'vitest';
import {
  KNOWN_PROVIDER_INTERFACES,
  buildAgentModelCatalog,
  findProvider,
  findWireProtocol,
  modelPresetsFor,
  parseModelDirectory,
} from './model-directory.js';

const base = { home: '/Users/tester/.dsh', now: '2026-09-23T00:00:00.000Z' };
const snap = (settings: unknown = {}, credentialRefs: string[] = []) =>
  parseModelDirectory({ settings, credentialRefs, ...base });

describe('parseModelDirectory（复用 dsh 原生管理）', () => {
  it('默认接口网址、凭据 refs 判定与坏形状 fail-closed', () => {
    const def = findProvider(snap({}, ['DEEPSEEK_API_KEY']), 'deepseek-official')!;
    expect(def).toMatchObject({ interfaceName: 'llm-deepseek', baseURL: 'https://api.deepseek.com', apiKeyRef: 'DEEPSEEK_API_KEY', hasCredential: true, models: [] });

    const missing = findProvider(snap({ 'llm-deepseek': { apiKeyEnv: 'MISSING_KEY' } }, ['DEEPSEEK_API_KEY']), 'deepseek-official')!;
    expect(missing.hasCredential).toBe(false);

    expect(findProvider(snap('not-an-object'), 'deepseek-official')!.baseURL).toBe('https://api.deepseek.com');
    const bad = findProvider(snap({ 'llm-deepseek': { baseURL: 42, apiKeyEnv: null, models: 'nope' } }), 'deepseek-official')!;
    expect(bad).toMatchObject({ baseURL: 'https://api.deepseek.com', apiKeyRef: 'DEEPSEEK_API_KEY', models: [] });
  });

  it('settings 覆盖默认地址、模型目录与 pi-ai 多路由', () => {
    const custom = snap({
      'llm-deepseek': { baseURL: 'https://gateway.example.com/v1', apiKeyEnv: 'MY_KEY', models: [{ id: 'v4-flash', name: 'V4 Flash' }] },
      'agent-default-model': { provider: 'deepseek-official', model: 'v4-flash' },
    }, ['MY_KEY']);
    expect(findProvider(custom, 'deepseek-official')).toMatchObject({
      baseURL: 'https://gateway.example.com/v1', apiKeyRef: 'MY_KEY', hasCredential: true, models: [{ id: 'v4-flash', name: 'V4 Flash' }],
    });
    expect([custom.defaultProvider, custom.defaultModel]).toEqual(['deepseek-official', 'v4-flash']);

    const pi = snap({ 'llm-pi-ai': { providers: {
      anthropic: { apiKeyEnv: 'CLAUDE_KEY', baseURL: 'https://claude.example', models: [{ id: 'claude-x' }] },
      openai: { apiKeyEnv: 'OPENAI_KEY', models: [{ id: 'gpt-x' }] },
    } } }, ['CLAUDE_KEY']);
    expect(findProvider(pi, 'anthropic')).toMatchObject({ baseURL: 'https://claude.example', hasCredential: true, models: [{ id: 'claude-x', name: 'claude-x' }] });
    expect(findProvider(pi, 'openai')).toMatchObject({ apiKeyRef: 'OPENAI_KEY', hasCredential: false, models: [{ id: 'gpt-x', name: 'gpt-x' }] });
  });

  it('模型目录去重、名称回落及接口路由唯一性', () => {
    const deduped = findProvider(
      snap({ 'llm-deepseek': { models: [{ id: 'a' }, { id: 'a', name: '重复' }, { id: 'b', name: '  ' }, { name: '无 id' }, null] } }),
      'deepseek-official',
    )!;
    expect(deduped.models).toEqual([{ id: 'a', name: 'a' }, { id: 'b', name: 'b' }]);
    const routes = KNOWN_PROVIDER_INTERFACES.map((i) => i.route);
    expect(new Set(routes).size).toBe(routes.length);
    expect(routes).toContain('deepseek-official');
  });
});

describe('buildAgentModelCatalog 与线协议预置', () => {
  it('默认提供方标记、默认模型补全与非支持提供方不伪造', () => {
    const c1 = buildAgentModelCatalog(snap({ 'agent-default-model': { provider: 'deepseek-official', model: 'deepseek-flash' } }, ['DEEPSEEK_API_KEY']));
    expect(c1).toMatchObject({ source: 'dsh', home: '/Users/tester/.dsh', defaultProvider: 'deepseek-official' });
    expect(c1.providers[0]).toMatchObject({ id: 'deepseek-official', isDefault: true, hasCredential: true, models: [{ id: 'deepseek-flash', name: 'deepseek-flash' }] });

    const c2 = buildAgentModelCatalog(snap({
      'llm-deepseek': { models: [{ id: 'deepseek-flash', name: 'V4 Flash' }, { id: 'm2', name: '模型二' }] },
      'agent-default-model': { provider: 'deepseek-official', model: 'deepseek-flash' },
    }));
    expect(c2.providers[0]!.models.map((m) => m.id)).toEqual(['deepseek-flash', 'm2']);

    const c3 = buildAgentModelCatalog(snap({ 'agent-default-model': { provider: 'workbuddy', model: 'glm-5.3' } }, ['DEEPSEEK_API_KEY']));
    expect(c3.providers[0]).toMatchObject({ isDefault: false, models: [] });
  });

  it('线协议映射、api 覆盖与 fail-closed 回落及预置列表校验', () => {
    const s = snap();
    expect(s.providers.every((p) => findWireProtocol(p.protocol) !== null)).toBe(true);
    const byId = new Map(s.providers.map((p) => [p.id, p]));
    expect(byId.get('deepseek-official')!.protocol).toBe('openai-completions');
    expect(byId.get('anthropic')!.protocol).toBe('anthropic-messages');
    expect(snap({ 'llm-deepseek': { api: 'anthropic-messages' } }).providers[0]!.protocol).toBe('anthropic-messages');
    expect(snap({ 'llm-deepseek': { api: 'not-a-protocol' } }).providers[0]!.protocol).toBe('openai-completions');
    expect(buildAgentModelCatalog(s).providers.find((p) => p.id === 'anthropic')?.protocolLabel).toContain('Anthropic');

    for (const known of KNOWN_PROVIDER_INTERFACES) {
      const presets = modelPresetsFor(known.route);
      expect(presets).toHaveLength(3);
      expect(presets.every((p) => findWireProtocol(p.protocol) !== null && p.name.length > 0)).toBe(true);
    }
    const dsPresets = modelPresetsFor('deepseek-official');
    expect(dsPresets.map((p) => p.id)).toEqual(['deepseek-flash', 'deepseek-v4-pro', 'deepseek-v4-flash-vision-exp']);
    expect(dsPresets.find((p) => p.id === 'deepseek-v4-flash-vision-exp')!.note).toContain('已下线');
    expect(dsPresets.find((p) => p.id === 'deepseek-flash')!.note ?? '').not.toContain('已下线');
    expect(modelPresetsFor('not-registered')).toEqual([]);
  });
});
