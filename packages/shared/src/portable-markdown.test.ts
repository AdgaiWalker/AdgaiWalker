import { describe, expect, it } from 'vitest';
import { exportPortableMarkdown } from './portable-markdown.js';

describe('exportPortableMarkdown (portable-markdown/v1)', () => {
  it('降级正文多 H1、展开无别名与带别名双链、转视频为标准 <video> 且保护代码块', () => {
    const body = [
      '承接自 [[2026-11-19]] 与 [[ferry-theory|Ferry]]，以及未公开 [[secret-draft]]。',
      '# 1、底座',
      '![DoraZoom 2026-12-14 084318](https://media.iwalk.pro/media/videos/abc.mp4#w=2560&h=1440&d=1&poster=https%3A%2F%2Fmedia.iwalk.pro%2Fp.webp)',
      '![截图 2026](https://media.iwalk.pro/media/images/a.webp#w=800&h=600)',
      '```md',
      '# 代码块内的一级标题与 [[raw-link]] 保持原样',
      '```',
    ].join('\n');

    const out = exportPortableMarkdown({
      title: '个人 BOT 技术栈',
      body,
      siteOrigin: 'https://www.iwalk.pro',
      titlesBySlug: new Map([
        ['2026-11-19', '人机协作信息生产'],
        ['ferry-theory', '渡论构建'],
      ]),
      publicSlugs: new Set(['2026-11-19', 'ferry-theory']),
    });

    expect(out).toContain('## 1、底座');
    expect(out).not.toMatch(/^# 1、底座/m);
    expect(out).toContain('[人机协作信息生产](https://www.iwalk.pro/posts/2026-11-19)');
    expect(out).toContain('[Ferry](https://www.iwalk.pro/posts/ferry-theory)');
    expect(out).toContain('未公开 secret-draft。');
    expect(out).toContain('<video controls playsinline preload="metadata" src="https://media.iwalk.pro/media/videos/abc.mp4" poster="https://media.iwalk.pro/p.webp" width="2560" height="1440"></video>');
    expect(out).toContain('![截图 2026](https://media.iwalk.pro/media/images/a.webp)');
    expect(out).toContain('# 代码块内的一级标题与 [[raw-link]] 保持原样');
  });
});
