import { describe, expect, it } from 'vitest';
import { agentHomeDir, agentProfileDir, isSafeAgentId, resolveAgentHome } from './agent-home.js';

const root = '/srv/adgaiwalker/apps/api/data/dsh-home';

describe('Agent 独立 home（R26）', () => {
  it('目录隔离与非法 agentId fail-closed', () => {
    expect([agentHomeDir(root, 'consultant'), agentHomeDir(root, 'engineer'), agentProfileDir(root, 'engineer'), agentHomeDir(`${root}/`, 'a')])
      .toEqual([`${root}/agents/consultant`, `${root}/agents/engineer`, `${root}/agents/engineer/profiles/sdk`, `${root}/agents/a`]);
    expect(isSafeAgentId('consultant-1_b')).toBe(true);
    for (const bad of ['../..', 'a/b', 'a\\b', '', '.', 'a b', 'x'.repeat(129)]) {
      expect(isSafeAgentId(bad)).toBe(false);
      expect(() => agentHomeDir(root, bad)).toThrow(/agent-id-unsafe/);
    }
  });

  it('Agent 覆盖、凭据继承与坏输入回落', () => {
    const shared = { 'llm-deepseek': { apiKeyEnv: 'DEEPSEEK_API_KEY' } };
    const a = resolveAgentHome({ rootHome: root, agentId: 'consultant', sharedSettings: shared, agentSettings: { 'agent-default-model': { provider: 'deepseek-official', model: 'deepseek-v4.1-flash' } }, sharedCredentialRefs: ['DEEPSEEK_API_KEY'] });
    const b = resolveAgentHome({ rootHome: root, agentId: 'engineer', sharedSettings: shared, agentSettings: { 'agent-default-model': { provider: 'openai', model: 'gpt-5.6' } }, sharedCredentialRefs: ['DEEPSEEK_API_KEY'] });
    expect([a.defaultModel, b.defaultModel, a.apiKeyRef, b.apiKeyRef, a.hasCredential]).toEqual(['deepseek-v4.1-flash', 'gpt-5.6', 'DEEPSEEK_API_KEY', 'DEEPSEEK_API_KEY', true]);
    expect(a.homeDir).not.toBe(b.homeDir);

    expect(resolveAgentHome({
      rootHome: root, agentId: 'engineer', sharedSettings: shared,
      agentSettings: { 'llm-deepseek': { apiKeyEnv: 'ENGINEER_OWN_KEY' } },
      sharedCredentialRefs: ['DEEPSEEK_API_KEY'], agentCredentialRefs: ['ENGINEER_OWN_KEY'],
    })).toMatchObject({ apiKeyRef: 'ENGINEER_OWN_KEY', hasCredential: true });

    expect(resolveAgentHome({
      rootHome: root, agentId: 'fresh',
      sharedSettings: { ...shared, 'agent-default-model': { provider: 'deepseek-official', model: 'deepseek-flash' } },
      agentSettings: null, sharedCredentialRefs: ['DEEPSEEK_API_KEY'],
    })).toMatchObject({ hasOwnSettings: false, defaultProvider: 'deepseek-official', defaultModel: 'deepseek-flash' });

    expect(resolveAgentHome({
      rootHome: root, agentId: 'engineer', sharedSettings: shared,
      agentSettings: { 'llm-deepseek': { apiKeyEnv: 'ENGINEER_OWN_KEY' } }, sharedCredentialRefs: ['DEEPSEEK_API_KEY'],
    })).toMatchObject({ apiKeyRef: 'ENGINEER_OWN_KEY', hasCredential: false });

    expect(resolveAgentHome({
      rootHome: root, agentId: 'a', sharedSettings: 'not-an-object', agentSettings: 42, sharedCredentialRefs: [],
    })).toMatchObject({ defaultProvider: null, defaultModel: null, apiKeyRef: null, hasCredential: false });
  });
});
