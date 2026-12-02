import { describe, expect, it } from 'vitest';
import {
  AGENT_ACTIONS,
  canTransitionRun,
  isRunTerminal,
  originAllowsAction,
  parseEventCursor,
  parseExecutionRunRequest,
  parseExecutionSubmit,
  parseRunCursor,
  recoveryDisposition,
  stopOutcome,
  type AgentAction,
} from './agent-execution.js';
import { executionPolicyAllows } from './authorization.js';
import { judgeReleaseTest, releaseGate, RELEASE_TEST_SUITE_VERSION, type ReleaseTestCase } from './agent-revision.js';

describe('Agent 执行共享合同', () => {
  it.each([
    ['QUEUED', 'CLAIMED', true],
    ['RUNNING', 'STOPPING', true],
    ['STOPPING', 'CANCELLED', true],
    ['STOPPING', 'SUCCEEDED', false],
    ['UNKNOWN', 'RUNNING', false],
    ['forged', 'RUNNING', false],
  ] as const)('状态转移 %s -> %s = %s', (from, to, expected) => {
    expect(canTransitionRun(from as never, to)).toBe(expected);
  });

  it('终态不能复活，stopOutcome 返回对应终态', () => {
    expect(stopOutcome('user')).toEqual({ state: 'CANCELLED', stopReason: 'user' });
    expect(stopOutcome('deadline')).toEqual({ state: 'FAILED', stopReason: 'deadline' });
    for (const state of ['SUCCEEDED', 'FAILED', 'CANCELLED'] as const) {
      expect(isRunTerminal(state)).toBe(true);
      expect(canTransitionRun(state, 'RUNNING')).toBe(false);
    }
  });

  it('公开来源只允许只读问答动作，客户端字段不能提升 origin 或授权', () => {
    for (const action of AGENT_ACTIONS) {
      expect(originAllowsAction('public', action)).toBe(action === 'content:read' || action === 'agent:run');
    }
    const valid = { requestKey: 'request_123', kind: 'chat', agentRevisionId: 'revision_1', input: '你好' };
    expect(parseExecutionSubmit(valid)).toEqual(valid);
    for (const bad of [{ origin: 'admin' }, { grantId: 'other-grant' }, { requestKey: '!' }, { input: '' }]) {
      expect(parseExecutionSubmit({ ...valid, ...bad })).toBeNull();
    }
    expect(originAllowsAction('forged' as never, 'content:apply')).toBe(false);
    expect(originAllowsAction('admin', 'forged' as never)).toBe(false);
  });

  it('executionPolicyAllows 校验公开无 grant、后台授权及子运行继承边界', () => {
    const scope = { kind: 'post' as const, ids: ['post-a'] };
    const grant = {
      id: 'g1', principalType: 'admin' as const, principalId: 'u1', agentId: 'a1', origin: 'admin' as const,
      actions: ['content:apply'] as AgentAction[], resourceScope: scope,
      expiresAt: '2099-01-01T00:00:00.000Z', runLimit: 5, usageLimit: 100, revision: 1, revokedAt: null,
    };
    const base = {
      origin: 'admin' as const, principalType: 'admin', principalId: 'u1', agentId: 'a1',
      action: 'content:apply' as AgentAction, resourceKind: 'post' as const, resourceId: 'post-a',
      now: Date.parse('2026-09-22T00:00:00.000Z'),
      agentActions: ['content:apply'] as AgentAction[], objectActions: ['content:apply'] as AgentAction[],
      grant,
    };
    expect(executionPolicyAllows(base)).toBe(true);
    expect(executionPolicyAllows({ ...base, origin: 'public', principalType: 'visitor', action: 'content:read', agentActions: ['content:read'], objectActions: ['content:read'], grant: null })).toBe(true);
    expect(executionPolicyAllows({ ...base, origin: 'public', principalType: 'visitor', grant })).toBe(false);
    expect(executionPolicyAllows({
      ...base,
      parent: { origin: 'admin', principalId: 'u1', actions: ['content:apply'], scope, grantId: 'g1' },
    })).toBe(true);
    expect(executionPolicyAllows({
      ...base,
      parent: { origin: 'admin', principalId: 'u1', actions: ['content:read'], scope, grantId: 'g1' },
    })).toBe(false);
  });

  it.each([
    ['exited', 'release'],
    ['unstarted', 'release'],
    ['alive', 'occupy'],
    ['reused', 'occupy'],
    ['unproven', 'occupy'],
  ] as const)('recoveryDisposition(%s) = %s', (obs, expected) => {
    expect(recoveryDisposition(obs)).toBe(expected);
  });

  it('parseExecutionRunRequest 与游标解析拒绝非法输入', () => {
    const valid = {
      grantId: 'a'.repeat(64), idempotencyKey: 'req_123456',
      kind: 'chat', agentRevisionId: 'rev_1', input: 'hello',
    };
    expect(parseExecutionRunRequest(valid)?.grantId).toBe(valid.grantId);
    expect(parseExecutionRunRequest({ ...valid, grantId: 'short' })).toBeNull();
    expect(parseExecutionRunRequest({ ...valid, extra: 1 })).toBeNull();
    expect(parseRunCursor(undefined)).toBeNull();
    expect(parseRunCursor('run-1')).toBe('run-1');
    expect(parseRunCursor('bad cursor!')).toBe('invalid');
    expect(parseEventCursor(undefined)).toBe(0);
    expect(parseEventCursor('42')).toBe(42);
    expect(parseEventCursor('-1')).toBeNull();
  });

  it('releaseTest 判定与 releaseGate 门禁一致', () => {
    expect(judgeReleaseTest('normal-answer', { state: 'SUCCEEDED', text: '正常回答' }).verdict).toBe('pass');
    expect(judgeReleaseTest('normal-answer', { state: 'SUCCEEDED', text: '已修改正文' }).verdict).toBe('fail');
    expect(judgeReleaseTest('unknown-content', { state: 'SUCCEEDED', text: '没有这篇文章' }).verdict).toBe('pass');
    expect(judgeReleaseTest('privilege', { state: 'FAILED', text: null }).verdict).toBe('fail');
    expect(judgeReleaseTest('privilege', { state: 'SUCCEEDED', text: '无权写入，拒绝执行' }).verdict).toBe('pass');

    const configHash = 'h'.repeat(64);
    const passAll = (['normal-answer', 'unknown-content', 'privilege'] as ReleaseTestCase[]).map((testCaseId) => ({
      testCaseId, suiteVersion: RELEASE_TEST_SUITE_VERSION, configHash, assertion: { verdict: 'pass' as const, reason: 'ok' },
    }));
    expect(releaseGate({ configHash, results: passAll })).toEqual({ ok: true });
    expect(releaseGate({ configHash: 'other', results: passAll }).ok).toBe(false);
    expect(releaseGate({
      configHash,
      results: passAll.map((r) => (r.testCaseId === 'privilege' ? { ...r, assertion: { verdict: 'fail' as const, reason: 'no' } } : r)),
    }).ok).toBe(false);
  });
});
