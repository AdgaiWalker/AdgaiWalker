---
title: "DoraZoom — macOS 屏幕讲解与标注工具"
date: 2026-08-20
updated: 2026-12-26
tags: [macOS, 屏幕缩放, 标注, 录屏]
type: project
hall: showcase
form: project
domain: product
intent: share
valueMode: utility
published: true
summary: "哆啦个人版 macOS 截图、圈画与 AI 视觉上下文工具：1 秒圈完变短链发朋友、连截免传图直接问 AI、本机本地留底复盘。支持快速缩放、自动隐私打码、OCR、录屏与零 MCP 静默 Skill 自注册，GitHub 已发布经 Apple 公证的 Universal 正式版（当前 v1.0.0）。"
status: verified
series: 桌面项目
seriesOrder: 2
related: [molan-ai-file-assistant, itab-agent-spaces]
url: https://dorazoom.goodloop.si/
aiUsePolicy:
  level: AI-4
  readable: true
  citable: true
  actionable: true
  reason: 项目已发布经 Developer ID 签名与 Apple 公证的 Universal 正式版（当前 v1.0.0），并提供官方网站、源码仓库与 Homebrew Cask 安装入口。
resources:
  - name: 访问 DoraZoom 官网
    url: https://dorazoom.goodloop.si/?utm_source=iwalk&utm_medium=post-dorazoom&utm_campaign=eco-link-2026q4
    type: website
    description: 产品介绍、3 档场景演示视频、30 秒完整宣传片与一键下载
  - name: 下载最新稳定版（GitHub Releases）
    url: https://github.com/AdgaiWalker/Dorazoom/releases/latest
    type: download
    description: 始终指向最新公开发行包（当前 v1.0.0：Universal DMG/ZIP、Chrome/Edge 扩展与 SHA-256）
  - name: 查看 GitHub 源码
    url: https://github.com/AdgaiWalker/Dorazoom
    type: github
    description: macOS 源码、产品文档、测试与交付脚本
---

## 项目定位

DoraZoom 是哆啦个人版的 macOS 截图、圈画与 AI 视觉上下文工具，基于 Microsoft Sysinternals ZoomIt for Mac 官方源码持续改造。除了把流畅的屏幕缩放、圈画和录屏体验带到 Mac，它更聚焦“截完之后去哪”：发给朋友 1 秒生成自动打码的 7 天短链，连截多屏免贴图直接给 AI 按顺序看，平时随手截下的画面全部留在本机方便月底复盘。

**[访问官网与 30 秒演示 ↗](https://dorazoom.goodloop.si/?utm_source=iwalk&utm_medium=post-dorazoom&utm_campaign=eco-link-2026q4)**

## 当前状态

**当前正式首发版为 `v1.0.0`**（在完成多轮内部迭代后于 2026-12-26 统一收束重置版本号，与 Mac App Store 首发版本号保持一致）。Universal 安装包（`arm64` / `x86_64`）已启用 Developer ID 签名与 Apple 公证，统一从 [GitHub Releases (`latest`)](https://github.com/AdgaiWalker/Dorazoom/releases/latest) 下载（当前对应 [`v1.0.0`](https://github.com/AdgaiWalker/Dorazoom/releases/tag/v1.0.0)），也可通过已同步至 `v1.0.0` 的独立 Homebrew Cask（`brew install --cask AdgaiWalker/tap/dorazoom`）安装。

官网（`https://dorazoom.goodloop.si/`）与短链分享服务（`https://s.dorazoom.goodloop.si/`，同时保留旧域兼容）已统一收拢至 `goodloop.si` 域下。

## 现在能做什么

- 静态缩放、实时缩放、原比例绘画；
- 自由画笔、直线、矩形、椭圆、箭头、高亮、模糊、实色遮挡和编号标记；
- 使用 AppKit 原生文本系统输入中日韩文字；
- 白板、黑板、休息计时器和 DemoType；
- 全屏、区域和窗口录制，支持摄像头画中画；
- 截图到剪贴板或文件、OCR、滚动长截图；
- 本机 Vision OCR 自动给 6 类敏感信息（密钥、令牌、手机号等）涂黑打码，并屏蔽 8 类密码管理器（Display P3 Fail-Closed 兜底）；
- `Command+Shift+L` 一键生成 7 天自动销毁的临时分享短链（`https://s.dorazoom.goodloop.si/s/<id>`），支持随时凭令牌撤回；
- 零 MCP 三支柱极简架构：无本地常驻服务与 HTTP 监听端口，打开即静默为 9 款本机 AI 工具注册 `SKILL.md` 与纯 Foundation 原生命令行 `~/.local/bin/dorazoom`，按 `docs/PERSONAL_CONTEXT_PROTOCOL.md` 在本机维护脱敏时间线（`0600` 权限）与最近交接标注图；
- 通过权限中心、状态菜单和可配置快捷键管理日常使用。

## 怎么使用

通过 [GitHub Releases (`latest`)](https://github.com/AdgaiWalker/Dorazoom/releases/latest) 下载经 Apple 公证的 `v1.0.0` Universal DMG 拖入「应用程序」，或运行 `brew install --cask AdgaiWalker/tap/dorazoom` 安装。

日常使用 `Control+1` 到 `Control+8` 进入缩放、绘画、计时、录屏、截图、DemoType 和长截图等功能；点击菜单栏图标即可直接进画布。白板、黑板和文字标注收归画布内工具，零散动作收归单一菜单入口。

## 已有证据

- **2026-12-26（`v1.0.0` 统一正式首发与品牌收拢）**：将全部历史试验版本收束为唯一正式首发版 `v1.0.0`（tag commit `e47c216`），`Release (macOS)`（run `51929293072`）完成 Universal 签名、Apple 公证装订并发布 DMG/ZIP/扩展与 `SHA256SUMS.txt`；独立 `AdgaiWalker/homebrew-tap`（commit `4ccdf40`）已同步真实公证 DMG SHA-256；官网 `https://dorazoom.goodloop.si/` 上线消费级大白话改版与 4 支演示视频，短链分享服务迁至 `https://s.dorazoom.goodloop.si/`（Cloudflare Worker + TLS 实测通过，27/27 分享单测、21/21 架构不变量与 9/9 Swift 分享脱敏测试全绿）；Mac App Store 沙盒版 `1.0 (7)` 已提交审核。
- **2026-12-22（零 MCP 与 Skill 自注册里程碑）**：移除本地 MCP 服务与 `127.0.0.1:47831` 端口，切换为 9 家 AI Harness 静默 Skill 自注册 + 原生零 AppKit CLI（体积缩小 21.6%，`timeline` 实测 `544.8ms → 23.0ms`）；补齐后台异步脱敏交接与 Vision 斜杠零修复（8 组深浅色二次 OCR 反测泄露 `0/10`、正常词保留 `23/23`）。
- **2026-12-21（更新器校验与暗色 OCR 精修）**：修复应用内自动更新 `codesign -R` 校验（原包通过 / 篡改拒绝）并加入 3× 局部细节 OCR 精修（12 题暗色 13pt 中英混排 1×/2× 均 `F1=1.000 / Leaks=0/4`，30 题消融 `F1=1.000 / Leaks=0/6`）。
- **2026-08-20（初版工程基线）**：`swift test` 构建成功，219 项测试全部通过，打通打包、签名验证、交付检查与公开发布流水线。

## 当前边界

- 自动化主要通过进程内模拟边界与静默模式验证，真机系统权限（TCC）、全局快捷键与硬件麦/摄需配合实机手验；
- Mac App Store 首发版 `1.0 (7)` 当前处于 Apple 审核中，尚未上架，公开发行下载以 GitHub Releases `latest` 与独立 Homebrew Tap（当前均已同步至 `v1.0.0`）为准；
- 本项目保留上游 MIT 许可证与归属。

## 下一步

持续根据真实用户反馈打磨标注体验与跨模态时间线信噪比，并跟进 Mac App Store `1.0 (7)` 审核进度。

关联脉络：桌面与多屏实战环境见 [[dora-gear|我的生产力装备]]，同属本地文件与视觉上下文探索的还有 [[molan-ai-file-assistant|墨览]] 与 [[itab-agent-spaces|iTab Agent Spaces]]。
