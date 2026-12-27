/** 知识索引磁盘装载与 fail-closed 校验（content.json 与公开快照 active.json + snapshots/ + deny.json）。 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  parseActiveSnapshotPointer,
  resolvePublicDenyStateFromRead,
  verifyResolvedSnapshot,
  type PublicDenyState,
  type PublicSnapshotManifest,
} from '@walker/shared/ops';
import type { KnowledgeEntry } from '../types.js';

export type DenyState = PublicDenyState;

export interface LoadedKnowledgeSource {
  entries: KnowledgeEntry[];
  collectionHash: string | null;
  fingerprint: string;
}

const sha256Hex = (text: string): string => createHash('sha256').update(text).digest('hex');

function readJsonOrNull(file: string): unknown | null {
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  } catch {
    return null;
  }
}

/** 与 API 的 FsPublicSnapshotRepository 同一份读取与校验规则（fail-closed）。 */
export function readActiveSnapshot(root: string): PublicSnapshotManifest {
  const hash = parseActiveSnapshotPointer(readJsonOrNull(path.join(root, 'active.json')));
  if (!hash) throw new Error('snapshot-unavailable');
  const parsed = readJsonOrNull(path.join(root, 'snapshots', `${hash}.json`));
  if (!verifyResolvedSnapshot(parsed, hash, sha256Hex)) throw new Error('snapshot-unavailable');
  return parsed;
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
    if (policy.readable !== true) continue;
    entries.push({
      slug: String(e.slug ?? ''),
      title: String(e.title ?? ''),
      summary: String(e.summary ?? ''),
      tags: Array.isArray(e.tags) ? e.tags.filter((t): t is string => typeof t === 'string') : [],
      domain: typeof e.domain === 'string' ? e.domain : undefined,
      form: typeof e.form === 'string' ? e.form : undefined,
      intent: typeof e.intent === 'string' ? e.intent : undefined,
      body: typeof e.body === 'string' ? e.body : '',
      readable: true,
      citable: policy.citable === true,
    });
  }
  return { entries, collectionHash: null, fingerprint: sha256Hex(rawText) };
}

/** 公开上下文：只读与 API 同源的已核验快照；无基线或 hash 不符直接抛错（fail-closed）。 */
export function readPublicSnapshotEntries(root: string): LoadedKnowledgeSource {
  const snapshot = readActiveSnapshot(root);
  const entries: KnowledgeEntry[] = snapshot.items
    .filter((item) => item.readable)
    .map((item) => ({
      slug: item.slug, title: item.title, summary: item.summary,
      tags: [...item.tags], body: item.body, readable: true, citable: item.citable,
    }));
  return { entries, collectionHash: snapshot.collectionHash, fingerprint: snapshot.collectionHash };
}

interface DenyCacheEntry {
  mtimeMs: number;
  ctimeMs: number;
  size: number;
  ino: number;
  state: DenyState;
}

const denyCache = new Map<string, DenyCacheEntry>();

/** 撤销集合逐问重读（stat 缓存）：无文件=空集合；损坏/形状不符=全部撤销（fail-closed）。 */
export function readDenyState(snapshotDir: string | null): DenyState {
  if (!snapshotDir) return new Set();
  const file = path.resolve(snapshotDir, 'deny.json');
  let stat: fs.Stats | undefined;
  try {
    stat = fs.statSync(file, { throwIfNoEntry: false });
  } catch {
    denyCache.delete(file);
    return resolvePublicDenyStateFromRead({ found: true, error: true });
  }
  if (!stat) {
    if (denyCache.size > 0) denyCache.delete(file);
    return resolvePublicDenyStateFromRead({ found: false });
  }
  const cached = denyCache.get(file);
  if (
    cached &&
    cached.mtimeMs === stat.mtimeMs &&
    cached.ctimeMs === stat.ctimeMs &&
    cached.size === stat.size &&
    cached.ino === stat.ino
  ) {
    return cached.state;
  }
  let state: DenyState;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    state = resolvePublicDenyStateFromRead({ found: true, raw });
  } catch {
    state = resolvePublicDenyStateFromRead({ found: true, error: true });
  }
  denyCache.set(file, {
    mtimeMs: stat.mtimeMs,
    ctimeMs: stat.ctimeMs,
    size: stat.size,
    ino: stat.ino,
    state,
  });
  return state;
}
