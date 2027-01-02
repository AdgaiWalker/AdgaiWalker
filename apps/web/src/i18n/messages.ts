/**
 * 公开站中/英 UI 文案字典（类型安全 SSOT）。
 * 规则：无 Emoji、保持暖纸克制口吻、新增语言在此补一套同构键即可。
 */
import { articleHistoryLabel } from '@walker/shared/content';
import type { SiteLocale } from '@walker/shared/i18n';

export interface WebMessages {
  nav: {
    home: string;
    about: string;
    work: string;
    posts: string;
    graph: string;
    online: string;
    ask: string;
    askCta: string;
    skipToMain: string;
    siteNavLabel: string;
    footerNavLabel: string;
    searchLabel: string;
    themeLabels: {
      auto: string;
      light: string;
      dark: string;
    };
    switchLocaleAria: (targetNativeLabel: string) => string;
    signIn: string;
    accountSettings: string;
    signOut: string;
    accountMenuLabel: string;
  };
  home: {
    moreAboutMe: string;
    myStudio: string;
    workHeading: string;
    moreWorks: (count: number) => string;
    postsHeading: string;
    allPosts: string;
    starterLabel: string;
    showOlder: (count: number) => string;
    homeLabel: string;
  };
  me: {
    title: string;
    practicePrefix: string;
    gearLink: string;
    practiceMid: string;
    ideaLink: string;
    practiceSuffix: string;
    whatIDoHeading: string;
    whatIDoPrefix: string;
    whatIDoCoreLead: string;
    whatIDoPausedLead: string;
    physicalBotLink: string;
    whatIDoSuffix: string;
    andJoin: string;
    listJoin: string;
    projectsPrefix: string;
    projectsSuffix: string;
    projectsTail: string;
    whatIDidHeading: string;
  };
  posts: {
    title: string;
    searchAria: string;
    searchPlaceholder: string;
    chaptersNavLabel: string;
    allTab: string;
    graphTab: string;
    emptySearch: string;
    emptyChapter: string;
    allArticles: string;
    seriesTitle: (series: string, count: number) => string;
    seriesNotFound: string;
    yearSectionAria: (year: number) => string;
    revisedBadge: string;
    revisedTooltip: (published: string, revised: string) => string;
  };
  post: {
    notFoundTitle: string;
    notFoundDescPrefix: string;
    backToPosts: string;
    railAria: string;
    tocAria: string;
    tocTitle: string;
    postGraphLink: string;
    publishedLabel: string;
    readingLabel: string;
    readingMinutes: (minutes: number) => string;
    revisedLabel: string;
    firstEdition: string;
    historyLabel: (count: number) => string;
    projectResources: string;
    fallbackAria: string;
    fallbackNotice: string;
    fallbackReadOriginal: string;
    likeLabel: string;
    copyLink: string;
    copied: string;
    rawMarkdown: string;
    riverConfluenceLabel: (path: string) => string;
    licenseAria: string;
    licensePrefix: string;
    licenseSuffix: string;
    licenseGrant: string;
    seriesNavAria: string;
    prevPost: string;
    nextPost: string;
    opening: string;
    localGraphSummary: string;
    expanding: string;
    backlinksTitle: string;
    relatedTitle: string;
    lightboxAria: string;
    lightboxClose: string;
    lightboxZoom: string;
    lightboxPrev: string;
    lightboxNext: string;
    statusLabels: Record<string, string>;
  };
  feedback: {
    received: string;
    prompt: string;
    useful: string;
    needsMore: string;
    outdated: string;
    notePlaceholder: string;
    submit: string;
  };
  graph: {
    title: string;
    focusSummary: (title: string) => { prefix: string; suffix: string };
    showAll: string;
    stats: (posts: number, links: number, isolated: number) => string;
    textVersion: (count: number) => string;
    unresolved: (slug: string) => string;
    listJoin: string;
    settingsOpen: string;
    settingsClosed: string;
    exitIsolate: string;
    panel: {
      title: string;
      restore: string;
      localSection: string;
      counts: (nodes: number, edges: number) => string;
      queryError: (err: string) => string;
      filters: {
        section: string;
        search: string;
        tags: string;
        tagsTooltip: string;
        attachments: string;
        attachmentsTooltip: string;
        existingFilesOnly: string;
        existingFilesOnlyTooltip: string;
        orphans: string;
        orphansTooltip: string;
      };
      local: {
        depth: string;
        depthTooltip: string;
        interlinks: string;
        interlinksTooltip: string;
        forelinks: string;
        forelinksTooltip: string;
        backlinks: string;
        backlinksTooltip: string;
      };
    };
  };
  ask: {
    title: string;
    restart: string;
    startersAria: string;
    examples: readonly string[];
    composerLabel: string;
    composerEmptyHint: string;
    composerLoadingPlaceholder: string;
    composerFollowUpPlaceholder: string;
    composerInitialPlaceholder: string;
    stop: string;
    send: string;
    postcardAria: string;
    postcardLabel: string;
    postcardPlaceholder: string;
    postcardEmptyHint: string;
    postcardSend: string;
  };
  omnibar: {
    dialogAria: string;
    searchBack: string;
    searchFromLabel: string;
    clear: string;
    close: string;
    preparing: string;
    relatedReadingAria: string;
    readFirst: string;
    goToAsk: string;
    inputPlaceholder: string;
    inputAria: string;
    resultsAria: string;
    noMatch: string;
    askPrefix: string;
  };
  online: {
    heading: string;
    copied: (handle: string) => string;
  };
  notFound: {
    title: string;
    desc: string;
    goHome: string;
    browseCta: string;
    askCta: string;
  };
  meta: {
    notFoundTitle: string;
    notFoundDesc: string;
    historyTitle: (title: string) => string;
    historyDesc: (title: string, count: number) => string;
    versionDesc: (title: string, version: number) => string;
  };
}

const ZH_MESSAGES: WebMessages = {
  nav: {
    home: '首页',
    about: '关于',
    work: '作品',
    posts: '文章',
    graph: '脉络',
    online: '在线',
    ask: '问',
    askCta: '问一步',
    skipToMain: '跳到正文',
    siteNavLabel: '站点',
    footerNavLabel: '页脚',
    searchLabel: '搜索（⌘K）',
    themeLabels: {
      auto: '配色：跟随系统',
      light: '配色：浅色',
      dark: '配色：深色',
    },
    switchLocaleAria: (target) => `切换到 ${target}`,
    signIn: '登录',
    accountSettings: '账号设置',
    signOut: '退出',
    accountMenuLabel: '账号菜单',
  },
  home: {
    moreAboutMe: '更多关于我',
    myStudio: '我的工作室',
    workHeading: '作品',
    moreWorks: (count) => `更多作品（${count}）`,
    postsHeading: '文章',
    allPosts: '全部',
    starterLabel: '先读',
    showOlder: (count) => `展开其余 ${count} 篇`,
    homeLabel: '首页',
  },
  me: {
    title: '关于我',
    practicePrefix: '我是个 AI 实践主义者，拿 AI 解决真实问题。日常在用的硬件和渠道记在',
    gearLink: '生产力装备',
    practiceMid: '里，也欢迎扫码进',
    ideaLink: 'DIYBOT 探索',
    practiceSuffix: '群一起交流。',
    whatIDoHeading: '我做的事',
    whatIDoPrefix: '我致力于探索并搭建普通人用得上的 AI 基建、工具与实践，帮人花更少的注意力，去做自己真正感兴趣、也面向未来的事。现在主要在做四块：帮人用好手头的算力、训自己的私有模型、存好自己的私人数据、看清什么东西真值得学。平时也打理',
    whatIDoCoreLead: '，做出来能直接用的有 ',
    whatIDoPausedLead: '；之前搭过一台不关机的',
    physicalBotLink: '物理 Bot',
    whatIDoSuffix: '，目前先暂停，等 token 便宜得像水电一样再开。',
    andJoin: ' 和 ',
    listJoin: '、',
    projectsPrefix: '除此之外，也维护着几个顺手造的实验站和开源小工具——',
    projectsSuffix: '，完整列表在 ',
    projectsTail: ' 上。',
    whatIDidHeading: '我做过的事',
  },
  posts: {
    title: '文章',
    searchAria: '检索 Wiki 条目',
    searchPlaceholder: '搜索…',
    chaptersNavLabel: '章节',
    allTab: '全部',
    graphTab: '脉络',
    emptySearch: '没有匹配的条目。',
    emptyChapter: '这一章还没有文章。',
    allArticles: '全部文章',
    seriesTitle: (series, count) => `${series} · ${count} 篇`,
    seriesNotFound: '没有找到这个系列。',
    yearSectionAria: (year) => `${year} 年`,
    revisedBadge: '修订',
    revisedTooltip: (published, revised) => `首发 ${published} · 修订 ${revised}`,
  },
  post: {
    notFoundTitle: '没有这篇',
    notFoundDescPrefix: '链接可能已改名。',
    backToPosts: '回到文章目录',
    railAria: '目录与脉络',
    tocAria: '目录',
    tocTitle: '目录',
    postGraphLink: '本文脉络 →',
    publishedLabel: '发布',
    readingLabel: '阅读',
    readingMinutes: (minutes) => `约 ${minutes} 分钟`,
    revisedLabel: '修订',
    firstEdition: '首版',
    historyLabel: (count) => articleHistoryLabel(count) ?? '',
    projectResources: '项目入口',
    fallbackAria: '语言提示',
    fallbackNotice: '这篇文章暂时还没有英文译文，当前展示中文原文。',
    fallbackReadOriginal: '查看中文原页',
    likeLabel: '赞',
    copyLink: '复制链接',
    copied: '已复制',
    rawMarkdown: '纯文本 .md',
    riverConfluenceLabel: (path) => `已汇入 Goodloop · ${path}`,
    licenseAria: '版权与授权声明',
    licensePrefix: '本作品采用 ',
    licenseSuffix: ' 许可协议。',
    licenseGrant:
      '附加商业授权：我倡导知识的公开流动，本人在此向所有人免费开放本作品的商业使用授权，只需保留署名与原文出处；如被用于欺诈、冒充原作者或恶意侵权，本人保留终止该商业授权的权利。',
    seriesNavAria: '系列上下篇',
    prevPost: '上一篇',
    nextPost: '下一篇',
    opening: '正在打开…',
    localGraphSummary: '本文脉络',
    expanding: '正在展开…',
    backlinksTitle: '被谁引用',
    relatedTitle: '延伸阅读',
    lightboxAria: '查看原图',
    lightboxClose: '关闭',
    lightboxZoom: '缩放',
    lightboxPrev: '上一张',
    lightboxNext: '下一张',
    statusLabels: {
      exploring: '探索中',
      'in-progress': '进行中',
      done: '已完成',
      incubating: '孵化中',
      shelved: '已搁置',
    },
  },
  feedback: {
    received: '已收到反馈，谢谢。',
    prompt: '这篇对你有用吗？',
    useful: '有用',
    needsMore: '需补充',
    outdated: '已过时',
    notePlaceholder: '可选说明',
    submit: '提交',
  },
  graph: {
    title: '脉络',
    focusSummary: () => ({ prefix: '《', suffix: '》和它连着的文章 · ' }),
    showAll: '看全部',
    stats: (posts, links, isolated) => `${posts} 篇文章 · ${links} 条正文互引 · ${isolated} 篇还没连上`,
    textVersion: (count) => `文字版（${count} 篇）`,
    unresolved: (slug) => `${slug}（未成篇）`,
    listJoin: '、',
    settingsOpen: '收起设置',
    settingsClosed: '设置',
    exitIsolate: '退出局部视图',
    panel: {
      title: '关系图谱',
      restore: '恢复默认设置',
      localSection: '局部关系图',
      counts: (nodes, edges) => `${nodes} 个节点 · ${edges} 条边`,
      queryError: (err) => `查询语法错误：${err}（已按不过滤显示）`,
      filters: {
        section: '筛选',
        search: '搜索文件…',
        tags: '标签',
        tagsTooltip: '在图谱中显示标签以及与之相关的链接',
        attachments: '附件',
        attachmentsTooltip: '在图谱中显示附件以及与之相关的链接',
        existingFilesOnly: '仅显示已创建的笔记',
        existingFilesOnlyTooltip: '开启后，图谱中不显示未被创建的笔记以及与之相关的链接。',
        orphans: '孤立文件',
        orphansTooltip: '开启后，在图谱中显示未链接到任何其他文件的笔记',
      },
      local: {
        depth: '深度',
        depthTooltip: '显示从当前节点出发经 n 段链接可到达的节点，n 为设置值。',
        interlinks: '其他节点间的链接',
        interlinksTooltip: '显示其他节点之间的链接',
        forelinks: '正向链接',
        forelinksTooltip: '显示图中每个节点的正向链接。',
        backlinks: '反向链接',
        backlinksTooltip: '显示图中每个节点的反向链接。',
      },
    },
  },
  ask: {
    title: '你卡在哪？',
    restart: '重新开始',
    startersAria: '常见卡点示例',
    examples: [
      '想学 AI，从哪开始？',
      '预算 3000 配生产力装备，怎么选？',
      '怎么用 AI 低成本跑通日常流程？',
      'Dora 最近在做什么工具和项目？',
    ],
    composerLabel: '描述你的卡点',
    composerEmptyHint: '请先写下你的问题',
    composerLoadingPlaceholder: '正在拆解下一步…',
    composerFollowUpPlaceholder: '接着追问，或换个卡点…',
    composerInitialPlaceholder: '把具体场景或卡住的那一步写下来…',
    stop: '停止',
    send: '发送',
    postcardAria: '提问回邮卡',
    postcardLabel: '写下你卡在哪',
    postcardPlaceholder: '写下你卡在哪…',
    postcardEmptyHint: '请先写下你的问题',
    postcardSend: '寄出',
  },
  omnibar: {
    dialogAria: '搜索与问答',
    searchBack: '搜索',
    searchFromLabel: '搜索',
    clear: '清空',
    close: '关闭',
    preparing: '正在准备…',
    relatedReadingAria: '站内相关阅读',
    readFirst: '先读这几篇',
    goToAsk: '去问页拆解 →',
    inputPlaceholder: '搜索…',
    inputAria: '站内搜索',
    resultsAria: '站内匹配结果',
    noMatch: '没有匹配结果',
    askPrefix: '问站内助手：',
  },
  online: {
    heading: '在线',
    copied: (handle) => `已复制 ${handle}`,
  },
  notFound: {
    title: '这页不在这儿',
    desc: '链接可能已改名，或来自旧站路径。',
    goHome: '回首页',
    browseCta: '看文章',
    askCta: '问一步',
  },
  meta: {
    notFoundTitle: '没有这页',
    notFoundDesc: '链接可能已改名，或来自旧站路径。',
    historyTitle: (title) => `版本历史 · ${title}`,
    historyDesc: (title, count) => `${title} 的公开版本演进史，共 ${count} 个版本`,
    versionDesc: (title, version) => `${title} 的历史版本 v${version}`,
  },
};

const EN_MESSAGES: WebMessages = {
  nav: {
    home: 'Home',
    about: 'About',
    work: 'Work',
    posts: 'Essays',
    graph: 'Graph',
    online: 'Online',
    ask: 'Ask',
    askCta: 'Ask a step',
    skipToMain: 'Skip to content',
    siteNavLabel: 'Site',
    footerNavLabel: 'Footer',
    searchLabel: 'Search (⌘K)',
    themeLabels: {
      auto: 'Theme: System',
      light: 'Theme: Light',
      dark: 'Theme: Dark',
    },
    switchLocaleAria: (target) => `Switch language to ${target}`,
    signIn: 'Sign in',
    accountSettings: 'Account settings',
    signOut: 'Sign out',
    accountMenuLabel: 'Account menu',
  },
  home: {
    moreAboutMe: 'More about me',
    myStudio: 'My studio',
    workHeading: 'Work',
    moreWorks: (count) => `More works (${count})`,
    postsHeading: 'Essays',
    allPosts: 'All',
    starterLabel: 'Start',
    showOlder: (count) => `Show ${count} more`,
    homeLabel: 'Home',
  },
  me: {
    title: 'About Dora',
    practicePrefix: "I'm an AI practitioner who uses AI to solve real problems. The hardware and channels I use daily live in ",
    gearLink: 'Productivity Gear',
    practiceMid: ', and you are welcome to join the ',
    ideaLink: 'DIYBOT Explore',
    practiceSuffix: ' group.',
    whatIDoHeading: 'What I do',
    whatIDoPrefix: "I explore and build accessible AI infrastructure, tools, and workflows to help people spend less attention on busywork and more on what genuinely interests them and points to the future. Right now I'm focused on four things: helping people put their own compute to good use, train their own private models, keep their own personal data organized, and figure out what's actually worth learning. Day to day I also run ",
    whatIDoCoreLead: ', and the tools you can already use are ',
    whatIDoPausedLead: '; the always-on ',
    physicalBotLink: 'physical bot',
    whatIDoSuffix: ' I built earlier is paused for now until tokens get as cheap as water and electricity.',
    andJoin: ', and ',
    listJoin: ', ',
    projectsPrefix: 'I also maintain a few side experiments and small open-source tools — ',
    projectsSuffix: '; the full list lives on ',
    projectsTail: '.',
    whatIDidHeading: "What I've done",
  },
  posts: {
    title: 'Essays',
    searchAria: 'Search essays',
    searchPlaceholder: 'Search…',
    chaptersNavLabel: 'Chapters',
    allTab: 'All',
    graphTab: 'Graph',
    emptySearch: 'No matching entries.',
    emptyChapter: 'No essays in this chapter yet.',
    allArticles: 'All essays',
    seriesTitle: (series, count) => `${series} · ${count} ${count === 1 ? 'essay' : 'essays'}`,
    seriesNotFound: 'Series not found.',
    yearSectionAria: (year) => `Year ${year}`,
    revisedBadge: 'Revised',
    revisedTooltip: (published, revised) => `Published ${published} · Revised ${revised}`,
  },
  post: {
    notFoundTitle: 'Essay not found',
    notFoundDescPrefix: 'This link may have been renamed. ',
    backToPosts: 'Back to all essays',
    railAria: 'Contents and graph',
    tocAria: 'Table of contents',
    tocTitle: 'Contents',
    postGraphLink: 'Local graph →',
    publishedLabel: 'Published',
    readingLabel: 'Read',
    readingMinutes: (minutes) => `${minutes} min`,
    revisedLabel: 'Revised',
    firstEdition: '1st ed.',
    historyLabel: (count) => (count > 1 ? `Revised ${count - 1} ${count - 1 === 1 ? 'time' : 'times'}` : ''),
    projectResources: 'Links & resources',
    fallbackAria: 'Translation notice',
    fallbackNotice: 'This essay has not been translated into English yet — showing the original Chinese below.',
    fallbackReadOriginal: 'View Chinese URL',
    likeLabel: 'Like',
    copyLink: 'Copy link',
    copied: 'Copied',
    rawMarkdown: 'Raw .md',
    riverConfluenceLabel: (path) => `Collected in Goodloop · ${path}`,
    licenseAria: 'License and commercial grant',
    licensePrefix: 'Licensed under ',
    licenseSuffix: '. ',
    licenseGrant:
      'Additional commercial grant: I advocate for open knowledge and grant everyone free commercial use of this work, provided attribution and the original source link are kept. I reserve the right to revoke this commercial grant in cases of fraud, impersonation, or malicious infringement.',
    seriesNavAria: 'Series navigation',
    prevPost: 'Previous',
    nextPost: 'Next',
    opening: 'Opening…',
    localGraphSummary: 'Local graph',
    expanding: 'Expanding…',
    backlinksTitle: 'Cited by',
    relatedTitle: 'Further reading',
    lightboxAria: 'Image preview',
    lightboxClose: 'Close',
    lightboxZoom: 'Zoom',
    lightboxPrev: 'Previous image',
    lightboxNext: 'Next image',
    statusLabels: {
      exploring: 'Exploring',
      'in-progress': 'In progress',
      done: 'Done',
      incubating: 'Incubating',
      shelved: 'Shelved',
    },
  },
  feedback: {
    received: 'Feedback received, thank you.',
    prompt: 'Was this helpful?',
    useful: 'Helpful',
    needsMore: 'Needs detail',
    outdated: 'Outdated',
    notePlaceholder: 'Optional note',
    submit: 'Submit',
  },
  graph: {
    title: 'Graph',
    focusSummary: () => ({ prefix: '“', suffix: '” and connected essays · ' }),
    showAll: 'Show all',
    stats: (posts, links, isolated) => `${posts} essays · ${links} in-body links · ${isolated} unconnected`,
    textVersion: (count) => `Text index (${count})`,
    unresolved: (slug) => `${slug} (unwritten)`,
    listJoin: ', ',
    settingsOpen: 'Hide settings',
    settingsClosed: 'Settings',
    exitIsolate: 'Exit local view',
    panel: {
      title: 'Graph settings',
      restore: 'Reset defaults',
      localSection: 'Local graph',
      counts: (nodes, edges) => `${nodes} nodes · ${edges} edges`,
      queryError: (err) => `Query syntax error: ${err} (showing unfiltered)`,
      filters: {
        section: 'Filters',
        search: 'Filter notes…',
        tags: 'Tags',
        tagsTooltip: 'Show tags and their connections in the graph',
        attachments: 'Attachments',
        attachmentsTooltip: 'Show attachments and their connections in the graph',
        existingFilesOnly: 'Existing notes only',
        existingFilesOnlyTooltip: 'Hide links pointing to unwritten notes.',
        orphans: 'Orphans',
        orphansTooltip: 'Show notes without links to other files',
      },
      local: {
        depth: 'Depth',
        depthTooltip: 'Show nodes reachable within n hops from the center node.',
        interlinks: 'Neighbor links',
        interlinksTooltip: 'Show links between neighboring nodes',
        forelinks: 'Outgoing links',
        forelinksTooltip: 'Show outgoing links from each node.',
        backlinks: 'Incoming links',
        backlinksTooltip: 'Show incoming links to each node.',
      },
    },
  },
  ask: {
    title: 'Where are you stuck?',
    restart: 'Start over',
    startersAria: 'Example blockers',
    examples: [
      'I want to learn AI — where should I start?',
      'How should I build a productivity setup on a ~$400 budget?',
      'How do I set up a low-cost daily AI workflow?',
      'What tools and projects has Dora been building lately?',
    ],
    composerLabel: 'Describe where you are stuck',
    composerEmptyHint: 'Write down your question first',
    composerLoadingPlaceholder: 'Working out the next step…',
    composerFollowUpPlaceholder: 'Follow up, or try another blocker…',
    composerInitialPlaceholder: 'Describe the situation or the exact step blocking you…',
    stop: 'Stop',
    send: 'Send',
    postcardAria: 'Ask postcard',
    postcardLabel: 'Write where you are stuck',
    postcardPlaceholder: 'Write where you are stuck…',
    postcardEmptyHint: 'Write down your question first',
    postcardSend: 'Send',
  },
  omnibar: {
    dialogAria: 'Search and ask',
    searchBack: 'Search',
    searchFromLabel: 'Search',
    clear: 'Clear',
    close: 'Close',
    preparing: 'Preparing…',
    relatedReadingAria: 'Related essays',
    readFirst: 'Start with these',
    goToAsk: 'Break it down on Ask →',
    inputPlaceholder: 'Search…',
    inputAria: 'Site search',
    resultsAria: 'Search results',
    noMatch: 'No matching results',
    askPrefix: 'Ask Walker: ',
  },
  online: {
    heading: 'Online',
    copied: (handle) => `Copied ${handle}`,
  },
  notFound: {
    title: 'Page not here',
    desc: 'The link may have moved or comes from an older URL.',
    goHome: 'Back home',
    browseCta: 'Browse essays',
    askCta: 'Ask a step',
  },
  meta: {
    notFoundTitle: 'Not found',
    notFoundDesc: 'The link may have moved or comes from an older URL.',
    historyTitle: (title) => `History · ${title}`,
    historyDesc: (title, count) => `Public revision history of ${title} (${count} versions)`,
    versionDesc: (title, version) => `Archived version v${version} of ${title}`,
  },
};

export const WEB_MESSAGES: Readonly<Record<SiteLocale, WebMessages>> = {
  'zh-CN': ZH_MESSAGES,
  en: EN_MESSAGES,
};

export function getMessages(locale: SiteLocale): WebMessages {
  return WEB_MESSAGES[locale] ?? ZH_MESSAGES;
}
