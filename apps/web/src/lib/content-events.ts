/**
 * 极轻量的正文更新订阅通道（零内容 JSON 依赖，避免首页/目录主包提前拉入 content-bodies.json）。
 */
import { useSyncExternalStore } from 'react';

let bodiesRevision = 0;
const bodiesListeners = new Set<() => void>();

export function notifyBodiesChanged(): void {
  bodiesRevision += 1;
  for (const listener of bodiesListeners) listener();
}

export function subscribeBodiesRevision(listener: () => void): () => void {
  bodiesListeners.add(listener);
  return () => {
    bodiesListeners.delete(listener);
  };
}

export function getBodiesRevision(): number {
  return bodiesRevision;
}

export function useBodiesRevision(): number {
  return useSyncExternalStore(subscribeBodiesRevision, getBodiesRevision, getBodiesRevision);
}
