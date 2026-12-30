/** 站主资料（SSOT）：首页与 /me 共用。 */
import { SITE_DESCRIPTIONS, type SiteLocale } from '@walker/shared/i18n';

export type WorkId =
  | 'cuspnow'
  | 'goodloop'
  | 'daily-words'
  | 'xyzidea'
  | 'dorazoom'
  | 'doravoice'
  | 'dsh-id'
  | 'dsh-mail'
  | 'ownline'
  | 'jevify'
  | 'minimal-ux'
  | 'gefei-agent'
  | 'poteto-lens'
  | 'ferry';

export type WorkEntry = {
  id: WorkId;
  name: string;
  years?: string;
  story: string;
  slug?: string;
  link?: string;
  devOnly?: boolean;
  isPrivate?: boolean;
};

export const STARTER_POSTS = [
  { slug: 'future-already-here', title: '未来在来了' },
  { slug: 'fear-as-fuel', title: '我的畏惧，也是动力' },
  { slug: 'design-for-people', title: '设计为人与内容搭桥' },
  { slug: 'ai-low-cost-access', title: '我每个月在 AI 模型上的花销，不到正常价格的三分之一' },
  { slug: 'dora-gear', title: '我的生产力装备：选装备三步法与实测清单' },
] as const;

export const STARTER_POSTS_EN = [
  { slug: 'future-already-here', title: 'The Future Is Already Here' },
  { slug: 'fear-as-fuel', title: 'My Fear Is Also My Fuel' },
  { slug: 'design-for-people', title: 'Design Builds Bridges Between People and Content' },
  { slug: 'ai-low-cost-access', title: 'How I Cut My Monthly AI Model Spend to Under a Third' },
  { slug: 'dora-gear', title: 'My Productivity Gear: A 3-Step Method and Tested Kit' },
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
    `05 年生，黑河学院 24 级艺术生，用知识的 AI 实践主义者。${SITE_DESCRIPTIONS['zh-CN']}`,
    '吃美食、和 Bot 合伙搞算力、模型、存数据与 AI 教程，也做产品出海、探索 Web3 与未来。这是我的公开笔记本：学说人话，记下人生余下 29 年。',
  ] as readonly string[],
  aboutLead: [
    'Walker 是一种状态：带着自己的目标，准备出发、正在出发、歇会再出发。空乘专业给了我时间，马哲给了我方法，AI 给了我路。',
  ] as readonly string[],
  aboutLink: { slug: 'bot-physical-body', title: 'Bot 的精华在物理环境，不在管理方式' },
  did: [
    '2026 年 12 月，把此前零散的折腾收敛成「数据留本地、控制权归用户」这条主线，把 Goodloop、DoraZoom、OwnLine 和 Minimal UX 陆续打磨成形，同时筹备未然界域工作室，准备长期做下去。',
    '2026 年 11 月，在 Linux 主机上跑顺不关机的 Bot 体系，把日常拆单、执行与交叉复核交给机器。',
    '2026 年 10 月，把哥飞的公开文章蒸馏成出海 Agent 发到 GitHub 和 X，AI 还能替我写推文、回评论。做到后来发现它写的东西我自己判断不了，涨了关注，没赚到钱——注意力得先守住，再花出去。',
    '同一个月，试着把日常选择交给概率决策模型 Jev：口号选哪句、动画改不改。碰到改动画它给了 0.54，几乎在抛硬币。小事可以交给概率，拿不准和改变方向的事，决定权在人。',
    '2026 年 3 月，在海拉鲁编程客远程实习写文稿，本想帮海哥减负，结果成了负担，就结束了。更早做过找资源平台、在抖音直播聊 AI、建过学习群——现在觉得不用站上讲台，把验证过的做法留成公开笔记本就够了。',
    '2025 年 8 月底，作为大创项目负责人，我尝试自己用 AI 写代码，正式开始了这条路；11 月上线第一个网站 xyzidea.com；2026 年 5 月搭起这个站（iwalk.pro），一直记到现在。',
  ] as readonly string[],
  work: [
    {
      id: 'cuspnow',
      name: '未然界域',
      years: '2026–',
      story: '未然界域科技工作室：带着好奇探 AI 边界，也做 Agent 开发，帮你用好 AI。',
      link: STUDIO_SITE_URL,
    },
    {
      id: 'goodloop',
      name: 'Goodloop',
      years: '2026–',
      story: '免登录的 AI 实战手册：人看验收、AI 直接照着干，记录只存本地；工具天天换，你的方法不再跟着清零。',
      link: DIY_BOT_WIKI_URL,
    },
    {
      id: 'daily-words',
      name: '今日新词',
      years: '2026–',
      story: '每天凌晨自动扫一遍海外搜索趋势，筛出普通人也能动手做的新需求。',
      link: WORDS_SITE_URL,
    },
    {
      id: 'xyzidea',
      name: 'xyzidea.com',
      years: '2025',
      story: '大二上线的第一个网站：碰到问题不知道找什么工具，说句大白话帮你指路。',
      link: 'https://www.xyzidea.com',
    },
  ] as readonly WorkEntry[],
  projects: [
    {
      id: 'dorazoom',
      name: 'DoraZoom',
      years: '2026',
      slug: 'dorazoom',
      link: 'https://dorazoom.goodloop.si/',
      story: '在屏幕上画个圈，AI 就懂你指哪儿，还能顺着本地记录接上你的进度——别再截图粘贴、打半屏字补前情了。',
    },
    {
      id: 'doravoice',
      name: 'DoraVoice',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/Doravoice',
      story: '按住一个键直接边说边上屏，原声波形一并留在本地随时重听重算，把桌面语音输入和随身录音全握在自己手里。',
    },
    {
      id: 'dsh-id',
      name: 'dsh-id',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/dsh-id',
      story: '让 AI 替你登录网站办事，密码全程隔离、不进对话。',
    },
    {
      id: 'dsh-mail',
      name: 'dsh-mail',
      years: '2026',
      devOnly: true,
      isPrivate: true,
      story: '让 AI 替你读信写草稿，发信先过你手、邮件离线留本机，不用把整个邮箱钥匙交出去（私有开发中）。',
    },
    {
      id: 'ownline',
      name: 'OwnLine',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/VPN-OwnLine',
      story: '把自己的服务器一键配成默认不留访问日志的独享线，跑超流量自动停。不懂代码也能搭，省得被合租 IP 牵连。',
    },
    {
      id: 'jevify',
      name: 'Jevify',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/jevify',
      story: '在大模型前加一道门卫，先把闲聊和刷量拦在计费之外。',
    },
    {
      id: 'minimal-ux',
      name: 'Minimal UX',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/minimal-ux-motion-guard',
      story: '按 3 秒盲看标准让 AI 写出干净界面，花钱删数据先问你，专治 AI 前端满屏塑料卡片和废话。',
    },
    {
      id: 'gefei-agent',
      name: '哥飞 Agent',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/gefei-agent',
      story: '拿海外建站实战案例盘一盘：手头这个词值不值得做。',
    },
    {
      id: 'poteto-lens',
      name: 'poteto-lens',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/poteto-lens',
      story: '把资深工程师的实战判断提炼成 AI 评审规则，写代码前帮你把关，每条都有出处可查。',
    },
    {
      id: 'ferry',
      name: 'Ferry（渡轮）',
      years: '2026–',
      slug: 'ferry-theory',
      link: 'https://github.com/AdgaiWalker/Ferry',
      story: '关于人机协作的底层思考与方法探索（Skill 管流程 · Agent 做执行 · 人做判断 · Git 留证据，长期探索验证中）：路漫漫其修远兮，吾将上下而求索。',
    },
  ] as readonly WorkEntry[],
  thanks: '一路走来要感谢很多人——一直支持我的家人，引我入门的秋芝，带我成长的海哥（海拉鲁编程客），还有陪我一起折腾的朋友们。',
  online: [
    { platform: 'X', href: 'https://x.com/praxiswalker', handle: '@praxiswalker' },
    { platform: 'GitHub', href: 'https://github.com/AdgaiWalker', handle: 'AdgaiWalker' },
    { platform: 'Bilibili', href: 'https://space.bilibili.com/1029612512', handle: 'space.bilibili.com/1029612512' },
    {
      platform: '抖音',
      href: 'https://www.douyin.com/user/MS4wLjABAAAAtFiVHUkHYOtLfF8ZN6Qdt8j-c4KFVjLN9IpeGuFIestUokW7AGwwTLrHX-PJf6oI',
      handle: '哆啦 · 84614099736',
    },
    { platform: '小红书', href: 'https://www.xiaohongshu.com/user/profile/689dd905000000001802921e', handle: '叫我哆啦 · 18938448161' },
    { platform: '微信', copyValue: 'wrjy2049', handle: 'wrjy2049' },
    { platform: '邮件', href: 'mailto:praxiswalker@outlook.com', handle: 'praxiswalker@outlook.com' },
  ] as ReadonlyArray<{ platform: string; href?: string; copyValue?: string; handle: string }>,
};

export const PROFILE_EN: typeof PROFILE = {
  greeting: "Hi, I'm Dora.",
  intro: [
    `Born in 2005, enrolled in 2024 to study art at Heihe University, and a knowledge-driven AI practitioner. ${SITE_DESCRIPTIONS.en}`,
    'Good food, teaming up with bots on compute, models, data storage, and AI tutorials, plus shipping global products and exploring Web3 and what comes next. This is my public notebook: learning to speak plainly and documenting the next 29 years.',
  ] as readonly string[],
  aboutLead: [
    'Walker is a state of motion: carrying a goal of your own, getting ready to set out, already on the road, pausing for breath, then heading out again. Aviation studies gave me time, philosophy gave me a method, and AI gave me a road.',
  ] as readonly string[],
  aboutLink: {
    slug: 'bot-physical-body',
    title: 'The Essence of a Bot Lies in Its Physical Environment, Not Management Style',
  },
  did: [
    'In December 2026, I converged those scattered experiments around one thesis — keeping data local and control with the user — shipping Goodloop, DoraZoom, OwnLine, and Minimal UX while getting CuspNow Studio ready for the long haul.',
    'In November 2026, I got an always-on bot setup running cleanly on a Linux box — handing off daily task breakdown, execution, and cross-checks to machines.',
    'In October 2026, I distilled public indie-maker essays into a global-launch agent on GitHub and X that could even draft posts and reply to comments. Soon I realized I could no longer judge the quality of what it wrote — followers grew, revenue did not. Protect attention first, then spend it.',
    'That same month I tried handing everyday choices to a probabilistic decision model (Jev): which slogan to pick, whether to revise an animation. On the animation it returned 0.54 — basically a coin flip. Small calls can go to probability; uncertain or directional calls belong to a human.',
    'In March 2026, I did a remote writing internship hoping to lighten the workload for a mentor, realized I was adding overhead instead, and stepped away cleanly. Earlier I had tried building resource sites, livestreaming AI on Douyin, and running study groups — now I would rather leave a clean public notebook of tested practices than stand on a podium.',
    'At the end of August 2025, while leading a college innovation project, I tried writing code with AI myself and officially got started; that November I launched my first website xyzidea.com, and in May 2026 I built this site (iwalk.pro) and have been writing here since.',
  ] as readonly string[],
  work: [
    {
      id: 'cuspnow',
      name: 'CuspNow Studio',
      years: '2026–',
      story: 'CuspNow AI Studio: exploring the frontier of AI with curiosity, building practical agents, and helping people put AI to work.',
      link: STUDIO_SITE_URL,
    },
    {
      id: 'goodloop',
      name: 'Goodloop',
      years: '2026–',
      story: 'A no-login AI field guide: you hold the rubric, any AI runs the steps, and your records stay local—so weekly tool churn never resets your work.',
      link: DIY_BOT_WIKI_URL,
    },
    {
      id: 'daily-words',
      name: 'Daily New Words',
      years: '2026–',
      story: 'Scans overseas search trends automatically every morning to surface fresh needs ordinary builders can ship for.',
      link: WORDS_SITE_URL,
    },
    {
      id: 'xyzidea',
      name: 'xyzidea.com',
      years: '2025',
      story: 'My first website launched in sophomore year: describe your problem in plain language and get pointed to the right tool.',
      link: 'https://www.xyzidea.com',
    },
  ] as readonly WorkEntry[],
  projects: [
    {
      id: 'dorazoom',
      name: 'DoraZoom',
      years: '2026',
      slug: 'dorazoom',
      link: 'https://dorazoom.goodloop.si/',
      story: 'Circle anything on screen so AI sees what you mean and picks up from your local history—stop screenshotting, pasting, and typing half a page of context.',
    },
    {
      id: 'doravoice',
      name: 'DoraVoice',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/Doravoice',
      story: 'Hold one key to dictate live into any app while keeping the raw audio archive on your own machine—replacing closed cloud voice recorders with hardware you already own.',
    },
    {
      id: 'dsh-id',
      name: 'dsh-id',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/dsh-id',
      story: 'Lets AI sign into websites for you while keeping passwords strictly isolated outside the prompt.',
    },
    {
      id: 'dsh-mail',
      name: 'dsh-mail',
      years: '2026',
      devOnly: true,
      isPrivate: true,
      story: 'Let AI read chosen emails and draft replies while every send waits for your approval and mail archives locally—without handing over the keys to your whole inbox (private repo).',
    },
    {
      id: 'ownline',
      name: 'OwnLine',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/VPN-OwnLine',
      story: 'Turn your own server into a private line configured without access logs and with automatic traffic cutoff. No coding needed—and no more shared-IP fallout.',
    },
    {
      id: 'jevify',
      name: 'Jevify',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/jevify',
      story: 'A lightweight gatekeeper in front of LLMs that stops chitchat and spam before they burn tokens.',
    },
    {
      id: 'minimal-ux',
      name: 'Minimal UX',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/minimal-ux-motion-guard',
      story: 'Guides AI by a 3-second blind-read standard to ship clean interfaces that ask before touching money or data—the cure for cookie-cutter AI cards and clutter.',
    },
    {
      id: 'gefei-agent',
      name: 'Gefei Agent',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/gefei-agent',
      story: 'Evaluates whether a keyword is worth building for, grounded in real global indie-site case studies.',
    },
    {
      id: 'poteto-lens',
      name: 'poteto-lens',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/poteto-lens',
      story: "Turns a senior engineer's real-world judgment into traceable AI review rules that catch mistakes before code ships.",
    },
    {
      id: 'ferry',
      name: 'Ferry',
      years: '2026–',
      slug: 'ferry-theory',
      link: 'https://github.com/AdgaiWalker/Ferry',
      story: 'A long-term exploration into human-AI collaboration principles (skills guide flow, agents execute, humans judge, Git keeps evidence; ongoing real-world verification) — the road ahead is long, and I will keep searching up and down.',
    },
  ] as readonly WorkEntry[],
  thanks: 'Grateful to everyone who helped along the way — my family who have always supported me, Qiuzhi who opened the door, Haige who helped me grow, and the friends tinkering alongside me.',
  online: [
    { platform: 'X', href: 'https://x.com/praxiswalker', handle: '@praxiswalker' },
    { platform: 'GitHub', href: 'https://github.com/AdgaiWalker', handle: 'AdgaiWalker' },
    { platform: 'Bilibili', href: 'https://space.bilibili.com/1029612512', handle: 'space.bilibili.com/1029612512' },
    {
      platform: 'Douyin',
      href: 'https://www.douyin.com/user/MS4wLjABAAAAtFiVHUkHYOtLfF8ZN6Qdt8j-c4KFVjLN9IpeGuFIestUokW7AGwwTLrHX-PJf6oI',
      handle: '哆啦 · 84614099736',
    },
    { platform: 'Xiaohongshu', href: 'https://www.xiaohongshu.com/user/profile/689dd905000000001802921e', handle: '叫我哆啦 · 18938448161' },
    { platform: 'WeChat', copyValue: 'wrjy2049', handle: 'wrjy2049' },
    { platform: 'Email', href: 'mailto:praxiswalker@outlook.com', handle: 'praxiswalker@outlook.com' },
  ] as ReadonlyArray<{ platform: string; href?: string; copyValue?: string; handle: string }>,
};

export function getProfile(locale: SiteLocale): typeof PROFILE {
  return locale === 'en' ? PROFILE_EN : PROFILE;
}

export const HOME_FEATURED_WORK_IDS = [
  'goodloop',
  'dorazoom',
  'ownline',
  'minimal-ux',
] as const satisfies readonly WorkId[];

export const HOME_MORE_WORK_IDS = [
  'doravoice',
  'daily-words',
  'xyzidea',
  'dsh-id',
  'dsh-mail',
  'jevify',
  'gefei-agent',
  'poteto-lens',
  'ferry',
] as const satisfies readonly WorkId[];

export const HOME_STANDALONE_WORK_IDS = [
  'cuspnow',
] as const satisfies readonly WorkId[];

export const HOME_HIDDEN_WORK_IDS = [] as const satisfies readonly WorkId[];

export type ReadableSlugSourceItem = {
  slug: string;
  visibility?: string;
  published?: boolean;
  aiUsePolicy?: { readable?: boolean };
};

/** 从内容列表提取公开且可读（允许站内跳转 /posts/<slug>）的文章 slug 集合（fail-closed）。 */
export function collectReadablePublicSlugs(
  items: readonly ReadableSlugSourceItem[],
): Set<string> {
  const slugs = new Set<string>();
  for (const item of items) {
    if (item.visibility !== 'public') continue;
    if (item.published === false) continue;
    if (item.aiUsePolicy?.readable !== true) continue;
    if (item.slug) slugs.add(item.slug);
  }
  return slugs;
}

export type WorkSectionOptions = {
  readableSlugs: ReadonlySet<string>;
};

/** 解析单个作品条目：私有项剥离外链/slug；撤回或不可读 slug 剥离并回落到公开 link。 */
export function resolveWorkEntry(
  entry: WorkEntry,
  options?: { readableSlugs?: ReadonlySet<string> },
): WorkEntry {
  if (entry.isPrivate) {
    if (!entry.slug && !entry.link) return entry;
    const { slug: _slug, link: _link, ...rest } = entry;
    return rest;
  }
  if (!entry.slug) return entry;
  if (options?.readableSlugs && !options.readableSlugs.has(entry.slug)) {
    const { slug: _slug, ...rest } = entry;
    return rest;
  }
  return entry;
}

export type WorkCatalogValidationInput = {
  work: readonly WorkEntry[];
  projects: readonly WorkEntry[];
  featuredIds?: readonly string[];
  moreWorkIds?: readonly string[];
  standaloneIds?: readonly string[];
  hiddenIds?: readonly string[];
  withdrawnSlugs?: ReadonlySet<string> | readonly string[];
  allowedSlugs?: ReadonlySet<string>;
};

/** 校验作品目录不变量：无重复 ID、四类去向完备且互斥、无撤回/不可读 slug、私有项不挂 link/slug。 */
export function validateWorkCatalog({
  work,
  projects,
  featuredIds = HOME_FEATURED_WORK_IDS,
  moreWorkIds = HOME_MORE_WORK_IDS,
  standaloneIds = HOME_STANDALONE_WORK_IDS,
  hiddenIds = HOME_HIDDEN_WORK_IDS,
  withdrawnSlugs,
  allowedSlugs,
}: WorkCatalogValidationInput): void {
  const pool: readonly WorkEntry[] = [...work, ...projects];
  const byId = new Map<string, WorkEntry>();
  const duplicates: string[] = [];

  for (const entry of pool) {
    if (byId.has(entry.id)) {
      duplicates.push(entry.id);
    } else {
      byId.set(entry.id, entry);
    }
    if (entry.isPrivate && (entry.link || entry.slug)) {
      throw new Error(`Private work entry "${entry.id}" must not expose link or slug`);
    }
  }

  if (duplicates.length > 0) {
    throw new Error(`Duplicate work entry id(s): ${[...new Set(duplicates)].join(', ')}`);
  }

  const buckets: ReadonlyArray<{
    name: 'featured' | 'more' | 'standalone' | 'hidden';
    label: string;
    ids: readonly string[];
  }> = [
    { name: 'featured', label: 'featured', ids: featuredIds },
    { name: 'more', label: 'folded', ids: moreWorkIds },
    { name: 'standalone', label: 'standalone', ids: standaloneIds },
    { name: 'hidden', label: 'hidden', ids: hiddenIds },
  ];

  const assigned = new Map<string, string>();
  for (const bucket of buckets) {
    const seen = new Set<string>();
    for (const id of bucket.ids) {
      if (seen.has(id)) {
        throw new Error(`Duplicate ${bucket.label} work id: ${id}`);
      }
      const prevBucket = assigned.get(id);
      if (prevBucket) {
        throw new Error(`Work id "${id}" cannot appear in both ${prevBucket} and ${bucket.name}`);
      }
      if (!byId.has(id)) {
        throw new Error(`Missing ${bucket.label} work id: ${id}`);
      }
      seen.add(id);
      assigned.set(id, bucket.name);
    }
  }

  const unassigned = pool.filter((entry) => !assigned.has(entry.id)).map((entry) => entry.id);
  if (unassigned.length > 0) {
    throw new Error(
      `Unassigned work entry id(s): ${unassigned.join(', ')} (must appear in featured, more, standalone, or hidden)`,
    );
  }

  const withdrawnSet = withdrawnSlugs instanceof Set
    ? withdrawnSlugs
    : withdrawnSlugs
      ? new Set(withdrawnSlugs)
      : undefined;

  for (const entry of pool) {
    if (!entry.slug) continue;
    if (withdrawnSet?.has(entry.slug)) {
      throw new Error(`Work entry "${entry.id}" references withdrawn/unreadable slug "${entry.slug}"`);
    }
    if (allowedSlugs && !allowedSlugs.has(entry.slug)) {
      throw new Error(`Work entry "${entry.id}" references unknown or non-public slug "${entry.slug}"`);
    }
  }
}

export function selectHomeWorkSections(
  work: readonly WorkEntry[],
  projects: readonly WorkEntry[],
  featuredIds: readonly string[] = HOME_FEATURED_WORK_IDS,
  moreWorkIds: readonly string[] = HOME_MORE_WORK_IDS,
  standaloneIds: readonly string[] = HOME_STANDALONE_WORK_IDS,
  hiddenIds: readonly string[] = HOME_HIDDEN_WORK_IDS,
  options?: { readableSlugs?: ReadonlySet<string> },
): {
  featured: readonly WorkEntry[];
  more: readonly WorkEntry[];
} {
  validateWorkCatalog({ work, projects, featuredIds, moreWorkIds, standaloneIds, hiddenIds });
  const pool: readonly WorkEntry[] = [...work, ...projects];
  const byId = new Map<string, WorkEntry>(pool.map((entry) => [entry.id, entry]));
  const featured = featuredIds.map((id) => resolveWorkEntry(byId.get(id)!, options));
  const more = moreWorkIds.map((id) => resolveWorkEntry(byId.get(id)!, options));
  return { featured, more };
}

/** 首页作品区单一选择器（React 首页/关于页与预渲染共用）：强校验目录完备性并按实时可读集合解析链接。 */
export function getHomeWorkSections(
  locale: SiteLocale,
  options: WorkSectionOptions,
): {
  featured: readonly WorkEntry[];
  more: readonly WorkEntry[];
} {
  const profile = getProfile(locale);
  return selectHomeWorkSections(
    profile.work,
    profile.projects,
    HOME_FEATURED_WORK_IDS,
    HOME_MORE_WORK_IDS,
    HOME_STANDALONE_WORK_IDS,
    HOME_HIDDEN_WORK_IDS,
    options,
  );
}
