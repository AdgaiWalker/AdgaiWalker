import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PUBLIC_SUMMARY_PLACEHOLDER } from '@walker/shared/content';
import { publicManifest, type ContentRelease, type PublicSnapshotSource } from '@walker/shared/ops';
import { FsArticleVersionStore } from '../adapters/fs-article-version-store';
import { FsPublicSnapshotRepository } from '../adapters/fs-public-snapshot.repository';
import type { VerifyWebsiteDeploymentResult } from '../adapters/http-website-deployment-verifier';
import type { ContentLogGitStatus, NodeGitStatusRepository } from '../adapters/node-git-status.repository';
import { ContentAdminService } from '../content-admin/content-admin.service';
import {
  FakeWebsiteVerifier,
  StubReleaseRunner,
  buildTestPostRaw,
  seedPreparedRelease,
  setupContentReleaseHarness,
  sha256,
} from '../test-support/content-release.test-harness';

const SITE = 'https://release-test.example';
const ADMIN_TOKEN = 'cr-suite-token';
const HEAD_COMMIT = 'commit-cr-suite-1234567890';

class ResettableVerifier extends FakeWebsiteVerifier {
  reset(next: VerifyWebsiteDeploymentResult = { ok: false, reason: 'not-mocked' }) {
    this.calls = [];
    this.result = next;
  }
}

const runner = new StubReleaseRunner();
const verifier = new ResettableVerifier();

let mockGitStatus: ContentLogGitStatus = {
  available: true,
  headCommit: HEAD_COMMIT,
  dirtyFiles: [],
};
const mockGit = {
  snapshot: async () => ({
    available: mockGitStatus.available,
    dirtyFiles: mockGitStatus.dirtyFiles.map((f) => path.basename(f)),
    headCommit: mockGitStatus.headCommit,
  }),
} as unknown as NodeGitStatusRepository;

let ctx: Awaited<ReturnType<typeof setupContentReleaseHarness>>;
let adminService: ContentAdminService;
let versionStore: FsArticleVersionStore;
let publicSnapshots: FsPublicSnapshotRepository;

const COMPLETE_POST = buildTestPostRaw({
  title: '演示文', summary: '摘要', updated: '2026-09-15', body: '\n正文内容。\n',
});
const MISSING_POST = `---\ntitle: 缺字段文\ntype: knowledge\nvisibility: public\nform: article\n---\n\n正文内容。\n`;

function snapshotDir(dir: string): string {
  return fsSync.readdirSync(dir).sort().map((name) => {
    const full = path.join(dir, name);
    const st = fsSync.statSync(full);
    return `${name}:${st.size}:${st.mtimeMs}:${fsSync.readFileSync(full, 'utf8')}`;
  }).join('\n');
}

async function waitForReleaseSettled(releaseId: string, timeoutMs = 3_000): Promise<ContentRelease> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const release = await ctx.releasesRepo.findById(releaseId);
    if (release && release.stage !== 'PREPARED' && release.stage !== 'COMMITTING' && release.stage !== 'PUSHED') {
      return release;
    }
    if (Date.now() > deadline) throw new Error(`等待发布状态收敛超时：${releaseId}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function makeReleaseAtVerifying(
  slug: string,
  sourceHash: string,
  baseHash: string,
  opts: { note?: string | null; appliedFileHash?: string; prefix?: string } = {},
): Promise<string> {
  const release = await seedPreparedRelease(
    { releasesRepo: ctx.releasesRepo },
    {
      slug,
      baseHash,
      sourceHash,
      appliedFileHash: opts.appliedFileHash,
      versionNote: opts.note ?? null,
      prefix: opts.prefix ?? 'cr',
    },
  );
  await ctx.releasesRepo.updateStage({ id: release.id, stage: 'COMMITTING' });
  await ctx.releasesRepo.updateStage({ id: release.id, stage: 'PUSHED', gitCommit: HEAD_COMMIT });
  await ctx.releasesRepo.updateStage({ id: release.id, stage: 'VERIFYING' });
  return release.id;
}

function createSourceDoc(slug: string, bodyText: string): PublicSnapshotSource {
  return {
    slug, title: '同步文章测试', updated: '2026-09-25', summary: '文章摘要测试',
    body: bodyText, type: 'knowledge', visibility: 'public', published: true,
    aiUsePolicy: { readable: true, citable: true },
  };
}

describe('内容上线核心集成测试（预检 / 阶段流转 / 核验 / 快照同步 / 版本历史 / 面板 HTTP）', () => {
  beforeAll(async () => {
    ctx = await setupContentReleaseHarness({
      prefix: 'walker-cr-main-',
      adminToken: ADMIN_TOKEN,
      siteOrigin: SITE,
      withAppModule: true,
      withVersionsDir: true,
      withSnapshotDir: true,
      http: true,
      git: mockGit,
      runner,
      verifier,
    });
    process.env.PUBLIC_SITE_URL = SITE;
    adminService = ctx.moduleRef.get(ContentAdminService);
    versionStore = ctx.moduleRef.get(FsArticleVersionStore);
    publicSnapshots = ctx.moduleRef.get(FsPublicSnapshotRepository);
  });

  afterAll(async () => {
    const db = ctx?.db();
    if (db) {
      const prefixes = ['demo-', 'post-', 'c14-', 'c16-', 'c17-', 'avh-', 'c20-'];
      await db.auditRecord.deleteMany({
        where: { OR: prefixes.map((p) => ({ targetId: { startsWith: p } })) },
      });
      await db.contentRelease.deleteMany({
        where: { OR: prefixes.map((p) => ({ targetSlug: { startsWith: p } })) },
      });
      await db.contentChange.deleteMany({
        where: { OR: prefixes.map((p) => ({ targetSlug: { startsWith: p } })) },
      });
    }
    delete process.env.PUBLIC_SITE_URL;
    await ctx?.cleanup();
  });

  beforeEach(async () => {
    await fs.rm(ctx.lockFile, { force: true });
    runner.reset();
    runner.mode = 'immediate';
    runner.immediateResult = { ok: true, timedOut: false, exitProof: 'exited' };
    verifier.reset({ ok: false, reason: 'not-mocked' });
    mockGitStatus = { available: true, headCommit: HEAD_COMMIT, dirtyFiles: [] };
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('预检与零写动作（PRD A7 / C12）', () => {
    beforeAll(async () => {
      await fs.writeFile(path.join(ctx.contentDir, 'demo-ready.md'), COMPLETE_POST, 'utf8');
      await fs.writeFile(path.join(ctx.contentDir, 'demo-missing.md'), MISSING_POST, 'utf8');
      await fs.writeFile(
        path.join(ctx.contentDir, 'post-a.md'),
        buildTestPostRaw({ title: '文章A', summary: '文章A摘要', body: '# 正文A\n' }),
        'utf8',
      );
    });

    it('字段齐全 → ok；缺字段 → 恰好列出缺失项；不存在 → 404', async () => {
      await expect(ctx.service.preflight('demo-ready')).resolves.toMatchObject({ ok: true, missing: [] });
      const missing = await ctx.service.preflight('demo-missing');
      expect(missing.ok).toBe(false);
      expect(missing.missing).toEqual(['domain', 'intent', 'valueMode', 'aiUsePolicy', 'updated', 'summary']);
      await expect(ctx.service.preflight('not-exist')).rejects.toMatchObject({ response: { code: 'content-not-found' } });
    });

    it('预检零写动作：content/log 逐字节不变且不产生运行目录；缺字段被拒且不启动进程', async () => {
      const before = snapshotDir(ctx.contentDir);
      await ctx.service.preflight('demo-ready');
      await ctx.service.preflight('demo-missing');
      expect(snapshotDir(ctx.contentDir)).toBe(before);
      expect(fsSync.readdirSync(ctx.runsDir)).toEqual([]);
      expect(runner.calls).toBe(0);

      await expect(ctx.service.release({ slug: 'demo-missing', releaseId: 'unused' })).rejects.toMatchObject({
        response: { code: 'validation-error' },
      });
      expect(runner.calls).toBe(0);
      expect(snapshotDir(ctx.contentDir)).toBe(before);
    });

    it('单篇隔离：多草稿并存或 generated 变更不阻断，manifest 稳定可见', async () => {
      mockGitStatus.dirtyFiles = ['post-a.md', 'post-b.md'];
      const p1 = await ctx.service.preflight('post-a');
      expect(p1.ok).toBe(true);
      expect(p1.scopeConflict).toBeNull();
      expect(p1.manifest?.targetSlug).toBe('post-a');
      expect(p1.manifest?.headCommit).toBe(HEAD_COMMIT);
      expect(p1.manifest?.manifestHash).toMatch(/^[a-f0-9]{64}$/);
      expect(p1.manifest?.targetHash).toMatch(/^[a-f0-9]{64}$/);
      expect(p1.manifest?.items.map((item) => item.path)).toEqual(['content/log/post-a.md']);

      const p2 = await ctx.service.preflight('post-a');
      expect(p2.manifest?.manifestHash).toBe(p1.manifest?.manifestHash);
      expect(p2.manifest?.targetHash).toBe(p1.manifest?.targetHash);
    });

    it('Git 不可用时返回 git-unavailable 阻断预检与发布', async () => {
      mockGitStatus.available = false;
      const preflight = await ctx.service.preflight('post-a');
      expect(preflight.ok).toBe(false);
      expect(preflight.scopeConflict?.reason).toBe('git-unavailable');
      await expect(ctx.service.release({ slug: 'post-a', releaseId: 'unused' })).rejects.toMatchObject({
        response: { code: 'scope-conflict' },
      });
    });

    it('公开文章出现占位摘要或与既有公开文章 summary 撞车时，preflight 阻断 publish-contract-invalid', async () => {
      const dupPath = path.join(ctx.contentDir, 'post-dup.md');
      const baseRaw = buildTestPostRaw({ title: '文章A', summary: '文章A摘要', body: '# 正文A\n' });
      await fs.writeFile(
        dupPath,
        baseRaw.replace('title: 文章A', 'title: 重复摘要文章').replace('summary: 文章A摘要', `summary: ${PUBLIC_SUMMARY_PLACEHOLDER}`),
        'utf8',
      );
      const placeholderCheck = await ctx.service.preflight('post-dup');
      expect(placeholderCheck.ok).toBe(false);
      expect(placeholderCheck.scopeConflict?.reason).toBe('publish-contract-invalid');

      await fs.writeFile(dupPath, baseRaw.replace('title: 文章A', 'title: 重复摘要文章'), 'utf8');
      const dupCheck = await ctx.service.preflight('post-dup');
      expect(dupCheck.ok).toBe(false);
      expect(dupCheck.scopeConflict?.reason).toBe('publish-contract-invalid');
      expect(dupCheck.scopeConflict?.message).toContain('post-a');
      await fs.rm(dupPath, { force: true });
    });
  });

  describe('发布阶段、并发幂等与锁释放（PRD A9 / A10 / C14）', () => {
    const STAGE_POST = buildTestPostRaw({ title: '阶段文章', summary: '阶段文章摘要', body: '# 正文内容\n' });

    beforeAll(async () => {
      await fs.writeFile(path.join(ctx.contentDir, 'c14-stage-post.md'), STAGE_POST, 'utf8');
    });

    async function prepared(slug: string, versionNote?: string) {
      const release = await ctx.service.prepareRelease({
        slug,
        requestKey: `test-rel-${randomUUID()}`,
        versionNote: versionNote ?? `测试发布 ${randomUUID().slice(0, 8)}`,
      });
      return { release, slug, releaseId: release.id };
    }

    it('批准后正本改变时拒绝执行，保留 PREPARED 且不启动脚本', async () => {
      const slug = 'c14-stage-post';
      const { release } = await prepared(slug);
      const full = path.join(ctx.contentDir, `${slug}.md`);
      await fs.writeFile(full, STAGE_POST + '\n批准后修改\n', 'utf8');
      try {
        await expect(ctx.service.release({ slug, releaseId: release.id })).rejects.toMatchObject({
          response: { code: 'content-release-conflict' },
        });
        expect(runner.calls).toBe(0);
        expect((await ctx.releasesRepo.findById(release.id))?.stage).toBe('PREPARED');
      } finally {
        await fs.writeFile(full, STAGE_POST, 'utf8');
      }
    });

    it('并发请求复用在途发布且只启动 1 个子进程；完成后进 VERIFYING 并在锁释放后可再次触发', async () => {
      runner.mode = 'controllable';
      mockGitStatus.dirtyFiles = ['demo-ready.md'];
      const input1 = await prepared('demo-ready');
      const first = await ctx.service.release(input1);
      expect(first.status).toBe('RUNNING');
      const second = await ctx.service.release(input1);
      expect(second.status).toBe('RUNNING');
      expect(second.runId).toBe(first.runId);

      await vi.waitFor(() => expect(runner.calls).toBe(1), { timeout: 3000 });
      const reconciling = await ctx.service.reconcile(input1.releaseId);
      expect(reconciling.resolved).toBe(false);
      expect(reconciling.currentStage).toBe('COMMITTING');

      runner.finish({ ok: true, timedOut: false, exitProof: 'exited' });
      const settled = await waitForReleaseSettled(input1.releaseId);
      expect(settled.stage).toBe('VERIFYING');
      expect(settled.gitCommit).toBe(HEAD_COMMIT);

      const input2 = await prepared('demo-ready');
      const next = await ctx.service.release(input2);
      expect(next.status).toBe('RUNNING');
      expect(next.runId).not.toBe(first.runId);
      await vi.waitFor(() => expect(runner.calls).toBe(2), { timeout: 3000 });
      runner.finish({ ok: true, timedOut: false, exitProof: 'exited' });
      await waitForReleaseSettled(input2.releaseId);
    });

    it('非零退出与超时强杀均落 UNKNOWN（release-outcome-unknown），绝不包装成成功', async () => {
      runner.mode = 'controllable';
      const input1 = await prepared('demo-ready');
      await ctx.service.release(input1);
      await vi.waitFor(() => expect(runner.calls).toBe(1), { timeout: 3000 });
      runner.finish({ ok: false, timedOut: false, exitProof: 'exited', error: 'non-content-file' });
      const s1 = await waitForReleaseSettled(input1.releaseId);
      expect(s1.stage).toBe('UNKNOWN');
      expect(s1.errorCode).toBe('release-outcome-unknown');

      const input2 = await prepared('demo-ready');
      await ctx.service.release(input2);
      await vi.waitFor(() => expect(runner.calls).toBe(2), { timeout: 3000 });
      runner.finish({ ok: false, timedOut: true, exitProof: 'exited', error: '构建耗时过长' });
      const s2 = await waitForReleaseSettled(input2.releaseId);
      expect(s2.stage).toBe('UNKNOWN');
      expect(s2.errorCode).toBe('release-outcome-unknown');
    });

    it('进程树退出无法证明时保留发布锁，防止下一次发布混入', async () => {
      runner.mode = 'controllable';
      const input = await prepared('c14-stage-post');
      await ctx.service.release(input);
      await vi.waitFor(() => expect(runner.calls).toBe(1), { timeout: 3000 });
      runner.finish({ ok: true, timedOut: false, exitProof: 'unproven' });
      const settled = await waitForReleaseSettled(input.releaseId);
      expect(settled.stage).toBe('UNKNOWN');
      expect(await fs.stat(ctx.lockFile)).toBeDefined();
    });
  });

  describe('线上核验器与 6 轮退避（C16）', () => {
    const SLUG = 'c16-verify-post';
    const SOURCE_HASH = 'b'.repeat(64);
    const BASE_HASH = 'a'.repeat(64);

    beforeAll(async () => {
      await fs.writeFile(path.join(ctx.contentDir, `${SLUG}.md`), '---\ntitle: x\n---\nbody\n', 'utf8');
    });

    it('只有线上确认目标 hash 才转 PUBLISHED，重复核验幂等', async () => {
      const releaseId = await makeReleaseAtVerifying(SLUG, SOURCE_HASH, BASE_HASH, { prefix: 'c16' });
      verifier.reset({ ok: true, verifiedHash: SOURCE_HASH, htmlMatched: true, manifestMatched: true });

      const outcome = await ctx.service.verify(releaseId);
      expect(outcome.verified).toBe(true);
      expect(outcome.stage).toBe('PUBLISHED');
      expect(verifier.calls).toHaveLength(1);
      expect(verifier.calls[0]?.url).toBe(`${SITE}/posts/${SLUG}`);
      expect(verifier.calls[0]?.expected).toMatchObject({ expectedHash: SOURCE_HASH, slug: SLUG });

      const stored = await ctx.releasesRepo.findById(releaseId);
      expect(stored?.verifiedHash).toBe(SOURCE_HASH);
      expect(stored?.verifiedAt).toBeTruthy();

      verifier.reset({ ok: false, reason: 'remote-http-500' });
      const second = await ctx.service.verify(releaseId);
      expect(second.stage).toBe('PUBLISHED');
      expect(second.verified).toBe(true);
      expect(verifier.calls).toHaveLength(0);
    });

    it('hash 不符 / 404 / 缺 hash 均保持 VERIFYING；非 VERIFYING 拒绝核验', async () => {
      const relMismatch = await makeReleaseAtVerifying(SLUG, SOURCE_HASH, BASE_HASH, { prefix: 'c16' });
      verifier.reset({ ok: false, verifiedHash: 'c'.repeat(64), htmlMatched: false, reason: 'html-hash-mismatch' });
      expect((await ctx.service.verify(relMismatch)).verified).toBe(false);
      expect((await ctx.releasesRepo.findById(relMismatch))?.stage).toBe('VERIFYING');

      verifier.reset({ ok: false, reason: 'remote-http-404' });
      expect((await ctx.service.verify(relMismatch)).reason).toBe('remote-http-404');
      expect((await ctx.releasesRepo.findById(relMismatch))?.stage).toBe('VERIFYING');

      verifier.reset({ ok: true, verifiedHash: null });
      expect((await ctx.service.verify(relMismatch)).verified).toBe(false);
      expect((await ctx.releasesRepo.findById(relMismatch))?.stage).toBe('VERIFYING');

      await ctx.releasesRepo.updateStage({ id: relMismatch, stage: 'FAILED', errorCode: 'release-failed' });
      await expect(ctx.service.verify(relMismatch)).rejects.toMatchObject({
        response: { code: 'content-release-not-verifying' },
      });
    });

    it('后台自动核验退避 6 轮耗尽仍 404 时收敛为 FAILED 并持久化 errorCode', async () => {
      const releaseId = await makeReleaseAtVerifying(SLUG, SOURCE_HASH, BASE_HASH, { prefix: 'c16' });
      verifier.reset({ ok: false, reason: 'remote-http-404' });
      process.env.WALKER_AUTO_VERIFY_DELAY_MS = '15';
      try {
        (ctx.service as unknown as { scheduleAutoVerify: (id: string) => void }).scheduleAutoVerify(releaseId);
        const deadline = Date.now() + 2500;
        let stored = await ctx.releasesRepo.findById(releaseId);
        while (stored?.stage === 'VERIFYING' && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 25));
          stored = await ctx.releasesRepo.findById(releaseId);
        }
        expect(verifier.calls.length).toBe(6);
        expect(stored?.stage).toBe('FAILED');
        expect(stored?.errorCode).toBe('remote-http-404');
      } finally {
        delete process.env.WALKER_AUTO_VERIFY_DELAY_MS;
      }
    });
  });

  describe('问答快照切换与版本历史（C17 + 文章演进史）', () => {
    const SYNC_SLUG = 'c17-sync-post';
    const AVH_SLUG = 'avh-post';

    beforeAll(async () => {
      await fs.writeFile(
        path.join(ctx.contentDir, `${SYNC_SLUG}.md`),
        '---\ntitle: 本地工作区最新草稿\n---\n这里是未发布的本地私有草稿正文。\n',
        'utf8',
      );
    });

    it('较新的 FAILED 发布单不遮蔽最近一次已确证的 publishedHash', async () => {
      const slug = 'c17-version-post';
      const publishedHash = '1'.repeat(64);
      const publishedId = await makeReleaseAtVerifying(slug, publishedHash, '0'.repeat(64), { prefix: 'c17' });
      await ctx.releasesRepo.updateStage({ id: publishedId, stage: 'PUBLISHED', verifiedHash: publishedHash, verifiedAt: new Date().toISOString() });
      const failedId = await makeReleaseAtVerifying(slug, '2'.repeat(64), publishedHash, { prefix: 'c17' });
      await ctx.releasesRepo.updateStage({ id: failedId, stage: 'FAILED', errorCode: 'test-failure' });

      expect((await ctx.service.getVersionSnapshot(slug)).publishedHash).toBe(publishedHash);
    });

    it('上线核验成功后导入线上 manifest 并切换快照指针（SYNCED）；失败或版本不匹配时 fail-open 记 FAILED', async () => {
      const newManifest = publicManifest([createSourceDoc(SYNC_SLUG, '已核验并在 Vercel 上线的正文内容 V2')], sha256);
      const targetHash = newManifest.items[0]!.hash;
      const relOk = await makeReleaseAtVerifying(SYNC_SLUG, targetHash, 'a'.repeat(64), { prefix: 'c17' });
      verifier.reset({ ok: true, verifiedHash: targetHash, htmlMatched: true, manifestMatched: true });
      vi.stubGlobal('fetch', vi.fn(async (url: string) =>
        url.includes('public-manifest.json')
          ? ({ ok: true, status: 200, json: async () => newManifest } as unknown as Response)
          : ({ ok: false, status: 404 } as unknown as Response),
      ));

      const okOut = await ctx.service.verify(relOk);
      expect(okOut).toMatchObject({
        verified: true, stage: 'PUBLISHED', assistantIndexState: 'SYNCED',
        publishedSnapshotId: newManifest.collectionHash, reason: null,
      });
      const active = await publicSnapshots.readActive();
      expect(active.collectionHash).toBe(newManifest.collectionHash);
      expect(active.items[0]?.body).toBe('已核验并在 Vercel 上线的正文内容 V2');
      expect(active.items[0]?.body).not.toContain('未发布的本地私有草稿');
      expect(await ctx.service.getVersionSnapshot(SYNC_SLUG)).toMatchObject({
        publishedHash: targetHash, indexedHash: targetHash,
      });

      const oldManifest = publicManifest([createSourceDoc(SYNC_SLUG, '历史版本已核验快照 V1')], sha256);
      await publicSnapshots.publish(oldManifest);
      const nextHash = 'c'.repeat(64);
      const rel500 = await makeReleaseAtVerifying(SYNC_SLUG, nextHash, oldManifest.items[0]!.hash, { prefix: 'c17' });
      verifier.reset({ ok: true, verifiedHash: nextHash, htmlMatched: true, manifestMatched: true });
      vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, text: async () => 'Err' } as unknown as Response)));

      const failOut = await ctx.service.verify(rel500);
      expect(failOut).toMatchObject({
        verified: true, stage: 'PUBLISHED', assistantIndexState: 'FAILED', reason: 'assistant-index-sync-failed',
      });
      expect((await publicSnapshots.readActive()).collectionHash).toBe(oldManifest.collectionHash);
      expect(await ctx.service.getVersionSnapshot(SYNC_SLUG)).toMatchObject({
        publishedHash: nextHash, indexedHash: oldManifest.items[0]!.hash,
      });

      const wrongManifest = publicManifest([createSourceDoc(SYNC_SLUG, '不同的正文内容')], sha256);
      const relMismatch = await makeReleaseAtVerifying(SYNC_SLUG, 'd'.repeat(64), 'a'.repeat(64), { prefix: 'c17' });
      verifier.reset({ ok: true, verifiedHash: 'd'.repeat(64), htmlMatched: true });
      vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => wrongManifest } as unknown as Response)));
      const mismatchOut = await ctx.service.verify(relMismatch);
      expect(mismatchOut.stage).toBe('PUBLISHED');
      expect(mismatchOut.assistantIndexState).toBe('FAILED');
    });

    it('版本历史落库/列表/详情/diff 闭环与正文漂移红线（appliedHash !== 当前文件拒绝记入）', async () => {
      const bodyV1 = '---\ntitle: 版本史\n---\n第一版正文\n';
      const h1 = 'b'.repeat(64);
      await fs.writeFile(path.join(ctx.contentDir, `${AVH_SLUG}.md`), bodyV1, 'utf8');
      verifier.reset({ ok: true, verifiedHash: h1, htmlMatched: true, manifestMatched: true });
      const rel1 = await makeReleaseAtVerifying(AVH_SLUG, h1, 'a'.repeat(64), {
        note: '首版发布', appliedFileHash: sha256(bodyV1), prefix: 'avh',
      });
      expect((await ctx.service.verify(rel1)).stage).toBe('PUBLISHED');

      const bodyV2 = '---\ntitle: 版本史\n---\n第二版正文，改了\n';
      const h2 = 'c'.repeat(64);
      await fs.writeFile(path.join(ctx.contentDir, `${AVH_SLUG}.md`), bodyV2, 'utf8');
      verifier.reset({ ok: true, verifiedHash: h2, htmlMatched: true, manifestMatched: true });
      const rel2 = await makeReleaseAtVerifying(AVH_SLUG, h2, 'a'.repeat(64), {
        note: '更新数据', appliedFileHash: sha256(bodyV2), prefix: 'avh',
      });
      expect((await ctx.service.verify(rel2)).stage).toBe('PUBLISHED');

      const history = await adminService.listVersions(AVH_SLUG);
      expect(history.versions.map((v) => v.version)).toEqual([2, 1]);
      expect(history.versions[0]?.note).toBe('更新数据');
      expect((await adminService.getVersion(AVH_SLUG, 1)).body).toBe(bodyV1);
      expect((await adminService.getVersion(AVH_SLUG, 2)).body).toBe(bodyV2);
      const diff = await adminService.diffVersions(AVH_SLUG, 1, 2);
      expect(diff.diff.hasChanges).toBe(true);
      expect(diff.diff.addedCount).toBeGreaterThan(0);

      // 重复 verify 不新增版本
      expect((await ctx.service.verify(rel2)).stage).toBe('PUBLISHED');
      expect((await versionStore.readIndex(AVH_SLUG))?.versions).toHaveLength(2);

      // 漂移红线
      const driftSlug = 'avh-drift-post';
      await fs.writeFile(path.join(ctx.contentDir, `${driftSlug}.md`), '---\ntitle: 漂移\n---\n新草稿\n', 'utf8');
      const appliedHash = 'd'.repeat(64);
      const relDrift = await makeReleaseAtVerifying(driftSlug, appliedHash, 'a'.repeat(64), {
        note: '漂移测试', appliedFileHash: appliedHash, prefix: 'avh',
      });
      verifier.reset({ ok: true, verifiedHash: appliedHash, htmlMatched: true, manifestMatched: true });
      expect((await ctx.service.verify(relDrift)).stage).toBe('PUBLISHED');
      expect(await versionStore.readIndex(driftSlug)).toBeNull();
    });
  });

  describe('面板 HTTP 端点（C20）', () => {
    const SLUG = 'c20-post';

    beforeAll(async () => {
      await fs.writeFile(
        path.join(ctx.contentDir, `${SLUG}.md`),
        buildTestPostRaw({ title: 'C20 发布面板文章', summary: 'C20 验收测试', body: '# C20 正文内容\n' }),
        'utf8',
      );
    });

    it('GET version / POST prepare / GET latest / POST release 鉴权与状态流转闭环', async () => {
      const verRes = await fetch(`${ctx.baseUrl}/admin/content/release/${SLUG}/version`, {
        headers: { 'x-admin-token': ADMIN_TOKEN },
      });
      expect(verRes.status).toBe(200);
      const verBody = await verRes.json();
      expect(verBody.workingHash).toMatch(/^[a-f0-9]{64}$/);
      expect(verBody.currentPublicHash).toMatch(/^[a-f0-9]{64}$/);
      expect(verBody.currentPublicHash).not.toBe(verBody.workingHash);
      expect(verBody).toHaveProperty('publishedHash');
      expect(verBody).toHaveProperty('indexedHash');

      const prepRes = await fetch(`${ctx.baseUrl}/admin/content/release/prepare`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-token': ADMIN_TOKEN },
        body: JSON.stringify({ slug: SLUG, versionNote: 'C20 测试发布' }),
      });
      expect(prepRes.status).toBe(201);
      const release = await prepRes.json();
      expect(release.id).toMatch(/^rel_/);
      expect(release.stage).toBe('PREPARED');
      expect(release.publishApproval.binding.action).toBe('publish-website');

      const latestRes = await fetch(`${ctx.baseUrl}/admin/content/release/target/${SLUG}/latest`, {
        headers: { 'x-admin-token': ADMIN_TOKEN },
      });
      expect(latestRes.status).toBe(200);
      expect(await latestRes.json()).toMatchObject({ id: release.id, stage: 'PREPARED' });

      const missingRes = await fetch(`${ctx.baseUrl}/admin/content/release`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-token': ADMIN_TOKEN },
        body: JSON.stringify({ slug: SLUG }),
      });
      expect(missingRes.status).toBe(400);
      expect(runner.calls).toBe(0);

      const triggerRes = await fetch(`${ctx.baseUrl}/admin/content/release`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-token': ADMIN_TOKEN },
        body: JSON.stringify({ slug: SLUG, releaseId: release.id }),
      });
      expect(triggerRes.status).toBe(201);
      const trigger = await triggerRes.json();
      expect(trigger.runId).toBeDefined();
      expect(['RUNNING', 'SUCCESS']).toContain(trigger.status);
      await waitForReleaseSettled(release.id);
    });
  });
});
