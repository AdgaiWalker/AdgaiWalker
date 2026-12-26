---
title: "个人 BOT 技术栈"
date: 2026-12-01
updated: 2026-12-03
type: knowledge
hall: condition
form: note
domain: life
intent: clarify
valueMode: insight
series: "工程"
seriesOrder: 1
tags: ["Bot", "Agent", "基建", "工具栈"]
summary: "拆解个人 BOT 技术栈的底座、内核与外延三层架构：以自有基建和受限子身份锚定主权边界，以模型与编排实现自治及技能沉淀。"
visibility: public
aiUsePolicy:
  level: AI-2
  readable: true
  citable: true
  actionable: false
---

承接自 [[2026-11-19|生产关系视角下的人机协作信息生产：模型、编排与数据入口]]。
# 1、底座
主人账号：手机号、微信、邮箱（Outlook、iCloud、gmail）、限额钱包、GitHub
基建：备用电源、24h云主机、VPS、VPN、域名、Vault（密钥管理）、SQLite / DuckDB、备份库（私有 Git / 快照）
算力接入与 Bot 身份：模型订阅与 API 账户（各厂商 API、OpenCode Go、ChatGPT Plus）、magpie（API 网关与路由策略）、dsh-id（bot 独立工号）、bot 接单账号（dsh-mail）

# 2、内核

model 引擎层：Gemini 4neon/carbon、DeepSeek v4.1 flash、gpt6.2-sol/astra、仲裁 model（关键把关与仲裁）
agent harness：DeepSeek harness、任务调度器（Cron / 任务队列）、自动化校验（测试与构建检查）、用量采集与异常中止脚本

# 3、外延

memory：bot 简介、agent.md（验收规范）、任务轨迹（.jsonl）、team Memory.md、知识库、skill（skill creator）

人机交互台：任务看板（派发任务）、工作台（存放产出结果）、消息通知与人工确认接口（Webhook / IM Bot）、微信输入法

外部工具：Bash / 脚本执行环境、Git CLI、搜索与网页提取 API、playwright、egolite、antigravity cli、grok

- **排序规则**：跨层（1→3）与同行（左→右）均按单向前置依赖排列——前项是后项存在与运行的必要条件，移除任意后项不影响前项独立存续。
- **权责与主权边界**：内核（model + agent harness）构成无状态技术单元（Agent），挂载底座宿主环境与受限子身份（dsh-id、dsh-mail、限额钱包）后实例化为承担有限责任的生产单元（Bot）；外部平台与订阅账户仅作可替换算力与信道，域名寻址、密钥、数据库与记忆库均归本地自持。
- **自治与再生产闭环**：人仅负责「任务看板（定目标）」与「工作台（验结果）」首尾两端；中间环节由 magpie 与调度器统筹订阅时间窗配额与按量 API 分流，经自动化校验与异常中止脚本完成机器把关及止损，并通过 skill creator 将 .jsonl 任务轨迹与交付物持续转化为新 skill，实现生产资料的扩大再生产。

配套阅读：[[bot-physical-body|Bot 的精华在物理环境]]、[[lobster-core-value|龙虾的核心价值]]、[[dora-gear|我的生产力装备]]。
