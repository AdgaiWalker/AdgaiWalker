import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyedRetryScheduler, resolveBackoffDelayMs } from './retry-scheduler';

describe('KeyedRetryScheduler', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv, NODE_ENV: 'test' };
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env = originalEnv;
  });

  it('skips scheduling in NODE_ENV=test when no positive override env is set', () => {
    delete process.env.WALKER_AUTO_VERIFY_DELAY_MS;
    expect(resolveBackoffDelayMs([100, 200], 0)).toBeNull();

    const scheduler = new KeyedRetryScheduler();
    const run = vi.fn(async () => true);
    expect(scheduler.schedule('k1', [100, 200], run)).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it('retries with override delay until run resolves true', async () => {
    process.env.WALKER_AUTO_VERIFY_DELAY_MS = '25';
    const scheduler = new KeyedRetryScheduler();
    const run = vi
      .fn<() => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const onExhausted = vi.fn();

    expect(scheduler.schedule('k1', [100, 200, 300], run, { onExhausted })).toBe(true);
    await vi.advanceTimersByTimeAsync(25);
    expect(run).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(25);
    expect(run).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(100);
    expect(run).toHaveBeenCalledTimes(2);
    expect(onExhausted).not.toHaveBeenCalled();
  });

  it('invokes onExhausted after the final failing or throwing attempt', async () => {
    process.env.WALKER_AUTO_VERIFY_DELAY_MS = '10';
    const scheduler = new KeyedRetryScheduler();
    const boom = new Error('network-down');
    const run = vi
      .fn<() => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(boom);
    const onExhausted = vi.fn();

    scheduler.schedule('k2', [50, 100], run, { onExhausted });
    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(10);
    expect(run).toHaveBeenCalledTimes(2);
    expect(onExhausted).toHaveBeenCalledTimes(1);
    expect(onExhausted).toHaveBeenCalledWith(boom);
  });

  it('cancels prior timer for same key and clears all timers on clearAll()', async () => {
    process.env.WALKER_AUTO_VERIFY_DELAY_MS = '50';
    const scheduler = new KeyedRetryScheduler();
    const first = vi.fn(async () => true);
    const second = vi.fn(async () => true);

    scheduler.schedule('same', [50], first);
    scheduler.schedule('same', [50], second);
    await vi.advanceTimersByTimeAsync(50);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);

    const third = vi.fn(async () => true);
    scheduler.schedule('other', [50], third);
    scheduler.clearAll();
    await vi.advanceTimersByTimeAsync(100);
    expect(third).not.toHaveBeenCalled();
  });

  it('does not re-arm or call onExhausted when cancelled or cleared mid-flight', async () => {
    process.env.WALKER_AUTO_VERIFY_DELAY_MS = '10';
    const scheduler = new KeyedRetryScheduler();
    let resolveRun!: (v: boolean) => void;
    const run = vi.fn(
      () => new Promise<boolean>((resolve) => {
        resolveRun = resolve;
      }),
    );
    const onExhausted = vi.fn();

    scheduler.schedule('inflight', [10, 20], run, { onExhausted });
    await vi.advanceTimersByTimeAsync(10);
    expect(run).toHaveBeenCalledTimes(1);

    scheduler.cancel('inflight');
    resolveRun(false);
    await vi.advanceTimersByTimeAsync(50);
    expect(run).toHaveBeenCalledTimes(1);
    expect(onExhausted).not.toHaveBeenCalled();

    const scheduler2 = new KeyedRetryScheduler();
    let resolveRun2!: (v: boolean) => void;
    const run2 = vi.fn(() => new Promise<boolean>((resolve) => { resolveRun2 = resolve; }));
    const onExhausted2 = vi.fn();
    scheduler2.schedule('last', [10], run2, { onExhausted: onExhausted2 });
    await vi.advanceTimersByTimeAsync(10);
    scheduler2.clearAll();
    resolveRun2(false);
    await vi.advanceTimersByTimeAsync(20);
    expect(onExhausted2).not.toHaveBeenCalled();
    expect(scheduler2.schedule('after-clear', [10], run2)).toBe(false);
  });
});
