# Hi, I'm Dora (AdgaiWalker)

**人最贵的是注意力 · Protect attention first, then spend it.**

05 年生，黑河学院 24 级艺术生，用知识的 AI 实践主义者。平时和 Bot 搭档做把数据与控制权留回本地的开源工具；完整经历、首发长文与思考脉络记在个人公开笔记本 [iwalk.pro](https://www.iwalk.pro)（本仓库即站点源码）。

Born in 2005, enrolled in 2024 to study art at Heihe University, and a knowledge-driven AI practitioner. I team up with bots to build local-first open-source tools that keep data and control with the user, and write my primary public notebook at [iwalk.pro](https://www.iwalk.pro).

## 核心项目 · Core Projects

- **[Goodloop](https://goodloop.si)**（[`make-ai-work-for-you`](https://github.com/AdgaiWalker/make-ai-work-for-you) · [`llms.txt`](https://goodloop.si/llms.txt)）— 免登录的人机双读实战手册：人定目标与验收清单、AI 按索引读取任务步骤，核对记录存在浏览器本地，换用不同 AI 时也能沿用同一套核对流程。
- **[DoraZoom](https://dorazoom.goodloop.si/)**（[`Dorazoom`](https://github.com/AdgaiWalker/Dorazoom)，macOS 14+ · [Releases](https://github.com/AdgaiWalker/Dorazoom/releases/latest)）— 在当前屏幕直接圈出重点，支持本地遮挡常见敏感信息并把裁切画面交给 AI，少敲半屏描述位置的背景字。
- **[OwnLine](https://github.com/AdgaiWalker/VPN-OwnLine)**（[Releases](https://github.com/AdgaiWalker/VPN-OwnLine/releases/latest)）— 面向个人自有服务器的自动化部署脚本，采用默认不留访问日志配置与流量超限自动停机，以独享自建节点减少共享 IP 带来的连带影响。
- **[Minimal UX](https://github.com/AdgaiWalker/minimal-ux-motion-guard)** — 以“3 秒内识别主入口”为审查标准，约束 AI 收敛套娃卡片与冗余说明、输出克制界面，并在涉及花钱与删改数据前要求显式确认。

## 更多公开工具 · More Public Tools

- **[今日新词 (`usd.goodloop.si`)](https://usd.goodloop.si)** — 每天凌晨自动抓取并初筛海外搜索趋势词，为独立开发与小工具找题提供候选线索，减少拍脑袋定方向的空转。
- **[dsh-id](https://github.com/AdgaiWalker/dsh-id)** — 将账号凭据存放在对话上下文之外，供 AI 在不直接读取明文密码的前提下辅助完成网站登录与会话复用。
- **[Jevify](https://github.com/AdgaiWalker/jevify)** — 扫描项目里未设防的大模型调用并接入轻量前置分流，对简单闲聊与高频重复请求做前置过滤，帮助压低不必要的额度消耗。
- **[poteto-lens](https://github.com/AdgaiWalker/poteto-lens)** — 把公开工程实践里的取舍整理成带原始出处的代码评审规则，供 AI 在改动落盘前对照排查常见工程隐患。

**工作室 · Studio** — [未然界域 · CuspNow](https://cuspnow.com)：带着好奇探 AI 边界，也做 Agent 开发，帮你用好 AI。

Reach me on [iwalk.pro](https://www.iwalk.pro) · [X (@praxiswalker)](https://x.com/praxiswalker) · `praxiswalker@outlook.com`

<details>
<summary>Local development for this repo (<code>iwalk.pro</code> monorepo)</summary>

```bash
pnpm install
pnpm db:generate && pnpm db:migrate
pnpm dev:api   # :8788
pnpm dev:web   # :5173
pnpm dev:admin # :5174
pnpm run ci
```

</details>
