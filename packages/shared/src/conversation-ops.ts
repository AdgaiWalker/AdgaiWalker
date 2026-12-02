import type { MessageDelivery } from './conversation.js';

export type ConversationLogAgent = {
  agentId: string;
  agentName: string;
  revision: number;
};

export type ConversationLogListItem = {
  conversationId: string;
  placementKey: string;
  contentSlug: string;
  createdAt: string;
  lastActivityAt: string;
  turnCount: number;
  latestQuestion: string | null;
  latestDelivery: MessageDelivery | null;
  latestRunState: string | null;
  participants: ConversationLogAgent[];
};

export type ConversationLogPage = {
  items: ConversationLogListItem[];
  nextCursor: string | null;
  limit: 50 | 100;
};

export type ConversationLogRunEvent = {
  seq: number;
  kind: string;
  text: string | null;
  tokensIn: number | null;
  tokensOut: number | null;
  createdAt: string;
};

export type ConversationLogRun = {
  id: string;
  state: string;
  kind: string;
  createdAt: string;
  stopReason: string | null;
  tokensIn: number | null;
  tokensOut: number | null;
  elapsedMs: number | null;
  events: ConversationLogRunEvent[];
};

export type ConversationLogAttempt = {
  id: string;
  state: string;
  createdAt: string;
  agent: ConversationLogAgent & { revisionId: string; modelId: string } | null;
  run: ConversationLogRun | null;
};

export type ConversationLogMessage = {
  id: string;
  role: 'visitor' | 'assistant';
  body: string;
  delivery: MessageDelivery;
  createdAt: string;
  citations: string[] | null;
  aiUsedFlag: boolean | null;
  degradeReason: string | null;
};

export type ConversationLogTurn = {
  id: string;
  seq: number;
  createdAt: string;
  messages: ConversationLogMessage[];
  attempts: ConversationLogAttempt[];
};

export type ConversationLogInteraction = {
  id: string;
  at: string;
  featureKey: string;
  event: string;
  failCode: string | null;
  props: Record<string, unknown> | null;
};

export type ConversationLogDetail = {
  conversationId: string;
  placementKey: string;
  contentSlug: string;
  createdAt: string;
  lastActivityAt: string;
  turns: ConversationLogTurn[];
  interactions: ConversationLogInteraction[];
};

export type ConversationExportFormat = 'csv' | 'json';
export type ConversationExportState = 'QUEUED' | 'PROCESSING' | 'READY' | 'FAILED' | 'REVOKED' | 'EXPIRED';
export type ConversationExportFilters = {
  from: string | null;
  to: string | null;
  contentSlug: string | null;
  placementKey: string | null;
  agentId: string | null;
  runState: string | null;
  keyword: string | null;
};
export type ConversationExportJobView = {
  id: string;
  format: ConversationExportFormat;
  state: ConversationExportState;
  filters: ConversationExportFilters;
  snapshotAt: string;
  retentionCutoff: string;
  expiresAt: string;
  rowCount: number;
  errorCode: string | null;
  downloadPath: string | null;
  fields: string[];
};
