import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import { describe, expect, it } from 'vitest';
import { auditSeriesContinuity, planSeriesOrderNormalization, renderSeriesAnthologyMarkdown, sortSeriesMembers } from './series.js';

const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

describe('series（排序、连续性审计与合集渲染）', () => {
  it('sortSeriesMembers 与 planSeriesOrderNormalization 保序且不改原数组', () => {
    const input = [
      { slug: 'c', date: '2026-08-20', seriesOrder: null },
      { slug: 'b', date: '2026-08-20', seriesOrder: 2 },
      { slug: 'a', date: '2026-08-21', seriesOrder: 1 },
      { slug: 'd', date: '2026-08-19', seriesOrder: undefined },
      { slug: 'e', date: '2026-08-19', seriesOrder: undefined },
    ];
    const snap = input.map((i) => ({ ...i }));
    expect(sortSeriesMembers(input).map((i) => i.slug)).toEqual(['a', 'b', 'd', 'e', 'c']);
    expect(input).toEqual(snap);
    expect(planSeriesOrderNormalization([
      { slug: 'molan-ai-file-assistant', date: '2026-08-20', seriesOrder: 4 },
      { slug: 'goout', date: '2026-08-20', seriesOrder: 2 },
      { slug: 'itab-agent-spaces', date: '2026-08-20', seriesOrder: 3 },
    ])).toEqual([{ slug: 'goout', order: 1 }, { slug: 'itab-agent-spaces', order: 2 }, { slug: 'molan-ai-file-assistant', order: 3 }]);
  });

  it('auditSeriesContinuity 检出零/重复/断层/缺失序号', () => {
    const issues = auditSeriesContinuity([
      { slug: 'clean-1', series: ' 干净系列 ', seriesOrder: 1 }, { slug: 'clean-2', series: '干净系列', seriesOrder: 2 },
      { slug: 'zero-item', series: '有零且重', seriesOrder: 0 }, { slug: 'dup-a', series: '有零且重', seriesOrder: 1 }, { slug: 'dup-b', series: '有零且重', seriesOrder: 1 },
      { slug: 'gap-1', series: '断层系列', seriesOrder: 1 }, { slug: 'gap-2', series: '断层系列', seriesOrder: 5 },
      { slug: 'missing-1', series: '缺失序号', seriesOrder: null }, { slug: 'standalone', series: '   ', seriesOrder: null },
    ]);
    expect(issues.map((i) => [i.series, i.slugs])).toEqual([
      ['有零且重', ['zero-item', 'dup-a', 'dup-b']],
      ['断层系列', ['gap-1', 'gap-2']],
      ['缺失序号', ['missing-1']],
    ]);
  });

  it('renderSeriesAnthologyMarkdown 剥 frontmatter、排序并输出校验哈希', () => {
    const out = renderSeriesAnthologyMarkdown('Ferry / 渡轮', [
      { slug: 'ferry-spec', title: 'Ferry 渡轮', date: '2026-05-23', seriesOrder: 2, raw: '---\ntitle: Ferry 渡轮\n---\r\n\r\n第二篇正文\r\n' },
      { slug: 'ferry-theory', title: 'Ferry 理论', date: '2026-05-23', seriesOrder: 1, raw: '---\ntitle: Ferry 理论\n---\n\n第一篇正文\n' },
    ], sha, '2026-12-02T00:00:00.000Z');
    expect(out).toMatchObject({
      format: 'walker-series-markdown/v1', series: 'Ferry / 渡轮', count: 2,
      exportedAt: '2026-12-02T00:00:00.000Z', slugs: ['ferry-theory', 'ferry-spec'], filename: 'Ferry-渡轮.md',
      markdown: '# Ferry / 渡轮\n\n> 共 2 篇\n\n## 1. Ferry 理论\n\n第一篇正文\n\n---\n\n## 2. Ferry 渡轮\n\n第二篇正文\n',
    });
    expect(out.sha256).toBe(sha(out.markdown));
  });

  it('真实 content/log 全量文章通过连续性审计（零异常）', () => {
    const dir = [path.resolve(process.cwd(), 'content/log'), path.resolve(process.cwd(), '../../content/log')].find((d) => fs.existsSync(d));
    if (!dir) return;
    const items = fs.readdirSync(dir).filter((f) => /\.(md|mdx)$/i.test(f)).map((f) => {
      const { data } = matter(fs.readFileSync(path.join(dir, f), 'utf8'));
      return {
        slug: f.replace(/\.(md|mdx)$/i, ''),
        series: typeof data.series === 'string' ? data.series : undefined,
        seriesOrder: typeof data.seriesOrder === 'number' ? data.seriesOrder : undefined,
      };
    });
    expect(items.length).toBeGreaterThanOrEqual(37);
    expect(auditSeriesContinuity(items)).toEqual([]);
  });
});
