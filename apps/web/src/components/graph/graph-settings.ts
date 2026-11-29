/**
 * 图谱设置与检索帮助单一定义（对齐 Obsidian 源码参数与默认值）。
 */
import {
  DEFAULT_CENTER_STRENGTH,
  DEFAULT_LINK_DISTANCE,
  DEFAULT_LINK_STRENGTH,
  DEFAULT_REPEL_STRENGTH,
  LINE_SIZE_MULTIPLIER,
  NODE_SIZE_MULTIPLIER,
  SHOW_ARROW,
  TEXT_FADE_MULTIPLIER,
} from './obsidian/constants';

export type GraphFilters = {
  search: string;
  tags: boolean;
  attachments: boolean;
  existingFilesOnly: boolean;
  orphans: boolean;
};

export type GraphDisplay = {
  /** 应用选项名 `showArrow` */
  showArrow: boolean;
  /** 应用选项名 `textFadeMultiplier`（Text fade threshold），默认 0 */
  textFadeMultiplier: number;
  /** 应用选项名 `nodeSizeMultiplier`（Node size），默认 1 */
  nodeSizeMultiplier: number;
  /** 应用选项名 `lineSizeMultiplier`（Link thickness），默认 1 */
  lineSizeMultiplier: number;
};

/** 局部图设置（应用：localJumps / localForelinks / localBacklinks / localInterlinks） */
export type GraphLocalSettings = {
  /** 应用选项名 `localJumps`，区间 [1,5] */
  depth: number;
  /** 应用选项名 `localForelinks`：沿出链展开 */
  forelinks: boolean;
  /** 应用选项名 `localBacklinks`：沿反向链接展开 */
  backlinks: boolean;
  /**
   * 应用选项名 `localInterlinks`，官方中文「其他节点间的链接」，默认关。
   * 关闭时只画**遍历用到的边**（从中心逐层走出来的那些），
   * 打开时把邻域节点之间**其余**的连线也画出来（官方原文：显示其他节点之间的链接）。
   */
  interlinks: boolean;
};

/**
 * 颜色组。官方中文说明是「点击可更改颜色 · 拖动可对颜色组排序」（zh.txt:1267），
 * 即**取色器 + 拖拽排序**——CSS 里的 `.color-fill-1..6` 只是默认主题给出的六个初值，
 * 不是可选集合。v1.2 曾据 CSS 推断成「固定 6 色槽」，v1.3 依官方文案更正。
 */
export type GraphGroup = {
  id: string;
  query: string;
  color: string;
};

/** Forces 四项，字段名与 worker 的 `forces` 消息逐字对应 */
export type GraphForceSettings = {
  centerStrength: number;
  repelStrength: number;
  linkStrength: number;
  linkDistance: number;
};

export type GraphSettings = {
  filters: GraphFilters;
  groups: GraphGroup[];
  display: GraphDisplay;
  forces: GraphForceSettings;
  local: GraphLocalSettings;
};

/**
 * 逐项对齐**应用本体**（`app.js` 的 `wQ` 过滤器 / `PJ` 显示 / `IJ` 力）。
 * 注意：应用 `showTags` 默认为 **false**（帮助文档未说明默认值，早期版本按「开」实现，已更正）。
 */
export const GRAPH_DEFAULT_SETTINGS: GraphSettings = {
  filters: {
    search: '',
    tags: false,
    attachments: false,
    existingFilesOnly: false,
    orphans: true,
  },
  groups: [],
  display: {
    showArrow: SHOW_ARROW,
    textFadeMultiplier: TEXT_FADE_MULTIPLIER,
    nodeSizeMultiplier: NODE_SIZE_MULTIPLIER,
    lineSizeMultiplier: LINE_SIZE_MULTIPLIER,
  },
  forces: {
    centerStrength: DEFAULT_CENTER_STRENGTH,
    repelStrength: DEFAULT_REPEL_STRENGTH,
    linkStrength: DEFAULT_LINK_STRENGTH,
    linkDistance: DEFAULT_LINK_DISTANCE,
  },
  local: {
    depth: 1,
    forelinks: true,
    backlinks: true,
    interlinks: false,
  },
};

export function createDefaultGraphSettings(): GraphSettings {
  return {
    filters: { ...GRAPH_DEFAULT_SETTINGS.filters },
    groups: [],
    display: { ...GRAPH_DEFAULT_SETTINGS.display },
    forces: { ...GRAPH_DEFAULT_SETTINGS.forces },
    local: { ...GRAPH_DEFAULT_SETTINGS.local },
  };
}

/** 新建颜色组的初值：取自应用默认主题 `.color-fill-1..6` 的六个槽 */
export const GRAPH_GROUP_PALETTE = [
  '#f97316',
  '#a855f7',
  '#16a34a',
  '#dc2626',
  '#ca8a04',
  '#0891b2',
] as const;

export function nextGroupColor(groups: readonly GraphGroup[]): string {
  return GRAPH_GROUP_PALETTE[groups.length % GRAPH_GROUP_PALETTE.length]!;
}

/** 面板里如实列出的可用检索式（各领域能用的操作符不同，不写没实现的那几条） */
export type GraphQueryHelp = Array<{ syntax: string; description: string }>;

/**
 * 面板里**如实**列出已实现的操作符（不实现的不写进帮助文案）。
 * 与 packages/shared/src/graph-query.ts 的 tokenizer 保持一致。
 */
export const GRAPH_QUERY_HELP: GraphQueryHelp = [
  { syntax: 'a b', description: '同时包含' },
  { syntax: '"a b"', description: '精确短语' },
  { syntax: 'a OR b', description: '任一命中' },
  { syntax: '-a', description: '排除' },
  { syntax: '(a OR b) c', description: '括号控制优先级' },
  { syntax: 'file:ferry', description: '标题或 slug' },
  { syntax: 'path:content/log', description: '内容路径' },
  { syntax: 'content:差距', description: '正文' },
  { syntax: 'tag:#AI', description: '标签' },
  { syntax: 'line:(a b)', description: '同一行内' },
  { syntax: 'block:(a b)', description: '同一段落内' },
  { syntax: 'section:(a b)', description: '同一标题区间内' },
  { syntax: 'task: / task-todo: / task-done:', description: '任务行' },
  { syntax: '[series:Ferry]', description: 'frontmatter 属性取值' },
  { syntax: '[seriesOrder:<3]', description: '属性数值比较（< 与 >）' },
  { syntax: '[updated:null]', description: '属性存在但为空' },
  { syntax: '/正则/', description: 'JavaScript 风格正则' },
  { syntax: 'match-case:x', description: '区分大小写（默认忽略）' },
];
