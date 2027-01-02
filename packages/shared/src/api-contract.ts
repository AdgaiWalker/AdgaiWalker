/**
 * 前后端 API 线协议唯一真相源（SSOT）。
 *
 * 公开站（apps/web）、管理后台（apps/admin）与 API（apps/api）共用此处定义的
 * 请求/响应形态、流式事件解析与端点路径，消除手工拷贝 DTO 造成的接口漂移。
 */
import type { GraphIssue } from './graph-issues.js';
import { isRecord } from './guards.js';
import { isValidIntelligentJsxProgram } from './intelligent-jsx.js';
import type {
  IntelligentUiBlock,
  IntakeReplySegment,
  IntakeToolTraceItem,
} from './intelligent-ui.js';
import type {
  AgentModelProviderView,
  ModelDirectoryModel,
  ModelPreset,
  WireProtocolInfo,
} from './model-directory.js';
export type {
  JourneyEventType,
  JourneyActName,
  JourneySurface,
  JourneyAtomicEventInput,
  JourneyBatchRequest,
  JourneyBatchResponse,
  AnalyticsRawMeta,
  AnalyticsRawJourneyEvent,
  AnalyticsRawIntakeEvent,
  AnalyticsRawCitation,
  AnalyticsRawAssistantRun,
  AnalyticsRawClue,
  AnalyticsRawSearchMiss,
  AnalyticsRawFeedback,
  AnalyticsRawLike,
  AnalyticsRawResponse,
} from './journey.js';

export interface IntakeResult {
  clueId: string;
  nextStep: string;
  bucketId: string;
  aiUsedFlag: boolean;
  /** AI 策略附带的可引用文章推荐（规则版为 null） */
  suggestedSlug?: string | null;
  /** 与 suggestedSlug 配套的站内标题（取自内容索引） */
  suggestedTitle?: string | null;
  /** AI 策略附带的多篇核验引用（最多 3 篇） */
  citations?: Array<{ slug: string; title: string }>;
  /** 降级原因（ai-disabled / timeout / bad-output / runtime-error 等）；正常 AI 为 null */
  degradeReason?: string | null;
  poolStatus: string;
  sessionId?: string | null;
  /** 启发式延伸/追问选项 */
  quickReplies?: string[];
  /** 生成式 UI 交错段落（Markdown 与声明式组件块） */
  segments?: IntakeReplySegment[];
  /** 本轮 Agent 调用站内工具的简要轨迹 */
  toolTrace?: IntakeToolTraceItem[];
}

export type IntakeStreamEvent =
  | { type: 'status'; text: string; id?: string; tool?: string; phase?: 'running' | 'ok' | 'error' }
  | { type: 'delta'; delta: string }
  | { type: 'ui'; id: string; block: IntelligentUiBlock }
  | { type: 'ui-retract'; id: string }
  | { type: 'done'; result: IntakeResult }
  | { type: 'error'; code: string; message: string };

export function parseIntakeStreamEvent(raw: unknown): IntakeStreamEvent | null {
  if (!isRecord(raw) || typeof raw.type !== 'string') return null;
  if (raw.type === 'status' && typeof raw.text === 'string') {
    const id = typeof raw.id === 'string' && raw.id ? raw.id : undefined;
    const tool = typeof raw.tool === 'string' && raw.tool ? raw.tool : undefined;
    const phase =
      raw.phase === 'running' || raw.phase === 'ok' || raw.phase === 'error'
        ? raw.phase
        : undefined;
    return {
      type: 'status',
      text: raw.text,
      ...(id ? { id } : {}),
      ...(tool ? { tool } : {}),
      ...(phase ? { phase } : {}),
    };
  }
  if (raw.type === 'delta' && typeof raw.delta === 'string') {
    return { type: 'delta', delta: raw.delta };
  }
  if (raw.type === 'ui-retract' && typeof raw.id === 'string' && raw.id.length > 0) {
    return { type: 'ui-retract', id: raw.id };
  }
  if (raw.type === 'ui' && typeof raw.id === 'string' && isRecord(raw.block)) {
    const version = raw.block.version;
    if (version === 2) {
      if (
        typeof raw.block.revision === 'number' &&
        isValidIntelligentJsxProgram(raw.block.program)
      ) {
        return { type: 'ui', id: raw.id, block: raw.block as unknown as IntelligentUiBlock };
      }
      return null;
    }
    if ((version === 1 || version === undefined) && isRecord(raw.block.root)) {
      return { type: 'ui', id: raw.id, block: raw.block as unknown as IntelligentUiBlock };
    }
    return null;
  }
  if (
    raw.type === 'done' &&
    isRecord(raw.result) &&
    typeof raw.result.clueId === 'string' &&
    typeof raw.result.nextStep === 'string' &&
    typeof raw.result.bucketId === 'string' &&
    typeof raw.result.aiUsedFlag === 'boolean' &&
    typeof raw.result.poolStatus === 'string'
  ) {
    return { type: 'done', result: raw.result as unknown as IntakeResult };
  }
  if (
    raw.type === 'error' &&
    typeof raw.code === 'string' &&
    typeof raw.message === 'string'
  ) {
    return { type: 'error', code: raw.code, message: raw.message };
  }
  return null;
}

export interface LikeResult {
  path: string;
  count: number;
}

export interface ContentFeedbackResult {
  id: string;
  contentId: string;
  signal: string;
}

export interface GraphHealthView {
  generatedAt: string;
  nodeCounts: Record<string, number>;
  edgeCounts: Record<string, number>;
  issueCounts: Record<string, number>;
  issues: GraphIssue[];
  /** 被引用最多的枢纽（in-degree），用于与孤岛对照 */
  hubs: Array<{ slug: string; title: string; inDegree: number }>;
  /** 让「内容缺链」这件事有明确分母 */
  totals: {
    notes: number;
    linkEdges: number;
    isolatedNotes: number;
  };
}

export interface AdminArticleVersionEntry {
  version: number;
  contentHash: string;
  note: string;
  publishedAt: string;
  releaseId: string;
}

export interface AdminAuditLogItem {
  id: string;
  actor: string;
  method: string;
  path: string;
  statusCode: number | null;
  durationMs: number | null;
  createdAt: string;
}

export interface GuestQuotaView {
  quota: number;
  activeGuests: number;
  totalExhausted: number;
}

export type ModelEntryView = ModelDirectoryModel;
export type ModelPresetView = ModelPreset;
export type ProtocolInfoView = WireProtocolInfo;

export type ModelProviderView = Omit<AgentModelProviderView, 'protocol'> & {
  label: string;
  protocol: string;
};

export interface ModelConfigView {
  home: string;
  credentialLocation: string;
  providers: ModelProviderView[];
  defaultProvider: string | null;
  defaultModel: string | null;
  presetsByProvider: readonly { providerId: string; presets: readonly ModelPresetView[] }[];
  protocols: readonly ProtocolInfoView[];
}

export interface ModelTestResult {
  ok: boolean;
  latencyMs: number;
  model: string;
  error: string | null;
}

export const PUBLIC_API_ROUTES = {
  health: '/health',
  intake: '/intake',
  intakeStream: '/intake/stream',
  intakeConfig: '/intake/config',
  assistantPlacement: (placementKey: string, scopeSlug: string) =>
    `/assistant/placements/${encodeURIComponent(placementKey)}/${encodeURIComponent(scopeSlug)}`,
  assistantHistory: (placementKey: string, scopeSlug: string) =>
    `/assistant/conversations/${encodeURIComponent(placementKey)}/${encodeURIComponent(scopeSlug)}`,
  assistantStop: (placementKey: string, scopeSlug: string) =>
    `/assistant/conversations/${encodeURIComponent(placementKey)}/${encodeURIComponent(scopeSlug)}/stop`,
  assistantAsk: '/assistant',
  assistantStream: '/assistant/stream',
  assistantAck: (messageId: string) => `/assistant/messages/${encodeURIComponent(messageId)}/ack`,
  assistantEvents: '/assistant/events',
  likes: (path?: string) => (path === undefined ? '/likes' : `/likes?path=${encodeURIComponent(path)}`),
  contentFeedback: '/content-feedback',
  searchEvents: '/search-events',
  journeyEvents: '/journey-events',
} as const;

export const ADMIN_API_ROUTES = {
  capabilities: '/ops/capabilities',
  overview: '/ops/overview',
  adminPassword: '/ops/admin-password',
  guestQuota: '/ops/guest-quota',
  guestQuotaReset: '/ops/guest-quota/reset',
  modelConfig: '/ops/model-config',
  modelConfigTest: '/ops/model-config/test',
  mediaStorage: '/ops/media-storage',
  mediaStorageTest: '/ops/media-storage/test',
  mediaUploadLocal: '/admin/media/upload',
  mediaPresign: '/admin/media/presign',
  mediaLocalFile: (filename: string) => `/admin/media/local/${encodeURIComponent(filename)}`,
  graph: '/graph',
  graphHealth: '/graph/health',
  contentLedger: '/admin/content/ledger',
  contentDetail: (slug: string) => `/admin/content/${encodeURIComponent(slug)}`,
  contentReleasePrepare: '/admin/content/release/prepare',
  contentRelease: '/admin/content/release',
  contentReleaseVersion: (slug: string) => `/admin/content/release/${encodeURIComponent(slug)}/version`,
  contentReleaseLatest: (slug: string) => `/admin/content/release/target/${encodeURIComponent(slug)}/latest`,
  contentReleaseVerify: (id: string) => `/admin/content/release/${encodeURIComponent(id)}/verify`,
  contentReleaseReconcile: (id: string) => `/admin/content/release/${encodeURIComponent(id)}/reconcile`,
  contentReleaseCancel: (id: string) => `/admin/content/release/${encodeURIComponent(id)}/cancel`,
  contentExport: (
    arg?: string | { slug?: string; series?: string; format?: 'bundle' | 'markdown' },
  ) => {
    if (typeof arg === 'string') {
      return arg ? `/admin/content/export?slug=${encodeURIComponent(arg)}` : '/admin/content/export';
    }
    if (!arg) return '/admin/content/export';
    const parts: string[] = [];
    if (arg.slug) parts.push(`slug=${encodeURIComponent(arg.slug)}`);
    if (arg.series) parts.push(`series=${encodeURIComponent(arg.series)}`);
    if (arg.format) parts.push(`format=${encodeURIComponent(arg.format)}`);
    return parts.length > 0 ? `/admin/content/export?${parts.join('&')}` : '/admin/content/export';
  },
  contentImport: '/admin/content/import',
  contentSeries: '/admin/content/series',
  contentHistory: (slug: string) => `/admin/content/${encodeURIComponent(slug)}/history`,
  contentTranslations: (slug: string) => `/admin/content/${encodeURIComponent(slug)}/translations`,
  contentTranslation: (slug: string, locale: string) =>
    `/admin/content/${encodeURIComponent(slug)}/translations/${encodeURIComponent(locale)}`,
  contentTranslationPublish: (slug: string, locale: string) =>
    `/admin/content/${encodeURIComponent(slug)}/translations/${encodeURIComponent(locale)}/publish`,
  contentSyncStatus: '/admin/content/sync/status',
  contentSyncPull: '/admin/content/sync/pull',
  contentBackupDrafts: '/admin/content/sync/backup-drafts',
  activity: '/ops/activity',
  activityCounts: '/ops/activity/counts',
  analyticsRaw: '/ops/analytics/raw',
  runtimeMetrics: '/ops/runtime/metrics',
  runtimeRequests: '/ops/runtime/requests',
  runtimeLogs: '/ops/runtime/logs',
  runtimeUiEvents: '/ops/runtime/ui-events',
  adminLog: '/ops/admin-log',
  conversationDetail: (id: string) => `/ops/conversations/${encodeURIComponent(id)}`,
  logResourceConversation: (id: string) => `/admin/log-resources/conversations/${encodeURIComponent(id)}`,
} as const;

export type OpsCapabilityState = 'available' | 'unavailable' | 'not-connected';
export type OpsCapabilityKey =
  | 'contentRead'
  | 'agentsRead'
  | 'runsRead'
  | 'agentExecute'
  | 'agentDeploy'
  | 'contentWrite'
  | 'contentPublish'
  | 'conversations';

export interface OpsCapability {
  key: OpsCapabilityKey;
  state: OpsCapabilityState;
  reason: string;
}

export interface OpsCapabilities {
  checkedAt: string;
  database: 'sqlite';
  items: OpsCapability[];
}
