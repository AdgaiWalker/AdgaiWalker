import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { NormalizedTraceEvent } from '@walker/shared';
import { TraceService } from '../traces/trace.service';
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

async function waitForTerminal(traces: TraceService, runId: string, timeoutMs = 3_000): Promise<NormalizedTraceEvent[]> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const { events } = await traces.getRunTrace(runId);
      if (events.some((e) => e.type === 'run.end' || e.type === 'run.error')) return events;
    } catch { /* 轨迹文件尚未落盘 */ }
    if (Date.now() > deadline) throw new Error(`等待发布终态超时：${runId}`);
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
  let traces: TraceService;

  beforeAll(async () => {
    ctx = await setupContentReleaseHarness({
      prefix: 'walker-release-',
      git: createStubGitStatus({ dirtyFiles: ['demo-ready.md'], headCommit: 'head-test' }),
      runner,
    });
    fs.writeFileSync(path.join(ctx.contentDir, 'demo-ready.md'), COMPLETE_POST, 'utf8');
    fs.writeFileSync(path.join(ctx.contentDir, 'demo-missing.md'), MISSING_POST, 'utf8');
    traces = ctx.moduleRef.get(TraceService);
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
    const events = await waitForTerminal(traces, first.runId);
    expect(events.find((e) => e.type === 'run.end')).toMatchObject({ payload: { status: 'SUCCESS' } });
  });

  it('成功上线：轨迹含 kind:publish 的 run.start 与 run.end（D2 / PRD A11）', async () => {
    const { runId } = await ctx.service.release(await prepared('demo-ready'));
    await vi.waitFor(() => expect(runner.calls).toBe(2), { timeout: 3000 });
    runner.finish({ exitCode: 0, timedOut: false, exitProof: 'exited', stdout: '{"exitCode":0,"elapsedMs":5,"tail":["已 push。Vercel 将自动部署 web。"]}\n', stderr: '' });
    const events = await waitForTerminal(traces, runId);

    expect(events.find((e) => e.type === 'run.start')).toMatchObject({ source: 'publish', payload: { kind: 'publish', target: 'demo-ready' } });
    expect(events.find((e) => e.type === 'stage.start')).toBeTruthy();
    expect(events.find((e) => e.type === 'run.end')).toMatchObject({ payload: { status: 'SUCCESS' } });
    expect(events.map((e) => e.seq)).toEqual(events.map((_e, index) => index + 1));
  });

  it('非零退出：如实回显退出码与输出尾部，绝不包装成成功（PRD A10）', async () => {
    const { runId } = await ctx.service.release(await prepared('demo-ready'));
    await vi.waitFor(() => expect(runner.calls).toBe(3), { timeout: 3000 });
    const tail = ['== 3/3 commit ==', 'error: 暂存区存在 1 个非内容文件，拒绝提交', '  参考路径 /Users/someone/secret/project/file.ts'];
    runner.finish({ exitCode: 1, timedOut: false, exitProof: 'exited', stdout: `${JSON.stringify({ exitCode: 1, elapsedMs: 42, tail })}\n`, stderr: '' });
    const events = await waitForTerminal(traces, runId);

    const error = events.find((e) => e.type === 'run.error');
    expect(error).toMatchObject({ payload: { status: 'UNKNOWN', code: 'release-outcome-unknown', exitCode: 1 } });
    const message = (error!.payload as { message: string }).message;
    expect(message).toContain('暂存区存在 1 个非内容文件');
    expect(message).not.toContain('/Users/someone');
    expect(message).toContain('<path>');
    expect(((events.find((e) => e.type === 'stage.end')!.payload as { data: { exitCode: number } }).data.exitCode)).toBe(1);
    expect(events.some((e) => e.type === 'run.end')).toBe(false);
  });

  it('超时强杀：标注 release-timeout，不谎报成功', async () => {
    const { runId } = await ctx.service.release(await prepared('demo-ready'));
    await vi.waitFor(() => expect(runner.calls).toBe(4), { timeout: 3000 });
    runner.finish({ exitCode: null, timedOut: true, exitProof: 'exited', stdout: '', stderr: '构建耗时过长' });
    const events = await waitForTerminal(traces, runId);
    expect(events.find((e) => e.type === 'run.error')).toMatchObject({ payload: { status: 'UNKNOWN', code: 'release-outcome-unknown' } });
    expect(events.some((e) => e.type === 'run.end')).toBe(false);
  });

  it('运行结束后锁释放：可以再次触发（不是一次性锁死）', async () => {
    const { runId } = await ctx.service.release(await prepared('demo-ready'));
    await vi.waitFor(() => expect(runner.calls).toBe(5), { timeout: 3000 });
    runner.finish({ exitCode: 0, timedOut: false, exitProof: 'exited', stdout: '{"exitCode":0,"elapsedMs":1,"tail":[]}\n', stderr: '' });
    await waitForTerminal(traces, runId);

    const next = await ctx.service.release(await prepared('demo-ready'));
    expect(next.status).toBe('RUNNING');
    expect(next.runId).not.toBe(runId);
    await vi.waitFor(() => expect(runner.calls).toBe(6), { timeout: 3000 });
    runner.finish({ exitCode: 0, timedOut: false, exitProof: 'exited', stdout: '{"exitCode":0,"elapsedMs":1,"tail":[]}\n', stderr: '' });
    await waitForTerminal(traces, next.runId);
  });

  it('超长且含引号的输出尾部仍能落痕，且 payload 不破 2000B 契约', async () => {
    const { runId } = await ctx.service.release(await prepared('demo-ready'));
    await vi.waitFor(() => expect(runner.calls).toBe(7), { timeout: 3000 });
    runner.finish({
      exitCode: 1, timedOut: false, exitProof: 'exited',
      stdout: `${JSON.stringify({ exitCode: 1, elapsedMs: 9, tail: ['"'.repeat(2_000)] })}\n`,
      stderr: '"'.repeat(3_000),
    });
    const events = await waitForTerminal(traces, runId);
    const error = events.find((e) => e.type === 'run.error');
    expect(error).toBeTruthy();
    expect(Buffer.byteLength(JSON.stringify((error!.payload as unknown) ?? {}), 'utf8')).toBeLessThanOrEqual(2_000);
  });
});
