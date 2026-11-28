---
status: active
type: contract
title: Admin 极简工作台埋点事件字典（SSOT）
version: v1.0
last_verified: 2026-11-28
ssot: true
applies_to: [admin]
---

# Admin 极简工作台埋点事件字典

> 本文件是 `apps/admin` 所有前端交互统计事件的**唯一真相源（SSOT）**，与 [runtime-monitor.ts](../packages/shared/src/runtime-monitor.ts) 及 [telemetry.ts](../apps/admin/src/api/telemetry.ts) 严格一一对应。
> 服务端业务请求事实复用 `AdminRequestLog`（fail-closed 持久化）；前端交互漏斗先入内存环形缓冲，并经 `POST /ops/runtime/ui-events`（管理鉴权内、白名单校验、带 `x-admin-background-poll: 1` 不污染人工审计、fail-open + `keepalive`）汇总至 API 进程内运行日志与 `api.log`（零 SQLite 迁移）。

## 人机边界交互账本

| 场景模块 | 用户必做动作 | 系统自动消化项 | 事件标识 |
| --- | --- | --- | --- |
| 画布双链输入 | 正文输入 `[[` 后键盘选择或按 `Enter` / `Tab` 补全 | 实时匹配全库标题与 slug、随光标行动态定位浮层、自动闭合 `[[slug]]` 并恢复光标焦点 | `editor.save_completed` |
| 脉络体检抽屉 | 点「选项 → 脉络」，对未成篇词条点「新建此篇」 | 自动汇总入链/出链/单向提醒并隐藏零状态分组；跳列表预填新草稿 slug 且自动清理 URL 参数 | `drawer.opened` |
| 访客回音流（`/records`） | 扫视提问/反馈/搜空词，对搜空词点「去写这篇」 | 剔除机器写日志、归并真实访客提问/反馈/搜空词，跳转写作列表自动预填标题与 slug；支持单条删除对话 | `admin.page_view` |
| 系统诊断与审计（`/settings#runtime`） | 按需展开折叠项查看指标或切换仅看写操作 | 聚合内存实时指标、800 行运行日志与 SQLite 持久 `AdminRequestLog` | `admin.page_view` |

## 事件清单（严格收敛至 8 个）

| 事件名 | 触发时机 | 属性字段 | 用途（回答什么问题） |
|---|---|---|---|
| `admin.page_view` | 进入任一主表面 | `surface: content \| editor \| signals \| settings`, `viewport: desktop \| mobile` | 检验一级入口与移动端真实使用分布（连续 30 天 0 访问即淘汰） |
| `editor.save_completed` | 编辑器保存结束 | `durationMs: number`, `conflict: boolean` | 量化保存耗时与 CAS 409 冲突率 |
| `publish.flow_started` | 打开一键发布浮层 | `slug: string`, `dirty: boolean` | 发布漏斗起点 |
| `publish.flow_completed` | 自动串行 `save→prepare→release` 成功 | `slug: string`, `durationMs: number` | 发布完成率与端到端交互耗时 |
| `publish.flow_abandoned` | 打开发布浮层后取消或失败离开 | `slug: string`, `reason: cancel \| error` | 定位发布摩擦点 |
| `drawer.opened` | 打开文章「选项」滑出抽屉的某个区块 | `section: meta \| graph \| history \| share \| delete` | 检验按需收纳是否合理（若某区块高频打开可评估外置） |
| `ai.silent_degraded` | AI 能力超时/502/未启用，无声降级回手动 UI | `feature: string`, `reason: string` | 验证优雅降级次数与健康度 |
| `app.version_drift_refreshed` | 检测到静态 `/version.json` 与构建 SHA 漂移并点击刷新 | `from: string`, `to: string` | 验证静默版本漂移提示生效 |

## 变更纪律

- 新增或删除任一事件，必须同步更新本表与 [runtime-monitor.ts](../packages/shared/src/runtime-monitor.ts) 白名单；
- 禁止采集文章正文、密码、Token 或访客敏感信息。
