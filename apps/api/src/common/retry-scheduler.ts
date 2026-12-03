/**
 * 解析退避延迟：测试环境默认不启动后台定时器（除非显式注入正数 overrideEnvVar），
 * 避免长寿命 unref 定时器干扰单测退出。
 */
export function resolveBackoffDelayMs(
  delaysMs: readonly number[],
  attempt: number,
  overrideEnvVar = 'WALKER_AUTO_VERIFY_DELAY_MS',
): number | null {
  const overrideRaw = Number(process.env[overrideEnvVar]);
  const hasOverride = Number.isFinite(overrideRaw) && overrideRaw > 0;
  if (process.env.NODE_ENV === 'test' && !hasOverride) return null;
  if (attempt < 0 || attempt >= delaysMs.length) return null;
  return hasOverride ? overrideRaw : delaysMs[attempt]!;
}

export interface RetryScheduleOptions {
  overrideEnvVar?: string;
  onExhausted?: (err?: unknown) => Promise<void> | void;
}

/** 按 key 去重的退避重试调度器，统一托管定时器替换、unref 与模块销毁清理。 */
export class KeyedRetryScheduler {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly epochs = new Map<string, number>();
  private disposed = false;

  schedule(
    key: string,
    delaysMs: readonly number[],
    run: (ctx: { attempt: number; isLast: boolean }) => Promise<boolean>,
    opts: RetryScheduleOptions = {},
    attempt = 0,
  ): boolean {
    if (this.disposed) return false;
    const delayMs = resolveBackoffDelayMs(delaysMs, attempt, opts.overrideEnvVar);
    if (delayMs === null) return false;
    const isLast = attempt >= delaysMs.length - 1;
    this.cancel(key);
    const epoch = (this.epochs.get(key) ?? 0) + 1;
    this.epochs.set(key, epoch);

    const timer = setTimeout(() => {
      this.timers.delete(key);
      if (this.disposed || this.epochs.get(key) !== epoch) return;
      void run({ attempt, isLast })
        .then(async (done) => {
          if (done || this.disposed || this.epochs.get(key) !== epoch) return;
          if (isLast) await opts.onExhausted?.();
          else this.schedule(key, delaysMs, run, opts, attempt + 1);
        })
        .catch(async (err: unknown) => {
          if (this.disposed || this.epochs.get(key) !== epoch) return;
          if (isLast) await opts.onExhausted?.(err);
          else this.schedule(key, delaysMs, run, opts, attempt + 1);
        });
    }, delayMs);
    timer.unref?.();
    this.timers.set(key, timer);
    return true;
  }

  cancel(key: string): void {
    this.epochs.set(key, (this.epochs.get(key) ?? 0) + 1);
    const existing = this.timers.get(key);
    if (existing) {
      clearTimeout(existing);
      this.timers.delete(key);
    }
  }

  clearAll(): void {
    this.disposed = true;
    for (const key of this.epochs.keys()) {
      this.epochs.set(key, (this.epochs.get(key) ?? 0) + 1);
    }
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }
}
