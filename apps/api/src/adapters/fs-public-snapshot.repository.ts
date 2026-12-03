import fs from 'node:fs/promises';
import path from 'node:path';
import { Injectable } from '@nestjs/common';
import { parsePublicDenyList, stableJson, verifyPublicSnapshot, type PublicSnapshotItem } from '@walker/shared';
import { sha256Hex } from '../common/crypto';
import { atomicWriteFile } from '../common/fs-atomic';

export type VerifiedPublicSnapshot = {
  buildId: string;
  collectionHash: string;
  items: Array<PublicSnapshotItem & { hash: string }>;
};

function verified(snapshot: VerifiedPublicSnapshot): boolean {
  return verifyPublicSnapshot(snapshot, sha256Hex);
}

/** 撤销集合状态：无文件=空集合；文件损坏/形状不符=全部撤销（fail-closed）。 */
export type PublicDenyState = ReadonlySet<string> | 'deny-all';

@Injectable()
export class FsPublicSnapshotRepository {
  private cached?: { pointerHash: string; rawJson: string; snapshot: VerifiedPublicSnapshot };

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
    await atomicWriteFile(
      path.join(this.root, 'active.json'),
      JSON.stringify({ collectionHash: snapshot.collectionHash }),
      { mkdir: true },
    );
    this.cached = { pointerHash: snapshot.collectionHash, rawJson: encoded, snapshot: written };
  }

  async readActive(): Promise<VerifiedPublicSnapshot> {
    const pointerPath = path.join(this.root, 'active.json');
    let pointer: { collectionHash?: string };
    try {
      pointer = JSON.parse(await fs.readFile(pointerPath, 'utf8')) as { collectionHash?: string };
    } catch {
      throw new Error('snapshot-unavailable');
    }
    const hash = pointer?.collectionHash;
    if (typeof hash !== 'string' || !hash || hash.includes('/') || hash.includes('..')) {
      throw new Error('snapshot-unavailable');
    }
    const file = path.join(this.root, 'snapshots', `${hash}.json`);
    let rawJson: string;
    try {
      rawJson = await fs.readFile(file, 'utf8');
    } catch {
      throw new Error('snapshot-unavailable');
    }
    if (this.cached && this.cached.pointerHash === hash && this.cached.rawJson === rawJson) {
      return this.cached.snapshot;
    }
    let snapshot: VerifiedPublicSnapshot;
    try {
      snapshot = JSON.parse(rawJson) as VerifiedPublicSnapshot;
    } catch {
      throw new Error('snapshot-unavailable');
    }
    if (!verified(snapshot) || snapshot.collectionHash !== hash) throw new Error('snapshot-unavailable');
    this.cached = { pointerHash: hash, rawJson, snapshot };
    return snapshot;
  }

  /**
   * 读取快照根目录的 deny.json（公开内容撤销集合）。每次调用重新读盘，
   * 撤销下一问即生效；旧快照同样受收窄约束，不能绕过。
   */
  async readDeniedSlugs(): Promise<PublicDenyState> {
    const file = path.join(this.root, 'deny.json');
    try {
      const parsed = parsePublicDenyList(JSON.parse(await fs.readFile(file, 'utf8')));
      return parsed ? new Set(parsed.slugs) : 'deny-all';
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Set();
      return 'deny-all';
    }
  }
}
