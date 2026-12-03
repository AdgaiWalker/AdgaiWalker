import { describe, expect, it, vi, beforeEach } from 'vitest';
import { ContentSyncService } from './content-sync.service';

describe('ContentSyncService', () => {
  it('getStatus returns a valid structure with available boolean', async () => {
    const service = new ContentSyncService();
    const status = await service.getStatus(false);
    expect(typeof status.available).toBe('boolean');
    expect(typeof status.behind).toBe('number');
    expect(typeof status.ahead).toBe('number');
    expect(Array.isArray(status.dirtyFiles)).toBe(true);
    expect(Array.isArray(status.incomingFiles)).toBe(true);
    expect(typeof status.lastCheckedAt).toBe('string');
  });

  it('handleWebhook ignores non-main branch pushes', async () => {
    const service = new ContentSyncService();
    const result = await service.handleWebhook({ ref: 'refs/heads/feature-x' });
    expect(result.ok).toBe(true);
    expect(result.status).toBe('ignored');
  });

  it('handleWebhook schedules sync for refs/heads/main', async () => {
    const service = new ContentSyncService();
    const pullSpy = vi.spyOn(service, 'pull').mockResolvedValue({
      ok: true,
      pulledCommits: 1,
      incomingFiles: ['2026-11-02.md'],
      message: '已成功从 GitHub 同步 1 个提交',
    });

    const result = await service.handleWebhook({ ref: 'refs/heads/main' });
    expect(result.ok).toBe(true);
    expect(result.status).toBe('scheduled');
    await new Promise((r) => setTimeout(r, 15));
    expect(pullSpy).toHaveBeenCalledTimes(1);
    service.onModuleDestroy();
  });

  it('handleWebhook coalesces mid-pull notifications and runs one follow-up pull', async () => {
    const service = new ContentSyncService();
    let releaseFirstPull!: () => void;
    const firstPullStarted = new Promise<void>((resolve) => {
      vi.spyOn(service, 'pull').mockImplementationOnce(async () => {
        resolve();
        await new Promise<void>((done) => {
          releaseFirstPull = done;
        });
        return { ok: true, pulledCommits: 1, incomingFiles: [], message: 'first' };
      }).mockResolvedValueOnce({ ok: true, pulledCommits: 1, incomingFiles: [], message: 'second' });
    });

    const first = await service.handleWebhook({ ref: 'refs/heads/main' });
    expect(first.status).toBe('scheduled');
    await firstPullStarted;

    const second = await service.handleWebhook({ ref: 'refs/heads/main' });
    const third = await service.handleWebhook({ ref: 'refs/heads/main' });
    expect(second.status).toBe('coalesced');
    expect(third.status).toBe('coalesced');

    releaseFirstPull();
    await new Promise((r) => setTimeout(r, 20));
    expect(service.pull).toHaveBeenCalledTimes(2);
    service.onModuleDestroy();
  });
});
