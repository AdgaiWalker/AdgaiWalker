import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ContentRelease } from '@walker/shared';
import {
  StubReleaseRunner,
  buildTestPostRaw,
  createStubGitStatus,
  setupContentReleaseHarness,
} from './content-release.test-harness';

const COMPLETE_POST = buildTestPostRaw({
  title: '演示文', summary: '摘要', updated: '2026-09-15', body: '\n正文内容。\n',
});
const MISSING_POST = `---\ntitle: 缺字段文\ntype: knowledge\nvisibility: public\nform: article\n---\n\n正文内容。\n`;

async function waitForReleaseSettled(
  releasesRepo: Awaited<ReturnType<typeof setupContentReleaseHarness>>['releasesRepo'],
  releaseId: string,
  timeoutMs = 3_000,
): Promise<ContentRelease> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const release = await releasesRepo.findById(releaseId);
    if (release && release.stage !== 'PREPARED' && release.stage !== 'COMMITTING' && release.stage !== 'PUSHED') {
      return release;
    }
    if (Date.now() > deadline) throw new Error(`等待发布状态收敛超时：${releaseId}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

function snapshotDir(dir: string): string {
  return fs.readdirSync(dir).sort().map((name) => {
    const full = path.join(dir, name);
    const st = fs.statSync(full);
    return `${name}:${st.size}:${st.mtimeMs}:${fs.readFileSync(full, 'utf8')}`;
  }).join('\n');
}

describe('内容上线（真实 kernel 接线 + 假发布进程）', () => {
  const runner = new StubReleaseRunner();
  runner.mode = 'controllable';
  let ctx: Awaited<ReturnType<typeof setupContentReleaseHarness>>;

  beforeAll(async () => {
    ctx = await setupContentReleaseHarness({
      prefix: 'walker-release-',
      git: createStubGitStatus({ dirtyFiles: ['demo-ready.md'], headCommit: 'head-test' }),
      runner,
    });
    fs.writeFileSync(path.join(ctx.contentDir, 'demo-ready.md'), COMPLETE_POST, 'utf8');
    fs.writeFileSync(path.join(ctx.contentDir, 'demo-missing.md'), MISSING_POST, 'utf8');
  });

  afterAll(async () => {
    await ctx?.cleanup();
  });

  async function prepared(slug: string) {
    const release = await ctx.service.prepareRelease({
      slug,
      requestKey: `test-release-${randomUUID()}`,
      versionNote: `测试发布 ${randomUUID().slice(0, 8)}`,
    });
    return { slug, releaseId: release.id };
  }

  it('预检：字段齐全 → ok；缺字段 → 恰好列出缺失项；不存在 → 404', async () => {
    await expect(ctx.service.preflight('demo-ready')).resolves.toMatchObject({ ok: true, missing: [] });
    const missing = await ctx.service.preflight('demo-missing');
    expect(missing.ok).toBe(false);
    expect(missing.missing).toEqual(['domain', 'intent', 'valueMode', 'aiUsePolicy', 'updated', 'summary']);
    await expect(ctx.service.preflight('not-exist')).rejects.toMatchObject({ response: { code: 'content-not-found' } });
  });

  it('预检零写动作：预检前后 content/log 逐字节不变，且不产生任何运行目录（PRD A7）', async () => {
    const before = snapshotDir(ctx.contentDir);
    await ctx.service.preflight('demo-ready');
    await ctx.service.preflight('demo-missing');
    expect(snapshotDir(ctx.contentDir)).toBe(before);
    expect(fs.readdirSync(ctx.runsDir)).toEqual([]);
    expect(runner.calls).toBe(0);
  });

  it('缺字段内容上线被拒，且不启动进程（零写动作）', async () => {
    const before = snapshotDir(ctx.contentDir);
    await expect(ctx.service.release({ slug: 'demo-missing', releaseId: 'unused' })).rejects.toMatchObject({
      response: { code: 'validation-error' },
    });
    expect(runner.calls).toBe(0);
    expect(snapshotDir(ctx.contentDir)).toBe(before);
    expect(fs.readdirSync(ctx.runsDir)).toEqual([]);
  });

  it('并发两次触发：第二次如实返回「进行中」，且只创建一个进程（PRD A9）', async () => {
    const input = await prepared('demo-ready');
    const first = await ctx.service.release(input);
    expect(first.status).toBe('RUNNING');
    const second = await ctx.service.release(input);
    expect(second.status).toBe('RUNNING');
    expect(second.runId).toBe(first.runId);

    await vi.waitFor(() => expect(runner.calls).toBe(1), { timeout: 3000 });
    const third = await ctx.service.release(input);
    expect(third.runId).toBe(first.runId);
    expect(runner.calls).toBe(1);

    runner.finish({ exitCode: 0, timedOut: false, exitProof: 'exited', stdout: '{"exitCode":0,"elapsedMs":1,"tail":["已 push。"]}\n', stderr: '' });
    const settled = await waitForReleaseSettled(ctx.releasesRepo, input.releaseId);
    expect(settled.stage).toBe('VERIFYING');
  });

  it('成功上线：推送完成后进入 VERIFYING 并记录 gitCommit', async () => {
    const input = await prepared('demo-ready');
    await ctx.service.release(input);
    await vi.waitFor(() => expect(runner.calls).toBe(2), { timeout: 3000 });
    runner.finish({ exitCode: 0, timedOut: false, exitProof: 'exited', stdout: '{"exitCode":0,"elapsedMs":5,"tail":["已 push。Vercel 将自动部署 web。"]}\n', stderr: '' });
    const settled = await waitForReleaseSettled(ctx.releasesRepo, input.releaseId);
    expect(settled.stage).toBe('VERIFYING');
    expect(settled.gitCommit).toBe('head-test');
  });

  it('非零退出：状态落 UNKNOWN，绝不包装成成功（PRD A10）', async () => {
    const input = await prepared('demo-ready');
    await ctx.service.release(input);
    await vi.waitFor(() => expect(runner.calls).toBe(3), { timeout: 3000 });
    const tail = ['== 3/3 commit ==', 'error: 暂存区存在 1 个非内容文件，拒绝提交'];
    runner.finish({ exitCode: 1, timedOut: false, exitProof: 'exited', stdout: `${JSON.stringify({ exitCode: 1, elapsedMs: 42, tail })}\n`, stderr: '' });
    const settled = await waitForReleaseSettled(ctx.releasesRepo, input.releaseId);
    expect(settled.stage).toBe('UNKNOWN');
    expect(settled.errorCode).toBe('release-outcome-unknown');
  });

  it('超时强杀：标注 release-outcome-unknown，不谎报成功', async () => {
    const input = await prepared('demo-ready');
    await ctx.service.release(input);
    await vi.waitFor(() => expect(runner.calls).toBe(4), { timeout: 3000 });
    runner.finish({ exitCode: null, timedOut: true, exitProof: 'exited', stdout: '', stderr: '构建耗时过长' });
    const settled = await waitForReleaseSettled(ctx.releasesRepo, input.releaseId);
    expect(settled.stage).toBe('UNKNOWN');
    expect(settled.errorCode).toBe('release-outcome-unknown');
  });

  it('运行结束后锁释放：可以再次触发（不是一次性锁死）', async () => {
    const input1 = await prepared('demo-ready');
    const first = await ctx.service.release(input1);
    await vi.waitFor(() => expect(runner.calls).toBe(5), { timeout: 3000 });
    runner.finish({ exitCode: 0, timedOut: false, exitProof: 'exited', stdout: '{"exitCode":0,"elapsedMs":1,"tail":[]}\n', stderr: '' });
    await waitForReleaseSettled(ctx.releasesRepo, input1.releaseId);

    const input2 = await prepared('demo-ready');
    const next = await ctx.service.release(input2);
    expect(next.status).toBe('RUNNING');
    expect(next.runId).not.toBe(first.runId);
    await vi.waitFor(() => expect(runner.calls).toBe(6), { timeout: 3000 });
    runner.finish({ exitCode: 0, timedOut: false, exitProof: 'exited', stdout: '{"exitCode":0,"elapsedMs":1,"tail":[]}\n', stderr: '' });
    await waitForReleaseSettled(ctx.releasesRepo, input2.releaseId);
  });
});
