/**
 * DshAgentRunner — DshAgentRunner 的 dsh 实现（卡口 nextStep 常驻短调用）。
 * 复用常驻实例把冷启动成本摊到进程生命周期，并发请求经轻量锁串行。
 */
import { Inject, Injectable, Optional } from '@nestjs/common';
import { extractJsonObject } from '@walker/shared';
import { APP_CONFIG, type AppConfigPort } from '../config/config.port';
import { FsModelDirectory } from './fs-model-directory';
import {
  type HarnessRuntimeFactory,
  type HarnessRuntimeLike,
} from './harness-assistant.adapter';
import { textDelta } from './harness-runtime.adapter';
import { buildHarnessRuntimeFactory } from '../runtime/harness-launch';

export interface AgentRunInput {
  prompt: string;
  cwd: string;
  outputSchemaPath?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  sessionId?: string;
  onText?: (rawDelta: string) => void;
}

export interface AgentRunResult {
  output: unknown;
  rawEvents: unknown[];
  elapsedMs: number;
  sessionId?: string;
}

export const DSH_STAGE_TIMEOUT_MS = 10 * 60 * 1000;

type RunOutcome = { sessionId: string; finalResponse: unknown };

@Injectable()
export class DshAgentRunner {
  private resident: HarnessRuntimeLike | null = null;
  private shortLock: Promise<unknown> = Promise.resolve();

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfigPort,
    /** 测试注入假工厂用；生产经 kernel useFactory 构造，不参与 DI 解析 */
    private readonly runtimeFactory: HarnessRuntimeFactory | null = null,
    @Optional() @Inject(FsModelDirectory) private readonly modelDirectory?: FsModelDirectory | null,
  ) {}

  async run(input: AgentRunInput): Promise<AgentRunResult> {
    if (!this.config.isAiEnabled()) throw new Error('ai-disabled');
    const factory = this.runtimeFactory ?? buildHarnessRuntimeFactory({
      audience: 'public',
      modelDirectory: this.modelDirectory ?? undefined,
    });
    return this.runResident(factory, input);
  }

  /** 常驻实例 + 轻量锁串行（同一 JSON-RPC 连接不并发） */
  private async runResident(
    factory: HarnessRuntimeFactory,
    input: AgentRunInput,
  ): Promise<AgentRunResult> {
    const prev = this.shortLock;
    let release!: () => void;
    this.shortLock = new Promise<void>((r) => {
      release = r;
    });
    await prev.catch(() => {});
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
    } finally {
      release();
    }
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
    const timed = await Promise.race([
      runPromise,
      new Promise<null>((r) => setTimeout(() => r(null), input.timeoutMs ?? DSH_STAGE_TIMEOUT_MS)),
      ...(input.signal
        ? [new Promise<null>((r) => input.signal!.addEventListener('abort', () => r(null), { once: true }))]
        : []),
    ]);
    if (!timed) {
      runPromise.catch(() => {});
      throw new Error(input.signal?.aborted ? 'runner-aborted' : 'runner-timeout');
    }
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
    return { output, rawEvents: [], elapsedMs: Date.now() - started, sessionId: timed.sessionId };
  }
}
