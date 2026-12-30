/**
 * 站主公开资料唯一结构化真相源（供服务端 Agent get_profile 工具与跨包引用）。
 * 与 apps/web/src/data/profile.ts 保持事实一致，不含未公开草稿或私有仓库链接。
 */

export interface SiteOwnerWorkItem {
  id: string;
  name: string;
  years?: string;
  story: string;
  slug?: string;
  link?: string;
  isPrivate?: boolean;
}

export interface SiteOwnerContact {
  platform: string;
  handle: string;
  href?: string;
  copyValue?: string;
}

export interface SiteOwnerProfile {
  name: string;
  siteName: string;
  siteUrl: string;
  pronoun: '他';
  gender: '男';
  birthYear: number;
  school: string;
  major: string;
  tagline: string;
  focus: string;
  timeline: readonly string[];
  work: readonly SiteOwnerWorkItem[];
  projects: readonly SiteOwnerWorkItem[];
  thanks: string;
  online: readonly SiteOwnerContact[];
}

export const SITE_OWNER_PROFILE: SiteOwnerProfile = {
  name: 'Dora',
  siteName: 'Walker',
  siteUrl: 'https://www.iwalk.pro',
  pronoun: '他',
  gender: '男',
  birthYear: 2005,
  school: '黑河学院（24 级）',
  major: '艺术生（空乘方向）',
  tagline:
    '05 年生，黑河学院 24 级艺术生，用知识的 AI 实践主义者。人最贵的是注意力——他致力于通过自己实测的 AI 工具、基建与教程，帮人花更少的注意力，做自己真正感兴趣、也面向未来的事。',
  focus:
    '吃美食、和 Bot 合伙搞算力、模型、存数据与 AI 教程，也做产品出海、探索 Web3 与未来。Walker（iwalk.pro）是他的公开笔记本。',
  timeline: [
    '2026 年 12 月，把此前零散的折腾收敛成「数据留本地、控制权归用户」这条主线，把 Goodloop、DoraZoom、OwnLine 和 Minimal UX 陆续打磨成形，同时筹备未然界域工作室，准备长期做下去。',
    '2026 年 11 月，在 Linux 主机上跑顺不关机的 Bot 体系，把日常拆单、执行与交叉复核交给机器。',
    '2026 年 10 月，把哥飞的公开文章蒸馏成出海 Agent 发到 GitHub 和 X，AI 还能替他写推文、回评论。做到后来发现它写的东西自己判断不了，涨了关注，没赚到钱——注意力得先守住，再花出去。',
    '2026 年 10 月，试着把日常选择交给概率决策模型 Jev：口号选哪句、动画改不改。碰到改动画它给了 0.54，几乎在抛硬币。小事可以交给概率，拿不准和改变方向的事，决定权在人。',
    '2026 年 3 月，在海拉鲁编程客远程实习写文稿，本想帮海哥减负，结果成了负担，就结束了。更早做过找资源平台、在抖音直播聊 AI、建过学习群——现在觉得不用站上讲台，把验证过的做法留成公开笔记本就够了。',
    '2025 年 8 月底，作为大创项目负责人尝试自己用 AI 写代码，正式开始了这条路；11 月上线第一个网站 xyzidea.com；2026 年 5 月搭起 Walker（iwalk.pro），一直记到现在。',
  ],
  work: [
    {
      id: 'cuspnow',
      name: '未然界域',
      years: '2026–',
      story: '未然界域科技工作室：带着好奇探 AI 边界，也做 Agent 开发，帮你用好 AI。',
      link: 'https://cuspnow.com',
    },
    {
      id: 'goodloop',
      name: 'Goodloop',
      years: '2026–',
      story: '免登录的 AI 实战手册：人看验收、AI 直接照着干，记录只存本地；工具天天换，你的方法不再跟着清零。',
      link: 'https://goodloop.si',
    },
    {
      id: 'daily-words',
      name: '今日新词',
      years: '2026–',
      story: '每天凌晨自动扫一遍海外搜索趋势，筛出普通人也能动手做的新需求。',
      link: 'https://usd.goodloop.si',
    },
    {
      id: 'xyzidea',
      name: 'xyzidea.com',
      years: '2025',
      story: '大二上线的第一个网站：碰到问题不知道找什么工具，说句大白话帮你指路。',
      link: 'https://www.xyzidea.com',
    },
  ],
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
      link: 'https://github.com/AdgaiWalker/Doravoice',
      story: '按住一个键直接边说边上屏，原声波形一并留在本地随时重听重算，把桌面语音输入和随身录音全握在自己手里。',
    },
    {
      id: 'dsh-id',
      name: 'dsh-id',
      years: '2026',
      link: 'https://github.com/AdgaiWalker/dsh-id',
      story: '让 AI 替你登录网站办事，密码全程隔离、不进对话。',
    },
    {
      id: 'dsh-mail',
      name: 'dsh-mail',
      years: '2026',
      isPrivate: true,
      story: '让 AI 替你读信写草稿，发信先过你手、邮件离线留本机，不用把整个邮箱钥匙交出去（私有开发中）。',
    },
    {
      id: 'ownline',
      name: 'OwnLine',
      years: '2026',
      link: 'https://github.com/AdgaiWalker/VPN-OwnLine',
      story: '把自己的服务器一键配成默认不留访问日志的独享线，跑超流量自动停。不懂代码也能搭，省得被合租 IP 牵连。',
    },
    {
      id: 'jevify',
      name: 'Jevify',
      years: '2026',
      link: 'https://github.com/AdgaiWalker/jevify',
      story: '在大模型前加一道门卫，先把闲聊和刷量拦在计费之外。',
    },
    {
      id: 'minimal-ux',
      name: 'Minimal UX',
      years: '2026',
      link: 'https://github.com/AdgaiWalker/minimal-ux-motion-guard',
      story: '按 3 秒盲看标准让 AI 写出干净界面，花钱删数据先问你，专治 AI 前端满屏塑料卡片和废话。',
    },
    {
      id: 'gefei-agent',
      name: '哥飞 Agent',
      years: '2026',
      link: 'https://github.com/AdgaiWalker/gefei-agent',
      story: '拿海外建站实战案例盘一盘：手头这个词值不值得做。',
    },
    {
      id: 'poteto-lens',
      name: 'poteto-lens',
      years: '2026',
      link: 'https://github.com/AdgaiWalker/poteto-lens',
      story: '把资深工程师的实战判断提炼成 AI 评审规则，写代码前帮你把关，每条都有出处可查。',
    },
    {
      id: 'ferry',
      name: 'Ferry（渡轮）',
      years: '2026–',
      slug: 'ferry-theory',
      link: 'https://github.com/AdgaiWalker/Ferry',
      story: '关于人机协作的底层思考与方法探索（Skill 管流程 · Agent 做执行 · 人做判断 · Git 留证据，长期探索验证中）。',
    },
  ],
  thanks: '一路走来感谢家人、秋芝、海哥（海拉鲁编程客），还有一起折腾的朋友们。',
  online: [
    { platform: 'X', href: 'https://x.com/praxiswalker', handle: '@praxiswalker' },
    { platform: 'GitHub', href: 'https://github.com/AdgaiWalker', handle: 'AdgaiWalker' },
    { platform: 'Bilibili', href: 'https://space.bilibili.com/1029612512', handle: 'space.bilibili.com/1029612512' },
    {
      platform: '抖音',
      href: 'https://www.douyin.com/user/MS4wLjABAAAAtFiVHUkHYOtLfF8ZN6Qdt8j-c4KFVjLN9IpeGuFIestUokW7AGwwTLrHX-PJf6oI',
      handle: '哆啦 · 84614099736',
    },
    {
      platform: '小红书',
      href: 'https://www.xiaohongshu.com/user/profile/689dd905000000001802921e',
      handle: '叫我哆啦 · 18938448161',
    },
    { platform: '微信', copyValue: 'wrjy2049', handle: 'wrjy2049' },
    { platform: '邮件', href: 'mailto:praxiswalker@outlook.com', handle: 'praxiswalker@outlook.com' },
  ],
};
