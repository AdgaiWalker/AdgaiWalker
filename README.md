# Hi, I'm Dora (AdgaiWalker)

**繁琐交给 AI，想象留给你 · Leave the routine to AI. Imagine the rest.**

AI 实践主义者。平时做两件事：在自己的公开笔记本里记录真踩过坑的做法，把验证过能跑通的方法沉淀进谁都能用、换工具也不清零的公共水系。

AI practitioner building calm, tool-agnostic workflows and utilities — keeping human attention on direction and judgment while handing repeatable steps to machines.

## 正在做的事 · Active Projects

- **[Goodloop](https://goodloop.si)**（[`make-ai-work-for-you`](https://github.com/AdgaiWalker/make-ai-work-for-you)）— 既给人读、也给 AI 读（[`llms.txt`](https://goodloop.si/llms.txt)）的实战指南与开放水系（`stream-river/v1`）。人握标准，数据自持，办完事人能自由离席。
- **[Walker · Dora (`iwalk.pro`)](https://www.iwalk.pro)** — 个人公开笔记本与 0 号源流（Stream）：学说人话，记录 AI 协作、产品实践与思考。
- **[今日新词 (`usd.goodloop.si`)](https://usd.goodloop.si)** — 每天自动扫描海外搜索趋势，筛出普通人也能动手做的新需求。

## 开源小工具 · Open-Source Tools

- **[DoraZoom](https://dorazoom.iwalk.pro/)** — macOS 屏幕演示辅助：快捷键指哪放大哪，顺手画圈、标注、截图。
- **[Minimal UX](https://github.com/AdgaiWalker/minimal-ux-motion-guard)** — 界面与状态动效自检尺：删掉多余说明，做不到 3 秒看懂就返工。
- **[Jevify](https://github.com/AdgaiWalker/jevify)** — 大模型前的轻量门卫，先把闲聊和刷量拦在计费之外。
- **[dsh-id](https://github.com/AdgaiWalker/dsh-id)** & **[dsh-mail](https://github.com/AdgaiWalker/dsh-mail)** — 让 AI 代登录与收填验证码，密码全程隔离不进上下文。
- **[poteto-lens](https://github.com/AdgaiWalker/poteto-lens)** — 从公开工程实践提炼的工程判断 skill，每条规则均可追溯原始出处。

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
