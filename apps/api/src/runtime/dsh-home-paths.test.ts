import { describe, expect, it } from 'vitest';
import { agentHomeDir, isSafeAgentId } from './dsh-home-paths';

const root = '/srv/adgaiwalker/apps/api/data/dsh-home';

describe('Agent 独立 home（fail-closed 路径穿越防护）', () => {
  it('合法 agentId 拼接到独立子目录，非法 agentId 一律抛错', () => {
    expect([agentHomeDir(root, 'consultant'), agentHomeDir(`${root}/`, 'a')]).toEqual([
      `${root}/agents/consultant`,
      `${root}/agents/a`,
    ]);
    expect(isSafeAgentId('consultant-1_b')).toBe(true);
    for (const bad of ['../..', 'a/b', 'a\\b', '', '.', 'a b', 'x'.repeat(129)]) {
      expect(isSafeAgentId(bad)).toBe(false);
      expect(() => agentHomeDir(root, bad)).toThrow(/agent-id-unsafe/);
    }
  });
});
