import { useRef } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderArticleHtml } from '../../lib/render-article-html';
import { ArticleMediaEnhancer } from './ArticleMediaEnhancer';

function ArticleHarness({ markdown, locale = 'zh-CN' }: { markdown: string; locale?: 'zh-CN' | 'en' }) {
  const ref = useRef<HTMLDivElement>(null);
  const html = renderArticleHtml(markdown, { locale });
  return (
    <div>
      <div ref={ref} className="prose" dangerouslySetInnerHTML={{ __html: html }} />
      <ArticleMediaEnhancer containerRef={ref} html={html} />
    </div>
  );
}

describe('ArticleMediaEnhancer & renderArticleHtml 富媒体阅读体验', () => {
  it('增强图片宽高/优先加载、双图并排、原生视频与灯箱打开/关闭回焦', () => {
    const showModalSpy = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    });
    const closeSpy = vi.fn(function (this: HTMLDialogElement) {
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    });
    HTMLDialogElement.prototype.showModal = showModalSpy;
    HTMLDialogElement.prototype.close = closeSpy;

    const md = [
      '![首图说明](/uploads/media/0123456789abcdef01234567.webp#w=1200&h=800)',
      '',
      '![左图](/uploads/media/111111111111111111111111.webp#w=800&h=600)',
      '![右图](/uploads/media/222222222222222222222222.webp#w=800&h=600)',
      '',
      '![竖屏演示](https://media.iwalk.pro/media/videos/333333333333333333333333.mp4#w=1080&h=1920&d=45&poster=https%3A%2F%2Fmedia.iwalk.pro%2Fmedia%2Fposters%2F444444444444444444444444.webp)',
    ].join('\n');

    const { container } = render(<ArticleHarness markdown={md} />);

    // 首图 fetchpriority="high" + 明确宽高
    const firstImg = container.querySelector('img[alt="首图说明"]') as HTMLImageElement;
    expect(firstImg).toBeTruthy();
    expect(firstImg.getAttribute('width')).toBe('1200');
    expect(firstImg.getAttribute('height')).toBe('800');
    expect(firstImg.getAttribute('fetchpriority')).toBe('high');
    expect(firstImg.closest('figure')?.getAttribute('data-orientation')).toBe('landscape');

    // 连续双图自动并排
    const pair = container.querySelector('.media-pair');
    expect(pair).toBeTruthy();
    expect(pair?.querySelectorAll('figure.media-image').length).toBe(2);

    // 竖屏视频带封面、时长与播放淡出联动
    const video = container.querySelector('video') as HTMLVideoElement;
    expect(video).toBeTruthy();
    expect(video.getAttribute('poster')).toBe('https://media.iwalk.pro/media/posters/444444444444444444444444.webp');
    expect(video.closest('figure')?.getAttribute('data-orientation')).toBe('portrait');
    const frame = video.closest('.media-video-frame')!;
    expect(frame.textContent).toContain('0:45');
    fireEvent(video, new Event('play', { bubbles: false }));
    expect(frame.classList.contains('is-playing')).toBe(true);

    // 点击图片触发原生 dialog.showModal()，点击关闭按钮恢复焦点到触发图
    fireEvent.click(firstImg);
    expect(showModalSpy).toHaveBeenCalledTimes(1);
    const dialog = container.querySelector('dialog.media-lightbox') as HTMLDialogElement;
    expect(dialog.getAttribute('closedby')).toBe('any');
    expect(screen.getByText('关闭')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(firstImg);
  });

  it('外链 Bilibili 视频首屏零 iframe，点击播放按钮后按白名单挂载 iframe；未知域名不升级', () => {
    const md = [
      'https://www.bilibili.com/video/BV1xx411c7mD',
      '',
      'https://evil.example.com/embed/123',
    ].join('\n');

    const { container } = render(<ArticleHarness markdown={md} />);
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.querySelectorAll('[data-media-embed]').length).toBe(1);

    const playBtn = container.querySelector('.media-embed-trigger') as HTMLButtonElement;
    expect(playBtn).toBeTruthy();
    fireEvent.click(playBtn);

    const iframe = container.querySelector('iframe.media-embed-frame') as HTMLIFrameElement;
    expect(iframe).toBeTruthy();
    expect(iframe.src).toContain('https://player.bilibili.com/player.html?bvid=BV1xx411c7mD');
    expect(iframe.referrerPolicy).toBe('strict-origin-when-cross-origin');
  });
});
