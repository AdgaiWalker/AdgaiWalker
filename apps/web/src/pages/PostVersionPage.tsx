/**
 * 历史版本详情（页）— /posts/:slug/v/:n
 *
 * 纪律：
 * - canonical 指向当前版（已下架文章则指向版本自身，避免指向 404）。
 * - 页面明示永久保留承诺。
 * - 数据只来自构建期投影（article-versions.json），无直连查询。
 */
import { useMemo, useRef } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ARTICLE_VERSION_OUTDATED_NOTE,
  ARTICLE_VERSION_PERMANENCE_NOTE,
  articleCurrentPath,
  articleVersionListPath,
  DEFAULT_LOCALE,
  LOCALE_META,
} from '@walker/shared';
import { getPostBySlug } from '../content';
import { getArticleVersion, getArticleVersionCount } from '../article-versions';
import { ArticleMediaEnhancer } from '../components/article/ArticleMediaEnhancer';
import { useI18n } from '../i18n/context';
import { renderArticleHtml, safeDecodeSlug } from '../lib/render-article-html';
import { formatDateLocale, parseIsoDate } from '../shared/format';
import { WEB_ROUTES } from '../shared/routes';

export function PostVersionPage() {
  const { slug = '', version = '' } = useParams();
  const { locale, path } = useI18n();
  const bodyRef = useRef<HTMLDivElement>(null);
  const isEn = locale === 'en';
  const decodedSlug = safeDecodeSlug(slug);
  const n = Number(version);
  const post = getPostBySlug(decodedSlug);
  const entry = Number.isInteger(n) && n >= 1 ? getArticleVersion(decodedSlug, n) : null;
  const total = getArticleVersionCount(decodedSlug);
  const browseHref = path(WEB_ROUTES.browse);
  const currentHref = path(articleCurrentPath(decodedSlug));
  const historyHref = path(articleVersionListPath(decodedSlug));

  const html = useMemo(() => {
    if (!entry) return '';
    return renderArticleHtml(entry.body, { stripFrontmatter: true, locale });
  }, [entry, locale]);

  if (!entry) {
    return (
      <div className="measure page-head">
        <h1 className="page-title">{isEn ? 'Version not found' : '版本不存在'}</h1>
        <p className="inline-actions">
          {post ? (
            <Link to={currentHref}>{isEn ? 'Back to current version' : '回到当前版本'}</Link>
          ) : (
            <Link to={browseHref}>{isEn ? 'Back to essays' : '回到文章目录'}</Link>
          )}
        </p>
      </div>
    );
  }

  const isArchived = !post;
  const displayTitle = post?.title ?? entry.title ?? decodedSlug;

  return (
    <article className="measure article">
      <header className="article-head">
        <p className="kicker">
          {isArchived ? (
            <Link to={historyHref}>◂ {isEn ? 'Revision History' : '版本历史'}</Link>
          ) : (
            <Link to={currentHref}>◂ {isEn ? 'Current version' : '当前版本'}</Link>
          )}
          {' · '}v{entry.version} · {formatDateLocale(parseIsoDate(entry.publishedAt))}
        </p>
        <h1 className="article-title" lang={isEn ? LOCALE_META[DEFAULT_LOCALE].htmlLang : undefined}>
          {displayTitle}
        </h1>
        <p className="version-notice" role="note">
          {isArchived
            ? isEn
              ? 'The original essay has been archived; this historical snapshot is preserved permanently.'
              : '原文章已下架，本历史版本按公开承诺永久保留。'
            : isEn
              ? 'This is an archived historical snapshot (original Chinese) and may be outdated.'
              : ARTICLE_VERSION_OUTDATED_NOTE}
        </p>
        <p className="article-dek">
          {isEn ? `Change note: ${entry.note}` : `变更说明：${entry.note}`}
        </p>
      </header>

      <div
        ref={bodyRef}
        className="prose"
        lang={isEn ? LOCALE_META[DEFAULT_LOCALE].htmlLang : undefined}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      <ArticleMediaEnhancer containerRef={bodyRef} html={html} />

      <footer className="article-end">
        <p className="meta">
          {isEn
            ? 'Public revisions are stored as immutable snapshots.'
            : ARTICLE_VERSION_PERMANENCE_NOTE}
        </p>
        <p className="inline-actions">
          {total > 0 ? (
            <Link to={historyHref}>
              {isEn ? `View all ${total} versions` : `查看全部 ${total} 个版本`}
            </Link>
          ) : null}
          {isArchived ? (
            <Link to={browseHref}>{isEn ? 'All essays' : '文章目录'}</Link>
          ) : (
            <Link to={currentHref}>{isEn ? 'Current version' : '当前版本'}</Link>
          )}
        </p>
      </footer>
    </article>
  );
}
