import { assistantStreamEventId, type AssistantStreamEvent } from '@walker/shared/assistant';
import type { AssistantResult } from '../api/public-api';

export function makeAssistantResult(overrides: Partial<AssistantResult> = {}): AssistantResult {
  return {
    sessionId: 'sdk-session',
    answer: '回答。',
    citations: [{ slug: 'post-a' }],
    aiUsedFlag: true,
    elapsedMs: 30,
    requestId: 'request-1',
    messageId: 'message-1',
    attemptId: 'attempt-1',
    runId: null,
    conversationId: null,
    ...overrides,
  };
}

export function encodeSseFrames(events: ReadonlyArray<{ event: string; id?: string; data: unknown }>): string {
  return events
    .map((frame) => `${frame.id ? `id: ${frame.id}\n` : ''}event: ${frame.event}\ndata: ${JSON.stringify(frame.data)}\n\n`)
    .join('');
}

export function makeAssistantStreamSse(
  deltas: readonly string[],
  resultOverrides: Partial<AssistantResult> = {},
): Response {
  const result = makeAssistantResult(resultOverrides);
  const { requestId, messageId, attemptId, runId } = result;
  const events: AssistantStreamEvent[] = [
    { version: 2, type: 'accepted', eventId: assistantStreamEventId(messageId, 0), requestId, messageId, attemptId, runId: null, sequence: 0 },
    ...deltas.map((delta, i) => ({
      version: 2 as const,
      type: 'delta' as const,
      eventId: assistantStreamEventId(messageId, i + 1),
      requestId,
      messageId,
      attemptId,
      runId,
      sequence: i + 1,
      delta,
    })),
    { version: 2, type: 'done', eventId: assistantStreamEventId(messageId, deltas.length + 1), requestId, messageId, attemptId, runId, sequence: deltas.length + 1, result },
  ];
  return new Response(
    encodeSseFrames(events.map((e) => ({ id: e.eventId, event: e.type, data: e }))),
    { status: 200 },
  );
}
