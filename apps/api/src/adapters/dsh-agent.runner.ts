/**
 * DshAgentRunner — DshAgentRunner 的 dsh 实现（卡口 nextStep 常驻短调用）。
 * 复用全站唯一的 ResidentDshBroker，并发请求经唯一全局串行队列有序执行。
 */
import { Inject, Injectable, Optional, type OnModuleDestroy } from '@nestjs/common';
import { extractJsonObject } from '@walker/shared/assistant';
import { APP_CONFIG, type AppConfigPort } from '../config/config.port';
import { raceRuntimeCall } from '../runtime/harness-execution';
import {
  ResidentDshBroker,
  type HarnessRuntimeFactory,
  type HarnessRuntimeLike,
} from '../runtime/resident-dsh-broker';
import { FsModelDirectory } from './fs-model-directory';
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
  private readonly broker: ResidentDshBroker;
  private readonly ownsBroker: boolean;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfigPort,
    /** 支持注入共享 ResidentDshBroker（生产），或注入假工厂函数（单测）。 */
    runtimeFactoryOrBroker: HarnessRuntimeFactory | ResidentDshBroker | null = null,
    @Optional() @Inject(FsModelDirectory) modelDirectory?: FsModelDirectory | null,
  ) {
    if (runtimeFactoryOrBroker instanceof ResidentDshBroker) {
      this.broker = runtimeFactoryOrBroker;
      this.ownsBroker = false;
    } else {
      this.broker = new ResidentDshBroker(runtimeFactoryOrBroker, modelDirectory);
      this.ownsBroker = true;
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.ownsBroker) {
      await this.broker.drop();
    }
  }

  async run(input: AgentRunInput): Promise<AgentRunResult> {
    if (!this.config.isAiEnabled()) throw new Error('ai-disabled');
    return this.broker.run(async (runtime) => {
      try {
        return await this.execute(runtime, input);
      } catch (error) {
        // 超时和取消也不能复用仍在活动的 SDK 调用。先摘下常驻实例，确认关闭后再允许下一次。
        await this.broker.drop();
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
