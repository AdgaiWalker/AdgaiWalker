import type { ReactNode } from 'react';
import { RotateCcw } from 'lucide-react';
import { GRAPH_ZH, LOCAL_DEPTH_RANGE } from './obsidian/constants';
import { GRAPH_QUERY_HELP, type GraphSettings } from './graph-view-model';

type Props = {
  settings: GraphSettings;
  onChange: (next: GraphSettings) => void;
  onRestore: () => void;
  queryError: string | null;
  nodeCount: number;
  edgeCount: number;
  showLocal?: boolean;
};

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details open className="graph-settings-group">
      <summary>{title}</summary>
      <div className="graph-settings-body">{children}</div>
    </details>
  );
}

function Toggle({ label, tooltip, checked, onChange }: { label: string; tooltip: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="graph-toggle" title={tooltip}>
      <span>{label}</span>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

export function GraphSettingsPanel({ settings, onChange, onRestore, queryError, nodeCount, edgeCount, showLocal = false }: Props) {
  const { filters, local } = settings;
  const patchFilters = (partial: Partial<GraphSettings['filters']>) => onChange({ ...settings, filters: { ...filters, ...partial } });
  const patchLocal = (partial: Partial<GraphSettings['local']>) => onChange({ ...settings, local: { ...local, ...partial } });

  return (
    <aside className="graph-settings" aria-label={GRAPH_ZH.title}>
      <header className="graph-settings-head">
        <h2>{GRAPH_ZH.title}</h2>
        <button type="button" className="graph-restore" onClick={onRestore} title={GRAPH_ZH.restore}>
          <RotateCcw size={13} aria-hidden />
          {GRAPH_ZH.restore}
        </button>
      </header>
      <p className="meta">{nodeCount} 个节点 · {edgeCount} 条边</p>

      {showLocal ? (
        <Section title={GRAPH_ZH.localSection}>
          <label className="graph-slider" title={GRAPH_ZH.local.depthTooltip}>
            <span className="graph-slider-head">
              <span>{GRAPH_ZH.local.depth}</span>
              <span className="meta">{local.depth}</span>
            </span>
            <input
              type="range"
              value={local.depth}
              min={LOCAL_DEPTH_RANGE.min}
              max={LOCAL_DEPTH_RANGE.max}
              step={LOCAL_DEPTH_RANGE.step}
              onChange={(e) => patchLocal({ depth: Number(e.target.value) })}
            />
          </label>
          <Toggle label={GRAPH_ZH.local.interlinks} tooltip={GRAPH_ZH.local.interlinksTooltip} checked={local.interlinks} onChange={(v) => patchLocal({ interlinks: v })} />
          <Toggle label={GRAPH_ZH.local.forelinks} tooltip={GRAPH_ZH.local.forelinksTooltip} checked={local.forelinks} onChange={(v) => patchLocal({ forelinks: v })} />
          <Toggle label={GRAPH_ZH.local.backlinks} tooltip={GRAPH_ZH.local.backlinksTooltip} checked={local.backlinks} onChange={(v) => patchLocal({ backlinks: v })} />
        </Section>
      ) : null}

      <Section title={GRAPH_ZH.filters.section}>
        <label className="graph-search">
          <input
            type="search"
            value={filters.search}
            placeholder={GRAPH_ZH.filters.search}
            aria-label={GRAPH_ZH.filters.search}
            onChange={(e) => patchFilters({ search: e.target.value })}
          />
        </label>
        {queryError ? (
          <p className="graph-query-error" role="status">
            查询语法错误：{queryError}（已按不过滤显示）
          </p>
        ) : null}
        <Toggle label={GRAPH_ZH.filters.tags} tooltip={GRAPH_ZH.filters.tagsTooltip} checked={filters.tags} onChange={(v) => patchFilters({ tags: v })} />
        <Toggle label={GRAPH_ZH.filters.attachments} tooltip={GRAPH_ZH.filters.attachmentsTooltip} checked={filters.attachments} onChange={(v) => patchFilters({ attachments: v })} />
        <Toggle label={GRAPH_ZH.filters.existingFilesOnly} tooltip={GRAPH_ZH.filters.existingFilesOnlyTooltip} checked={filters.existingFilesOnly} onChange={(v) => patchFilters({ existingFilesOnly: v })} />
        <Toggle label={GRAPH_ZH.filters.orphans} tooltip={GRAPH_ZH.filters.orphansTooltip} checked={filters.orphans} onChange={(v) => patchFilters({ orphans: v })} />
        <details className="graph-query-help">
          <summary className="meta">支持的检索式</summary>
          <ul>
            {GRAPH_QUERY_HELP.map((entry) => (
              <li key={entry.syntax}>
                <code>{entry.syntax}</code>
                <span className="meta">{entry.description}</span>
              </li>
            ))}
          </ul>
        </details>
      </Section>
    </aside>
  );
}
