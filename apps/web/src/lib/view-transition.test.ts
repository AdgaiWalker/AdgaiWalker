import { describe, expect, it, vi } from 'vitest';
import { navigateWithViewTransition } from './view-transition';

describe('view-transition 同文档空间过渡', () => {
  it('开启 prefers-reduced-motion 或无 startViewTransition 时直接跳转并在下帧移交 h1 焦点', async () => {
    document.body.innerHTML = '<main><h1>文章标题</h1></main>';
    const navigate = vi.fn();
    const h1 = document.querySelector('h1')!;
    const focusSpy = vi.spyOn(h1, 'focus');

    navigateWithViewTransition(navigate, '/posts/419a2f');
    expect(navigate).toHaveBeenCalledWith('/posts/419a2f', {});

    await new Promise((r) => setTimeout(r, 10));
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
  });

  it('支持 startViewTransition 时标记并清理唯一 walker-active-title', async () => {
    document.body.innerHTML = '<main><span id="src">标题</span><h1>目标</h1></main>';
    const src = document.getElementById('src')!;
    let resolveFinished!: () => void;
    const finished = new Promise<void>((r) => { resolveFinished = r; });
    const startViewTransition = vi.fn((cb: () => void) => {
      cb();
      return { finished };
    });
    Object.defineProperty(document, 'startViewTransition', {
      value: startViewTransition,
      configurable: true,
    });
    const navigate = vi.fn();

    try {
      navigateWithViewTransition(navigate, '/posts/demo', { sourceElement: src });
      expect(src.style.viewTransitionName).toBe('walker-active-title');
      expect(startViewTransition).toHaveBeenCalledTimes(1);
      expect(navigate).toHaveBeenCalledWith('/posts/demo', {});

      resolveFinished();
      await finished;
      await Promise.resolve();
      expect(src.style.viewTransitionName).toBe('');
    } finally {
      delete (document as { startViewTransition?: unknown }).startViewTransition;
    }
  });
});
