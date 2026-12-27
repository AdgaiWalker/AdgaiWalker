/**
 * Goodloop（goodloop.si）后台发布内核全链路集成测试（全部基于 os.tmpdir() 临时 bare 仓库，严禁触碰真实远端）：
 * 1. 插入「入门」第 1 篇：原两篇顺延，单 Commit 写入 docs/<slug>.md + content/goodloop-tree.json，退避核对 LIVE；
 * 2. 替换旧 .mdx 页：沿用旧 doc 网址、单 Commit 删除旧 .mdx 并写 .md、预览返回新旧 diff + 跨页被引用锚点 + MDX 组件提醒；
 * 3. 移动（组内调序与跨组迁移）与移出（iwalk 来源删文件 + 404 核对；原有页面保留文件只移出树）；
 * 4. 文章转换规则：仅保留 title、三类 [[双链]] 转换、代码块免疫、图片转 iwalk 完整地址、拒绝 ---js RCE；
 * 5. iwalk 草稿/私密文章允许发到 Goodloop 且不改动 iwalk 可见性；
 * 6. 真实 Nest HTTP 中间件边界（无 AdminToken 401、跨站 Origin 403、缺 confirm 400、主页节点拒绝 400）；
 * 7. 推送冲突（non-fast-forward 并发提交）自动重试 1 次并保留远端并发改动；
 * 8. 核对超时转 VERIFY_TIMEOUT + reconcile 手动重试收敛 + 私钥/token/凭据零泄露。
 */
import 'reflect-metadata';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { MiddlewareConsumer, Module, type NestModule } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { afterEach, describe, expect, it } from 'vitest';
import {
  listGoodloopContainers,
  validateGoodloopTree,
  type GoodloopTree,
} from '@walker/shared/goodloop';
import { FsContentFileRepository } from '../adapters/fs-content-file.repository';
import { FsContentLock } from '../adapters/fs-content-lock';
import { PrismaAdapter } from '../adapters/prisma.adapter';
import { AdminRequestLogMiddleware } from '../auth/admin-request-log.middleware';
import { AdminTokenMiddleware } from '../auth/admin-token.middleware';
import { SameOriginMiddleware } from '../auth/same-origin.middleware';
import { getApiErrorCode } from '../common/http-error';
import { convertIwalkArticleToGoodloop } from './goodloop-converter';
import { GoodloopSyncController } from './goodloop-sync.controller';
import type {
  GoodloopLiveVerifierPort,
  GoodloopLiveVerifyInput,
  GoodloopLiveVerifyResult,
} from './goodloop-sync.remote';
import {
  GoodloopSyncService,
  sanitizeGoodloopErrorMessage,
} from './goodloop-sync.service';
import { GoodloopSyncStore } from './goodloop-sync.store';

const execFileAsync = promisify(execFile);

const ENV_KEYS = [
  'WALKER_GOODLOOP_REPO_DIR',
  'WALKER_GOODLOOP_SITE_URL',
  'WALKER_GOODLOOP_VERIFY_DELAY_MS',
  'WALKER_ADMIN_TOKEN',
  'CONTENT_LOG_DIR',
  'PUBLIC_SITE_URL',
] as const;

const savedEnv = new Map<string, string | undefined>();
for (const key of ENV_KEYS) savedEnv.set(key, process.env[key]);

afterEach(() => {
  for (const key of ENV_KEYS) {
    const prev = savedEnv.get(key);
    if (prev === undefined) delete process.env[key];
    else process.env[key] = prev;
  }
});

function initialGoodloopTree(): GoodloopTree {
  return {
    id: 'goodloop',
    parentId: null,
    children: [
      { id: 'home', title: 'DIYBOT 工作手册', kind: 'home', route: '/' },
      {
        id: 'prompt-handbook',
        title: 'Prompt 手册',
        kind: 'section',
        children: [
          { id: 'guide', title: '手册说明', kind: 'group', pages: [{ doc: 'handbook' }] },
          {
            id: 'beginner',
            title: '入门',
            kind: 'group',
            pages: [{ doc: 'first-task' }, { doc: 'install' }],
          },
          { id: 'apprentice', title: '学徒', kind: 'group', pages: [{ doc: 'apprentice' }] },
          {
            id: 'expert',
            title: '高手',
            kind: 'group',
            pages: [{ doc: 'advanced' }, { doc: 'review-bot' }],
          },
        ],
      },
      { id: 'information', title: '信息', kind: 'section', pages: [{ doc: 'information' }] },
      { id: 'tools', title: '工具', kind: 'section', pages: [{ doc: 'tools' }] },
      { id: 'log', title: '日志', kind: 'section', pages: [{ doc: 'log' }] },
      {
        id: 'github',
        title: 'GitHub',
        kind: 'external',
        href: 'https://github.com/AdgaiWalker/deepseek-bot-guide',
      },
    ],
  };
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd, windowsHide: true });
  return stdout.trim();
}

interface TestWorkspace {
  root: string;
  bareDir: string;
  wikiDir: string;
  contentLogDir: string;
  stateFile: string;
  lockFile: string;
  cleanup: () => Promise<void>;
}

async function createTestWorkspace(): Promise<TestWorkspace> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'walker-goodloop-e2e-'));
  const bareDir = path.join(root, 'goodloop-bare.git');
  const wikiDir = path.join(root, 'wiki-work');
  const contentLogDir = path.join(root, 'content-log');
  const stateFile = path.join(root, 'goodloop-sync-state.json');
  const lockFile = path.join(root, 'content.lock');

  await fs.mkdir(bareDir, { recursive: true });
  await fs.mkdir(wikiDir, { recursive: true });
  await fs.mkdir(contentLogDir, { recursive: true });

  await git(bareDir, ['init', '--bare', '--initial-branch=main']);
  await git(wikiDir, ['init', '--initial-branch=main']);
  await git(wikiDir, ['config', 'user.name', 'Test User']);
  await git(wikiDir, ['config', 'user.email', 'test@iwalk.pro']);
  await git(wikiDir, ['remote', 'add', 'origin', bareDir]);

  await fs.mkdir(path.join(wikiDir, 'content'), { recursive: true });
  await fs.mkdir(path.join(wikiDir, 'docs'), { recursive: true });

  await fs.writeFile(
    path.join(wikiDir, 'content/goodloop-tree.json'),
    `${JSON.stringify(initialGoodloopTree(), null, 2)}\n`,
    'utf8',
  );

  const initialDocs: Record<string, string> = {
    'handbook.mdx': '---\ntitle: 这本手册怎么读\n---\n\n从[入门](/start/first-task#assign)开始。\n',
    'first-task.mdx': [
      '---',
      'title: 对照三份资料，做一个决定',
      'hide_title: true',
      '---',
      '',
      "import CopyPrompt from '@site/src/components/CopyPrompt';",
      '',
      '## 把任务交给 Bot {/* #assign */}',
      '',
      '<CopyPrompt name="first-assignment" label="首课完整派单" />',
      '',
      '## 方法与工具 {/* #tools */}',
      '',
      '## 换成自己的问题 {/* #transfer */}',
      '',
    ].join('\n'),
    'install.mdx': '---\ntitle: 安装指引\n---\n\n下载并连接 Bot。\n',
    'apprentice.mdx': '---\ntitle: 把跑通的任务变成派单\n---\n\n复用派单。\n',
    'advanced.mdx': '---\ntitle: 让两个 Bot 交接与复核\n---\n\n多 Bot 协作。\n',
    'review-bot.mdx': '---\ntitle: 复核 Bot 配方\n---\n\n复核步骤。\n',
    'information.md': '---\ntitle: 信息\n---\n\n账号与环境信息。\n',
    'tools.md': [
      '---',
      'title: 工具',
      '---',
      '',
      '- [空白派单模板](/start/first-task#transfer)',
      '- [验收清单](/start/first-task#tools)',
      '',
    ].join('\n'),
    'log.mdx': '---\ntitle: 日志\n---\n\n更新记录。\n',
  };

  for (const [name, content] of Object.entries(initialDocs)) {
    await fs.writeFile(path.join(wikiDir, 'docs', name), content, 'utf8');
  }

  await git(wikiDir, ['add', '.']);
  await git(wikiDir, ['commit', '-m', 'init goodloop tree']);
  await git(wikiDir, ['push', '-u', 'origin', 'main']);

  // 准备三类 iwalk 文章：公开文章、已发 Goodloop 的联动目标、私密/草稿文章
  await fs.writeFile(
    path.join(contentLogDir, 'public-ref.md'),
    [
      '---',
      'title: 公开参考文章',
      'visibility: public',
      'hall: see',
      'aiUsePolicy:',
      '  level: AI-2',
      '---',
      '',
      '这是 iwalk 公开站上的文章。',
    ].join('\n'),
    'utf8',
  );

  await fs.writeFile(
    path.join(contentLogDir, 'secret-draft.md'),
    [
      '---',
      'title: 私密草稿笔记',
      'visibility: private',
      'published: false',
      'hall: build',
      'series: private-series',
      'aiUsePolicy:',
      '  level: AI-0',
      '---',
      '',
      '这是私密文章，只在 Goodloop 展示，不公开到 iwalk。',
      '',
      '参见 [[install|安装步骤]]、[[public-ref|公开参考]] 与 [[unwritten-idea|未公开想法]]。',
      '',
      '![架构图](/images/arch.png)',
      '![本地图](./diagram.png)',
      '![裸名图](skill结构图.png)',
      '![外链图](https://cdn.example.com/ok.png)',
      '',
      '行内代码 `[[unwritten-idea]]` 和 `![img](/images/x.png)` 不应被改写。',
      '',
      '```md',
      '[[public-ref]]',
      '![代码块图](/images/code.png)',
      '```',
    ].join('\n'),
    'utf8',
  );

  await fs.writeFile(
    path.join(contentLogDir, 'new-beginner-guide.md'),
    [
      '---',
      'title: 零基础第一课（新版）',
      'visibility: draft',
      'hall: use',
      '---',
      '',
      '用最小步骤先跑通一个可以核对的结果。',
      '',
      '## 换成自己的问题 {#transfer}',
      '',
      '把自己的材料填进来试试。',
    ].join('\n'),
    'utf8',
  );

  return {
    root,
    bareDir,
    wikiDir,
    contentLogDir,
    stateFile,
    lockFile,
    cleanup: () => fs.rm(root, { recursive: true, force: true }),
  };
}

async function waitFor<T>(fn: () => Promise<T>, predicate: (v: T) => boolean, timeoutMs = 3000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last = await fn();
  while (!predicate(last) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 20));
    last = await fn();
  }
  return last;
}

describe('Goodloop 后台发布内核全链路集成测试', () => {
  it('1) 插入第 1 篇顺延 + 单 Commit 推送 + 私密草稿可发 + 退避核对转 LIVE + 三类双链与图片转换', async () => {
    const ws = await createTestWorkspace();
    try {
      process.env.WALKER_GOODLOOP_REPO_DIR = ws.wikiDir;
      process.env.WALKER_GOODLOOP_SITE_URL = 'https://goodloop.si';
      process.env.WALKER_GOODLOOP_VERIFY_DELAY_MS = '15';
      process.env.CONTENT_LOG_DIR = ws.contentLogDir;
      process.env.PUBLIC_SITE_URL = 'https://www.iwalk.pro';

      const verifyCalls: GoodloopLiveVerifyInput[] = [];
      const fakeVerifier: GoodloopLiveVerifierPort = {
        async verifyLivePage(input): Promise<GoodloopLiveVerifyResult> {
          verifyCalls.push(input);
          // 第 1 次模拟 Vercel 还在构建，第 2 次上线成功
          if (verifyCalls.length === 1) {
            return { ok: false, statusCode: 404, reason: 'goodloop-http-404' };
          }
          return { ok: true, statusCode: 200 };
        },
      };

      const store = new GoodloopSyncStore(ws.stateFile);
      const contentRepo = new FsContentFileRepository();
      const contentLock = new FsContentLock(ws.lockFile);
      const service = new GoodloopSyncService(store, contentRepo, contentLock, {
        liveVerifier: fakeVerifier,
      });

      // 只读预览：验证三类双链、图片转完整地址、只留 title、草稿可预览
      const preview = await service.previewPublish({
        slug: 'secret-draft',
        target: { mode: 'insert', groupId: 'beginner', position: 'first' },
      });

      expect(preview.mode).toBe('insert');
      expect(preview.doc).toBe('secret-draft');
      expect(preview.url).toBe('https://goodloop.si/start/secret-draft');
      expect(preview.markdown).toMatch(/^---\ntitle: 私密草稿笔记\n---\n\n/);
      expect(preview.markdown).not.toContain('aiUsePolicy');
      expect(preview.markdown).not.toContain('visibility:');
      expect(preview.markdown).not.toContain('hall:');
      expect(preview.markdown).not.toContain('series:');

      // 三类双链校验
      expect(preview.markdown).toContain('[安装步骤](/start/install)');
      expect(preview.markdown).toContain('[公开参考](https://www.iwalk.pro/posts/public-ref)');
      expect(preview.markdown).toContain('未公开想法');
      expect(preview.markdown).not.toContain('[[unwritten-idea|未公开想法]]');
      expect(preview.unresolvedWikiLinks).toEqual([
        { raw: '[[unwritten-idea|未公开想法]]', targetSlug: 'unwritten-idea', label: '未公开想法' },
      ]);
      expect(preview.resolvedWikiLinks).toEqual([
        {
          raw: '[[install|安装步骤]]',
          targetSlug: 'install',
          label: '安装步骤',
          destination: 'goodloop',
          href: '/start/install',
        },
        {
          raw: '[[public-ref|公开参考]]',
          targetSlug: 'public-ref',
          label: '公开参考',
          destination: 'iwalk',
          href: 'https://www.iwalk.pro/posts/public-ref',
        },
      ]);

      // 图片绝对化 + 代码块免疫
      expect(preview.markdown).toContain('![架构图](https://www.iwalk.pro/images/arch.png)');
      expect(preview.markdown).toContain('![本地图](https://www.iwalk.pro/diagram.png)');
      expect(preview.markdown).toContain('![裸名图](https://www.iwalk.pro/skill结构图.png)');
      expect(preview.markdown).toContain('![外链图](https://cdn.example.com/ok.png)');
      expect(preview.markdown).toContain('`[[unwritten-idea]]`');
      expect(preview.markdown).toContain('![代码块图](/images/code.png)');

      // 执行发布
      const commitsBefore = Number(await git(ws.bareDir, ['rev-list', '--count', 'main']));
      const published = await service.publish({
        slug: 'secret-draft',
        target: { mode: 'insert', groupId: 'beginner', position: 'first' },
        confirm: true,
        idempotencyKey: 'pub-secret-1',
      });

      expect(published.record.state).toBe('VERIFYING');
      expect(published.record.commit).toBeTruthy();

      // 确认远端只增加了 1 个原子提交，且同时包含 docs/secret-draft.md 与 content/goodloop-tree.json
      const commitsAfter = Number(await git(ws.bareDir, ['rev-list', '--count', 'main']));
      expect(commitsAfter).toBe(commitsBefore + 1);
      const changedFiles = (
        await git(ws.bareDir, ['diff-tree', '--no-commit-id', '--name-only', '-r', 'main'])
      )
        .split('\n')
        .sort();
      expect(changedFiles).toEqual(['content/goodloop-tree.json', 'docs/secret-draft.md']);

      // 入门分组顺序：secret-draft 在第 1 位，原两篇顺延（私密源稿显式标记 sourcePublic: false 防止 Goodloop 渲染 404 死链）
      const beginner = listGoodloopContainers(published.tree!).find((c) => c.id === 'beginner')!;
      expect(beginner.pages).toEqual([
        { doc: 'secret-draft', source: 'iwalk:secret-draft', sourcePublic: false },
        { doc: 'first-task' },
        { doc: 'install' },
      ]);
      expect(validateGoodloopTree(published.tree!).ok).toBe(true);

      // 确认 iwalk 原文章依然是 private，未被修改
      const iwalkRaw = await fs.readFile(path.join(ws.contentLogDir, 'secret-draft.md'), 'utf8');
      expect(iwalkRaw).toContain('visibility: private');

      // 同 idempotencyKey 幂等去重：不产生第二个提交
      const dup = await service.publish({
        slug: 'secret-draft',
        target: { mode: 'insert', groupId: 'beginner', position: 'first' },
        confirm: true,
        idempotencyKey: 'pub-secret-1',
      });
      expect(dup.deduplicated).toBe(true);
      expect(Number(await git(ws.bareDir, ['rev-list', '--count', 'main']))).toBe(commitsAfter);

      // 等待退避核对自动收敛至 LIVE
      const finalStatus = await waitFor(
        () => service.getStatus('secret-draft'),
        (s) => s.record?.state === 'LIVE',
      );
      expect(finalStatus.record?.state).toBe('LIVE');
      expect(finalStatus.location?.groupId).toBe('beginner');
      expect(finalStatus.location?.index).toBe(0);
      expect(verifyCalls.length).toBeGreaterThanOrEqual(2);
      expect(verifyCalls[0]?.url).toBe('https://goodloop.si/start/secret-draft');
      expect(verifyCalls[0]?.expectedTitle).toBe('私密草稿笔记');

      service.onModuleDestroy();
    } finally {
      await ws.cleanup();
    }
  });

  it('2) 替换旧 .mdx 页：预览报出被引用锚点与组件提醒、沿用旧 doc 网址并单 Commit 删除旧 .mdx、支持后续原位更新', async () => {
    const ws = await createTestWorkspace();
    try {
      process.env.WALKER_GOODLOOP_REPO_DIR = ws.wikiDir;
      process.env.CONTENT_LOG_DIR = ws.contentLogDir;

      const store = new GoodloopSyncStore(ws.stateFile);
      const service = new GoodloopSyncService(
        store,
        new FsContentFileRepository(),
        new FsContentLock(ws.lockFile),
        { liveVerifier: { verifyLivePage: async () => ({ ok: true, statusCode: 200 }) } },
      );

      const preview = await service.previewPublish({
        slug: 'new-beginner-guide',
        target: { mode: 'replace', doc: 'first-task' },
      });

      expect(preview.mode).toBe('replace');
      expect(preview.doc).toBe('first-task');
      expect(preview.url).toBe('https://goodloop.si/start/first-task');
      expect(preview.replacedHasComponents).toBe(true);
      expect(preview.existingMarkdown).toContain('CopyPrompt');
      expect(preview.diff.hasChanges).toBe(true);

      // 精准检出被 handbook.mdx 与 tools.md 引用的锚点，并标明 #transfer 在新文中已保留而 #assign/#tools 缺失
      expect(preview.referencedAnchors).toEqual([
        { anchor: '#assign', referencedBy: ['docs/handbook.mdx'], presentInNew: false },
        { anchor: '#tools', referencedBy: ['docs/tools.md'], presentInNew: false },
        { anchor: '#transfer', referencedBy: ['docs/tools.md'], presentInNew: true },
      ]);
      expect(preview.warnings.some((w) => w.includes('组件'))).toBe(true);
      expect(preview.warnings.some((w) => w.includes('#assign'))).toBe(true);

      // 执行替换
      const res = await service.publish({
        slug: 'new-beginner-guide',
        target: { mode: 'replace', doc: 'first-task' },
        confirm: true,
      });

      expect(res.record.doc).toBe('first-task');
      expect(res.record.url).toBe('https://goodloop.si/start/first-task');

      // 单 Commit 必须删除 docs/first-task.mdx、写入 docs/first-task.md 并更新 goodloop-tree.json
      const statusLines = (
        await git(ws.bareDir, ['diff-tree', '--no-commit-id', '--name-status', '-r', 'main'])
      )
        .split('\n')
        .sort();
      expect(statusLines).toEqual([
        'A\tdocs/first-task.md',
        'D\tdocs/first-task.mdx',
        'M\tcontent/goodloop-tree.json',
      ]);

      // 本地工作区同步：.mdx 已删除，.md 已落盘
      await expect(fs.access(path.join(ws.wikiDir, 'docs/first-task.mdx'))).rejects.toThrow();
      const writtenMd = await fs.readFile(path.join(ws.wikiDir, 'docs/first-task.md'), 'utf8');
      expect(writtenMd).toContain('title: 零基础第一课（新版）');

      // 树中位置不变，仅标记 source: iwalk:new-beginner-guide（草稿源自动标 sourcePublic: false）
      const beginner = listGoodloopContainers(res.tree!).find((c) => c.id === 'beginner')!;
      expect(beginner.pages).toEqual([
        { doc: 'first-task', source: 'iwalk:new-beginner-guide', sourcePublic: false },
        { doc: 'install' },
      ]);

      // 再次更新文章后不传 target 即可顺带原位更新 Goodloop 那页
      await fs.writeFile(
        path.join(ws.contentLogDir, 'new-beginner-guide.md'),
        '---\ntitle: 零基础第一课（第 2 版）\nvisibility: draft\n---\n\n更新后的正文内容。\n',
        'utf8',
      );
      const updated = await service.publish({
        slug: 'new-beginner-guide',
        confirm: true,
      });
      expect(updated.record.doc).toBe('first-task');
      expect(updated.record.expectedTitle).toBe('零基础第一课（第 2 版）');
      const updatedMd = await fs.readFile(path.join(ws.wikiDir, 'docs/first-task.md'), 'utf8');
      expect(updatedMd).toContain('更新后的正文内容。');

      service.onModuleDestroy();
    } finally {
      await ws.cleanup();
    }
  });

  it('3) 移动（调顺序/换格子）与移出（iwalk 来源删文件；原有页面只从树移出并保留文件）', async () => {
    const ws = await createTestWorkspace();
    try {
      process.env.WALKER_GOODLOOP_REPO_DIR = ws.wikiDir;
      process.env.WALKER_GOODLOOP_VERIFY_DELAY_MS = '15';
      process.env.CONTENT_LOG_DIR = ws.contentLogDir;

      const absentChecked: string[] = [];
      const service = new GoodloopSyncService(
        new GoodloopSyncStore(ws.stateFile),
        new FsContentFileRepository(),
        new FsContentLock(ws.lockFile),
        {
          liveVerifier: {
            async verifyLivePage(input) {
              if (input.mode === 'absent') absentChecked.push(input.url);
              return { ok: true, statusCode: input.mode === 'absent' ? 404 : 200 };
            },
          },
        },
      );

      // 先发布一篇 iwalk 文章到 beginner 末尾
      await service.publish({
        slug: 'public-ref',
        target: { mode: 'insert', groupId: 'beginner', position: 'last' },
        confirm: true,
      });

      // 组内上移到 index 0
      const movedUp = await service.move({
        doc: 'public-ref',
        targetGroupId: 'beginner',
        position: { index: 0 },
        confirm: true,
      });
      expect(
        listGoodloopContainers(movedUp.tree!).find((c) => c.id === 'beginner')!.pages.map((p) => p.doc),
      ).toEqual(['public-ref', 'first-task', 'install']);

      // 换格子：移到 tools 分组末尾
      const movedCross = await service.move({
        doc: 'public-ref',
        targetGroupId: 'tools',
        position: 'last',
        confirm: true,
      });
      expect(
        listGoodloopContainers(movedCross.tree!).find((c) => c.id === 'tools')!.pages,
      ).toEqual([{ doc: 'tools' }, { doc: 'public-ref', source: 'iwalk:public-ref' }]);

      // 移出 iwalk 来源页面：必须删除 docs/public-ref.md 并从树移除
      const removedIwalk = await service.remove({ doc: 'public-ref', confirm: true });
      expect(removedIwalk.record.removedFile).toBe(true);
      await expect(fs.access(path.join(ws.wikiDir, 'docs/public-ref.md'))).rejects.toThrow();
      const diffIwalk = (
        await git(ws.bareDir, ['diff-tree', '--no-commit-id', '--name-status', '-r', 'main'])
      )
        .split('\n')
        .sort();
      expect(diffIwalk).toEqual(['D\tdocs/public-ref.md', 'M\tcontent/goodloop-tree.json']);

      const settled = await waitFor(
        () => service.getStatus('public-ref'),
        (s) => s.record?.state === 'REMOVED',
      );
      expect(settled.record?.state).toBe('REMOVED');
      expect(absentChecked).toContain('https://goodloop.si/start/public-ref');

      // 移出原有页面 review-bot：只从树移除，docs/review-bot.mdx 必须保留！
      const removedNative = await service.remove({ doc: 'review-bot', confirm: true });
      expect(removedNative.record.state).toBe('REMOVED');
      expect(removedNative.record.removedFile).toBe(false);
      expect(
        listGoodloopContainers(removedNative.tree!).find((c) => c.id === 'expert')!.pages,
      ).toEqual([{ doc: 'advanced' }]);
      await expect(fs.access(path.join(ws.wikiDir, 'docs/review-bot.mdx'))).resolves.toBeUndefined();
      const diffNative = (
        await git(ws.bareDir, ['diff-tree', '--no-commit-id', '--name-status', '-r', 'main'])
      )
        .split('\n')
        .sort();
      expect(diffNative).toEqual(['M\tcontent/goodloop-tree.json']);

      service.onModuleDestroy();
    } finally {
      await ws.cleanup();
    }
  });

  it('4) 推送冲突（non-fast-forward）自动重试 1 次并保留远端并发改动', async () => {
    const ws = await createTestWorkspace();
    const peerDir = path.join(ws.root, 'peer-clone');
    try {
      process.env.WALKER_GOODLOOP_REPO_DIR = ws.wikiDir;
      process.env.CONTENT_LOG_DIR = ws.contentLogDir;

      // 另一个协作者先克隆并向远端推送一次提交（让 ws.wikiDir 落后 1 个提交）
      await git(ws.root, ['clone', ws.bareDir, peerDir]);
      await git(peerDir, ['config', 'user.name', 'Peer']);
      await git(peerDir, ['config', 'user.email', 'peer@iwalk.pro']);

      const peerTree = initialGoodloopTree();
      const logSection = peerTree.children.find((n) => n.id === 'log');
      if (logSection && logSection.kind === 'section' && Array.isArray(logSection.pages)) {
        logSection.pages.push({ doc: 'peer-note' });
      }
      await fs.writeFile(path.join(peerDir, 'docs/peer-note.md'), '---\ntitle: 并发笔记\n---\n\n内容。\n', 'utf8');
      await fs.writeFile(
        path.join(peerDir, 'content/goodloop-tree.json'),
        `${JSON.stringify(peerTree, null, 2)}\n`,
        'utf8',
      );
      await git(peerDir, ['add', '.']);
      await git(peerDir, ['commit', '-m', 'peer concurrent commit']);
      await git(peerDir, ['push', 'origin', 'main']);

      const service = new GoodloopSyncService(
        new GoodloopSyncStore(ws.stateFile),
        new FsContentFileRepository(),
        new FsContentLock(ws.lockFile),
        { liveVerifier: { verifyLivePage: async () => ({ ok: true, statusCode: 200 }) } },
      );

      // 本地 ws.wikiDir 尚未 fetch；发布时应自动基于最新 remoteTip 重建树，不丢失 peer-note！
      const res = await service.publish({
        slug: 'public-ref',
        target: { mode: 'insert', groupId: 'tools', position: 'last' },
        confirm: true,
      });

      const logContainer = listGoodloopContainers(res.tree!).find((c) => c.id === 'log')!;
      const toolsContainer = listGoodloopContainers(res.tree!).find((c) => c.id === 'tools')!;
      expect(logContainer.pages.map((p) => p.doc)).toEqual(['log', 'peer-note']);
      expect(toolsContainer.pages.map((p) => p.doc)).toEqual(['tools', 'public-ref']);

      service.onModuleDestroy();
    } finally {
      await ws.cleanup();
    }
  });

  it('5) 真实 Nest HTTP 中间件边界（401/403/400）+ 禁止写入 home 节点 + 拒绝 ---js RCE', async () => {
    const ws = await createTestWorkspace();
    try {
      process.env.WALKER_GOODLOOP_REPO_DIR = ws.wikiDir;
      process.env.CONTENT_LOG_DIR = ws.contentLogDir;
      process.env.WALKER_ADMIN_TOKEN = 'test-admin-secret-token';

      const store = new GoodloopSyncStore(ws.stateFile);
      const service = new GoodloopSyncService(
        store,
        new FsContentFileRepository(),
        new FsContentLock(ws.lockFile),
        { liveVerifier: { verifyLivePage: async () => ({ ok: true, statusCode: 200 }) } },
      );

      @Module({
        controllers: [GoodloopSyncController],
        providers: [
          { provide: GoodloopSyncService, useValue: service },
          {
            provide: PrismaAdapter,
            useValue: {
              requireClient: () => ({
                adminRequestLog: {
                  create: async () => ({ id: 'log-1' }),
                  update: async () => ({ id: 'log-1' }),
                },
              }),
            },
          },
          AdminTokenMiddleware,
          SameOriginMiddleware,
          AdminRequestLogMiddleware,
        ],
      })
      class TestHttpModule implements NestModule {
        configure(consumer: MiddlewareConsumer) {
          consumer
            .apply(AdminTokenMiddleware, SameOriginMiddleware, AdminRequestLogMiddleware)
            .forRoutes('*');
        }
      }

      const moduleRef = await Test.createTestingModule({ imports: [TestHttpModule] }).compile();
      const app = moduleRef.createNestApplication();
      await app.init();
      await app.listen(0, '127.0.0.1');

      try {
        const address = app.getHttpServer().address() as { port: number };
        const baseUrl = `http://127.0.0.1:${address.port}`;

        // 无 token → 401
        const unauth = await fetch(`${baseUrl}/admin/goodloop/tree`);
        expect(unauth.status).toBe(401);

        // 跨站 Origin → 403
        const crossOrigin = await fetch(`${baseUrl}/admin/goodloop/publish`, {
          method: 'POST',
          headers: {
            'x-admin-token': 'test-admin-secret-token',
            origin: 'https://evil.example.com',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ slug: 'public-ref', confirm: true }),
        });
        expect(crossOrigin.status).toBe(403);

        // 缺 confirm: true → 400
        const noConfirm = await fetch(`${baseUrl}/admin/goodloop/publish`, {
          method: 'POST',
          headers: {
            'x-admin-token': 'test-admin-secret-token',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            slug: 'public-ref',
            target: { mode: 'insert', groupId: 'tools', position: 'last' },
          }),
        });
        expect(noConfirm.status).toBe(400);

        // 试图写入 home 节点 → 400
        const badHome = await fetch(`${baseUrl}/admin/goodloop/publish`, {
          method: 'POST',
          headers: {
            'x-admin-token': 'test-admin-secret-token',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            slug: 'public-ref',
            target: { mode: 'insert', groupId: 'home', position: 'first' },
            confirm: true,
          }),
        });
        expect(badHome.status).toBe(400);

        // 正常获取树 → 200
        const treeRes = await fetch(`${baseUrl}/admin/goodloop/tree`, {
          headers: { 'x-admin-token': 'test-admin-secret-token' },
        });
        expect(treeRes.status).toBe(200);
        const treeBody = (await treeRes.json()) as { enabled: boolean; pages: Array<{ doc: string }> };
        expect(treeBody.enabled).toBe(true);
        expect(treeBody.pages.length).toBe(9);
      } finally {
        await app.close();
      }

      // 安全回归：拒绝 gray-matter ---js RCE
      const rceRaw = '---js\n{ title: (globalThis.__GL_RCE = true, "pwn") }\n---\n正文\n';
      expect(() =>
        convertIwalkArticleToGoodloop({
          slug: 'rce-test',
          rawMarkdown: rceRaw,
          goodloopDocByIwalkSlug: new Map(),
          goodloopDocIds: new Set(),
          publicIwalkSlugs: new Set(),
        }),
      ).toThrow(/unsafe-frontmatter-engine/);
      expect((globalThis as Record<string, unknown>).__GL_RCE).toBeUndefined();
    } finally {
      await ws.cleanup();
    }
  });

  it('6) 上线核对超时落 VERIFY_TIMEOUT + reconcile 重试收敛 + 私钥/token 零泄露', async () => {
    const ws = await createTestWorkspace();
    try {
      process.env.WALKER_GOODLOOP_REPO_DIR = ws.wikiDir;
      process.env.WALKER_GOODLOOP_VERIFY_DELAY_MS = '10';
      process.env.CONTENT_LOG_DIR = ws.contentLogDir;

      let liveReady = false;
      const service = new GoodloopSyncService(
        new GoodloopSyncStore(ws.stateFile),
        new FsContentFileRepository(),
        new FsContentLock(ws.lockFile),
        {
          verifyBackoffDelaysMs: [10, 10],
          liveVerifier: {
            async verifyLivePage() {
              if (!liveReady) {
                return { ok: false, statusCode: 404, reason: 'goodloop-http-404' };
              }
              return { ok: true, statusCode: 200 };
            },
          },
        },
      );

      await service.publish({
        slug: 'public-ref',
        target: { mode: 'insert', groupId: 'log', position: 'last' },
        confirm: true,
      });

      const timedOut = await waitFor(
        () => service.getStatus('public-ref'),
        (s) => s.record?.state === 'VERIFY_TIMEOUT',
      );
      expect(timedOut.record?.state).toBe('VERIFY_TIMEOUT');

      // 线上部署完成后用户点击重试核对
      liveReady = true;
      const reconciled = await service.reconcile('public-ref');
      expect(reconciled.record.state).toBe('LIVE');

      // 错误脱敏校验：绝不泄露内嵌 URL 凭据、GitHub PAT 或私钥
      const leakedInput =
        'push failed for https://dora:ghp_secretToken1234567890@github.com/AdgaiWalker/deepseek-bot-guide.git Bearer mySuperSecretJwtToken123 -----BEGIN PRIVATE KEY-----\nSECRET\n-----END PRIVATE KEY-----';
      const cleaned = sanitizeGoodloopErrorMessage(leakedInput);
      expect(cleaned).not.toContain('ghp_secretToken1234567890');
      expect(cleaned).not.toContain('mySuperSecretJwtToken123');
      expect(cleaned).not.toContain('SECRET');

      // 校验未配置或无效目录不抛未捕获敏感路径
      process.env.WALKER_GOODLOOP_REPO_DIR = path.join(ws.root, 'not-a-repo');
      await expect(
        service.remove({ doc: 'log', confirm: true }),
      ).rejects.toSatisfy((err: unknown) => getApiErrorCode(err) === 'goodloop-repo-unavailable');

      service.onModuleDestroy();
    } finally {
      await ws.cleanup();
    }
  });

  it('7) 远端由其他终端推送新页面后，getTree() 无需本地 git pull 即刻返回最新目录树', async () => {
    const ws = await createTestWorkspace();
    try {
      process.env.WALKER_GOODLOOP_REPO_DIR = ws.wikiDir;
      process.env.CONTENT_LOG_DIR = ws.contentLogDir;

      const service = new GoodloopSyncService(
        new GoodloopSyncStore(ws.stateFile),
        new FsContentFileRepository(),
        new FsContentLock(ws.lockFile),
      );

      const before = await service.getTree();
      expect(before.enabled).toBe(true);
      expect(before.pageTitles['remote-added']).toBeUndefined();

      // 从独立克隆直接向 bare origin 推送新页面，模拟另一台设备或 GitHub 网页更新
      const peerDir = path.join(ws.root, 'peer-clone');
      await git(ws.root, ['clone', ws.bareDir, peerDir]);
      await git(peerDir, ['config', 'user.email', 'peer@example.com']);
      await git(peerDir, ['config', 'user.name', 'Peer']);
      await fs.writeFile(
        path.join(peerDir, 'docs', 'remote-added.md'),
        '---\ntitle: 远端新增手册页\n---\n\n# 远端新增手册页\n\n来自另一台设备。\n',
        'utf8',
      );
      const treePath = path.join(peerDir, 'content', 'goodloop-tree.json');
      const peerTree = JSON.parse(await fs.readFile(treePath, 'utf8'));
      peerTree.children
        .find((n: { id: string }) => n.id === 'tools')
        .pages.push({ doc: 'remote-added' });
      await fs.writeFile(treePath, `${JSON.stringify(peerTree, null, 2)}\n`, 'utf8');
      await git(peerDir, ['add', '.']);
      await git(peerDir, ['commit', '-m', 'feat: add remote page']);
      await git(peerDir, ['push', 'origin', 'main']);

      // 未对 ws.wikiDir 执行 git pull，getTree() 应直接读取远端最新状态
      const after = await service.getTree();
      expect(after.enabled).toBe(true);
      expect(after.pageTitles['remote-added']).toBe('远端新增手册页');
      expect(after.pages.some((p) => p.doc === 'remote-added')).toBe(true);

      service.onModuleDestroy();
    } finally {
      await ws.cleanup();
    }
  });
});
