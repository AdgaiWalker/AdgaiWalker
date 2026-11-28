import { Link, useNavigate } from "react-router-dom";
import { Plus } from "lucide-react";
import { extractBodyLinks, noteNodeId } from "@walker/shared";
import { useGraphHealth, useKnowledgeGraph } from "../../api/queries";
import { ErrorState, LoadingState } from "../../components/States";
import { ADMIN_ROUTES as R } from "../../shared/routes";

export function ContentGraphDrawer({ slug, body, items, onClose }: {
  slug: string;
  body: string;
  items: ReadonlyArray<{ slug: string; title: string }>;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const health = useGraphHealth();
  const graph = useKnowledgeGraph();

  if (health.isPending && graph.isPending) return <LoadingState />;
  if (health.isError && graph.isError) return <ErrorState error={health.error} retry={() => { void health.refetch(); void graph.refetch(); }} />;

  const titleBySlug = new Map(items.map((i) => [i.slug, i.title]));
  const knownSlugs = new Set(items.map((i) => i.slug));
  for (const n of graph.data?.nodes ?? []) {
    if (n.kind === "note") { knownSlugs.add(n.slug); if (!titleBySlug.has(n.slug)) titleBySlug.set(n.slug, n.title); }
  }

  const selfId = noteNodeId(slug);
  const incoming: string[] = [];
  const outgoing: string[] = [];
  const ghosts: string[] = [];
  const pushUnique = (list: string[], s: string) => { if (s && s !== slug && !list.includes(s)) list.push(s); };

  for (const e of graph.data?.edges ?? []) {
    if (e.kind !== "link") continue;
    if (e.target === selfId && e.source.startsWith("note:")) pushUnique(incoming, e.source.slice(5));
    if (e.source === selfId && e.target.startsWith("note:")) pushUnique(outgoing, e.target.slice(5));
    if (e.source === selfId && e.target.startsWith("ghost:")) pushUnique(ghosts, e.target.slice(6));
  }
  for (const t of extractBodyLinks(body).notes) {
    if (knownSlugs.has(t)) pushUnique(outgoing, t);
    else pushUnique(ghosts, t);
  }
  for (const issue of health.data?.issues ?? []) {
    if (issue.kind === "one-way-link" && issue.slug && issue.detail.includes(`→ ${slug} `)) pushUnique(incoming, issue.slug);
  }

  const inSet = new Set(incoming);
  const outSet = new Set(outgoing);
  const oneWayHints = [
    ...outgoing.filter((t) => !inSet.has(t)).map((t) => `本文引用了「${titleBySlug.get(t) ?? t}」，对方暂未回链`),
    ...incoming.filter((s) => !outSet.has(s)).map((s) => `「${titleBySlug.get(s) ?? s}」引用了本文，本文暂未回链`),
  ];
  const isOrphan = health.data?.issues.some((i) => i.kind === "orphan" && i.slug === slug) ?? (incoming.length === 0 && outgoing.length === 0 && ghosts.length === 0);

  return (
    <div className="stack">
      {isOrphan ? <p className="notice" style={{ margin: 0 }}>孤岛文章：暂无正文双链，可在正文输入 [[ 关联其他文章。</p> : null}

      <div className="stack" style={{ gap: 6 }}>
        <strong>入链 · 被谁引用（{incoming.length}）</strong>
        {incoming.length === 0 ? <p className="muted" style={{ margin: 0 }}>暂无其他文章引用本文</p> : (
          <ul className="graph-link-list">
            {incoming.map((s) => (
              <li key={s}><Link to={R.contentDetail(s)} onClick={onClose}>{titleBySlug.get(s) ?? s} <span className="mono muted">{s}</span></Link></li>
            ))}
          </ul>
        )}
      </div>

      <div className="stack" style={{ gap: 6 }}>
        <strong>出链 · 本文引用（{outgoing.length}）</strong>
        {outgoing.length === 0 ? <p className="muted" style={{ margin: 0 }}>正文暂未链接已有文章</p> : (
          <ul className="graph-link-list">
            {outgoing.map((s) => (
              <li key={s}><Link to={R.contentDetail(s)} onClick={onClose}>{titleBySlug.get(s) ?? s} <span className="mono muted">{s}</span></Link></li>
            ))}
          </ul>
        )}
      </div>

      {oneWayHints.length > 0 ? (
        <div className="stack" style={{ gap: 6 }}>
          <strong>单向未互链提示（{oneWayHints.length}）</strong>
          <ul className="graph-link-list">
            {oneWayHints.map((hint, idx) => <li key={idx} className="muted">{hint}</li>)}
          </ul>
        </div>
      ) : null}

      <div className="stack" style={{ gap: 6 }}>
        <strong>未成篇幽灵 [[slug]]（{ghosts.length}）</strong>
        {ghosts.length === 0 ? <p className="muted" style={{ margin: 0 }}>没有待创建的幽灵链接</p> : (
          <ul className="graph-link-list">
            {ghosts.map((g) => (
              <li key={g} className="graph-ghost-row">
                <span className="mono">[[{g}]]</span>
                <button type="button" className="btn" onClick={() => { onClose(); navigate(`${R.content}?new=${encodeURIComponent(g)}`); }}>
                  <Plus size={13} aria-hidden="true" />新建此篇
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
