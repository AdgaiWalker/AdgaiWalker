/**
 * 状态显示标签与站外链接单一定义。
 */
export const STATUS_LABELS: Record<string, string> = {
  thinking: '构思中',
  validating: '验证中',
  building: '实现中',
  verified: '已完成',
  archived: '已归档',
};

export const SITE_LINKS = {
  email: 'praxiswalker@outlook.com',
  mailto: 'mailto:praxiswalker@outlook.com',
  x: 'https://x.com/praxiswalker',
  wechat: 'wrjy2049',
  github: 'https://github.com/AdgaiWalker',
  bilibili: 'https://space.bilibili.com/1029612512',
  douyin: 'https://www.douyin.com/user/MS4wLjABAAAAtFiVHUkHYOtLfF8ZN6Qdt8j-c4KFVjLN9IpeGuFIestUokW7AGwwTLrHX-PJf6oI',
  xiaohongshu: 'https://www.xiaohongshu.com/user/profile/689dd905000000001802921e',
  rss: '/rss.xml',
  llms: '/llms.txt',
} as const;
