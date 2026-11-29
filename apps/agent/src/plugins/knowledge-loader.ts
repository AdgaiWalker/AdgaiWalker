/**
 * 知识索引磁盘装载与 fail-closed 校验：
 * 支持私有开发读取（content.json）与与 API 同源的公开快照读取（active.json + snapshots/ + deny.json）。
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  parsePublicDenyList,
  verifyPublicSnapshot,
  type PublicSnapshotManifest,
} from '@walker/shared';
import type { KnowledgeEntry } from '../types.js';

/** 撤销集合状态：无文件=空集合；损坏/形状不符=全部撤销（fail-closed）。 */
export type DenyState = ReadonlySet<string> | 'deny-all';

export interface LoadedKnowledgeSource {
  entries: KnowledgeEntry[];
  collectionHash: string | null;
  fingerprint: string;
}

const sha256Hex = (text: string): string => createHash('sha256').update(text).digest('hex');

/** 与 API 的 FsPublicSnapshotRepository 同一份读取与校验规则（fail-closed）。 */
export function readActiveSnapshot(root: string): PublicSnapshotManifest {
  const pointerPath = path.join(root, 'active.json');
  if (!fs.existsSync(pointerPath)) throw new Error('snapshot-unavailable');
  let pointer: { collectionHash?: string };
  try {
    pointer = JSON.parse(fs.readFileSync(pointerPath, 'utf8')) as { collectionHash?: string };
  } catch {
    throw new Error('snapshot-unavailable');
  }
  if (!pointer || typeof pointer !== 'object' || typeof pointer.collectionHash !== 'string' || !pointer.collectionHash) {
    throw new Error('snapshot-unavailable');
  }
  const file = path.join(root, 'snapshots', `${pointer.collectionHash}.json`);
  if (!fs.existsSync(file)) throw new Error('snapshot-unavailable');
  let snapshot: unknown;
  try {
    snapshot = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new Error('snapshot-unavailable');
  }
  if (!verifyPublicSnapshot(snapshot, sha256Hex) || snapshot.collectionHash !== pointer.collectionHash) {
    throw new Error('snapshot-unavailable');
  }
  return snapshot;
}

/** 私有开发读取：content.json 原样入索引，不应用公开撤销集合。 */
export function readPrivateDevEntries(full: string): LoadedKnowledgeSource {
  const rawText = fs.readFileSync(full, 'utf8');
  const raw = JSON.parse(rawText) as { items?: unknown[] };
  if (!Array.isArray(raw.items)) throw new Error(`knowledge: content.json 无 items（${full}）`);
  const entries: KnowledgeEntry[] = [];
  for (const item of raw.items) {
    if (!item || typeof item !== 'object') continue;
    const e = item as Record<string, unknown>;
    const policy = (e.aiUsePolicy ?? {}) as { readable?: unknown; citable?: unknown };
    const readable = policy.readable === true;
    if (!readable) continue; // aiUsePolicy.readable=false 永不进索引（fail-closed）
    entries.push({
      slug: String(e.slug ?? ''),
      title: String(e.title ?? ''),
      summary: String(e.summary ?? ''),
      tags: Array.isArray(e.tags) ? e.tags.filter((t): t is string => typeof t === 'string') : [],
      domain: typeof e.domain === 'string' ? e.domain : undefined,
      form: typeof e.form === 'string' ? e.form : undefined,
      intent: typeof e.intent === 'string' ? e.intent : undefined,
      body: typeof e.body === 'string' ? e.body : '',
      readable,
      citable: policy.citable === true,
    });
  }
  return { entries, collectionHash: null, fingerprint: sha256Hex(rawText) };
}

/** 公开上下文：只读与 API 同源的已核验快照；无基线或 hash 不符直接抛错（fail-closed）。 */
export function readPublicSnapshotEntries(root: string): LoadedKnowledgeSource {
  const snapshot = readActiveSnapshot(root);
  const entries: KnowledgeEntry[] = [];
  for (const item of snapshot.items) {
    if (!item.readable) continue;
    entries.push({
      slug: item.slug,
      title: item.title,
      summary: item.summary,
      tags: [...item.tags],
      body: item.body,
      readable: true,
      citable: item.citable,
    });
  }
  return { entries, collectionHash: snapshot.collectionHash, fingerprint: snapshot.collectionHash };
}

/** 撤销集合逐问重读：旧进程/旧会话也不能绕过收窄；私有开发模式返回空集合。 */
export function readDenyState(snapshotDir: string | null): DenyState {
  if (!snapshotDir) return new Set();
  const file = path.join(snapshotDir, 'deny.json');
  if (!fs.existsSync(file)) return new Set();
  try {
    const parsed = parsePublicDenyList(JSON.parse(fs.readFileSync(file, 'utf8')));
    return parsed ? new Set(parsed.slugs) : 'deny-all';
  } catch {
    return 'deny-all';
  }
}
