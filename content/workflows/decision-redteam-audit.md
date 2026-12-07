---
packSpec: "0.1"
id: "decision-redteam-audit"
version: "1.0.0"
title: "决策证据矩阵反证红队核查"
scenario: "decision-audit"
summary: "在独立冷启会话中直接消费上游证据矩阵并对照原始本地资料反向抽查，标记无原文支撑的暗中推论与被掩盖冲突，输出 2 分钟人类终局核对清单。"
minModelTier: "flash"
cleanSessionRequired: true
updatedAt: "2026-12-07T06:00:00Z"

capabilities:
  fsMode: "workspace-write"
  readGlobs:
    - "./outputs/decisions/evidence-matrix.md"
    - "./inputs/sources/*.md"
  writeDir: "./outputs/decisions/"
  network: "none"
  allowedDomains: []
  shell: false

ioContract:
  immutableInputs: true
  onMissingInput: "halt_and_report"
  inputs:
    - name: "evidence-matrix"
      path: "./outputs/decisions/evidence-matrix.md"
      format: "markdown"
      required: true
      description: "上游模块（如 evidence-matrix-from-sources）生成的结构化证据对照矩阵"
    - name: "sources"
      path: "./inputs/sources/*.md"
      format: "markdown"
      required: true
      minFiles: 2
      description: "用于反向回溯取证的原始本地资料目录"
  outputs:
    - name: "redteam-review"
      path: "./outputs/decisions/redteam-review.md"
      format: "markdown"
      schemaHint: "包含：核查范围与状态摘要、逐条反证核验表、暗中推论与遗漏冲突清单、2 分钟人类终局核对清单与放行条件"
---

# 决策证据矩阵反证红队核查

## 1. 适用边界与禁区

- **适用场景**：已通过上游模块（如 `evidence-matrix-from-sources`）或其他兼容工具生成 `./outputs/decisions/evidence-matrix.md`，在人拍板之前需要第二双“唱反调的眼睛”逐条回查原文，专门抓出暗中推论、张冠李戴、锚点失实与被抹平的限制条款。
- **明确禁区**：
  - 不替代上游模块从零生成选型矩阵；若上游产物缺失或上游已标记 `HALTED_MISSING_INPUT`，本模块必须停机而非越权代写结论；
  - 不用于联网求证或执行外部命令（强制 `network: "none"` 与 `shell: false`）；
  - 严禁在输入或核查报告中夹带明文密钥、私钥、账号密码等敏感凭据。
- **权限与安全红线**：
  - 仅读取 `./outputs/decisions/evidence-matrix.md` 与 `./inputs/sources/*.md`，严禁越界读取工作区外文件或跟随软链接；
  - 严格遵守 `immutableInputs: true`：严禁修改 `./inputs/sources/*.md`，也严禁原地改动 `./outputs/decisions/evidence-matrix.md`；
  - 唯一允许写入路径为 `./outputs/decisions/redteam-review.md`。

## 2. 本地文件 I/O 契约

本模块通过纯本地文件与上游模块构成 Unix 管道串联：

```text
evidence-matrix-from-sources  ──▶  ./outputs/decisions/evidence-matrix.md  ──▶  decision-redteam-audit
                                                                                      │
./inputs/sources/*.md (只读) ─────────────────────────────────────────────────────────┘
                                                                                      ▼
                                                                   ./outputs/decisions/redteam-review.md
```

- **上游零粘合对接**：无需人工复制粘贴或改写 `./outputs/decisions/evidence-matrix.md`；在独立新会话中直接启动本模块即可消费上游产物。
- **输入不可变**：上游证据矩阵和全部原始资料均按只读处理，反证结果全部沉淀在独立的 `./outputs/decisions/redteam-review.md`。

## 3. 可执行任务指令

请在与上游完全隔离的**全新冷启会话**中严格按以下步骤执行，保持怀疑与反证立场：

1. **输入预检与缺件停机（Fail-Closed）**
   - 检查 `./outputs/decisions/evidence-matrix.md` 是否存在且非空，并检查 `./inputs/sources/*.md` 是否至少存在 2 份非空文件。
   - 若上游文件缺失、原始资料不足 2 份、或上游证据矩阵明确标明 `HALTED_MISSING_INPUT`，**立刻停机，严禁代做决策或补写未给材料的推断**；将停机原因与缺件明细写入 `./outputs/decisions/redteam-review.md`（标记 `HALTED_MISSING_INPUT`）并向用户报告后结束。

2. **只读保护**
   - 严禁修改 `./outputs/decisions/evidence-matrix.md` 与 `./inputs/sources/*.md` 中的任意字节；只写入 `./outputs/decisions/redteam-review.md`。

3. **逐条反向抽查与定级**
   - 读取上游矩阵中每一条编号结论（`C1`、`C2`…）及其「有条件建议」，逐条回到 `./inputs/sources/*.md` 对应文件核对原文。
   - 对每条结论给出以下四档之一，并注明反证原文锚点（`文件名 :: 小节或行号 :: 关键原文`）：
     - `已证实`：原文直接支持该结论，且适用范围、时间与对象完全一致；
     - `暗中推论`：原文仅覆盖部分前提，上游擅自外推了未写明的能力、价格或通用性；
     - `冲突被掩盖`：另一份原始资料存在相反记录、版本差异或例外限制，但上游未并列披露；
     - `锚点失实`：引用的文件或段落不存在，或原文意思与上游表述不符。

4. **遗漏反查（反向扫雷）**
   - 脱离上游矩阵框架，通读全部 `./inputs/sources/*.md`，专门搜寻上游忽略的负面条件：有效期截止、地域限制、附加费用、前置依赖、兼容上限或免责条款。

5. **按固定结构落盘 `./outputs/decisions/redteam-review.md`**
   - 文件必须包含以下 4 个二级标题：
     - `## 核查范围与状态摘要`（状态 `COMPLETED` 或 `HALTED_MISSING_INPUT`、已核查结论总数与四档分布统计）
     - `## 逐条反证核验表`（列含：`结论编号`、`上游主张摘要`、`反证定级`、`原文复核锚点与偏差说明`）
     - `## 暗中推论与遗漏冲突清单`（按严重程度列出必须修正或补证的条目；若全部证实则显式写「未检出暗中推论或遗漏冲突」）
     - `## 2 分钟人类终局核对清单与放行条件`（提炼 2–5 个最具决定性的具体核对问题，每条附对应原文文件路径，并给出明确放行条件：`可放行` / `退回补证` / `暂缓决策`）

## 4. 脱敏试跑基线与人工验收清单

### 最小脱敏基线示例

- **上游输入片段**：`./outputs/decisions/evidence-matrix.md` 中 `C3` 写「Tool A 永久免费支持团队协作（锚点 `tool-a.md :: L2`）」。
- **原始资料片段**：`./inputs/sources/tool-a.md` L2 原文为「Tool A 个人离线版免费；团队云同步需按席位订阅（2026-11）」。
- **预期反证输出片段（`./outputs/decisions/redteam-review.md`）**：

```markdown
## 逐条反证核验表
| 结论编号 | 上游主张摘要 | 反证定级 | 原文复核锚点与偏差说明 |
| :--- | :--- | :--- | :--- |
| C3 | Tool A 永久免费支持团队协作 | 暗中推论 | `tool-a.md :: L2 :: 个人离线版免费；团队云同步需按席位订阅` — 上游把个人版免费外推到了团队协作 |

## 2 分钟人类终局核对清单与放行条件
- 放行结论: 退回补证（存在 1 条高危暗中推论）
- 优先人工确认: 打开 `tool-a.md` 第 2 行，确认本次决策是个人离线使用还是团队协作。
```

### 人类终局验收清单

- [ ] 确认 `./inputs/sources/` 与 `./outputs/decisions/evidence-matrix.md` 在反证执行前后字节完全未变。
- [ ] 对 `./outputs/decisions/redteam-review.md` 标出的每一条「暗中推论」「冲突被掩盖」或「锚点失实」，亲自打开对应原文文件核对是否属实。
- [ ] 结合「2 分钟人类终局核对清单」自主作出最终拍板（放行、补查新资料，或中止方案），不由模型代为执行外部动作。
- [ ] 确认核查报告中不存在编造的外部链接或脱离 `./inputs/sources/` 的未声明事实。
