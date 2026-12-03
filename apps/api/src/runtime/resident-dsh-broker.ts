/**
 * ResidentDshBroker — 全站唯一的公用常驻 dsh 子进程托管器（单实例宪法）。
 * 所有公开 AI 入口（/assistant 与 /intake）共享同一个常驻 runtime 与同一条 FIFO 串行队列，
 * 彻底消除 2C2G 盒子上的多 dsh 并发冷启与内存竞争。
 */
import { Injectable, Optional, type OnModuleDestroy } from '@nestjs/common';
import type { FsModelDirectory } from '../adapters/fs-model-directory';
import {
  createSerialQueue,
  type SerialQueueTiming,
} from './harness-execution';
import { buildHarnessRuntimeFactory } from './harness-launch';

/** 与 SDK RunResult 对齐的最小面（测试可注入假件）；onNotification 为流式钩子 */
export interface HarnessRuntimeLike {
  run(
    input: string,
    opts?: {
      sessionId?: string;
      onNotification?: (n: unknown) => void;
    },
  ): Promise<{ sessionId: string; finalResponse: unknown }>;
  close(): Promise<void>;
}

export type HarnessRuntimeFactory = () => HarnessRuntimeLike;

@Injectable()
export class ResidentDshBroker implements OnModuleDestroy {
  private runtime: HarnessRuntimeLike | null = null;
  private factory: HarnessRuntimeFactory | null;
  private readonly queue = createSerialQueue();

  constructor(
    factory: HarnessRuntimeFactory | null = null,
    @Optional() private readonly modelDirectory?: FsModelDirectory | null,
  ) {
    this.factory = factory;
  }

  private getFactory(): HarnessRuntimeFactory {
    if (!this.factory) {
      this.factory = buildHarnessRuntimeFactory({
        audience: 'public',
        modelDirectory: this.modelDirectory ?? undefined,
      }) as HarnessRuntimeFactory;
    }
    return this.factory;
  }

  run<T>(
    fn: (runtime: HarnessRuntimeLike, timing: SerialQueueTiming) => Promise<T>,
    options?: { maxWaiters?: number },
  ): Promise<T> {
    return this.queue.run(async (timing) => {
      if (!this.runtime) {
        this.runtime = this.getFactory()();
      }
      return fn(this.runtime, timing);
    }, options);
  }

  async drop(): Promise<void> {
    const dead = this.runtime;
    this.runtime = null;
    await dead?.close().catch(() => {});
  }

  async onModuleDestroy(): Promise<void> {
    await this.drop();
  }
}
