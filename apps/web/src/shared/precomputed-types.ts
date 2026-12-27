/**
 * 构建期预计算分片与内联水合岛契约（纯类型与常量，无 DOM / Node / 外部重依赖）。
 */
import type { DiffLine } from '@walker/shared/diff';
import type { TocItem } from './article-outline';

export const MAX_VERSION_DIFF_LINES = 120;

export interface PrecomputedPostLocaleContent {
  html: string;
  toc: TocItem[];
}

export interface PrecomputedPostShard {
  slug: string;
  html: string;
  toc: TocItem[];
  backlinks: Array<{ slug: string; snippet: string }>;
  outgoingSlugs: string[];
  locales?: Record<string, PrecomputedPostLocaleContent>;
}

export interface ArticleVersionMetaEntry {
  version: number;
  note: string;
  publishedAt: string;
  releaseId: string;
  title?: string;
}

export interface ArticleVersionsMetaProjection {
  generatedAt: string;
  articles: Record<string, ArticleVersionMetaEntry[]>;
}

export interface PrecomputedVersionDiff {
  prevVersion: number;
  addedCount: number;
  removedCount: number;
  hasChanges: boolean;
  lines: DiffLine[];
  truncatedCount: number;
}

export interface PrecomputedArticleVersionEntry extends ArticleVersionMetaEntry {
  html: string;
  diff?: PrecomputedVersionDiff;
}

export interface PrecomputedArticleVersionsShard {
  slug: string;
  versions: PrecomputedArticleVersionEntry[];
}

export type WalkerPageDataIsland =
  | {
      kind: 'post';
      slug: string;
      locale?: string;
      data: PrecomputedPostShard;
    }
  | {
      kind: 'versions';
      slug: string;
      version?: number;
      data: PrecomputedArticleVersionsShard;
    };
