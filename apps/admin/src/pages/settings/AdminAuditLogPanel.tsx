import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowDown, RefreshCw } from "lucide-react";
import { useAdminAuditLog } from "../../api/queries";
import { EmptyState, ErrorState, LoadingState } from "../../components/States";
import { timeLabel } from "../../shared/labels";

export function AdminAuditLogPanel() {
  const [writeOnly, setWriteOnly] = useState(true);
  const [before, setBefore] = useState<string | null>(null);
  const qc = useQueryClient();
  const query = useAdminAuditLog({ writeOnly, before });
  const items = query.data?.items ?? [];

  const switchMode = (nextWriteOnly: boolean) => {
    setWriteOnly(nextWriteOnly);
    setBefore(null);
  };

  return (
    <section className="panel stack" aria-label="人工操作审计">
      <header className="panel-heading" style={{ marginBottom: 0 }}>
        <h2>人工操作审计</h2>
        <div className="action-row">
          <button type="button" className={`chip ${writeOnly ? "is-active" : ""}`} aria-pressed={writeOnly} onClick={() => switchMode(true)}>
            仅看写操作
          </button>
          <button type="button" className={`chip ${!writeOnly ? "is-active" : ""}`} aria-pressed={!writeOnly} onClick={() => switchMode(false)}>
            全部
          </button>
          <button type="button" className="btn" onClick={() => void qc.invalidateQueries({ queryKey: ["admin-audit-log"] })}>
            <RefreshCw size={14} aria-hidden="true" />刷新
          </button>
        </div>
      </header>
      <p className="muted" style={{ margin: 0 }}>持久人工操作审计（SQLite · fail-closed：日志不可写时拒绝执行后台变更）。</p>
      {query.isPending ? (
        <LoadingState />
      ) : query.isError ? (
        <ErrorState error={query.error} retry={query.refetch} />
      ) : items.length === 0 ? (
        <EmptyState title="暂无操作审计记录">有管理端操作执行后会写入 SQLite 审计表。</EmptyState>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th style={{ width: 130 }}>时间</th><th style={{ width: 80 }}>操作人</th><th>请求</th><th style={{ width: 110 }}>状态</th></tr>
            </thead>
            <tbody>
              {items.map((row) => (
                <tr key={row.id}>
                  <td className="muted" style={{ whiteSpace: "nowrap" }}>{timeLabel(row.createdAt)}</td>
                  <td>{row.actor}</td>
                  <td className="mono">{row.method} {row.path}</td>
                  <td className="muted">{row.statusCode === null ? "进行中" : `${row.statusCode}${row.durationMs === null ? "" : ` · ${row.durationMs}ms`}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="pagination">
        <button type="button" disabled={!before} onClick={() => setBefore(null)}>回到最新</button>
        <button type="button" disabled={!query.data?.next} onClick={() => query.data?.next && setBefore(query.data.next)}>
          <ArrowDown size={14} aria-hidden="true" />加载更早
        </button>
      </div>
    </section>
  );
}
