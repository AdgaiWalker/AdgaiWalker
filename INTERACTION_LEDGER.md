# 交互统计账本 (Interaction Ledger)

> **控制论与三界授权基准**：凡可由系统静默承受或 `0 Token` 本地确定的复杂度一律内部消化，不征收人的注意力税；仅在触及 **1. 金钱/Token**、**2. 信息/数据安全**、**3. 跨 Harness 对外操作** 时按 `L0-L4` 梯度驻车授权。
> **授权梯度**：**`L0`** 系统静默承受（零弹窗 / `0 Token`） · **`L1`** 手势隐式单次授权 · **`L2`** 预填作用域风险签批 · **`L3`** 高危不可逆显式确认（UI 非阻塞 `Dialog` + 服务端 Fail-Closed 拦截） · **`L4`** 绝对物理底线（禁明文凭据入库/入 Git/入 Prompt/入日志、禁绕过同源与审计闸门，同意亦阻断）。

---

## 1. 五元意图控制契约（Rest-State vs Behavior-Triggered）

### 1.1 公开站 (`apps/web`)

| 路由 / 视图 | Primary Goal（唯一主目的） | Rest-State Must-Show（静息必显） | Behavior-Triggered（行为触发显现） | Never-Show（永不展示） |
| :--- | :--- | :--- | :--- | :--- |
| `/` ([HomePage.tsx](apps/web/src/pages/HomePage.tsx)) | 10 秒看清 Dora 身份与近期作品/文章入口 | 纸页自述、`#work` 精选作品、`#posts` 先读与最近 8 篇、在线联系 | 点击「开源小工具」折叠列表；点击「展开其余 N 篇」加载全量年份；顶部「问」入口或 `⌘K` 唤起全局搜索 | 静息态营销弹窗、常驻 AI 聊天浮条、多成员下拉选择器、教程横幅 |
| `/posts` ([PostsPage.tsx](apps/web/src/pages/PostsPage.tsx)) | 按三章或关键词快速定位公开文章 | 站内检索输入框、三章切换标签（全部 / 看见 / 用好 / 造物）、按年归档列表 | 输入检索词即时本地过滤；URL 同步 `?c=&q=`；搜空词 600ms 去抖后静默上报 `POST /search-events` | 分页跳转陷阱、复杂多维过滤面板、服务端强依赖加载锁 |
| `/posts/:slug` ([PostDetailPage.tsx](apps/web/src/pages/PostDetailPage.tsx)) | 沉浸阅读单篇长文并在文末顺手互动或追问 | 吸顶章节返回条、左侧目录/脉络锚点、660px 纸页正文、文末点赞/反馈/复制链接、回邮卡 ([AskPostcard.tsx](apps/web/src/components/paper/AskPostcard.tsx)) | 点击读后反馈按需展开可选附言；寄出回邮卡原地展开围绕本文问答面板；点击「本文脉络」按需加载局部图谱；点击「发送」缺字时就地提示并聚焦 | 正文阅读中弹出的订阅遮罩、静息态展开的长篇讨论区、非正文 `related` 图谱虚边 |
| `/posts/:slug/history` 与 `/posts/:slug/v/:version` ([PostHistoryPage.tsx](apps/web/src/pages/PostHistoryPage.tsx), [PostVersionPage.tsx](apps/web/src/pages/PostVersionPage.tsx)) | 核对文章不可变演进历史与指定快照 | 版本时间线列表或只读快照正文、修订说明、返回正本链接 | 切换对比版本或回跳当前最新版本 | 删除历史快照入口、跨权限编辑表单 |
| `/graph` ([GraphPage.tsx](apps/web/src/pages/GraphPage.tsx)) | 观察文章正文内链构成的真实知识结构 | 单线程力导向图画布与节点数/内链数统计、`?focus=` 局部居中 | 悬停/点击节点高亮一跳邻接并跳转文章；展开底部「文字版」无障碍互引清单 | 滑块参数面板、颜色分组图例堆叠、非正文内链虚构连边 |
| `/tools` ([ToolsPage.tsx](apps/web/src/pages/ToolsPage.tsx)) | 将访客卡点拆解为可执行的下一步与站内线索 | 页面标题、自适应书写卡 ([IntakeComposer.tsx](apps/web/src/components/ui/intake/IntakeComposer.tsx))、4 条可点场景示例 | 选中示例或发送后切换至对话流与底部粘性输入坞；生成中显现「停止」按钮与 `Esc` 急停；空发时聚焦输入框并显现行内校验提示 | 静息态长篇使用说明、置灰锁死的主发送按钮、未触发时的重置按钮 |
| `/me` ([MePage.tsx](apps/web/src/pages/MePage.tsx)) | 了解站主履历与当前在做的长期项目 | 衬线短段自述、「我做的事」与「我做过的事」正文链接 | 点击站内关联文章链接进入详情阅读 | 个人信息表格重复堆砌、社交媒体统计墙 |
| 全局 `OmniBarModal` ([OmniBarModal.tsx](apps/web/src/components/ui/OmniBarModal.tsx)) | 零延迟站内搜索，搜不到时原地切入轻量问答 | `⌘K` 触发后仅呈现搜索输入框与关闭按钮 | 键入即显示匹配条目（组词中暂停）；无满意命中或回车选「问小影」后原地切换对话流 ([AssistantThread.tsx](apps/web/src/components/ui/AssistantThread.tsx))；异常时降级展示「先读这几篇」与 `/tools` 直达链接 | 静息态常驻说明副标题、容器内双层嵌套边框按钮、IME 组词未结束时的回车抢跳 |

### 1.2 站主工作台 (`apps/admin`)

| 路由 / 视图 | Primary Goal（唯一主目的） | Rest-State Must-Show（静息必显） | Behavior-Triggered（行为触发显现） | Never-Show（永不展示） |
| :--- | :--- | :--- | :--- | :--- |
| 登录门禁 ([SessionGate.tsx](apps/admin/src/app/SessionGate.tsx)) | 核验站主管理凭据后进入工作台 | 单张居中的账号/密码表单与「进入」主按钮 | 空提交时就地聚焦首个缺失字段并显现报错；401 失活时自动回锁 | 原生浏览器校验气泡、任何后台业务预览数据 |
| `/content` ([ContentListPage.tsx](apps/admin/src/pages/content/ContentListPage.tsx)) | 快速检索文章、查看状态并一键新建/进入编辑 | 搜索框、4 态筛选胶囊（全部 / 草稿 / 已公开 / 孤岛）、「新建」主按钮、极简文章行 | 有未备份草稿时显现「备份草稿」；远端领先或冲突时顶部显现同步条；点击系列胶囊展开系列导出条 | 卡片九宫格模板、嵌套小卡边框、复杂批量操作勾选栏 |
| `/content/:slug` ([ContentDetailPage.tsx](apps/admin/src/pages/content/ContentDetailPage.tsx), [ContentEditorHeader.tsx](apps/admin/src/pages/content/ContentEditorHeader.tsx)) | 无干扰写作、保存 CAS 草稿并受控上线 | 精简顶栏（返回、`slug`、状态徽章、「发布/更新」主按钮、更多菜单）、标题输入、栏目与系列条、Milkdown Crepe 即时所见即所得 Markdown 画布 | 产生未保存改动时才显现「保存」与「还原」；已上线后显现「分享」；键入 `/` 唤起格式菜单；选中文字浮现格式工具条；键入 `[[` 按实时光标位置唤起 `WikiLinkSuggest`；通过 `···` 菜单切换「源码」直编原始 Markdown/frontmatter；点击「还原」或「删除」弹非阻塞确认 `Dialog` | 静息态常驻版本历史抽屉、重型顶部常驻格式工具栏、无确认的直接删稿/覆写 |
| `/records` ([ActivityStreamPanel.tsx](apps/admin/src/pages/records/ActivityStreamPanel.tsx)) | 一眼排查待跟进反馈、降级/失败问答与未发改动 | 顶部 4 项计数摘要、3 类事件筛选胶囊（访客 / 反馈 / 搜索）、时间线表格与分页 | 点击计数卡直达对应过滤或 `/content`；点击访客事件进入会话详情；无匹配时显示诚实空态 | 进程内噪声日志混入主列表、已退役的候选稿审批队列 |
| `/records/conversations/:id` ([ConversationLogDetailPage.tsx](apps/admin/src/pages/records/ConversationLogDetailPage.tsx)) | 回看完整访客多轮问答、引用归因与降级原因 | 会话元信息、各轮访客提问与回答正文、引用文章跳转、交互事件列表、「删除此对话」危险按钮 | 点击「删除此对话」弹非阻塞 `Dialog` 确认；删除受阻时就地显示错误码 | 脱敏前的原始网络/IP 密钥、绕过确认的一键物理删库 |
| `/settings` ([SettingsPage.tsx](apps/admin/src/pages/settings/SettingsPage.tsx)) | 低频系统配置、配额管控、导入导出与运行诊断 | 5 组原生 `<details>` 折叠项（模型连接、访客额度、内容导入导出、站主密码、运行诊断与日志） | 按需展开对应手风琴或 URL `#hash` 直达；[GuestQuotaPanel.tsx](apps/admin/src/pages/settings/GuestQuotaPanel.tsx) 手改即锁定 `data-user-dirty`；清空额度/覆盖导入弹 `Dialog` 确认；[RuntimeLogStreamPanel.tsx](apps/admin/src/pages/records/RuntimeLogStreamPanel.tsx) 仅在离底时显现「回到底部」 | 首屏全展开的长表单墙、常驻「自动滚动：开/关」手动开关、工程黑话静态副标题 |
| 全局 `CommandPalette` ([CommandPalette.tsx](apps/admin/src/components/CommandPalette.tsx)) | `⌘K` 快速跳转系统页与任意文章 | 搜索输入框与默认前 12 条可达入口列表 | 键入实时过滤；上下键切换高亮；500ms IME 护栏保护中文输入回车不误跳转 | 触发高危 L3 变更的快捷指令 |

---

## 2. Harness 全量动作 L0–L4 盘点

| 授权等级 | 触及动因 | 交互动作 / 系统承受职责 | 绑定路由、后端接口与前端出口（全量） | 授权凭证、UI 闸门与后端 Fail-Closed 语义 |
| :--- | :--- | :--- | :--- | :--- |
| `L0` 系统静默承受 | 无新增三界风险（`0 Token`） | 本地全文搜索、主题配色切换、链接与代码复制；500ms WebKit IME 防误发与 `40px + 150ms` 自动贴底引脚；手改脏输入 `data-user-dirty` 硬锁；服务端只读查询、AI 不可用时降级为确定性规则/检索输出；UI 交互回合 `0600` 脱敏写盘 | 前端：[OmniBarModal.tsx](apps/web/src/components/ui/OmniBarModal.tsx)、[PostsPage.tsx](apps/web/src/pages/PostsPage.tsx)、[GuestQuotaPanel.tsx](apps/admin/src/pages/settings/GuestQuotaPanel.tsx)、[RuntimeLogStreamPanel.tsx](apps/admin/src/pages/records/RuntimeLogStreamPanel.tsx)；后端：`GET /health`、`GET /graph`、`GET /graph/health`、`GET /intake/config`、`GET /assistant/placements/:p/:s`、`GET /assistant/conversations/:p/:s`、`POST /assistant/events`、`POST /search-events`、`POST /admin/events`、`POST /ops/runtime/ui-events`、`GET /ops/*`、`GET /admin/content/*`；日志：[ux-episode-log.ts](apps/api/src/observability/ux-episode-log.ts) | 零弹窗、`0 Token`；后台轮询带 `X-Walker-Background: 1` 不刷脏输入；`ux-episode-log.ts` fail-open 写 `WALKER_UX_EPISODE_LOG_PATH`（`0o600` 权限、5 MiB 封顶、只留白名单字段） |
| `L1` 手势隐式单次授权 | 单次只读探测或可随时中断的对话生成 | 访客点「赞」、提交读后反馈、在回邮卡/提问台/搜索问答发起提问与流式追问、按 `Esc` 或点「停止」中止生成、确认消息收到；站主执行模型连通性只读测试、拉取远端 Git、触发线上发布核验/对账 | 前端：[AskPostcard.tsx](apps/web/src/components/paper/AskPostcard.tsx)、[ToolsPage.tsx](apps/web/src/pages/ToolsPage.tsx)、[ArticleEnd.tsx](apps/web/src/components/article/ArticleEnd.tsx)、[ModelConfigPanel.tsx](apps/admin/src/pages/settings/ModelConfigPanel.tsx)、[ContentEditorHeader.tsx](apps/admin/src/pages/content/ContentEditorHeader.tsx)；后端：`GET/POST /likes`、`POST /content-feedback`、`POST /intake`、`POST /intake/stream`、`POST /assistant`、`POST /assistant/stream`、`POST /assistant/conversations/:p/:s/stop`、`POST /assistant/messages/:messageId/ack`、`POST /ops/model-config/test`、`GET /admin/content/sync/status`、`POST /admin/content/sync/pull`、`POST /admin/content/release/:id/verify`、`POST /admin/content/release/:id/reconcile` | 单次点击即授权，不弹确认框；`/stop` 通过进程内 `AbortController` 立即中止在途生成（`<= 200ms` 释放 UI 控件）；公开表单用 `noValidate` 就地缺项引导取代浏览器气泡 |
| `L2` 预填作用域风险签批 | Token 消耗 · 站内状态写入 · 对外公开推送 | 管理员登录鉴权；带 `expectedHash` CAS 锁保存文章草稿；创建/调整系列；预填可选修订说明并执行上线发布/更新（推送 GitHub 触发 Vercel 构建）；记录社交分发或打开 X 分享意图；备份草稿到远端；修改访客额度上限；保存模型提供方与协议；`dryRun` 预检后执行「同名跳过 (`skip`)」导入 | 前端：[SessionGate.tsx](apps/admin/src/app/SessionGate.tsx)、[ContentDetailPage.tsx](apps/admin/src/pages/content/ContentDetailPage.tsx)、[ContentEditorHeader.tsx](apps/admin/src/pages/content/ContentEditorHeader.tsx)、[ModelConfigPanel.tsx](apps/admin/src/pages/settings/ModelConfigPanel.tsx)、[GuestQuotaPanel.tsx](apps/admin/src/pages/settings/GuestQuotaPanel.tsx)、[ContentBackupPanel.tsx](apps/admin/src/pages/settings/ContentBackupPanel.tsx)；后端：`PUT /admin/content/:slug`、`POST /admin/content/series`、`POST /admin/content/release/prepare`、`POST /admin/content/release`、`POST /admin/content/:slug/social-shares`、`POST /admin/content/sync/backup-drafts`、`PUT /ops/guest-quota`、`PUT /ops/model-config`、`POST /admin/content/import` (`conflictPolicy: 'skip'`) | 凭 Basic Token (`WALKER_ADMIN_TOKEN`)、`expectedHash` 乐观锁与发布单 `releaseId` 放行；所有管理端写入强制经过 [admin-request-log.middleware.ts](apps/api/src/auth/admin-request-log.middleware.ts)（写不进审计表返回 503 拒绝执行）；表单缺项按 `noValidate` 聚焦首个错误域 |
| `L3` 高危不可逆显式确认 | 破坏性清空、覆盖、下架或密码替换 | 清空全部访客已用额度；永久删除访客会话与关联日志；删除文章（含触发网站下架）或「还原」放弃本地未保存草稿；删除历史版本标签；执行「同名覆盖 (`overwrite`)」内容导入；修改站主管理密码；取消发布单 | 前端：[GuestQuotaPanel.tsx](apps/admin/src/pages/settings/GuestQuotaPanel.tsx)、[ConversationLogDetailPage.tsx](apps/admin/src/pages/records/ConversationLogDetailPage.tsx)、[ContentDetailPage.tsx](apps/admin/src/pages/content/ContentDetailPage.tsx)、[ContentBackupPanel.tsx](apps/admin/src/pages/settings/ContentBackupPanel.tsx)、[SettingsPage.tsx](apps/admin/src/pages/settings/SettingsPage.tsx)；后端：`POST /ops/guest-quota/reset`、`DELETE /admin/log-resources/conversations/:conversationId`、`DELETE /admin/content/:slug`、`DELETE /admin/content/:slug/history/:version`、`POST /admin/content/import` (`conflictPolicy: 'overwrite'`)、`PUT /ops/admin-password`、`POST /admin/content/release/:id/cancel` | UI 必须先弹非阻塞 `Dialog` 明示不可逆影响范围再发起请求；`POST /ops/guest-quota/reset` 在 [operations.controller.ts](apps/api/src/operations/operations.controller.ts) 强制校验 `body?.confirm === true`，缺失或非 `true` 服务端 Fail-Closed 抛 `400 validation-error`；`PUT /ops/admin-password` 强制校验 `currentPassword`；导入先 `dryRun: true` 统计覆盖篇数再弹 `Dialog` 放行 |
| `L4` 绝对物理底线 | 防泄密、防自锁、防越界注入与路由漂移 | 即使人工同意也物理阻断：明文 API Key 永不进 Git/SQLite/Prompt/日志；UI 回合日志严格剥离原始 prompt、PII 与密钥且锁定 `0o600`；子进程 `node + args` 直启无 shell（公开输入仅走 stdin）；引用 slug 必须属于 `citable` 集合、`readable=false` 永不入公开索引；跨站写请求与未登记公网路径强制阻断；审计日志不可写时拒绝对外变更 | [fs-model-credential.ts](apps/api/src/adapters/fs-model-credential.ts)、[ux-episode-log.ts](apps/api/src/observability/ux-episode-log.ts)、[observability.controller.ts](apps/api/src/observability/observability.controller.ts)、[assistant-prompt.ts](apps/api/src/adapters/assistant-prompt.ts)、[same-origin.middleware.ts](apps/api/src/auth/same-origin.middleware.ts)、[admin-request-log.middleware.ts](apps/api/src/auth/admin-request-log.middleware.ts)、[public-route-contract.ts](apps/api/src/auth/public-route-contract.ts) | 物理隔离 `DSH_HOME/credentials.env`；`SameOriginMiddleware` 严格校对 `WALKER_PUBLIC_ORIGINS`（跨站写 403）；`PUBLIC_ROUTE_EXCLUSIONS` 与 Caddyfile 1:1 门禁校验；`ux-episode-log.ts` 白名单过滤所有未知属性与超长载荷 |

---

## 3. 系统交互与动作流向图

```mermaid
flowchart TD
    subgraph S1["1. 用户自然微行为层"]
        U_ACT["微行为触发: 点击入口 / 键入检索 / 手改数值 / 寄出回邮卡"]
        U_ABORT["人工急停: Esc / 停止生成 / 取消弹窗"]
    end
    subgraph S2["2. Harness 内系统静默承受层 (L0 · 0 Token · L4 底线)"]
        S_IME["500ms WebKit IME 防误发 & 40px+150ms 贴底引脚"]
        S_DIRTY["手改脏值硬锁 data-user-dirty & noValidate 就地聚焦"]
        S_FLOOR["L4 物理底线: 同源 CSRF / 凭据隔离 / 0600 脱敏日志 / citable 校验"]
    end
    subgraph S3["3. 三界风险授权闸门 (L1 / L2 / L3)"]
        G_L1["L1 手势单次授权: 问答流 / 点赞 / 只读探测"]
        G_L2["L2 预填签批: expectedHash 保存 / 发布上线 / 模型与额度写入"]
        G_L3["L3 显式确认: 非阻塞 Dialog + 服务端 confirm===true Fail-Closed"]
    end
    subgraph S4["4. 受控执行与毫秒级无损回退"]
        EXEC_OK["凭有效凭证与审计落盘执行 -> 局部状态刷新"]
        FALLBACK["<= 200ms AbortController 释放控件 -> 保留草稿并无感降级规则/检索"]
    end
    U_ACT --> S_IME --> S_DIRTY --> S_FLOOR
    S_FLOOR -->|"L0 本地消化/埋点"| EXEC_OK
    S_FLOOR -->|"L1 只读或流式问答"| G_L1
    S_FLOOR -->|"L2 作用域写操作"| G_L2
    S_FLOOR -->|"L3 不可逆清空/覆盖/删除"| G_L3
    G_L1 -->|"手势放行"| EXEC_OK
    G_L2 -->|"通过 CAS 与审计"| EXEC_OK
    G_L3 -->|"显式 confirm: true"| EXEC_OK
    G_L1 -->|"超时或 AI 不可用"| FALLBACK
    G_L3 -->|"缺少 confirm 或取消"| FALLBACK
    U_ABORT --> FALLBACK
```

---

## 4. 否决墓碑表（Anti-Pattern Tombstones · 防回退硬禁令）

> 新会话修改前端或 API 前必读：以下 6 条反模式经系统证伪并已清除，除非第 5 节对应假设被真实交互日志推翻，严禁回退复辟。`ux_e2e.py audit <url> --ledger INTERACTION_LEDGER.md` 将直接对第四列执行机器断言。

| 墓碑编号 | 已否决反模式（禁止回退） | 认知损耗根因 | 机器断言 (`rule:selector`) |
| :--- | :--- | :--- | :--- |
| `TB-01` | 卡片套小卡与指标格双层边框叠压（`.panel .metric` 边框套边框） | 多层边框与阴影叠压制造后台模板压迫感，分散唯一行动焦点 | `borderless_shell:.metrics>.metric,.metrics-grid>.metric,.article-assistant` |
| `TB-02` | 静息态裸露常驻教程副标题、成员下拉壳或手动「自动滚动」开关 | 在人未发起动作前征收阅读税与无效开关税 | `rest_hidden:.assistant-empty>.meta,.article-assistant-update,.article-assistant-member-picker` |
| `TB-03` | 静息态将主发送/提交按钮设为 `disabled` 死锁 | 置灰按钮切断点击反馈链路，用户无法通过点击触发就地缺项引导 | `primary_enabled:.postcard-send,.ask-send-btn,.assistant-send,.btn-primary` |
| `TB-04` | 带有自定义校验与按需指引的表单漏写 `novalidate` | 浏览器原生气泡会截胡提交事件，导致 `aria-invalid` 与首项聚焦失效 | `form_novalidate:form.postcard-face,form.ask-composer,form.agent-editor,form.access-card,form.inline-popover-form,form.stack` |
| `TB-05` | 单闭合输入容器内嵌套带独立外框的子按钮（双闭合边框） | 内外双描边破坏光学层级与单笔边界直觉 | `single_stroke_border:.postcard-face,.ask-composer,.omnibar-dialog` |
| `TB-06` | 后台轮询或 query refetch 强行覆写用户正在手改的配额输入框 | 用户刚键入的数字被后台刷新覆写，剥夺人对界面的绝对控制权 | `dirty_input_pinned:#guest-quota-input` |

---

## 5. 体验假设与数据翻案阈值（Hypotheses & Thresholds）

> 迭代依据：`ux_e2e.py log <episodes.jsonl> --ledger INTERACTION_LEDGER.md` 自动解析第五列并与脱敏回合日志对账。样本未达下限或指标未越界时判定 `HOLD`；越界时判定 `FALSIFIED` 后方可定向调整。

| 假设编号 | 当前极简决策与假设 | 观测指标 | 保持现状条件 | 允许翻案阈值 |
| :--- | :--- | :--- | :--- | :--- |
| `HYP-01` | 首页与 `/tools` 静息态保持单点聚焦、收起次级配置与静态教程 | 静息态直穿次级区率 `fast_pierce_rate` | `< 0.40` 或样本 `< 5` | `fast_pierce_rate >= 0.40 (min_episodes=5)` |
| `HYP-02` | 站内问答采用本地 0ms 搜索优先与单常驻 `dsh` 直拉默认链路，异常时无感降级规则兜底 | 默认链路未响应降级率 `scheme_fallback_rate` | `< 0.50` 或尝试 `< 4` | `scheme_fallback_rate >= 0.50 (min_attempts=4)` |
| `HYP-03` | 表单弃用原生气泡改为 `noValidate` 就地缺项提示，高危写操作统一 L3 非阻塞 `Dialog` 确认 | 触发引导/确认后纯交互放弃率 `ui_abandon_rate` | `< 0.40` 或触发 `< 4` | `ui_abandon_rate >= 0.40 (min_triggers=4)` |
| `HYP-04` | 运行日志流与对话流用 `40px + 150ms` 自动贴底引脚替代常驻「自动滚动」开关 | 重复手动切换次数 `repeat_manual_count` | `< 3` 或样本 `< 5` | `repeat_manual_count >= 3 (min_episodes=5)` |
| `HYP-05` | 取消静息态主行动按钮 `disabled` 锁死与伪可点元素，点击即可触发真实响应或就地校验 | 死点击次数 `dead_click_count` | `< 2` 或样本 `< 5` | `dead_click_count >= 2 (min_episodes=5)` |
