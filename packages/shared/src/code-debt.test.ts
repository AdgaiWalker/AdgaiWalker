import { describe, expect, it } from 'vitest';
import {
  CODE_GRAPH_SCHEMA_VERSION,
  acceptedDebtFromHealth,
  acceptedDebtItems,
  codeDebtItems,
  cycleDebtKey,
  diffCodeDebt,
  parseArchitectureBaseline,
  reverseDebtKey,
  type AcceptedCodeDebt,
} from './code-debt.js';

const empty: AcceptedCodeDebt = { cycles: [], unresolved: [], unreachable: [], reverseDependencies: [] };

describe('代码债务身份与对账', () => {
  it('环/反向/未解析条目身份稳定且区分方向与缺失引入方', () => {
    expect(cycleDebtKey(['b.ts', 'a.ts', 'c.ts'])).toBe('a.ts → b.ts → c.ts');
    expect(cycleDebtKey(['c.ts', 'b.ts', 'a.ts'])).toBe('a.ts → b.ts → c.ts');
    expect(reverseDebtKey({ from: 'x', to: 'y' })).not.toBe(reverseDebtKey({ from: 'y', to: 'x' }));
    expect(codeDebtItems({ ...empty, unresolved: [{ specifier: './gone', importers: ['a.ts', 'b.ts'] }] }))
      .toEqual([{ category: 'unresolved', key: './gone', detail: './gone ← a.ts、b.ts' }]);
    expect(acceptedDebtItems({ ...empty, unresolved: ['./gone'] })[0]?.detail).toBe('./gone');
  });

  it('diffCodeDebt 忽略环顺序抖动、检出新增与已清偿，且同 key 跨分类不串', () => {
    expect(diffCodeDebt(
      { ...empty, cycles: [['b.ts', 'a.ts']], unresolved: ['./gone'], unreachable: ['x.ts'] },
      { ...empty, cycles: [['a.ts', 'b.ts']], unresolved: ['./gone'], unreachable: ['x.ts'] },
    )).toMatchObject({ added: [], resolved: [] });

    const added = diffCodeDebt({ ...empty, unreachable: ['x.ts', 'new.ts'] }, { ...empty, unreachable: ['x.ts'] });
    expect(added.added).toEqual([{ category: 'unreachable', key: 'new.ts', detail: 'new.ts' }]);
    expect(added.categories.find((e) => e.category === 'unreachable')).toEqual({
      category: 'unreachable', accepted: 1, current: 2, added: 1, resolved: 0,
    });

    const resolved = diffCodeDebt(empty, { ...empty, unreachable: ['x.ts'] });
    expect(resolved).toMatchObject({ added: [], resolved: [{ category: 'unreachable', key: 'x.ts', detail: 'x.ts' }] });

    const cross = diffCodeDebt({ ...empty, unreachable: ['./a'] }, { ...empty, unresolved: ['./a'] });
    expect(cross.added).toEqual([{ category: 'unreachable', key: './a', detail: './a' }]);
    expect(cross.resolved).toEqual([{ category: 'unresolved', key: './a', detail: './a' }]);
  });

  it('acceptedDebtFromHealth ↔ acceptedDebtItems 往返身份不变', () => {
    const accepted = acceptedDebtFromHealth({
      cycles: [['a.ts', 'b.ts']],
      unresolved: [{ specifier: './gone', importers: ['a.ts'] }],
      unreachable: ['x.ts'],
      reverseDependencies: [{ from: 'packages/p.ts', to: 'apps/a.ts' }],
    });
    expect(accepted).toEqual({
      cycles: [['a.ts', 'b.ts']],
      unresolved: ['./gone'],
      unreachable: ['x.ts'],
      reverseDependencies: [{ from: 'packages/p.ts', to: 'apps/a.ts' }],
    });
    expect(acceptedDebtItems(accepted).map((i) => i.key)).toEqual(['a.ts → b.ts', './gone', 'x.ts', 'packages/p.ts → apps/a.ts']);
  });

  it('parseArchitectureBaseline 接受合法基线并拒绝缺版/错版/缺段/坏类型基线', () => {
    const validBaseline = {
      schemaVersion: CODE_GRAPH_SCHEMA_VERSION,
      generatedAt: '2026-09-15T00:00:00.000Z',
      sourceCommit: 'abc1234',
      accepted: { cycles: [], unresolved: [], unreachable: [], reverseDependencies: [] },
    };
    expect(parseArchitectureBaseline(validBaseline).ok).toBe(true);
    const { schemaVersion: _v, ...noVersion } = validBaseline;
    const rMissingVer = parseArchitectureBaseline(noVersion);
    expect(!rMissingVer.ok && rMissingVer.reason).toContain('schemaVersion');
    const rMismatch = parseArchitectureBaseline({
      ...validBaseline,
      schemaVersion: CODE_GRAPH_SCHEMA_VERSION + 99,
    });
    expect(!rMismatch.ok && rMismatch.reason).toContain('重跑');
    const { reverseDependencies: _r, ...badAccepted } = validBaseline.accepted;
    const rMissing = parseArchitectureBaseline({ ...validBaseline, accepted: badAccepted });
    expect(!rMissing.ok && rMissing.reason).toContain('reverseDependencies');
    expect(
      parseArchitectureBaseline({
        ...validBaseline,
        accepted: { ...validBaseline.accepted, cycles: ['a → b'] },
      }).ok,
    ).toBe(false);
    expect(parseArchitectureBaseline('nope').ok).toBe(false);
  });
});
