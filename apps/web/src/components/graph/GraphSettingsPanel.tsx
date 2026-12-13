import type { ReactNode } from 'react';
import { RotateCcw } from 'lucide-react';
import { useI18n } from '../../i18n/context';
import { LOCAL_DEPTH_RANGE } from './obsidian/constants';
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
  const { t } = useI18n();
  const labels = t.graph.panel;
  const { filters, local } = settings;
  const patchFilters = (partial: Partial<GraphSettings['filters']>) => onChange({ ...settings, filters: { ...filters, ...partial } });
  const patchLocal = (partial: Partial<GraphSettings['local']>) => onChange({ ...settings, local: { ...local, ...partial } });

  return (
    <aside className="graph-settings" aria-label={labels.title}>
      <header className="graph-settings-head">
        <h2>{labels.title}</h2>
        <button type="button" className="graph-restore" onClick={onRestore} title={labels.restore}>
          <RotateCcw size={13} aria-hidden />
          {labels.restore}
        </button>
      </header>
      <p className="meta">{labels.counts(nodeCount, edgeCount)}</p>

      {showLocal ? (
        <Section title={labels.localSection}>
          <label className="graph-slider" title={labels.local.depthTooltip}>
            <span className="graph-slider-head">
              <span>{labels.local.depth}</span>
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
          <Toggle label={labels.local.interlinks} tooltip={labels.local.interlinksTooltip} checked={local.interlinks} onChange={(v) => patchLocal({ interlinks: v })} />
          <Toggle label={labels.local.forelinks} tooltip={labels.local.forelinksTooltip} checked={local.forelinks} onChange={(v) => patchLocal({ forelinks: v })} />
          <Toggle label={labels.local.backlinks} tooltip={labels.local.backlinksTooltip} checked={local.backlinks} onChange={(v) => patchLocal({ backlinks: v })} />
        </Section>
      ) : null}

      <Section title={labels.filters.section}>
        <label className="graph-search">
          <input
            type="search"
            value={filters.search}
            placeholder={labels.filters.search}
            aria-label={labels.filters.search}
            onChange={(e) => patchFilters({ search: e.target.value })}
          />
        </label>
        {queryError ? (
          <p className="graph-query-error" role="status">
            {labels.queryError(queryError)}
          </p>
        ) : null}
        <Toggle label={labels.filters.tags} tooltip={labels.filters.tagsTooltip} checked={filters.tags} onChange={(v) => patchFilters({ tags: v })} />
        <Toggle label={labels.filters.attachments} tooltip={labels.filters.attachmentsTooltip} checked={filters.attachments} onChange={(v) => patchFilters({ attachments: v })} />
        <Toggle label={labels.filters.existingFilesOnly} tooltip={labels.filters.existingFilesOnlyTooltip} checked={filters.existingFilesOnly} onChange={(v) => patchFilters({ existingFilesOnly: v })} />
        <Toggle label={labels.filters.orphans} tooltip={labels.filters.orphansTooltip} checked={filters.orphans} onChange={(v) => patchFilters({ orphans: v })} />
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
