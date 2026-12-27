import { describe, expect, it, vi } from 'vitest';

const { hashCalls } = vi.hoisted(() => ({
  hashCalls: { count: 0 },
}));

vi.mock('@walker/shared/ops', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@walker/shared/ops')>();
  return {
    ...actual,
    computePublicItemHashSafe: (
      slug: string,
      frontmatter: Record<string, unknown>,
      body: string,
      hash: (text: string) => string,
    ) => {
      hashCalls.count += 1;
      return actual.computePublicItemHashSafe(slug, frontmatter, body, hash);
    },
  };
});

import type { ContentLedgerSourceEntry, FsContentFileRepository } from '../adapters/fs-content-file.repository';
import type { NodeGitStatusRepository } from '../adapters/node-git-status.repository';
import { ContentLedgerService } from './content-ledger.service';

function makePublicEntry(slug: string, hash: string, body = '公开正文'): ContentLedgerSourceEntry {
  return {
    slug,
    title: slug,
    type: 'knowledge',
    hash,
    frontmatter: {
      title: slug,
      type: 'knowledge',
      visibility: 'public',
      form: 'article',
      domain: 'product',
      intent: 'share',
      valueMode: 'utility',
      aiUsePolicy: { level: 'AI-2', readable: true, citable: true },
      updated: '2026-10-01',
      summary: '摘要',
    },
    body,
    updatedAt: '2026-10-01T00:00:00.000Z',
  };
}

describe('ContentLedgerService publicHashCache', () => {
  it('相同 slug:hash 复用已计算的 publicHash，内容 hash 变更时立即重算且上限 512 淘汰最旧条目', async () => {
    hashCalls.count = 0;
    let entries: ContentLedgerSourceEntry[] = [makePublicEntry('post-1', 'hash-a')];
    const files = {
      listLedger: async () => entries,
    } as unknown as FsContentFileRepository;
    const git = {
      snapshot: async () => ({ available: true, dirtyFiles: [], headCommit: 'abc' }),
    } as unknown as NodeGitStatusRepository;

    const service = new ContentLedgerService(files, git);

    const first = await service.ledger();
    const second = await service.ledger();
    expect(first.items[0]?.publication.currentPublicHash).toMatch(/^[a-f0-9]{64}$/);
    expect(second.items[0]?.publication.currentPublicHash).toBe(first.items[0]?.publication.currentPublicHash);
    expect(hashCalls.count).toBe(1);

    // 修改 hash 与正文，必须触发重算
    entries = [makePublicEntry('post-1', 'hash-b', '更新后的公开正文')];
    const third = await service.ledger();
    expect(third.items[0]?.publication.currentPublicHash).not.toBe(first.items[0]?.publication.currentPublicHash);
    expect(hashCalls.count).toBe(2);

    // 填充超过 512 条，触发最旧键 post-1:hash-a 淘汰
    entries = Array.from({ length: 512 }, (_, idx) => makePublicEntry(`bulk-${idx}`, `h-${idx}`, `body-${idx}`));
    await service.ledger();
    expect(hashCalls.count).toBe(514);

    // 再次查询 post-1:hash-a 时，因已被淘汰需重新计算
    entries = [makePublicEntry('post-1', 'hash-a')];
    await service.ledger();
    expect(hashCalls.count).toBe(515);
  });
});
