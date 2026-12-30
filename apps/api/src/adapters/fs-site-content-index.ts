/**
 * 问答索引只读已核验公开快照。没有基线时失败，不拿工作区最新文件冒充公开版本。
 */
import { Inject, Injectable, Optional } from '@nestjs/common';
import { isPublicSlugDenied, type PublicDenyState } from '@walker/shared/ops';
import {
  FsPublicSnapshotRepository,
  type VerifiedPublicSnapshot,
} from './fs-public-snapshot.repository';

export interface SiteContentIndexEntry {
  slug: string;
  title: string;
  updated?: string;
  summary: string;
  tags: string[];
  actionable: boolean;
}

export interface SiteContentFullEntry extends SiteContentIndexEntry {
  body: string;
}

export interface SiteContentSnapshot {
  buildId: string;
  collectionHash: string;
  entries: SiteContentFullEntry[];
}

const MAX_ENTRIES = 40;
const MAX_SUMMARY_CHARS = 80;
/** 整库注入包的正文总字符硬上限（PRD：超 50 篇切索引式之前的保险丝） */
const MAX_FULL_PACK_CHARS = 60_000;
const EMPTY_DENY_STATE: PublicDenyState = new Set<string>();

type MemoizedSiteContent = {
  snapshotRef: VerifiedPublicSnapshot;
  denyRef: PublicDenyState;
  built: SiteContentSnapshot;
  citableIndex: SiteContentIndexEntry[];
  citablePack: SiteContentSnapshot;
};

@Injectable()
export class FsSiteContentIndex {
  private fallbackRepo?: FsPublicSnapshotRepository;
  private cached?: MemoizedSiteContent;

  constructor(
    @Optional()
    @Inject(FsPublicSnapshotRepository)
    private readonly snapshotRepo?: FsPublicSnapshotRepository,
  ) {}

  private async resolveMemoized(): Promise<MemoizedSiteContent> {
    const repo = this.snapshotRepo ?? (this.fallbackRepo ??= new FsPublicSnapshotRepository());
    const snapshot = await repo.readActive();
    const denied: PublicDenyState = (await repo.readDeniedSlugs?.()) ?? EMPTY_DENY_STATE;
    if (this.cached && this.cached.snapshotRef === snapshot && this.cached.denyRef === denied) {
      return this.cached;
    }

    const items = snapshot.items
      .filter((item) => item.readable && item.citable && !isPublicSlugDenied(denied, item.slug))
      .slice()
      .sort((a, b) => {
        const da = (a.updated || '').slice(0, 10);
        const db = (b.updated || '').slice(0, 10);
        if (da !== db) {
          if (!da) return 1;
          if (!db) return -1;
          return db.localeCompare(da);
        }
        return a.slug.localeCompare(b.slug);
      });
    const entries: SiteContentFullEntry[] = items.slice(0, MAX_ENTRIES).map((item) => ({
      slug: item.slug,
      title: item.title,
      updated: item.updated,
      summary: item.summary.slice(0, MAX_SUMMARY_CHARS),
      tags: item.tags.slice(0, 5),
      actionable: false,
      body: item.body,
    }));
    const built: SiteContentSnapshot = {
      buildId: snapshot.buildId,
      collectionHash: snapshot.collectionHash,
      entries,
    };
    const citableIndex: SiteContentIndexEntry[] = entries.map(({ body: _body, ...rest }) => rest);

    // entries 在本索引内按 updated 倒序排列：超预算时优先保留最新文章，丢弃最旧一端
    const packEntries: SiteContentFullEntry[] = [];
    let used = 0;
    for (const item of entries) {
      if (used + item.body.length > MAX_FULL_PACK_CHARS) break;
      packEntries.push(item);
      used += item.body.length;
    }
    const citablePack: SiteContentSnapshot = { ...built, entries: packEntries };

    this.cached = {
      snapshotRef: snapshot,
      denyRef: denied,
      built,
      citableIndex,
      citablePack,
    };
    return this.cached;
  }

  async loadCitable() {
    return (await this.resolveMemoized()).citableIndex;
  }

  async loadCitableFull() {
    return (await this.loadCitableSnapshot()).entries;
  }

  async loadCitableSnapshot(): Promise<SiteContentSnapshot> {
    return (await this.resolveMemoized()).citablePack;
  }
}
