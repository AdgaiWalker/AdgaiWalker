import { Link, useLocation, useParams } from "react-router-dom";
import { useConnectedRivers } from "../../shared/rivers-config";
import { ADMIN_ROUTES as R } from "../../shared/routes";
import { GoodloopPage } from "../goodloop/GoodloopPage";
import { RiverStudioEmbed, type RiverHandoffDraft } from "./RiverStudioEmbed";

export function GoodloopHubPage() {
  const [rivers] = useConnectedRivers();
  const location = useLocation();
  const handoffDraft = (location.state as { handoffDraft?: RiverHandoffDraft } | null)?.handoffDraft ?? null;
  const goodloop = rivers.find((r) => r.id === "goodloop");
  if (goodloop && goodloop.mode === "studio") {
    return <RiverStudioEmbed river={goodloop} handoffDraft={handoffDraft} />;
  }
  return <GoodloopPage />;
}

export function RiverRoutePage() {
  const { riverId } = useParams();
  const location = useLocation();
  const handoffDraft = (location.state as { handoffDraft?: RiverHandoffDraft } | null)?.handoffDraft ?? null;
  const [rivers] = useConnectedRivers();
  const hit = rivers.find((r) => r.id === riverId);
  if (!hit) {
    return (
      <section className="empty-state">
        <strong>未找到大河配置：{riverId}</strong>
        <Link className="btn" to={R.settingsRivers}>
          前往系统设置配置大河
        </Link>
      </section>
    );
  }
  return <RiverStudioEmbed river={hit} handoffDraft={handoffDraft} />;
}
