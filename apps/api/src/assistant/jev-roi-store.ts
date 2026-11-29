import fs from 'node:fs';
import path from 'node:path';
import type { JevRoiStatsView } from '@walker/shared';

export type JevRoiStats = JevRoiStatsView;

function getRoiFilePath(): string {
  const custom = process.env.WALKER_DATA_DIR?.trim();
  if (custom) return path.resolve(custom, 'jev-roi.json');
  return path.resolve(__dirname, '../../data/jev-roi.json');
}

function loadRoiStats(): { stats: JevRoiStats; latencySum: number } {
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
  } catch {}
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

const loaded = loadRoiStats();
const roiStats: JevRoiStats = loaded.stats;
let totalLatencySum = loaded.latencySum;
let persistChain: Promise<void> = Promise.resolve();

/** 串行异步落盘 ROI 统计，避免在快路径命中时用同步写入阻塞事件循环。 */
function persistRoiStats(): void {
  const file = getRoiFilePath();
  const payload = JSON.stringify({ ...roiStats, _latencySum: totalLatencySum }, null, 2);
  persistChain = persistChain
    .then(async () => {
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      await fs.promises.writeFile(file, payload, 'utf8');
    })
    .catch(() => {});
}

export function getJevRoiStats(): JevRoiStats {
  return { ...roiStats };
}

export function recordQuotaExempt(): void {
  roiStats.quotaExemptHits += 1;
  persistRoiStats();
}

export function recordJevDecision(latencyMs: number, isL1: boolean): void {
  roiStats.fastPathHits += 1;
  if (isL1) {
    roiStats.l1CacheHits += 1;
  } else {
    roiStats.networkCalls += 1;
  }
  // 每次拦截保守估计节省 1000 个大模型 Token（提示词上下文 800 + 生成 200）
  roiStats.savedTokensEstimate += 1000;
  totalLatencySum += latencyMs;
  roiStats.avgLatencyMs = Math.round(totalLatencySum / roiStats.fastPathHits);
  persistRoiStats();
}
