/**
 * 图谱引擎常数与面板文案（Obsidian 应用源码核对值）。
 */
export const ALPHA_START = 1;
export const ALPHA_MIN = 0.001;
export const ALPHA_TARGET = 0;
export const ALPHA_DECAY = 1 - Math.pow(ALPHA_MIN, 1 / 300);
export const VELOCITY_DECAY = 0.6;

export const DEFAULT_CENTER_STRENGTH = 0.1;
export const DEFAULT_REPEL_STRENGTH = 1000;
export const DEFAULT_LINK_STRENGTH = 1;
export const DEFAULT_LINK_DISTANCE = 250;
export const MANY_BODY_DISTANCE_MIN = 30;
export const COLLIDE_RADIUS = 60;
export const COLLIDE_STRENGTH = 0.5;
export const DRAG_ALPHA = 0.3;

export const NODE_SIZE_MIN = 8;
export const NODE_SIZE_MAX = 30;
export const NODE_SIZE_FACTOR = 3;
export const NODE_SIZE_MULTIPLIER = 1;
export const LINE_SIZE_MULTIPLIER = 1;
export const TEXT_FADE_MULTIPLIER = 0;
export const DIM_ALPHA = 0.2;

export const APP_ZOOM_MIN = 1 / 128;
export const APP_ZOOM_MAX = 8;
export const ZOOM_BASE = 1.5;
export const ZOOM_LERP = 0.15;
export const FIT_PADDING_RATIO = 1.15;

export const LABEL_ALPHA_LOG_OFFSET = 1;
export const LABEL_FONT_BASE = 14;
export const LABEL_FONT_SIZE_DIVISOR = 4;
export const LABEL_OFFSET_PADDING = 5;
export const LABEL_SELECTED_OFFSET = 15;
export const HIT_PADDING = 3;
export const OBSIDIAN_ENGINE_SEED = 0x0b51d1a;
export const LOCAL_DEPTH_RANGE = { min: 1, max: 5, step: 1 } as const;

export type GraphColorKey =
  | 'fill'
  | 'fillFocused'
  | 'fillTag'
  | 'fillAttachment'
  | 'fillUnresolved'
  | 'line'
  | 'lineHighlight'
  | 'fillHighlight'
  | 'arrow'
  | 'text'
  | 'circle'
  | 'halo';

export const FALLBACK_PALETTE: Record<GraphColorKey, string> = {
  fill: '#9ca3af',
  fillFocused: '#a88bfa',
  fillTag: '#22c55e',
  fillAttachment: '#eab308',
  fillUnresolved: '#6b7280',
  line: '#4b5563',
  lineHighlight: '#a88bfa',
  fillHighlight: '#a88bfa',
  arrow: '#e5e7eb',
  text: '#e5e7eb',
  circle: '#a88bfa',
  halo: '#f7f5ef',
};

export const GRAPH_ZH = {
  title: '关系图谱',
  restore: '恢复默认设置',
  localSection: '局部关系图',
  filters: {
    section: '筛选',
    search: '搜索文件…',
    tags: '标签',
    tagsTooltip: '在图谱中显示标签以及与之相关的链接',
    attachments: '附件',
    attachmentsTooltip: '在图谱中显示附件以及与之相关的链接',
    existingFilesOnly: '仅显示已创建的笔记',
    existingFilesOnlyTooltip: '开启后，图谱中不显示未被创建的笔记以及与之相关的链接。',
    orphans: '孤立文件',
    orphansTooltip: '开启后，在图谱中显示未链接到任何其他文件的笔记',
  },
  local: {
    depth: '深度',
    depthTooltip: '显示从当前节点出发经 n 段链接可到达的节点，n 为设置值。',
    interlinks: '其他节点间的链接',
    interlinksTooltip: '显示其他节点之间的链接',
    forelinks: '正向链接',
    forelinksTooltip: '显示图中每个节点的正向链接。',
    backlinks: '反向链接',
    backlinksTooltip: '显示图中每个节点的反向链接。',
  },
} as const;
