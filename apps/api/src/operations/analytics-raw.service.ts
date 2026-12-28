import { Inject, Injectable } from '@nestjs/common';
import { isRecord } from '@walker/shared/guards';
import type {
  AnalyticsRawAssistantRun,
  AnalyticsRawCitation,
  AnalyticsRawClue,
  AnalyticsRawFeedback,
  AnalyticsRawIntakeEvent,
  AnalyticsRawJourneyEvent,
  AnalyticsRawLike,
  AnalyticsRawResponse,
  AnalyticsRawSearchMiss,
} from '@walker/shared/ops';
import { hashAnonId } from '../auth/anon-cookie';
import { validationError } from '../common/http-error';
import { PrismaAdapter } from '../adapters/prisma.adapter';

const DEFAULT_DAYS = 14;
const MAX_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1_000;
const ISO_TIMESTAMP_RE =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/;

export interface AnalyticsRawWindowQuery {
  from: Date;
  to: Date;
  days: number | null;
  includeDebug: boolean;
}

function parseIsoTimestamp(raw: string, fieldName: string): Date {
  const trimmed = raw.trim();
  if (!ISO_TIMESTAMP_RE.test(trimmed)) {
    throw validationError(`invalid-${fieldName}`);
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    throw validationError(`invalid-${fieldName}`);
  }
  return parsed;
}

function parseIncludeDebug(raw: string | undefined): boolean {
  if (raw === undefined || raw === '') return false;
  if (raw === '1' || raw === 'true') return true;
  if (raw === '0' || raw === 'false') return false;
  throw validationError('invalid-includeDebug');
}

export function parseAnalyticsRawQuery(query: {
  days?: string;
  from?: string;
  to?: string;
  includeDebug?: string;
}): AnalyticsRawWindowQuery {
  const hasDays = query.days !== undefined && query.days !== '';
  const hasFrom = query.from !== undefined && query.from !== '';
  const hasTo = query.to !== undefined && query.to !== '';

  if (query.days === '') {
    throw validationError('invalid-days');
  }
  if (query.from === '') {
    throw validationError('invalid-from');
  }
  if (query.to === '') {
    throw validationError('invalid-to');
  }

  if (hasDays && (hasFrom || hasTo)) {
    throw validationError('cannot-mix-days-and-from-to');
  }

  const includeDebug = parseIncludeDebug(query.includeDebug);
  const now = new Date();

  if (hasFrom || hasTo) {
    const to = hasTo ? parseIsoTimestamp(query.to!, 'to') : now;
    const from = hasFrom
      ? parseIsoTimestamp(query.from!, 'from')
      : new Date(to.getTime() - DEFAULT_DAYS * DAY_MS);

    if (from.getTime() > to.getTime()) {
      throw validationError('invalid-window-order');
    }
    if (to.getTime() - from.getTime() > MAX_DAYS * DAY_MS) {
      throw validationError('window-exceeds-90-days');
    }
    return { from, to, days: null, includeDebug };
  }

  let days = DEFAULT_DAYS;
  if (hasDays) {
    const trimmedDays = query.days!.trim();
    if (!/^\d+$/.test(trimmedDays)) {
      throw validationError('invalid-days');
    }
    const parsed = Number(trimmedDays);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_DAYS) {
      throw validationError('invalid-days');
    }
    days = parsed;
  }

  const to = now;
  const from = new Date(to.getTime() - days * DAY_MS);
  return { from, to, days, includeDebug };
}

function parseCitations(raw: string): AnalyticsRawCitation[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: AnalyticsRawCitation[] = [];
    for (const item of parsed) {
      if (typeof item === 'string') {
        out.push(item);
      } else if (isRecord(item) && typeof item.slug === 'string') {
        out.push(
          typeof item.title === 'string'
            ? { slug: item.slug, title: item.title }
            : { slug: item.slug },
        );
      }
    }
    return out;
  } catch {
    return [];
  }
}

function toPropsRecord(raw: unknown): Record<string, unknown> | null {
  return isRecord(raw) ? raw : null;
}

@Injectable()
export class AnalyticsRawService {
  constructor(@Inject(PrismaAdapter) private readonly prisma: PrismaAdapter) {}

  async exportRaw(windowQuery: AnalyticsRawWindowQuery): Promise<AnalyticsRawResponse> {
    const db = this.prisma.requireClient();
    const atWindow = { gte: windowQuery.from, lte: windowQuery.to };
    const createdWindow = { gte: windowQuery.from, lte: windowQuery.to };

    const [
      rawJourneyRows,
      rawIntakeRows,
      rawAssistantRuns,
      rawClues,
      rawSearchMisses,
      rawFeedbacks,
      rawLikes,
    ] = await Promise.all([
      db.featureEvent.findMany({
        where: { featureKey: 'journey.raw', at: atWindow },
        orderBy: [{ at: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          eventId: true,
          at: true,
          receivedAt: true,
          event: true,
          props: true,
        },
      }),
      db.featureEvent.findMany({
        where: { featureKey: 'match.intake', at: atWindow },
        orderBy: [{ at: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          eventId: true,
          at: true,
          receivedAt: true,
          event: true,
          failCode: true,
          props: true,
        },
      }),
      db.assistantRun.findMany({
        where: { createdAt: createdWindow },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          sessionId: true,
          question: true,
          answer: true,
          citations: true,
          aiUsedFlag: true,
          elapsedMs: true,
          source: true,
          tokensIn: true,
          tokensOut: true,
          cacheReadTokens: true,
          firstChunkMs: true,
          queueWaitMs: true,
          degradeReason: true,
          anonIdHash: true,
          createdAt: true,
        },
      }),
      db.clue.findMany({
        where: { createdAt: createdWindow },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          body: true,
          source: true,
          poolStatus: true,
          anonId: true,
          createdAt: true,
        },
      }),
      db.searchMiss.findMany({
        where: { createdAt: createdWindow },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          query: true,
          createdAt: true,
        },
      }),
      db.contentFeedback.findMany({
        where: { createdAt: createdWindow },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          contentId: true,
          signal: true,
          note: true,
          source: true,
          createdAt: true,
        },
      }),
      db.likeCounter.findMany({
        orderBy: { path: 'asc' },
        select: {
          path: true,
          count: true,
          updatedAt: true,
        },
      }),
    ]);

    let journeyEventsDebugExcluded = 0;
    const journeyEvents: AnalyticsRawJourneyEvent[] = [];
    for (const row of rawJourneyRows) {
      const props = toPropsRecord(row.props);
      if (!windowQuery.includeDebug && props?.debug === true) {
        journeyEventsDebugExcluded += 1;
        continue;
      }
      journeyEvents.push({
        id: row.id,
        eventId: row.eventId,
        at: row.at.toISOString(),
        receivedAt: row.receivedAt.toISOString(),
        event: row.event,
        props,
      });
    }

    const intakeEvents: AnalyticsRawIntakeEvent[] = rawIntakeRows.map((row) => ({
      id: row.id,
      eventId: row.eventId,
      at: row.at.toISOString(),
      receivedAt: row.receivedAt.toISOString(),
      event: row.event,
      failCode: row.failCode,
      props: toPropsRecord(row.props),
    }));

    const assistantRuns: AnalyticsRawAssistantRun[] = rawAssistantRuns.map((row) => ({
      id: row.id,
      sessionId: row.sessionId,
      question: row.question,
      answer: row.answer,
      citations: parseCitations(row.citations),
      aiUsedFlag: row.aiUsedFlag,
      elapsedMs: row.elapsedMs,
      source: row.source,
      tokensIn: row.tokensIn,
      tokensOut: row.tokensOut,
      cacheReadTokens: row.cacheReadTokens,
      firstChunkMs: row.firstChunkMs,
      queueWaitMs: row.queueWaitMs,
      degradeReason: row.degradeReason,
      anonIdHash: row.anonIdHash,
      createdAt: row.createdAt.toISOString(),
    }));

    const clues: AnalyticsRawClue[] = rawClues.map((row) => ({
      id: row.id,
      body: row.body,
      source: row.source,
      poolStatus: row.poolStatus,
      anonIdHash: row.anonId ? hashAnonId(row.anonId) : null,
      createdAt: row.createdAt.toISOString(),
    }));

    const searchMisses: AnalyticsRawSearchMiss[] = rawSearchMisses.map((row) => ({
      id: row.id,
      query: row.query,
      createdAt: row.createdAt.toISOString(),
    }));

    const feedbacks: AnalyticsRawFeedback[] = rawFeedbacks.map((row) => ({
      id: row.id,
      contentId: row.contentId,
      signal: row.signal,
      note: row.note,
      source: row.source,
      createdAt: row.createdAt.toISOString(),
    }));

    const likes: AnalyticsRawLike[] = rawLikes.map((row) => ({
      path: row.path,
      count: row.count,
      updatedAt: row.updatedAt.toISOString(),
    }));

    return {
      meta: {
        exportedAt: new Date().toISOString(),
        buildVersion: process.env.WALKER_BUILD_VERSION?.trim() || null,
        window: {
          from: windowQuery.from.toISOString(),
          to: windowQuery.to.toISOString(),
          days: windowQuery.days,
        },
        includeDebug: windowQuery.includeDebug,
        counts: {
          journeyEvents: journeyEvents.length,
          journeyEventsDebugExcluded,
          intakeEvents: intakeEvents.length,
          assistantRuns: assistantRuns.length,
          clues: clues.length,
          searchMisses: searchMisses.length,
          feedbacks: feedbacks.length,
          likes: likes.length,
        },
      },
      journeyEvents,
      intakeEvents,
      assistantRuns,
      clues,
      searchMisses,
      feedbacks,
      likes,
    };
  }
}
