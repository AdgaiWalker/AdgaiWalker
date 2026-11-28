import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { ActivityStreamPanel } from "./ActivityStreamPanel";

const LEGACY_TAB_KINDS: Record<string, string> = {
  visitors: "visitor",
  feedback: "feedback",
};

export function RunListPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const tab = params.get("tab");

  useEffect(() => {
    if (!tab) return;
    const legacy = tab ? LEGACY_TAB_KINDS[tab] : undefined;
    const next = new URLSearchParams(legacy ? { kind: legacy } : {});
    const existing = params.get("kind");
    if (existing && !legacy) next.set("kind", existing);
    const search = next.toString();
    navigate(search ? "?" + search : location.pathname, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  return <ActivityStreamPanel />;
}
