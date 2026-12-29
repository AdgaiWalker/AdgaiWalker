import { isOneOf } from './guards.js';

/**
 * 访客行为原子轨迹（`journey.raw`）与原始导出（`/ops/analytics/raw`）共享线协议。
 */
export const JOURNEY_EVENT_TYPES = ['perf', 'nav', 'vis', 'scroll', 'act', 'err'] as const;
export type JourneyEventType = (typeof JOURNEY_EVENT_TYPES)[number];
export const isJourneyEventType = isOneOf(JOURNEY_EVENT_TYPES);

export const JOURNEY_ACT_NAMES = [
  'internal_link',
  'outbound_link',
  'qr_view',
  'copy',
  'graph_node',
  'search_open',
  'citation_click',
  'ask_focus',
  'ask_starter_pick',
  'ask_send',
  'ask_first_chunk',
  'ask_stop',
  'ask_reset',
] as const;
export type JourneyActName = (typeof JOURNEY_ACT_NAMES)[number];
export const isJourneyActName = isOneOf(JOURNEY_ACT_NAMES);

export const JOURNEY_SURFACES = [
  'tools',
  'article',
  'omnibar',
  'home',
  'me',
  'graph',
  'posts',
] as const;
export type JourneySurface = (typeof JOURNEY_SURFACES)[number];
export const isJourneySurface = isOneOf(JOURNEY_SURFACES);

export const JOURNEY_MAX_BATCH = 30;
export const JOURNEY_MAX_PROPS_BYTES = 2048;
export const JOURNEY_MAX_SCROLL_POINTS = 16;
export const JOURNEY_MAX_FLUSH_BYTES = 48 * 1024;

export interface JourneyAtomicEventInput {
  eventId: string;
  type: JourneyEventType;
  clientTs: number;
  path: string;
  props: Record<string, unknown>;
}

export interface JourneyBatchRequest {
  visitId: string;
  debug?: boolean;
  events: JourneyAtomicEventInput[];
}

export interface JourneyBatchResponse {
  recorded: number;
  duplicates: number;
  dropped?: number;
  botFiltered?: boolean;
}

export interface AnalyticsRawMeta {
  exportedAt: string;
  buildVersion: string | null;
  window: {
    from: string;
    to: string;
    days: number | null;
  };
  includeDebug: boolean;
  counts: {
    journeyEvents: number;
    journeyEventsDebugExcluded: number;
    intakeEvents: number;
    assistantRuns: number;
    clues: number;
    searchMisses: number;
    feedbacks: number;
    likes: number;
  };
}

export interface AnalyticsRawJourneyEvent {
  id: string;
  eventId: string | null;
  at: string;
  receivedAt: string;
  event: string;
  props: Record<string, unknown> | null;
}

export interface AnalyticsRawIntakeEvent {
  id: string;
  eventId: string | null;
  at: string;
  receivedAt: string;
  event: string;
  failCode: string | null;
  props: Record<string, unknown> | null;
}

export type AnalyticsRawCitation = string | { slug: string; title?: string };

export interface AnalyticsRawAssistantRun {
  id: string;
  sessionId: string;
  question: string;
  answer: string;
  citations: Array<string | { slug: string; title?: string }>;
  aiUsedFlag: boolean;
  elapsedMs: number;
  source: string;
  tokensIn: number;
  tokensOut: number;
  cacheReadTokens: number;
  firstChunkMs: number | null;
  queueWaitMs: number | null;
  degradeReason: string | null;
  anonIdHash: string | null;
  createdAt: string;
}

export interface AnalyticsRawClue {
  id: string;
  body: string;
  source: string;
  poolStatus: string;
  anonIdHash: string | null;
  createdAt: string;
}

export interface AnalyticsRawSearchMiss {
  id: string;
  query: string;
  createdAt: string;
}

export interface AnalyticsRawFeedback {
  id: string;
  contentId: string;
  signal: string;
  note: string | null;
  source: string;
  createdAt: string;
}

export interface AnalyticsRawLike {
  path: string;
  count: number;
  updatedAt: string;
}

export interface AnalyticsRawResponse {
  meta: AnalyticsRawMeta;
  journeyEvents: AnalyticsRawJourneyEvent[];
  intakeEvents: AnalyticsRawIntakeEvent[];
  assistantRuns: AnalyticsRawAssistantRun[];
  clues: AnalyticsRawClue[];
  searchMisses: AnalyticsRawSearchMiss[];
  feedbacks: AnalyticsRawFeedback[];
  likes: AnalyticsRawLike[];
}
