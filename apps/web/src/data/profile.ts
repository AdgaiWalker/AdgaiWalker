/** 站主资料（SSOT）：首页与 /me 共用。 */
import { SITE_DESCRIPTIONS, type SiteLocale } from '@walker/shared';

export type WorkEntry = {
  name: string;
  years?: string;
  story: string;
  slug?: string;
  link?: string;
  devOnly?: boolean;
};

export const STARTER_POSTS = [
  { slug: 'fear-as-fuel', title: '我的畏惧，也是动力' },
  { slug: '419a2f', title: '把害怕开始变成可执行动作' },
  { slug: 'ideas-beyond-time', title: '点子是不分时空的资产' },
] as const;

export const STARTER_POSTS_EN = [
  { slug: 'fear-as-fuel', title: 'My Fear Is Also My Fuel' },
  { slug: '419a2f', title: 'Turning the Fear of Starting Into a Next Step' },
  { slug: 'ideas-beyond-time', title: 'Ideas Are Assets Beyond Time and Space' },
] as const;

export function getStarterPosts(locale: SiteLocale) {
  return locale === 'en' ? STARTER_POSTS_EN : STARTER_POSTS;
}

export const STUDIO_SITE_URL = 'https://cuspnow.com';
export const DIY_BOT_WIKI_URL = 'https://goodloop.si';
export const WORDS_SITE_URL = 'https://usd.goodloop.si';

export const PROFILE = {
  greeting: '你好，我是 Dora。',
  intro: [
    `05 年生，黑河学院 24 级艺术生，AI 实践主义者。${SITE_DESCRIPTIONS['zh-CN']}`,
    '吃美食、指挥 AI 干活、出海赚钱、预测未来。这是我的公开笔记本：学说人话，记下人生余下 29 年。',
  ] as readonly string[],
  aboutLead: [
    'Walker 是一种状态：带着自己的目标，准备出发、正在出发、歇会再出发。空乘专业给了我时间，马哲给了我方法，AI 给了我路。',
  ] as readonly string[],
  aboutLink: { slug: 'bot-physical-body', title: 'Bot 的精华在物理环境，不在管理方式' },
  did: [
    '2026 年 11 月，在 Linux 主机上跑顺不关机的 Bot 体系，把日常拆单、执行与交叉复核交给机器。',
    '2026 年 10 月，把哥飞的公开文章蒸馏成出海 Agent 发到 GitHub 和 X，AI 还能替我写推文、回评论。做到后来发现它写的东西我自己判断不了，涨了关注，没赚到钱——注意力得先守住，再花出去。',
    '同一个月，试着把日常选择交给概率决策模型 Jev：口号选哪句、动画改不改。碰到改动画它给了 0.54，几乎在抛硬币。小事可以交给概率，拿不准和改变方向的事，决定权在人。',
    '2026 年 3 月，在海拉鲁编程客远程实习写文稿，本想帮海哥减负，结果成了负担，就结束了。更早做过找资源平台、在抖音直播聊 AI、建过学习群——现在觉得不用站上讲台，把验证过的做法留成公开笔记本就够了。',
    '2025 年夏天开始用 AI 写代码，11 月独立上线第一个网站 xyzidea.com；2026 年 5 月搭起这个站（iwalk.pro），一直记到现在。',
  ] as readonly string[],
  work: [
    {
      name: '未然界域',
      years: '2026–',
      story: '未然界域科技工作室：带着好奇探 AI 边界，也做 Agent 开发，帮你用好 AI。',
      link: STUDIO_SITE_URL,
    },
    {
      name: 'DeepSeek Bot 新手指南',
      years: '2026–',
      story: '从安装 DeepSeek Bot 开始的私人 AI 助手工作手册：环境搭建、派单与验收记录。',
      link: DIY_BOT_WIKI_URL,
    },
    {
      name: '今日新词',
      years: '2026–',
      story: '每天凌晨自动扫一遍海外搜索趋势，筛出普通人也能动手做的新需求。',
      link: WORDS_SITE_URL,
    },
    {
      name: 'xyzidea.com',
      years: '2025',
      story: '大二上线的第一个网站：碰到问题不知道找什么工具，说句大白话帮你指路。',
      link: 'https://www.xyzidea.com',
    },
  ] as readonly WorkEntry[],
  projects: [
    {
      name: 'DoraZoom',
      years: '2026',
      slug: 'dorazoom',
      link: 'https://dorazoom.iwalk.pro/',
      story: '演示或共享屏幕时，按一下快捷键指哪放大哪，顺手在画面上画圈、写字、截图。',
    },
    {
      name: 'dsh-id',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/dsh-id',
      story: '让 AI 替我登录网站办事，密码全程隔离、不进对话。',
    },
    {
      name: 'dsh-mail',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/dsh-mail',
      story: '注册网站时不用切回邮箱翻找，AI 自己收验证码并填完。',
    },
    {
      name: 'OwnLine',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/VPN-OwnLine',
      story: '两分钟在自己的云服务器上搭一条独享稳线，超额自动断流。',
    },
    {
      name: 'Jevify',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/jevify',
      story: '在大模型前加一道门卫，先把闲聊和刷量拦在计费之外。',
    },
    {
      name: 'Minimal UX',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/minimal-ux-motion-guard',
      story: '做界面时的自检尺：删掉多余说明，做不到 3 秒看懂就返工。',
    },
    {
      name: '哥飞 Agent',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/gefei-agent',
      story: '拿海外建站实战案例盘一盘：手头这个词值不值得做。',
    },
    {
      name: 'poteto-lens',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/poteto-lens',
      story: '从 lauren (@poteto) 公开工程实践提炼的工程判断 skill，规则均可追溯出处。',
    },
  ] as readonly WorkEntry[],
  thanks: '一路走来要感谢很多人——引我入门的秋芝，带我成长的海哥（海拉鲁编程客），还有陪我一起折腾的朋友们。',
  online: [
    { platform: 'X', href: 'https://x.com/praxiswalker', handle: '@praxiswalker' },
    { platform: 'GitHub', href: 'https://github.com/AdgaiWalker', handle: 'AdgaiWalker' },
    { platform: 'Bilibili', href: 'https://space.bilibili.com/1029612512', handle: 'space.bilibili.com/1029612512' },
    { platform: '小红书', href: 'https://www.xiaohongshu.com/user/profile/689dd905000000001802921e', handle: '哆啦' },
    { platform: '微信', copyValue: 'wrjy2049', handle: 'wrjy2049' },
    { platform: '邮件', href: 'mailto:praxiswalker@outlook.com', handle: 'praxiswalker@outlook.com' },
  ] as ReadonlyArray<{ platform: string; href?: string; copyValue?: string; handle: string }>,
};

export const PROFILE_EN: typeof PROFILE = {
  greeting: "Hi, I'm Dora.",
  intro: [
    `Born in 2005, class of '24 art student at Heihe University, and an AI practitioner. ${SITE_DESCRIPTIONS.en}`,
    'Good food, directing AI agents, shipping global products, and thinking about what comes next. This is my public notebook: learning to speak plainly and documenting the next 29 years.',
  ] as readonly string[],
  aboutLead: [
    'Walker is a state of motion: carrying a goal of your own, getting ready to set out, already on the road, pausing for breath, then heading out again. Aviation studies gave me time, philosophy gave me a method, and AI gave me a road.',
  ] as readonly string[],
  aboutLink: {
    slug: 'bot-physical-body',
    title: 'The Essence of a Bot Lies in Its Physical Environment, Not Management Style',
  },
  did: [
    'In November 2026, I got an always-on bot setup running cleanly on a Linux box — handing off daily task breakdown, execution, and cross-checks to machines.',
    'In October 2026, I distilled public indie-maker essays into a global-launch agent on GitHub and X that could even draft posts and reply to comments. Soon I realized I could no longer judge the quality of what it wrote — followers grew, revenue did not. Protect attention first, then spend it.',
    'That same month I tried handing everyday choices to a probabilistic decision model (Jev): which slogan to pick, whether to revise an animation. On the animation it returned 0.54 — basically a coin flip. Small calls can go to probability; uncertain or directional calls belong to a human.',
    'In March 2026, I did a remote writing internship hoping to lighten the workload for a mentor, realized I was adding overhead instead, and stepped away cleanly. Earlier I had tried building resource sites, livestreaming AI on Douyin, and running study groups — now I would rather leave a clean public notebook of tested practices than stand on a podium.',
    'I started coding with AI in summer 2025, launched my first solo site xyzidea.com that November, and started this site (iwalk.pro) in May 2026 — still writing here today.',
  ] as readonly string[],
  work: [
    {
      name: 'CuspNow Studio',
      years: '2026–',
      story: 'CuspNow AI Studio: exploring the frontier of AI with curiosity, building practical agents, and helping people put AI to work.',
      link: STUDIO_SITE_URL,
    },
    {
      name: 'DeepSeek Bot Starter Guide',
      years: '2026–',
      story: 'A personal AI assistant field manual starting from DeepSeek Bot installation: setup, dispatching work, and verifying outputs.',
      link: DIY_BOT_WIKI_URL,
    },
    {
      name: 'Daily New Words',
      years: '2026–',
      story: 'Scans overseas search trends automatically every morning to surface fresh needs ordinary builders can ship for.',
      link: WORDS_SITE_URL,
    },
    {
      name: 'xyzidea.com',
      years: '2025',
      story: 'My first website launched in sophomore year: describe your problem in plain language and get pointed to the right tool.',
      link: 'https://www.xyzidea.com',
    },
  ] as readonly WorkEntry[],
  projects: [
    {
      name: 'DoraZoom',
      years: '2026',
      slug: 'dorazoom',
      link: 'https://dorazoom.iwalk.pro/',
      story: 'Hit a shortcut during demos or screen sharing to zoom right where you point, then circle, annotate, and capture.',
    },
    {
      name: 'dsh-id',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/dsh-id',
      story: 'Lets AI sign into websites for you while keeping passwords strictly isolated outside the prompt.',
    },
    {
      name: 'dsh-mail',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/dsh-mail',
      story: 'No more tab-switching to dig up verification codes — AI reads the inbox code and fills it in.',
    },
    {
      name: 'OwnLine',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/VPN-OwnLine',
      story: 'Spin up a dedicated line on your own cloud server in two minutes, with automatic cutoff on quota limits.',
    },
    {
      name: 'Jevify',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/jevify',
      story: 'A lightweight gatekeeper in front of LLMs that stops chitchat and spam before they burn tokens.',
    },
    {
      name: 'Minimal UX',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/minimal-ux-motion-guard',
      story: 'My interface self-check ruler: strip needless explanations; if you cannot tell what to do in 3 seconds, rework it.',
    },
    {
      name: 'Gefei Agent',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/gefei-agent',
      story: 'Evaluates whether a keyword is worth building for, grounded in real global indie-site case studies.',
    },
    {
      name: 'poteto-lens',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/poteto-lens',
      story: 'An engineering judgment skill distilled from Lauren (@poteto)’s public engineering notes, with every rule traceable to its source.',
    },
  ] as readonly WorkEntry[],
  thanks: 'Grateful to everyone who helped along the way — Qiuzhi who opened the door, Haige who helped me grow, and the friends tinkering alongside me.',
  online: [
    { platform: 'X', href: 'https://x.com/praxiswalker', handle: '@praxiswalker' },
    { platform: 'GitHub', href: 'https://github.com/AdgaiWalker', handle: 'AdgaiWalker' },
    { platform: 'Bilibili', href: 'https://space.bilibili.com/1029612512', handle: 'space.bilibili.com/1029612512' },
    { platform: 'Xiaohongshu', href: 'https://www.xiaohongshu.com/user/profile/689dd905000000001802921e', handle: 'Dora' },
    { platform: 'WeChat', copyValue: 'wrjy2049', handle: 'wrjy2049' },
    { platform: 'Email', href: 'mailto:praxiswalker@outlook.com', handle: 'praxiswalker@outlook.com' },
  ] as ReadonlyArray<{ platform: string; href?: string; copyValue?: string; handle: string }>,
};

export function getProfile(locale: SiteLocale): typeof PROFILE {
  return locale === 'en' ? PROFILE_EN : PROFILE;
}
