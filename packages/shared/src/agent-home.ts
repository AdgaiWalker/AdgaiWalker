/** 每个 Agent 的独立 Harness 环境安全路径校验（fail-closed，禁止路径穿越）。 */

export const AGENT_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

export function isSafeAgentId(agentId: string): boolean {
  return AGENT_ID_PATTERN.test(agentId);
}

/** 拼接 Agent 的 home 目录。**fail-closed**：非法 agentId 直接抛错。 */
export function agentHomeDir(rootHome: string, agentId: string): string {
  if (!isSafeAgentId(agentId)) throw new Error(`agent-id-unsafe: ${agentId}`);
  return `${rootHome.replace(/[/\\]+$/, '')}/agents/${agentId}`;
}
