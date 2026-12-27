import fs from 'node:fs';
import path from 'node:path';
import type { JevRoiStatsView } from '@walker/shared/ops';
import { atomicWriteFile } from '../common/fs-atomic';

export type JevRoiStats = JevRoiStatsView;

function getCustomDataDir(): string | undefined {
  return process.env.WALKER_DATA_DIR?.trim() || undefined;
}

function getRoiFilePath(): string {
  const custom = getCustomDataDir();
  if (custom) return path.resolve(custom, 'jev-roi.json');
  return path.resolve(__dirname, '../../data/jev-roi.json');
}

function shouldSkipDefaultPersist(): boolean {
  return !getCustomDataDir() && Boolean(process.env.VITEST || process.env.NODE_ENV === 'test');
}

function emptyRoiState(): { stats: JevRoiStats; latencySum: number } {
  return {
    stats: {
      fastPathHits: 0,
      l1CacheHits: 0,
      networkCalls: 0,
      quotaExemptHits: 0,
      savedTokensEstimate: 0,
      avgLatencyMs: 0,
    },
    latencySum: 0,
  };
}

function loadRoiStats(): { stats: JevRoiStats; latencySum: number } {
  if (shouldSkipDefaultPersist()) return emptyRoiState();
  const file = getRoiFilePath();
  try {
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && typeof parsed.fastPathHits === 'number') {
        const stats: JevRoiStats = {
          fastPathHits: parsed.fastPathHits || 0,
          l1CacheHits: parsed.l1CacheHits || 0,
          networkCalls: parsed.networkCalls || 0,
          quotaExemptHits: parsed.quotaExemptHits || 0,
          savedTokensEstimate: parsed.savedTokensEstimate || 0,
          avgLatencyMs: parsed.avgLatencyMs || 0,
        };
        const latencySum =
          typeof parsed._latencySum === 'number'
            ? parsed._latencySum
            : stats.avgLatencyMs * stats.fastPathHits;
        return { stats, latencySum };
      }
    }
  } catch {
    // fallback to empty stats
  }
  return emptyRoiState();
}

let roiStats: JevRoiStats | null = null;
let totalLatencySum = 0;
let persistChain: Promise<void> = Promise.resolve();

function ensureLoaded(): JevRoiStats {
  if (!roiStats) {
    const loaded = loadRoiStats();
    roiStats = loaded.stats;
    totalLatencySum = loaded.latencySum;
  }
  return roiStats;
}

/** 串行原子落盘 ROI 统计；测试未指定 WALKER_DATA_DIR 时跳过默认 data 目录写盘。 */
function persistRoiStats(): void {
  if (shouldSkipDefaultPersist()) return;
  const stats = ensureLoaded();
  const file = getRoiFilePath();
  const payload = JSON.stringify({ ...stats, _latencySum: totalLatencySum }, null, 2);
  persistChain = persistChain
    .then(() => atomicWriteFile(file, payload, { mkdir: true, sync: false }))
    .catch(() => {});
}

export function getJevRoiStats(): JevRoiStats {
  return { ...ensureLoaded() };
}

export function recordQuotaExempt(): void {
  ensureLoaded().quotaExemptHits += 1;
  persistRoiStats();
}

export function recordJevDecision(latencyMs: number, isL1: boolean): void {
  const stats = ensureLoaded();
  stats.fastPathHits += 1;
  if (isL1) {
    stats.l1CacheHits += 1;
  } else {
    stats.networkCalls += 1;
  }
  // 每次拦截保守估计节省 1000 个大模型 Token（提示词上下文 800 + 生成 200）
  stats.savedTokensEstimate += 1000;
  totalLatencySum += latencyMs;
  stats.avgLatencyMs = Math.round(totalLatencySum / stats.fastPathHits);
  persistRoiStats();
}
