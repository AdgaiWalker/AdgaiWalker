import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildTranslationTemplate } from '@walker/shared/i18n';
import { FsContentFileRepository } from '../adapters/fs-content-file.repository';
import { ApiError } from '../common/http-error';
import {
  deleteArticleTranslation,
  getArticleTranslation,
  listArticleTranslations,
  publishArticleTranslation,
  saveArticleTranslation,
  type TranslationServiceDeps,
} from './content-translations.helper';

const PRIMARY_RAW = `---
title: 示例文章
summary: 这是一篇示例文章
date: 2026-12-13
updated: 2026-12-13
type: knowledge
form: note
domain: ai
intent: share
valueMode: insight
visibility: public
aiUsePolicy:
  level: open
  readable: true
  citable: true
  actionable: false
  reason: test
---

正文内容。
`;

describe('Admin 译文读写与 L3 确认守卫', () => {
  let tmpDir: string;
  let prevContentLogDir: string | undefined;
  let repo: FsContentFileRepository;
  let deps: TranslationServiceDeps;
  let audits: Array<{ action: string; targetId: string; outcome: string }>;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'walker-i18n-test-'));
    prevContentLogDir = process.env.CONTENT_LOG_DIR;
    process.env.CONTENT_LOG_DIR = tmpDir;
    await fs.writeFile(path.join(tmpDir, 'demo-post.md'), PRIMARY_RAW, 'utf8');
    repo = new FsContentFileRepository();
    audits = [];
    deps = {
      files: repo,
      withContentWriteLock: async (_owner, fn) => fn(),
      writeAudit: async (action, targetId, outcome) => {
        audits.push({ action, targetId, outcome });
      },
    };
  });

  afterEach(async () => {
    if (prevContentLogDir === undefined) delete process.env.CONTENT_LOG_DIR;
    else process.env.CONTENT_LOG_DIR = prevContentLogDir;
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('新建、乐观锁冲突、更新、过期检测与本地删除完整闭环', async () => {
    const initial = await listArticleTranslations(deps, 'demo-post');
    expect(initial.items).toEqual([
      expect.objectContaining({ locale: 'en', exists: false, status: 'missing' }),
    ]);

    const emptyDetail = await getArticleTranslation(deps, 'demo-post', 'en');
    expect(emptyDetail.exists).toBe(false);
    expect(emptyDetail.sourceTitle).toBe('示例文章');
    expect(emptyDetail.sourceCurrentHash).toMatch(/^[a-f0-9]{64}$/);

    const draft = buildTranslationTemplate({
      title: 'Demo Essay',
      summary: 'A demo essay',
      sourceHash: emptyDetail.sourceCurrentHash,
      updated: '2026-12-13',
      body: 'Hello world.',
    });
    const saved = await saveArticleTranslation(deps, 'demo-post', 'en', draft, null);
    expect(saved.exists).toBe(true);
    expect(saved.status).toBe('synced');
    expect(saved.title).toBe('Demo Essay');
    expect(saved.hash).toMatch(/^[a-f0-9]{64}$/);
    expect(audits).toContainEqual({ action: 'content.translation.save.en', targetId: 'demo-post', outcome: 'saved' });

    // 主文章列表与图谱扫描不受 content/log/en/ 子目录污染
    const primaryDocs = await repo.listDocuments();
    expect(primaryDocs.map((d) => d.slug)).toEqual(['demo-post']);

    // 台账批量扫描返回 synced；原文改写后返回 stale
    const statuses1 = await repo.listTranslationStatusesBySlug(new Map([['demo-post', emptyDetail.sourceCurrentHash]]));
    expect(statuses1.get('demo-post')).toEqual({ en: 'synced' });
    const statuses2 = await repo.listTranslationStatusesBySlug(new Map([['demo-post', '0'.repeat(64)]]));
    expect(statuses2.get('demo-post')).toEqual({ en: 'stale' });

    // 乐观锁冲突返回 409
    await expect(saveArticleTranslation(deps, 'demo-post', 'en', draft, null)).rejects.toMatchObject({
      status: 409,
      response: { code: 'content-version-conflict' },
    });

    // 未带 confirm: true 触发 L3 400 Fail-Closed
    await expect(publishArticleTranslation(deps, 'demo-post', 'en', {})).rejects.toMatchObject({
      status: 400,
    });
    await expect(deleteArticleTranslation(deps, 'demo-post', 'en', { confirm: false })).rejects.toMatchObject({
      status: 400,
    });

    // 带 confirm: true 删除本地译文草稿成功
    const deleted = await deleteArticleTranslation(deps, 'demo-post', 'en', { confirm: true });
    expect(deleted).toEqual({ ok: true, slug: 'demo-post', locale: 'en', scope: 'local-draft' });
    const afterDelete = await getArticleTranslation(deps, 'demo-post', 'en');
    expect(afterDelete.exists).toBe(false);
    expect(afterDelete.status).toBe('missing');
  });

  it('非法语言或不存在主文章严格 Fail-Closed', async () => {
    await expect(getArticleTranslation(deps, 'demo-post', '../en')).rejects.toBeInstanceOf(ApiError);
    await expect(getArticleTranslation(deps, 'demo-post', 'zh-CN')).rejects.toMatchObject({ status: 400 });
    await expect(getArticleTranslation(deps, 'missing-post', 'en')).rejects.toMatchObject({
      status: 404,
      response: { code: 'content-not-found' },
    });
  });
});
