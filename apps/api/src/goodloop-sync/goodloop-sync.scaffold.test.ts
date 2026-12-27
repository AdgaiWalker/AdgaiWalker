import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { GoodloopPublishRecord } from '@walker/shared/goodloop';
import { getApiErrorCode } from '../common/http-error';
import { GoodloopSyncController } from './goodloop-sync.controller';
import { GoodloopSyncService } from './goodloop-sync.service';
import { GoodloopSyncStore } from './goodloop-sync.store';

const prevRepoDir = process.env.WALKER_GOODLOOP_REPO_DIR;
const prevSiteUrl = process.env.WALKER_GOODLOOP_SITE_URL;

afterEach(() => {
  if (prevRepoDir === undefined) delete process.env.WALKER_GOODLOOP_REPO_DIR;
  else process.env.WALKER_GOODLOOP_REPO_DIR = prevRepoDir;

  if (prevSiteUrl === undefined) delete process.env.WALKER_GOODLOOP_SITE_URL;
  else process.env.WALKER_GOODLOOP_SITE_URL = prevSiteUrl;
});

describe('GoodloopSync store & controller contracts', () => {
  it('GoodloopSyncStore 支持临时目录原子读写与进行态查询', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'walker-goodloop-store-'));
    try {
      const store = new GoodloopSyncStore(path.join(tmpDir, 'goodloop-sync-state.json'));
      expect(await store.readAll()).toEqual({});
      const rec: GoodloopPublishRecord = {
        doc: 'first-task',
        slug: 'my-post',
        action: 'publish',
        state: 'VERIFYING',
        idempotencyKey: 'k-1',
        commit: 'abc1234',
        expectedTitle: '我的文章',
        expectedSnippet: '正文片段',
        url: 'https://goodloop.si/start/first-task',
        lastErrorCode: null,
        lastErrorMessage: null,
        updatedAt: '2026-12-08T00:00:00.000Z',
      };
      await store.upsert(rec);
      expect(await store.get('first-task')).toEqual(rec);
      expect((await store.listInProgress()).map((r) => r.doc)).toEqual(['first-task']);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('控制器严格校验 confirm === true，未配置 WALKER_GOODLOOP_REPO_DIR 时诚实 fail-closed', async () => {
    delete process.env.WALKER_GOODLOOP_REPO_DIR;
    delete process.env.WALKER_GOODLOOP_SITE_URL;

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'walker-goodloop-ctrl-'));
    try {
      const store = new GoodloopSyncStore(path.join(tmpDir, 'state.json'));
      const service = new GoodloopSyncService(store);
      const controller = new GoodloopSyncController(service);

      const treeRes = await controller.getTree();
      expect(treeRes.enabled).toBe(false);
      expect(treeRes.goodloopOrigin).toBe('https://goodloop.si');
      expect(treeRes.tree).toBeNull();

      const status = await controller.getAllStatuses();
      expect(status.enabled).toBe(false);
      expect(status.recordsByDoc).toEqual({});

      expect(() =>
        controller.publish({
          slug: 'demo-post',
          target: { mode: 'insert', groupId: 'beginner', position: 'first' },
          confirm: false,
        }),
      ).toThrow(/confirm-required/);

      expect(() =>
        controller.move({
          doc: 'first-task',
          targetGroupId: 'tools',
          position: 'last',
        }),
      ).toThrow(/confirm-required/);

      expect(() =>
        controller.remove({
          doc: 'first-task',
        }),
      ).toThrow(/confirm-required/);

      await expect(
        controller.publish({
          slug: 'demo-post',
          target: { mode: 'insert', groupId: 'beginner', position: 'first' },
          confirm: true,
        }),
      ).rejects.toSatisfy((error: unknown) => getApiErrorCode(error) === 'goodloop-disabled');

      await expect(
        controller.previewPublish({
          slug: 'demo-post',
          target: { mode: 'insert', groupId: 'beginner', position: 'first' },
        }),
      ).rejects.toSatisfy((error: unknown) => getApiErrorCode(error) === 'goodloop-disabled');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
