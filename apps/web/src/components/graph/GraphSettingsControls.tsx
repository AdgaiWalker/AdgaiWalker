/**
 * 图谱设置面板通用表单控件（开关 / 滑块 / 折叠组）。
 */
import type { ReactNode } from 'react';

export function GraphToggle({
  label,
  tooltip,
  checked,
  onChange,
}: {
  label: string;
  tooltip?: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className="graph-toggle" title={tooltip}>
      <span>{label}</span>
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
    </label>
  );
}

export function GraphSlider({
  label,
  tooltip,
  value,
  min,
  max,
  step,
  display,
  onChange,
}: {
  label: string;
  tooltip?: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display?: string;
  onChange: (value: number) => void;
}) {
  return (
    <label className="graph-slider" title={tooltip}>
      <span className="graph-slider-head">
        <span>{label}</span>
        <span className="meta">{display ?? Number(value.toFixed(2))}</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </label>
  );
}

export function GraphSettingsSection({
  title,
  children,
  open = true,
}: {
  title: string;
  children: ReactNode;
  open?: boolean;
}) {
  return (
    <details className="graph-settings-group" open={open}>
      <summary>{title}</summary>
      <div className="graph-settings-body">{children}</div>
    </details>
  );
}
