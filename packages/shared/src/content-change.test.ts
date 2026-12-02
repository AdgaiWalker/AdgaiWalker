import { describe, expect, it } from 'vitest';
import {
  contentApprovalBindingMatches,
  isContentApprovalBinding,
  isContentChangeState,
  isContentChangeTransitionAllowed,
  isContentIndexSyncState,
  isContentOpaqueId,
  isContentReleaseTransitionAllowed,
  isContentSha256,
  isContentTarget,
  type ContentApprovalBinding,
  type ContentChange,
  type ContentRelease,
  type ContentVersionSnapshot,
} from './content-change.js';

describe('内容候选与发布合同', () => {
  it.each([
    [() => isContentSha256('a'.repeat(64)), true],
    [() => isContentSha256('A'.repeat(64)), false],
    [() => isContentSha256('z'.repeat(64)), false],
    [() => isContentSha256('a'.repeat(63)), false],
    [() => isContentTarget({ kind: 'content', slug: 'post-a' }), true],
    [() => isContentTarget({ kind: 'content', slug: '../outside' }), false],
    [() => isContentOpaqueId('../private/path'), false],
  ])('标识与目标校验 #%#', (fn, expected) => {
    expect(fn()).toBe(expected);
  });

  it('审批绑定任一字段变化都必须失效', () => {
    const binding = {
      action: 'apply-candidate' as const,
      target: { kind: 'content' as const, slug: 'post-a' },
      baseHash: 'a'.repeat(64),
      candidateHash: 'b'.repeat(64),
      grantId: 'grant-a',
      grantRevision: 2,
    };
    const invalid = [
      { ...binding, action: 'publish-website' },
      { ...binding, target: { kind: 'content', slug: 'post-b' } },
      { ...binding, baseHash: 'c'.repeat(64) },
      { ...binding, candidateHash: 'd'.repeat(64) },
      { ...binding, grantId: 'grant-b' },
      { ...binding, grantRevision: 3 },
      { ...binding, force: true },
    ];
    expect(contentApprovalBindingMatches(binding, binding)).toBe(true);
    for (const changed of invalid) expect(contentApprovalBindingMatches(binding, changed)).toBe(false);
    expect(isContentApprovalBinding({ ...binding, baseHash: binding.candidateHash })).toBe(false);
  });

  it('状态机与线上核验转移规则', () => {
    const hash = 'e'.repeat(64);
    expect(isContentChangeState('APPLIED')).toBe(true);
    expect(isContentChangeState('PUBLISHED')).toBe(false);
    expect(isContentIndexSyncState('SYNCED')).toBe(true);
    expect(isContentIndexSyncState('PUBLISHED')).toBe(false);
    expect(isContentChangeTransitionAllowed('PROPOSED', 'APPROVED')).toBe(true);
    expect(isContentChangeTransitionAllowed('PROPOSED', 'APPLIED')).toBe(false);
    expect(isContentChangeTransitionAllowed('APPLIED', 'PUBLISHED')).toBe(false);

    const cases: Array<[Parameters<typeof isContentReleaseTransitionAllowed>, boolean]> = [
      [['PREPARED', 'COMMITTING'], true],
      [['PREPARED', 'PUBLISHED'], false],
      [['PUSHED', 'PUBLISHED'], false],
      [['VERIFYING', 'PUBLISHED'], false],
      [['VERIFYING', 'PUBLISHED', { expectedHash: hash, verifiedHash: hash }], true],
      [['VERIFYING', 'PUBLISHED', { expectedHash: hash, verifiedHash: 'f'.repeat(64) }], false],
      [['UNKNOWN', 'VERIFYING'], true],
      [['UNKNOWN', 'FAILED'], true],
      [['UNKNOWN', 'PUBLISHED', { expectedHash: hash, verifiedHash: hash }], true],
      [['UNKNOWN', 'PUBLISHED'], false],
    ];
    for (const [args, expected] of cases) expect(isContentReleaseTransitionAllowed(...args)).toBe(expected);
  });

  it('三版本快照与审批/发布类型合同兼容', () => {
    const versions: ContentVersionSnapshot = { workingHash: '1'.repeat(64), publishedHash: '2'.repeat(64), indexedHash: '3'.repeat(64) };
    expect(new Set(Object.values(versions)).size).toBe(3);

    const target = { kind: 'content' as const, slug: 'post-a' };
    const mkBinding = <A extends ContentApprovalBinding['action']>(action: A): ContentApprovalBinding & { action: A } => ({
      action, target, baseHash: '1'.repeat(64), candidateHash: '2'.repeat(64), grantId: 'grant-a', grantRevision: 2,
    });
    const change: ContentChange = {
      id: 'change-a', action: 'apply-candidate', target, baseHash: '1'.repeat(64), candidateHash: '2'.repeat(64),
      candidateRef: 'candidate-a', sourceRunId: null, state: 'APPROVED',
      applyApproval: { id: 'a1', binding: mkBinding('apply-candidate'), bindingHash: '3'.repeat(64), approvedBy: 'owner', approvedAt: '2026-09-25T00:00:00.000Z' },
      appliedHash: null, requestKey: 'k1', createdAt: '2026-09-25T00:00:00.000Z', updatedAt: '2026-09-25T00:00:00.000Z',
    };
    const release: ContentRelease = {
      id: 'release-a', changeId: change.id, action: 'publish-website', target, baseHash: '1'.repeat(64), sourceHash: '2'.repeat(64),
      publishApproval: { id: 'a2', binding: mkBinding('publish-website'), bindingHash: '4'.repeat(64), approvedBy: 'owner', approvedAt: '2026-09-25T00:00:00.000Z' },
      stage: 'PREPARED', assistantIndexState: 'PENDING', manifestHash: null, manifestRef: null, gitCommit: null,
      publishedSnapshotId: null, verifiedHash: null, verifiedAt: null, errorCode: null, requestKey: 'k2',
      createdAt: '2026-09-25T00:00:00.000Z', updatedAt: '2026-09-25T00:00:00.000Z',
    };
    expect(change.applyApproval?.binding.action).toBe('apply-candidate');
    expect(release.publishApproval.binding.action).toBe('publish-website');
  });
});
