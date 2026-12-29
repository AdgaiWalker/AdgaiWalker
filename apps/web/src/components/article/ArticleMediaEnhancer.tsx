/**
 * 文章正文富媒体交互增强：
 * 1) 图片画廊灯箱：优先按需懒加载成熟组件 PhotoSwipe v5（首屏 0 KB；支持手机双指捏合缩放、左右滑切换整篇所有大图、下拉关闭与无障碍回焦），
 *    在降级/无布局环境自动回退至原生 `<dialog closedby="any">`；
 * 2) 外链视频 Facade 点击装载：仅用户明确点击后按严格白名单挂载 iframe，首屏零第三方脚本；
 * 3) 原生 `<video>` 播放态联动：开播后淡出时长角标，不遮挡原生控制栏。
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { isSafeMediaUrl, parseExternalVideoUrl } from '@walker/shared/media';
import { useI18n } from '../../i18n/context';
import { isQrImageSrc, trackJourneyQrView } from '../../shared/journey-probe';

interface LightboxItem {
  src: string;
  alt: string;
  caption: string;
}

interface Props {
  containerRef: RefObject<HTMLElement | null>;
  html: string;
}

function mountExternalVideoIframe(trigger: HTMLButtonElement): void {
  const figure = trigger.closest<HTMLElement>('[data-media-embed]');
  const shell = figure?.querySelector<HTMLElement>('.media-embed-shell');
  const watchUrl = figure?.dataset.watchUrl ?? '';
  if (!figure || !shell || !watchUrl) return;
  const verified = parseExternalVideoUrl(watchUrl);
  if (!verified) return;

  const iframe = document.createElement('iframe');
  iframe.className = 'media-embed-frame';
  iframe.src = verified.embedUrl;
  iframe.title = trigger.getAttribute('aria-label') || 'Video player';
  iframe.allow = 'fullscreen; picture-in-picture; encrypted-media';
  iframe.allowFullscreen = true;
  iframe.referrerPolicy = 'strict-origin-when-cross-origin';
  iframe.loading = 'eager';

  shell.replaceChildren(iframe);
  shell.classList.add('is-loaded');
}

function canUsePhotoSwipe(): boolean {
  if (typeof window === 'undefined' || typeof ResizeObserver === 'undefined') return false;
  // jsdom 无真实视口尺寸，回落至原生 <dialog> 以保证测试与极简环境稳定
  return window.innerWidth > 0 && window.innerHeight > 0 && !navigator.userAgent.toLowerCase().includes('jsdom');
}

export function ArticleMediaEnhancer({ containerRef, html }: Props) {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const pswpRef = useRef<{ close: () => void } | null>(null);
  const [active, setActive] = useState<LightboxItem | null>(null);

  const openFallbackDialog = useCallback((img: HTMLImageElement) => {
    const src = img.dataset.lightboxSrc || img.currentSrc || img.src;
    if (!src || !isSafeMediaUrl(src)) return;
    if (isQrImageSrc(src)) trackJourneyQrView(src, 'article');
    triggerRef.current = img;
    setActive({
      src,
      alt: img.alt || '',
      caption: img.dataset.lightboxCaption || img.alt || '',
    });
  }, []);

  const openGallery = useCallback(
    async (clickedImg: HTMLImageElement) => {
      const root = containerRef.current;
      const clickedSrc = clickedImg.dataset.lightboxSrc || clickedImg.currentSrc || clickedImg.src;
      if (!root || !clickedSrc || !isSafeMediaUrl(clickedSrc)) return;
      if (isQrImageSrc(clickedSrc)) trackJourneyQrView(clickedSrc, 'article');

      if (!canUsePhotoSwipe()) {
        openFallbackDialog(clickedImg);
        return;
      }

      const imgs = Array.from(root.querySelectorAll<HTMLImageElement>('img[data-lightbox-src]')).filter((el) =>
        isSafeMediaUrl(el.dataset.lightboxSrc || el.currentSrc || el.src),
      );
      const startIndex = Math.max(0, imgs.indexOf(clickedImg));
      if (imgs.length === 0) return;

      try {
        const [{ default: PhotoSwipe }] = await Promise.all([
          import('photoswipe'),
          import('photoswipe/style.css'),
        ]);

        const dataSource = imgs.map((el) => {
          const src = el.dataset.lightboxSrc || el.currentSrc || el.src;
          const attrW = Number(el.getAttribute('width'));
          const attrH = Number(el.getAttribute('height'));
          const width = attrW > 0 ? attrW : el.naturalWidth > 0 ? el.naturalWidth : 1600;
          const height = attrH > 0 ? attrH : el.naturalHeight > 0 ? el.naturalHeight : 1000;
          return {
            src,
            w: width,
            h: height,
            alt: el.alt || '',
            caption: el.dataset.lightboxCaption || el.alt || '',
            element: el,
            msrc: el.currentSrc || src,
          };
        });

        const reducedMotion =
          typeof window.matchMedia === 'function' &&
          window.matchMedia('(prefers-reduced-motion: reduce)').matches;

        pswpRef.current?.close();
        const pswp = new PhotoSwipe({
          dataSource,
          index: startIndex,
          bgOpacity: 0.9,
          showHideAnimationType: reducedMotion ? 'none' : 'zoom',
          wheelToZoom: true,
          closeTitle: t.post.lightboxClose,
          zoomTitle: t.post.lightboxZoom,
          arrowPrevTitle: t.post.lightboxPrev,
          arrowNextTitle: t.post.lightboxNext,
        });

        pswp.on('uiRegister', () => {
          pswp.ui?.registerElement({
            name: 'walker-caption',
            order: 9,
            isButton: false,
            appendTo: 'root',
            html: '',
            onInit: (el) => {
              el.className = 'pswp__walker-caption';
              const syncCaption = () => {
                const curr = pswp.currSlide?.data as { caption?: string } | undefined;
                const text = curr?.caption?.trim() ?? '';
                el.textContent = text;
                el.hidden = !text;
              };
              pswp.on('change', syncCaption);
              syncCaption();
            },
          });
        });

        pswp.on('destroy', () => {
          if (pswpRef.current === pswp) pswpRef.current = null;
          const currData = pswp.currSlide?.data as { element?: HTMLElement } | undefined;
          const target = currData?.element ?? clickedImg;
          if (target && target.isConnected) {
            target.focus({ preventScroll: true });
          }
        });

        pswpRef.current = pswp;
        pswp.init();
      } catch {
        openFallbackDialog(clickedImg);
      }
    },
    [containerRef, openFallbackDialog, t.post.lightboxClose, t.post.lightboxNext, t.post.lightboxPrev, t.post.lightboxZoom],
  );

  useEffect(() => {
    return () => {
      pswpRef.current?.close();
      pswpRef.current = null;
    };
  }, []);

  const closeLightbox = useCallback(() => {
    const dialog = dialogRef.current;
    if (dialog?.open) {
      dialog.close();
    } else {
      setActive(null);
    }
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (active) {
      if (!dialog.open) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal();
        } else {
          dialog.setAttribute('open', '');
        }
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [active]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const onClose = () => {
      setActive(null);
      const trigger = triggerRef.current;
      triggerRef.current = null;
      if (trigger && trigger.isConnected) {
        trigger.focus({ preventScroll: true });
      }
    };
    dialog.addEventListener('close', onClose);
    return () => dialog.removeEventListener('close', onClose);
  }, []);

  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;

    const onClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;

      const embedTrigger = target.closest<HTMLButtonElement>('.media-embed-trigger');
      if (embedTrigger && root.contains(embedTrigger)) {
        event.preventDefault();
        mountExternalVideoIframe(embedTrigger);
        return;
      }

      const img = target.closest<HTMLImageElement>('img[data-lightbox-src]');
      if (img && root.contains(img)) {
        event.preventDefault();
        void openGallery(img);
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const target = event.target as HTMLElement | null;
      if (!target || !target.matches('img[data-lightbox-src]') || !root.contains(target)) return;
      event.preventDefault();
      void openGallery(target as HTMLImageElement);
    };

    const onVideoPlay = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLVideoElement)) return;
      target.closest('.media-video-frame')?.classList.add('is-playing');
    };

    const onVideoEnded = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLVideoElement)) return;
      target.closest('.media-video-frame')?.classList.remove('is-playing');
    };

    root.addEventListener('click', onClick);
    root.addEventListener('keydown', onKeyDown);
    root.addEventListener('play', onVideoPlay, true);
    root.addEventListener('ended', onVideoEnded, true);
    return () => {
      root.removeEventListener('click', onClick);
      root.removeEventListener('keydown', onKeyDown);
      root.removeEventListener('play', onVideoPlay, true);
      root.removeEventListener('ended', onVideoEnded, true);
    };
  }, [containerRef, html, openGallery]);

  const handleBackdropClick = (event: React.MouseEvent<HTMLDialogElement>) => {
    const dialog = dialogRef.current;
    if (!dialog || event.target !== dialog) return;
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      dialog.close();
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="media-lightbox"
      aria-label={t.post.lightboxAria}
      onClick={handleBackdropClick}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      {active ? (
        <div className="media-lightbox-surface">
          <img className="media-lightbox-img" src={active.src} alt={active.alt} />
          <div className="media-lightbox-bar">
            {active.caption ? <p className="media-lightbox-caption">{active.caption}</p> : <span />}
            <button type="button" className="media-lightbox-close" onClick={closeLightbox}>
              {t.post.lightboxClose}
            </button>
          </div>
        </div>
      ) : null}
    </dialog>
  );
}
