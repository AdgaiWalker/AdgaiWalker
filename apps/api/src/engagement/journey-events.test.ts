import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import { Prisma } from '@prisma/client';
import { RATE_LIMITS } from '@walker/shared/ops';
import { hashAnonId } from '../auth/anon-cookie';
import { InMemoryRateLimiter } from '../adapters/memory-rate-limit.adapter';
import { PrismaAdapter } from '../adapters/prisma.adapter';
import {
  PrismaFeatureEventAdapter,
  type IdempotentFeatureEventInput,
} from '../adapters/prisma-feature-event.adapter';
import { ApiError } from '../common/http-error';
import { JourneyEventsController } from './journey-events.controller';
import { JourneyEventsService } from './journey-events.service';

function makeValidBatch(overrides: Record<string, unknown> = {}) {
  return {
    visitId: 'visit_12345678',
    events: [
      {
        eventId: 'evt-perf-001',
        type: 'perf',
        clientTs: 1735400000000,
        path: '/',
        props: {
          dnsMs: 12,
          tlsMs: 24,
          ttfbMs: 120,
          domReadyMs: 450,
          lcpMs: 980,
          viewport: 'desktop',
          referrerHost: 'google.com',
          utmSource: 'newsletter',
          inAppBrowser: 'none',
        },
      },
      {
        eventId: 'evt-nav-001',
        type: 'nav',
        clientTs: 1735400000100,
        path: '/posts/design-principles',
        props: {
          path: '/posts/design-principles',
          fromPath: '/',
        },
      },
      {
        eventId: 'evt-scroll-001',
        type: 'scroll',
        clientTs: 1735400005000,
        path: '/posts/design-principles',
        props: {
          points: [
            [1000, 25],
            [4500, 80],
          ],
        },
      },
      {
        eventId: 'evt-act-001',
        type: 'act',
        clientTs: 1735400006000,
        path: '/tools',
        props: {
          action: 'ask_send',
          surface: 'tools',
          clientRequestId: 'req-abc-123',
        },
      },
      {
        eventId: 'evt-vis-001',
        type: 'vis',
        clientTs: 1735400010000,
        path: '/tools',
        props: {
          state: 'hidden',
          reason: 'pagehide',
        },
      },
    ],
    ...overrides,
  };
}

function createServiceHarness(options: { writable?: boolean } = {}) {
  const recordIdempotentBatch = vi.fn(
    async (items: ReadonlyArray<IdempotentFeatureEventInput>) => ({
      recorded: items.length,
      duplicates: 0,
    }),
  );
  const prisma = {
    isWritable: () => options.writable ?? true,
  } as unknown as PrismaAdapter;
  const adapter = {
    recordIdempotentBatch,
  } as unknown as PrismaFeatureEventAdapter;
  const rateLimit = new InMemoryRateLimiter();
  const service = new JourneyEventsService(prisma, adapter, rateLimit);
  return { service, recordIdempotentBatch, rateLimit };
}

describe('JourneyEventsService', () => {
  it('validates, hashes anonId, preserves write-side neutrality, and forwards batch to adapter', async () => {
    const { service, recordIdempotentBatch } = createServiceHarness();
    const anonId = 'a'.repeat(64);
    const result = await service.ingest({
      anonId,
      ipKey: '127.0.0.1',
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
      body: makeValidBatch(),
    });

    expect(result).toEqual({ recorded: 5, duplicates: 0 });
    expect(recordIdempotentBatch).toHaveBeenCalledTimes(1);
    const items = recordIdempotentBatch.mock.calls[0][0];
    expect(items).toHaveLength(5);
    for (const item of items) {
      expect(item.featureKey).toBe('journey.raw');
      expect(item.actorType).toBe('guest');
      expect(item.failCode).toBeNull();
      expect(item.props?.anonIdHash).toBe(hashAnonId(anonId));
      expect(item.props?.visitId).toBe('visit_12345678');
      expect(item.props?.debug).toBeUndefined();
      expect(JSON.stringify(item.props)).not.toContain(anonId);
      expect(JSON.stringify(item.props)).not.toMatch(/dropoff|blindspot|good_exit|friction_exit/);
    }
  });

  it('filters bot user-agents in memory without DB write unless debug === true', async () => {
    const { service, recordIdempotentBatch } = createServiceHarness();

    const filtered = await service.ingest({
      anonId: 'b'.repeat(64),
      ipKey: '10.0.0.1',
      userAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      body: makeValidBatch(),
    });
    expect(filtered).toEqual({
      recorded: 0,
      duplicates: 0,
      dropped: 5,
      botFiltered: true,
    });
    expect(recordIdempotentBatch).not.toHaveBeenCalled();

    const bypassed = await service.ingest({
      anonId: 'b'.repeat(64),
      ipKey: '10.0.0.1',
      userAgent: 'HeadlessChrome/130.0.0.0',
      body: makeValidBatch({ debug: true }),
    });
    expect(bypassed).toEqual({ recorded: 5, duplicates: 0 });
    expect(recordIdempotentBatch).toHaveBeenCalledTimes(1);
    const items = recordIdempotentBatch.mock.calls[0][0];
    expect(items[0].props?.debug).toBe(true);
  });

  it('sanitizes err events with redactSensitiveText, strips query params, and truncates to 240 chars', async () => {
    const { service, recordIdempotentBatch } = createServiceHarness();
    const longMsg = `Failed https://iwalk.pro/tools?token=secret123 with sk-abcdefghijklmnopqrstuvwx ${'x'.repeat(300)}`;
    await service.ingest({
      anonId: 'c'.repeat(64),
      ipKey: '10.0.0.2',
      body: {
        visitId: 'visit_err_1234',
        events: [
          {
            eventId: 'evt-err-001',
            type: 'err',
            clientTs: 1735400000000,
            path: '/tools',
            props: {
              kind: 'onerror',
              message: longMsg,
              source: 'https://iwalk.pro/assets/app.js?v=123',
              line: 42,
              col: 7,
            },
          },
        ],
      },
    });
    const saved = recordIdempotentBatch.mock.calls[0][0][0].props!;
    expect(typeof saved.message).toBe('string');
    expect((saved.message as string).length).toBeLessThanOrEqual(240);
    expect(saved.message).not.toContain('token=secret123');
    expect(saved.message).not.toContain('sk-abcdefghijklmnopqrstuvwx');
    expect(saved.source).toBe('/assets/app.js');
    expect(saved.line).toBe(42);
    expect(saved.col).toBe(7);
  });

  it('rejects invalid payloads with 400 validationError', async () => {
    const { service } = createServiceHarness();
    const badPayloads: unknown[] = [
      null,
      { visitId: 'bad', events: [] },
      { visitId: 'visit_12345678', events: [] },
      {
        visitId: 'visit_12345678',
        events: Array.from({ length: 31 }, (_, i) => ({
          eventId: `evt-${i}-12345`,
          type: 'nav',
          clientTs: 1735400000000,
          path: '/',
          props: { path: '/', fromPath: null },
        })),
      },
      {
        visitId: 'visit_12345678',
        events: [
          {
            eventId: 'evt-invalid-type',
            type: 'dropoff',
            clientTs: 1735400000000,
            path: '/',
            props: {},
          },
        ],
      },
      {
        visitId: 'visit_12345678',
        events: [
          {
            eventId: 'evt-bad-path',
            type: 'nav',
            clientTs: 1735400000000,
            path: 'posts/no-slash',
            props: { path: '/posts' },
          },
        ],
      },
      {
        visitId: 'visit_12345678',
        events: [
          {
            eventId: 'evt-large-props',
            type: 'err',
            clientTs: 1735400000000,
            path: '/',
            props: { kind: 'onerror', message: 'a'.repeat(2100) },
          },
        ],
      },
      {
        visitId: 'visit_12345678',
        events: [
          {
            eventId: 'evt-bad-scroll',
            type: 'scroll',
            clientTs: 1735400000000,
            path: '/posts/a',
            props: { points: [[100, 105]] },
          },
        ],
      },
      {
        visitId: 'visit_12345678',
        events: [
          {
            eventId: 'evt-bad-act',
            type: 'act',
            clientTs: 1735400000000,
            path: '/tools',
            props: { action: 'unknown_act' },
          },
        ],
      },
    ];

    for (const payload of badPayloads) {
      await expect(
        service.ingest({ anonId: 'd'.repeat(64), ipKey: '10.0.0.3', body: payload }),
      ).rejects.toMatchObject({ status: 400 });
    }
  });

  it('enforces rate limit (429) and storage availability (503)', async () => {
    const { service } = createServiceHarness();
    for (let i = 0; i < RATE_LIMITS.journeyPerWindow; i += 1) {
      await service.ingest({
        anonId: 'e'.repeat(64),
        ipKey: '10.0.0.4',
        body: {
          visitId: 'visit_rate_1234',
          events: [
            {
              eventId: `evt-rate-${i}-xxxx`,
              type: 'vis',
              clientTs: 1735400000000 + i,
              path: '/',
              props: { state: 'visible' },
            },
          ],
        },
      });
    }

    await expect(
      service.ingest({
        anonId: 'e'.repeat(64),
        ipKey: '10.0.0.4',
        body: makeValidBatch(),
      }),
    ).rejects.toMatchObject({ status: 429 });

    const offline = createServiceHarness({ writable: false });
    await expect(
      offline.service.ingest({
        anonId: 'f'.repeat(64),
        ipKey: '10.0.0.5',
        body: makeValidBatch(),
      }),
    ).rejects.toBeInstanceOf(ApiError);
  });
});

describe('PrismaFeatureEventAdapter.recordIdempotentBatch', () => {
  it('pre-filters existing eventIds and catches P2002 per item without aborting remaining items', async () => {
    const createdKeys: string[] = [];
    const registeredKeys: string[] = [];
    const p2002 = new Prisma.PrismaClientKnownRequestError('Unique constraint', {
      code: 'P2002',
      clientVersion: '6.0.0',
    });

    const tx = {
      featureEvent: {
        findMany: vi.fn(async () => [{ eventId: 'evt-existing' }]),
        create: vi.fn(async ({ data }: { data: { id: string; eventId: string } }) => {
          if (data.eventId === 'evt-race-dup') throw p2002;
          createdKeys.push(data.eventId);
          return { id: data.id, receivedAt: new Date('2026-12-28T00:00:00Z'), conversationId: null };
        }),
      },
      conversationLogResource: {
        findUnique: vi.fn(async () => null),
        create: vi.fn(async ({ data }: { data: { resourceKey: string } }) => {
          registeredKeys.push(data.resourceKey);
          return data;
        }),
      },
      deletionTombstone: { findUnique: vi.fn(async () => null) },
    };

    const adapter = new PrismaFeatureEventAdapter({
      requireClient: () => ({
        $transaction: async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx),
      }),
    } as unknown as PrismaAdapter);

    const outcome = await adapter.recordIdempotentBatch([
      { id: 'id-1', eventId: 'evt-existing', featureKey: 'journey.raw', event: 'nav', actorType: 'guest' },
      { id: 'id-2', eventId: 'evt-race-dup', featureKey: 'journey.raw', event: 'nav', actorType: 'guest' },
      { id: 'id-3', eventId: 'evt-new-1', featureKey: 'journey.raw', event: 'nav', actorType: 'guest' },
      { id: 'id-4', eventId: 'evt-new-1', featureKey: 'journey.raw', event: 'nav', actorType: 'guest' },
    ]);

    expect(outcome).toEqual({ recorded: 1, duplicates: 3 });
    expect(createdKeys).toEqual(['evt-new-1']);
    expect(registeredKeys).toEqual(['id-3']);
  });
});

describe('JourneyEventsController HTTP contract', () => {
  it('returns 202 Accepted with cookie + direct JSON and standard Nest { code, message } on 400', async () => {
    const { service } = createServiceHarness();
    const mod = await Test.createTestingModule({
      controllers: [JourneyEventsController],
      providers: [{ provide: JourneyEventsService, useValue: service }],
    }).compile();
    const app = mod.createNestApplication({ logger: false });
    await app.listen(0, '127.0.0.1');
    const base = await app.getUrl();

    try {
      const okRes = await fetch(`${base}/journey-events`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(makeValidBatch()),
      });
      expect(okRes.status).toBe(202);
      expect(okRes.headers.get('cache-control')).toBe('private, no-store');
      expect(okRes.headers.get('set-cookie')).toContain('walker-anon=');
      const okBody = (await okRes.json()) as Record<string, unknown>;
      expect(okBody).toEqual({ recorded: 5, duplicates: 0 });
      expect('ok' in okBody).toBe(false);

      const badRes = await fetch(`${base}/journey-events`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ visitId: 'bad', events: [] }),
      });
      expect(badRes.status).toBe(400);
      const badBody = (await badRes.json()) as { code: string; message: string };
      expect(badBody.code).toBe('validation-error');
      expect(typeof badBody.message).toBe('string');
    } finally {
      await app.close();
    }
  });
});
