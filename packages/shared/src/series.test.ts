import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import { describe, expect, it } from 'vitest';
import {
  auditSeriesContinuity,
  planSeriesOrderNormalization,
  renderSeriesAnthologyMarkdown,
  sortSeriesMembers,
} from './series.js';

const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

describe('series（系列排序、连续性审计与合集渲染）', () => {
  it('sortSeriesMembers 按 seriesOrder、date、slug 升序排列且不改原数组', () => {
    const input = [
      { slug: 'c', date: '2026-08-20', seriesOrder: null },
      { slug: 'b', date: '2026-08-20', seriesOrder: 2 },
      { slug: 'a', date: '2026-08-21', seriesOrder: 1 },
      { slug: 'd', date: '2026-08-19', seriesOrder: undefined },
      { slug: 'e', date: '2026-08-19', seriesOrder: undefined },
    ];
    const snapshot = input.map((i) => ({ ...i }));
    const sorted = sortSeriesMembers(input);

    expect(input).toEqual(snapshot);
    expect(sorted.map((i) => i.slug)).toEqual(['a', 'b', 'd', 'e', 'c']);
  });

  it('planSeriesOrderNormalization 生成从 1 开始的连续序号规划', () => {
    const plan = planSeriesOrderNormalization([
      { slug: 'molan-ai-file-assistant', date: '2026-08-20', seriesOrder: 4 },
      { slug: 'goout', date: '2026-08-20', seriesOrder: 2 },
      { slug: 'itab-agent-spaces', date: '2026-08-20', seriesOrder: 3 },
    ]);
    expect(plan).toEqual([
      { slug: 'goout', order: 1 },
      { slug: 'itab-agent-spaces', order: 2 },
      { slug: 'molan-ai-file-assistant', order: 3 },
    ]);
  });

  it('auditSeriesContinuity 检出缺失、非正整数、重复与断层编号，合法系列返回空数组', () => {
    const issues = auditSeriesContinuity([
      { slug: 'clean-1', series: ' 干净系列 ', seriesOrder: 1 },
      { slug: 'clean-2', series: '干净系列', seriesOrder: 2 },
      { slug: 'zero-item', series: '有零且重', seriesOrder: 0 },
      { slug: 'dup-a', series: '有零且重', seriesOrder: 1 },
      { slug: 'dup-b', series: '有零且重', seriesOrder: 1 },
      { slug: 'gap-1', series: '断层系列', seriesOrder: 1 },
      { slug: 'gap-2', series: '断层系列', seriesOrder: 5 },
      { slug: 'missing-1', series: '缺失序号', seriesOrder: null },
      { slug: 'standalone', series: '   ', seriesOrder: null },
    ]);

    expect(issues.map((i) => i.series)).toEqual(['有零且重', '断层系列', '缺失序号']);
    expect(issues[0]!.slugs).toEqual(['zero-item', 'dup-a', 'dup-b']);
    expect(issues[1]!.slugs).toEqual(['gap-1', 'gap-2']);
    expect(issues[2]!.slugs).toEqual(['missing-1']);
  });

  it('renderSeriesAnthologyMarkdown 剥除 frontmatter、按序排版并输出完整哈希与安全文件名', () => {
    const out = renderSeriesAnthologyMarkdown(
      'Ferry / 渡轮',
      [
        {
          slug: 'ferry-spec',
          title: 'Ferry 渡轮',
          date: '2026-05-23',
          seriesOrder: 2,
          raw: '---\ntitle: Ferry 渡轮\n---\r\n\r\n第二篇正文\r\n',
        },
        {
          slug: 'ferry-theory',
          title: 'Ferry 理论',
          date: '2026-05-23',
          seriesOrder: 1,
          raw: '---\ntitle: Ferry 理论\n---\n\n第一篇正文\n',
        },
      ],
      sha,
      '2026-12-02T00:00:00.000Z',
    );

    expect(out.format).toBe('walker-series-markdown/v1');
    expect(out.series).toBe('Ferry / 渡轮');
    expect(out.count).toBe(2);
    expect(out.exportedAt).toBe('2026-12-02T00:00:00.000Z');
    expect(out.slugs).toEqual(['ferry-theory', 'ferry-spec']);
    expect(out.filename).toBe('Ferry-渡轮.md');
    expect(out.markdown).toBe(
      '# Ferry / 渡轮\n\n> 共 2 篇\n\n## 1. Ferry 理论\n\n第一篇正文\n\n---\n\n## 2. Ferry 渡轮\n\n第二篇正文\n',
    );
    expect(out.sha256).toBe(sha(out.markdown));
  });

  it('真实 content/log 全量文章通过 auditSeriesContinuity 审计（零异常）', () => {
    const candidates = [
      path.resolve(process.cwd(), 'content/log'),
      path.resolve(process.cwd(), '../../content/log'),
    ];
    const contentDir = candidates.find((dir) => fs.existsSync(dir));
    if (!contentDir) return;

    const files = fs.readdirSync(contentDir).filter((f) => /\.(md|mdx)$/i.test(f));
    const items = files.map((file) => {
      const raw = fs.readFileSync(path.join(contentDir, file), 'utf8');
      const parsed = matter(raw);
      return {
        slug: file.replace(/\.(md|mdx)$/i, ''),
        series: typeof parsed.data.series === 'string' ? parsed.data.series : undefined,
        seriesOrder:
          typeof parsed.data.seriesOrder === 'number' ? parsed.data.seriesOrder : undefined,
      };
    });

    expect(items.length).toBeGreaterThanOrEqual(37);
    expect(auditSeriesContinuity(items)).toEqual([]);
  });
});
