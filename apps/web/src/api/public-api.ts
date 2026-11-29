/**
 * 公开站 API 门面：页/hooks 只依赖本模块，不直接拼 fetch。
 */
import type { ContentFeedbackSignal } from '../shared/content-feedback';
import {
  parseAssistantStreamEvent,
  parseIntakeStreamEvent,
  PUBLIC_API_ROUTES,
  type AssistantInteractionInput,
  type AssistantStreamAccepted,
  type AssistantStreamEvent,
  type AssistantStreamResult,
  type ContentFeedbackResult,
  type IntakePublicConfig,
  type IntakeResult,
  type IntakeStreamEvent,
  type LikeResult,
  type PublicAssistantStopStatus,
  type PublicConversationHistory,
  type PublicPlacementManifest,
} from '@walker/shared';
import { ApiError, publicRequest } from './http';
import { consumePostSse } from './sse-client';

export type {
  ContentFeedbackResult,
  ContentFeedbackSignal,
  IntakePublicConfig,
  IntakeResult,
  LikeResult,
};

export type IntakeStreamOptions = {
  body: string;
  source?: string;
  history?: Array<{ role: 'user' | 'assistant'; text: string }>;
  sessionId?: string | null;
  signal?: AbortSignal;
  onDelta: (delta: string) => void;
};

export interface AssistantCitationView {
  slug: string;
}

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
      // The SSE body can reach the browser before the server's response-finish
      // callback marks the message sent. Retry only this narrow race.
      await new Promise((resolve) => setTimeout(resolve, ACK_RETRY_BASE_DELAY_MS * (attempt + 1)));
    }
  }
}

export const publicApi = {
  assistantPlacement(placementKey: string, scopeSlug: string): Promise<PublicPlacementManifest> {
    return publicRequest<PublicPlacementManifest>(
      PUBLIC_API_ROUTES.assistantPlacement(placementKey, scopeSlug),
    );
  },

  assistantHistory(placementKey: string, scopeSlug: string): Promise<PublicConversationHistory> {
    return publicRequest<PublicConversationHistory>(
      PUBLIC_API_ROUTES.assistantHistory(placementKey, scopeSlug),
    );
  },

  assistantInteraction(input: AssistantInteractionInput): Promise<{ recorded: boolean; duplicate: boolean }> {
    return publicRequest(PUBLIC_API_ROUTES.assistantEvents, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  stopAssistant(placementKey: string, scopeSlug: string, messageId: string): Promise<PublicAssistantStopStatus> {
    return publicRequest<PublicAssistantStopStatus>(
      PUBLIC_API_ROUTES.assistantStop(placementKey, scopeSlug),
      { method: 'POST', body: JSON.stringify({ messageId }) },
    );
  },

  intake(
    body: string,
    options?:
      | string
      | {
          source?: string;
          history?: Array<{ role: 'user' | 'assistant'; text: string }>;
          sessionId?: string | null;
          signal?: AbortSignal;
        },
  ): Promise<IntakeResult> {
    const isLegacySource = typeof options === 'string';
    const source = isLegacySource ? options : (options?.source ?? 'tools-visitor');
    const history = !isLegacySource ? options?.history : undefined;
    const sessionId = !isLegacySource ? options?.sessionId : undefined;
    const signal = !isLegacySource ? options?.signal : undefined;
    return publicRequest<IntakeResult>(PUBLIC_API_ROUTES.intake, {
      method: 'POST',
      body: JSON.stringify({
        body,
        source,
        ...(history && history.length > 0 ? { history } : {}),
        ...(sessionId ? { sessionId } : {}),
      }),
      signal,
    });
  },

  intakeConfig(): Promise<IntakePublicConfig> {
    return publicRequest<IntakePublicConfig>(PUBLIC_API_ROUTES.intakeConfig);
  },

  /** 流式拆解下一步（SSE）：delta* → done | error；遇 404 自动回落一次性 /intake。 */
  async intakeStream({
    body,
    source = 'tools-visitor',
    history,
    sessionId,
    signal,
    onDelta,
  }: IntakeStreamOptions): Promise<IntakeResult> {
    return consumePostSse<IntakeStreamEvent, IntakeResult>({
      path: PUBLIC_API_ROUTES.intakeStream,
      body: {
        body,
        source,
        ...(history && history.length > 0 ? { history } : {}),
        ...(sessionId ? { sessionId } : {}),
      },
      signal,
      invalidFrameError: 'intake-stream-invalid-frame',
      parse: parseIntakeStreamEvent,
      onStatus: (status) =>
        status === 404
          ? publicApi.intake(body, { source, history, sessionId, signal })
          : undefined,
      onEvent: (event) => {
        if (event.type === 'delta') {
          onDelta(event.delta);
          return undefined;
        }
        if (event.type === 'done') return event.result;
        throw new ApiError(event.code, event.message);
      },
    });
  },

  assistant(
    body: string,
    sessionId?: string | null,
    source = 'assistant-panel',
  ): Promise<AssistantResult> {
    return publicRequest<AssistantResult>(PUBLIC_API_ROUTES.assistantAsk, {
      method: 'POST',
      body: JSON.stringify({ body, sessionId: sessionId ?? null, source }),
    }).then(async (result) => {
      if (result.conversationId) await acknowledgeWhenSent(result.messageId);
      return result;
    });
  },

  acknowledgeMessage(messageId: string): Promise<{ acknowledged: boolean; duplicate: boolean }> {
    return publicRequest(PUBLIC_API_ROUTES.assistantAck(messageId), { method: 'POST' });
  },

  /** 流式问答（SSE）：onText 增量回调；返回 done 终值；abort 信号支持停止。 */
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

  contentFeedback(input: {
    contentId: string;
    signal: ContentFeedbackSignal;
    note?: string;
  }): Promise<{ id: string; contentId: string; signal: string }> {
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
};
