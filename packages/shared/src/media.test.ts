import { describe, expect, it } from 'vitest';
import {
  enhanceArticleMediaHtml,
  extractFirstMediaPreview,
  extractLocalMediaFiles,
  formatMediaDuration,
  formatMediaUrl,
  inspectMp4Faststart,
  parseExternalVideoUrl,
  parseMediaUrl,
  sniffMediaMagicBytes,
} from './media.js';

function makeBox(type: string, payloadLen: number): Uint8Array {
  const total = 8 + payloadLen;
  const buf = new Uint8Array(total);
  const view = new DataView(buf.buffer);
  view.setUint32(0, total, false);
  for (let i = 0; i < 4; i += 1) buf[4 + i] = type.charCodeAt(i);
  return buf;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const len = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(len);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

describe('media 富媒体契约、同构增强与二进制安全检验', () => {
  it('parseMediaUrl 与 formatMediaUrl 稳定解析并往返尺寸、时长与封面', () => {
    const url = formatMediaUrl('https://media.iwalk.pro/media/videos/abc.mp4', {
      width: 1280,
      height: 720,
      duration: 92,
      poster: 'https://media.iwalk.pro/media/posters/abc.webp',
      scale: 72,
    });
    expect(url).toBe(
      'https://media.iwalk.pro/media/videos/abc.mp4#w=1280&h=720&d=92&poster=https%3A%2F%2Fmedia.iwalk.pro%2Fmedia%2Fposters%2Fabc.webp&scale=72',
    );
    const parsed = parseMediaUrl(url);
    expect(parsed.kind).toBe('video');
    expect(parsed.cleanUrl).toBe('https://media.iwalk.pro/media/videos/abc.mp4');
    expect(parsed.width).toBe(1280);
    expect(parsed.height).toBe(720);
    expect(parsed.duration).toBe(92);
    expect(parsed.poster).toBe('https://media.iwalk.pro/media/posters/abc.webp');
    expect(parsed.scale).toBe(72);
    expect(formatMediaUrl('https://media.iwalk.pro/a.webp', { scale: 100 })).toBe('https://media.iwalk.pro/a.webp');
    expect(formatMediaDuration(92)).toBe('1:32');
    expect(formatMediaDuration(3665)).toBe('1:01:05');

    // 恶意 javascript: poster 被忽略
    const bad = parseMediaUrl('https://media.iwalk.pro/a.mp4#poster=javascript:alert(1)');
    expect(bad.poster).toBeUndefined();
  });

  it('parseExternalVideoUrl 严格白名单识别 Bilibili 与 YouTube', () => {
    const bili = parseExternalVideoUrl(
      'https://www.bilibili.com/video/BV193JS62EPF/?trackid=web_pegasus_0.router-web-pegasus-2479516&spm_id_from=333.1007.tianma.1-1-1.click#scale=70',
    );
    expect(bili).toMatchObject({
      provider: 'bilibili',
      id: 'BV193JS62EPF',
      watchUrl: 'https://www.bilibili.com/video/BV193JS62EPF',
      scale: 70,
    });
    expect(bili?.embedUrl).toContain('player.bilibili.com');

    const yt = parseExternalVideoUrl('https://youtu.be/dQw4w9WgXcQ');
    expect(yt).toMatchObject({
      provider: 'youtube',
      id: 'dQw4w9WgXcQ',
      posterUrl: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
    });

    expect(parseExternalVideoUrl('https://evil.example.com/video/BV1xx411c7mD')).toBeNull();
    expect(parseExternalVideoUrl('javascript:alert(1)')).toBeNull();
  });

  it('enhanceArticleMediaHtml 正确增强首图优先、双图并排、原生视频与外链 Facade', () => {
    const input = [
      '<p><img src="/uploads/media/0123456789abcdef.webp#w=1200&amp;h=800&amp;scale=65" alt="首图说明"></p>',
      '<p><img src="/uploads/media/1111111111111111.webp#w=800&amp;h=1400" alt="改版前"> <img src="/uploads/media/2222222222222222.webp#w=800&amp;h=1400" alt="改版后"></p>',
      '<p><img src="https://media.iwalk.pro/media/videos/abcdef0123456789.mp4#w=1080&amp;h=1920&amp;d=28&amp;poster=%2Fuploads%2Fmedia%2F0123456789abcdef.webp" alt="手机录屏"></p>',
      '<p><a href="https://youtu.be/dQw4w9WgXcQ#scale=80">https://youtu.be/dQw4w9WgXcQ#scale=80</a></p>',
    ].join('\n');

    const out = enhanceArticleMediaHtml(input, { locale: 'zh-CN' });
    // 首图 fetchpriority="high" 且带作者手动拖拽比例 --media-scale:65%
    expect(out).toContain('fetchpriority="high"');
    expect(out).toContain('data-scaled="true" style="--media-scale:65%"');
    expect(out).toContain('width="1200" height="800"');
    expect(out).toContain('<figcaption class="media-caption">首图说明</figcaption>');
    // 连续双图自动并排且竖幅标注 portrait
    expect(out).toContain('<div class="media-pair">');
    expect(out).toContain('data-orientation="portrait"');
    // 视频原生 controls + playsinline + preload="metadata" + poster + 时长标
    expect(out).toContain('<video controls playsinline preload="metadata" loading="lazy" width="1080" height="1920"');
    expect(out).toContain('poster="/uploads/media/0123456789abcdef.webp"');
    expect(out).toContain('0:28');
    // 外链视频 Facade（不含直接加载的 iframe，且同步 --media-scale:80%）
    expect(out).toContain('data-media-embed="youtube"');
    expect(out).toContain('style="--media-scale:80%"');
    expect(out).not.toContain('<iframe');
  });

  it('extractLocalMediaFiles 与 extractFirstMediaPreview 正确提取本地图与视频封面', () => {
    const md = [
      '![演示](https://media.iwalk.pro/v.mp4#w=1280&h=720&poster=/uploads/media/0123456789abcdef.webp)',
      '![截图](/uploads/media/fedcba9876543210.webp#w=1000&h=600)',
    ].join('\n\n');
    expect(extractLocalMediaFiles(md)).toEqual([
      '0123456789abcdef.webp',
      'fedcba9876543210.webp',
    ]);
    expect(extractFirstMediaPreview(md)).toBe('/uploads/media/0123456789abcdef.webp');
  });

  it('sniffMediaMagicBytes 拒绝伪装 SVG/HTML 并识别真实图片与视频魔数', () => {
    const svgFakePng = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    expect(sniffMediaMagicBytes(svgFakePng)).toBeNull();

    const htmlFake = new TextEncoder().encode('<!DOCTYPE html><html><body>xss</body></html>');
    expect(sniffMediaMagicBytes(htmlFake)).toBeNull();

    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    expect(sniffMediaMagicBytes(png)).toEqual({ mime: 'image/png', ext: '.png', kind: 'image' });

    const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
    expect(sniffMediaMagicBytes(webp)).toEqual({ mime: 'image/webp', ext: '.webp', kind: 'image' });
  });

  it('inspectMp4Faststart 准确区分 moov 前置、moov 后置与 QuickTime .mov', () => {
    const ftypMp4 = makeBox('ftyp', 8);
    ftypMp4.set(new TextEncoder().encode('isom'), 8);
    const moov = makeBox('moov', 16);
    const mdat = makeBox('mdat', 64);

    const fast = inspectMp4Faststart(concatBytes(ftypMp4, moov, mdat));
    expect(fast).toMatchObject({ isIsoBmff: true, brand: 'isom', isQuickTime: false, faststart: true });

    const slow = inspectMp4Faststart(concatBytes(ftypMp4, mdat, moov));
    expect(slow).toMatchObject({ isIsoBmff: true, hasMoov: true, hasMdat: true, faststart: false });

    const ftypMov = makeBox('ftyp', 8);
    ftypMov.set(new TextEncoder().encode('qt  '), 8);
    const mov = inspectMp4Faststart(concatBytes(ftypMov, moov, mdat));
    expect(mov).toMatchObject({ isIsoBmff: true, isQuickTime: true, faststart: true });
  });
});
