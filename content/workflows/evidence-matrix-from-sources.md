---
packSpec: "0.1"
id: "evidence-matrix-from-sources"
version: "1.0.0"
title: "多信源证据矩阵与缺件核查"
scenario: "decision-audit"
summary: "在全新冷启会话中读取本地硬条件与多份原始脏资料，生成可回原文锚点定位的证据对照矩阵；缺件或冲突时诚实停机并标出证据缺口。"
minModelTier: "flash"
cleanSessionRequired: true
updatedAt: "2026-12-07T06:00:00Z"

capabilities:
  fsMode: "workspace-write"
  readGlobs:
    - "./inputs/criteria.md"
    - "./inputs/sources/*.md"
  writeDir: "./outputs/decisions/"
  network: "none"
  allowedDomains: []
  shell: false

ioContract:
  immutableInputs: true
  onMissingInput: "halt_and_report"
  inputs:
    - name: "criteria"
      path: "./inputs/criteria.md"
      format: "markdown"
      required: true
      description: "待做决定、备选对象清单与不可妥协的硬条件"
    - name: "sources"
      path: "./inputs/sources/*.md"
      format: "markdown"
      required: true
      minFiles: 2
      description: "至少两份带出处链接或摘录日期的原始公开/脱敏本地资料"
  outputs:
    - name: "evidence-matrix"
      path: "./outputs/decisions/evidence-matrix.md"
      format: "markdown"
      schemaHint: "包含：元信息与输入清单、硬条件证据对照表（带编号与原文锚点）、原文冲突点与适用条件辨析、证据缺口与停机结论、有条件建议与下一步"
      pipeCompatibleWith:
        - "decision-redteam-audit"
---

# 多信源证据矩阵与缺件核查

## 1. 适用边界与禁区

- **适用场景**：面临明确选型或方案取舍（例如软件选型、服务套餐对比、政策条款核对、方案评审），手头已有至少 2 份原始网页摘录或本地文档，需要把零散脏材料压缩成可逐条回溯原文的硬条件对照表。
- **明确禁区**：
  - 不适用于医疗诊断、法律裁定、高风险金融交易等不可逆专业签字场景；
  - 不用于实时联网抓取（本工作流强制 `network: "none"` 与 `shell: false`，所有材料须提前放进本地工作区）；
  - 严禁向 `./inputs/` 放入明文密码、API 密钥、私钥、验证码或未脱敏的敏感个人隐私记录。
- **权限与安全红线**：
  - 只读访问 `./inputs/criteria.md` 与 `./inputs/sources/*.md`，严禁读取工作区之外的路径或跟随符号链接；
  - 严禁修改、覆写或删除 `./inputs/` 下的任何原始文件（`immutableInputs: true`）；
  - 唯一允许写入路径为 `./outputs/decisions/evidence-matrix.md`。

## 2. 本地文件 I/O 契约

在当前工作区目录中提前准备好以下文件结构：

```text
.
├── inputs/
│   ├── criteria.md          # 必填：待做决定、候选对象与不可妥协的硬条件
│   └── sources/
│       ├── source-a.md      # 必填：至少 2 份原始资料，建议标明来源 URL 与摘录日期
│       └── source-b.md
└── outputs/
    └── decisions/
        └── evidence-matrix.md   # 本模块产出（可直接喂给下游 decision-redteam-audit）
```

- **不可变输入**：`./inputs/` 目录下的文件在整个运行前后必须保持字节完全一致。
- **Unix 管道串联**：产出文件 `./outputs/decisions/evidence-matrix.md` 使用固定五段结构并为每条结论分配唯一编号（`C1`、`C2`…），可直接作为下游模块 `decision-redteam-audit` 的输入文件，无需人工改写格式。

## 3. 可执行任务指令

请在**全新冷启会话（无历史对话上下文）**中严格按以下步骤执行，禁止客套寒暄：

1. **输入预检与缺件停机（Fail-Closed）**
   - 检查 `./inputs/criteria.md` 是否存在且非空，并列出 `./inputs/sources/*.md` 匹配到的全部文件。
   - 若出现以下任意情况，**立刻停机，严禁凭记忆或常识补全缺失资料、严禁给出最终选型结论**：
     - `./inputs/criteria.md` 不存在、为空，或未写明待做决定与硬条件；
     - `./inputs/sources/*.md` 少于 2 份有效非空文件；
     - `./inputs/criteria.md` 明确点名依赖某份资料或某个候选对象，但 `./inputs/sources/` 中找不到对应材料。
   - 触发停机时，将「实际读到的文件清单」「缺失的具体文件或条件」及「缺件对本次决定的影响」写入 `./outputs/decisions/evidence-matrix.md` 的第 4 节（状态标记为 `HALTED_MISSING_INPUT`），并在对话中直接报告缺件项后结束。

2. **只读边界与反编造纪律**
   - 仅依据当前工作区 `./inputs/` 内的文本内容作判断；严禁引用上一轮对话、模型预训练记忆或未提供文档中的参数、价格、日期或条款。
   - 严禁修改 `./inputs/` 下任何文件；仅创建或覆盖 `./outputs/decisions/evidence-matrix.md`。

3. **先辨适用条件，再判信息冲突**
   - 提取 `./inputs/criteria.md` 中的全部硬条件，逐一在 `./inputs/sources/*.md` 中检索直接证据。
   - 若多份资料对同一指标给出不同数值或结论，必须先核对各自的**适用对象、版本号、地区、套餐档位与摘录日期**是否一致。
   - 若确认存在真实冲突或版本漂移，不得替用户拍板覆盖其中一方，必须在「原文冲突点与适用条件辨析」中并列列出双方原文锚点与前提差异。

4. **原位溯源标注要求**
   - 每条有效结论必须分配顺序编号（`C1`、`C2`、`C3`…），并附精确锚点格式：`文件名 :: 小节或行号 :: 原文关键摘录（≤30字）`。
   - 凡原文未覆盖的硬条件，一律填写「证据不足（原文未提及）」，严禁留空或做合理猜测。

5. **按固定契约落盘 `./outputs/decisions/evidence-matrix.md`**
   - 文件必须依次包含以下 5 个二级标题：
     - `## 元信息与输入清单`（记录状态 `COMPLETED` 或 `HALTED_MISSING_INPUT`、输入文件路径清单、硬条件条数）
     - `## 硬条件证据对照表`（Markdown 表格，列含：`编号`、`硬条件`、`候选方案`、`核查结论`、`原文锚点`）
     - `## 原文冲突点与适用条件辨析`（列出每处冲突的适用前提差异与双方锚点；无冲突则显式写「未发现实质冲突」）
     - `## 证据缺口与停机结论`（列出尚未被原文证实的条件、缺件清单及其对决策的阻塞程度）
     - `## 有条件建议与下一步`（仅在无阻塞缺件时给出有条件建议；若证据不足以定案，指出最值得先补查的 1 项具体事实）

## 4. 脱敏试跑基线与人工验收清单

### 最小脱敏基线示例

- **输入样例**：
  - `./inputs/criteria.md`：决定「为离线静态博客选择本地预览服务」，硬条件「1. 零云端登录依赖；2. 支持自定义 UTF-8 响应头」。
  - `./inputs/sources/tool-a.md`：摘录「Tool A v2.1 本地 CLI 启动，无需账号，支持配置文件声明 `Content-Type` 响应头（2026-11 摘录）」。
  - `./inputs/sources/tool-b.md`：摘录「Tool B v1.4 免登录运行，但文档未提及自定义 HTTP 响应头能力（2026-11 摘录）」。
- **预期输出片段（`./outputs/decisions/evidence-matrix.md`）**：

```markdown
## 元信息与输入清单
- 状态: COMPLETED
- 输入文件: `./inputs/criteria.md`, `./inputs/sources/tool-a.md`, `./inputs/sources/tool-b.md`

## 硬条件证据对照表
| 编号 | 硬条件 | 候选方案 | 核查结论 | 原文锚点 |
| :--- | :--- | :--- | :--- | :--- |
| C1 | 零云端登录依赖 | Tool A | 满足 | `tool-a.md :: L1 :: 本地 CLI 启动，无需账号` |
| C2 | 支持自定义 UTF-8 响应头 | Tool B | 证据不足（原文未提及） | `tool-b.md :: L1 :: 文档未提及自定义 HTTP 响应头能力` |
```

### 人类终局验收清单

- [ ] 核对 `./inputs/` 目录下所有原始文件的修改时间或哈希值，确认无任何输入被改动。
- [ ] 从 `./outputs/decisions/evidence-matrix.md` 随机抽查至少 2 条核心结论（如 `C1`、`C2`），回到对应原文文件名与行号确认摘录真实存在且未歪曲适用前提。
- [ ] 检查「证据缺口与停机结论」与「原文冲突点与适用条件辨析」，确认所有未在原文出现的指标都诚实标为「证据不足」，且冲突点未被模型擅自抹平。
- [ ] 若准备进入反证阶段，确认 `./outputs/decisions/evidence-matrix.md` 已落盘且可不经手工改写直接交由 `decision-redteam-audit` 消费。
