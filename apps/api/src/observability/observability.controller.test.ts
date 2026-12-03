/**
 * ObservabilityController 事件写入 — 协议层校验与落库委托。
 */
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PrismaFeatureEventAdapter } from '../adapters/prisma-feature-event.adapter';
import { stubPrisma } from '../test-support/kernel-test-harness';
import { ObservabilityController } from './observability.controller';
import { UX_EPISODE_LOG_ENV } from './ux-episode-log';

const tempDirs: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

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

  it('配置 WALKER_UX_EPISODE_LOG_PATH 时 fail-open 追加脱敏回合日志，目标不可写仍返回 recorded', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'walker-obs-ep-'));
    tempDirs.push(dir);
    const logPath = path.join(dir, 'obs-episodes.jsonl');
    vi.stubEnv(UX_EPISODE_LOG_ENV, logPath);

    const { controller } = controllerWith();
    await expect(
      controller.recordEvent({
        featureKey: 'assistant.ask',
        event: 'success',
        actorType: 'guest',
        props: { ttft_ms: 95, prompt: 'raw-user-prompt-must-strip' },
      }),
    ).resolves.toEqual({ recorded: true });

    const written = readFileSync(logPath, 'utf8');
    expect(written).not.toContain('raw-user-prompt-must-strip');
    expect(JSON.parse(written.trim())).toMatchObject({
      episode: 'assistant.ask',
      mode: 'success',
      surface: 'web',
      ttft_ms: 95,
      outcome: 'completed',
    });
    if (process.platform !== 'win32') {
      expect(statSync(logPath).mode & 0o777).toBe(0o600);
    }

    vi.stubEnv(UX_EPISODE_LOG_ENV, dir);
    await expect(
      controller.recordEvent({
        featureKey: 'agent.mcp',
        event: 'attempt',
        actorType: 'owner',
      }),
    ).resolves.toEqual({ recorded: true });
  });
});
