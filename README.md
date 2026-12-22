# Hi, I'm Dora (AdgaiWalker)

05 年生，黑河学院 24 级艺术生，用知识的 AI 实践主义者。人最贵的是注意力——我和 Bot 搭档造开源工具，把数据与控制权留回用户本地，砍掉不必要环节，多做有趣的事。

完整经历、文章与思考脉络记在我的公开笔记本 [iwalk.pro](https://www.iwalk.pro)（本仓库即站点源码）：学说人话，记下人生余下 29 年。

*Born in 2005, enrolled in 2024 to study art at Heihe University, knowledge-driven AI practitioner. Building local-first open-source tools with bots; primary public notebook at [iwalk.pro](https://www.iwalk.pro).*

## 正在打磨 · Core Projects

- **[Goodloop](https://goodloop.si)**（[`make-ai-work-for-you`](https://github.com/AdgaiWalker/make-ai-work-for-you) · [`llms.txt`](https://goodloop.si/llms.txt)）— 免登录的 AI 实战手册：人握方向与验收清单，AI 读索引照着跑步骤，记录只存本地——工具天天换，攒下的方法也不清零。
- **[DoraZoom](https://dorazoom.goodloop.si/)**（[`Dorazoom`](https://github.com/AdgaiWalker/Dorazoom) · [Releases](https://github.com/AdgaiWalker/Dorazoom/releases/latest)，macOS 14+）— 在屏幕上画个圈，本机自动挡掉常见敏感信息，AI 一眼看懂你指哪儿还能接上本地记录——省得截图粘贴、敲半屏字补前情。
- **[OwnLine](https://github.com/AdgaiWalker/VPN-OwnLine)**（[Releases](https://github.com/AdgaiWalker/VPN-OwnLine/releases/latest)）— 把自己的服务器配成默认不留访问日志的独享线，跑超流量自动停；不懂代码也能搭，免得被合租 IP 牵连。
- **[Minimal UX](https://github.com/AdgaiWalker/minimal-ux-motion-guard)** — 按 3 秒盲看标准让 AI 写出干净界面，触及花钱和删改数据时先停下确认——专治 AI 前端满屏套娃卡片与废话。

## 顺手造的工具 · More Public Tools

- **[今日新词](https://usd.goodloop.si)** — 每天凌晨自动扫一遍海外搜索趋势，筛出普通人也能动手做的新需求线索，少靠拍脑袋找题。
- **[哥飞 Agent](https://github.com/AdgaiWalker/gefei-agent)** — 基于公开出海建站文章整理（非官方），把手头刚冒出来的词拉出来盘一盘值不值得做。
- **[dsh-id](https://github.com/AdgaiWalker/dsh-id)** — 让 AI 替你登录网站办事，账号凭据隔离在对话之外，不把明文密码塞进 Prompt。
- **[Jevify](https://github.com/AdgaiWalker/jevify)** — 在大模型调用前加一道轻量分流门卫，先把简单闲聊和重复刷量拦在计费额度之外。
- **[poteto-lens](https://github.com/AdgaiWalker/poteto-lens)** — 整理自公开工程实践的 AI 评审规则，写代码前先过一遍隐患，每条都带原始出处可查。

## 长期探索 · Long-Term Exploration

- **[Ferry（渡轮）](https://github.com/AdgaiWalker/Ferry)**（[站内脉络](https://www.iwalk.pro/posts/ferry-theory)）— 关于人机协作的底层思考与方法探索：Skill 管流程、Agent 做执行、人做判断、Git 留证据，想把单次对话里的经验接成可持续演化的链条。这件事非一日之功，要靠真实项目长期探索与验证——*路漫漫其修远兮，吾将上下而求索。*

**工作室 · Studio** — [未然界域 · CuspNow](https://cuspnow.com)：带着好奇探 AI 边界，也做 Agent 开发，帮你用好 AI。

[iwalk.pro](https://www.iwalk.pro) · [关于我](https://www.iwalk.pro/me) · [DIYBOT 探索群](https://www.iwalk.pro/posts/idea-cocreate) · [X (@praxiswalker)](https://x.com/praxiswalker) · `praxiswalker@outlook.com`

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
