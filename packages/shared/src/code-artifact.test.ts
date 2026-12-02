import { describe, expect, it } from 'vitest';
import { CODE_GRAPH_SCHEMA_VERSION, parseArchitectureBaseline } from './code-artifact.js';

const validBaseline = {
  schemaVersion: CODE_GRAPH_SCHEMA_VERSION,
  generatedAt: '2026-09-15T00:00:00.000Z',
  sourceCommit: 'abc1234',
  accepted: { cycles: [], unresolved: [], unreachable: [], reverseDependencies: [] },
};

describe('架构基线契约校验', () => {
  it('接受合法基线并拒绝缺版/错版/缺段/坏类型基线', () => {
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
