/**
 * ComprehensionWidgets — 面向“真正帮助理解”的高体感暖纸原语渲染器：
 * 1. DiagramWidget（可点击分层 / 流程 / 闭环图 + 联动详情面板）
 * 2. CalculatorWidget（预算滑块 + 预设档位 + 配件勾选 + 实时余量条）
 * 3. CompareWidget（带 5 格墨色强度条与高亮的对比矩阵）
 * 4. StepsWidget（可点击编号步骤轨 + 命令复制 + 避坑条 + 卡在这步）
 * 5. BarsWidget（暖纸横向数值对比柱状图）
 *
 * 零 innerHTML / eval / 任意外部 SVG；全部几何连接线由受控 React JSX 输出。
 */
import type { UiNode } from '@walker/shared/assistant';
import { AlertTriangle, ArrowUpRight, Check, Copy, ExternalLink } from 'lucide-react';
import { Fragment, useMemo, useState } from 'react';
import { dualEntry } from '../../../shared/dual-entry';
import { trackJourneyAct } from '../../../shared/journey-probe';
import { WEB_ROUTES } from '../../../shared/routes';
import { BrowseLink, postHref } from '../../paper/EntryList';

const ASK_BROWSE_RETURN = { href: WEB_ROUTES.ask, label: dualEntry.ask.label } as const;

type CopyApi = {
  isCopied: (id: string) => boolean;
  copy: (text: string, id: string) => Promise<boolean> | void;
};

type WidgetCommonProps = {
  pathKey: string;
  renderText: (raw: string) => string;
  onAsk?: (prompt: string) => void;
  disabled: boolean;
  copyApi: CopyApi;
};

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function formatNumber(value: number): string {
  return Math.round(value).toLocaleString('zh-CN');
}

function ArticleChip({ slug, title }: { slug: string; title?: string }) {
  const href = postHref(slug);
  return (
    <span onClick={() => trackJourneyAct('citation_click', { surface: 'tools', target: href })}>
      <BrowseLink to={href} fromBrowse={ASK_BROWSE_RETURN} className="iui-inline-ref">
        <ArrowUpRight size={13} aria-hidden />
        <span>{title || slug}</span>
      </BrowseLink>
    </span>
  );
}

export function DiagramWidget({
  node,
  renderText,
  onAsk,
  disabled,
}: WidgetCommonProps & { node: Extract<UiNode, { type: 'diagram' }> }) {
  const [selectedId, setSelectedId] = useState<string>(node.nodes[0]?.id ?? '');
  const activeNode = node.nodes.find((item) => item.id === selectedId) ?? node.nodes[0]!;

  const edgeLabelAfter = (fromId: string, toId?: string): string | undefined => {
    if (!node.edges || !toId) return undefined;
    return node.edges.find((e) => e.from === fromId && e.to === toId)?.label;
  };

  return (
    <div className="iui-diagram" data-diagram-layout={node.layout}>
      {node.title ? <div className="iui-widget-title">{renderText(node.title)}</div> : null}

      {node.layout === 'layers' ? (
        <div className="iui-diagram-layers" role="group" aria-label={node.title || '分层结构图'}>
          {node.nodes.map((item, idx) => {
            const active = item.id === activeNode.id;
            const next = node.nodes[idx + 1];
            const connLabel = edgeLabelAfter(item.id, next?.id);
            return (
              <Fragment key={item.id}>
                <button
                  type="button"
                  aria-pressed={active}
                  className={`iui-diagram-band${active ? ' is-active' : ''}`}
                  onClick={() => setSelectedId(item.id)}
                >
                  <span className="iui-diagram-index">{String(idx + 1).padStart(2, '0')}</span>
                  <span className="iui-diagram-band-body">
                    <span className="iui-diagram-node-title">
                      <span>{renderText(item.label)}</span>
                      {item.badge ? <span className="iui-diagram-badge">{renderText(item.badge)}</span> : null}
                    </span>
                    {item.sublabel ? (
                      <span className="iui-diagram-sub">{renderText(item.sublabel)}</span>
                    ) : null}
                  </span>
                </button>
                {next ? (
                  <div className="iui-diagram-vconn" aria-hidden>
                    <svg width="20" height="18" viewBox="0 0 20 18" fill="none">
                      <line x1="10" y1="0" x2="10" y2="14" stroke="currentColor" strokeWidth="1.25" />
                      <polyline points="6,10 10,14.5 14,10" stroke="currentColor" strokeWidth="1.25" fill="none" />
                    </svg>
                    {connLabel ? <span className="iui-diagram-edge-label">{renderText(connLabel)}</span> : null}
                  </div>
                ) : null}
              </Fragment>
            );
          })}
        </div>
      ) : (
        <div className={`iui-diagram-chain is-${node.layout}`} role="group" aria-label={node.title || '流程关系图'}>
          {node.nodes.map((item, idx) => {
            const active = item.id === activeNode.id;
            const next = node.nodes[idx + 1];
            const connLabel = edgeLabelAfter(item.id, next?.id);
            return (
              <Fragment key={item.id}>
                <button
                  type="button"
                  aria-pressed={active}
                  className={`iui-diagram-node${active ? ' is-active' : ''}`}
                  onClick={() => setSelectedId(item.id)}
                >
                  <span className="iui-diagram-index">{String(idx + 1).padStart(2, '0')}</span>
                  <span className="iui-diagram-node-label">{renderText(item.label)}</span>
                  {item.sublabel ? (
                    <span className="iui-diagram-sub">{renderText(item.sublabel)}</span>
                  ) : null}
                  {item.badge ? <span className="iui-diagram-badge">{renderText(item.badge)}</span> : null}
                </button>
                {next ? (
                  <span className="iui-diagram-hconn" aria-hidden>
                    <svg width="24" height="16" viewBox="0 0 24 16" fill="none">
                      <line x1="0" y1="8" x2="20" y2="8" stroke="currentColor" strokeWidth="1.25" />
                      <polyline points="16,4 20.5,8 16,12" stroke="currentColor" strokeWidth="1.25" fill="none" />
                    </svg>
                    {connLabel ? <span className="iui-diagram-edge-label">{renderText(connLabel)}</span> : null}
                  </span>
                ) : null}
              </Fragment>
            );
          })}
          {node.layout === 'cycle' ? (
            <div className="iui-diagram-loop-note" aria-hidden>
              <svg width="16" height="14" viewBox="0 0 16 14" fill="none">
                <path d="M14 5C14 2.5 11.5 1 8 1C4.5 1 2 3 2 6C2 9 4.5 12 8 12C10.5 12 12.6 10.7 13.5 8.8" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
                <polyline points="11,8.5 13.8,8.5 14,11.2" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" fill="none" />
              </svg>
              <span>闭环反馈，持续回到第一步迭代</span>
            </div>
          ) : null}
        </div>
      )}

      <div className="iui-diagram-inspector" aria-live="polite">
        <div className="iui-diagram-inspector-head">
          <strong className="iui-diagram-inspector-title">{renderText(activeNode.label)}</strong>
          {activeNode.badge ? <span className="iui-diagram-badge">{renderText(activeNode.badge)}</span> : null}
        </div>
        <p className="iui-diagram-inspector-detail">{renderText(activeNode.detail)}</p>
        <div className="iui-diagram-inspector-actions">
          {activeNode.slug ? <ArticleChip slug={activeNode.slug} title={activeNode.title} /> : null}
          {activeNode.url && isSafeHttpUrl(activeNode.url) ? (
            <a
              href={activeNode.url}
              target="_blank"
              rel="noopener noreferrer"
              className="iui-inline-ref"
            >
              <ExternalLink size={12} aria-hidden />
              <span>打开链接</span>
            </a>
          ) : null}
          {onAsk ? (
            <button
              type="button"
              className="quiet-btn iui-diagram-ask-btn"
              disabled={disabled}
              onClick={() => {
                const prompt = activeNode.askPrompt
                  ? renderText(activeNode.askPrompt)
                  : `展开讲讲「${renderText(activeNode.label)}」怎么用`;
                trackJourneyAct('ask_starter_pick', { surface: 'tools', label: prompt });
                onAsk(prompt);
              }}
            >
              展开追问
            </button>
          ) : null}
        </div>
      </div>

      {node.caption ? <p className="iui-widget-caption">{renderText(node.caption)}</p> : null}
    </div>
  );
}

export function CalculatorWidget({
  node,
  renderText,
}: WidgetCommonProps & { node: Extract<UiNode, { type: 'calculator' }> }) {
  const unit = node.unit ?? '¥';
  const [budget, setBudget] = useState<number>(node.budget.defaultValue);
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    node.items.filter((item) => item.defaultSelected).map((item) => item.id),
  );

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const total = useMemo(
    () => node.items.reduce((sum, item) => sum + (selectedSet.has(item.id) ? item.price : 0), 0),
    [node.items, selectedSet],
  );
  const delta = budget - total;
  const over = delta < 0;
  const fillPct = budget > 0 ? Math.min(100, (total / budget) * 100) : total > 0 ? 100 : 0;

  const toggleItem = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  return (
    <div className="iui-calc">
      {node.title ? <div className="iui-widget-title">{renderText(node.title)}</div> : null}

      {node.presets && node.presets.length > 0 ? (
        <div className="iui-calc-presets" role="group" aria-label="快捷档位">
          {node.presets.map((preset) => {
            const active =
              preset.budget === budget &&
              preset.selected.length === selectedIds.length &&
              preset.selected.every((id) => selectedSet.has(id));
            return (
              <button
                key={preset.label}
                type="button"
                aria-pressed={active}
                className={`iui-calc-preset${active ? ' is-active' : ''}`}
                onClick={() => {
                  setBudget(preset.budget);
                  setSelectedIds(preset.selected);
                }}
              >
                {renderText(preset.label)}
              </button>
            );
          })}
        </div>
      ) : null}

      <div className="iui-calc-summary">
        <div className="iui-calc-metrics">
          <div className="iui-calc-metric">
            <span className="iui-calc-metric-label">已选合计</span>
            <strong className={`iui-calc-total${over ? ' is-over' : ''}`}>
              {unit}{formatNumber(total)}
            </strong>
          </div>
          <div className={`iui-calc-delta${over ? ' is-over' : ' is-ok'}`}>
            {over
              ? `超出 ${unit}${formatNumber(Math.abs(delta))}`
              : `余量 ${unit}${formatNumber(delta)}`}
          </div>
        </div>

        <div className="iui-calc-bar-track" aria-hidden>
          <div
            className={`iui-calc-bar-fill${over ? ' is-over' : ' is-ok'}`}
            style={{ width: `${fillPct}%` }}
          />
        </div>

        <label className="iui-calc-slider-row">
          <span className="iui-calc-slider-label">{renderText(node.budget.label)}</span>
          <input
            type="range"
            className="iui-calc-range"
            min={node.budget.min}
            max={node.budget.max}
            step={node.budget.step ?? 50}
            value={budget}
            aria-label={renderText(node.budget.label)}
            onChange={(e) => setBudget(Number(e.target.value))}
          />
          <span className="iui-calc-slider-val">{unit}{formatNumber(budget)}</span>
        </label>
      </div>

      <ul className="iui-calc-items">
        {node.items.map((item) => {
          const checked = selectedSet.has(item.id);
          return (
            <li key={item.id} className={`iui-calc-item${checked ? ' is-selected' : ''}`}>
              <label className="iui-calc-item-label">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleItem(item.id)}
                />
                <span className="iui-calc-item-text">
                  <span className="iui-calc-item-title">
                    {renderText(item.label)}
                    {item.category ? (
                      <span className="iui-diagram-badge">{renderText(item.category)}</span>
                    ) : null}
                  </span>
                  {item.note ? <span className="iui-calc-item-note">{renderText(item.note)}</span> : null}
                </span>
              </label>
              <div className="iui-calc-item-right">
                <span className="iui-calc-price">{unit}{formatNumber(item.price)}</span>
                {item.slug ? <ArticleChip slug={item.slug} title={item.title} /> : null}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function CompareWidget({
  node,
  renderText,
}: WidgetCommonProps & { node: Extract<UiNode, { type: 'compare' }> }) {
  return (
    <div className="iui-compare">
      {node.title ? <div className="iui-widget-title">{renderText(node.title)}</div> : null}
      <div className="iui-table-wrap">
        <table className="iui-compare-table">
          {node.caption ? <caption>{renderText(node.caption)}</caption> : null}
          <thead>
            <tr>
              <th scope="col" className="iui-compare-dim-col">维度</th>
              {node.options.map((opt) => (
                <th key={opt.id} scope="col" className="iui-compare-opt-col">
                  <div className="iui-compare-opt-head">
                    <span className="iui-compare-opt-name">
                      {renderText(opt.name)}
                      {opt.badge ? <span className="iui-diagram-badge">{renderText(opt.badge)}</span> : null}
                    </span>
                    {opt.tagline ? <span className="iui-compare-opt-tag">{renderText(opt.tagline)}</span> : null}
                    {opt.slug ? <ArticleChip slug={opt.slug} title={opt.title} /> : null}
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {node.criteria.map((crit, cIdx) => (
              <tr key={cIdx}>
                <th scope="row" className="iui-compare-dim-cell">{renderText(crit.label)}</th>
                {crit.values.map((val, vIdx) => (
                  <td
                    key={vIdx}
                    className={`iui-compare-cell${val.highlight ? ' is-highlight' : ''}`}
                  >
                    <span className="iui-compare-val-text">{renderText(val.text)}</span>
                    {val.score !== undefined ? (
                      <span
                        className="iui-compare-score"
                        aria-label={`评分 ${val.score} / 5`}
                      >
                        {[1, 2, 3, 4, 5].map((dot) => (
                          <span
                            key={dot}
                            className={`iui-score-seg${dot <= val.score! ? ' is-filled' : ''}`}
                          />
                        ))}
                      </span>
                    ) : null}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function StepsWidget({
  node,
  pathKey,
  renderText,
  onAsk,
  disabled,
  copyApi,
}: WidgetCommonProps & { node: Extract<UiNode, { type: 'steps' }> }) {
  const [activeIdx, setActiveIdx] = useState(0);
  const [doneIds, setDoneIds] = useState<string[]>([]);

  const doneSet = useMemo(() => new Set(doneIds), [doneIds]);
  const current = node.steps[activeIdx] ?? node.steps[0]!;
  const isDone = doneSet.has(current.id);
  const cmdKey = `${pathKey}:step:${current.id}`;
  const copied = copyApi.isCopied(cmdKey);

  const markAndAdvance = () => {
    setDoneIds((prev) => (prev.includes(current.id) ? prev : [...prev, current.id]));
    if (activeIdx < node.steps.length - 1) {
      setActiveIdx((prev) => prev + 1);
    }
  };

  return (
    <div className="iui-steps">
      <div className="iui-steps-head">
        {node.title ? <div className="iui-widget-title">{renderText(node.title)}</div> : <span />}
        <span className="iui-steps-progress">
          已完成 {doneIds.length}/{node.steps.length}
        </span>
      </div>

      <div className="iui-steps-rail" role="tablist" aria-label={node.title || '操作步骤'}>
        {node.steps.map((step, idx) => {
          const active = idx === activeIdx;
          const completed = doneSet.has(step.id);
          return (
            <button
              key={step.id}
              type="button"
              role="tab"
              aria-selected={active}
              className={`iui-step-tab${active ? ' is-active' : ''}${completed ? ' is-done' : ''}`}
              onClick={() => setActiveIdx(idx)}
            >
              <span className="iui-step-num">
                {completed ? <Check size={12} aria-hidden /> : String(idx + 1).padStart(2, '0')}
              </span>
              <span className="iui-step-tab-title">{renderText(step.title)}</span>
            </button>
          );
        })}
      </div>

      <div role="tabpanel" className="iui-step-stage">
        <div className="iui-step-stage-head">
          <span className="iui-step-badge">第 {activeIdx + 1} 步</span>
          <h4 className="iui-step-stage-title">{renderText(current.title)}</h4>
        </div>
        <p className="iui-step-summary">{renderText(current.summary)}</p>
        {current.detail ? <p className="iui-step-detail">{renderText(current.detail)}</p> : null}

        {current.command ? (
          <div className="iui-copy-box">
            <div className="iui-copy-head">
              <span className="iui-copy-label">命令 / 模板</span>
              <button
                type="button"
                className="quiet-btn iui-copy-btn"
                onClick={() => void copyApi.copy(renderText(current.command!), cmdKey)}
              >
                {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
                <span>{copied ? '已复制' : '复制'}</span>
              </button>
            </div>
            <pre className="iui-copy-pre"><code>{renderText(current.command)}</code></pre>
          </div>
        ) : null}

        {current.pitfall ? (
          <div className="iui-step-pitfall">
            <AlertTriangle size={14} aria-hidden />
            <span>避坑：{renderText(current.pitfall)}</span>
          </div>
        ) : null}

        <div className="iui-step-actions">
          <button
            type="button"
            className="iui-btn iui-btn-primary"
            onClick={markAndAdvance}
          >
            <Check size={13} aria-hidden />
            <span>
              {activeIdx < node.steps.length - 1
                ? '完成并看下一步'
                : isDone
                  ? '全部完成'
                  : '标记完成'}
            </span>
          </button>
          {current.slug ? <ArticleChip slug={current.slug} title={current.titleRef} /> : null}
          {onAsk ? (
            <button
              type="button"
              className="quiet-btn iui-help-btn"
              disabled={disabled}
              onClick={() => {
                const prompt = current.helpPrompt
                  ? renderText(current.helpPrompt)
                  : `我在第 ${activeIdx + 1} 步「${renderText(current.title)}」卡住了`;
                trackJourneyAct('ask_starter_pick', { surface: 'tools', label: prompt });
                onAsk(prompt);
              }}
            >
              卡在这步
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function BarsWidget({
  node,
  renderText,
}: WidgetCommonProps & { node: Extract<UiNode, { type: 'bars' }> }) {
  const maxVal = useMemo(
    () => Math.max(...node.items.map((item) => item.value), 0),
    [node.items],
  );
  const unit = node.unit ?? '';

  return (
    <div className="iui-bars">
      {node.title ? <div className="iui-widget-title">{renderText(node.title)}</div> : null}
      {node.subtitle ? <p className="iui-widget-caption">{renderText(node.subtitle)}</p> : null}
      <div className="iui-bars-list">
        {node.items.map((item, idx) => {
          const pct = maxVal > 0 ? Math.max(4, (item.value / maxVal) * 100) : 0;
          const display = item.displayValue
            ? renderText(item.displayValue)
            : `${formatNumber(item.value)}${unit}`;
          return (
            <div key={`${item.label}-${idx}`} className="iui-bar-row">
              <div className="iui-bar-meta">
                <span className="iui-bar-label">{renderText(item.label)}</span>
                <span className="iui-bar-val">{display}</span>
              </div>
              <div className="iui-bar-track" aria-hidden>
                <div
                  className={`iui-bar-fill iui-bar-${item.tone ?? 'default'}`}
                  style={{ width: `${pct}%` }}
                />
              </div>
              {item.note ? <span className="iui-bar-note">{renderText(item.note)}</span> : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
