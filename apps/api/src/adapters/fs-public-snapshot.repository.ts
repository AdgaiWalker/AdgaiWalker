import type { Stats } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Injectable } from '@nestjs/common';
import {
  resolvePublicDenyStateFromRead,
  parseActiveSnapshotPointer,
  stableJson,
  verifyPublicSnapshot,
  verifyResolvedSnapshot,
  type PublicDenyState,
  type PublicSnapshotItem,
} from '@walker/shared/ops';
import { sha256Hex } from '../common/crypto';
import { atomicWriteFile } from '../common/fs-atomic';

export type VerifiedPublicSnapshot = {
  buildId: string;
  collectionHash: string;
  items: Array<PublicSnapshotItem & { hash: string }>;
};

export type { PublicDenyState };

function verified(snapshot: VerifiedPublicSnapshot): boolean {
  return verifyPublicSnapshot(snapshot, sha256Hex);
}

type CachedSnapshot = {
  pointerHash: string;
  mtimeMs: number;
  ctimeMs: number;
  size: number;
  ino: number;
  snapshot: VerifiedPublicSnapshot;
};

type CachedDenyState = {
  mtimeMs: number;
  ctimeMs: number;
  size: number;
  ino: number;
  state: PublicDenyState;
};

const EMPTY_DENY_STATE: PublicDenyState = new Set<string>();

function statMatches<T extends { mtimeMs: number; ctimeMs: number; size: number; ino: number }>(
  cached: T | undefined,
  st: Stats,
): cached is T {
  return Boolean(
    cached &&
    cached.mtimeMs === st.mtimeMs &&
    cached.ctimeMs === st.ctimeMs &&
    cached.size === st.size &&
    cached.ino === st.ino,
  );
}

@Injectable()
export class FsPublicSnapshotRepository {
  private cached?: CachedSnapshot;
  private denyCache?: CachedDenyState;

  constructor(private readonly root = process.env.WALKER_PUBLIC_SNAPSHOT_DIR || path.resolve(process.cwd(), 'data/public-snapshots')) {}

  async publish(snapshot: VerifiedPublicSnapshot): Promise<void> {
    if (!verified(snapshot)) throw new Error('snapshot-hash-mismatch');
    const dir = path.join(this.root, 'snapshots');
    const finalPath = path.join(dir, `${snapshot.collectionHash}.json`);
    const encoded = stableJson(snapshot);
    await atomicWriteFile(finalPath, encoded, { mkdir: true });
    const written = JSON.parse(await fs.readFile(finalPath, 'utf8')) as VerifiedPublicSnapshot;
    if (!verified(written)) {
      await fs.rm(finalPath, { force: true }).catch(() => undefined);
      throw new Error('snapshot-hash-mismatch');
    }
    const st = await fs.stat(finalPath);
    await atomicWriteFile(
      path.join(this.root, 'active.json'),
      JSON.stringify({ collectionHash: snapshot.collectionHash }),
      { mkdir: true },
    );
    this.cached = {
      pointerHash: snapshot.collectionHash,
      mtimeMs: st.mtimeMs,
      ctimeMs: st.ctimeMs,
      size: st.size,
      ino: st.ino,
      snapshot: written,
    };
  }

  async readActive(): Promise<VerifiedPublicSnapshot> {
    const pointerPath = path.join(this.root, 'active.json');
    let pointerRaw: unknown;
    try {
      pointerRaw = JSON.parse(await fs.readFile(pointerPath, 'utf8'));
    } catch {
      this.cached = undefined;
      throw new Error('snapshot-unavailable');
    }
    const hash = parseActiveSnapshotPointer(pointerRaw);
    if (!hash) {
      this.cached = undefined;
      throw new Error('snapshot-unavailable');
    }
    const file = path.join(this.root, 'snapshots', `${hash}.json`);
    let st: Stats;
    try {
      st = await fs.stat(file);
    } catch {
      this.cached = undefined;
      throw new Error('snapshot-unavailable');
    }
    if (!st.isFile()) {
      this.cached = undefined;
      throw new Error('snapshot-unavailable');
    }
    if (this.cached && this.cached.pointerHash === hash && statMatches(this.cached, st)) {
      return this.cached.snapshot;
    }
    let rawJson: string;
    try {
      rawJson = await fs.readFile(file, 'utf8');
    } catch {
      this.cached = undefined;
      throw new Error('snapshot-unavailable');
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      this.cached = undefined;
      throw new Error('snapshot-unavailable');
    }
    if (!verifyResolvedSnapshot(parsed, hash, sha256Hex)) {
      this.cached = undefined;
      throw new Error('snapshot-unavailable');
    }
    const snapshot = parsed as VerifiedPublicSnapshot;
    this.cached = {
      pointerHash: hash,
      mtimeMs: st.mtimeMs,
      ctimeMs: st.ctimeMs,
      size: st.size,
      ino: st.ino,
      snapshot,
    };
    return snapshot;
  }

  /**
   * 读取快照根目录的 deny.json（公开内容撤销集合）。先以单次 stat 校验文件
   * 元数据是否变化，撤销或损坏下一问即生效（fail-closed），未变化时复用引用。
   */
  async readDeniedSlugs(): Promise<PublicDenyState> {
    const file = path.join(this.root, 'deny.json');
    let st: Stats;
    try {
      st = await fs.stat(file);
    } catch (error) {
      this.denyCache = undefined;
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return EMPTY_DENY_STATE;
      }
      return resolvePublicDenyStateFromRead({ found: true, error: true });
    }
    if (!st.isFile()) {
      this.denyCache = undefined;
      return resolvePublicDenyStateFromRead({ found: true, error: true });
    }
    if (statMatches(this.denyCache, st)) {
      return this.denyCache.state;
    }
    try {
      const raw = JSON.parse(await fs.readFile(file, 'utf8')) as unknown;
      const state = resolvePublicDenyStateFromRead({ found: true, raw });
      this.denyCache = {
        mtimeMs: st.mtimeMs,
        ctimeMs: st.ctimeMs,
        size: st.size,
        ino: st.ino,
        state,
      };
      return state;
    } catch (error) {
      this.denyCache = undefined;
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return EMPTY_DENY_STATE;
      }
      return resolvePublicDenyStateFromRead({ found: true, error: true });
    }
  }
}
