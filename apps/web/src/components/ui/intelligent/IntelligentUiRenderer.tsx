/**
 * IntelligentUiRenderer — 暖纸设计系统声明式 UI 运行时（17 个原语）。
 *
 * 特点：
 * - 零 innerHTML / eval / 任意 HTML 或 SVG
 * - 局部交互状态（choice / toggle / tabs / checklist / section）保存在组件内部，
 *   配合稳定 key(`${turnId}:${block.id}`)，在 SSE 流式 → done 落定期间完全不丢状态
 * - 所有外部链接二次校验 https:/http:；所有站内引用走 BrowseLink + citation_click 埋点
 */
import {
  evaluateUiCondition,
  interpolateUiText,
  type IntelligentUiBlock,
  type IntelligentUiBlockV1,
  type UiAction,
  type UiNode,
  type UiPrimitiveValue,
  type UiState,
} from '@walker/shared/assistant';
import { ArrowUpRight, Check, ChevronDown, Copy, ExternalLink } from 'lucide-react';
import { Component, useCallback, useMemo, useState, type ReactNode } from 'react';
import { useCopyFeedback } from '../../../hooks/useCopyFeedback';
import { dualEntry } from '../../../shared/dual-entry';
import { trackJourneyAct } from '../../../shared/journey-probe';
import { WEB_ROUTES } from '../../../shared/routes';
import { BrowseLink, postHref } from '../../paper/EntryList';
import {
  BarsWidget,
  CalculatorWidget,
  CompareWidget,
  DiagramWidget,
  StepsWidget,
} from './ComprehensionWidgets';
import { IntelligentJsxRuntime } from './IntelligentJsxRuntime';

export interface IntelligentUiRendererProps {
  block: IntelligentUiBlock;
  onAsk?: (prompt: string) => void;
  disabled?: boolean;
}

const ASK_BROWSE_RETURN = { href: WEB_ROUTES.ask, label: dualEntry.ask.label } as const;
const COPY_RESET_MS = 2000;

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

class UiErrorBoundary extends Component<
  { fallbackTitle?: string; children: ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="iui-card iui-card-sheet">
          <p className="iui-text iui-text-muted">
            {this.props.fallbackTitle ? `${this.props.fallbackTitle}（组件未能渲染，请参考上方文字）` : '交互卡片未能渲染，请参考上方文字。'}
          </p>
        </div>
      );
    }
    return this.props.children;
  }
}

function collectInitialState(block: IntelligentUiBlockV1): UiState {
  const next: UiState = { ...(block.initialState ?? {}) };
  const walk = (node: UiNode) => {
    if (node.type === 'toggle' && next[node.stateKey] === undefined) {
      next[node.stateKey] = Boolean(node.defaultValue);
    } else if (node.type === 'choice' && next[node.stateKey] === undefined) {
      next[node.stateKey] = node.allowMultiple ? [] : (node.options[0]?.value ?? '');
    } else if (node.type === 'tabs' && node.stateKey && next[node.stateKey] === undefined) {
      next[node.stateKey] = node.defaultTab ?? node.tabs[0]?.id ?? '';
    } else if (node.type === 'checklist' && node.stateKey && next[node.stateKey] === undefined) {
      next[node.stateKey] = [];
    }
    if (node.type === 'stack' || node.type === 'grid' || node.type === 'card' || node.type === 'section') {
      for (const child of node.children) walk(child);
    } else if (node.type === 'tabs') {
      for (const tab of node.tabs) {
        for (const child of tab.children) walk(child);
      }
    }
  };
  walk(block.root);
  return next;
}

function UiNodeView({
  node,
  pathKey,
  state,
  onSetState,
  onToggleMulti,
  onAsk,
  disabled,
  copyApi,
}: {
  node: UiNode;
  pathKey: string;
  state: UiState;
  onSetState: (key: string, value: UiPrimitiveValue | string[]) => void;
  onToggleMulti: (key: string, value: string) => void;
  onAsk?: (prompt: string) => void;
  disabled: boolean;
  copyApi: { isCopied: (id: string) => boolean; copy: (text: string, id: string) => Promise<boolean> | void };
}) {
  const [localTab, setLocalTab] = useState<string>(() =>
    node.type === 'tabs' ? (node.defaultTab ?? node.tabs[0]?.id ?? '') : '',
  );
  const [localOpen, setLocalOpen] = useState<boolean>(() =>
    node.type === 'section' ? node.defaultOpen !== false : true,
  );
  const [localChecked, setLocalChecked] = useState<string[]>([]);

  if (!evaluateUiCondition(node.when, state)) return null;

  const renderText = (raw: string) => interpolateUiText(raw, state);
  const renderChildren = (children: readonly UiNode[], prefix: string) =>
    children.map((child, idx) => (
      <UiNodeView
        key={`${prefix}-${idx}`}
        node={child}
        pathKey={`${prefix}-${idx}`}
        state={state}
        onSetState={onSetState}
        onToggleMulti={onToggleMulti}
        onAsk={onAsk}
        disabled={disabled}
        copyApi={copyApi}
      />
    ));

  const runAction = (action: UiAction, actionKey: string) => {
    if (action.kind === 'ask') {
      if (disabled) return;
      const prompt = renderText(action.prompt);
      trackJourneyAct('ask_starter_pick', { surface: 'tools', label: prompt });
      onAsk?.(prompt);
      return;
    }
    if (action.kind === 'setState') {
      onSetState(action.key, action.value);
      return;
    }
    if (action.kind === 'copy') {
      void copyApi.copy(renderText(action.text), actionKey);
    }
  };

  switch (node.type) {
    case 'stack':
      return (
        <div className={`iui-stack iui-gap-${node.gap ?? 'md'}`}>
          {renderChildren(node.children, pathKey)}
        </div>
      );
    case 'grid':
      return (
        <div className={`iui-grid iui-cols-${node.cols ?? 2}`}>
          {renderChildren(node.children, pathKey)}
        </div>
      );
    case 'card':
      return (
        <div className={`iui-card iui-card-${node.tone ?? 'paper'}`}>
          {node.title ? <h4 className="iui-card-title">{renderText(node.title)}</h4> : null}
          <div className="iui-stack iui-gap-sm">{renderChildren(node.children, pathKey)}</div>
        </div>
      );
    case 'section': {
      const collapsible = Boolean(node.collapsible);
      const isOpen = collapsible ? localOpen : true;
      return (
        <section className="iui-section">
          {collapsible ? (
            <button
              type="button"
              className="iui-section-toggle"
              aria-expanded={isOpen}
              onClick={() => setLocalOpen((prev) => !prev)}
            >
              <span className="iui-section-head-text">
                <span className="iui-section-title">{renderText(node.title)}</span>
                {node.subtitle ? <span className="iui-section-subtitle">{renderText(node.subtitle)}</span> : null}
              </span>
              <ChevronDown
                size={15}
                aria-hidden
                className={`iui-chevron${isOpen ? ' is-open' : ''}`}
              />
            </button>
          ) : (
            <div className="iui-section-head">
              <h4 className="iui-section-title">{renderText(node.title)}</h4>
              {node.subtitle ? <p className="iui-section-subtitle">{renderText(node.subtitle)}</p> : null}
            </div>
          )}
          {isOpen ? (
            <div className="iui-section-body iui-stack iui-gap-sm">
              {renderChildren(node.children, pathKey)}
            </div>
          ) : null}
        </section>
      );
    }
    case 'tabs': {
      const activeId =
        (node.stateKey ? String(state[node.stateKey] ?? '') : localTab) ||
        node.defaultTab ||
        node.tabs[0]?.id ||
        '';
      const activeTab = node.tabs.find((t) => t.id === activeId) ?? node.tabs[0]!;
      return (
        <div className="iui-tabs">
          <div className="iui-tablist" role="tablist">
            {node.tabs.map((tab) => {
              const selected = tab.id === activeTab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  className={`iui-tab${selected ? ' is-active' : ''}`}
                  onClick={() => {
                    if (node.stateKey) onSetState(node.stateKey, tab.id);
                    else setLocalTab(tab.id);
                  }}
                >
                  {renderText(tab.label)}
                </button>
              );
            })}
          </div>
          <div role="tabpanel" className="iui-tabpanel iui-stack iui-gap-sm">
            {renderChildren(activeTab.children, `${pathKey}-${activeTab.id}`)}
          </div>
        </div>
      );
    }
    case 'divider':
      return <hr className="iui-divider" />;
    case 'heading': {
      const content = renderText(node.text);
      if (node.level === 2) return <h2 className="iui-heading iui-h2">{content}</h2>;
      if (node.level === 4) return <h4 className="iui-heading iui-h4">{content}</h4>;
      return <h3 className="iui-heading iui-h3">{content}</h3>;
    }
    case 'text':
      return (
        <p className={`iui-text iui-text-${node.tone ?? 'default'}`}>
          {renderText(node.text)}
        </p>
      );
    case 'badge':
      return (
        <span className={`iui-badge iui-badge-${node.tone ?? 'neutral'}`}>
          {renderText(node.text)}
        </span>
      );
    case 'stat':
      return (
        <div className="iui-stat">
          <span className="iui-stat-label">{renderText(node.label)}</span>
          <strong className="iui-stat-value">{renderText(node.value)}</strong>
          {node.note ? <span className="iui-stat-note">{renderText(node.note)}</span> : null}
        </div>
      );
    case 'table':
      return (
        <div className="iui-table-wrap">
          <table className="iui-table">
            {node.caption ? <caption>{renderText(node.caption)}</caption> : null}
            <thead>
              <tr>
                {node.columns.map((col, idx) => (
                  <th key={idx} scope="col">{renderText(col)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {node.rows.map((row, rIdx) => (
                <tr key={rIdx}>
                  {row.map((cell, cIdx) => (
                    <td key={cIdx}>{renderText(cell)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'cite': {
      const href = postHref(node.slug);
      return (
        <div
          className="iui-cite"
          onClick={() => trackJourneyAct('citation_click', { surface: 'tools', target: href })}
        >
          <BrowseLink to={href} fromBrowse={ASK_BROWSE_RETURN} className="iui-cite-link">
            <ArrowUpRight size={14} aria-hidden />
            <span>{node.title || node.slug}</span>
          </BrowseLink>
          {node.note ? <span className="iui-cite-note">{renderText(node.note)}</span> : null}
        </div>
      );
    }
    case 'copy': {
      const text = renderText(node.text);
      const copied = copyApi.isCopied(pathKey);
      return (
        <div className="iui-copy-box">
          <div className="iui-copy-head">
            <span className="iui-copy-label">{node.label ? renderText(node.label) : '可直接复制'}</span>
            <button
              type="button"
              className="quiet-btn iui-copy-btn"
              onClick={() => void copyApi.copy(text, pathKey)}
            >
              {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
              <span>{copied ? '已复制' : '复制'}</span>
            </button>
          </div>
          <pre className="iui-copy-pre"><code>{text}</code></pre>
        </div>
      );
    }
    case 'choice': {
      const current = state[node.stateKey];
      const isSelected = (val: string) =>
        Array.isArray(current) ? current.includes(val) : String(current ?? '') === val;
      return (
        <div className="iui-choice" role="group" aria-label={node.label ? renderText(node.label) : node.stateKey}>
          {node.label ? <div className="iui-field-label">{renderText(node.label)}</div> : null}
          <div className="iui-choice-list">
            {node.options.map((opt) => {
              const selected = isSelected(opt.value);
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={selected}
                  className={`iui-choice-chip${selected ? ' is-selected' : ''}`}
                  onClick={() => {
                    if (node.allowMultiple) onToggleMulti(node.stateKey, opt.value);
                    else onSetState(node.stateKey, opt.value);
                  }}
                >
                  <span className="iui-choice-label">{renderText(opt.label)}</span>
                  {opt.hint ? <span className="iui-choice-hint">{renderText(opt.hint)}</span> : null}
                </button>
              );
            })}
          </div>
        </div>
      );
    }
    case 'toggle': {
      const checked = Boolean(state[node.stateKey]);
      return (
        <label className="iui-toggle">
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => onSetState(node.stateKey, e.target.checked)}
          />
          <span className="iui-toggle-text">
            <span className="iui-toggle-label">{renderText(node.label)}</span>
            {node.hint ? <span className="iui-toggle-hint">{renderText(node.hint)}</span> : null}
          </span>
        </label>
      );
    }
    case 'checklist': {
      const checkedIds = node.stateKey
        ? (Array.isArray(state[node.stateKey]) ? (state[node.stateKey] as string[]) : [])
        : localChecked;
      const doneCount = node.items.filter((item) => checkedIds.includes(item.id)).length;
      const toggleItem = (id: string) => {
        if (node.stateKey) {
          onToggleMulti(node.stateKey, id);
          return;
        }
        setLocalChecked((prev) =>
          prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
        );
      };
      return (
        <div className="iui-checklist">
          <div className="iui-checklist-head">
            <span className="iui-field-label">{node.title ? renderText(node.title) : '执行清单'}</span>
            <span className="iui-checklist-progress">{doneCount}/{node.items.length}</span>
          </div>
          <ul className="iui-checklist-items">
            {node.items.map((item) => {
              const checked = checkedIds.includes(item.id);
              const label = renderText(item.label);
              const helpPrompt = item.helpPrompt
                ? renderText(item.helpPrompt)
                : `我在这一步卡住了：${label}`;
              return (
                <li key={item.id} className={`iui-checklist-item${checked ? ' is-done' : ''}`}>
                  <label className="iui-checklist-label">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleItem(item.id)}
                    />
                    <span className="iui-checklist-copy">
                      <span className="iui-checklist-title">{label}</span>
                      {item.detail ? (
                        <span className="iui-checklist-detail">{renderText(item.detail)}</span>
                      ) : null}
                    </span>
                  </label>
                  {onAsk ? (
                    <button
                      type="button"
                      className="quiet-btn iui-help-btn"
                      disabled={disabled}
                      onClick={() => {
                        trackJourneyAct('ask_starter_pick', { surface: 'tools', label: helpPrompt });
                        onAsk(helpPrompt);
                      }}
                    >
                      卡在这步
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      );
    }
    case 'button': {
      const cls = `iui-btn iui-btn-${node.variant ?? 'secondary'}`;
      if (node.action.kind === 'openPost') {
        const href = postHref(node.action.slug);
        return (
          <span
            onClick={() => trackJourneyAct('citation_click', { surface: 'tools', target: href })}
          >
            <BrowseLink to={href} fromBrowse={ASK_BROWSE_RETURN} className={cls}>
              <span>{renderText(node.label)}</span>
              <ArrowUpRight size={14} aria-hidden />
            </BrowseLink>
          </span>
        );
      }
      if (node.action.kind === 'openUrl') {
        if (!isSafeHttpUrl(node.action.url)) return null;
        return (
          <a href={node.action.url} target="_blank" rel="noopener noreferrer" className={cls}>
            <span>{renderText(node.label)}</span>
            <ExternalLink size={13} aria-hidden />
          </a>
        );
      }
      const copied = node.action.kind === 'copy' && copyApi.isCopied(pathKey);
      return (
        <button
          type="button"
          className={cls}
          disabled={node.action.kind === 'ask' && disabled}
          onClick={() => runAction(node.action, pathKey)}
        >
          {copied ? <Check size={13} aria-hidden /> : null}
          <span>{copied ? '已复制' : renderText(node.label)}</span>
        </button>
      );
    }
    case 'diagram':
      return (
        <DiagramWidget
          node={node}
          pathKey={pathKey}
          renderText={renderText}
          onAsk={onAsk}
          disabled={disabled}
          copyApi={copyApi}
        />
      );
    case 'calculator':
      return (
        <CalculatorWidget
          node={node}
          pathKey={pathKey}
          renderText={renderText}
          onAsk={onAsk}
          disabled={disabled}
          copyApi={copyApi}
        />
      );
    case 'compare':
      return (
        <CompareWidget
          node={node}
          pathKey={pathKey}
          renderText={renderText}
          onAsk={onAsk}
          disabled={disabled}
          copyApi={copyApi}
        />
      );
    case 'steps':
      return (
        <StepsWidget
          node={node}
          pathKey={pathKey}
          renderText={renderText}
          onAsk={onAsk}
          disabled={disabled}
          copyApi={copyApi}
        />
      );
    case 'bars':
      return (
        <BarsWidget
          node={node}
          pathKey={pathKey}
          renderText={renderText}
          onAsk={onAsk}
          disabled={disabled}
          copyApi={copyApi}
        />
      );
  }
}

function IntelligentUiV1Renderer({
  block,
  onAsk,
  disabled = false,
}: {
  block: IntelligentUiBlockV1;
  onAsk?: (prompt: string) => void;
  disabled?: boolean;
}) {
  const initial = useMemo(() => collectInitialState(block), [block]);
  const [state, setState] = useState<UiState>(initial);
  const copyApi = useCopyFeedback(COPY_RESET_MS);

  const handleSetState = useCallback((key: string, value: UiPrimitiveValue | string[]) => {
    setState((prev) => ({ ...prev, [key]: value }));
  }, []);

  const handleToggleMulti = useCallback((key: string, value: string) => {
    setState((prev) => {
      const current = Array.isArray(prev[key]) ? (prev[key] as string[]) : [];
      const next = current.includes(value)
        ? current.filter((item) => item !== value)
        : [...current, value];
      return { ...prev, [key]: next };
    });
  }, []);

  return (
    <UiErrorBoundary fallbackTitle={block.title}>
      <div className="iui-root" data-iui-block={block.id} data-iui-version="1">
        {block.title ? <div className="iui-block-title">{interpolateUiText(block.title, state)}</div> : null}
        <UiNodeView
          node={block.root}
          pathKey={block.id}
          state={state}
          onSetState={handleSetState}
          onToggleMulti={handleToggleMulti}
          onAsk={onAsk}
          disabled={disabled}
          copyApi={copyApi}
        />
      </div>
    </UiErrorBoundary>
  );
}

export function IntelligentUiRenderer({
  block,
  onAsk,
  disabled = false,
}: IntelligentUiRendererProps) {
  if (block.version === 2) {
    return <IntelligentJsxRuntime block={block} onAsk={onAsk} disabled={disabled} />;
  }
  return <IntelligentUiV1Renderer block={block} onAsk={onAsk} disabled={disabled} />;
}
