import { describe, expect, it } from 'vitest';
import { isRunTerminal, READ_ONLY_PROFILE, TERMINAL_RUN_STATES, type RunState } from './agent-execution.js';

describe('Agent 运行终态与只读工具集', () => {
  it.each([
    ['SUCCEEDED', true],
    ['FAILED', true],
    ['CANCELLED', true],
    ['QUEUED', false],
    ['CLAIMED', false],
    ['RUNNING', false],
    ['STOPPING', false],
    ['UNKNOWN', false],
  ] as const)('isRunTerminal(%s) = %s', (state: RunState, expected) => {
    expect(isRunTerminal(state)).toBe(expected);
  });

  it('TERMINAL_RUN_STATES 与 READ_ONLY_PROFILE 保持稳定', () => {
    expect(TERMINAL_RUN_STATES).toEqual(['SUCCEEDED', 'FAILED', 'CANCELLED']);
    expect(READ_ONLY_PROFILE).toEqual({ id: 'read-only', version: 1 });
  });
});
