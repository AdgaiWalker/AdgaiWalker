---
status: active
type: architecture
title: 架构（权威）：当前真实拓扑与模块边界
last_verified: 2026-12-03
ssot: true
applies_to: [web, admin, api, agent, shared]
---

# 架构（权威）：当前真实拓扑与模块边界

> 本文件只描述当前仓库真实代码结构与已核实拓扑，作为 [`PLAN.md`](../PLAN.md) 与 [`AGENTS.md`](../AGENTS.md) 之后的结构单点真相源（SSOT）。若实际代码边界变化，必须同步更新本文件；`verify:docs` 禁止本文重新引入已退役栈术语。

---

## 1. 总体四端拓扑（当前态）

```mermaid
flowchart TB
  Visitor["访客浏览器"] -->|"HTTPS"| Web["apps/web (Vercel 静态站 + Pagefind + rAF 图谱)"]
  Owner["站主浏览器"] -->|"HTTPS + Basic Auth"| Caddy["ops/windows/Caddyfile (api.iwalk.pro / admin.iwalk.pro)"]
  Web -->|"/api/* 同源代理"| Caddy
  Caddy -->|"admin.iwalk.pro 静态产物"| Admin["apps/admin (React 工作台: /content /records /settings)"]
  Caddy -->|"反代 127.0.0.1:8788"| Api["apps/api (NestJS 单实例)"]

  subgraph ApiCore["apps/api 领域模块与单实例约束"]
    direction TB
    MW["SameOriginMiddleware + AdminTokenMiddleware + AdminRequestLogMiddleware"]
    ModInfra["CoreInfraModule (@Global: Prisma / Journal / Monitor / ModelDir / Files / Snapshots)"]
    ModContent["ContentModule (内容台账 / CAS 编辑 / 单人原子发布 / 版本演进)"]
    ModAssistant["AssistantModule (公开问答 / 卡口 / 会话留存与删除 / 唯一 ResidentDshBroker)"]
    ModOps["OpsModule (Health / Operations / Activity / Graph / ModelConfig)"]
    MW --> ModContent
    MW --> ModAssistant
    MW --> ModOps
  end

  ModAssistant -->|"唯一常驻队列与子进程"| Dsh["dsh stdio JSON-RPC (公用单常驻)"]
  ModContent -->|"本地单篇提交 / 推送 / 核验"| GitRepo["content/log + content/versions + content-repo"]
  ModInfra --> DB[("SQLite (21 活跃表 + 24 退役冻结表)")]
  GitRepo -.->|"pnpm content:gen (构建态只读)"| Web
  GitRepo -.->|"已核验公开快照 (aiUsePolicy fail-closed)"| Mcp["apps/agent (Cordis 4.0.2 · 5 项判断 MCP 工具)"]
```

- **内容真相源**：Markdown/MDX 源文件存放于 [`content/log`](../content/log)，不可变已发布文章历史存放于 `content/versions`；`apps/web` 与 `apps/agent` 在运行期均不修改正文。
- **共享纯函数与契约层**：[`packages/shared`](../packages/shared/src/index.ts) 提供 5 条无 IO 子路径（`./content`、`./graph`、`./assistant`、`./ops`、`./code-analysis`），统一前后端路线常量、可见性/阶段判定、图谱构建与输出校验。

---

## 2. `apps/api` 模块分层与单常驻 `dsh`

`AppModule` 挂载全局中间件后导入 `ConfigModule` 与 [`KernelModule`](../apps/api/src/kernel.module.ts)。`KernelModule` 严格按单向 DAG 组合 4 个领域模块：

1. **`CoreInfraModule`（`@Global`）**：统一提供 `PrismaAdapter`、`PrismaOperationsJournal`、`PrismaFeatureEventAdapter`、`InMemoryRuntimeLogBuffer`、`InMemoryRuntimeMetricsBuffer`、`InMemoryRateLimiter`、`FsModelDirectory`、`FsModelCredential`、`FsContentFileRepository`、`FsPublicSnapshotRepository`。
2. **`ContentModule`**：内容管理、双端同步、CAS 保存、单人原子发布与版本历史（`ContentSyncController` 严格注册在 `ContentAdminController` 之前，防止通配 `:slug` 路由拦截 `sync`）。其中 [`PrismaContentReleaseRepository`](../apps/api/src/adapters/prisma-content-release.repository.ts) 在仓储边界内私有封装 SQLite `ContentChange` 外键兼容，不向用例层泄漏候选审批仪式。
3. **`AssistantModule`**：访客问答（`/assistant`）、卡口拆解（`/intake`）、对话留存与删除墓碑重放（`/admin/log-resources`、`/ops/conversations`）与读者反馈（`/likes`、`/content-feedback`、`/search-events`）。
   - **唯一常驻 `dsh`**：[`ResidentDshBroker`](../apps/api/src/runtime/resident-dsh-broker.ts) 作为模块内单例持有全站唯一公用 `dsh` 常驻子进程与全局 FIFO 串行队列，`DshAgentRunner`（`/intake`）与 `HarnessAssistantAdapter`（`/assistant`）共享同一实例，消除 2C2G 盒子多进程竞争。
4. **`OpsModule`**：依赖 `ContentModule` 与 `AssistantModule`，承担 `/health`、`/ops/capabilities`、`/ops/activity`（15 秒 `counts()` ledger 短缓存）、`/ops/graph`、`/ops/models` 与 `/ops/runtime` 运维接口。

---

## 3. 安全与策略边界（宪法落地）

- **公网路由 1:1 对等**：`apps/api/src/auth/public-route-contract.ts`（`PUBLIC_ROUTE_EXCLUSIONS`）与 `ops/windows/Caddyfile` 公网白名单逐方法保持 1:1 一致，由 `public-route-boundary.test.ts` 与 `verify:deploy` 双向锁定；其余路由统一受 Caddy Basic Auth 与 `AdminTokenMiddleware` 双重保护。
- **CSRF / 同源校验**：`SameOriginMiddleware` 对全部变更方法强制校验 `WALKER_PUBLIC_ORIGINS`（本地开发 Vite 代理保持 `changeOrigin: false`）。
- **审计 vs 监控语义分离**：`AdminRequestLogMiddleware` 坚持 **fail-closed**（审计日志落库失败直接返回 503 拒绝写操作）；进程内 `installRuntimeMonitoring` 坚持 **fail-open**（不入库，仅写 800/200 条内存环形缓冲）。
- **AI 与 `aiUsePolicy` 闭合**：
  - `AI_ENABLED≠true` 或 `citable` 快照不可用/未命中时，直接走本地 `RuleAssistantAdapter` 兜底并如实标注 `aiUsedFlag` 与 `degradeReason`；
  - `JevFastPathService` 通过 `APP_CONFIG` 读取配置并在 `PublicAssistantService` / `IntakeService` 中严格置于 `AI_ENABLED` 与 `loadCitableSnapshot()` 校验之后，返回引文同样经过 `citableSlugs` 白名单过滤；
  - `apps/agent` 对 `readable=false` 条目不入索引，对 `citable=false` 邻居不返回正文摘要。

---

## 4. 持久化边界（Git + SQLite 零迁移分区）

- **文本与版本真相源**：公开与草稿 Markdown 存储在 `content/log`（隔离仓发布由 `GitPlumbingContentReleaseRunner` 锁保护提交并经线上 manifest + HTML 哈希确证）；已确证发布的正文快照只追加写入 `content/versions`。
- **SQLite 数据库（[`apps/api/prisma/schema.prisma`](../apps/api/prisma/schema.prisma)）**：
  - **活跃生产模型（21 张）**：`Clue`、`ContentChange`（`ContentRelease.changeId` 外键兼容封装）、`ContentRelease`、`GuestQuota`、`FeatureEvent`、`Conversation`、`ConversationLogResource`、`DeletionTombstone`、`LogRetentionPolicy`、`ConversationSdkSession`、`ConversationTurn`、`ConversationAttempt`、`ConversationMessage`、`LikeCounter`、`ContentFeedback`、`SearchMiss`、`AssistantSession`、`AssistantRun`、`AssistantBudget`、`AuditRecord`、`AdminRequestLog`。
  - **退役冻结模型（24 张，底部 `@deprecated` 区块）**：保留以兼容 27 条已应用 SQLite 迁移校验和，**生产代码零读写**（`SchemaMeta`、`Seed`、`SeedClueLink`、`Execution`、`Submission`、`Action`、`ReminderOccurrence`、`ReviewEntry`、`Publication`、`ConversationExportJob`、`InsightReport`、`AgentUnit`、`AgentRevision`、`AgentDeployment`、`DeploymentMember`、`ExecutionRun`、`ProcessRecord`、`ExecutionEvent`、`AuthorizationGrant`、`ExecutionQuotaHold`、`ExecutionSchedule`、`Outbox`、`SkillRun`、`AgentRun`），由 `verify:architecture` 自动禁止回流引用。

---

## 5. 自动化质量与部署门禁

| 命令 | 校验范围 | 核心阻断项 |
| :--- | :--- | :--- |
| `pnpm run ci` | 全仓库主门禁 | `db:generate`、`content:gen`、全端 `typecheck`、五端 Vitest、`check:content-fields`、`verify:docs`、`verify:architecture`、`build:web`、`verify:geo` |
| `pnpm verify:architecture` | 代码依赖图与退役表红线 | `0` 环依赖 / `0` 未解析 / `0` 不可达死文件 / `0` 反向依赖 / `0` 退役 Prisma 表生产调用 |
| `pnpm verify:docs` | 活跃文档健康度 | `0` 死链、唯一 `to-do.md`、`docs/ARCHITECTURE.md` 零已退役术语 |
| `pnpm verify:deploy` | `ops/windows` 部署包就绪（K0 15/15） | Caddy ↔ Nest 公开路由 1:1、构建产物、环境与服务剧本齐备 |
