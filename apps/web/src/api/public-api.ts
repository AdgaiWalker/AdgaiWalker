/**
 * 公开站 API 门面：页/hooks 只依赖本模块，不直接拼 fetch。
 */
import {
  parseAssistantStreamEvent,
  type AssistantInteractionInput,
  type AssistantStreamAccepted,
  type AssistantStreamEvent,
  type AssistantStreamResult,
  type IntelligentUiBlock,
  type PublicAssistantStopStatus,
  type PublicConversationHistory,
  type PublicPlacementManifest,
} from '@walker/shared/assistant';
import {
  parseIntakeStreamEvent,
  PUBLIC_API_ROUTES,
  type ContentFeedbackResult,
  type IntakeResult,
  type IntakeStreamEvent,
  type LikeResult,
} from '@walker/shared/ops';
import { ApiError, publicRequest } from './http';
import { consumePostSse } from './sse-client';

export type ContentFeedbackSignal = 'useful' | 'needs-more' | 'outdated';

export type { ContentFeedbackResult, IntakeResult, LikeResult };

export type IntakeConfigResult = {
  guestQuota: number;
  authenticatedQuota?: number;
  quotaMinLength: number;
  maxBodyLength?: number;
  rateLimit: number;
  rateWindowMinutes: number;
  turnstileSiteKey?: string | null;
  cuspnowIssuer?: string | null;
  cuspnowClientId?: string | null;
  clubOrigin?: string | null;
};

export type IntakeStreamOptions = {
  body: string;
  source?: string;
  history?: Array<{ role: 'user' | 'assistant'; text: string }>;
  sessionId?: string | null;
  visitId?: string | null;
  clientRequestId?: string | null;
  turnstileToken?: string | null;
  accessToken?: string | null;
  signal?: AbortSignal;
  onDelta: (delta: string) => void;
  onStatus?: (text: string) => void;
  onUiBlock?: (block: IntelligentUiBlock) => void;
  onUiRetract?: (id: string) => void;
};

export interface AssistantResult extends AssistantStreamResult {}

export type AssistantRequestContext = {
  placementKey?: string;
  scopeSlug?: string;
  conversationId?: string | null;
  requestKey?: string;
  memberKey?: string | null;
  deploymentGeneration?: number | null;
};

export type AssistantStreamOptions = {
  body: string;
  sessionId: string | null;
  onText: (delta: string) => void;
  signal?: AbortSignal;
  source?: string;
  context?: AssistantRequestContext;
  onAccepted?: (event: AssistantStreamAccepted) => void;
};

const ACK_MAX_ATTEMPTS = 5;
const ACK_RETRY_BASE_DELAY_MS = 40;

async function acknowledgeWhenSent(messageId: string): Promise<void> {
  for (let attempt = 0; attempt < ACK_MAX_ATTEMPTS; attempt += 1) {
    try {
      await publicApi.acknowledgeMessage(messageId);
      return;
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== 'assistant-message-not-sent' || attempt === ACK_MAX_ATTEMPTS - 1) return;
      await new Promise((resolve) => setTimeout(resolve, ACK_RETRY_BASE_DELAY_MS * (attempt + 1)));
    }
  }
}

export const publicApi = {
  assistantPlacement(placementKey: string, scopeSlug: string): Promise<PublicPlacementManifest> {
    return publicRequest<PublicPlacementManifest>(PUBLIC_API_ROUTES.assistantPlacement(placementKey, scopeSlug));
  },

  assistantHistory(placementKey: string, scopeSlug: string): Promise<PublicConversationHistory> {
    return publicRequest<PublicConversationHistory>(PUBLIC_API_ROUTES.assistantHistory(placementKey, scopeSlug));
  },

  assistantInteraction(input: AssistantInteractionInput): Promise<{ recorded: boolean; duplicate: boolean }> {
    return publicRequest(PUBLIC_API_ROUTES.assistantEvents, { method: 'POST', body: JSON.stringify(input) });
  },

  stopAssistant(placementKey: string, scopeSlug: string, messageId: string): Promise<PublicAssistantStopStatus> {
    return publicRequest<PublicAssistantStopStatus>(
      PUBLIC_API_ROUTES.assistantStop(placementKey, scopeSlug),
      { method: 'POST', body: JSON.stringify({ messageId }) },
    );
  },

  intakeConfig(): Promise<IntakeConfigResult> {
    return publicRequest<IntakeConfigResult>(PUBLIC_API_ROUTES.intakeConfig);
  },

  intake(
    body: string,
    options?: {
      source?: string;
      history?: Array<{ role: 'user' | 'assistant'; text: string }>;
      sessionId?: string | null;
      visitId?: string | null;
      clientRequestId?: string | null;
      turnstileToken?: string | null;
      accessToken?: string | null;
      signal?: AbortSignal;
    },
  ): Promise<IntakeResult> {
    const source = options?.source ?? 'tools-visitor';
    return publicRequest<IntakeResult>(PUBLIC_API_ROUTES.intake, {
      method: 'POST',
      headers: options?.accessToken ? { Authorization: `Bearer ${options.accessToken}` } : undefined,
      body: JSON.stringify({
        body,
        source,
        ...(options?.history?.length ? { history: options.history } : {}),
        ...(options?.sessionId ? { sessionId: options.sessionId } : {}),
        ...(options?.visitId ? { visitId: options.visitId } : {}),
        ...(options?.clientRequestId ? { clientRequestId: options.clientRequestId } : {}),
        ...(options?.turnstileToken ? { 'cf-turnstile-response': options.turnstileToken } : {}),
      }),
      signal: options?.signal,
    });
  },

  async intakeStream({
    body,
    source = 'tools-visitor',
    history,
    sessionId,
    visitId,
    clientRequestId,
    turnstileToken,
    accessToken,
    signal,
    onDelta,
    onStatus,
    onUiBlock,
    onUiRetract,
  }: IntakeStreamOptions): Promise<IntakeResult> {
    return consumePostSse<IntakeStreamEvent, IntakeResult>({
      path: PUBLIC_API_ROUTES.intakeStream,
      headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined,
      body: {
        body,
        source,
        ...(history && history.length > 0 ? { history } : {}),
        ...(sessionId ? { sessionId } : {}),
        ...(visitId ? { visitId } : {}),
        ...(clientRequestId ? { clientRequestId } : {}),
        ...(turnstileToken ? { 'cf-turnstile-response': turnstileToken } : {}),
      },
      signal,
      invalidFrameError: 'intake-stream-invalid-frame',
      parse: parseIntakeStreamEvent,
      onStatus: (status) =>
        status === 404
          ? publicApi.intake(body, { source, history, sessionId, visitId, clientRequestId, turnstileToken, accessToken, signal })
          : undefined,
      onEvent: (event) => {
        if (event.type === 'status') {
          onStatus?.(event.text);
          return undefined;
        }
        if (event.type === 'ui') {
          onUiBlock?.(event.block);
          return undefined;
        }
        if (event.type === 'ui-retract') {
          onUiRetract?.(event.id);
          return undefined;
        }
        if (event.type === 'delta') {
          onDelta(event.delta);
          return undefined;
        }
        if (event.type === 'done') return event.result;
        throw new ApiError(event.code, event.message);
      },
    });
  },

  acknowledgeMessage(messageId: string): Promise<{ acknowledged: boolean; duplicate: boolean }> {
    return publicRequest(PUBLIC_API_ROUTES.assistantAck(messageId), { method: 'POST' });
  },

  async assistantStream({
    body,
    sessionId,
    onText,
    signal,
    source = 'assistant-stream',
    context,
    onAccepted,
  }: AssistantStreamOptions): Promise<AssistantResult> {
    const done = await consumePostSse<AssistantStreamEvent, AssistantResult>({
      path: PUBLIC_API_ROUTES.assistantStream,
      body: { body, sessionId, source, ...context },
      signal,
      invalidFrameError: 'assistant-stream-invalid-frame',
      parse: parseAssistantStreamEvent,
      onEvent: (event) => {
        if (event.type === 'accepted') {
          onAccepted?.(event);
          return undefined;
        }
        if (event.type === 'delta') {
          onText(event.delta);
          return undefined;
        }
        if (event.type === 'done') return event.result;
        throw new ApiError(event.code, event.message);
      },
    });
    if (done.conversationId) await acknowledgeWhenSent(done.messageId);
    return done;
  },

  getLikeCount(path: string): Promise<LikeResult> {
    return publicRequest<LikeResult>(PUBLIC_API_ROUTES.likes(path));
  },

  like(path: string): Promise<LikeResult> {
    return publicRequest<LikeResult>(PUBLIC_API_ROUTES.likes(), {
      method: 'POST',
      body: JSON.stringify({ path }),
    });
  },

  contentFeedback(input: { contentId: string; signal: ContentFeedbackSignal; note?: string }): Promise<{ id: string; contentId: string; signal: string }> {
    return publicRequest(PUBLIC_API_ROUTES.contentFeedback, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  searchMiss(query: string): Promise<{ ok: true }> {
    return publicRequest(PUBLIC_API_ROUTES.searchEvents, {
      method: 'POST',
      body: JSON.stringify({ query, hadResults: false }),
    });
  },

  async deployedVersion(): Promise<string | null> {
    const res = await fetch('/version.json', { cache: 'no-store' });
    if (!res.ok) return null;
    const data = (await res.json()) as { version?: unknown };
    return typeof data.version === 'string' && data.version.trim() ? data.version.trim() : null;
  },
};
