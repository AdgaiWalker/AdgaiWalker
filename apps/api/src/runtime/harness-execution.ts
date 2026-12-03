/**
 * Harness 执行原语：串行排队（含容量熔断）、超时/abort 竞争、以及 SSE 字段增量裁剪。
 */
export class SerialQueueFullError extends Error {
  constructor() {
    super('serial-queue-full');
    this.name = 'SerialQueueFullError';
  }
}

export interface SerialQueueTiming {
  enqueuedAt: number;
  lockedAt: number;
  waitMs: number;
}

export interface SerialQueue {
  run<T>(fn: (timing: SerialQueueTiming) => Promise<T>, options?: { maxWaiters?: number }): Promise<T>;
}

/**
 * 进程内单飞 FIFO 队列；给定 maxWaiters 时在队满时立即抛 SerialQueueFullError，
 * 无论成功或抛错均在 finally 中释放锁，避免卡死后续请求。
 */
export function createSerialQueue(maxWaiters?: number): SerialQueue {
  let tail: Promise<unknown> = Promise.resolve();
  let waiters = 0;
  return {
    async run<T>(fn: (timing: SerialQueueTiming) => Promise<T>, options?: { maxWaiters?: number }): Promise<T> {
      const limit = options?.maxWaiters ?? maxWaiters;
      if (limit !== undefined && waiters >= limit) {
        throw new SerialQueueFullError();
      }
      const enqueuedAt = Date.now();
      waiters += 1;
      const prev = tail;
      let release!: () => void;
      tail = new Promise<void>((resolve) => {
        release = resolve;
      });
      await prev.catch(() => {});
      waiters -= 1;
      const lockedAt = Date.now();
      try {
        return await fn({ enqueuedAt, lockedAt, waitMs: lockedAt - enqueuedAt });
      } finally {
        release();
      }
    },
  };
}

export type RuntimeCallOutcome<T> =
  | { status: 'ok'; value: T }
  | { status: 'timeout' }
  | { status: 'aborted' };

/**
 * 让 SDK 调用与 timeout / AbortSignal 公平竞争，始终在 finally 中清理定时器与事件监听；
 * 若超时或中止，给后台未决 Promise 挂 noop catch，防止 UnhandledRejection。
 */
export async function raceRuntimeCall<T>(
  runPromise: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<RuntimeCallOutcome<T>> {
  if (signal?.aborted) {
    runPromise.catch(() => {});
    return { status: 'aborted' };
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    const racers: Array<Promise<RuntimeCallOutcome<T>>> = [
      runPromise.then((value) => ({ status: 'ok' as const, value })),
      new Promise<RuntimeCallOutcome<T>>((resolve) => {
        timer = setTimeout(() => resolve({ status: 'timeout' }), timeoutMs);
        timer.unref?.();
      }),
    ];
    if (signal) {
      racers.push(
        new Promise<RuntimeCallOutcome<T>>((resolve) => {
          onAbort = () => resolve({ status: 'aborted' });
          signal.addEventListener('abort', onAbort, { once: true });
        }),
      );
    }
    const outcome = await Promise.race(racers);
    if (outcome.status !== 'ok') runPromise.catch(() => {});
    return outcome;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }
}

/** 增量缓冲抽取器：仅当目标 JSON 字段已闭合可见部分发生增长时回调 delta。 */
export function createIncrementalFieldEmitter(
  extractVisible: (buffer: string) => string,
  onDelta: (delta: string) => void,
): (rawDelta: string) => void {
  let buffer = '';
  let visibleLength = 0;
  return (rawDelta: string) => {
    buffer += rawDelta;
    const visible = extractVisible(buffer);
    if (visible.length > visibleLength) {
      onDelta(visible.slice(visibleLength));
      visibleLength = visible.length;
    }
  };
}
