/**
 * DshAgentRunner — DshAgentRunner 的 dsh 实现（卡口 nextStep 常驻短调用）。
 * 复用常驻实例把冷启动成本摊到进程生命周期，并发请求经轻量锁串行。
 */
import { Inject, Injectable, Optional, type OnModuleDestroy } from '@nestjs/common';
import { extractJsonObject } from '@walker/shared';
import { APP_CONFIG, type AppConfigPort } from '../config/config.port';
import { createSerialQueue, raceRuntimeCall } from '../runtime/harness-execution';
import { buildHarnessRuntimeFactory } from '../runtime/harness-launch';
import { FsModelDirectory } from './fs-model-directory';
import {
  type HarnessRuntimeFactory,
  type HarnessRuntimeLike,
} from './harness-assistant.adapter';
import { textDelta } from './harness-protocol';

export interface AgentRunInput {
  prompt: string;
  cwd: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  sessionId?: string;
  onText?: (rawDelta: string) => void;
}

export interface AgentRunResult {
  output: unknown;
  elapsedMs: number;
  sessionId?: string;
}

export const DSH_STAGE_TIMEOUT_MS = 10 * 60 * 1000;

type RunOutcome = { sessionId: string; finalResponse: unknown };

@Injectable()
export class DshAgentRunner implements OnModuleDestroy {
  private resident: HarnessRuntimeLike | null = null;
  private cachedFactory: HarnessRuntimeFactory | null;
  private readonly serialQueue = createSerialQueue();

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfigPort,
    /** 测试注入假工厂用；生产经 kernel useFactory 构造，不参与 DI 解析 */
    runtimeFactory: HarnessRuntimeFactory | null = null,
    @Optional() @Inject(FsModelDirectory) private readonly modelDirectory?: FsModelDirectory | null,
  ) {
    this.cachedFactory = runtimeFactory;
  }

  async onModuleDestroy(): Promise<void> {
    const dead = this.resident;
    this.resident = null;
    await dead?.close().catch(() => {});
  }

  private getFactory(): HarnessRuntimeFactory {
    if (!this.cachedFactory) {
      this.cachedFactory = buildHarnessRuntimeFactory({
        audience: 'public',
        modelDirectory: this.modelDirectory ?? undefined,
      });
    }
    return this.cachedFactory;
  }

  async run(input: AgentRunInput): Promise<AgentRunResult> {
    if (!this.config.isAiEnabled()) throw new Error('ai-disabled');
    return this.runResident(this.getFactory(), input);
  }

  /** 常驻实例 + 轻量锁串行（同一 JSON-RPC 连接不并发） */
  private runResident(
    factory: HarnessRuntimeFactory,
    input: AgentRunInput,
  ): Promise<AgentRunResult> {
    return this.serialQueue.run(async () => {
      try {
        if (!this.resident) {
          this.resident = factory();
        }
        return await this.execute(this.resident, input);
      } catch (error) {
        // 超时和取消也不能复用仍在活动的 SDK 调用。先摘下常驻实例，确认关闭后再允许下一次。
        const dead = this.resident;
        this.resident = null;
        await dead?.close().catch(() => {});
        throw error;
      }
    });
  }

  private async execute(
    runtime: HarnessRuntimeLike,
    input: AgentRunInput,
  ): Promise<AgentRunResult> {
    const started = Date.now();
    const runPromise: Promise<RunOutcome> = runtime.run(input.prompt, {
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(input.onText
        ? {
            onNotification: (raw: unknown) => {
              const delta = textDelta(raw);
              if (delta) input.onText!(delta);
            },
          }
        : {}),
    });
    const raced = await raceRuntimeCall(
      runPromise,
      input.timeoutMs ?? DSH_STAGE_TIMEOUT_MS,
      input.signal,
    );
    if (raced.status !== 'ok') {
      throw new Error(raced.status === 'aborted' ? 'runner-aborted' : 'runner-timeout');
    }
    const timed = raced.value;
    let output: unknown;
    if (typeof timed.finalResponse === 'string') {
      const extracted = extractJsonObject(timed.finalResponse);
      if (extracted !== null) {
        output = extracted;
      } else {
        try {
          output = JSON.parse(timed.finalResponse);
        } catch {
          console.error('[dsh-runner] bad finalResponse:', typeof timed.finalResponse, JSON.stringify(timed.finalResponse).slice(0, 300));
          throw new Error('runner-output-invalid-json');
        }
      }
    } else {
      output = timed.finalResponse;
    }
    return { output, elapsedMs: Date.now() - started, sessionId: timed.sessionId };
  }
}
