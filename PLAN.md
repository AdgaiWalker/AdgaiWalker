# PLAN.md — 主执行计划

> **当前基线**：线上已部署 `admin.iwalk.pro`、`api.iwalk.pro`（SQLite 27 迁移 + `walker-v2.db`）与 `www.iwalk.pro`（Vercel 静态站）。2026-12 完成全仓瘦身（Waves 1–3 + X1–X2），移除未接线 Stack 2 与历史生成物/归档包袱，全部功能、公开路由、SEO/GEO、运维脚本与五端测试全绿；生产部署待下一窗口推进，G08 保持真模型启用核验门槛。

> 本文件是全项目的**主计划**：定北极星、定五条宪法、定架构与冻结边界。原子任务状态维护在 [`to-do.md`](to-do.md)。

---

## 0. 北极星

- **原子**：站主被实践检验过的判断 × 真实他人的真实需要 = 一次相遇。其余一切（框架、运行时、面板）都是会通缩的生产资料；只有判断与信任升值。
- **心脏**：循环——信号 → 分析 → 选题 → 创作 → 审批 → 发布 → 回灌（知识与引用自动更新）。
- **核心原则**：持续用真实创作与真实使用验证系统，不为未验证的假设提前建设第二套基础设施。

## 1. 五条宪法（改任何东西前先过这五条）

1. **真相源分工**：公开内容归 Git（`content/log`）与只追加演进史（`content/versions`），过程数据归 SQLite，原稿归文件 + hash。三者可分存，状态定义必须一致可恢复。
2. **单实例**：一台盒子、一个 Nest、一个 dsh 常驻。无证据不引入第二实例、消息队列、外部监控栈、向量库。
3. **aiUsePolicy 是机器世界的权限宪法**：`readable`/`citable`/`actionable` 决定一切 AI 面（文章问答、卡口、MCP 判断代理）能碰什么，无例外出口。
4. **诚实降级**：AI 可关；失败如实标注（`aiUsedFlag` / `degradeReason`）；引用必须带出处——对人和对机器调用方一视同仁。
5. **判断的定价权在人**：主选、审批、发布永远是站主的点击；AI 只起草和建议。

## 2. 架构边界（完整图面见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)）

- **静态服务面（Nest，单实例）**：网关鉴权、公开路由白名单与 Origin 校验、`HarnessAssistantAdapter` + `DshAgentRunner` + `JevFastPathService` 公开问答、内容 CAS 保存与单篇原子 Git 发布核验、访客对话留存与删除墓碑重放、fail-closed 后台审计与 fail-open 运行监控。
- **动态组合面（Cordis，`apps/agent`）**：`KnowledgeService` 基于 Cordis `4.0.2` `[Service.init]` + `ctx.effect()` 响应快照热刷新，经 stdio MCP 对外暴露 5 项判断/知识工具（`search_judgment`、`read_article`、`list_methodology`、`list_citable`、`neighbors`）。
- **公开静态面（`apps/web`）**：Vercel 静态预渲染 + Pagefind 全文检索 + RSS/JSON Feed/`llms.txt` + Obsidian 风格知识图谱 + 不可变文章版本页。
- **站主工作台（`apps/admin`）**：轻量画布编辑器 + 系列/元信息/历史/宣发抽屉 + 访客活动流与系统设置。

## 3. 明确不做（当前有效）

不引入 PostgreSQL、不引入消息队列或外部监控栈、不重建前端点击流/自建 PV、不开放前台 AI 写内容权限、不将历史归档或已退役 Stack-2 多 Agent 调度面带回主线。

## 4. 关联文档索引

- [`AGENTS.md`](AGENTS.md)：工程约定、门禁命令与部署运维红线
- [`to-do.md`](to-do.md)：唯一原子任务进度源
- [`docs/README.md`](docs/README.md)：文档地图与规格目录
- [`docs/PRODUCT.md`](docs/PRODUCT.md) / [`docs/ENGINEERING.md`](docs/ENGINEERING.md) / [`docs/STATUS.md`](docs/STATUS.md) / [`docs/api/README.md`](docs/api/README.md)
- [`ops/windows/README.md`](ops/windows/README.md)：生产部署与备份恢复清单
