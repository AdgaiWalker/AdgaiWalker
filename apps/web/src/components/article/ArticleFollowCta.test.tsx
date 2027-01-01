import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ArticleFollowCta } from './ArticleFollowCta';

const trackJourneyAct = vi.fn();
vi.mock('../../shared/journey-probe', () => ({
  trackJourneyAct: (...args: unknown[]) => trackJourneyAct(...args),
}));

describe('ArticleFollowCta 涨粉与私域转化组件', () => {
  beforeEach(() => {
    trackJourneyAct.mockReset();
  });

  it('渲染真实关注链接与 RSS，并在点击时上报带文章 slug 的埋点', () => {
    render(<ArticleFollowCta slug="codex-intro" domain="ai" locale="zh-CN" />);
    const xLink = screen.getByRole('link', { name: '关注 X @praxiswalker' });
    expect(xLink.getAttribute('href')).toBe('https://x.com/praxiswalker');
    expect(xLink.getAttribute('rel')).toContain('noopener');

    fireEvent.click(xLink);
    expect(trackJourneyAct).toHaveBeenCalledWith('outbound_link', {
      surface: 'article',
      slug: 'codex-intro',
      target: 'https://x.com/praxiswalker',
      label: 'follow-x',
    });

    fireEvent.click(screen.getByRole('link', { name: 'RSS 订阅' }));
    expect(trackJourneyAct).toHaveBeenCalledWith('internal_link', {
      surface: 'article',
      slug: 'codex-intro',
      target: '/rss.xml',
      label: 'follow-rss',
    });
  });

  it('复制微信号时写入剪贴板并上报 copy 事件', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    render(<ArticleFollowCta slug="cc-intro" locale="zh-CN" />);
    fireEvent.click(screen.getByRole('button', { name: '复制微信号' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('wrjy2049'));
    expect(trackJourneyAct).toHaveBeenCalledWith('copy', {
      surface: 'article',
      slug: 'cc-intro',
      target: 'wechat',
      label: 'follow-wechat',
    });
  });
});
