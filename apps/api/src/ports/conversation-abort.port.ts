import { Injectable } from '@nestjs/common';

export const CONVERSATION_ABORTER = Symbol('CONVERSATION_ABORTER');

export interface ConversationAbortPort {
  abortConversation(anonHash: string, placementKey: string, scopeSlug: string): void;
}

export type ConversationAbortHandler = (
  anonHash: string,
  placementKey: string,
  scopeSlug: string,
) => void;

@Injectable()
export class ConversationAbortRegistry implements ConversationAbortPort {
  private readonly handlers = new Set<ConversationAbortHandler>();

  register(handler: ConversationAbortHandler): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  abortConversation(anonHash: string, placementKey: string, scopeSlug: string): void {
    for (const handler of this.handlers) {
      handler(anonHash, placementKey, scopeSlug);
    }
  }
}
