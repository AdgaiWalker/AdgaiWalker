/**
 * 历史版本详情（页）— /posts/:slug/v/:n
 *
 * 纪律：
 * - canonical 指向当前版（已下架文章则指向版本自身，避免指向 404）。
 * - 页面明示永久保留承诺。
 * - 数据直接消费构建期预渲染分片（versions/<slug>.json 与 #__WALKER_PAGE_DATA__），无客户端 Markdown 解析。
 */
import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ARTICLE_VERSION_OUTDATED_NOTE,
  ARTICLE_VERSION_PERMANENCE_NOTE,
  articleCurrentPath,
  articleVersionListPath,
} from '@walker/shared/content';
import { DEFAULT_LOCALE, LOCALE_META } from '@walker/shared/i18n';
import {
  getArticleVersionCount,
  getCachedArticleVersionsShard,
  hasArticleVersionShard,
  loadArticleVersionsShard,
} from '../article-versions';
import { getPostBySlug } from '../content';
import { ArticleMediaEnhancer } from '../components/article/ArticleMediaEnhancer';
import { useI18n } from '../i18n/context';
import { formatDateLocale, parseIsoDate } from '../shared/format';
import type { PrecomputedArticleVersionsShard } from '../shared/precomputed-types';
import { WEB_ROUTES } from '../shared/routes';
import { safeDecodeSlug } from '../shared/slug';

export function PostVersionPage() {
  const { slug = '', version = '' } = useParams();
  const decodedSlug = safeDecodeSlug(slug);
  return <PostVersionBody key={`${decodedSlug}:${version}`} decodedSlug={decodedSlug} version={version} />;
}

function PostVersionBody({ decodedSlug, version }: { decodedSlug: string; version: string }) {
  const { locale, path } = useI18n();
  const bodyRef = useRef<HTMLDivElement>(null);
  const isEn = locale === 'en';
  const n = Number(version);
  const validVersion = Number.isInteger(n) && n >= 1;
  const post = getPostBySlug(decodedSlug);

  const initialCached = validVersion ? getCachedArticleVersionsShard(decodedSlug, n) : null;
  const initialHasShard = validVersion && hasArticleVersionShard(decodedSlug);
  const [shard, setShard] = useState<PrecomputedArticleVersionsShard | null>(() => initialCached);
  const [settledKey, setSettledKey] = useState<string | null>(() =>
    initialCached || !initialHasShard ? `${decodedSlug}:${version}` : null,
  );

  useEffect(() => {
    const routeKey = `${decodedSlug}:${version}`;
    if (!validVersion) {
      setShard(null);
      setSettledKey(routeKey);
      return;
    }
    const cached = getCachedArticleVersionsShard(decodedSlug, n);
    if (cached && cached.slug === decodedSlug) {
      setShard(cached);
      setSettledKey(routeKey);
      return;
    }
    if (!hasArticleVersionShard(decodedSlug)) {
      setShard(null);
      setSettledKey(routeKey);
      return;
    }
    let cancelled = false;
    void loadArticleVersionsShard(decodedSlug, n).then((loaded) => {
      if (cancelled) return;
      setShard(loaded?.slug === decodedSlug ? loaded : null);
      setSettledKey(routeKey);
    });
    return () => {
      cancelled = true;
    };
  }, [decodedSlug, n, validVersion, version]);

  const browseHref = path(WEB_ROUTES.browse);
  const currentHref = path(articleCurrentPath(decodedSlug));
  const historyHref = path(articleVersionListPath(decodedSlug));

  const activeShard = shard?.slug === decodedSlug ? shard : null;
  if (!activeShard && settledKey !== `${decodedSlug}:${version}`) {
    return <div className="measure page-loading" aria-busy="true" />;
  }

  const entry = validVersion ? (activeShard?.versions.find((v) => v.version === n) ?? null) : null;
  const total = activeShard?.versions.length ?? getArticleVersionCount(decodedSlug);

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
  const html = entry.html;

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
