/**
 * 文章正文富媒体交互增强（零第三方依赖）：
 * 1) 原生 `<dialog closedby="any">` 图片灯箱：showModal() 顶层聚焦、Esc 与点击遮罩关闭（含 Safari 兜底）、关闭回焦触发图；
 * 2) 外链视频 Facade 点击装载：仅用户明确点击后按严格白名单挂载 iframe，首屏零第三方脚本；
 * 3) 原生 `<video>` 播放态联动：开播后淡出时长角标，不遮挡原生控制栏。
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { isSafeMediaUrl, parseExternalVideoUrl } from '@walker/shared';
import { useI18n } from '../../i18n/context';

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

export function ArticleMediaEnhancer({ containerRef, html }: Props) {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const [active, setActive] = useState<LightboxItem | null>(null);

  const openLightbox = useCallback((img: HTMLImageElement) => {
    const src = img.dataset.lightboxSrc || img.currentSrc || img.src;
    if (!src || !isSafeMediaUrl(src)) return;
    triggerRef.current = img;
    setActive({
      src,
      alt: img.alt || '',
      caption: img.dataset.lightboxCaption || img.alt || '',
    });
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
        openLightbox(img);
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const target = event.target as HTMLElement | null;
      if (!target || !target.matches('img[data-lightbox-src]') || !root.contains(target)) return;
      event.preventDefault();
      openLightbox(target as HTMLImageElement);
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
  }, [containerRef, html, openLightbox]);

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
