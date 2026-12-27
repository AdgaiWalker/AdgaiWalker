import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowDown, ArrowUp, ExternalLink, FolderInput, RefreshCw, Trash2 } from "lucide-react";
import {
  buildGoodloopDocUrl,
  GOODLOOP_DEFAULT_SITE_URL,
  listGoodloopContainers,
  parseGoodloopSource,
  type GoodloopChildNode,
  type GoodloopContainerSummary,
  type GoodloopMovePosition,
  type GoodloopPageRef,
} from "@walker/shared/goodloop";
import {
  isGoodloopRecordInFlight,
  useGoodloopTree,
  useMoveGoodloopPage,
  useRemoveGoodloopPage,
} from "../../api/goodloop";
import { Dialog } from "../../components/Dialog";
import { EmptyState, ErrorState, LoadingState } from "../../components/States";
import { ADMIN_ROUTES as R } from "../../shared/routes";

type PendingAction =
  | {
      kind: "reorder";
      doc: string;
      title: string;
      groupId: string;
      groupLabel: string;
      direction: "up" | "down";
      position: GoodloopMovePosition;
      nextOrdinal: number;
    }
  | {
      kind: "move";
      doc: string;
      title: string;
      fromGroupId: string;
      fromGroupLabel: string;
    }
  | {
      kind: "remove";
      doc: string;
      title: string;
      groupLabel: string;
      iwalkSlug: string | null;
    };

function encodePos(pos: "first" | "last" | { after: string }): string {
  return pos === "first" || pos === "last" ? pos : `after:${pos.after}`;
}

function decodePos(raw: string): "first" | "last" | { after: string } {
  return raw === "first" || raw === "last" ? raw : { after: raw.slice("after:".length) };
}

export function GoodloopPage() {
  const [pollActive, setPollActive] = useState(false);
  const treeQuery = useGoodloopTree({ refetchInterval: pollActive ? 8_000 : false });
  const moveMutation = useMoveGoodloopPage();
  const removeMutation = useRemoveGoodloopPage();

  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const [moveTargetGroupId, setMoveTargetGroupId] = useState("");
  const [movePositionKey, setMovePositionKey] = useState("last");
  const [notice, setNotice] = useState<{ tone: "" | "ok" | "err"; text: string } | null>(null);

  const data = treeQuery.data;
  const siteOrigin = data?.goodloopOrigin ?? GOODLOOP_DEFAULT_SITE_URL;
  const tree = data?.tree ?? null;
  const pageTitles = data?.pageTitles ?? {};
  const containers = useMemo<GoodloopContainerSummary[]>(
    () => (data?.containers?.length ? data.containers : tree ? listGoodloopContainers(tree) : []),
    [data?.containers, tree],
  );

  useEffect(() => {
    const anyInFlight = Object.values(data?.recordsByDoc ?? {}).some((rec) => isGoodloopRecordInFlight(rec));
    setPollActive(anyInFlight);
  }, [data?.recordsByDoc]);

  const busy = moveMutation.isPending || removeMutation.isPending;

  const openMoveDialog = (doc: string, title: string, fromGroupId: string, fromGroupLabel: string) => {
    const fallbackContainer = containers.find((c) => c.id !== fromGroupId) ?? containers[0];
    setMoveTargetGroupId(fallbackContainer?.id ?? fromGroupId);
    setMovePositionKey("last");
    setPendingAction({ kind: "move", doc, title, fromGroupId, fromGroupLabel });
  };

  const openReorderDialog = (
    container: GoodloopContainerSummary,
    index: number,
    direction: "up" | "down",
  ) => {
    const page = container.pages[index];
    if (!page) return;
    const title = pageTitles[page.doc] || page.doc;
    let position: GoodloopMovePosition;
    let nextOrdinal: number;
    if (direction === "up") {
      if (index === 0) return;
      position = index === 1 ? "first" : { index: index - 1 };
      nextOrdinal = index;
    } else {
      if (index >= container.pages.length - 1) return;
      position = { index: index + 1 };
      nextOrdinal = index + 2;
    }
    setPendingAction({
      kind: "reorder",
      doc: page.doc,
      title,
      groupId: container.id,
      groupLabel: container.pathTitles.join(" / "),
      direction,
      position,
      nextOrdinal,
    });
  };

  const handleConfirmAction = async () => {
    if (!pendingAction) return;
    setNotice(null);
    try {
      if (pendingAction.kind === "reorder") {
        await moveMutation.mutateAsync({
          doc: pendingAction.doc,
          targetGroupId: pendingAction.groupId,
          position: pendingAction.position,
          confirm: true,
        });
        setNotice({
          tone: "ok",
          text: `已推送：将「${pendingAction.title}」调至「${pendingAction.groupLabel}」第 ${pendingAction.nextOrdinal} 位，几十秒后生效。`,
        });
      } else if (pendingAction.kind === "move") {
        const targetContainer = containers.find((c) => c.id === moveTargetGroupId);
        await moveMutation.mutateAsync({
          doc: pendingAction.doc,
          targetGroupId: moveTargetGroupId,
          position: decodePos(movePositionKey),
          confirm: true,
        });
        setNotice({
          tone: "ok",
          text: `已推送：将「${pendingAction.title}」移至「${targetContainer?.pathTitles.join(" / ") ?? moveTargetGroupId}」，几十秒后生效。`,
        });
      } else {
        await removeMutation.mutateAsync({
          doc: pendingAction.doc,
          confirm: true,
        });
        setNotice({
          tone: "ok",
          text: `已推送：将「${pendingAction.title}」移出 Goodloop，几十秒后生效。`,
        });
      }
      setPendingAction(null);
      void treeQuery.refetch();
    } catch (err) {
      setNotice({ tone: "err", text: err instanceof Error ? err.message : "操作失败，请重试" });
    }
  };

  const moveTargetContainer = useMemo(
    () => containers.find((c) => c.id === moveTargetGroupId) ?? null,
    [containers, moveTargetGroupId],
  );

  const renderPageList = (container: GoodloopContainerSummary) => {
    if (container.pages.length === 0) {
      return <p className="muted" style={{ margin: "6px 0 0", fontSize: 13 }}>当前格子还没有页面</p>;
    }
    const groupLabel = container.pathTitles.join(" / ");
    return (
      <div className="article-list" style={{ marginTop: 8 }}>
        {container.pages.map((page: GoodloopPageRef, idx: number) => {
          const parsedSource = parseGoodloopSource(page.source);
          const iwalkSlug = parsedSource.kind === "iwalk" ? parsedSource.slug : null;
          const title = pageTitles[page.doc] || page.doc;
          const docUrl = buildGoodloopDocUrl(siteOrigin, page.doc);
          const rec = data?.recordsByDoc?.[page.doc];
          const onlyPageInGroup = container.pages.length <= 1;
          const onlyPageHint = onlyPageInGroup ? "每个分组至少保留 1 篇文章" : undefined;
          return (
            <div key={page.doc} className="article-row" data-doc={page.doc}>
              <div className="article-row-main">
                <div className="action-row" style={{ gap: 6 }}>
                  <span className="muted mono tabular-nums">#{idx + 1}</span>
                  <span className="article-row-title">{title}</span>
                  {iwalkSlug ? (
                    <span className="badge green">iwalk 文章</span>
                  ) : (
                    <span className="badge">原有页面</span>
                  )}
                  {rec && isGoodloopRecordInFlight(rec) ? (
                    <span className="badge blue">同步中</span>
                  ) : null}
                </div>
                <div className="article-row-meta">
                  <span className="mono">/start/{page.doc}</span>
                  {iwalkSlug ? (
                    <>
                      <span>·</span>
                      <Link to={R.contentDetail(iwalkSlug)} style={{ textDecoration: "underline" }}>
                        编辑原文
                      </Link>
                    </>
                  ) : null}
                  <span>·</span>
                  <a href={docUrl} target="_blank" rel="noreferrer" style={{ textDecoration: "underline" }}>
                    打开页面
                  </a>
                </div>
              </div>
              <div className="action-row">
                <button
                  type="button"
                  className="btn btn-ghost"
                  aria-label={`上移 ${title}`}
                  disabled={busy || idx === 0}
                  onClick={() => openReorderDialog(container, idx, "up")}
                >
                  <ArrowUp size={14} aria-hidden="true" />上移
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  aria-label={`下移 ${title}`}
                  disabled={busy || idx === container.pages.length - 1}
                  onClick={() => openReorderDialog(container, idx, "down")}
                >
                  <ArrowDown size={14} aria-hidden="true" />下移
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  aria-label={`移动 ${title}`}
                  title={onlyPageHint}
                  disabled={busy || containers.length < 2 || onlyPageInGroup}
                  onClick={() => openMoveDialog(page.doc, title, container.id, groupLabel)}
                >
                  <FolderInput size={14} aria-hidden="true" />换格子
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  style={{ color: "var(--red)" }}
                  aria-label={`移出 ${title}`}
                  title={onlyPageHint}
                  disabled={busy || onlyPageInGroup}
                  onClick={() =>
                    setPendingAction({
                      kind: "remove",
                      doc: page.doc,
                      title,
                      groupLabel,
                      iwalkSlug,
                    })
                  }
                >
                  <Trash2 size={14} aria-hidden="true" />移出
                </button>
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  const renderTreeNode = (node: GoodloopChildNode) => {
    if (node.kind === "home") {
      return (
        <section key={node.id} className="panel" data-node-kind="home">
          <div className="panel-heading" style={{ marginBottom: 0 }}>
            <div className="action-row">
              <h2>{node.title}</h2>
              <span className="badge">主页 · 只读</span>
              <span className="muted mono">{node.route}</span>
            </div>
            <a className="btn btn-ghost" href={siteOrigin} target="_blank" rel="noreferrer">
              <ExternalLink size={13} aria-hidden="true" />访问主页
            </a>
          </div>
        </section>
      );
    }

    if (node.kind === "page") {
      return (
        <section key={node.id} className="panel" data-node-kind="page">
          <div className="panel-heading" style={{ marginBottom: 0 }}>
            <div className="action-row">
              <h2>{node.title}</h2>
              <span className="badge">单页 · 只读</span>
              <span className="muted mono">{node.route}</span>
            </div>
            <a className="btn btn-ghost" href={`${siteOrigin}${node.route}`} target="_blank" rel="noreferrer">
              <ExternalLink size={13} aria-hidden="true" />打开页面
            </a>
          </div>
        </section>
      );
    }

    if (node.kind === "external") {
      return (
        <section key={node.id} className="panel" data-node-kind="external">
          <div className="panel-heading" style={{ marginBottom: 0 }}>
            <div className="action-row">
              <h2>{node.title}</h2>
              <span className="badge">外链 · 只读</span>
              <span className="muted mono">{node.href}</span>
            </div>
            <a className="btn btn-ghost" href={node.href} target="_blank" rel="noreferrer">
              <ExternalLink size={13} aria-hidden="true" />打开
            </a>
          </div>
        </section>
      );
    }

    if (node.kind === "section" && Array.isArray(node.children) && node.children.length > 0) {
      return (
        <section key={node.id} className="panel" data-node-kind="section">
          <div className="panel-heading">
            <h2>{node.title}</h2>
            <span className="muted" style={{ fontSize: 12 }}>
              {node.children.length} 个分组
            </span>
          </div>
          <div className="stack">
            {node.children.map((child) => {
              const container: GoodloopContainerSummary = {
                id: child.id,
                title: child.title,
                pathTitles: [node.title, child.title],
                kind: "group",
                pages: child.pages,
              };
              return (
                <div key={child.id} data-group-id={child.id}>
                  <div className="action-row" style={{ justifyContent: "space-between" }}>
                    <strong style={{ fontSize: 13.5 }}>{child.title}</strong>
                    <span className="muted tabular-nums" style={{ fontSize: 12 }}>
                      {container.pages.length} 篇
                    </span>
                  </div>
                  {renderPageList(container)}
                </div>
              );
            })}
          </div>
        </section>
      );
    }

    const leafPages = node.kind === "group" ? node.pages : (node.pages ?? []);
    const sectionContainer: GoodloopContainerSummary = {
      id: node.id,
      title: node.title,
      pathTitles: [node.title],
      kind: node.kind === "group" ? "group" : "section",
      pages: leafPages,
    };
    return (
      <section key={node.id} className="panel" data-node-kind={node.kind} data-group-id={node.id}>
        <div className="panel-heading">
          <h2>{node.title}</h2>
          <span className="muted tabular-nums" style={{ fontSize: 12 }}>
            {sectionContainer.pages.length} 篇
          </span>
        </div>
        {renderPageList(sectionContainer)}
      </section>
    );
  };

  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Goodloop</h1>
          <p className="muted">管理 {siteOrigin.replace(/^https?:\/\//, "")} 目录树：调顺序、换格子与移出。</p>
        </div>
        <div className="page-heading-action">
          <a className="btn btn-ghost" href={siteOrigin} target="_blank" rel="noreferrer">
            <ExternalLink size={14} aria-hidden="true" />打开站点
          </a>
          <button
            type="button"
            className="btn"
            disabled={treeQuery.isFetching}
            onClick={() => void treeQuery.refetch()}
          >
            <RefreshCw size={14} aria-hidden="true" />刷新
          </button>
        </div>
      </div>

      {notice ? (
        <div className={`release-strip ${notice.tone}`.trim()} role={notice.tone === "err" ? "alert" : "status"}>
          <span>{notice.text}</span>
        </div>
      ) : null}

      {treeQuery.isPending ? (
        <LoadingState />
      ) : treeQuery.isError ? (
        <ErrorState error={treeQuery.error} retry={treeQuery.refetch} />
      ) : !data?.enabled || !tree ? (
        <EmptyState title="Goodloop 发布未启用">
          <p className="empty-body">
            {data?.error || "请在服务端配置 WALKER_GOODLOOP_REPO_DIR（本地 goodloop.si 仓库目录）后刷新。"}
          </p>
        </EmptyState>
      ) : (
        <div className="stack">{tree.children.map(renderTreeNode)}</div>
      )}

      <Dialog
        open={pendingAction !== null}
        title={
          pendingAction?.kind === "remove"
            ? "确认移出 Goodloop？"
            : pendingAction?.kind === "move"
              ? "移动到别的格子"
              : "确认调整顺序？"
        }
        dismissible={!busy}
        onClose={() => setPendingAction(null)}
      >
        {pendingAction?.kind === "reorder" ? (
          <div className="stack">
            <p style={{ margin: 0 }}>
              将「{pendingAction.title}」在「{pendingAction.groupLabel}」中
              {pendingAction.direction === "up" ? "上移" : "下移"}至第 {pendingAction.nextOrdinal} 位，并推送一次 Git 提交。
            </p>
            <div className="action-row" style={{ justifyContent: "flex-end" }}>
              <button type="button" className="btn" autoFocus disabled={busy} onClick={() => setPendingAction(null)}>
                取消
              </button>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void handleConfirmAction()}>
                {busy ? "推送中…" : "确认调整"}
              </button>
            </div>
          </div>
        ) : pendingAction?.kind === "move" ? (
          <div className="stack">
            <p style={{ margin: 0 }}>
              移动「{pendingAction.title}」（当前位于「{pendingAction.fromGroupLabel}」）：
            </p>
            <label className="field-col">
              <span className="muted">目标格子</span>
              <select
                aria-label="目标格子"
                value={moveTargetGroupId}
                disabled={busy}
                onChange={(e) => {
                  setMoveTargetGroupId(e.target.value);
                  setMovePositionKey("last");
                }}
              >
                {containers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.pathTitles.join(" / ")}（{c.pages.length} 篇）
                  </option>
                ))}
              </select>
            </label>
            <label className="field-col">
              <span className="muted">放入位置</span>
              <select
                aria-label="放入位置"
                value={movePositionKey}
                disabled={busy || !moveTargetContainer}
                onChange={(e) => setMovePositionKey(e.target.value)}
              >
                <option value="first">第 1 篇</option>
                {(moveTargetContainer?.pages ?? [])
                  .filter((p) => p.doc !== pendingAction.doc)
                  .map((p) => (
                    <option key={p.doc} value={encodePos({ after: p.doc })}>
                      放在「{pageTitles[p.doc] || p.doc}」之后
                    </option>
                  ))}
                <option value="last">末尾</option>
              </select>
            </label>
            <div className="action-row" style={{ justifyContent: "flex-end" }}>
              <button type="button" className="btn" autoFocus disabled={busy} onClick={() => setPendingAction(null)}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || !moveTargetGroupId}
                onClick={() => void handleConfirmAction()}
              >
                {busy ? "推送中…" : "确认移动"}
              </button>
            </div>
          </div>
        ) : pendingAction?.kind === "remove" ? (
          <div className="stack">
            <p style={{ margin: 0 }}>
              {pendingAction.iwalkSlug
                ? `将从「${pendingAction.groupLabel}」移出「${pendingAction.title}」并删除 wiki/docs/${pendingAction.doc}.md（iwalk 原文章不受影响）。`
                : `仅将「${pendingAction.title}」从「${pendingAction.groupLabel}」目录树中移出，仓库原文件保留。`}
            </p>
            <div className="action-row" style={{ justifyContent: "flex-end" }}>
              <button type="button" className="btn" autoFocus disabled={busy} onClick={() => setPendingAction(null)}>
                取消
              </button>
              <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void handleConfirmAction()}>
                {busy ? "推送中…" : "确认移出"}
              </button>
            </div>
          </div>
        ) : null}
      </Dialog>
    </>
  );
}
