/**
 * 脉络（/graph）— 文章正文互引的力导向图 + 同源文字版。
 * ?focus=<slug>：从文章页进来时只展开这一篇和它的邻居。
 * 拓扑直接由 graph.json 渲染（0 KB 正文包）；仅当用户输入正文检索词时按需懒加载 content-bodies。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { noteNodeId } from '@walker/shared/graph';
import { getPostBySlug } from '../content';
import { getKnowledgeGraph, loadGraphBodies } from '../graph';
import { useBodiesRevision } from '../lib/content-events';
import { KnowledgeGraph } from '../components/graph/KnowledgeGraph';
import { postHref } from '../components/paper/EntryList';
import { useI18n } from '../i18n/context';
import { useLocaleTranslations } from '../i18n/translations';
import { buildGraphOutline } from '../shared/graph-outline';
import { WEB_ROUTES } from '../shared/routes';

const EMPTY_BODIES: Readonly<Record<string, string>> = {};

export function GraphPage() {
  const [params] = useSearchParams();
  const { locale, t, path } = useI18n();
  const translations = useLocaleTranslations(locale);
  const bodiesRev = useBodiesRevision();
  const focus = getPostBySlug(params.get('focus') ?? '');
  const rawGraph = useMemo(() => getKnowledgeGraph(), []);
  // 复用同一套正文双链拓扑，仅在有译文时本地化节点标题与摘要
  const graph = useMemo(() => {
    if (translations.size === 0) return rawGraph;
    return {
      ...rawGraph,
      nodes: rawGraph.nodes.map((node) => {
        if (node.kind !== 'note' || !node.slug) return node;
        const tr = translations.get(node.slug);
        if (!tr) return node;
        return {
          ...node,
          title: tr.title || node.title,
          summary: tr.summary || node.summary,
        };
      }),
    };
  }, [rawGraph, translations]);

  const [bodiesRequired, setBodiesRequired] = useState(false);
  const [bodies, setBodies] = useState<Readonly<Record<string, string>>>(EMPTY_BODIES);
  const handleRequireBodies = useCallback(() => {
    setBodiesRequired(true);
  }, []);

  useEffect(() => {
    if (!bodiesRequired) return;
    let cancelled = false;
    void loadGraphBodies().then((next) => {
      if (!cancelled) setBodies(next);
    });
    return () => {
      cancelled = true;
    };
  }, [bodiesRequired, bodiesRev]);

  const outline = useMemo(() => buildGraphOutline(graph), [graph]);
  const focusTitle = focus ? (translations.get(focus.slug)?.title || focus.title) : '';
  const focusCopy = t.graph.focusSummary(focusTitle);

  return (
    <div className="graph-page">
      <header className="measure page-head">
        <h1 className="page-title">{t.graph.title}</h1>
        <p className="page-dek">
          {focus ? (
            <>
              {focusCopy.prefix}
              <Link to={postHref(focus.slug, locale)}>{focusTitle}</Link>
              {focusCopy.suffix}
              <Link to={path(WEB_ROUTES.graph)}>{t.graph.showAll}</Link>
            </>
          ) : (
            <>{t.graph.stats(outline.entries.length, outline.linkCount, outline.isolated.length)}</>
          )}
        </p>
      </header>

      <div className="wrap graph-stage-wrap">
        <KnowledgeGraph
          key={focus?.slug ?? 'all'}
          graph={graph}
          bodies={bodies}
          height={focus ? 520 : 640}
          compact
          onRequireBodies={handleRequireBodies}
          {...(focus ? { local: { centerId: noteNodeId(focus.slug) } } : {})}
        />
      </div>

      <details className="measure graph-outline">
        <summary>{t.graph.textVersion(outline.entries.length)}</summary>
        <ul className="graph-outline-list">
          {outline.entries.map((entry) => (
            <li key={entry.slug}>
              <Link to={postHref(entry.slug, locale)}>{entry.title}</Link>
              {entry.links.length > 0 ? (
                <span className="meta">
                  {' → '}
                  {entry.links.map((link, index) => (
                    <span key={link.slug}>
                      {index > 0 ? t.graph.listJoin : ''}
                      {link.resolved ? <Link to={postHref(link.slug, locale)}>{link.title}</Link> : t.graph.unresolved(link.slug)}
                    </span>
                  ))}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}
