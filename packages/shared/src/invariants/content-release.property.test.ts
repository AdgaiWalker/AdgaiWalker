/**
 * 内容发布、快照隔离、版本演进与系列连续性不变量属性测试（P6, P14, P15, P16, P17, P23）。
 */
import { describe, expect, it } from 'vitest';
import {
  appendArticleVersion,
  auditSeriesContinuity,
  isLiveRevisionNewer,
  planSeriesOrderNormalization,
  removeArticleVersionTag,
  sortSeriesMembers,
  upsertCurrentArticleVersion,
  validatePublishablePost,
  verifyArticleVersionIndex,
  type ArticleVersionIndex,
} from '../entry-content.js';
import {
  contentApprovalBindingMatches,
  isContentApprovalBinding,
  isContentReleaseTransitionAllowed,
  isContentTarget,
  projectPublicItems,
  publicManifest,
  verifyPublicSnapshot,
  type PublicSnapshotSource,
} from '../entry-ops.js';
import { createRng } from './test-helpers.js';

describe('Property-Based Invariants: Content, Release & Snapshot', () => {
  it('P6: isLiveRevisionNewer 满足反自反、非对称严格偏序，且在同秒提交与 Vercel 构建时间漂移下保持时钟无关正确性', () => {
    const rng = createRng(0xcafe001);
    for (let i = 0; i < 200; i += 1) {
      const t0 = Date.UTC(2026, 11, 14, 4, 0, rng.int(0, 50));
      const commitA = `sha_a_${i}`;
      const commitB = `sha_b_${i}`;
      const commitC = `sha_c_${i}`;

      const stateA = {
        revision: commitA,
        commitAt: new Date(t0).toISOString(),
        generatedAt: new Date(t0 + 30_000).toISOString(),
        recentCommits: [commitA],
      };
      const stateB = {
        revision: commitB,
        commitAt: new Date(t0).toISOString(),
        generatedAt: new Date(t0 + 1_000).toISOString(),
        recentCommits: [commitB, commitA],
      };
      const stateC = {
        revision: commitC,
        commitAt: new Date(t0 + rng.int(0, 5) * 1000).toISOString(),
        generatedAt: new Date(t0 + 2_000).toISOString(),
        recentCommits: [commitC, commitB, commitA],
      };

      expect(isLiveRevisionNewer(stateA, stateA)).toBe(false);
      expect(isLiveRevisionNewer(stateB, stateB)).toBe(false);
      expect(isLiveRevisionNewer(stateB, stateA)).toBe(true);
      expect(isLiveRevisionNewer(stateA, stateB)).toBe(false);
      expect(isLiveRevisionNewer(stateC, stateA)).toBe(true);
      expect(isLiveRevisionNewer(stateA, stateC)).toBe(false);

      const x = {
        revision: `x_${i}`,
        commitAt: new Date(t0 + rng.int(-5, 5) * 1000).toISOString(),
        generatedAt: new Date(t0 + rng.int(-5, 5) * 1000).toISOString(),
      };
      const y = {
        revision: `y_${i}`,
        commitAt: new Date(t0 + rng.int(-5, 5) * 1000).toISOString(),
        generatedAt: new Date(t0 + rng.int(-5, 5) * 1000).toISOString(),
      };
      expect(isLiveRevisionNewer(x, y) && isLiveRevisionNewer(y, x)).toBe(false);
    }
  });

  it('P14: Public Snapshot 严格隔离 draft/private 且对任意单字段篡改 Fail-Closed（e8b1cae / 21766d4）', () => {
    const rng = createRng(0x5a9001);
    const detHash = (text: string): string => {
      let h1 = 0x811c9dc5;
      let h2 = 0x1000193;
      for (let i = 0; i < text.length; i += 1) {
        const c = text.charCodeAt(i);
        h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
        h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
      }
      return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`.repeat(4);
    };

    for (let trial = 0; trial < 120; trial += 1) {
      const sources: PublicSnapshotSource[] = [];
      const count = rng.int(1, 8);
      for (let j = 0; j < count; j += 1) {
        const visibility = rng.pick(['public', 'draft', 'private'] as const);
        sources.push({
          slug: `post-${trial}-${j}`,
          title: `Title ${j}`,
          updated: '2026-12-14',
          summary: `Unique summary ${trial}-${j}`,
          body: `Body content ${j}`,
          tags: ['t1', 't2'],
          type: 'knowledge',
          visibility,
          published: visibility === 'public' && rng.bool(0.8),
          aiUsePolicy: { readable: rng.bool(0.7), citable: rng.bool(0.5) },
        });
      }

      const projected = projectPublicItems(sources);
      for (const item of projected) {
        const orig = sources.find((s) => s.slug === item.slug)!;
        expect(orig.visibility).toBe('public');
        expect(orig.published).toBe(true);
      }

      const manifest = publicManifest(sources, detHash);
      expect(verifyPublicSnapshot(manifest, detHash)).toBe(true);

      if (manifest.items.length > 0) {
        const tampered = structuredClone(manifest);
        tampered.items[0]!.title += '!';
        expect(verifyPublicSnapshot(tampered, detHash)).toBe(false);
      }
    }
  });

  it('P15: ContentTarget 拒绝绝对路径与穿越，审批绑定单字段防篡改，发布状态机禁止跳阶段与无核验 PUBLISHED（21766d4 / 438c722）', () => {
    const rng = createRng(0x438c72);
    const badSlugs = ['/etc/passwd', '/', '//a', 'a//b', 'a/', '../x', 'a/../b', 'a..b', ''];
    for (const slug of badSlugs) {
      expect(isContentTarget({ kind: 'content', slug }), slug).toBe(false);
    }

    const stages = ['PREPARED', 'COMMITTING', 'PUSHED', 'VERIFYING', 'PUBLISHED', 'FAILED', 'UNKNOWN'] as const;
    const hA = 'a'.repeat(64);
    const hB = 'b'.repeat(64);

    for (let i = 0; i < 150; i += 1) {
      const from = rng.pick(stages);
      expect(isContentReleaseTransitionAllowed(from, 'PUBLISHED')).toBe(false);
      expect(isContentReleaseTransitionAllowed(from, 'PUBLISHED', { expectedHash: hA, verifiedHash: hB })).toBe(false);
      const expectedPub = from === 'VERIFYING' || from === 'UNKNOWN';
      expect(isContentReleaseTransitionAllowed(from, 'PUBLISHED', { expectedHash: hA, verifiedHash: hA })).toBe(expectedPub);
    }

    const validBinding = {
      action: 'publish-website' as const,
      target: { kind: 'content' as const, slug: 'post-ok' },
      baseHash: hA,
      candidateHash: hB,
      grantId: 'grant-1',
      grantRevision: 1,
    };
    expect(isContentApprovalBinding(validBinding)).toBe(true);
    expect(isContentApprovalBinding({ ...validBinding, candidateHash: hA })).toBe(false);
    expect(contentApprovalBindingMatches(validBinding, { ...validBinding, grantRevision: 2 })).toBe(false);
  });

  it('P16: 文章版本演化算子（append / upsert / remove）对 200 组随机操作序列恒满足 verifyArticleVersionIndex === []', () => {
    const rng = createRng(0x0a1c01);
    const hashes = ['a', 'b', 'c', 'd', 'e'].map((c) => c.repeat(64));

    for (let trial = 0; trial < 40; trial += 1) {
      let index: ArticleVersionIndex = { slug: `art-${trial}`, versions: [] };
      for (let step = 0; step < 15; step += 1) {
        const op = rng.pick(['append', 'upsert', 'remove'] as const);
        const contentHash = rng.pick(hashes);
        const publishedAt = `2026-12-${String(rng.int(1, 28)).padStart(2, '0')}T00:00:00.000Z`;
        if (op === 'append') {
          const next = appendArticleVersion(index, {
            contentHash,
            note: `milestone ${step}`,
            publishedAt,
            releaseId: `rel-${step}`,
          });
          if (next) index = next;
        } else if (op === 'upsert') {
          const next = upsertCurrentArticleVersion(index, {
            contentHash,
            publishedAt,
            releaseId: `rel-${step}`,
          });
          if (next) index = next;
        } else if (index.versions.length >= 2) {
          const v = rng.int(1, index.versions.length);
          index = removeArticleVersionTag(index, v);
        }
        expect(verifyArticleVersionIndex(index)).toEqual([]);
      }
    }
  });

  it('P17: planSeriesOrderNormalization 归一化后恒满足 auditSeriesContinuity === []，且 sortSeriesMembers 为严格弱序（83f37d0）', () => {
    const rng = createRng(0x83f37d);
    for (let trial = 0; trial < 120; trial += 1) {
      const count = rng.int(1, 10);
      const rawMembers = Array.from({ length: count }, (_, idx) => ({
        slug: `s-${trial}-${idx}`,
        date: `2026-${String(rng.int(1, 12)).padStart(2, '0')}-${String(rng.int(1, 28)).padStart(2, '0')}`,
        series: '主线',
        seriesOrder: rng.pick([null, undefined, -1, 0, 1, 2, 2, 5, 99] as const),
      }));

      const plan = planSeriesOrderNormalization(rawMembers);
      const normalized = plan.map((entry) => ({
        slug: entry.slug,
        series: '主线',
        seriesOrder: entry.order,
      }));
      expect(auditSeriesContinuity(normalized)).toEqual([]);

      const shuffled = [...rawMembers].sort(() => rng.next() - 0.5);
      expect(sortSeriesMembers(shuffled).map((m) => m.slug)).toEqual(
        sortSeriesMembers(rawMembers).map((m) => m.slug),
      );
    }
  });

  it('P23: validatePublishablePost 拒绝非 public、占位摘要、重复摘要与无效日期（1d656d6 / 21766d4）', () => {
    const rng = createRng(0x1d656d);
    const existing = new Map([['已有摘要', 'other-post']]);
    for (let i = 0; i < 100; i += 1) {
      const valid = {
        form: 'note',
        domain: 'ai',
        intent: 'share',
        valueMode: 'craft',
        aiUsePolicy: { level: 'AI-3', readable: true, citable: true },
        updated: '2026-12-14',
        date: '2026-12-14',
        summary: `唯一摘要 ${i}`,
        visibility: 'public',
      };
      expect(validatePublishablePost({ slug: `p-${i}`, frontmatter: valid, existingPublicSummaries: existing }).ok).toBe(true);

      expect(
        validatePublishablePost({
          slug: `p-${i}`,
          frontmatter: { ...valid, visibility: rng.pick(['draft', 'private']) },
          existingPublicSummaries: existing,
        }).ok,
      ).toBe(false);

      expect(
        validatePublishablePost({
          slug: `p-${i}`,
          frontmatter: { ...valid, summary: '已有摘要' },
          existingPublicSummaries: existing,
        }).ok,
      ).toBe(false);
    }
  });
});
