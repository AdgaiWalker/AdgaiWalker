/**
 * IntelligentJsxRuntime — 对标 OpenAI Intelligent UI 的沙箱化零 eval 客户端运行时（v2）。
 *
 * 核心特性：
 * - 纯 bounded-op AST 解释器（evaluateJsxScope / evaluateJsxExpr），零 eval / Function / innerHTML
 * - 流式状态保活：用户交互写入独立的 `userEdits`，仅覆盖默认值；
 *   SSE 中途到达新 `revision` 或 `done` 落定时，用户已拖动的滑块 / 勾选框 / 选中节点绝不重置！
 * - 流式安全边界：`block.streaming === true` 时允许本地状态响应（立即能点能拖），
 *   但宿主副作用（ask / copy / openPost / openUrl）在最终编译校验落定前保持禁用。
 */
import {
  evaluateJsxExpr,
  evaluateJsxScope,
  type IntelligentUiBlockV2,
  type JsxActionAst,
  type JsxNodeAst,
  type JsxPrimitiveValue,
  type JsxPropValue,
} from '@walker/shared/assistant';
import { ArrowUpRight, Check, Copy as CopyIcon, ExternalLink } from 'lucide-react';
import { Component, useCallback, useMemo, useState, type ReactNode } from 'react';
import { useCopyFeedback } from '../../../hooks/useCopyFeedback';
import { dualEntry } from '../../../shared/dual-entry';
import { trackJourneyAct } from '../../../shared/journey-probe';
import { WEB_ROUTES } from '../../../shared/routes';
import { BrowseLink, postHref } from '../../paper/EntryList';

export interface IntelligentJsxRuntimeProps {
  block: IntelligentUiBlockV2;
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

class JsxErrorBoundary extends Component<
  { children: ReactNode },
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
          <p className="iui-text iui-text-muted">交互组件未能渲染，请参考上方说明文字。</p>
        </div>
      );
    }
    return this.props.children;
  }
}

function evalProp(
  prop: JsxPropValue | undefined,
  scope: Readonly<Record<string, JsxPrimitiveValue>>,
  budget: { ops: number; maxOps: number },
): JsxPrimitiveValue | undefined {
  if (!prop) return undefined;
  if (prop.kind === 'bool') return true;
  if (prop.kind === 'str') return prop.value;
  if (prop.kind === 'expr') {
    const res = evaluateJsxExpr(prop.expr, scope, budget);
    return res === null ? undefined : res;
  }
  return undefined;
}

function asString(val: JsxPrimitiveValue | undefined, fallback = ''): string {
  return val === undefined ? fallback : String(val);
}

function asNumber(val: JsxPrimitiveValue | undefined, fallback: number): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function formatNum(val: number): string {
  return Math.round(val).toLocaleString('zh-CN');
}

export function IntelligentJsxRuntime({
  block,
  onAsk,
  disabled = false,
}: IntelligentJsxRuntimeProps) {
  // 用户操作独立保存在 userEdits，不受新 revision 或 done 落定影响
  const [userEdits, setUserEdits] = useState<Record<string, JsxPrimitiveValue>>({});
  const copyApi = useCopyFeedback(COPY_RESET_MS);
  const isStreaming = block.streaming === true;

  const setStateKey = useCallback((key: string, value: JsxPrimitiveValue) => {
    setUserEdits((prev) => ({ ...prev, [key]: value }));
  }, []);

  const scope = useMemo(
    () => evaluateJsxScope(block.program, userEdits, { ops: 0, maxOps: 2000 }),
    [block.program, userEdits],
  );

  const runAction = useCallback(
    (action: JsxActionAst, actionKey: string, eventValue?: JsxPrimitiveValue) => {
      const budget = { ops: 0, maxOps: 512 };
      switch (action.kind) {
        case 'set': {
          const val = evaluateJsxExpr(action.value, scope, budget);
          if (val !== null) setStateKey(action.stateKey, val);
          return;
        }
        case 'setFromEvent': {
          if (eventValue !== undefined) setStateKey(action.stateKey, eventValue);
          return;
        }
        case 'batch': {
          for (const sub of action.actions) runAction(sub, actionKey, eventValue);
          return;
        }
        case 'ask': {
          if (isStreaming || disabled) return;
          const prompt = evaluateJsxExpr(action.prompt, scope, budget);
          if (prompt !== null && String(prompt).trim()) {
            const text = String(prompt).trim().slice(0, 240);
            trackJourneyAct('ask_starter_pick', { surface: 'tools', label: text });
            onAsk?.(text);
          }
          return;
        }
        case 'copy': {
          if (isStreaming) return;
          const text = evaluateJsxExpr(action.text, scope, budget);
          if (text !== null && String(text)) {
            void copyApi.copy(String(text).slice(0, 400), actionKey);
          }
          return;
        }
        case 'openPost':
        case 'openUrl':
          // 实际导航由 <a> / <BrowseLink> 渲染承载，防止 JS 弹窗拦截
          return;
      }
    },
    [scope, setStateKey, isStreaming, disabled, onAsk, copyApi],
  );

  const budget = { ops: 0, maxOps: 2000 };

  const renderNode = (node: JsxNodeAst, key: string): ReactNode => {
    if (budget.ops > budget.maxOps) return null;
    if (node.kind === 'text') return node.value;
    if (node.kind === 'expr') {
      const val = evaluateJsxExpr(node.expr, scope, budget);
      return val === null ? null : String(val);
    }
    if (node.kind === 'when') {
      const cond = evaluateJsxExpr(node.cond, scope, budget);
      return cond ? renderNode(node.child, `${key}:w`) : null;
    }
    if (node.kind === 'branch') {
      const cond = evaluateJsxExpr(node.cond, scope, budget);
      return cond
        ? renderNode(node.whenTrue, `${key}:t`)
        : renderNode(node.whenFalse, `${key}:f`);
    }

    const p = node.props;
    const renderChildren = () =>
      node.children.map((child, idx) => (
        <span key={`${key}-${idx}`} className="iui-jsx-child">
          {renderNode(child, `${key}-${idx}`)}
        </span>
      ));
    const renderRawChildren = () =>
      node.children.map((child, idx) => renderNode(child, `${key}-${idx}`));

    switch (node.tag) {
      case 'Stack': {
        const gap = asString(evalProp(p.gap, scope, budget), 'md');
        return (
          <div key={key} className={`iui-stack iui-gap-${gap === 'sm' || gap === 'lg' ? gap : 'md'}`}>
            {renderRawChildren()}
          </div>
        );
      }
      case 'Row': {
        const gap = asString(evalProp(p.gap, scope, budget), 'md');
        return (
          <div key={key} className={`iui-jsx-row iui-gap-${gap === 'sm' || gap === 'lg' ? gap : 'md'}`}>
            {renderRawChildren()}
          </div>
        );
      }
      case 'Grid': {
        const cols = asNumber(evalProp(p.cols, scope, budget), 2) === 3 ? 3 : 2;
        return (
          <div key={key} className={`iui-grid iui-cols-${cols}`}>
            {renderRawChildren()}
          </div>
        );
      }
      case 'Box': {
        const title = asString(evalProp(p.title, scope, budget));
        const tone = asString(evalProp(p.tone, scope, budget), 'paper');
        const toneCls = tone === 'accent' ? 'iui-card-accent' : tone === 'sheet' ? 'iui-card-sheet' : '';
        return (
          <div key={key} className={`iui-card ${toneCls}`}>
            {title ? <h4 className="iui-card-title">{title}</h4> : null}
            <div className="iui-stack iui-gap-sm">{renderRawChildren()}</div>
          </div>
        );
      }
      case 'Divider':
        return <hr key={key} className="iui-divider" />;
      case 'Heading': {
        const level = asNumber(evalProp(p.level, scope, budget), 3);
        const content = renderRawChildren();
        if (level === 2) return <h2 key={key} className="iui-heading iui-h2">{content}</h2>;
        if (level === 4) return <h4 key={key} className="iui-heading iui-h4">{content}</h4>;
        return <h3 key={key} className="iui-heading iui-h3">{content}</h3>;
      }
      case 'Text': {
        const tone = asString(evalProp(p.tone, scope, budget), 'default');
        const toneCls = tone === 'muted' ? 'iui-text-muted' : tone === 'accent' ? 'iui-text-accent' : '';
        return <p key={key} className={`iui-text ${toneCls}`}>{renderRawChildren()}</p>;
      }
      case 'Badge': {
        const tone = asString(evalProp(p.tone, scope, budget), 'neutral');
        const toneCls = tone === 'ok' || tone === 'warn' || tone === 'accent' ? `iui-badge-${tone}` : '';
        return <span key={key} className={`iui-badge ${toneCls}`}>{renderRawChildren()}</span>;
      }
      case 'Metric': {
        const label = asString(evalProp(p.label, scope, budget));
        const value = asString(evalProp(p.value, scope, budget));
        const note = asString(evalProp(p.note, scope, budget));
        const tone = asString(evalProp(p.tone, scope, budget), 'default');
        return (
          <div key={key} className={`iui-metric${tone === 'ok' ? ' is-ok' : tone === 'warn' || tone === 'accent' ? ' is-warn' : ''}`}>
            <span className="iui-stat-label">{label}</span>
            <strong className="iui-metric-value">{value}</strong>
            {note ? <span className="iui-stat-note">{note}</span> : null}
          </div>
        );
      }
      case 'Progress': {
        const label = asString(evalProp(p.label, scope, budget));
        const val = Math.max(0, asNumber(evalProp(p.value, scope, budget), 0));
        const max = Math.max(1, asNumber(evalProp(p.max, scope, budget), 100));
        const tone = asString(evalProp(p.tone, scope, budget), 'ok');
        const pct = Math.min(100, (val / max) * 100);
        return (
          <div key={key} className="iui-jsx-progress">
            {label ? (
              <div className="iui-bar-meta">
                <span className="iui-bar-label">{label}</span>
                <span className="iui-bar-val">{Math.round((val / max) * 100)}%</span>
              </div>
            ) : null}
            <div className="iui-calc-bar-track" aria-hidden>
              <div
                className={`iui-calc-bar-fill ${tone === 'warn' || tone === 'accent' ? 'is-over' : 'is-ok'}`}
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        );
      }
      case 'Bar': {
        const label = asString(evalProp(p.label, scope, budget));
        const val = Math.max(0, asNumber(evalProp(p.value, scope, budget), 0));
        const max = Math.max(1, asNumber(evalProp(p.max, scope, budget), 100));
        const display = asString(evalProp(p.display, scope, budget), formatNum(val));
        const note = asString(evalProp(p.note, scope, budget));
        const tone = asString(evalProp(p.tone, scope, budget), 'default');
        const pct = Math.min(100, val > 0 ? Math.max(4, (val / max) * 100) : 0);
        const barTone = tone === 'accent' || tone === 'ok' || tone === 'warn' ? `iui-bar-${tone}` : 'iui-bar-default';
        return (
          <div key={key} className="iui-bar-row">
            <div className="iui-bar-meta">
              <span className="iui-bar-label">{label}</span>
              <span className="iui-bar-val">{display}</span>
            </div>
            <div className="iui-bar-track" aria-hidden>
              <div className={`iui-bar-fill ${barTone}`} style={{ width: `${pct}%` }} />
            </div>
            {note ? <span className="iui-bar-note">{note}</span> : null}
          </div>
        );
      }
      case 'Slider': {
        const label = asString(evalProp(p.label, scope, budget), '数值');
        const min = asNumber(evalProp(p.min, scope, budget), 0);
        const max = Math.max(min + 1, asNumber(evalProp(p.max, scope, budget), 100));
        const step = Math.max(1, asNumber(evalProp(p.step, scope, budget), 1));
        const value = asNumber(evalProp(p.value, scope, budget), min);
        const unit = asString(evalProp(p.unit, scope, budget));
        const onChange = p.onChange?.kind === 'action' ? p.onChange.action : null;
        return (
          <label key={key} className="iui-calc-slider-row">
            <span className="iui-calc-slider-label">{label}</span>
            <input
              type="range"
              className="iui-calc-range"
              min={min}
              max={max}
              step={step}
              value={Math.max(min, Math.min(max, value))}
              aria-label={label}
              onChange={(e) => {
                if (onChange) runAction(onChange, key, Number(e.target.value));
              }}
            />
            <span className="iui-calc-slider-val">{unit ? `${unit}${formatNum(value)}` : formatNum(value)}</span>
          </label>
        );
      }
      case 'Checkbox': {
        const label = asString(evalProp(p.label, scope, budget));
        const note = asString(evalProp(p.note, scope, budget));
        const price = asString(evalProp(p.price, scope, budget));
        const checked = Boolean(evalProp(p.checked, scope, budget));
        const onChange = p.onChange?.kind === 'action' ? p.onChange.action : null;
        return (
          <label key={key} className={`iui-calc-item iui-jsx-check${checked ? ' is-selected' : ''}`}>
            <span className="iui-calc-item-label">
              <input
                type="checkbox"
                checked={checked}
                onChange={(e) => {
                  if (onChange) runAction(onChange, key, e.target.checked);
                }}
              />
              <span className="iui-calc-item-text">
                <span className="iui-calc-item-title">{label}</span>
                {note ? <span className="iui-calc-item-note">{note}</span> : null}
              </span>
            </span>
            {price ? <span className="iui-calc-price">{price}</span> : null}
          </label>
        );
      }
      case 'Select': {
        const label = asString(evalProp(p.label, scope, budget));
        const value = asString(evalProp(p.value, scope, budget));
        const onChange = p.onChange?.kind === 'action' ? p.onChange.action : null;
        return (
          <label key={key} className="iui-jsx-select-wrap">
            {label ? <span className="iui-field-label">{label}</span> : null}
            <select
              className="iui-jsx-select"
              value={value}
              aria-label={label || '选项'}
              onChange={(e) => {
                if (onChange) runAction(onChange, key, e.target.value);
              }}
            >
              {node.children.map((child, idx) => {
                if (child.kind !== 'elem' || child.tag !== 'Option') return null;
                const optVal = asString(evalProp(child.props.value, scope, budget));
                const optLabel = asString(evalProp(child.props.label, scope, budget)) ||
                  child.children.map((c) => (c.kind === 'text' ? c.value : '')).join('');
                return (
                  <option key={`${key}-opt-${idx}`} value={optVal}>
                    {optLabel || optVal}
                  </option>
                );
              })}
            </select>
          </label>
        );
      }
      case 'Option':
        return null;
      case 'Flow': {
        const layout = asString(evalProp(p.layout, scope, budget), 'layers') === 'flow' ? 'flow' : 'layers';
        const title = asString(evalProp(p.title, scope, budget));
        const items = node.children.filter(
          (c): c is Extract<JsxNodeAst, { kind: 'elem' }> => c.kind === 'elem' && c.tag === 'Node',
        );
        return (
          <div key={key} className="iui-diagram" data-diagram-layout={layout}>
            {title ? <div className="iui-widget-title">{title}</div> : null}
            <div className={layout === 'layers' ? 'iui-diagram-layers' : 'iui-diagram-chain is-flow'}>
              {items.map((child, idx) => {
                const label = asString(evalProp(child.props.label, scope, budget));
                const sub = asString(evalProp(child.props.sublabel, scope, budget));
                const badge = asString(evalProp(child.props.badge, scope, budget));
                const active = Boolean(evalProp(child.props.active, scope, budget));
                const onClick = child.props.onClick?.kind === 'action' ? child.props.onClick.action : null;
                const hasNext = idx < items.length - 1;
                return (
                  <div key={`${key}-node-${idx}`} className={layout === 'layers' ? 'iui-jsx-flow-layer' : 'iui-jsx-flow-item'}>
                    <button
                      type="button"
                      aria-pressed={active}
                      className={`${layout === 'layers' ? 'iui-diagram-band' : 'iui-diagram-node'}${active ? ' is-active' : ''}`}
                      onClick={() => {
                        if (onClick) runAction(onClick, `${key}-node-${idx}`);
                      }}
                    >
                      <span className="iui-diagram-index">{String(idx + 1).padStart(2, '0')}</span>
                      <span className="iui-diagram-band-body">
                        <span className="iui-diagram-node-title">
                          <span>{label}</span>
                          {badge ? <span className="iui-diagram-badge">{badge}</span> : null}
                        </span>
                        {sub ? <span className="iui-diagram-sub">{sub}</span> : null}
                      </span>
                    </button>
                    {hasNext ? (
                      <div className={layout === 'layers' ? 'iui-diagram-vconn' : 'iui-diagram-hconn'} aria-hidden>
                        {layout === 'layers' ? (
                          <svg width="20" height="18" viewBox="0 0 20 18" fill="none">
                            <line x1="10" y1="0" x2="10" y2="14" stroke="currentColor" strokeWidth="1.25" />
                            <polyline points="6,10 10,14.5 14,10" stroke="currentColor" strokeWidth="1.25" fill="none" />
                          </svg>
                        ) : (
                          <svg width="24" height="16" viewBox="0 0 24 16" fill="none">
                            <line x1="0" y1="8" x2="20" y2="8" stroke="currentColor" strokeWidth="1.25" />
                            <polyline points="16,4 20.5,8 16,12" stroke="currentColor" strokeWidth="1.25" fill="none" />
                          </svg>
                        )}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        );
      }
      case 'Node':
        return null;
      case 'Button': {
        const label =
          asString(evalProp(p.label, scope, budget)) ||
          node.children.map((c) => (c.kind === 'text' ? c.value : '')).join('').trim();
        const variant = asString(evalProp(p.variant, scope, budget), 'secondary');
        const active = Boolean(evalProp(p.active, scope, budget));
        const action = p.onClick?.kind === 'action' ? p.onClick.action : null;
        const cls = `iui-btn iui-btn-${variant === 'primary' || variant === 'quiet' ? variant : 'secondary'}${active ? ' is-selected' : ''}`;

        if (action?.kind === 'openPost') {
          if (isStreaming) {
            return (
              <button key={key} type="button" className={cls} disabled>
                <span>{label || action.title}</span>
              </button>
            );
          }
          const href = postHref(action.slug);
          return (
            <span
              key={key}
              onClick={() => trackJourneyAct('citation_click', { surface: 'tools', target: href })}
            >
              <BrowseLink to={href} fromBrowse={ASK_BROWSE_RETURN} className={cls}>
                <span>{label || action.title}</span>
                <ArrowUpRight size={14} aria-hidden />
              </BrowseLink>
            </span>
          );
        }
        if (action?.kind === 'openUrl') {
          if (isStreaming || !isSafeHttpUrl(action.url)) {
            return (
              <button key={key} type="button" className={cls} disabled>
                <span>{label || '打开链接'}</span>
              </button>
            );
          }
          return (
            <a key={key} href={action.url} target="_blank" rel="noopener noreferrer" className={cls}>
              <span>{label || '打开链接'}</span>
              <ExternalLink size={13} aria-hidden />
            </a>
          );
        }
        const hostBlocked =
          isStreaming && action && (action.kind === 'ask' || action.kind === 'copy');
        const isAskDisabled = disabled && action?.kind === 'ask';
        const copied = action?.kind === 'copy' && copyApi.isCopied(key);
        return (
          <button
            key={key}
            type="button"
            aria-pressed={p.active !== undefined ? active : undefined}
            className={cls}
            disabled={Boolean(hostBlocked || isAskDisabled)}
            onClick={() => {
              if (action) runAction(action, key);
            }}
          >
            {copied ? <Check size={13} aria-hidden /> : null}
            <span>{copied ? '已复制' : label}</span>
          </button>
        );
      }
      case 'Copy': {
        const label = asString(evalProp(p.label, scope, budget), '可直接复制');
        const text = asString(evalProp(p.text, scope, budget));
        const copied = copyApi.isCopied(key);
        return (
          <div key={key} className="iui-copy-box">
            <div className="iui-copy-head">
              <span className="iui-copy-label">{label}</span>
              <button
                type="button"
                className="quiet-btn iui-copy-btn"
                disabled={isStreaming}
                onClick={() => void copyApi.copy(text.slice(0, 400), key)}
              >
                {copied ? <Check size={13} aria-hidden /> : <CopyIcon size={13} aria-hidden />}
                <span>{copied ? '已复制' : '复制'}</span>
              </button>
            </div>
            <pre className="iui-copy-pre"><code>{text}</code></pre>
          </div>
        );
      }
      case 'Cite': {
        const slug = asString(evalProp(p.slug, scope, budget));
        const title = asString(evalProp(p.title, scope, budget), slug);
        const note = asString(evalProp(p.note, scope, budget));
        if (!slug) return null;
        if (isStreaming) {
          return (
            <div key={key} className="iui-cite">
              <span className="iui-cite-note">{title}</span>
            </div>
          );
        }
        const href = postHref(slug);
        return (
          <div
            key={key}
            className="iui-cite"
            onClick={() => trackJourneyAct('citation_click', { surface: 'tools', target: href })}
          >
            <BrowseLink to={href} fromBrowse={ASK_BROWSE_RETURN} className="iui-cite-link">
              <ArrowUpRight size={14} aria-hidden />
              <span>{title}</span>
            </BrowseLink>
            {note && note !== title ? <span className="iui-cite-note">{note}</span> : null}
          </div>
        );
      }
      default:
        return renderChildren();
    }
  };

  return (
    <JsxErrorBoundary>
      <div
        className={`iui-root iui-jsx-root${isStreaming ? ' is-streaming' : ''}`}
        data-iui-block={block.id}
        data-iui-version="2"
        data-iui-revision={block.revision}
      >
        {isStreaming || block.title ? (
          <div className="iui-jsx-head">
            <span className="iui-block-title">{block.title || ''}</span>
            {isStreaming ? (
              <span className="iui-live-pill" aria-live="polite">
                <span className="iui-live-dot" aria-hidden />
                <span>实时生成 · 已可交互</span>
              </span>
            ) : null}
          </div>
        ) : null}
        {renderNode(block.program.root, block.id)}
      </div>
    </JsxErrorBoundary>
  );
}
