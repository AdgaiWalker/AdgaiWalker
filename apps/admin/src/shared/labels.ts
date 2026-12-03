export const statusLabel = (value: string) =>
  ({
    SUCCESS: "执行成功",
    FAILED: "执行失败",
    CANCELLED: "已取消",
    QUEUED: "排队中",
    CLAIMED: "已领取",
    RUNNING: "运行中",
    STOPPING: "停止中",
    UNKNOWN: "无法确认",
    SUCCEEDED: "已完成",
  })[value] ?? "状态未知";

export function timeLabel(value?: string) {
  const date = value ? new Date(value) : null;
  return date && Number.isFinite(date.getTime())
    ? date.toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
    : "未知";
}

export function clockLabel(ts: string): string {
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? "--:--:--" : d.toLocaleTimeString("zh-CN", { hour12: false });
}
