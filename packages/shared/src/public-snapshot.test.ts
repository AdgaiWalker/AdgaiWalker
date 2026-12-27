import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildKnowledgeGraph } from './graph.js';
import {
  computePublicItemHashSafe,
  publicManifest,
  resolvePublicDenyStateFromRead,
  verifyPublicSnapshot,
  type PublicSnapshotSource,
} from './public-snapshot.js';

const hash = (text: string) => `h:${text.length}:${text.slice(0, 12)}`;
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const article = (patch: Partial<PublicSnapshotSource> = {}): PublicSnapshotSource => ({
  slug: 'post', title: '标题', updated: '2026-09-22', summary: '摘要', body: '正文', tags: ['b', 'a'],
  type: 'knowledge', visibility: 'public', published: true, aiUsePolicy: { readable: true, citable: true }, ...patch,
});

describe('公开快照', () => {
  it('相同输入产物相同，改正文后 hash 变化，草稿和密钥不进入清单', () => {
    const secret = 'sk-should-not-appear';
    const input = [
      article(),
      article({ slug: 'draft', visibility: 'draft', published: false, body: secret }),
      { ...article({ slug: 'leaky' }), apiKey: secret, health: { secret } } as PublicSnapshotSource,
    ];
    const first = publicManifest(input, hash);
    expect(publicManifest([...input].reverse(), hash)).toEqual(first);
    expect(first.items.map((item) => item.slug)).toEqual(['leaky', 'post']);
    expect(JSON.stringify(first)).not.toContain(secret);
    expect(JSON.stringify(first)).not.toContain('health');
    const changed = publicManifest([article({ body: '另一版正文' }), input[2]], hash);
    expect(changed.items.find((i) => i.slug === 'post')?.hash).not.toBe(first.items.find((i) => i.slug === 'post')?.hash);
    expect(changed.collectionHash).not.toBe(first.collectionHash);
  });

  it('verifyPublicSnapshot 校验合法快照并拦截各类篡改与非法输入', () => {
    const manifest = publicManifest([article()], hash);
    expect(verifyPublicSnapshot(manifest, hash)).toBe(true);
    for (const bad of [
      { ...manifest, items: [{ ...manifest.items[0], body: '篡改后的正文' }] },
      { ...manifest, collectionHash: 'fake-hash' },
      { ...manifest, buildId: 'different-id' },
      { buildId: 'h:2:{}', collectionHash: 'h:2:{}', items: [{ hash: hash('{}') }] },
      null,
      { items: 'not-an-array' },
    ]) {
      expect(verifyPublicSnapshot(bad, hash)).toBe(false);
    }
  });

  it('resolvePublicDenyStateFromRead 解析并去重 slugs，遇非法输入 fail-closed 返回 deny-all', () => {
    expect(resolvePublicDenyStateFromRead({ found: true, raw: { slugs: ['post-a', 'post-b', 'post-a'] } })).toEqual(
      new Set(['post-a', 'post-b']),
    );
    for (const bad of [null, {}, { slugs: 'invalid' }, { slugs: ['valid', 123] }, { slugs: ['valid', ''] }]) {
      expect(resolvePublicDenyStateFromRead({ found: true, raw: bad })).toBe('deny-all');
    }
  });
});

describe('版本证明身份唯一性与公开图谱不分裂', () => {
  it('投影 hash 与文件 hash 命名空间隔离，同标题改正文必变且 CRLF/LF 一致', () => {
    const data = { title: '身份测试', type: 'knowledge', updated: '2026-09-26', summary: '摘要', aiUsePolicy: { readable: true, citable: true } };
    const projectionHash = computePublicItemHashSafe('identity-post', data, '# 正文\n\n内容', sha256);
    expect(projectionHash).not.toBeNull();
    expect(projectionHash).not.toBe(sha256('---\ntitle: 身份测试\n---\n# 正文\n\n内容'));
    expect(computePublicItemHashSafe('identity-post', data, '# 正文\r\n\r\n内容', sha256)).toBe(projectionHash);
    expect(computePublicItemHashSafe('draft-post', { ...data, visibility: 'draft' }, '# 正文', sha256)).toBeNull();

    const v1 = publicManifest([article({ slug: 'same-title', body: '# 第一版' })], sha256);
    const v2 = publicManifest([article({ slug: 'same-title', body: '# 第二版' })], sha256);
    expect(v2.items[0]!.hash).not.toBe(v1.items[0]!.hash);
    expect(v2.collectionHash).not.toBe(v1.collectionHash);
  });

  it('公开图谱与 content manifest 共用同一份条目数据生成节点与边', () => {
    const docA = article({ slug: 'post-alpha', title: 'Alpha', body: '引用 [[post-beta|Beta]]。' });
    const docB = article({ slug: 'post-beta', title: 'Beta', body: '被引用正文。' });
    expect(publicManifest([docA, docB], sha256).items).toHaveLength(2);
    const graph = buildKnowledgeGraph({
      items: [docA, docB].map((d) => ({ ...d, date: '2026-09-25', author: 'Dora', created: '2026-09-25', tags: [], series: '', seriesOrder: null, related: [], resources: [] })),
      attachments: [], browsePath: '/posts', now: '2026-09-25T00:00:00.000Z',
    });
    expect(graph.nodes.filter((n) => n.kind === 'note').map((n) => n.slug)).toEqual(expect.arrayContaining(['post-alpha', 'post-beta']));
    expect(graph.edges.some((e) => e.source === 'note:post-alpha' && e.target === 'note:post-beta')).toBe(true);
  });
});
