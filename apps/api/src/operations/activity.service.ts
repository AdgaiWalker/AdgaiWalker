/**
 * 运营活动流：把访客对话、读者反馈与站内搜空词投影成一条只读时间线。
 *
 * 读取时聚合，不落第二真相源：每条事件带 provenance 回指，删了源记录流里就没有。
 */
import {
  Inject,
  Injectable,
  Optional } from '@nestjs/common';
import {
  beforeCursor,
  feedbackTitle,
  mergeActivity,
  searchMissTitle,
  visitorTitle,
  type ActivityCounts,
  type ActivityEvent,
  type ActivityKind,
  type ActivityPage,
  type ActivitySeverity,
} from '@walker/shared';
import { storageUnavailable } from '../common/http-error';
import { ContentLedgerService } from '../content-ledger/content-ledger.service';
import { ConversationQueryService } from '../log-resources/conversation-query.service';
import { PrismaAdapter } from '../adapters/prisma.adapter';

const SOURCE_FETCH = 30;
const FEEDBACK_ACTIONABLE_WINDOW_MS = 30 * 24 * 60 * 60 * 1_000;
const COUNTS_WINDOW_MS = 7 * 24 * 60 * 60 * 1_000;

@Injectable()
export class ActivityService {
  constructor(
    @Inject(ConversationQueryService) private readonly conversations: ConversationQueryService,
    @Optional() @Inject(ContentLedgerService) private readonly ledger?: ContentLedgerService,
    @Optional() @Inject(PrismaAdapter) private readonly prisma?: PrismaAdapter,
  ) {}

  async page(input: {
    kinds: ActivityKind[];
    before: string | null;
    limit: number;
  }): Promise<ActivityPage> {
    const want = (kind: ActivityKind): boolean => input.kinds.length === 0 || input.kinds.includes(kind);

    const [visitorEvents, feedbackEvents, searchEvents] = await Promise.all([
      want('visitor') ? this.visitorSource() : Promise.resolve([]),
      want('feedback') ? this.feedbackSource() : Promise.resolve([]),
      want('search') ? this.searchSource() : Promise.resolve([]),
    ]);

    const sources = [visitorEvents, feedbackEvents, searchEvents].map((source) =>
      beforeCursor(source, input.before),
    );
    const events = mergeActivity(sources, input.limit);
    return {
      events,
      sourceLimit: SOURCE_FETCH,
      next: events.length === input.limit ? events[events.length - 1].ts : null,
    };
  }

  async counts(): Promise<ActivityCounts> {
    const db = this.prisma?.getClient();
    if (!db) throw storageUnavailable();
    const now = Date.now();
    const since7d = new Date(now - COUNTS_WINDOW_MS);
    const feedbackSince = new Date(now - FEEDBACK_ACTIONABLE_WINDOW_MS);
    const [publicRuns, feedbackActionable, ledger] = await Promise.all([
      db.executionRun.findMany({
        where: { origin: 'public', createdAt: { gte: since7d } },
        select: { id: true, state: true },
      }),
      db.contentFeedback
        .count({ where: { signal: { in: ['needs-more', 'outdated'] }, createdAt: { gte: feedbackSince } } })
        .catch(() => 0),
      this.ledger ? this.ledger.ledger() : Promise.resolve(null),
    ]);
    const runIds = publicRuns.map((r) => r.id);
    const assistantRuns = runIds.length
      ? await db.assistantRun.findMany({
          where: { traceId: { in: runIds } },
          select: { traceId: true, aiUsedFlag: true, degradeReason: true },
        })
      : [];
    const byTrace = new Map(assistantRuns.map((r) => [r.traceId ?? '', r]));
    let answersDegraded = 0;
    let runsFailed = 0;
    for (const run of publicRuns) {
      if (run.state === 'FAILED' || run.state === 'CANCELLED') {
        runsFailed += 1;
      } else if (run.state !== 'UNKNOWN') {
        const matched = byTrace.get(run.id);
        if (matched && matched.aiUsedFlag !== null && (!matched.aiUsedFlag || matched.degradeReason !== null)) {
          answersDegraded += 1;
        }
      }
    }
    const releaseWorkingAhead = ledger?.publicationAvailable
      ? ledger.items.filter(
          (i) => i.publication.publishedHash && i.publication.currentPublicHash && i.publication.currentPublicHash !== i.publication.publishedHash,
        ).length
      : null;
    return {
      feedbackActionable,
      answersDegraded,
      runsFailed,
      releaseWorkingAhead,
    };
  }

  private async visitorSource(): Promise<ActivityEvent[]> {
    const page = await this.conversations.list({ limit: '50' });
    const convEvents: ActivityEvent[] = page.items.map((item) => {
      const bad = item.latestRunState === 'FAILED';
      return {
        key: 'visitor:' + item.conversationId,
        ts: item.lastActivityAt,
        kind: 'visitor' as const,
        severity: (bad ? 'error' : 'info') as ActivitySeverity,
        title: visitorTitle(item.latestQuestion, item.turnCount),
        detail: item.turnCount + ' 轮' + (item.contentSlug ? ' · ' + item.contentSlug : ''),
        provenance: { kind: 'visitor' as const, id: item.conversationId, ref: null },
      };
    });

    const db = this.prisma?.getClient();
    let clueEvents: ActivityEvent[] = [];
    if (db) {
      try {
        const clues = await db.clue.findMany({
          take: SOURCE_FETCH,
          orderBy: { createdAt: 'desc' },
          select: { id: true, body: true, createdAt: true },
        });
        clueEvents = clues.map((c) => ({
          key: 'clue:' + c.id,
          ts: c.createdAt.toISOString(),
          kind: 'visitor' as const,
          severity: 'info' as ActivitySeverity,
          title: c.body.length > 40 ? c.body.slice(0, 40) + '…' : c.body,
          detail: '提问卡口',
          provenance: { kind: 'visitor' as const, id: c.id, ref: 'clue' },
        }));
      } catch {
        clueEvents = [];
      }
    }

    return [...convEvents, ...clueEvents];
  }

  private async feedbackSource(): Promise<ActivityEvent[]> {
    const db = this.prisma?.getClient();
    if (!db) return [];
    try {
      const rows = await db.contentFeedback.findMany({
        take: SOURCE_FETCH,
        orderBy: { createdAt: 'desc' },
        select: { id: true, contentId: true, signal: true, note: true, source: true, createdAt: true },
      });
      return rows.map((row) => {
        const actionable = row.signal === 'outdated' || row.signal === 'needs-more';
        return {
          key: 'feedback:' + row.id,
          ts: row.createdAt.toISOString(),
          kind: 'feedback' as const,
          severity: (actionable ? 'warn' : 'info') as ActivitySeverity,
          title: feedbackTitle(row.signal, row.contentId, row.note),
          detail: row.source && row.source !== 'unknown' ? row.source : null,
          provenance: { kind: 'feedback' as const, id: row.id, ref: row.contentId },
        };
      });
    } catch {
      return [];
    }
  }

  private async searchSource(): Promise<ActivityEvent[]> {
    const db = this.prisma?.getClient();
    if (!db) return [];
    try {
      const rows = await db.searchMiss.findMany({
        take: SOURCE_FETCH,
        orderBy: { createdAt: 'desc' },
        select: { id: true, query: true, createdAt: true },
      });
      return rows.map((row) => ({
        key: 'search:' + row.id,
        ts: row.createdAt.toISOString(),
        kind: 'search' as const,
        severity: 'warn' as ActivitySeverity,
        title: searchMissTitle(row.query),
        detail: '站内搜索 0 命中',
        provenance: { kind: 'search' as const, id: row.id, ref: row.query },
      }));
    } catch {
      return [];
    }
  }
}
