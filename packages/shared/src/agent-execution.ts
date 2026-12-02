/** Agent 运行终态与只读工具集配置（供清理与沙箱启动使用）。 */

export type RunState =
  | 'QUEUED'
  | 'CLAIMED'
  | 'RUNNING'
  | 'STOPPING'
  | 'UNKNOWN'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'CANCELLED';

export const TERMINAL_RUN_STATES = ['SUCCEEDED', 'FAILED', 'CANCELLED'] as const;
export type TerminalRunState = (typeof TERMINAL_RUN_STATES)[number];

export function isRunTerminal(state: RunState): state is TerminalRunState {
  return (TERMINAL_RUN_STATES as readonly string[]).includes(state);
}

export const READ_ONLY_PROFILE = { id: 'read-only', version: 1 } as const;
