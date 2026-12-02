import { describe, expect, it } from 'vitest';
import { formatSyncStatusSummary, type ContentSyncStatus } from './git-sync';

const base: ContentSyncStatus = {
  available: true, behind: 0, ahead: 0, headCommit: 'a1b2c3d', remoteCommit: 'a1b2c3d',
  dirtyFiles: [], incomingFiles: [], lastCheckedAt: '2026-11-23T00:00:00Z',
};

describe('formatSyncStatusSummary', () => {
  it.each([
    [null, 'unknown', '同步状态未知', '无法获取 Git 远端状态'],
    [{ available: false } as ContentSyncStatus, 'unknown', '同步状态未知', '无法获取 Git 远端状态'],
    [{ ...base, behind: 2, remoteCommit: 'e4f5a6b', incomingFiles: ['content/log/2026-11-02.md'] }, 'behind', '待从 GitHub 同步 (2)', 'GitHub 有 2 个新提交'],
    [{ ...base, behind: 1, ahead: 1, remoteCommit: 'e4f5a6b' }, 'diverged', '', ''],
    [{ ...base, ahead: 3, remoteCommit: 'e4f5a6b' }, 'ahead', '', ''],
    [base, 'synced', '与 GitHub 一致', ''],
    [{ ...base, fetchError: 'ssh timeout' }, 'error', '', 'ssh timeout'],
    [{ ...base, dirtyFiles: ['2026-11-19.md'], conflicts: ['2026-11-19.md'] }, 'conflict', '冲突', ''],
  ] as const)('状态 %o -> %s', (input, state, labelPart, descPart) => {
    const res = formatSyncStatusSummary(input);
    expect(res.state).toBe(state);
    if (labelPart) expect(res.label).toContain(labelPart);
    if (descPart) expect(res.description).toContain(descPart);
  });
});
