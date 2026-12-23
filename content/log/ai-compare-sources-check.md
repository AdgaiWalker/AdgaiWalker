---
title: 让 AI 比较两份材料时，我怎么判断它有没有漏掉关键事实
date: 2026-12-23
updated: 2026-12-23
tags:
  - AI
  - Goodloop
  - 注意力
  - 信息核对
type: knowledge
hall: condition
form: article
domain: product
intent: teach
valueMode: both
published: true
visibility: public
summary: 把多份资料丢给 AI 做选型对比时，比明显胡说更隐蔽的，是把来源边界混在一起、漏掉风险提示、还不收窄缺口。用 Goodloop 首课的真实双窗口试跑记录，拆解一套把执行与独立复核分开的四步核对法。
related:
  - design-for-people
  - subtraction-dialogue
aiUsePolicy:
  level: AI-3
  readable: true
  citable: true
  actionable: true
  reason: 文中派单模板、核对清单与 2026-12-23 双窗口实跑记录均基于公开一手文档与真实隔离测试整理，可供人与 AI 按步骤复用，但具体选型结论仍须回原始出处并做本地副本确认。
---

平时在黑河学院上艺术课、课余折腾工具时，我最怕把注意力耗在来回翻几十页英文文档上。我是 05 年生的 24 级艺术生，没有科班工程底子，碰上拿不准的选型，习惯先把现成材料拆清楚，再拉着 AI 搭档解决手头的真问题。

拿 AI 比对多份材料时，很多人防的是它凭空编造功能。日常里真正让人返工的往往更隐蔽：大方向没选错，表格也工整，偏偏把来源边界、风险提醒和待查缺口揉成了一团。

拿我在 [Goodloop 手册](https://goodloop.si/start/handbook)首课里整理的一件真事来说。假设电脑里已有一批按文件夹和子目录排好的本地 Markdown 笔记，想在 Joplin 和 Obsidian 里挑一个接着写。硬条件有四条：直接用已有本地文件夹并保留子目录，改完直接写回原路径，不装额外插件，也不逐篇手动关联文件。

手头摆着三份一手材料：

- **资料 A**（[Joplin 官方导入说明](https://joplinapp.org/help/apps/import_export/#importing-from-markdown-files)，`Importing from Markdown files` 段）：桌面端可导入 Markdown 目录，层级在软件内转化为笔记本、子笔记本和笔记。
- **资料 B**（[External File Sync 插件说明](https://joplinapp.org/plugins/plugin/cx.mccormick.syncnotes/)，`0.1.5` 版 `Features` 与 `Usage` 段）：把单条 Joplin 笔记与本地磁盘文件关联并写回，做法是先选笔记、再选外部文件。
- **资料 C**（[Obsidian 官方存储说明](https://obsidian.md/help/data-storage)，开头两段与 `Vault settings`）：笔记本体就是本地文件夹及子目录里的 Markdown 文件，普通编辑器也能打开，软件会在根目录建配置文件夹。

随手丢进普通聊天框问“该选哪个”，AI 常把“导入内部库”当成“原位读写原目录”，或拿插件折中绕开硬门槛。那给足结构化模板、单跑一个窗口够不够稳？

2026 年 12 月 23 日，我按线上公开的[首课完整派单](https://goodloop.si/tasks/first-assignment.md)与[复核交接指令](https://goodloop.si/tasks/review-handoff.md)跑了一次完全隔离的双窗口实验，同时用 `curl` 直连核查了三个官方网页：窗口 1 用 `Flash` 在零历史上下文里跑执行派单；窗口 2 另开全新独立会话，用 `Pro` 在零共享记录下对照[四条验收清单](https://goodloop.si/tasks/review-checklist.md)逐条挑刺。

结果很有代表性。窗口 1 其实抓准了大方向，分清了 A 是导入内部结构、B 是单条关联插件、C 是原生本地目录，给出了“先试 Obsidian”的有条件建议，也留了资料 C 的待验证项。单看窗口 1，很容易觉得已经稳了。

但切到零上下文的窗口 2 复核，再对照 `curl` 直连结果，当场揪出三处细微滑漏：

1. **来源边界混写**：窗口 1 只调了 5 次网页检索，并未直接读取原页 HTML——直连核查发现 Joplin 两页能拿到静态正文，而 Obsidian 的 `data-storage` 页属于客户端渲染壳，纯静态 HTTP 请求根本拿不到正文。窗口 1 却写下“经在线检索核对，A、B、C 三个公开链接内容与你提供的摘记一致”，把摘记里没有的 `CLI`、`一次性`、`.md/.txt`、`.obsidian` 等检索碎片混进正文，其中“一次性导入”更是模型顺手引申，资料 A 原段并无此词。
2. **漏掉两条实用风险细节**：资料 B 插件页明文标着 `Caution: backups recommended` 与 `Use at your own risk` 磁盘写入警告；Obsidian 官方也提醒切勿在库内嵌套子库（`vaults within vaults`），以及 `.obsidian/workspace.json` 会产生 Git 跟踪噪音。窗口 1 只顾比对四条硬条件，把这两处关乎数据安全的警告全略过了。
3. **缺口没按“会不会改决定”分层**：窗口 1 把界面入口 `Manage vaults` 和核心前提并列成缺口。窗口 2 直接把优先级收窄了：排第一的是决定性前提（能否接受根目录多出 `.obsidian`），其次才是本地副本试存与唯一值得补查的 Joplin 本地存储原页，不改结果的界面细节无需发散去查。

这里也记一笔诚实边界：2026 年 12 月 23 日这轮测试只跑了双窗口隔离对比与网页直连核查，尚未拉起 Obsidian 桌面图形界面修改本机目录。因此“复制一份本地 Markdown 目录副本、在 Obsidian 里改一行保存并检查写回”，依然保留为正式切换前那 1 分钟的动手检查项，不在文里冒充已试存。

为了把注意力留给真正需要人拍板的地方，我现在拿多份材料做选择时，会按[[subtraction-dialogue|做减法]]把“整表”和“挑刺”拆开，固定走四步：

1. **对着硬条件逐条销账**：拿最初定下的硬门槛逐一卡对，防“装插件也能用”之类的折中话术绕开限制。
2. **查清来源边界并回原文抽查两条**：让 AI 分清原摘记、搜索摘要与直读原页；挑最决定方向的两条判断连同风险提示，顺着段落名回原网页看一眼。
3. **按“会不会改决定”收窄缺口**：优先确认决定性人工前提和 1 分钟本地副本手验，别被无关大局的操作细节带偏。
4. **换全新窗口做零上下文复核**：别在原聊天框问“你确定没漏吗”，同一上下文顺着前文圆场的惯性太大。另开干净窗口，只给产出、原始出处和验收标准，专门抓混写、漏项与引申。

文里用到的文本都放在 [Goodloop 手册](https://goodloop.si/start/handbook)里，免登录可直接复制：[首课完整派单](https://goodloop.si/tasks/first-assignment.md)、[通用空白派单](https://goodloop.si/tasks/compare-sources.md)、[四条验收清单](https://goodloop.si/tasks/review-checklist.md)与[复核交接指令](https://goodloop.si/tasks/review-handoff.md)；用联网 AI 也可直接喂给它 [goodloop.si/llms.txt](https://goodloop.si/llms.txt) 按目录领任务。

这套四步法是我目前摸出来最省心力的最小路径。如果你拿手头真材料试出了连隔离复核都漏掉的反例，或觉得哪一步还是太重，欢迎发给我（邮箱 `praxiswalker@outlook.com` 或 X `@praxiswalker`）。只要有具体出处，我会直接拿来修订手册和这篇笔记。
