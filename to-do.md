# 待办与里程碑清单（SSOT）

> 本文件是本仓库唯一的活跃待办与进度真相源（由 `pnpm verify:docs` 校验）。历史详细验收记录均已收口于 Git 历史。

## 近期已完成里程碑

| 日期 | 事项 | 结果摘要 |
|---|---|---|
| 2026-12-02 | 全仓结构瘦身（Waves 1–3 + X1–X2） | 清理 `output/`、误跟踪 `.agents/`、未接线 Stack 2 与过时脚本/归档，替换四叉树图谱为单线程 `rAF` 引擎并修好 `/stop` 中断与 `graph.worker` 空边缺陷；零 SQLite 迁移，五端单测、类型、GEO、架构与部署门禁全绿 |
| 2026-11-24 | `apps/web` 与 `apps/admin` 极简重构 | 公开站收敛为个人 Wiki 工作台与系列网状关联；管理台收敛为 `/content` 画布 + `/records` 活动流 + `/settings`；建立全链路发布契约与无损导入导出 |
| 2026-11-23 | 双端同步重构 & `apps/agent` Cordis 4.0.2 | 无工作树 `git-content-plumbing.ts` 原子提交上线（`137e447`）；`KnowledgeService` 实现 `fs.watch` 热刷新 |
| 2026-10-30 | G07 生产部署上线 | SQLite 27 条迁移全量应用（`walker-v2.db`），`admin.iwalk.pro` 与 `api.iwalk.pro` 线上运行 |
| 2026-10-13 | 文章演进史（`content/versions`） | 发布固化不可变版本、`/posts/:slug/v/:n` 静态化、正文对账红线与 `backfill-article-versions` |

## 当前待办（线上推进）

- [ ] **发布当前瘦身与重构批次至生产**：按 [`ops/windows/README.md`](ops/windows/README.md) 在维护窗口先备份 `walker-v2.db`，停止 `WalkerApi`，拉取 `main` 后执行 `pnpm install --frozen-lockfile && pnpm db:generate && pnpm build:shared && pnpm build:api && pnpm build:admin`，核验 `:8788` 与 `/health` 版本回显；`push main` 同步触发 Vercel 重建 `www.iwalk.pro`。
- [ ] **G08 生产真模型启用核验**：在生产盒子核验真实 dsh 运行探针、内存余量与公开问答流式/中止闭环后，再按配置打开 `AI_ENABLED=true`。
- [ ] **心脏循环首篇完整闭环**：站主从选题、撰写到 `content:publish --push` 走通完整公开演进与引用回灌闭环。

## 约束依据

- 主计划与五条宪法：[`PLAN.md`](PLAN.md)
- 工程规范与部署红线：[`AGENTS.md`](AGENTS.md)
- 需求与技术规格：[`docs/specs/PRD-AGENT-OPERATIONS.md`](docs/specs/PRD-AGENT-OPERATIONS.md)、[`docs/specs/TECH-DESIGN-AGENT-OPERATIONS.md`](docs/specs/TECH-DESIGN-AGENT-OPERATIONS.md)、[`docs/specs/CONTENT-SYNC-LIFECYCLE-CONTRACT.md`](docs/specs/CONTENT-SYNC-LIFECYCLE-CONTRACT.md)
