/**
 * 图谱颜色组设置区（取色 + 检索式 + 拖拽排序）。
 */
import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import { GraphSettingsSection } from './GraphSettingsControls';
import { nextGroupColor, type GraphGroup } from './graph-settings';
import { GRAPH_ZH_GROUPS } from './obsidian/labels';

export function GraphGroupsSection({
  groups,
  onChange,
}: {
  groups: readonly GraphGroup[];
  onChange: (next: GraphGroup[]) => void;
}) {
  const [dragIndex, setDragIndex] = useState<number | null>(null);

  const updateGroup = (id: string, partial: Partial<GraphGroup>) =>
    onChange(groups.map((group) => (group.id === id ? { ...group, ...partial } : group)));

  const moveGroup = (from: number, to: number) => {
    if (to < 0 || to >= groups.length || from === to) return;
    const next = groups.slice();
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved!);
    onChange(next);
  };

  return (
    <GraphSettingsSection title={GRAPH_ZH_GROUPS.section}>
      <p className="meta">{GRAPH_ZH_GROUPS.hint.replace('\n', ' · ')}</p>
      {groups.length === 0 ? <p className="meta">还没有颜色组。</p> : null}
      <ul className="graph-groups">
        {groups.map((group, index) => (
          <li
            key={group.id}
            draggable
            onDragStart={() => setDragIndex(index)}
            onDragOver={(event) => event.preventDefault()}
            onDrop={() => {
              if (dragIndex !== null) moveGroup(dragIndex, index);
              setDragIndex(null);
            }}
          >
            <input
              type="color"
              value={group.color}
              aria-label={GRAPH_ZH_GROUPS.hint.split('\n')[0]}
              title={GRAPH_ZH_GROUPS.hint.replace('\n', '；')}
              onChange={(event) => updateGroup(group.id, { color: event.target.value })}
            />
            <input
              type="text"
              value={group.query}
              placeholder={GRAPH_ZH_GROUPS.searchPlaceholder}
              aria-label={GRAPH_ZH_GROUPS.searchPlaceholder}
              onChange={(event) => updateGroup(group.id, { query: event.target.value })}
            />
            <button
              type="button"
              title={GRAPH_ZH_GROUPS.delete}
              aria-label={GRAPH_ZH_GROUPS.delete}
              onClick={() => onChange(groups.filter((entry) => entry.id !== group.id))}
            >
              <X size={13} aria-hidden />
            </button>
          </li>
        ))}
      </ul>
      <button
        type="button"
        className="graph-add-group"
        onClick={() =>
          onChange([
            ...groups,
            {
              id: `g${Date.now().toString(36)}${groups.length}`,
              query: '',
              color: nextGroupColor(groups),
            },
          ])
        }
      >
        <Plus size={13} aria-hidden />
        {GRAPH_ZH_GROUPS.create}
      </button>
    </GraphSettingsSection>
  );
}
