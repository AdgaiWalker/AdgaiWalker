/**
 * 图谱组件 —— 组合画布、筛选设置与局部图。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { SlidersHorizontal, X } from 'lucide-react';
import type { KnowledgeGraph as KnowledgeGraphData } from '@walker/shared/graph';
import { useI18n } from '../../i18n/context';
import { dualEntry } from '../../shared/dual-entry';
import { GraphCanvas } from './GraphCanvas';
import { GraphSettingsPanel } from './GraphSettingsPanel';
import {
  applyGraphSettings,
  createDefaultGraphSettings,
  graphQueryNeedsBodies,
  localNeighborhood,
  nodeHref,
  nodeQuery,
  type GraphSettings,
} from './graph-view-model';

type Props = {
  graph: KnowledgeGraphData;
  bodies: Readonly<Record<string, string>>;
  height?: number;
  local?: { centerId: string };
  initialSettings?: Partial<GraphSettings>;
  compact?: boolean;
  onRequireBodies?: () => void;
};

export function KnowledgeGraph({
  graph,
  bodies,
  height = 560,
  local,
  initialSettings,
  compact = false,
  onRequireBodies,
}: Props) {
  const navigate = useNavigate();
  const { t, path } = useI18n();
  const [settings, setSettings] = useState<GraphSettings>(() => {
    const base = createDefaultGraphSettings();
    return initialSettings
      ? { filters: { ...base.filters, ...initialSettings.filters }, local: { ...base.local, ...initialSettings.local } }
      : base;
  });
  const [settingsOpen, setSettingsOpen] = useState(!compact);
  const [isolateId, setIsolateId] = useState<string | null>(null);

  const setSearch = useCallback((search: string) => {
    setSettings((cur) => ({ ...cur, filters: { ...cur.filters, search } }));
  }, []);

  const needsBodies = useMemo(
    () => graphQueryNeedsBodies(settings.filters.search),
    [settings.filters.search],
  );
  useEffect(() => {
    if (needsBodies && onRequireBodies) onRequireBodies();
  }, [needsBodies, onRequireBodies]);

  const baseGraph = useMemo(() => {
    if (local) return localNeighborhood(graph, local.centerId, settings.local);
    if (isolateId) return localNeighborhood(graph, isolateId, { ...settings.local, depth: 1 });
    return graph;
  }, [graph, local, isolateId, settings.local]);

  const view = useMemo(() => applyGraphSettings(baseGraph, settings, bodies), [baseGraph, settings, bodies]);

  return (
    <div className={`knowledge-graph${compact ? ' is-compact' : ''}`}>
      <div className="graph-stage">
        <GraphCanvas
          nodes={view.nodes}
          edges={view.edges}
          seed={graph.seed}
          height={height}
          onActivate={(node) => {
            const href = nodeHref(node, dualEntry.browse.path);
            if (href) navigate(path(href));
            else setSearch(nodeQuery(node));
          }}
          onIsolate={(node) => {
            if (!local) setIsolateId(node.id);
          }}
          onFilterFrom={(node) => setSearch(nodeQuery(node))}
        />

        <div className="graph-toolbar">
          {compact ? (
            <button
              type="button"
              className={`graph-settings-toggle${settingsOpen ? ' is-open' : ''}`}
              aria-expanded={settingsOpen}
              onClick={() => setSettingsOpen((cur) => !cur)}
            >
              <SlidersHorizontal size={13} aria-hidden />
              <span>{settingsOpen ? t.graph.settingsOpen : t.graph.settingsClosed}</span>
            </button>
          ) : null}
          {isolateId ? (
            <button type="button" className="graph-exit-isolate" onClick={() => setIsolateId(null)}>
              <X size={13} aria-hidden />
              {t.graph.exitIsolate}
            </button>
          ) : null}
        </div>
      </div>

      {settingsOpen ? (
        <div className="graph-side">
          <GraphSettingsPanel
            settings={settings}
            onChange={setSettings}
            onRestore={() => setSettings(createDefaultGraphSettings())}
            queryError={view.queryError}
            nodeCount={view.nodes.length}
            edgeCount={view.edges.length}
            showLocal={Boolean(local)}
          />
        </div>
      ) : null}
    </div>
  );
}
