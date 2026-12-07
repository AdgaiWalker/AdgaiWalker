---
packSpec: "0.1"
id: "periodic-source-watch"
version: "1.0.0"
title: "周期信源前后快照实质变更巡检"
scenario: "periodic-watch"
summary: "在全新冷启会话中对比本机前后两期信源快照的实质变更（条款、价格、能力与破坏性变动），给出是否需要人工介入的明确判定；绝不凭记忆脑补旧版，缺件时诚实停机。"
minModelTier: "flash"
cleanSessionRequired: true
updatedAt: "2026-12-07T14:30:00Z"

capabilities:
  fsMode: "workspace-write"
  readGlobs:
    - "./inputs/watch-list.md"
    - "./inputs/snapshots/*.md"
  writeDir: "./outputs/watch/"
  network: "none"
  allowedDomains: []
  shell: false

ioContract:
  immutableInputs: true
  onMissingInput: "halt_and_report"
  inputs:
    - name: "watch-list"
      path: "./inputs/watch-list.md"
      format: "markdown"
      required: true
      description: "监控对象清单、重点关注的实质变更维度与人工介入阈值"
    - name: "snapshots"
      path: "./inputs/snapshots/*.md"
      format: "markdown"
      required: true
      minFiles: 2
      description: "带采集日期与基线/当期标识的前后两期本机信源快照（至少 2 份）"
  outputs:
    - name: "delta-report"
      path: "./outputs/watch/delta-report.md"
      format: "markdown"
      schemaHint: "包含：巡检基线与状态摘要、实质变更对照表（旧版锚点 vs 新版锚点）、忽略的纯排版变动、是否需要人工介入判定及最小下一步"
      pipeCompatibleWith:
        - "evidence-matrix-from-sources"
---

# 周期信源前后快照实质变更巡检

## 1. 适用边界与禁区

- **适用场景**：周期性跟踪已采纳工具、API 套餐、隐私条款、定价页或开源协议的本地归档快照，通过对比「上期基线快照」与「本期最新快照」，迅速筛出真正影响现有系统的实质变动（涨价、限额缩水、接口废弃、权限扩大、条款变更），忽略无关紧要的营销措辞微调。
- **明确禁区**：
  - 不负责在线抓取目标网页，也不允许凭模型记忆代替缺失的历史基线快照（强制 `network: "none"`、`shell: false`）；
  - 不自动替用户续费、退订、修改生产配置或签署新条款；
  - 严禁在 `./inputs/` 快照中存放明文密码、API 密钥、私钥或个人财务敏感凭证。
- **权限与安全红线**：
  - 只读访问 `./inputs/watch-list.md` 与 `./inputs/snapshots/*.md`，严禁读取工作区之外的路径或跟随符号链接；
  - 严禁修改、覆盖或删除 `./inputs/` 下的历史基线与当期快照（`immutableInputs: true`）；
  - 唯一允许写入路径为 `./outputs/watch/delta-report.md`。

## 2. 本地文件 I/O 契约

在当前工作区目录中按以下结构摆放只读基线与当期快照：

```text
.
├── inputs/
│   ├── watch-list.md                     # 必填：监控对象、敏感维度与人工介入触发规则
│   └── snapshots/
│       ├── service-x-2026-11-01.md       # 必填：旧版基线快照（需含采集日期或版本标识）
│       └── service-x-2026-12-07.md       # 必填：新版当期快照（至少 2 份快照形成对比）
└── outputs/
    └── watch/
        └── delta-report.md               # 本模块产出（高危变更可转入决策矩阵重评）
```

- **不可变输入**：`./inputs/` 目录下的全部文件在巡检前后必须保持字节完全一致。
- **下游管道衔接**：当巡检判定「需要人工介入（重大涨价或破坏性变更）」时，可将 `./outputs/watch/delta-report.md` 与替代方案资料一起放入 `./inputs/sources/`，交由 `evidence-matrix-from-sources` 启动迁移重评。

## 3. 可执行任务指令

请在**全新冷启会话（禁止依赖旧对话或模型预训练记忆中的“历史版本印象”）**中严格按以下步骤执行：

1. **输入预检与状态机边界（Fail-Closed）**
   - 检查 `./inputs/watch-list.md` 是否存在且非空，并列出 `./inputs/snapshots/*.md` 中的全部快照文件。
   - **唯一允许输出 `HALTED_MISSING_INPUT` 的触发条件**：
     - `./inputs/watch-list.md` 不存在、不可读或为空；
     - `./inputs/snapshots/*.md` 少于 `minFiles`（即少于 2 份有效非空快照，无法构成前后期对比）；
     - `./inputs/watch-list.md` 指定的监控对象缺少「旧版基线」或「新版当期」任一期快照文件。
   - 触发停机时，**立刻停机，严禁凭预训练记忆脑补旧版价格、旧版条款或未提供的快照内容**：全文件与对话回复统一标记为 `HALTED_MISSING_INPUT`，将已读到的快照清单与缺失项写入 `./outputs/watch/delta-report.md` 后结束。
   - **快照齐全时的强制状态规则**：只要前后期必需快照均存在且可读，即使两期对比发现 **0 处实质变更**，也必须全程保持 `COMPLETED` 状态（严禁误标 `HALTED_MISSING_INPUT`），并在变更表中显式写明「本期无实质变更，无需人工介入」。

2. **只读保护与严格双锚点取证**
   - 严禁修改 `./inputs/` 下的任何快照或监控清单；仅写入 `./outputs/watch/delta-report.md`。
   - 每一条认定的「实质变更」必须同时给出**旧版基线锚点**与**新版当期锚点**（格式：`文件名 :: 行号或小节 :: ≤30字原文`）；若某条款仅在新版新增或旧版删除，对应另一侧明确标明「旧版快照未出现」或「新版快照已移除」，禁止模糊臆测。

3. **实质变更分类与噪音剥离**
   - 重点识别以下 4 类实质变更并按风险定级（`高危-破坏性` / `中危-需评估` / `低危-仅备案`）：
     - **定价与配额变动**：单价上调、免费额度缩水、计费口径变化、到期自动扣费条款；
     - **条款与隐私边界变动**：数据留存周期、模型训练授权、归属权或单方终止条款变更；
     - **能力与兼容变动**：接口废弃日落时间、必需认证方式变化、运行环境最低版本抬升；
     - **破坏性默认行为变更**：默认开关翻转、限流收紧或导出格式不兼容。
   - 纯文字润色、排版调整、页脚年份更新等不影响使用契约的变动归入「已忽略的纯排版变动」单独简述，不制造告警疲劳。

4. **按固定契约落盘 `./outputs/watch/delta-report.md`**
   - 全文件只允许存在唯一顶层状态（`COMPLETED` 或 `HALTED_MISSING_INPUT`），依次包含以下 4 个二级标题：
     - `## 巡检基线与状态摘要`（首行写明 `- 状态: COMPLETED` 或 `- 状态: HALTED_MISSING_INPUT`、对比的旧版与新版快照路径及采集日期、实质变更总数与分级统计）
     - `## 实质变更对照表`（Markdown 表格，列含：`编号`、`变更维度`、`风险级别`、`旧版基线锚点`、`新版当期锚点`、`对当前使用的影响`）
     - `## 已忽略的纯排版变动`（简述未构成实质影响的文案/格式调整；无则写「无」）
     - `## 人工介入判定与最小下一步`（明确给出三选一结论：`需立即人工介入` / `排期评估` / `无需介入`，仅列出基于已证实变更的 1–3 项具体核对动作）

## 4. 脱敏试跑基线与人工验收清单

### 最小脱敏基线示例

- **输入样例**：
  - `./inputs/watch-list.md`：监控对象「StorageSvc」，高敏维度「免费存储上限、外网流量计费与 API 废弃通知」。
  - `./inputs/snapshots/storagesvc-2026-11-01.md`：「个人免费档含 10 GB 存储与 50 GB/月流量；v1 上传接口持续维护（L1-L2）」。
  - `./inputs/snapshots/storagesvc-2026-12-07.md`：「个人免费档含 5 GB 存储与 50 GB/月流量；v1 上传接口将于 2027-02-01 停用（L1-L2）」。
- **预期输出片段（`./outputs/watch/delta-report.md`）**：

```markdown
## 巡检基线与状态摘要
- 状态: COMPLETED
- 对比快照: `storagesvc-2026-11-01.md` → `storagesvc-2026-12-07.md`
- 实质变更: 共 2 项（高危-破坏性 1 项、中危-需评估 1 项）

## 实质变更对照表
| 编号 | 变更维度 | 风险级别 | 旧版基线锚点 | 新版当期锚点 | 对当前使用的影响 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| D1 | 能力与兼容变动 | 高危-破坏性 | `storagesvc-2026-11-01.md :: L2 :: v1 上传接口持续维护` | `storagesvc-2026-12-07.md :: L2 :: v1 上传接口将于 2027-02-01 停用` | 须在 2027-02-01 前评估接口迁移 |
| D2 | 定价与配额变动 | 中危-需评估 | `storagesvc-2026-11-01.md :: L1 :: 个人免费档含 10 GB 存储` | `storagesvc-2026-12-07.md :: L1 :: 个人免费档含 5 GB 存储` | 免费存储上限减半，需核对当前已用空间 |

## 人工介入判定与最小下一步
- 介入判定: 需立即人工介入（存在 1 项带明确日落日期的破坏性变更 D1）
- 最小下一步: 检查当前项目是否仍调用 v1 上传接口，并核对账户已用存储是否超过 5 GB。
```

### 人类终局验收清单

- [ ] 核对 `./inputs/snapshots/` 下旧版与新版快照的哈希值，确认全部历史存档文件 0 字节被改写。
- [ ] 对照 `./outputs/watch/delta-report.md` 中每一条「高危-破坏性」或「中危-需评估」条目，回查旧版与新版原文锚点，确认不存在模型凭记忆臆测的旧条款或误读数字。
- [ ] 核对「已忽略的纯排版变动」与监控清单 `./inputs/watch-list.md`，确认没有遗漏重要限制条款或日期变更。
- [ ] 根据人工介入判定自行决定是否启动迁移评估或调整配置，不由模型越权执行外部变更。
