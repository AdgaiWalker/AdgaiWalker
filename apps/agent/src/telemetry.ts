/**
 * 工具调用观测（回写主站 FeatureEvent，featureKey=agent.mcp）。
 * 上报失败只落 stderr，永不抛错、永不阻断工具调用；stdout 留给 MCP stdio。
 */
import process from 'node:process';
import type { FeatureKey } from '@walker/shared/ops';
import type { TelemetryEvent } from './types.js';

export const TELEMETRY_TIMEOUT_MS = 3_000;
const FEATURE_KEY: FeatureKey = 'agent.mcp';

export interface TelemetryConfig {
  endpoint?: string;
  token?: string;
}

export class TelemetryReporter {
  private readonly endpoint: string;
  private readonly token: string | null;
  private warnedMissingToken = false;

  constructor(config: TelemetryConfig = {}) {
    this.endpoint = (config.endpoint ?? process.env.WALKER_ADMIN_URL ?? 'http://127.0.0.1:8788').replace(/\/+$/, '');
    const token = config.token ?? process.env.WALKER_ADMIN_TOKEN;
    this.token = token && token.trim().length > 0 ? token.trim() : null;
  }

  /** Fire-and-forget 上报；任何失败内部消化。 */
  record(event: TelemetryEvent): void {
    try {
      process.stderr.write(`${JSON.stringify({ ts: new Date().toISOString(), feature: FEATURE_KEY, ...event })}\n`);
    } catch {
      /* 日志写不出去也不能影响业务 */
    }
    void this.report(event);
  }

  private async report(event: TelemetryEvent): Promise<void> {
    if (!this.token) {
      if (!this.warnedMissingToken) {
        this.warnedMissingToken = true;
        process.stderr.write('[telemetry] 未配置 WALKER_ADMIN_TOKEN，仅本地记录（不假装已上报）\n');
      }
      return;
    }
    const props = { tool: event.tool, detail: event.detail ?? null };
    const results = await Promise.allSettled([
      this.post({ featureKey: FEATURE_KEY, event: 'attempt', actorType: 'owner', props }),
      this.post({
        featureKey: FEATURE_KEY,
        event: event.ok ? 'success' : 'fail',
        actorType: 'owner',
        failCode: event.ok ? null : 'empty-result',
        props,
      }),
    ]);
    for (const r of results) {
      if (r.status === 'rejected') {
        process.stderr.write(`[telemetry] 上报失败（已忽略）：${String(r.reason)}\n`);
      }
    }
  }

  private async post(payload: unknown): Promise<void> {
    const response = await fetch(`${this.endpoint}/admin/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-admin-token': this.token as string },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(TELEMETRY_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
  }
}
