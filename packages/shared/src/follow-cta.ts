import type { SiteLocale } from './i18n.js';

/** 关注与私域沉淀的真实入口（与 apps/web/src/data/profile.ts 的 online 保持一致） */
export const FOLLOW_X_URL = 'https://x.com/praxiswalker';
export const FOLLOW_WECHAT_ID = 'wrjy2049';
export const FOLLOW_RSS_PATH = '/rss.xml';

export interface FollowCtaChannel {
  id: 'x' | 'wechat' | 'rss';
  kind: 'external' | 'copy' | 'internal';
  label: string;
  href?: string;
  displayValue?: string;
}

export interface FollowCtaModel {
  variant: 'practice' | 'notebook' | 'en';
  headline: string;
  body: string;
  channels: FollowCtaChannel[];
}

export interface FollowCtaInput {
  slug?: string;
  domain?: string;
  series?: string;
  tags?: readonly string[];
  locale: SiteLocale;
}

/**
 * 涨粉与私域沉淀 CTA：按文章主题给一套克制的下一步，不做全站弹窗、不堆砌多个出口。
 * SPA（PostDetailPage）与构建期预渲染共用同一解析器，保证首屏无 JS 也带可点击的关注链接。
 */
export function resolveFollowCta(input: FollowCtaInput): FollowCtaModel {
  if (input.locale !== 'zh-CN') {
    return {
      variant: 'en',
      headline: 'Want more field notes like this?',
      body: 'I share methods and tools as I test them. Follow along on X, or subscribe via RSS—no algorithm required.',
      channels: [
        { id: 'x', kind: 'external', label: 'Follow @praxiswalker on X', href: FOLLOW_X_URL },
        { id: 'rss', kind: 'internal', label: 'Subscribe via RSS', href: FOLLOW_RSS_PATH },
      ],
    };
  }

  const hay = `${input.domain ?? ''} ${input.series ?? ''} ${(input.tags ?? []).join(' ')}`;
  const isLife = input.domain === 'life' || /日记|随笔|生活/.test(hay);

  const channels: FollowCtaChannel[] = [
    { id: 'x', kind: 'external', label: '关注 X @praxiswalker', href: FOLLOW_X_URL },
    { id: 'wechat', kind: 'copy', label: '复制微信号', displayValue: `微信号 ${FOLLOW_WECHAT_ID}` },
    { id: 'rss', kind: 'internal', label: 'RSS 订阅', href: FOLLOW_RSS_PATH },
  ];

  if (isLife) {
    return {
      variant: 'notebook',
      headline: '喜欢这种不端着、真实记下来的文字？',
      body: '日常试错、灵感和新做的东西会先发在 X（@praxiswalker）；想加微信交流可以直接复制微信号。',
      channels,
    };
  }

  return {
    variant: 'practice',
    headline: '这套方法我还在持续实测和更新',
    body: '后续的版本迭代、踩坑和新工具会先发在 X（@praxiswalker）；想交流细节可以加微信，习惯 RSS 阅读器也可以直接订阅。',
    channels,
  };
}
