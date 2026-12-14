/**
 * 版本历史列表（页）— /posts/:slug/history
 * 倒序列出版本号 / 发布时间 / 变更说明，v2+ 提供零依赖行级折叠 Diff；
 * 已下架但曾公开过版本的文章按公开承诺继续展示历史归档。
 */
import { useMemo } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  articleCurrentPath,
  articleHistorySummary,
  articleVersionPath,
  computeTextDiff,
  DEFAULT_LOCALE,
  stripFrontmatterBlock,
  type DiffLine,
  type TextDiffSummary,
} from '@walker/shared';
import { getPostBySlug } from '../content';
import { getArticleVersions } from '../article-versions';
import { useI18n } from '../i18n/context';
import { useLocaleTranslations } from '../i18n/translations';
import { safeDecodeSlug } from '../lib/render-article-html';
import { formatDateLocale, parseIsoDate } from '../shared/format';
import { WEB_ROUTES } from '../shared/routes';

const MAX_DIFF_LINES = 120;

interface VersionDiffView {
  prevVersion: number;
  addedCount: number;
  removedCount: number;
  hasChanges: boolean;
  lines: DiffLine[];
  truncatedCount: number;
}

function extractVisibleDiffLines(diff: TextDiffSummary): {
  lines: DiffLine[];
  truncatedCount: number;
} {
  const keep = new Set<number>();
  diff.lines.forEach((line, idx) => {
    if (line.type !== 'unchanged') {
      if (idx > 0) keep.add(idx - 1);
      keep.add(idx);
      if (idx + 1 < diff.lines.length) keep.add(idx + 1);
    }
  });
  const selected = diff.lines.filter((_, idx) => keep.has(idx));
  if (selected.length <= MAX_DIFF_LINES) {
    return { lines: selected, truncatedCount: 0 };
  }
  return {
    lines: selected.slice(0, MAX_DIFF_LINES),
    truncatedCount: selected.length - MAX_DIFF_LINES,
  };
}

export function PostHistoryPage() {
  const { slug = '' } = useParams();
  const { locale, path } = useI18n();
  const translations = useLocaleTranslations(locale);
  const isEn = locale === 'en';
  const decodedSlug = safeDecodeSlug(slug);
  const post = getPostBySlug(decodedSlug);
  const versions = getArticleVersions(decodedSlug);
  const browseHref = path(WEB_ROUTES.browse);
  const currentHref = path(articleCurrentPath(decodedSlug));

  const diffsByVersion = useMemo(() => {
    const map = new Map<number, VersionDiffView>();
    for (let i = 1; i < versions.length; i += 1) {
      const prev = versions[i - 1]!;
      const curr = versions[i]!;
      const diff = computeTextDiff(
        stripFrontmatterBlock(prev.body),
        stripFrontmatterBlock(curr.body),
      );
      const { lines, truncatedCount } = extractVisibleDiffLines(diff);
      map.set(curr.version, {
        prevVersion: prev.version,
        addedCount: diff.addedCount,
        removedCount: diff.removedCount,
        hasChanges: diff.hasChanges,
        lines,
        truncatedCount,
      });
    }
    return map;
  }, [versions]);

  if (!post && versions.length === 0) {
    return (
      <div className="measure page-head">
        <h1 className="page-title">{isEn ? 'Essay not found' : '文章不存在'}</h1>
      </div>
    );
  }

  const isArchived = !post;
  const translatedTitle = locale === DEFAULT_LOCALE ? '' : (translations.get(decodedSlug)?.title ?? '');
  const displayTitle = translatedTitle || post?.title || versions[versions.length - 1]?.title || decodedSlug;

  return (
    <div className="measure">
      <header className="page-head">
        <p className="kicker">
          {isArchived ? (
            <>
              <Link to={browseHref}>◂ {isEn ? 'Back to essays' : '返回文章目录'}</Link>
              {' · '}
              {displayTitle}
            </>
          ) : (
            <Link to={currentHref}>◂ {displayTitle}</Link>
          )}
        </p>
        <h1 className="page-title">{isEn ? 'Revision History' : '版本历史'}</h1>
        {isArchived ? (
          <p className="version-notice" role="note">
            {isEn
              ? 'This essay has been archived; its public revision snapshots are preserved permanently.'
              : '原文章已下架，本历史版本按公开承诺永久保留。'}
          </p>
        ) : null}
        <p className="page-dek">
          {versions.length > 1
            ? isEn
              ? `${versions.length} public snapshots recorded (${versions[0]!.publishedAt.slice(0, 10)} – ${versions[versions.length - 1]!.publishedAt.slice(0, 10)}).`
              : articleHistorySummary({
                  count: versions.length,
                  firstPublishedAt: versions[0]!.publishedAt,
                  latestPublishedAt: versions[versions.length - 1]!.publishedAt,
                })
            : versions.length === 1
              ? isEn
                ? 'Only one public snapshot exists — the first edition is the current edition.'
                : '本文只有一个公开版本——首版就是当前版，没有更早的内容可看。'
              : isEn
                ? 'No public revision history recorded yet.'
                : '本文还没有公开的版本历史。'}
        </p>
      </header>

      <ol className="entry-list version-list" reversed>
        {[...versions].reverse().map((v) => {
          const diff = diffsByVersion.get(v.version);
          return (
            <li key={v.version} className="version-item">
              <Link to={path(articleVersionPath(decodedSlug, v.version))} className="entry">
                <span className="entry-title">v{v.version}</span>
                <span className="entry-meta">{formatDateLocale(parseIsoDate(v.publishedAt))}</span>
                <span className="entry-dek">{v.note}</span>
              </Link>
              {diff ? (
                <details className="version-diff">
                  <summary className="version-diff-summary">
                    {isEn
                      ? `Diff against v${diff.prevVersion} (+${diff.addedCount} / -${diff.removedCount} lines)`
                      : `查看与 v${diff.prevVersion} 的正文改动（+${diff.addedCount} / -${diff.removedCount} 行）`}
                  </summary>
                  {diff.hasChanges ? (
                    <div className="version-diff-body" lang={isEn ? 'zh-CN' : undefined}>
                      <ol className="version-diff-lines">
                        {diff.lines.map((line, index) => (
                          <li
                            key={`${v.version}-${index}`}
                            className={`version-diff-line is-${line.type}`}
                          >
                            <span className="version-diff-marker" aria-hidden="true">
                              {line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' '}
                            </span>
                            <span className="version-diff-text">{line.text || ' '}</span>
                          </li>
                        ))}
                      </ol>
                      {diff.truncatedCount > 0 ? (
                        <p className="version-diff-truncated">
                          {isEn
                            ? `Showing first ${MAX_DIFF_LINES} changed lines (${diff.truncatedCount} more omitted).`
                            : `仅展示前 ${MAX_DIFF_LINES} 行改动，其余 ${diff.truncatedCount} 行已截断。`}
                        </p>
                      ) : null}
                    </div>
                  ) : (
                    <p className="meta version-diff-empty">
                      {isEn ? 'Metadata change only; no body diff.' : '仅元信息调整，正文无增删行。'}
                    </p>
                  )}
                </details>
              ) : null}
            </li>
          );
        })}
      </ol>

      <p className="inline-actions">
        {isArchived ? (
          <Link to={browseHref}>{isEn ? 'Back to essays' : '回到文章目录'}</Link>
        ) : (
          <Link to={currentHref}>{isEn ? 'Back to current version' : '回到当前版本'}</Link>
        )}
      </p>
    </div>
  );
}
