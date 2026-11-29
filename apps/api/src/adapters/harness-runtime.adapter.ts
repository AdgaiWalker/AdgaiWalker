/**
 * DeepSeek Harness 的 RuntimePort。SDK 0.1.5-rc.3 与同版本 dsh 才允许启动。
 * 一次只跑一个调用；会话绑定访客和 Agent 修订；不写发布状态。
 */
import { createRequire } from 'node:module';
import type {
  RuntimeEvent,
  RuntimeExitProof,
  RuntimePort,
  RuntimeRunRequest,
  RuntimeRunResult,
} from '../ports/runtime.port';
import { buildHarnessRuntimeFactory, type HarnessLaunchOptions } from '../runtime/harness-launch';
import {
  classifyError,
  classifyModelText,
  nativeResourceFromNotification,
  readRuntimeUsage,
  textDelta,
  textOf,
} from './harness-protocol';

export { classifyModelText, readRuntimeUsage, textDelta } from './harness-protocol';

const requireModule = createRequire(__filename);

export interface SdkRuntime {
  start?: () => Promise<void>;
  run(
    input: string,
    opts?: { sessionId?: string; onNotification?: (notification: unknown) => void },
  ): Promise<{ sessionId: string; finalResponse: unknown }>;
  close(): Promise<void>;
}

export function readInstalledRuntimeVersions(): { sdk: string; runtime: string } {
  const sdk = requireModule('@deepseek-ai/dsh-sdk-client/package.json') as { version: string };
  const runtime = requireModule('@deepseek-ai/dsh/package.json') as { version: string };
  return { sdk: sdk.version, runtime: runtime.version };
}

function ownerKey(owner: RuntimeRunRequest['owner']): string | null {
  if (!owner.visitorKey || !owner.agentRevisionId) return null;
  return `${owner.visitorKey}\n${owner.agentRevisionId}`;
}

export class HarnessRuntimeAdapter implements RuntimePort {
  private runtime: SdkRuntime | null = null;
  private runtimeAgentId: string | null = null;
  private runtimePersona: string | null = null;
  private runtimeSelection: string | null = null;
  private readonly sessions = new Map<string, string>();
  private readonly listeners = new Set<(event: RuntimeEvent) => void>();
  private inflight = false;
  private mismatch = false;

  constructor(
    private readonly factory: (agentId: string | null, persona?: string | null, selection?: { providerId?: string | null; modelId?: string | null }) => SdkRuntime,
    private readonly versions: () => { sdk: string; runtime: string } = readInstalledRuntimeVersions,
  ) {}

  async start(owner?: RuntimeRunRequest['owner']): Promise<void> {
    await this.ensureRuntime(owner?.agentId ?? null, owner?.systemPrompt ?? null, owner);
  }

  private clearRuntimeState(): void {
    this.runtime = null;
    this.runtimeAgentId = null;
    this.runtimePersona = null;
    this.runtimeSelection = null;
  }

  /** 按指定 Agent + 修订提示词 + 模型路由确保实例，任一维度变化即关闭旧实例重建。 */
  private async ensureRuntime(agentId: string | null, persona?: string | null, selection?: { providerId?: string | null; modelId?: string | null }): Promise<void> {
    const versions = this.versions();
    if (versions.sdk !== versions.runtime) {
      this.mismatch = true;
      throw new Error('version-mismatch');
    }
    this.mismatch = false;
    const nextPersona = persona?.trim() ? persona.trim() : null;
    const nextSelection = `${selection?.providerId ?? ''}\n${selection?.modelId ?? ''}`;
    if (this.runtime && this.runtimeAgentId === agentId && this.runtimePersona === nextPersona && this.runtimeSelection === nextSelection) return;
    if (this.runtime) await this.close();
    this.runtime = this.factory(agentId, nextPersona, selection);
    this.runtimeAgentId = agentId;
    this.runtimePersona = nextPersona;
    this.runtimeSelection = nextSelection;
    try {
      await this.runtime.start?.();
    } catch (error) {
      console.error('[harness-runtime] start failed', JSON.stringify({
        agentId, error: String((error as Error)?.message ?? error).slice(0, 300),
      }));
      this.clearRuntimeState();
      throw error;
    }
  }

  observe(listener: (event: RuntimeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async run(request: RuntimeRunRequest): Promise<RuntimeRunResult> {
    if (this.mismatch || this.versions().sdk !== this.versions().runtime) {
      this.mismatch = true;
      return { ok: false, failure: 'version-mismatch', sessionId: null };
    }
    const owner = ownerKey(request.owner);
    if (!owner) return { ok: false, failure: 'runtime-error', sessionId: request.sessionId ?? null };
    if (request.outputContract && request.prompt.includes(request.outputContract)) {
      return { ok: false, failure: 'duplicate-contract', sessionId: request.sessionId ?? null };
    }
    if (request.sessionId) {
      const bound = this.sessions.get(request.sessionId);
      if (bound && bound !== owner) return { ok: false, failure: 'session-owner-mismatch', sessionId: request.sessionId };
    }
    if (this.inflight) return { ok: false, failure: 'busy', sessionId: request.sessionId ?? null };

    this.inflight = true;
    const notifications: unknown[] = [];
    const seenSessionResources = new Set<string>();
    const sessionResourceWrites: Promise<void>[] = [];
    let sessionResourceError: unknown = null;
    try {
      await this.ensureRuntime(request.owner.agentId ?? null, request.owner.systemPrompt ?? null, request.owner);
      const runtime = this.runtime;
      if (!runtime) return { ok: false, failure: 'runtime-error', sessionId: request.sessionId ?? null };
      const currentSession = request.sessionId && (!request.freshPrompt || this.sessions.get(request.sessionId) === owner)
        ? request.sessionId : null;
      const rawPrompt = request.sessionId && !currentSession && request.freshPrompt
        ? request.freshPrompt : request.prompt;
      const prompt = request.outputContract ? `${rawPrompt}\n\n${request.outputContract}` : rawPrompt;
      const result = await runtime.run(prompt, {
        ...(currentSession ? { sessionId: currentSession } : {}),
        onNotification: (notification) => {
          notifications.push(notification);
          const resource = nativeResourceFromNotification(notification);
          const resourceKey = resource ? `${resource.kind}\n${resource.sessionId}` : null;
          if (resource && resourceKey && !seenSessionResources.has(resourceKey)) {
            seenSessionResources.add(resourceKey);
            sessionResourceWrites.push(Promise.resolve()
              .then(() => request.onSessionResource?.(resource))
              .then(() => undefined)
              .catch((error: unknown) => { sessionResourceError ??= error; }));
          }
          const text = textDelta(notification);
          if (text) this.emit({ kind: 'text', text }, request.observe);
        },
      });
      await Promise.all(sessionResourceWrites);
      if (sessionResourceError) throw sessionResourceError;
      const bound = this.sessions.get(result.sessionId);
      if (bound && bound !== owner) return { ok: false, failure: 'session-owner-mismatch', sessionId: result.sessionId };
      this.sessions.set(result.sessionId, owner);
      const text = textOf(result.finalResponse);
      const classified = classifyModelText(text);
      const usage = readRuntimeUsage(notifications);
      this.emit({ kind: 'usage', usage }, request.observe);
      return { ok: true, sessionId: result.sessionId, text, json: classified.json, usage, outputKind: classified.outputKind };
    } catch (error) {
      await Promise.all(sessionResourceWrites);
      const failure = classifyError(error);
      console.error('[harness-runtime] run failed', JSON.stringify({
        agentId: request.owner.agentId ?? null,
        failure,
        errorName: (error as Error)?.name ?? typeof error,
        error: String((error as Error)?.message ?? error).slice(0, 500),
      }));
      if (failure === 'transport-closed') {
        const dead = this.runtime;
        this.clearRuntimeState();
        void dead?.close().catch(() => {});
      }
      return { ok: false, failure, sessionId: request.sessionId ?? null };
    } finally {
      this.inflight = false;
    }
  }

  async close(): Promise<RuntimeExitProof> {
    this.listeners.clear();
    const runtime = this.runtime;
    if (!runtime) {
      this.clearRuntimeState();
      this.sessions.clear();
      return { exited: true };
    }
    await runtime.close();
    this.clearRuntimeState();
    this.sessions.clear();
    return { exited: true };
  }

  private emit(event: RuntimeEvent, direct?: (event: RuntimeEvent) => void): void {
    direct?.(event);
    for (const listener of this.listeners) listener(event);
  }
}

export function harnessRuntimeAdapter(launch: HarnessLaunchOptions): HarnessRuntimeAdapter {
  const create = buildHarnessRuntimeFactory(launch);
  return new HarnessRuntimeAdapter((agentId, persona, selection) => create(agentId, persona, selection));
}
