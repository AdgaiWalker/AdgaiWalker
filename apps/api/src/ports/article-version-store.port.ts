/**
 * 文章版本库端口（GitHub Release Tag 模型：blob 内容寻址只追加，index 按里程碑或原地更新索引）。
 * 物理独立：草稿区 = CONTENT_FILE_REPOSITORY（content/log，可改）；
 * 公开区 = ARTICLE_VERSION_STORE（content/versions）。
 */
import type { ArticleVersionIndex } from '@walker/shared';

export interface ArticleVersionStorePort {
  /** 读版本索引；不存在返回 null（从未发布过版本） */
  readIndex(slug: string): Promise<ArticleVersionIndex | null>;
  /** 读某版正文（blob 按 contentHash 寻址）；不存在返回 null */
  readBody(contentHash: string): Promise<string | null>;
  /**
   * 显式封存新里程碑版本 Tag（带必填说明）：
   * - blob 按 hash 写入（已存在即跳过，内容寻址天然幂等）
   * - index 追加 v{N+1}（相同内容不建版本）
   */
  appendVersion(input: {
    slug: string;
    rawBody: string;
    note: string;
    publishedAt: string;
    releaseId: string;
  }): Promise<{ index: ArticleVersionIndex; created: boolean }>;
  /**
   * 日常更新上线时原地同步当前最新 Tag 的内容哈希（不递增版本号；若无任何版本则建 v1）：
   */
  syncLatestVersion?(input: {
    slug: string;
    rawBody: string;
    publishedAt: string;
    releaseId: string;
  }): Promise<{ index: ArticleVersionIndex; updated: boolean }>;
  /**
   * 删除指定测试版本 Tag（只改 index 投影、不删 blob；至少保留一版）：
   */
  removeVersionTag?(slug: string, version: number): Promise<ArticleVersionIndex>;
  /** 列出全部有版本历史的文章 slug */
  listSlugs(): Promise<string[]>;
}

export const ARTICLE_VERSION_STORE = Symbol('ARTICLE_VERSION_STORE');
