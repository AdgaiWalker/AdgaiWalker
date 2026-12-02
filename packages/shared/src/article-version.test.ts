import { describe, expect, it } from 'vitest';
import {
  appendArticleVersion,
  articleCurrentPath,
  articleHistoryLabel,
  articleHistorySummary,
  articleVersionListPath,
  articleVersionPath,
  isArticleVersionIndex,
  removeArticleVersionTag,
  requireVersionNote,
  upsertCurrentArticleVersion,
  verifyArticleVersionIndex,
  type ArticleVersionIndex,
} from './article-version.js';

const [H1, H2, H3] = ['a', 'b', 'c'].map((ch) => ch.repeat(64));

describe('文章版本演进契约', () => {
  it('appendArticleVersion 单调递增、同内容去重、支持回退建新版并校验说明与哈希', () => {
    const empty: ArticleVersionIndex = { slug: 'demo', versions: [] };
    const v1 = appendArticleVersion(empty, { contentHash: H1, note: '首版', publishedAt: '2026-01-01T00:00:00Z', releaseId: 'r1' })!;
    expect(appendArticleVersion(v1, { contentHash: H1, note: '白折腾', publishedAt: '2026-02-01T00:00:00Z', releaseId: 'r2' })).toBeNull();
    const v2 = appendArticleVersion(v1, { contentHash: H2, note: '改版', publishedAt: '2026-02-01T00:00:00Z', releaseId: 'r2' })!;
    const v3 = appendArticleVersion(v2, { contentHash: H1, note: '回到 v1', publishedAt: '2026-03-01T00:00:00Z', releaseId: 'r3' })!;
    expect(v3.versions.map((v) => v.version)).toEqual([1, 2, 3]);
    expect(v3.versions.map((v) => v.contentHash)).toEqual([H1, H2, H1]);

    expect(() => appendArticleVersion(empty, { contentHash: H1, note: '  ', publishedAt: 'x', releaseId: 'r' })).toThrow('version-note-required');
    expect(() => requireVersionNote('')).toThrow('version-note-required');
    expect(() => appendArticleVersion(empty, { contentHash: 'zzz', note: 'n', publishedAt: 'x', releaseId: 'r' })).toThrow('version-content-hash-invalid');
  });

  it('verifyArticleVersionIndex 通过合法索引并检出断档/空说明/相邻同内容', () => {
    const valid: ArticleVersionIndex = { slug: 'd', versions: [
      { version: 1, contentHash: H1, note: 'a', publishedAt: 'x', releaseId: 'r1' },
      { version: 2, contentHash: H2, note: 'b', publishedAt: 'y', releaseId: 'r2' },
    ] };
    expect(verifyArticleVersionIndex(valid)).toEqual([]);
    expect(isArticleVersionIndex(valid)).toBe(true);

    const broken = verifyArticleVersionIndex({ slug: 'd', versions: [
      { version: 1, contentHash: H1, note: 'a', publishedAt: 'x', releaseId: 'r1' },
      { version: 3, contentHash: H2, note: ' ', publishedAt: 'y', releaseId: 'r2' },
      { version: 4, contentHash: H2, note: 'same', publishedAt: 'z', releaseId: 'r3' },
    ] }).join(' ');
    expect(broken).toContain('序号');
    expect(broken).toContain('为空');
    expect(broken).toContain('内容相同');
  });

  it('URL、短标签与历史页摘要不撒谎且不重复念日期', () => {
    expect([articleVersionPath('a-b', 3), articleVersionListPath('a-b'), articleCurrentPath('a b')])
      .toEqual(['/posts/a-b/v/3', '/posts/a-b/history', '/posts/a%20b']);
    expect([articleHistoryLabel(0), articleHistoryLabel(1), articleHistoryLabel(2), articleHistoryLabel(4)])
      .toEqual([null, '版本', '已更新 1 次', '已更新 3 次']);
    expect(articleHistoryLabel(1)).not.toContain('更新');
    expect(articleHistoryLabel(4)).not.toContain('-');

    const same = articleHistorySummary({ count: 1, firstPublishedAt: '2026-10-13T00:00:00Z', latestPublishedAt: '2026-10-13T00:00:00Z' });
    expect(same).toContain('1 个版本');
    expect(same.match(/2026-10-13/g)).toHaveLength(1);
    const span = articleHistorySummary({ count: 3, firstPublishedAt: '2026-01-01T00:00:00Z', latestPublishedAt: '2026-09-01T00:00:00Z' });
    expect(span).toContain('3 个版本');
    expect(span).toContain('2026-01-01');
    expect(span).toContain('2026-09-01');
  });

  it('upsertCurrentArticleVersion 与 removeArticleVersionTag（Release Tag 模型）', () => {
    const empty: ArticleVersionIndex = { slug: 'demo', versions: [] };
    const r1 = upsertCurrentArticleVersion(empty, { contentHash: H1, publishedAt: '2026-01-01T00:00:00Z', releaseId: 'r1' })!;
    expect(r1.versions[0]?.note).toBe('首版上线');
    expect(upsertCurrentArticleVersion(r1, { contentHash: H1, publishedAt: '2026-01-02T00:00:00Z', releaseId: 'r2' })).toBeNull();
    const r1Edit = upsertCurrentArticleVersion(r1, { contentHash: H2, publishedAt: '2026-01-03T00:00:00Z', releaseId: 'r3' })!;
    expect(r1Edit.versions.map((v) => [v.version, v.contentHash])).toEqual([[1, H2]]);

    const tagged = appendArticleVersion(r1Edit, { contentHash: H3, note: '大改版', publishedAt: '2026-02-01T00:00:00Z', releaseId: 'r4' })!;
    const reverted = upsertCurrentArticleVersion(tagged, { contentHash: H2, publishedAt: '2026-02-02T00:00:00Z', releaseId: 'r5' })!;
    expect(reverted.versions).toHaveLength(1);
    expect(verifyArticleVersionIndex(reverted)).toEqual([]);

    const with3 = appendArticleVersion(appendArticleVersion(r1, { contentHash: H2, note: '测1', publishedAt: 'x', releaseId: 'r2' })!, { contentHash: H3, note: '二版', publishedAt: 'y', releaseId: 'r3' })!;
    const after = removeArticleVersionTag(with3, 2);
    expect(after.versions.map((v) => [v.version, v.contentHash])).toEqual([[1, H1], [2, H3]]);
    expect(verifyArticleVersionIndex(after)).toEqual([]);
    const onlyOne = removeArticleVersionTag(after, 2);
    expect(() => removeArticleVersionTag(onlyOne, 1)).toThrow('cannot-remove-only-version');
  });
});
