/**
 * DshAgentRunner — AGENT_RUNNER 的 dsh 实现（卡口 nextStep + 工作站配方共用）。
 * 2026-09-06 定案（TODO-MAINLINE M2）：codex 线退役，单 dsh 运行时服务全部 AI 用例。
 *
 * 两种执行形态（M2 冒烟修正）：
 * - 短调用（调用方显式传 timeoutMs ≤ 60s，即卡口 nextStep 的 15s 预算）：复用
 *   **常驻实例**——per-run 冷启动可能吃满 15s 预算导致 AI 永远超时兜底，常驻实例
 *   把冷启动成本摊到进程生命周期；并发短调用经轻量锁串行（同一 JSON-RPC 连接）。
 * - 长调用（无 timeoutMs，即工作站配方，默认 10 分钟）：**独立实例跑完即关**，
 *   不与常驻实例和助手互相拖累；2C2G 并发 dsh 实例 ≤2（配方互斥 1 + 常驻 1 + 助手 1 属上限场景）。
 *
 * 语义与安全：站主面无规则兜底（失败如实抛错）；经 node + args 直启（无 shell），
 * prompt 走 JSON-RPC stdin，永不进命令行。
 */
import { Inject, Injectable, Optional } from '@nestjs/common';
import { extractJsonObject } from '@walker/shared';
import type { AgentRunInput, AgentRunResult, AgentRunnerPort } from '../ports/agent-runner.port';
import { APP_CONFIG, type AppConfigPort } from '../config/config.port';
import { MODEL_DIRECTORY, type ModelDirectoryPort } from '../ports/model-directory.port';
import {
  type HarnessRuntimeFactory,
  type HarnessRuntimeLike,
} from './harness-assistant.adapter';
import { textDelta } from './harness-runtime.adapter';
import { buildHarnessRuntimeFactory } from '../runtime/harness-launch';
import { credentialPool } from '../runtime/credential-pool';


/** 工作站阶段默认预算：配方单阶段最长 10 分钟（与原实现一致） */
export const DSH_STAGE_TIMEOUT_MS = 10 * 60 * 1000;

/** 短调用阈值：显式预算不超过它视为短调用（复用常驻实例） */
export const DSH_SHORT_CALL_MS = 60_000;

/**
 * 追加输出合同（仅工作站配方长调用使用）。ProductionService 的配方 prompt 没有自带
 * 输出格式指令，这里补上 JSON 契约。短调用（卡口 nextStep）的 prompt 自带合同
 * （buildAiNextStepPrompt），再追加会造成双合同冲突——实测把生成从 7s 拖到 45s+
 * （2026-09-06 生产 A/B 探针），15s 预算必然超时，因此短调用一律原样透传。
 */
export function withJsonOutputContract(prompt: string): string {
  return [
    prompt,
    '',
    '输出合同：只输出一个 JSON 对象，格式 {"recipeVersion":1,"stage":"<回传原 stage>","output":{…}}；不要输出任何其他文字。',
  ].join('\n');
}

type RunOutcome = { sessionId: string; finalResponse: unknown };

@Injectable()
export class DshAgentRunner implements AgentRunnerPort {
  private resident: HarnessRuntimeLike | null = null;
  private residentGeneration = 0;
  private shortLock: Promise<unknown> = Promise.resolve();

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfigPort,
    /** 测试注入假工厂用；生产经 kernel useFactory 构造，不参与 DI 解析 */
    private readonly runtimeFactory: HarnessRuntimeFactory | null = null,
    @Optional() @Inject(MODEL_DIRECTORY) private readonly modelDirectory?: ModelDirectoryPort | null,
  ) {}

  async run(input: AgentRunInput): Promise<AgentRunResult> {
    if (!this.config.isAiEnabled()) throw new Error('ai-disabled');
    const isShortCall =
      input.timeoutMs !== undefined && input.timeoutMs <= DSH_SHORT_CALL_MS;
    // 短调用是访客卡口，长调用是后台工作站；会话目录按这个分界分开。
    const factory = this.runtimeFactory ?? buildHarnessRuntimeFactory({
      audience: isShortCall ? 'public' : 'admin',
      modelDirectory: this.modelDirectory ?? undefined,
    });
    return isShortCall ? this.runResident(factory, input) : this.runIsolated(factory, input);
  }

  /** 短调用：常驻实例 + 轻量锁串行（同一 JSON-RPC 连接不并发） */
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
      if (this.resident && this.residentGeneration !== credentialPool.generation) {
        const stale = this.resident;
        this.resident = null;
        await stale.close().catch(() => {});
      }
      if (!this.resident) {
        this.resident = factory();
        this.residentGeneration = credentialPool.generation;
      }
      return await this.execute(this.resident, input, false);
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

  /** 长调用：独立实例，跑完即关 */
  private async runIsolated(
    factory: HarnessRuntimeFactory,
    input: AgentRunInput,
  ): Promise<AgentRunResult> {
    const runtime = factory();
    try {
      return await this.execute(runtime, input, true);
    } finally {
      await runtime.close().catch(() => {});
    }
  }

  private async execute(
    runtime: HarnessRuntimeLike,
    input: AgentRunInput,
    appendContract: boolean,
  ): Promise<AgentRunResult> {
    const started = Date.now();
    const prompt = appendContract ? withJsonOutputContract(input.prompt) : input.prompt;
    const runPromise: Promise<RunOutcome> = runtime.run(prompt, {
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
