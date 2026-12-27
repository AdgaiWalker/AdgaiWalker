import { useState } from "react";
import { Globe, Plus, Trash2 } from "lucide-react";
import type { ConnectedRiverConfig } from "@walker/shared/goodloop";
import { useConnectedRivers } from "../../shared/rivers-config";

export function ConnectedRiversPanel() {
  const [rivers, setRivers] = useConnectedRivers();
  const [newName, setNewName] = useState("");
  const [newOrigin, setNewOrigin] = useState("");
  const [newEmbedUrl, setNewEmbedUrl] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  const toggleMode = (id: string, mode: "studio" | "legacy") => {
    setRivers(rivers.map((r) => (r.id === id ? { ...r, mode } : r)));
    setNotice(mode === "studio" ? "已切换为独立 Studio 控制面模式（iframe 嵌入）" : "已切回本地仓库直连模式");
  };

  const updateEmbedUrl = (id: string, embedUrl: string) => {
    let studioOrigin = embedUrl;
    try {
      studioOrigin = new URL(embedUrl).origin;
    } catch {
      // keep raw until valid
    }
    setRivers(rivers.map((r) => (r.id === id ? { ...r, embedUrl, studioOrigin } : r)));
  };

  const handleAddRiver = () => {
    const name = newName.trim();
    const origin = newOrigin.trim().replace(/\/+$/, "");
    const embedUrl = newEmbedUrl.trim() || `${origin}/embed`;
    if (!name || !origin) return;
    let studioOrigin = origin;
    try {
      studioOrigin = new URL(embedUrl).origin;
    } catch {
      return;
    }
    const id = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || `river-${Date.now()}`;
    const entry: ConnectedRiverConfig = {
      id,
      name,
      origin,
      studioOrigin,
      embedUrl,
      mode: "studio",
    };
    setRivers([...rivers.filter((r) => r.id !== id), entry]);
    setNewName("");
    setNewOrigin("");
    setNewEmbedUrl("");
    setNotice(`已接入新大河「${name}」，顶部导航已自动出现入口`);
  };

  const handleRemoveRiver = (id: string) => {
    if (id === "goodloop") return;
    setRivers(rivers.filter((r) => r.id !== id));
    setNotice(`已移除大河 ${id}`);
  };

  return (
    <div className="stack">
      <p className="muted" style={{ margin: 0 }}>
        配置当前博客后台挂载的独立大河控制面（遵循 <span className="mono">river-embed/v1</span> 协议）。谁拥有某条大河的 GitHub 权限，即可在自己后台接入其独立 Studio。
      </p>
      {notice ? (
        <p className="notice" role="status" style={{ margin: 0 }}>
          {notice}
        </p>
      ) : null}

      {rivers.map((river) => (
        <div key={river.id} className="card stack" style={{ gap: 8 }}>
          <div className="action-row" style={{ justifyContent: "space-between" }}>
            <div className="action-row" style={{ gap: 8 }}>
              <Globe size={15} aria-hidden="true" />
              <strong>{river.name}</strong>
              <span className="badge mono">{river.id}</span>
            </div>
            {river.id !== "goodloop" ? (
              <button
                type="button"
                className="btn btn-ghost"
                style={{ color: "var(--red)" }}
                onClick={() => handleRemoveRiver(river.id)}
              >
                <Trash2 size={14} aria-hidden="true" />移除
              </button>
            ) : null}
          </div>

          {river.id === "goodloop" ? (
            <div className="chip-row" role="radiogroup" aria-label="Goodloop 控制面模式">
              <button
                type="button"
                className={`chip ${river.mode === "legacy" ? "is-active" : ""}`}
                aria-pressed={river.mode === "legacy"}
                onClick={() => toggleMode(river.id, "legacy")}
              >
                本地仓库直连（兼容模式）
              </button>
              <button
                type="button"
                className={`chip ${river.mode === "studio" ? "is-active" : ""}`}
                aria-pressed={river.mode === "studio"}
                onClick={() => toggleMode(river.id, "studio")}
              >
                独立 Studio 控制面（iframe）
              </button>
            </div>
          ) : null}

          <label className="field-col">
            <span className="muted">Studio 嵌入地址（embedUrl）</span>
            <input
              type="url"
              aria-label={`${river.name} Studio 嵌入地址`}
              value={river.embedUrl}
              onChange={(e) => updateEmbedUrl(river.id, e.target.value)}
            />
          </label>
        </div>
      ))}

      <div className="card stack" style={{ gap: 8 }}>
        <strong>接入其他独立大河</strong>
        <input
          type="text"
          placeholder="大河名称（如 AI Notes River）"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
        />
        <input
          type="url"
          placeholder="大河主站地址（如 https://river.example.com）"
          value={newOrigin}
          onChange={(e) => setNewOrigin(e.target.value)}
        />
        <input
          type="url"
          placeholder="Studio 嵌入地址（默认 https://studio.example.com/embed）"
          value={newEmbedUrl}
          onChange={(e) => setNewEmbedUrl(e.target.value)}
        />
        <div>
          <button
            type="button"
            className="btn"
            disabled={!newName.trim() || !newOrigin.trim()}
            onClick={handleAddRiver}
          >
            <Plus size={14} aria-hidden="true" />接入大河
          </button>
        </div>
      </div>
    </div>
  );
}
