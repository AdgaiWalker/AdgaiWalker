export const RIVER_EMBED_PROTOCOL_VERSION = 'river-embed/v1' as const;

export type RiverEmbedCapability = 'edit' | 'ingest' | 'pr';

export type RiverEmbedMessage =
  | {
      protocol: typeof RIVER_EMBED_PROTOCOL_VERSION;
      type: 'river:ready';
      riverId: string;
      capabilities: RiverEmbedCapability[];
    }
  | {
      protocol: typeof RIVER_EMBED_PROTOCOL_VERSION;
      type: 'stream:init';
      streamId: string;
      manifestUrl: string;
      locale: string;
      theme: 'light' | 'dark';
    }
  | {
      protocol: typeof RIVER_EMBED_PROTOCOL_VERSION;
      type: 'stream:handoff';
      slug: string;
      title: string;
      portableMarkdown: string;
      sourcePublic: boolean;
      lang: string;
      sha256?: string;
    }
  | {
      protocol: typeof RIVER_EMBED_PROTOCOL_VERSION;
      type: 'river:synced';
      riverId: string;
      slug: string;
      doc: string;
      url: string;
      groupPath: string[];
      mode: 'commit' | 'pr';
      prUrl?: string;
    }
  | {
      protocol: typeof RIVER_EMBED_PROTOCOL_VERSION;
      type: 'river:error';
      code: string;
      message: string;
    };

export interface ConnectedRiverConfig {
  id: string;
  name: string;
  origin: string;
  studioOrigin: string;
  embedUrl: string;
  mode: 'studio' | 'legacy';
}

const VALID_TYPES = new Set([
  'river:ready',
  'stream:init',
  'stream:handoff',
  'river:synced',
  'river:error',
]);

export function isValidRiverEmbedMessage(value: unknown): value is RiverEmbedMessage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  if (obj.protocol !== RIVER_EMBED_PROTOCOL_VERSION) return false;
  if (typeof obj.type !== 'string' || !VALID_TYPES.has(obj.type)) return false;
  return true;
}
