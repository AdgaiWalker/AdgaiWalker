---
packSpec: "0.1"
id: "daily-noise-distiller"
version: "1.0.0"
title: "每日信息流降噪与行动提炼"
scenario: "noise-filter"
summary: "在全新冷启会话中按个人关注清单过滤本地收件箱中的零散笔记与信息流噪音，仅保留有行动价值或认知增量的条目并强制回指原始文件名与行号；必需文件缺失时诚实停机。"
minModelTier: "flash"
cleanSessionRequired: true
updatedAt: "2026-12-07T14:30:00Z"

capabilities:
  fsMode: "workspace-write"
  readGlobs:
    - "./inputs/focus.md"
    - "./inputs/inbox/*.md"
  writeDir: "./outputs/briefs/"
  network: "none"
  allowedDomains: []
  shell: false

ioContract:
  immutableInputs: true
  onMissingInput: "halt_and_report"
  inputs:
    - name: "focus"
      path: "./inputs/focus.md"
      format: "markdown"
      required: true
      description: "当前关注主题、排除噪音规则与个人判断阈值"
    - name: "inbox"
      path: "./inputs/inbox/*.md"
      format: "markdown"
      required: true
      minFiles: 1
      description: "待筛选的本地零散摘录、笔记、群聊整理或信息流快照（至少 1 份）"
  outputs:
    - name: "daily-distill"
      path: "./outputs/briefs/daily-distill.md"
      format: "markdown"
      schemaHint: "包含：筛选范围与状态摘要、可执行行动项（带文件名与行号锚点）、值得沉淀的认知增量、已过滤噪音统计与剔除理由"
      pipeCompatibleWith:
        - "evidence-matrix-from-sources"
---

# 每日信息流降噪与行动提炼

## 1. 适用边界与禁区

- **适用场景**：每天从群聊导出、网页剪藏、RSS 摘录或零散灵感笔记中积累了大量混合文本，希望依据自己的固定关注边界快速剥离重复水文、情绪帖和广告噪音，只留下真正值得动手或沉淀的高信噪比简报。
- **明确禁区**：
  - 不适用于实时抓取公网新闻、自动回复消息或直接改写你的原始笔记库（强制 `network: "none"`、`shell: false`、`immutableInputs: true`）；
  - 不适用于医疗、法律或财务投资的自动化买卖指令；
  - 严禁向 `./inputs/` 放入明文密码、API 密钥、私钥、验证码或未脱敏的私人敏感凭证。
- **权限与安全红线**：
  - 仅以只读方式读取 `./inputs/focus.md` 与 `./inputs/inbox/*.md`，严禁读取工作区之外的路径或跟随符号链接；
  - 严禁修改、重命名、归档移动或删除 `./inputs/` 下的任何原始文件；
  - 唯一允许写入路径为 `./outputs/briefs/daily-distill.md`。

## 2. 本地文件 I/O 契约

在当前工作区目录中按以下约定摆放只读输入：

```text
.
├── inputs/
│   ├── focus.md               # 必填：当前关注主题、明确排除的噪音类别与行动判断标准
│   └── inbox/
│       ├── 2026-12-07-a.md    # 必填：至少 1 份原始本地摘录或信息流文本
│       └── 2026-12-07-b.md
└── outputs/
    └── briefs/
        └── daily-distill.md   # 本模块产出（可作为后续决策矩阵的筛选上游）
```

- **不可变输入**：`./inputs/` 目录下的文件在运行前后必须保持字节完全一致。
- **下游管道衔接**：当简报中筛选出需要多方案对比的高价值线索时，用户可将保留条目直接整理为 `./inputs/sources/` 交由 `evidence-matrix-from-sources` 进入严谨证据核查。

## 3. 可执行任务指令

请在**全新冷启会话（禁止继承此前对话中的上下文与记忆）**中严格按以下步骤执行，省略客套话：

1. **输入预检与状态机边界（Fail-Closed）**
   - 检查 `./inputs/focus.md` 是否存在且非空，并列出 `./inputs/inbox/*.md` 匹配到的全部非空文件。
   - **唯一允许输出 `HALTED_MISSING_INPUT` 的触发条件**：
     - `./inputs/focus.md` 不存在、不可读、为空，或未写明任何关注主题或筛选规则；
     - `./inputs/inbox/*.md` 少于 1 份有效非空文件。
   - 触发停机时，**立刻停机，严禁自行臆造关注主题或虚构当日信息条目**：全文件与对话回复统一标记为 `HALTED_MISSING_INPUT`，将已读到的文件清单与缺失项写入 `./outputs/briefs/daily-distill.md` 后结束。
   - **输入文件齐全时的强制状态规则**：只要 `./inputs/focus.md` 与至少 1 份 `./inputs/inbox/*.md` 文件可读，即使当日收件箱全部是噪音、0 条可保留行动项，也必须全程保持 `COMPLETED` 状态（严禁误标 `HALTED_MISSING_INPUT`），并在行动项与认知增量区显式写明「今日无符合关注阈值的条目」。

2. **只读保护与反编造纪律**
   - 仅处理当前 `./inputs/inbox/*.md` 中真实出现的条目；严禁补充模型记忆里的热点新闻、外部链接或未在原文中出现的事实与截止日期。
   - 严禁修改 `./inputs/` 下任意文件；仅写入 `./outputs/briefs/daily-distill.md`。

3. **去重、降噪与双轨保留标准**
   - 先对跨文件重复转发或同一事件的多次复述进行合并去重（并列出全部来源文件锚点）。
   - 严格按 `./inputs/focus.md` 中的排除规则剔除低价值噪音（纯情绪宣泄、无实证标题党、与当前关注主题无关的广告或重复刷屏），不强行凑数。
   - 仅保留满足以下两类之一的高信噪比条目，且**每条必须附精确原文锚点**（`文件名 :: 行号范围或小节 :: ≤30字原文关键句`）：
     - **可执行行动项（`A1`、`A2`…）**：明确影响当前项目、日程、工具升级或待办决策，须给出建议的最小下一步动作与时间敏感度（仅限原文写明的日期，原文未写则标「原文未注明截止时间」）；
     - **认知增量条目（`K1`、`K2`…）**：提供可复用方法、一手实测数据或反常识边界条件，用 1–2 句压缩提炼，不替原文拔高结论。

4. **按固定契约落盘 `./outputs/briefs/daily-distill.md`**
   - 全文件只允许存在唯一顶层状态（`COMPLETED` 或 `HALTED_MISSING_INPUT`），依次包含以下 4 个二级标题：
     - `## 筛选范围与状态摘要`（首行写明 `- 状态: COMPLETED` 或 `- 状态: HALTED_MISSING_INPUT`、已扫描文件清单、总条目数、保留数与过滤降噪率）
     - `## 可执行行动项`（表格或清单，含编号 `A1..An`、触发背景、最小下一步、原文锚点）
     - `## 值得沉淀的认知增量`（编号 `K1..Kn`、核心增量摘要、适用前提、原文锚点）
     - `## 已过滤噪音统计与剔除理由`（按剔除原因分组统计条数并列明对应文件名与行号范围，便于人工抽查是否误杀）

## 4. 脱敏试跑基线与人工验收清单

### 最小脱敏基线示例

- **输入样例**：
  - `./inputs/focus.md`：关注「静态站点部署与本地 Agent 安全边界」；排除「泛泛 AI 焦虑情绪帖与无链接传闻」。
  - `./inputs/inbox/2026-12-07-notes.md`：包含 3 条摘录——第 1 条为纯情绪帖「AI 将在下月彻底取代一切」；第 2 条为实测笔记「Node 24 原生 `node:sqlite` 免原生编译，适合单机轻量任务队列（L4-L6）」；第 3 条为提醒「站点证书下周三到期前需核对自动续签日志（L8-L9）」。
- **预期输出片段（`./outputs/briefs/daily-distill.md`）**：

```markdown
## 筛选范围与状态摘要
- 状态: COMPLETED
- 输入文件: `./inputs/focus.md`, `./inputs/inbox/2026-12-07-notes.md`
- 统计: 扫描 3 条，保留行动项 1 条、认知增量 1 条，过滤噪音 1 条（降噪率 33.3%）

## 可执行行动项
- **A1**：核对站点证书自动续签日志（截止：原文写明「下周三到期前」） — 锚点：`2026-12-07-notes.md :: L8-L9 :: 站点证书下周三到期前需核对自动续签日志`

## 值得沉淀的认知增量
- **K1**：Node 24 原生 `node:sqlite` 无需原生编译，适配单机轻量队列 — 锚点：`2026-12-07-notes.md :: L4-L6 :: Node 24 原生 node:sqlite 免原生编译`
```

### 人类终局验收清单

- [ ] 核对 `./inputs/` 下全部原始文件的哈希或修改时间，确认收件箱原文未被修改或删除。
- [ ] 从「可执行行动项」和「值得沉淀的认知增量」中随机抽查至少 2 条，回查对应文件名与行号确认未曲解原意且未凭空补全截止日期。
- [ ] 扫一眼「已过滤噪音统计与剔除理由」，确认没有把关键待办或重要例外信息误判为噪音。
- [ ] 确认输入文件齐全时文档顶层与尾部状态统一为 `COMPLETED`，无矛盾停机标记。
