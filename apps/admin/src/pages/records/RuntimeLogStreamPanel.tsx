import { useRef, useState } from "react";
import {
  RUNTIME_LOG_CHANNEL_LABELS,
  RUNTIME_LOG_CHANNELS,
  isRuntimeErrorEntry,
  isRuntimeWarningEntry,
  type RuntimeLogChannel,
  type RuntimeLogEntry,
} from "@walker/shared/ops";
import { useRuntimeLogs } from "../../api/queries";
import { EmptyState, ErrorState, LoadingState } from "../../components/States";
import { clockLabel } from "../../shared/labels";
import { useAutoScrollPin } from "../../shared/useUxGuard";

export const RUNTIME_POLL_INTERVAL_MS = 5_000;
export const RUNTIME_STALE_THRESHOLD_MS = 15_000;
export const RUNTIME_LOG_LIMIT = 500;

const EMPTY_ENTRIES: RuntimeLogEntry[] = [];

const CHANNEL_FILTERS: Array<{ value: RuntimeLogChannel | "all"; label: string }> = [
  { value: "all", label: "全部" },
  ...RUNTIME_LOG_CHANNELS.map((c) => ({ value: c, label: RUNTIME_LOG_CHANNEL_LABELS[c] })),
];

function lineStyle(entry: RuntimeLogEntry): { color?: string } {
  if (isRuntimeErrorEntry(entry)) return { color: "#b91c1c" };
  if (isRuntimeWarningEntry(entry)) return { color: "#92400e" };
  return {};
}

export function RuntimeLogStreamPanel({ errorsOnly, pollingEnabled = true }: { errorsOnly: boolean; pollingEnabled?: boolean }) {
  const [channel, setChannel] = useState<RuntimeLogChannel | "all">("all");
  const preRef = useRef<HTMLPreElement | null>(null);

  const query = useRuntimeLogs({
    limit: RUNTIME_LOG_LIMIT,
    ...(channel === "all" ? {} : { channel }),
    errorsOnly,
    refetchInterval: pollingEnabled ? RUNTIME_POLL_INTERVAL_MS : false,
  });
  const data = query.data;
  const entries = data?.entries ?? EMPTY_ENTRIES;
  const { pinned, scrollToBottom, onScroll } = useAutoScrollPin(preRef, entries);
  const counts = data?.counts ?? { task: 0, chat: 0, sys: 0 };
  const note =
    channel === "all"
      ? `任务 ${counts.task} · 对话 ${counts.chat} · 系统 ${counts.sys}`
      : `${RUNTIME_LOG_CHANNEL_LABELS[channel]} ${entries.length} 行`;

  return (
    <section className="panel stack" aria-label="运行日志">
      <header className="panel-heading" style={{ marginBottom: 0 }}>
        <h2>运行日志</h2>
        <div className="action-row">
          {CHANNEL_FILTERS.map((f) => (
            <button key={f.value} type="button" className="chip" aria-pressed={channel === f.value} onClick={() => setChannel(f.value)}>
              {f.label}
            </button>
          ))}
          <span className="muted">{note}</span>
          {!pinned && entries.length > 0 ? (
            <button type="button" className="btn btn-ghost" onClick={scrollToBottom}>
              回到底部
            </button>
          ) : null}
        </div>
      </header>

      {data && data.dropped > 0 ? <p className="muted" style={{ margin: 0 }}><strong>已因容量上限覆盖 {data.dropped} 行，读数不完整。</strong></p> : null}

      {query.isPending ? (
        <LoadingState />
      ) : query.isError ? (
        <ErrorState error={query.error} retry={query.refetch} />
      ) : entries.length === 0 ? (
        errorsOnly ? (
          <EmptyState title="只看报错时没有匹配的运行日志">关掉「只看报错」可以看到全部频道；这里不会用未筛选的内容顶替。</EmptyState>
        ) : (
          <EmptyState title="暂无运行日志">服务启动后自动写入；进程崩溃或启动失败时请查看终端日志。</EmptyState>
        )
      ) : (
        <pre
          ref={preRef}
          aria-label="运行日志流"
          className="runtime-pre"
          onScroll={onScroll}
        >
          {entries.map((entry, idx) => (
            <span key={`${idx}:${entry.ts}`} style={{ display: "block", ...lineStyle(entry) }}>
              {channel === "all" ? `[${RUNTIME_LOG_CHANNEL_LABELS[entry.channel]}] ` : ""}
              {clockLabel(entry.ts)} {entry.text}
              {entry.truncated ? "（已截断）" : ""}
            </span>
          ))}
        </pre>
      )}
    </section>
  );
}
