---
status: active
type: map
title: 文档全局索引
last_verified: 2026-09-25
ssot: false
applies_to: [web, admin, api, agent, shared]
---

# 文档

> **2026-09-25 本地进度**：F01–F18、R01–R33、V01–V24 与 C01–C05 已通过本地验收，下一项 C06 为文章编辑、差异与预览；C02 已迁移候选/发布表，C03 完成文件 CAS，C04 完成候选写入意图/审计和 apply/reconcile 恢复，C05 让人工保存经过鉴权、CAS、审计且不再自动重建公共投影。候选原文仓储和新发布链仍未接通。V23 readiness 要求真实 SDK 运行隔离证据，目前未配置报告而保持 blocked。详见根 [to-do.md](../to-do.md) 与 [V15–V24/C01–C05 验收记录](../to-do.md#10-执行实录与接续规则)。

> **2026-09-21 管理界面清空是重构过渡态**：下一日已恢复新 Admin 框架；现行页面、能力和验收状态以根 `to-do.md` 与 [架构图面](ARCHITECTURE.md) 为准。

**现行核心文档（只读这些）：**

| 文件 | 用途 |
|------|------|
| 根 [`PLAN.md`](../PLAN.md) | **主执行计划**（北极星 · 宪法 · 主线排期 · 冻结条款） |
| 根 [`to-do.md`](../to-do.md) | **新后台原子执行清单**（任务进度唯一真相源） |
| 根 [`README.md`](../README.md) | 安装与三端启动 |
| 根 [`AGENTS.md`](../AGENTS.md) | **Agent 常驻指令与工程约定**（栈 / 命令 / 部署须知） |
| [`ARCHITECTURE.md`](./ARCHITECTURE.md) | **系统架构权威图面** |
| [`PRODUCT.md`](./PRODUCT.md) | **产品权威与红线** |
| [`ENGINEERING.md`](./ENGINEERING.md) | **工程规范**（分层、命名、部署、切流就绪） |
| [`STATUS.md`](./STATUS.md) | **生产状态**（生产探针与时钟） |

**专项规格与分类目录：**

- **接口契约 `api/`**：[`api/README.md`](./api/README.md)（Nest API 契约）、[`api/INTEGRATION.md`](./api/INTEGRATION.md)（联调手册）
- **业务需求与技术方案 `specs/`**：
  - [`specs/PRD-AGENT-OPERATIONS.md`](./specs/PRD-AGENT-OPERATIONS.md)
  - [`specs/TECH-DESIGN-AGENT-OPERATIONS.md`](./specs/TECH-DESIGN-AGENT-OPERATIONS.md)
  - [`specs/RESEARCH-AGENT-OPS-OPEN-SOURCE.md`](./specs/RESEARCH-AGENT-OPS-OPEN-SOURCE.md)
  - [`specs/ARCHITECTURE-AGENT-RUNTIME.md`](./specs/ARCHITECTURE-AGENT-RUNTIME.md)
  - [`specs/PRD-SITE-ASSISTANT.md`](./specs/PRD-SITE-ASSISTANT.md)
  - [`specs/PRD-KNOWLEDGE-GRAPH.md`](./specs/PRD-KNOWLEDGE-GRAPH.md)
  - [`specs/PRD-CODE-GRAPH.md`](./specs/PRD-CODE-GRAPH.md)
  - [`specs/CONTENT-SYNC-LIFECYCLE-CONTRACT.md`](./specs/CONTENT-SYNC-LIFECYCLE-CONTRACT.md)

冲突时：**代码 + `api/README` + PRODUCT/ENGINEERING/STATUS + `AGENTS.md`**。近端行为以 PRODUCT 为准。历史归档与早期里程碑验收证据已收口于 Git 历史（仅保留 `evidence/runtime-probe.json` 供部署门禁）。
**禁止**把 `archive/api-astro-era` 或已归档 TODO 当现行待办。
