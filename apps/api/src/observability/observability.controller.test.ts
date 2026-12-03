/**
 * ObservabilityController 事件写入 — 协议层校验与落库委托。
 */
import { describe, expect, it, vi } from 'vitest';
import type { PrismaFeatureEventAdapter } from '../adapters/prisma-feature-event.adapter';
import { stubPrisma } from '../test-support/kernel-test-harness';
import { ObservabilityController } from './observability.controller';

function controllerWith(
  recordSpy = vi.fn(async () => {}),
  writable = true,
) {
  const prisma = stubPrisma(writable ? {} : null, { writable });
  const events = { record: recordSpy } as unknown as PrismaFeatureEventAdapter;
  return { controller: new ObservabilityController(prisma, events), spy: recordSpy };
}

describe('POST /admin/events 校验与写入', () => {
  it('合法体透传，actorType 缺省为 owner', async () => {
    const { controller, spy } = controllerWith();

    await expect(
      controller.recordEvent({
        featureKey: 'agent.mcp',
        event: 'attempt',
        props: { tool: 'list_citable' },
      }),
    ).resolves.toEqual({ recorded: true });

    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        featureKey: 'agent.mcp',
        event: 'attempt',
        actorType: 'owner',
        failCode: null,
        props: { tool: 'list_citable' },
      }),
    );
  });

  it('未登记的 featureKey 被拒（字典门禁）', async () => {
    const { controller } = controllerWith();
    await expect(
      controller.recordEvent({ featureKey: 'nope.key', event: 'attempt' }),
    ).rejects.toThrow(/unknown-feature-key/);
  });

  it('非法事件类型 / 角色 / 超大 props 被拒', async () => {
    const { controller } = controllerWith();

    await expect(
      controller.recordEvent({ featureKey: 'agent.mcp', event: 'boom' }),
    ).rejects.toThrow(/invalid-event-kind/);

    await expect(
      controller.recordEvent({
        featureKey: 'agent.mcp',
        event: 'attempt',
        actorType: 'robot',
      }),
    ).rejects.toThrow(/invalid-actor-type/);

    await expect(
      controller.recordEvent({
        featureKey: 'agent.mcp',
        event: 'attempt',
        props: { blob: 'x'.repeat(3_000) },
      }),
    ).rejects.toThrow(/props-too-large/);
  });

  it('存储不可写时抛 storage-unavailable', async () => {
    const { controller } = controllerWith(vi.fn(), false);
    await expect(
      controller.recordEvent({
        featureKey: 'agent.mcp',
        event: 'attempt',
        actorType: 'owner',
      }),
    ).rejects.toMatchObject({ response: { code: 'storage-unavailable' } });
  });
});
