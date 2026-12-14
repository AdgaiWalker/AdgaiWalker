import { describe, expect, it } from 'vitest';
import { convertIwalkArticleToGoodloop } from './goodloop-converter';

describe('goodloop-converter rich media river crossing', () => {
  it('converts R2 videos to native <video>, strips auto-generated labels, and normalizes external video links', () => {
    const rawMarkdown = [
      '---',
      'title: 视频与图片过河测试',
      'category: see',
      'visibility: public',
      '---',
      '',
      '![DoraZoom 2026-12-14 01.20.33.mp4](https://media.iwalk.pro/media/2026/demo.mp4#video&poster=https%3A%2F%2Fmedia.iwalk.pro%2Fmedia%2F2026%2Fposter.webp&w=1280&h=720&scale=80)',
      '',
      '![工作流实录](https://media.iwalk.pro/media/2026/walk.mp4#video)',
      '',
      '![IMG_20261214_1200.png](/uploads/media/shot.webp#w=800&h=600)',
      '',
      'https://www.bilibili.com/video/BV193JS62EPF/?trackid=foo&spm_id_from=bar',
      '',
      '```md',
      '![keep](https://media.iwalk.pro/media/2026/in-code.mp4#video)',
      'https://www.bilibili.com/video/BV193JS62EPF/',
      '```',
      '',
    ].join('\n');

    const result = convertIwalkArticleToGoodloop({
      slug: 'rich-media-test',
      rawMarkdown,
      iwalkOrigin: 'https://www.iwalk.pro',
      goodloopDocByIwalkSlug: new Map(),
      goodloopDocIds: new Set(['first-task']),
      publicIwalkSlugs: new Set(),
    });

    expect(result.markdown).toContain('---\ntitle: 视频与图片过河测试\n---\n\n# 视频与图片过河测试\n\n');
    expect(result.markdown).toContain(
      '<video controls playsinline preload="metadata" src="https://media.iwalk.pro/media/2026/demo.mp4" poster="https://media.iwalk.pro/media/2026/poster.webp" width="1280" height="720" style="width:80%;max-width:100%;height:auto;border-radius:10px"></video>',
    );
    expect(result.markdown).not.toContain('DoraZoom');
    expect(result.markdown).toContain(
      '<video controls playsinline preload="metadata" src="https://media.iwalk.pro/media/2026/walk.mp4" style="max-width:100%;height:auto;border-radius:10px"></video>\n\n*工作流实录*',
    );
    expect(result.markdown).toContain('![](https://www.iwalk.pro/uploads/media/shot.webp)');
    expect(result.markdown).not.toContain('IMG_20261214');
    expect(result.markdown).toContain('[观看 Bilibili 视频 ↗](https://www.bilibili.com/video/BV193JS62EPF)');
    // Code blocks stay completely untouched
    expect(result.markdown).toContain('![keep](https://media.iwalk.pro/media/2026/in-code.mp4#video)');
  });
});
