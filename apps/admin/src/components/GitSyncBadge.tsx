import { Link } from "react-router-dom";
import { AlertCircle, AlertTriangle, ArrowDownCircle, CheckCircle2, GitPullRequest } from "lucide-react";
import { formatSyncStatusSummary } from "@walker/shared/ops";
import { useContentSyncStatus } from "../api/queries";
import { ADMIN_ROUTES as R } from "../shared/routes";

const STATE_BADGE: Record<string, string> = {
  synced: "badge green",
  behind: "badge amber",
  diverged: "badge amber",
  conflict: "badge red",
  error: "badge red",
  ahead: "badge blue",
  dirty: "badge",
  unknown: "badge",
};

export function GitSyncBadge() {
  const { data: status } = useContentSyncStatus();
  const summary = formatSyncStatusSummary(status);
  const label = summary.state === "behind"
    ? `待拉取 (${status?.behind ?? 0})`
    : summary.state === "synced"
      ? "GitHub 已同步"
      : summary.label;

  const icon = summary.state === "synced"
    ? <CheckCircle2 size={12} aria-hidden="true" />
    : summary.state === "behind"
      ? <ArrowDownCircle size={12} aria-hidden="true" />
      : summary.state === "error" || summary.state === "conflict"
        ? <AlertCircle size={12} aria-hidden="true" />
        : summary.state === "diverged" || summary.state === "unknown"
          ? <AlertTriangle size={12} aria-hidden="true" />
          : <GitPullRequest size={12} aria-hidden="true" />;

  return (
    <Link to={R.content} className={STATE_BADGE[summary.state] ?? "badge"} title={summary.description}>
      {icon}
      <span>{label}</span>
    </Link>
  );
}
