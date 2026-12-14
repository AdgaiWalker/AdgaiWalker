import { lazy, Suspense } from "react";
import { Link, Navigate, Route, Routes } from "react-router-dom";
import { AdminShell } from "./AdminShell";
import { ADMIN_ROUTES as R } from "../shared/routes";
import { ContentListPage } from "../pages/content/ContentListPage";
import { LoadingState } from "../components/States";

const ContentDetailPage = lazy(() =>
  import("../pages/content/ContentDetailPage").then((m) => ({ default: m.ContentDetailPage })),
);
const GoodloopHubPage = lazy(() =>
  import("../pages/rivers/GoodloopHubPage").then((m) => ({ default: m.GoodloopHubPage })),
);
const RiverRoutePage = lazy(() =>
  import("../pages/rivers/GoodloopHubPage").then((m) => ({ default: m.RiverRoutePage })),
);
const ActivityStreamPanel = lazy(() =>
  import("../pages/records/ActivityStreamPanel").then((m) => ({ default: m.ActivityStreamPanel })),
);
const ConversationLogDetailPage = lazy(() =>
  import("../pages/records/ConversationLogDetailPage").then((m) => ({
    default: m.ConversationLogDetailPage,
  })),
);
const SettingsPage = lazy(() =>
  import("../pages/settings/SettingsPage").then((m) => ({ default: m.SettingsPage })),
);

function Lazy({ children }: { children: React.ReactNode }) {
  return <Suspense fallback={<LoadingState />}>{children}</Suspense>;
}

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<AdminShell />}>
        {/* 默认首页与旧书签均收敛到真实工作流 */}
        <Route index element={<Navigate to={R.content} replace />} />
        <Route path={R.overview} element={<Navigate to={R.content} replace />} />
        <Route path="/agents/*" element={<Navigate to={R.settings} replace />} />
        <Route path="/records/runs/*" element={<Navigate to={R.records} replace />} />

        <Route path={R.content} element={<ContentListPage />} />
        <Route path={R.contentPattern} element={<Lazy><ContentDetailPage /></Lazy>} />
        <Route path={R.goodloop} element={<Lazy><GoodloopHubPage /></Lazy>} />
        <Route path={R.riverPattern} element={<Lazy><RiverRoutePage /></Lazy>} />

        <Route path={R.records} element={<Lazy><ActivityStreamPanel /></Lazy>} />
        <Route path={R.conversationPattern} element={<Lazy><ConversationLogDetailPage /></Lazy>} />

        <Route path={R.settings} element={<Lazy><SettingsPage /></Lazy>} />

        <Route
          path="*"
          element={
            <section className="empty-state">
              <strong>页面不存在</strong>
              <Link className="btn" to={R.content}>
                返回文章
              </Link>
            </section>
          }
        />
      </Route>
    </Routes>
  );
}
