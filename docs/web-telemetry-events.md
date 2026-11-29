---
status: active
type: contract
title: 公开站（apps/web）交互统计事件字典与人机边界账本（SSOT）
version: v3.1
last_verified: 2026-11-28
ssot: true
applies_to: [web]
---

# 公开站（apps/web）交互统计事件字典与人机边界账本

> 本文件是 `apps/web` 所有前端交互与兜底事件统计的**唯一真相源（SSOT）**，与 [web-telemetry.ts](../apps/web/src/lib/web-telemetry.ts) 严格一一对应。
> 运行时事件先写入客户端内存环形缓冲（最近 100 条），供 `ErrorBoundary` / 降级兜底一键复制诊断现场；助手交互继续沿用既有 `POST /assistant/events`（零新增 SQLite 迁移与公网白名单变更）。
> 2026-11-27 纸页重构：3D 展馆、小影、⌘K Omni-Bar 与平铺首页筛选整体下线，对应 8 个事件一并删除。

## 人机边界交互账本

| 场景模块 | 用户必做动作 | 系统自动消化项 | 事件标识 |
| --- | --- | --- | --- |
| 首页（一张纸） | 从上往下读：自述 → 作品 → 文章 → 在线 | 作品与在线来自 `apps/web/src/data/profile.ts`；文章按年自动归档、默认 8 篇可展开 | `web.page_view` |
| 全站 `⌘K` 秒搜与转问 | 按 `⌘K` / `/` 或点搜索图标输入关键词；无结果时回车追问 | 优先加载 `/pagefind/pagefind.js`，缺失时无声回退本地索引；AI 异常时回落匹配文章与规则版入口 | `web.omnibar_opened` / `web.omnibar_escalated_to_ai` |
| 文末回邮卡与免绑定问答 | 文章读完写下问题点「寄出」、可随时中断 | 在原地直接展开问答，按 `aiUsePolicy` 直通默认站内助手或无声回落本地规则 | `web.postcard_sent` / `web.article_ask_opened` |
| 文末局部脉络预览 | 点开文末 `本文脉络` 折叠栏 | 双向关联少于 2 篇时静默隐藏；未点开前不加载图谱引擎与 Worker | `web.article_graph_opened` |
| 文章目录与搜空上报（`/posts`） | 点章节页签或输入检索关键词 | 章节与关键词过滤放 URL；词长 ≥ 2 且 0 命中停顿 600ms 时静默去重上报 `POST /search-events` | `web.page_view` / `POST /search-events` |
| 文章阅读与演进历史 | 读正文；按需点开目录或历史版本「查看正文改动」 | 吸顶细条与目录、来源路径原路退回、双向原句反链与待写词条、下架归档预渲染与零依赖行级差异对照 | `web.page_view` |
| 问（`/tools`） | 写卡点、发送、可随时停止 | 会话草稿持久化、输入法组合防误发、中途打断回填原话；AI 超时/离线/超额时无声接管为本地规则拆解与站内相关文章 | `web.ai_graceful_degraded` |
| 全站兜底 | 无 | 路由级错误界面、动态分包 404 单次自愈、版本漂移轻提示 | `web.runtime_error_caught` |

## 事件清单（8 个）

| 事件名 | 触发时机 | 属性字段 | 用途（回答什么问题） |
|---|---|---|---|
| `web.page_view` | 进入或切换公开站路由 | `path: string`, `viewport: desktop \| mobile` | 五个面（首页 / 文章 / 问 / 脉络 / 关于）的真实访问分布 |
| `web.omnibar_opened` | 打开全站 `⌘K` 搜索浮层 | `trigger: button \| hotkey` | 全站直达检索框的实际使用方式 |
| `web.omnibar_escalated_to_ai` | 在搜索框按回车或点击问小影升级对话 | `hasHits: boolean`, `queryLength: number` | 搜索未满足时转入 AI 追问的真实比率 |
| `web.postcard_sent` | 回邮卡点「寄出」 | `queryLength: number` | 文末「问一步」入口是否真被使用 |
| `web.article_ask_opened` | 文末回邮卡寄出、原地打开这篇的问答 | `slug: string` | 按需显现的文章问答是否有人用、哪些文章引发追问 |
| `web.article_graph_opened` | 展开文末按需 `本文脉络` 小窗 | `slug: string` | 局部图谱按需展开使用率 |
| `web.ai_graceful_degraded` | 卡点或全站问答失败/超时后无声降级 | `surface: tools \| omnibar`, `code: string` | AI 失败是否平滑落到站内相关文章 |
| `web.runtime_error_caught` | 捕获运行时异常或动态分包加载失败 | `kind: boundary \| error \| rejection \| preload`, `message: string` | 兜底三件套日志核心，定位白屏与发版间隙 chunk 404 |

## 变更纪律

- 新增或删除任一事件，必须同步更新本表与 [web-telemetry.ts](../apps/web/src/lib/web-telemetry.ts) 白名单；
- 禁止在统计属性中记录访客隐私、完整输入长文或敏感凭据（回邮卡只记长度，不记原话）。
