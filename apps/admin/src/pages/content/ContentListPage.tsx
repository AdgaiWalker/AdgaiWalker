import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { CloudUpload, Plus, RefreshCw, Search } from "lucide-react";
import { isValidContentSlug, sortSeriesMembers } from "@walker/shared/content";
import {
  exportSeriesFile, prefetchContentDetail, useContent, useContentDraftBackup,
  useContentSyncPull, useContentSyncStatus, useGraphHealth, useSaveContent,
} from "../../api/queries";
import { EmptyState, ErrorState, LoadingState } from "../../components/States";
import { autoSlug, buildContinuationDraft } from "../../shared/frontmatter-workflows";
import { timeLabel } from "../../shared/labels";
import { ADMIN_ROUTES as R } from "../../shared/routes";

type FilterMode = "all" | "draft" | "live" | "orphan";
type BadgeState = "verified" | "indexed" | "pending" | "private" | "draft";

const BADGE_META: Record<BadgeState, { cls: string; dot: string; text: string; tip?: string }> = {
  verified: { cls: "badge green", dot: "status-dot live", text: "已上线", tip: "后台发布单已线上确证" },
  indexed: { cls: "badge", dot: "status-dot live", text: "已公开", tip: "已进入公开问答索引" },
  pending: { cls: "badge", dot: "status-dot inflight", text: "待核验", tip: "Git 已公开，等待索引/发布单确证" },
  private: { cls: "badge", dot: "status-dot", text: "私密" },
  draft: { cls: "badge amber", dot: "status-dot draft", text: "草稿" },
};

type ContentBadgeItem = {
  visibility: string; dirty: boolean; missing: readonly unknown[];
  publication: { publishedHash?: string | null; currentPublicHash?: string | null; indexedHash?: string | null };
};

function badgeOf(item: ContentBadgeItem): BadgeState {
  const { publishedHash, currentPublicHash, indexedHash } = item.publication;
  if (publishedHash && currentPublicHash && publishedHash === currentPublicHash) return "verified";
  if (item.visibility === "private") return "private";
  if (item.visibility === "public" && !item.dirty && item.missing.length === 0) {
    return indexedHash && currentPublicHash && indexedHash === currentPublicHash ? "indexed" : "pending";
  }
  return "draft";
}

function resolveEmptyTitle(totalCount: number, hasSearch: boolean, filter: FilterMode, seriesFilter: string): string {
  if (totalCount === 0) return "还没有文章";
  if (seriesFilter) return `「${seriesFilter}」暂无匹配文章`;
  if (!hasSearch) {
    if (filter === "draft") return "暂无草稿";
    if (filter === "live") return "暂无已公开文章";
    if (filter === "orphan") return "暂无孤岛文章";
  }
  return filter === "draft" ? "没有匹配的草稿" : "没有匹配的文章";
}

type NavigatorWithConnection = Navigator & { connection?: { saveData?: boolean } };
type IdleWindow = Window & {
  requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  cancelIdleCallback?: (id: number) => void;
};

let editorAssetsPrefetched = false;

function shouldSkipPrefetch(): boolean {
  return typeof navigator !== "undefined" && Boolean((navigator as NavigatorWithConnection).connection?.saveData);
}

/** 预加载文章详情页与编辑器异步 chunk（saveData 开启时跳过，模块内去重）。 */
export function prefetchEditorAssets(): void {
  if (editorAssetsPrefetched || shouldSkipPrefetch()) return;
  editorAssetsPrefetched = true;
  void import("./ContentDetailPage").catch(() => {});
  void import("./MilkdownCrepeCanvas").catch(() => {});
}

export function ContentListPage() {
  const [params, setParams] = useSearchParams();
  const rawFilter = params.get("filter");
  const filter: FilterMode = rawFilter === "draft" || rawFilter === "live" || rawFilter === "orphan" ? rawFilter : "all";
  const seriesFilter = params.get("series")?.trim() ?? "";

  const query = useContent();
  const healthQuery = useGraphHealth(filter === "orphan");
  const syncQuery = useContentSyncStatus();
  const pullMutation = useContentSyncPull();
  const backupMutation = useContentDraftBackup();
  const saveMutation = useSaveContent();
  const navigate = useNavigate();
  const location = useLocation();
  const [search, setSearch] = useState("");
  const [syncNotice, setSyncNotice] = useState<string | null>(() => (location.state as { notice?: string } | null)?.notice ?? null);

  const updateParam = (key: string, value: string | null) => {
    const p = new URLSearchParams(params);
    if (!value) p.delete(key); else p.set(key, value);
    setParams(p, { replace: true });
  };

  const items = query.data?.data ?? [];
  const existingSlugs = useMemo(() => new Set(items.map((i) => i.slug)), [items]);
  const orphanSlugs = useMemo(() => new Set((healthQuery.data?.issues ?? []).filter((i) => i.kind === "orphan").map((i) => i.slug)), [healthQuery.data]);
  const preparedItems = useMemo(
    () =>
      items.map((item) => {
        const badgeState = badgeOf(item);
        const seriesName = item.series?.trim() ?? "";
        return {
          item,
          slug: item.slug,
          date: item.updatedAt,
          seriesName,
          seriesOrder: item.seriesOrder ?? null,
          badgeState,
          isPublic: badgeState === "verified" || badgeState === "indexed" || badgeState === "pending",
          titleLower: item.title.toLowerCase(),
          slugLower: item.slug.toLowerCase(),
          seriesLower: seriesName.toLowerCase(),
          updatedMs: Date.parse(item.updatedAt) || 0,
        };
      }),
    [items],
  );

  useEffect(() => {
    if (shouldSkipPrefetch()) return;
    const win = typeof window !== "undefined" ? (window as IdleWindow) : undefined;
    let idleId: number | undefined;
    const timerId = window.setTimeout(() => {
      if (win?.requestIdleCallback) {
        idleId = win.requestIdleCallback(() => prefetchEditorAssets(), { timeout: 2000 });
      } else {
        prefetchEditorAssets();
      }
    }, 1500);
    return () => {
      window.clearTimeout(timerId);
      if (idleId !== undefined && win?.cancelIdleCallback) win.cancelIdleCallback(idleId);
    };
  }, []);

  const createInstantDraft = async (opts?: { title?: string; slug?: string }) => {
    const today = new Date().toISOString().slice(0, 10);
    const title = opts?.title?.trim() ?? "";
    const reqSlug = opts?.slug?.trim().toLowerCase() ?? "";
    if (reqSlug && existingSlugs.has(reqSlug)) { navigate(R.contentDetail(reqSlug)); return; }
    const slug = reqSlug && isValidContentSlug(reqSlug) ? reqSlug : autoSlug(title || `draft-${today}`, existingSlugs);
    const raw = buildContinuationDraft({ title, slug, type: "knowledge", hall: "lab", today });
    try { await saveMutation.mutateAsync({ slug, raw, expectedHash: null }); navigate(R.contentDetail(slug)); }
    catch (err) { setSyncNotice(err instanceof Error ? err.message : "创建失败"); }
  };

  const newSlugParam = params.get("new")?.trim() ?? "";
  const newTitleParam = params.get("newTitle")?.trim() ?? "";
  const handledNewRef = useRef<string | null>(null);
  useEffect(() => {
    if ((!newSlugParam && !newTitleParam) || query.isPending) return;
    const key = `${newSlugParam}|${newTitleParam}`;
    if (handledNewRef.current === key) return;
    handledNewRef.current = key;
    const next = new URLSearchParams(params);
    next.delete("new"); next.delete("newTitle");
    setParams(next, { replace: true });
    void createInstantDraft({ title: newTitleParam, slug: newSlugParam || undefined });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newSlugParam, newTitleParam, query.isPending]);

  const dirtyCount = syncQuery.data?.dirtyFiles.length ?? 0;
  const behindCount = syncQuery.data?.behind ?? 0;
  const conflictCount = syncQuery.data?.conflicts?.length ?? 0;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const matched = preparedItems.filter((entry) => {
      if ((filter === "live" && !entry.isPublic) || (filter === "draft" && entry.isPublic)) return false;
      if (filter === "orphan" && !orphanSlugs.has(entry.slug)) return false;
      if (seriesFilter && entry.seriesName !== seriesFilter) return false;
      if (q && !entry.titleLower.includes(q) && !entry.slugLower.includes(q) && !entry.seriesLower.includes(q)) return false;
      return true;
    });
    if (seriesFilter) return sortSeriesMembers(matched);
    return [...matched].sort((a, b) => b.updatedMs - a.updatedMs || a.slug.localeCompare(b.slug));
  }, [preparedItems, filter, seriesFilter, search, orphanSlugs]);

  const hasSearch = search.trim().length > 0;
  const emptyTitle = resolveEmptyTitle(items.length, hasSearch, filter, seriesFilter);
  const showEmptyCreate = items.length === 0 || (!hasSearch && !seriesFilter && filter === "draft");

  const runSync = async (fn: () => Promise<{ message: string }>, refreshContent = false) => {
    setSyncNotice(null);
    try {
      const res = await fn(); setSyncNotice(res.message);
      if (refreshContent) void query.refetch(); void syncQuery.refetch();
    } catch (err) { setSyncNotice(err instanceof Error ? err.message : "同步操作失败"); }
  };

  const handleExportSeries = async (format: "markdown" | "bundle") => {
    if (!seriesFilter) return;
    try { setSyncNotice(await exportSeriesFile(seriesFilter, format)); }
    catch (err) { setSyncNotice(err instanceof Error ? err.message : "导出失败"); }
  };

  const warmArticle = (slug: string) => {
    prefetchEditorAssets();
    void prefetchContentDetail(slug);
  };

  return (
    <>
      <div className="list-toolbar">
        <div className="search-box">
          <Search size={15} className="muted" aria-hidden="true" />
          <input type="search" aria-label="搜索文章" placeholder="搜索标题、slug 或系列…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="chip-row" role="group" aria-label="按状态筛选">
          {([["all", "全部"], ["draft", "草稿"], ["live", "已公开"], ["orphan", "孤岛"]] as const).map(([key, label]) => (
            <button key={key} type="button" className={`chip ${filter === key ? "is-active" : ""}`} onClick={() => updateParam("filter", key === "all" ? null : key)}>{label}</button>
          ))}
        </div>
        {dirtyCount > 0 ? (
          <button type="button" className="btn btn-ghost" disabled={backupMutation.isPending} onClick={() => void runSync(() => backupMutation.mutateAsync())}>
            <CloudUpload size={14} aria-hidden="true" />{backupMutation.isPending ? "备份中…" : `备份草稿 (${dirtyCount})`}
          </button>
        ) : null}
        <button type="button" className="btn btn-primary" disabled={saveMutation.isPending} onClick={() => void createInstantDraft()}>
          <Plus size={15} aria-hidden="true" />{saveMutation.isPending ? "创建中…" : "新建"}
        </button>
      </div>

      {seriesFilter ? (
        <div className="series-filter-bar">
          <strong>{seriesFilter} · {filtered.length} 篇</strong>
          <div className="action-row">
            <button type="button" className="btn" onClick={() => void handleExportSeries("markdown")}>导出 .md</button>
            <button type="button" className="btn" onClick={() => void handleExportSeries("bundle")}>导出包</button>
            <button type="button" className="btn btn-ghost" onClick={() => updateParam("series", null)}>清除</button>
          </div>
        </div>
      ) : null}

      {conflictCount > 0 || behindCount > 0 || syncNotice ? (
        <div className="release-strip warn">
          <span>{syncNotice ?? (conflictCount > 0 ? `检测到 ${conflictCount} 篇同篇冲突，请打开对应文章核对` : `GitHub 有 ${behindCount} 个新提交待拉取`)}</span>
          {behindCount > 0 ? (
            <div className="action-row">
              <button type="button" className="btn" disabled={pullMutation.isPending} onClick={() => void runSync(() => pullMutation.mutateAsync(), true)}>
                <RefreshCw size={13} aria-hidden="true" />{pullMutation.isPending ? "拉取中…" : "拉取最新"}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {query.isPending ? <LoadingState /> : query.isError ? <ErrorState error={query.error} retry={query.refetch} /> : filtered.length === 0 ? (
        <EmptyState title={emptyTitle}>
          {showEmptyCreate ? (
            <button type="button" className="btn btn-primary" disabled={saveMutation.isPending} onClick={() => void createInstantDraft()}>
              <Plus size={15} aria-hidden="true" />{items.length === 0 ? "新建第一篇" : "新建"}
            </button>
          ) : null}
        </EmptyState>
      ) : (
        <div className="article-list">
          {filtered.map(({ item, badgeState, seriesName }) => {
            const m = BADGE_META[badgeState];
            return (
              <div
                key={item.slug}
                className="article-row"
                onMouseEnter={() => warmArticle(item.slug)}
                onFocus={() => warmArticle(item.slug)}
              >
                <Link to={R.contentDetail(item.slug)} className="article-row-main">
                  <span className="article-row-title">{item.title || item.slug}</span>
                  <span className="article-row-meta"><span className="mono">{item.slug}</span><span>·</span><span>{timeLabel(item.updatedAt)}</span></span>
                </Link>
                <div className="action-row">
                  {seriesName ? (
                    <button type="button" className="series-pill" onClick={() => updateParam("series", seriesName)}>
                      {seriesName}{item.seriesOrder != null ? ` #${item.seriesOrder}` : ""}
                    </button>
                  ) : null}
                  {item.translations?.en === "synced" ? (
                    <span className="badge" title="已有英文译文，与中文原文同步">EN</span>
                  ) : item.translations?.en === "stale" ? (
                    <span className="badge amber" title="中文原文已更新，英文译文待同步">EN 待更</span>
                  ) : null}
                  <span className={m.cls} title={m.tip}><span className={m.dot} aria-hidden="true" />{m.text}</span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
