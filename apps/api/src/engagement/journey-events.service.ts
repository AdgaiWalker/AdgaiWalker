import { Inject, Injectable } from '@nestjs/common';
import { isRecord, redactSensitiveText } from '@walker/shared/guards';
import {
  isJourneyActName,
  isJourneyEventType,
  isJourneySurface,
  JOURNEY_MAX_BATCH,
  JOURNEY_MAX_PROPS_BYTES,
  JOURNEY_MAX_SCROLL_POINTS,
  RATE_LIMITS,
  type JourneyAtomicEventInput,
  type JourneyBatchRequest,
  type JourneyBatchResponse,
  type JourneyEventType,
} from '@walker/shared/ops';
import { hashAnonId } from '../auth/anon-cookie';
import { newId } from '../common/crypto';
import { rateLimited, storageUnavailable, validationError } from '../common/http-error';
import { InMemoryRateLimiter } from '../adapters/memory-rate-limit.adapter';
import { PrismaAdapter } from '../adapters/prisma.adapter';
import { PrismaFeatureEventAdapter } from '../adapters/prisma-feature-event.adapter';

const VISIT_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;
const EVENT_ID_RE = /^[a-zA-Z0-9_.:-]{8,80}$/;
const SHORT_TOKEN_RE = /^[a-zA-Z0-9_.:-]{1,80}$/;
const BOT_UA_RE =
  /bot|crawl|spider|slurp|bingpreview|facebookexternalhit|headlesschrome|lighthouse|curl|wget|python-requests/i;

function isBotUserAgent(userAgent: string | undefined): boolean {
  if (!userAgent) return false;
  return BOT_UA_RE.test(userAgent);
}

function validatePath(value: unknown, fieldName: string): string {
  if (
    typeof value !== 'string' ||
    !value.startsWith('/') ||
    value.length < 1 ||
    value.length > 256 ||
    /[\r\n\0]/.test(value)
  ) {
    throw validationError(`invalid-${fieldName}`);
  }
  return value;
}

function optionalFiniteNonNegativeNumber(
  value: unknown,
  fieldName: string,
): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw validationError(`invalid-${fieldName}`);
  }
  return Math.round(value);
}

function optionalBoundedString(
  value: unknown,
  maxLen: number,
  fieldName: string,
): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string' || /[\r\n\0]/.test(value) || value.length > maxLen) {
    throw validationError(`invalid-${fieldName}`);
  }
  return value;
}

function sanitizeErrorMessage(raw: string): string {
  const withoutQueries = raw.replace(/(https?:\/\/[^\s?#]+)\?[^\s#]*/gi, '$1');
  const redacted = redactSensitiveText(withoutQueries).text;
  return redacted.replace(/[\r\n\0]+/g, ' ').trim().slice(0, 240);
}

function sanitizeErrorSource(raw: string): string {
  const trimmed = raw.trim();
  try {
    if (/^https?:\/\//i.test(trimmed)) {
      return new URL(trimmed).pathname.slice(0, 128);
    }
  } catch {
    // Fallback to raw strip
  }
  return trimmed.split('?')[0].split('#')[0].slice(0, 128);
}

function sanitizeEventProps(
  type: JourneyEventType,
  rawProps: Record<string, unknown>,
  eventPath: string,
): Record<string, unknown> {
  switch (type) {
    case 'perf': {
      const out: Record<string, unknown> = {};
      const dnsMs = optionalFiniteNonNegativeNumber(rawProps.dnsMs, 'perf-dnsMs');
      const tlsMs = optionalFiniteNonNegativeNumber(rawProps.tlsMs, 'perf-tlsMs');
      const ttfbMs = optionalFiniteNonNegativeNumber(rawProps.ttfbMs, 'perf-ttfbMs');
      const domReadyMs = optionalFiniteNonNegativeNumber(rawProps.domReadyMs, 'perf-domReadyMs');
      const lcpMs = optionalFiniteNonNegativeNumber(rawProps.lcpMs, 'perf-lcpMs');
      if (dnsMs !== undefined) out.dnsMs = dnsMs;
      if (tlsMs !== undefined) out.tlsMs = tlsMs;
      if (ttfbMs !== undefined) out.ttfbMs = ttfbMs;
      if (domReadyMs !== undefined) out.domReadyMs = domReadyMs;
      if (lcpMs !== undefined) out.lcpMs = lcpMs;

      if (rawProps.viewport !== undefined) {
        if (rawProps.viewport !== 'mobile' && rawProps.viewport !== 'desktop') {
          throw validationError('invalid-perf-viewport');
        }
        out.viewport = rawProps.viewport;
      }

      if (rawProps.inAppBrowser !== undefined) {
        if (
          rawProps.inAppBrowser !== 'wechat' &&
          rawProps.inAppBrowser !== 'x' &&
          rawProps.inAppBrowser !== 'other' &&
          rawProps.inAppBrowser !== 'none'
        ) {
          throw validationError('invalid-perf-inAppBrowser');
        }
        out.inAppBrowser = rawProps.inAppBrowser;
      }

      const referrerHost = optionalBoundedString(rawProps.referrerHost, 128, 'perf-referrerHost');
      if (referrerHost !== undefined) out.referrerHost = referrerHost;

      const utmSource = optionalBoundedString(rawProps.utmSource, 64, 'perf-utmSource');
      const utmMedium = optionalBoundedString(rawProps.utmMedium, 64, 'perf-utmMedium');
      const utmCampaign = optionalBoundedString(rawProps.utmCampaign, 64, 'perf-utmCampaign');
      if (utmSource !== undefined) out.utmSource = utmSource;
      if (utmMedium !== undefined) out.utmMedium = utmMedium;
      if (utmCampaign !== undefined) out.utmCampaign = utmCampaign;
      return out;
    }

    case 'nav': {
      const navPath =
        rawProps.path === undefined ? eventPath : validatePath(rawProps.path, 'nav-path');
      let fromPath: string | null = null;
      if (rawProps.fromPath !== undefined && rawProps.fromPath !== null) {
        fromPath = validatePath(rawProps.fromPath, 'nav-fromPath');
      }
      return { path: navPath, fromPath };
    }

    case 'vis': {
      if (rawProps.state !== 'visible' && rawProps.state !== 'hidden') {
        throw validationError('invalid-vis-state');
      }
      const out: Record<string, unknown> = { state: rawProps.state };
      if (rawProps.reason !== undefined && rawProps.reason !== null) {
        if (rawProps.reason !== 'visibilitychange' && rawProps.reason !== 'pagehide') {
          throw validationError('invalid-vis-reason');
        }
        out.reason = rawProps.reason;
      }
      return out;
    }

    case 'scroll': {
      if (
        !Array.isArray(rawProps.points) ||
        rawProps.points.length < 1 ||
        rawProps.points.length > JOURNEY_MAX_SCROLL_POINTS
      ) {
        throw validationError('invalid-scroll-points');
      }
      const points: Array<[number, number]> = rawProps.points.map((pt) => {
        if (!Array.isArray(pt) || pt.length !== 2) {
          throw validationError('invalid-scroll-point');
        }
        const [offsetMs, scrollPct] = pt;
        if (
          typeof offsetMs !== 'number' ||
          !Number.isFinite(offsetMs) ||
          offsetMs < 0 ||
          typeof scrollPct !== 'number' ||
          !Number.isFinite(scrollPct) ||
          scrollPct < 0 ||
          scrollPct > 100
        ) {
          throw validationError('invalid-scroll-point-values');
        }
        return [Math.round(offsetMs), Math.round(scrollPct)];
      });
      return { points };
    }

    case 'act': {
      if (!isJourneyActName(rawProps.action)) {
        throw validationError('invalid-act-action');
      }
      const out: Record<string, unknown> = { action: rawProps.action };
      if (rawProps.surface !== undefined && rawProps.surface !== null) {
        if (!isJourneySurface(rawProps.surface)) {
          throw validationError('invalid-act-surface');
        }
        out.surface = rawProps.surface;
      }
      if (rawProps.target !== undefined && rawProps.target !== null) {
        if (typeof rawProps.target !== 'string' || /[\r\n\0]/.test(rawProps.target)) {
          throw validationError('invalid-act-target');
        }
        const cleanTarget = redactSensitiveText(rawProps.target).text.trim();
        if (cleanTarget.length > 256) {
          throw validationError('invalid-act-target-length');
        }
        out.target = cleanTarget;
      }
      if (rawProps.clientRequestId !== undefined && rawProps.clientRequestId !== null) {
        if (
          typeof rawProps.clientRequestId !== 'string' ||
          !SHORT_TOKEN_RE.test(rawProps.clientRequestId)
        ) {
          throw validationError('invalid-act-clientRequestId');
        }
        out.clientRequestId = rawProps.clientRequestId;
      }
      const slug = optionalBoundedString(rawProps.slug, 128, 'act-slug');
      const label = optionalBoundedString(rawProps.label, 128, 'act-label');
      if (slug !== undefined) out.slug = slug;
      if (label !== undefined) {
        out.label = typeof label === 'string' ? redactSensitiveText(label).text : label;
      }
      return out;
    }

    case 'err': {
      if (rawProps.kind !== 'onerror' && rawProps.kind !== 'unhandledrejection') {
        throw validationError('invalid-err-kind');
      }
      if (typeof rawProps.message !== 'string' || !rawProps.message.trim()) {
        throw validationError('invalid-err-message');
      }
      const out: Record<string, unknown> = {
        kind: rawProps.kind,
        message: sanitizeErrorMessage(rawProps.message),
      };
      if (rawProps.source !== undefined && rawProps.source !== null) {
        if (typeof rawProps.source !== 'string') {
          throw validationError('invalid-err-source');
        }
        out.source = sanitizeErrorSource(rawProps.source);
      }
      if (rawProps.line !== undefined && rawProps.line !== null) {
        if (typeof rawProps.line !== 'number' || !Number.isInteger(rawProps.line) || rawProps.line < 0) {
          throw validationError('invalid-err-line');
        }
        out.line = rawProps.line;
      }
      if (rawProps.col !== undefined && rawProps.col !== null) {
        if (typeof rawProps.col !== 'number' || !Number.isInteger(rawProps.col) || rawProps.col < 0) {
          throw validationError('invalid-err-col');
        }
        out.col = rawProps.col;
      }
      return out;
    }
  }
}

function parseJourneyBatch(raw: unknown): JourneyBatchRequest {
  if (!isRecord(raw)) {
    throw validationError('invalid-journey-batch');
  }
  if (typeof raw.visitId !== 'string' || !VISIT_ID_RE.test(raw.visitId)) {
    throw validationError('invalid-visit-id');
  }
  if (raw.debug !== undefined && typeof raw.debug !== 'boolean') {
    throw validationError('invalid-debug-flag');
  }
  if (
    !Array.isArray(raw.events) ||
    raw.events.length < 1 ||
    raw.events.length > JOURNEY_MAX_BATCH
  ) {
    throw validationError('invalid-journey-events-batch');
  }

  const events: JourneyAtomicEventInput[] = raw.events.map((item) => {
    if (!isRecord(item)) {
      throw validationError('invalid-journey-event');
    }
    if (typeof item.eventId !== 'string' || !EVENT_ID_RE.test(item.eventId)) {
      throw validationError('invalid-event-id');
    }
    if (!isJourneyEventType(item.type)) {
      throw validationError('invalid-event-type');
    }
    if (
      typeof item.clientTs !== 'number' ||
      !Number.isFinite(item.clientTs) ||
      item.clientTs <= 0
    ) {
      throw validationError('invalid-client-ts');
    }
    const eventPath = validatePath(item.path, 'event-path');
    if (!isRecord(item.props)) {
      throw validationError('invalid-event-props');
    }
    const serializedBytes = Buffer.byteLength(JSON.stringify(item.props), 'utf8');
    if (serializedBytes > JOURNEY_MAX_PROPS_BYTES) {
      throw validationError('event-props-too-large');
    }
    const sanitizedProps = sanitizeEventProps(item.type, item.props, eventPath);
    return {
      eventId: item.eventId,
      type: item.type,
      clientTs: Math.round(item.clientTs),
      path: eventPath,
      props: sanitizedProps,
    };
  });

  return {
    visitId: raw.visitId,
    ...(raw.debug === true ? { debug: true } : {}),
    events,
  };
}

@Injectable()
export class JourneyEventsService {
  constructor(
    @Inject(PrismaAdapter) private readonly prisma: PrismaAdapter,
    @Inject(PrismaFeatureEventAdapter) private readonly events: PrismaFeatureEventAdapter,
    @Inject(InMemoryRateLimiter) private readonly rateLimit: InMemoryRateLimiter,
  ) {}

  async ingest(input: {
    anonId: string;
    ipKey: string;
    userAgent?: string;
    body: unknown;
  }): Promise<JourneyBatchResponse> {
    const batch = parseJourneyBatch(input.body);
    const anonIdHash = hashAnonId(input.anonId);

    if (
      !this.rateLimit.consume(
        `journey:ip:${input.ipKey}`,
        RATE_LIMITS.journeyPerWindow,
        RATE_LIMITS.windowSeconds,
      ) ||
      !this.rateLimit.consume(
        `journey:anon:${anonIdHash}`,
        RATE_LIMITS.journeyPerWindow,
        RATE_LIMITS.windowSeconds,
      )
    ) {
      throw rateLimited();
    }

    if (isBotUserAgent(input.userAgent) && batch.debug !== true) {
      return {
        recorded: 0,
        duplicates: 0,
        dropped: batch.events.length,
        botFiltered: true,
      };
    }

    if (!this.prisma.isWritable()) {
      throw storageUnavailable();
    }

    const isDebug = batch.debug === true;
    const records = batch.events.map((event) => ({
      id: newId(),
      eventId: event.eventId,
      featureKey: 'journey.raw',
      event: event.type,
      actorType: 'guest' as const,
      failCode: null,
      conversationId: null,
      props: {
        ...event.props,
        visitId: batch.visitId,
        anonIdHash,
        clientTs: event.clientTs,
        path: event.path,
        ...(isDebug ? { debug: true } : {}),
      },
    }));

    return this.events.recordIdempotentBatch(records);
  }
}
