# AGENTS.md

> **2026-12 深度领域收敛（本地已验，未推送）**：在 Waves 1–3 + X1–X2 基础上完成后端领域边界与宪法闭环收敛：①**单常驻 `dsh` 与 FastPath 合宪**：`JevFastPathService` 收口进 `APP_CONFIG` 且严守 `AI_ENABLED` 与 `citable` 快照校验；新增 `ResidentDshBroker` 令 `/intake`（`DshAgentRunner`）与 `/assistant`（`HarnessAssistantAdapter`）共享唯一常驻 `dsh` 与全局串行队列；②**删会话修复与前端瘦身**：`FsLogResourceCleaner`、`PrismaConversationDeletionRepository`、`PrismaConversationQueryRepository` 移除全部退役 `ExecutionRun`/`AgentRevision` 表依赖（修复默认助手删会话阻塞 Bug），`apps/web` 移除空心多成员下拉与代次冲突逻辑；③**发布单人化与模块化**：`PrismaContentReleaseRepository` 私有封装兼容 `ContentChange`（移除 `PrismaContentChangeRepository` 与领域层伪授权常量），`KernelModule` 拆分为 `CoreInfraModule` / `ContentModule` / `AssistantModule` / `OpsModule`，`ActivityService.counts()` 增加 15s ledger 短缓存；④**Schema 与文档封印**：`schema.prisma` 按 21 活跃 / 24 退役分区冻结（零 SQLite 迁移），`verify:architecture` 禁止生产代码回流引用 24 张退役表，重写 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) 并接入 `verify:docs` 防漂移。

> **2026-12 全仓结构瘦身（Waves 1–3 + X1–X2，本地已验，未推送）**：全仓代码量大幅收口，100% 保持线上/后台/MCP 判断功能、公开路由、SEO/GEO 契约与零 SQLite 迁移不变。①**退役 Stack 2 与无调用面**：移除未接线的第二套多 Agent 执行栈（`execution/`、`deployments/`、`agents/`、`authorization/`、31 个单实现 Port、AI 候选稿提案流、`insights/`、`traces/`、`architecture/`、`conversation-export*`）与过时脚本，同步释放 `packages/shared` 级联冗余；②**前后端稳定性与交互收口**：`apps/web` 图谱物理引擎换为单线程 `rAF` 精确力导（顺带修好 `graph.worker` 空边闭包 Bug）、退役无入口 `/tools/result`（301/SPA 重定向至 `/tools`）、压缩样式与去重测试夹具；`apps/admin` 编辑器从 CodeMirror 6 切回轻量 `<textarea>` + `WikiLinkSuggest`、合并弹窗、精简顶栏 `GitSyncBadge`；`apps/api` 为公开问答 `/stop` 补齐 `AbortController` 中断（修复 10s 超时悬空）；③**MCP 与文档聚焦**：`apps/agent` 聚焦 5 项判断/知识工具（保留 Cordis `4.0.2` 与 `KnowledgeService` 热重载），`verify:architecture` 保留零硬伤基线；清理 `output/`、误跟踪 `.agents/` 与历史归档文档（保留 [runtime-probe.json](docs/evidence/runtime-probe.json)）。

> **近期核心基线（2026-11-24 已上线）**：①**公开站**：`apps/web` 收敛为个人 Wiki 极简工作台，首页 + 文章列表 + 全文检索 + 原地问答 + [design-principles.md](content/log/design-principles.md) + 不可变文章演进史（`content/versions`）。②**管理台**：`apps/admin` 默认首页 `/content`（文章画布、元信息抽屉、一键发布、系列管理）、`/records`（活动流与会话详情）、`/settings`（模型/配额/备份与导入/运行监控/后台审计）。③**双端同步**：`git-content-plumbing.ts` 无工作树单篇原子提交与对称删除 + `content-release` 自动核验收敛。

本文件是本仓库内 Agent 的项目级常驻指令与工程约定单一真相源（SSOT）。

## 文档阅读顺序

1. 根 [`PLAN.md`](PLAN.md)（北极星 · 五条宪法 · 冻结条款）→ 2. 根 [`AGENTS.md`](AGENTS.md)（栈 / 命令 / 部署与运维红线）→ 3. [`docs/README.md`](docs/README.md) + [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) → 4. 按改动区域读 [`docs/PRODUCT.md`](docs/PRODUCT.md)、[`docs/api/README.md`](docs/api/README.md)、[`docs/STATUS.md`](docs/STATUS.md)。

## 仓库结构与验证门禁

- **monorepo**：`apps/web`（访客静态站）/ `apps/admin`（站主工作台，默认 `/content`，详情 `/content/:slug`，活动流 `/records`，会话详情 `/records/conversations/:id`，设置 `/settings`；路径唯一来源 `ADMIN_ROUTES`）/ `apps/api`（NestJS + Prisma + SQLite）/ `apps/agent`（判断代理 · Cordis `4.0.2` + stdio MCP 5 工具，读 `content.json` / 快照，`aiUsePolicy` fail-closed）/ `packages/shared`（多端共享纯函数与契约）/ `scripts/`（构建、预渲染与门禁）/ `content/log`（内容唯一真相源）/ `ops/windows`（生产部署物料）。
- **构建产物双份**：`apps/web/src/generated/` 下有 `content.json`、`graph.json`、`public-manifest.json`、`article-versions.json`（不入 Git，由 `pnpm content:gen` 现算）。建图规则唯一来源为 `packages/shared/src/graph.ts`，`verify:architecture` 抽取唯一来源为 `scripts/lib/code-extract.ts`（`0` 环依赖 / `0` 坏引用 / `0` 死文件 / `0` 反向依赖，`LARGE_FILE_LINES = 500`）。
- **`apps/web` 只读静态产物**：运行时严禁做 fs 或直连 `content/log`。
- **测试库隔离**：`apps/api` vitest 强制使用独立 `.test.db`（globalSetup 删库重建 schema）；`API_TEST_DB_URL` 只接受绝对 SQLite `.test.db` 路径，绝不写开发库。
- **零 SQLite 迁移纪律**：已有 27 条已应用迁移，不随意新增或改动历史迁移校验和；改生产拓扑/部署流程/产品行为须同步回写文档。

## 技术栈与常用命令

- **栈**：pnpm monorepo · React 19 + Vite + TypeScript（**无 Astro**）· NestJS + Prisma + **SQLite**（**无 PostgreSQL**）
- **内容真相源**：`content/log/**/*.{md,mdx}` → `pnpm content:gen` → `apps/web/src/generated/content.json`（**进 Git 才上 Vercel**；Admin 保存≠自动 push）

```bash
pnpm install

# 内容生成与版本历史（改 content/log 后或切换分支后必跑）
pnpm content:gen
pnpm content:backfill-versions

# 本地三端开发（SQLite 默认）
pnpm db:generate && pnpm db:migrate
pnpm dev:api    # :8788
pnpm dev:web    # :5173（自动先 content:gen）
pnpm dev:admin  # :5174

# 内容受控发布 → GitHub → Vercel
pnpm content:publish --push

# 验证门禁链
pnpm run ci               # 全量类型、五端单测、字段/文档/架构门禁、web 构建与 GEO
pnpm build:admin          # 管理端构建
pnpm build:api            # 服务端构建
pnpm verify:deploy        # 部署包就绪门禁（K0 15/15）
```

## 领域与前端分层约束

- 禁止在页面中硬编码路径字符串——从 `WEB_ROUTES` / `ADMIN_ROUTES` / `SITE_ROUTE_METADATA` 读取。
- **分层纪律**：规则放 `packages/shared`，HTTP 门面放 `public-api`（Web）/ `api/*`（Admin），页面只编排不重复校验，UI 块只做 `props + onXxx`。
- **禁止事项**：严禁重新引入 Astro、PostgreSQL、`antd`、`@refinedev/core` 或绕过受控发布流程。

## 部署与运维实测红线（`ops/windows`）

- **域名与链路**：`www.iwalk.pro`（Vercel 静态，`push main` 自动构建根 `vercel.json`）→ `/api/*` 反代 `api.iwalk.pro`（盒子 Caddy + Let's Encrypt）→ Nest `127.0.0.1:8788` → SQLite / DeepSeek Harness；管理端 `admin.iwalk.pro` 由盒子 Caddy 静态托管。
- **公网白名单双侧同步**：放行新公开路由必须同时改 `apps/api/src/app.module.ts`（`PUBLIC_ROUTE_EXCLUSIONS`）和 [Caddyfile](ops/windows/Caddyfile)，`public-route-boundary.test.ts` 与 `verify:deploy` 逐方法校验 1:1 对等。
- **方法/CSRF 边界**：`SameOriginMiddleware` 对所有 POST/PUT/PATCH/DELETE 校验精确 `WALKER_PUBLIC_ORIGINS`；Admin/Web Vite API 代理保持 `changeOrigin:false`。
- **管理凭据与 dsh**：Basic 密码须等于 `WALKER_ADMIN_TOKEN`（同步 `C:\Walker\data\admin-basic-auth.txt`）；模型提供方与 API Key 以 dsh 原生 `settings.yaml`/`.credentials.yaml` 为唯一真相源，密钥永不进 Git。
- **盒子部署顺序**（`ssh walker-tencent` Tailscale 主路径，应急 `walker-tencent-public`）：
  1. 拉代码前先 `pnpm check:content-dirty`（`WALKER_CONTENT_REPO_DIR=C:/Walker/data/content-repo` 物理隔离，保留 `C:\Walker\data` 不覆盖）。
  2. **先停服再换 Prisma 引擎**：`schtasks /End /TN WalkerApi` 并确认 `:8788` 释放（僵尸进程 `taskkill /PID <pid> /F`）→ `git pull origin main` → `pnpm install --frozen-lockfile` → `pnpm db:generate && pnpm build:shared && pnpm build:api && pnpm build:admin` → 更新 `WALKER_BUILD_VERSION` → `schtasks /Run /TN WalkerApi` → 按 [ops/windows/README.md](ops/windows/README.md) 核对 `health`、`:8788` 归属与 `:443` 路由隔离。
  3. 运维脚本规范：`.ps1` 含中文需 UTF-8 BOM（建议纯 ASCII 注释）；PS5 下外部命令用 `'Continue'` + `$LASTEXITCODE`；Caddy `basic_auth` 仅支持块形式；避免提交 Windows 保留文件名。
  4. **dsh 环境变量隔离**：拒绝从 `.env` 继承 `DSH_*`，生产显式配置 `WALKER_DSH_RUNTIME_BIN` / `ASSISTANT_DSH_HOME`，子进程 cwd 为不含 `.env` 的中立目录。

## 站内助手 / AI / 图谱红线

- **AI 可关 & 诚实降级**：`AI_ENABLED≠true` 或超时/坏输出/预算触顶时走规则兜底并如实标注 `aiUsedFlag` / `degradeReason`；到预算上限时交付已生成部分并标 `partial`。
- **aiUsePolicy fail-closed**：模型输出经 `parseAssistantOutput` / `parseAiNextStepOutput` 校验，引用 slug 必须 ⊆ citable 集合；`apps/agent` 对 `readable=false` 不入索引、`citable=false` 邻居不回摘要。
- **公开输入永不进命令行**：子进程经 `node + args` 直启无 shell，用户输入只走 stdin 数据通道。
- **流式只出裁剪文本**：`text-delta` 经 `extractStreamedAnswer` 裁剪；`/assistant/conversations/:p/:s/stop` 通过进程内 `AbortController` 立即中止在途生成。
- **发布与审计诚实语义**：后台操作日志（`AdminRequestLogMiddleware`）坚持 **fail-closed**（写不进去返回 503 拒绝执行）；运行监控采集（`installRuntimeMonitoring`）坚持 **fail-open**。人工保存走 `expectedHash` CAS + 审计；`content/versions` 只追加不可删除，verify 写入须满足 `appliedHash === doc.hash`；`backfill-article-versions.ts` 确保本地发文具备 `v1`。
- **图谱只画正文内链**：知识图谱边仅来自正文 `[[wikilink]]` 与站内 markdown 链接（`related` / `series` 仅做策展不画边）；物理参数遵循 Obsidian 真值与 `packages/shared/src/graph.ts` 单点实现。
- **不得读取/输出/提交私钥或基础设施敏感凭据**，未经站主明确授权不得重装系统、删库或改 SSH 密钥。
