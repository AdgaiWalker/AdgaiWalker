/** 站主资料（SSOT）：首页自述 / 作品 / 工具 / 在线 与 /me 共用；以后补内容或换域名只改这里。 */

export type WorkEntry = {
  name: string;
  years?: string;
  story: string;
  slug?: string;
  link?: string;
  cta?: string;
  devOnly?: boolean;
};
export type TalkEntry = { title: string; href: string; date: string };
export type OnlineEntry = { platform: string; href?: string; copyValue?: string; handle: string };
export type HeroImage = { src: string; alt: string; width: number; height: number };

export const STARTER_POSTS = [
  { slug: 'fear-as-fuel', title: '我的畏惧，也是动力', note: '为什么我总停不下来折腾新东西' },
  { slug: '419a2f', title: '把害怕开始变成可执行动作', note: '生活费两千、专业走不通时，怎么给自己找条新路' },
  { slug: 'ideas-beyond-time', title: '点子是不分时空的资产', note: '普通人怎么靠留心日常小麻烦攒下自己的作品' },
] as const;

/**
 * 三站矩阵地址：
 * - iwalk.pro（本站）：个人 Wiki 站（认知、判断、复盘与人生记录）
 * - DIY_BOT_WIKI_URL：对外的 DIY Bot 工作（教程）站（后续从 bot.goodloop.si 切至 goodloop.si）
 * - STUDIO_SITE_URL：未然界域工作室站（后续从 goodloop.si 切至 cuspnow.com）
 */
export const STUDIO_SITE_URL = 'https://goodloop.si';
export const DIY_BOT_WIKI_URL = 'https://bot.goodloop.si';
export const WORDS_SITE_URL = 'https://usd.goodloop.si';

export const PROFILE = {
  greeting: '你好，我是 Dora。',
  intro: [
    '05 年生，黑河学院 24 级艺术生，AI 实践主义者。人最贵的是注意力——Walker 是我给自己的状态：带着目标在路上，边走边把试通的做法留下来；我致力于探索如何帮人看见、用好 AI，省掉多余步骤，多做有趣的事。',
    '吃美食、指挥 AI 干活、出海赚钱、预测未来。这是我的公开笔记本：学说人话，记下人生余下 29 年。',
  ] as readonly string[],
  hero: null as HeroImage | null,
  /** /me 开头：状态与方法论 */
  aboutLead: [
    'Walker 是一种状态：带着自己的目标，准备出发、正在出发、歇会再出发。空乘专业给了我时间，马哲给了我方法，AI 给了我路。',
  ] as readonly string[],
  /** /me 里核心理念指向的公开文章 */
  aboutLink: { slug: 'bot-physical-body', title: 'Bot 的精华在物理环境，不在管理方式' },
  /** 「我做过的事」：公开验证过的经历演进 */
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
      story: '我一个人的小小实验室：专门把那些重复、磨人的电脑杂活，拆成让 AI 自动跑完的小机关。',
      link: STUDIO_SITE_URL,
      cta: '逛逛实验室 →',
    },
    {
      name: 'DIY Bot 工作手册',
      years: '2026–',
      // 待 4173 教程站正式切入 bot.goodloop.si 后启用 link: DIY_BOT_WIKI_URL
      story: '睡觉时怎么让 AI 继续替你干活？记录我是怎么花小钱养了一台 24 小时不关机的私人助手的。（即将上线）',
    },
    {
      name: '今日新词',
      years: '2026–',
      story: '老外最近都在搜什么怪需求？我让程序每天凌晨替我扫一遍外网，筛出普通人也能顺手做成小生意的苗头。',
      link: WORDS_SITE_URL,
      cta: '看看今天刷出了什么 →',
    },
    {
      name: 'xyzidea.com',
      years: '2025',
      story: '我大二从零做出的第一个网站：遇到事不知道该找哪个软件或网站解决时，说句大白话，它直接给你指路。',
      link: 'https://www.xyzidea.com',
      cta: '去搜个问题试试 →',
    },
  ] as readonly WorkEntry[],
  projects: [
    {
      name: 'DoraZoom',
      years: '2026',
      slug: 'dorazoom',
      link: 'https://dorazoom.iwalk.pro/',
      cta: '看一眼效果 →',
      story: '共享电脑屏幕时，对方总眯着眼说字太小看不清？按一下快捷键，指哪放大哪，还能直接在屏幕上画圈提字。',
    },
    {
      name: '密码保护盒（dsh-id）',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/dsh-id',
      story: '想让 AI 替我登录网站跑腿，又怕密码喂给大模型泄露，就造了这个只干活、不露密码的隔离盒。',
    },
    {
      name: '验证码收件箱（dsh-mail）',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/dsh-mail',
      story: '烦透了注册时切回邮箱翻找验证码，干脆让 AI 自己收信、自己填完。',
    },
    {
      name: '长青专线（OwnLine）',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/VPN-OwnLine',
      story: '受够了公共网络忽快忽慢和天价流量账单，两分钟搭一条只归自己用的稳线。',
    },
    {
      name: '防乱花钱门卫（Jevify）',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/jevify',
      story: '以前路人随手发句「你好」都要扣我一笔大模型接口费，加道门卫先把废话和刷量挡在门外。',
    },
    {
      name: '三秒看懂检查尺（Minimal UX）',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/minimal-ux-motion-guard',
      story: '防止自己做出别人看不懂的网页——逼着每个页面删掉废话，做不到 3 秒看懂就返工。',
    },
    {
      name: '出海选词参谋（哥飞 Agent）',
      years: '2026',
      devOnly: true,
      link: 'https://github.com/AdgaiWalker/gefei-agent',
      story: '想做海外小网站拿不准方向时，随时拿实战案例帮你盘一盘这个词值不值得做。',
    },
  ] as readonly WorkEntry[],
  talks: [] as readonly TalkEntry[],
  thanks:
    '一路走来要感谢很多人——引我入门的秋芝，带我成长的海哥（海拉鲁编程客），还有陪我一起折腾的朋友们。',
  online: [
    { platform: 'X', href: 'https://x.com/praxiswalker', handle: '@praxiswalker' },
    { platform: 'GitHub', href: 'https://github.com/AdgaiWalker', handle: 'AdgaiWalker' },
    { platform: 'Bilibili', href: 'https://space.bilibili.com/1029612512', handle: 'space.bilibili.com/1029612512' },
    { platform: '小红书', href: 'https://www.xiaohongshu.com/user/profile/689dd905000000001802921e', handle: '哆啦' },
    { platform: '微信', copyValue: 'wrjy2049', handle: 'wrjy2049' },
    { platform: '邮件', href: 'mailto:praxiswalker@outlook.com', handle: 'praxiswalker@outlook.com' },
  ] as readonly OnlineEntry[],
};

/** 外链显示为干净的域名/仓库路径：去协议、www.、mailto:、末尾斜杠。 */
export function displayHandle(url: string): string {
  return url.replace(/^mailto:/, '').replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '');
}
