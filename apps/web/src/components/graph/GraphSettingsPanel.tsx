/**
 * 关系图谱设置面板 —— 四组小节名与每一项文案**逐字取自 Obsidian 官方中文词条**
 * （`obsidian.asar` → `i18n/zh.txt`，行号见 obsidian/labels.ts）。
 *
 * 小节顺序照官方布局：筛选 → 颜色组 → 外观 → 力度（局部图模式多一组「局部关系图」）。
 */
import { RotateCcw } from 'lucide-react';
import {
  DISPLAY_RANGES,
  FORCE_RANGES,
  LOCAL_DEPTH_RANGE,
  repelEngineToUi,
  repelUiToEngine,
} from './obsidian/constants';
import {
  GRAPH_ZH_ANIMATE,
  GRAPH_ZH_DISPLAY,
  GRAPH_ZH_FILTERS,
  GRAPH_ZH_FORCES,
  GRAPH_ZH_LOCAL,
  GRAPH_ZH_RESTORE,
  GRAPH_ZH_TITLE,
} from './obsidian/labels';
import { GraphGroupsSection } from './GraphGroupsSection';
import {
  GraphSettingsSection,
  GraphSlider,
  GraphToggle,
} from './GraphSettingsControls';
import type {
  GraphForceSettings,
  GraphQueryHelp,
  GraphSettings,
} from './graph-settings';

type Props = {
  settings: GraphSettings;
  onChange: (next: GraphSettings) => void;
  onRestore: () => void;
  queryError: string | null;
  nodeCount: number;
  edgeCount: number;
  /** 本次可用检索式（各领域能用的操作符不同，只列真的能用的） */
  queryHelp: GraphQueryHelp;
  /** 局部关系图模式：多出「局部关系图」一组（深度 / 方向 / 其他节点间的链接） */
  showLocal?: boolean;
  /** 官方「播放关系图谱生长动画」 */
  onAnimate?: () => void;
  animating?: boolean;
};

export function GraphSettingsPanel({
  settings,
  onChange,
  onRestore,
  queryError,
  nodeCount,
  edgeCount,
  queryHelp,
  showLocal = false,
  onAnimate,
  animating = false,
}: Props) {
  const { filters, groups, display, forces, local } = settings;

  const patch = (partial: Partial<GraphSettings>) => onChange({ ...settings, ...partial });
  const patchForces = (partial: Partial<GraphForceSettings>) =>
    onChange({ ...settings, forces: { ...forces, ...partial } });
  const patchLocal = (partial: Partial<GraphSettings['local']>) =>
    onChange({ ...settings, local: { ...local, ...partial } });
  const repelUi = repelEngineToUi(forces.repelStrength);

  return (
    <aside className="graph-settings" aria-label={GRAPH_ZH_TITLE}>
      <header className="graph-settings-head">
        <h2>{GRAPH_ZH_TITLE}</h2>
        <button
          type="button"
          className="graph-restore"
          onClick={onRestore}
          title={GRAPH_ZH_RESTORE}
        >
          <RotateCcw size={13} aria-hidden />
          {GRAPH_ZH_RESTORE}
        </button>
      </header>
      <p className="meta">
        {nodeCount} 个节点 · {edgeCount} 条边
      </p>

      {showLocal ? (
        <GraphSettingsSection title="局部关系图">
          <GraphSlider
            label={GRAPH_ZH_LOCAL.depth}
            tooltip={GRAPH_ZH_LOCAL.depthTooltip}
            value={local.depth}
            {...LOCAL_DEPTH_RANGE}
            onChange={(value) => patchLocal({ depth: value })}
          />
          <GraphToggle
            label={GRAPH_ZH_LOCAL.interlinks}
            tooltip={GRAPH_ZH_LOCAL.interlinksTooltip}
            checked={local.interlinks}
            onChange={(value) => patchLocal({ interlinks: value })}
          />
          <GraphToggle
            label={GRAPH_ZH_LOCAL.forelinks}
            tooltip={GRAPH_ZH_LOCAL.forelinksTooltip}
            checked={local.forelinks}
            onChange={(value) => patchLocal({ forelinks: value })}
          />
          <GraphToggle
            label={GRAPH_ZH_LOCAL.backlinks}
            tooltip={GRAPH_ZH_LOCAL.backlinksTooltip}
            checked={local.backlinks}
            onChange={(value) => patchLocal({ backlinks: value })}
          />
        </GraphSettingsSection>
      ) : null}

      <GraphSettingsSection title={GRAPH_ZH_FILTERS.section}>
        <label className="graph-search">
          <input
            type="search"
            value={filters.search}
            placeholder={GRAPH_ZH_FILTERS.search}
            aria-label={GRAPH_ZH_FILTERS.search}
            onChange={(event) =>
              patch({ filters: { ...filters, search: event.target.value } })
            }
          />
        </label>
        {queryError ? (
          <p className="graph-query-error" role="status">
            查询语法错误：{queryError}（已按不过滤显示）
          </p>
        ) : null}
        <GraphToggle
          label={GRAPH_ZH_FILTERS.tags}
          tooltip={GRAPH_ZH_FILTERS.tagsTooltip}
          checked={filters.tags}
          onChange={(value) => patch({ filters: { ...filters, tags: value } })}
        />
        <GraphToggle
          label={GRAPH_ZH_FILTERS.attachments}
          tooltip={GRAPH_ZH_FILTERS.attachmentsTooltip}
          checked={filters.attachments}
          onChange={(value) => patch({ filters: { ...filters, attachments: value } })}
        />
        <GraphToggle
          label={GRAPH_ZH_FILTERS.existingFilesOnly}
          tooltip={GRAPH_ZH_FILTERS.existingFilesOnlyTooltip}
          checked={filters.existingFilesOnly}
          onChange={(value) =>
            patch({ filters: { ...filters, existingFilesOnly: value } })
          }
        />
        <GraphToggle
          label={GRAPH_ZH_FILTERS.orphans}
          tooltip={GRAPH_ZH_FILTERS.orphansTooltip}
          checked={filters.orphans}
          onChange={(value) => patch({ filters: { ...filters, orphans: value } })}
        />
        <details className="graph-query-help">
          <summary className="meta">支持的检索式</summary>
          <ul>
            {queryHelp.map((entry) => (
              <li key={entry.syntax}>
                <code>{entry.syntax}</code>
                <span className="meta">{entry.description}</span>
              </li>
            ))}
          </ul>
        </details>
      </GraphSettingsSection>

      <GraphGroupsSection
        groups={groups}
        onChange={(nextGroups) => patch({ groups: nextGroups })}
      />

      <GraphSettingsSection title={GRAPH_ZH_DISPLAY.section}>
        <GraphToggle
          label={GRAPH_ZH_DISPLAY.arrows}
          tooltip={GRAPH_ZH_DISPLAY.arrowsTooltip}
          checked={display.showArrow}
          onChange={(value) => patch({ display: { ...display, showArrow: value } })}
        />
        <GraphSlider
          label={GRAPH_ZH_DISPLAY.textFade}
          value={display.textFadeMultiplier}
          {...DISPLAY_RANGES.textFadeMultiplier}
          onChange={(value) =>
            patch({ display: { ...display, textFadeMultiplier: value } })
          }
        />
        <GraphSlider
          label={GRAPH_ZH_DISPLAY.nodeSize}
          value={display.nodeSizeMultiplier}
          {...DISPLAY_RANGES.nodeSizeMultiplier}
          onChange={(value) =>
            patch({ display: { ...display, nodeSizeMultiplier: value } })
          }
        />
        <GraphSlider
          label={GRAPH_ZH_DISPLAY.linkThickness}
          value={display.lineSizeMultiplier}
          {...DISPLAY_RANGES.lineSizeMultiplier}
          onChange={(value) =>
            patch({ display: { ...display, lineSizeMultiplier: value } })
          }
        />
        {onAnimate ? (
          <button
            type="button"
            className="graph-animate"
            onClick={onAnimate}
            aria-pressed={animating}
            title={GRAPH_ZH_ANIMATE.play}
          >
            {animating ? '停止动画' : GRAPH_ZH_ANIMATE.button}
          </button>
        ) : null}
      </GraphSettingsSection>

      <GraphSettingsSection title={GRAPH_ZH_FORCES.section}>
        <GraphSlider
          label={GRAPH_ZH_FORCES.centerForce}
          value={forces.centerStrength}
          {...FORCE_RANGES.centerStrength}
          onChange={(value) => patchForces({ centerStrength: value })}
        />
        <GraphSlider
          label={GRAPH_ZH_FORCES.repelForce}
          value={repelUi}
          {...FORCE_RANGES.repelStrength}
          display={repelUi.toFixed(2)}
          onChange={(value) => patchForces({ repelStrength: repelUiToEngine(value) })}
        />
        <GraphSlider
          label={GRAPH_ZH_FORCES.linkForce}
          value={forces.linkStrength}
          {...FORCE_RANGES.linkStrength}
          onChange={(value) => patchForces({ linkStrength: value })}
        />
        <GraphSlider
          label={GRAPH_ZH_FORCES.linkDistance}
          value={forces.linkDistance}
          {...FORCE_RANGES.linkDistance}
          onChange={(value) => patchForces({ linkDistance: value })}
        />
      </GraphSettingsSection>
    </aside>
  );
}
