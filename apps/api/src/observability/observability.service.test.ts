import { describe, expect, it, vi } from 'vitest';
import type { PrismaFeatureEventAdapter } from '../adapters/prisma-feature-event.adapter';
import { stubPrisma } from '../test-support/kernel-test-harness';
import { ObservabilityService } from './observability.service';

describe('ObservabilityService', () => {
  it('存储不可写时抛 storage-unavailable', async () => {
    const svc = new ObservabilityService(
      stubPrisma(null, { writable: false }),
      { record: vi.fn() } as unknown as PrismaFeatureEventAdapter,
    );
    await expect(
      svc.recordEvent({
        featureKey: 'agent.mcp',
        event: 'attempt',
        actorType: 'owner',
      }),
    ).rejects.toMatchObject({ response: { code: 'storage-unavailable' } });
  });

  it('recordEvent 委托 FeatureEventAdapter 落库并返回 recorded: true', async () => {
    const record = vi.fn(async () => {});
    const svc = new ObservabilityService(
      stubPrisma({}, { writable: true }),
      { record } as unknown as PrismaFeatureEventAdapter,
    );
    await expect(
      svc.recordEvent({
        featureKey: 'agent.mcp',
        event: 'success',
        actorType: 'owner',
        props: { tool: 'list_citable' },
      }),
    ).resolves.toEqual({ recorded: true });
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        featureKey: 'agent.mcp',
        event: 'success',
        actorType: 'owner',
        props: { tool: 'list_citable' },
      }),
    );
  });
});
