import { Injectable } from '@nestjs/common';
import { sha256Hex } from '../common/crypto';

interface WindowState {
  count: number;
  windowStart: number;
  windowMs: number;
}

/** 进程内滑动窗口限流：按条目各自 windowMs 过期清理，支撑日窗口与高频防泄漏 */
@Injectable()
export class InMemoryRateLimiter {
  private readonly windows = new Map<string, WindowState>();
  private opsSinceCleanup = 0;
  private readonly maxEntries = 20_000;

  private cleanup(now: number): void {
    for (const [key, state] of this.windows.entries()) {
      if (now - state.windowStart >= state.windowMs) {
        this.windows.delete(key);
      }
    }
    if (this.windows.size > this.maxEntries) {
      let countToRemove = Math.floor(this.maxEntries * 0.2);
      for (const key of this.windows.keys()) {
        this.windows.delete(key);
        if (--countToRemove <= 0) break;
      }
    }
  }

  consume(key: string, limit: number, windowSec: number): boolean {
    const now = Date.now();
    this.opsSinceCleanup += 1;
    if (this.opsSinceCleanup > 500) {
      this.opsSinceCleanup = 0;
      this.cleanup(now);
    }

    const hashed = sha256Hex(key).slice(0, 24);
    const state = this.windows.get(hashed);
    const windowMs = windowSec * 1000;
    if (!state || now - state.windowStart >= windowMs) {
      this.windows.set(hashed, { count: 1, windowStart: now, windowMs });
      return true;
    }
    if (state.count >= limit) return false;
    state.count += 1;
    return true;
  }
}
