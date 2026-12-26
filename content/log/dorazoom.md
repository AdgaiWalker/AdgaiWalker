---
title: "DoraZoom — macOS 屏幕讲解与标注工具"
date: 2026-08-20
updated: 2026-12-23
tags: [macOS, 屏幕缩放, 标注, 录屏]
type: project
hall: showcase
form: project
domain: product
intent: share
valueMode: utility
published: true
summary: "哆啦个人版 macOS 屏幕讲解与 AI 视觉协作工具：快速缩放、圈画、本地脱敏、智能裁切、OCR、录屏、长截图，以及零 MCP 静默 Skill 自注册与原生命令行本地时间线。GitHub 已发布经 Apple 公证的 Universal 安装包（当前 v1.5.0）。"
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
  reason: 项目已发布经 Developer ID 签名与 Apple 公证的 Universal 版本（当前 v1.5.0），并提供官方网站、源码仓库与 Homebrew Cask 安装入口。
resources:
  - name: 体验 DoraZoom 官网
    url: https://dorazoom.goodloop.si/
    type: website
    description: 浏览器圈画体验、标注截图生成与产品演示
  - name: 下载最新稳定版（GitHub Releases）
    url: https://github.com/AdgaiWalker/Dorazoom/releases/latest
    type: download
    description: 始终指向最新公开发行包（当前 v1.5.0：Universal DMG/ZIP、Chrome/Edge 扩展与 SHA-256）
  - name: 查看 GitHub 源码
    url: https://github.com/AdgaiWalker/Dorazoom
    type: github
    description: macOS 源码、产品文档、测试与交付脚本
---

## 项目定位

DoraZoom 是哆啦个人版的 macOS 屏幕讲解工具，基于 Microsoft Sysinternals ZoomIt for Mac 官方源码改造。它把 Windows ZoomIt 的高频讲解体验带到 Mac，并针对输入法、权限、剪贴板、录屏和多显示器做原生适配。

**[去官网圈一下 ↗](https://dorazoom.goodloop.si/)**

无需安装，在线体验圈画和截图，也可以观看产品演示。

## 当前状态

**当前最新稳定版为 `v1.5.0`。** Universal 安装包（`arm64` / `x86_64`）已启用 Developer ID 签名与 Apple 公证，统一从 [GitHub Releases (`latest`)](https://github.com/AdgaiWalker/Dorazoom/releases/latest) 下载（当前对应 [`v1.5.0`](https://github.com/AdgaiWalker/Dorazoom/releases/tag/v1.5.0)），也可通过已同步至 `v1.5.0` 的 Homebrew Cask（`brew install --cask AdgaiWalker/tap/dorazoom`）安装。包含 [`v1.0.0`](https://github.com/AdgaiWalker/Dorazoom/releases/tag/v1.0.0) 与 [`v1.4.1`](https://github.com/AdgaiWalker/Dorazoom/releases/tag/v1.4.1) 在内的历史发行记录继续保留在 GitHub Releases 页面。

官网同步开放在线体验，无需安装即可试玩圈画和截图。

## 现在能做什么

- 静态缩放、实时缩放、原比例绘画；
- 自由画笔、直线、矩形、椭圆、箭头、高亮、模糊、实色遮挡和编号标记；
- 使用 AppKit 原生文本系统输入中日韩文字；
- 白板、黑板、休息计时器和 DemoType；
- 全屏、区域和窗口录制，支持摄像头画中画；
- 截图到剪贴板或文件、OCR、滚动长截图；
- 本地 Vision OCR 自动敏感信息脱敏、智能语境裁切、7 天自动销毁分享链接与配套 Chrome / Edge 扩展；
- 零 MCP 三支柱极简架构：移除本地 MCP 服务与 HTTP 监听端口，启动时自动为 9 家 AI Harness 静默同步 `SKILL.md` 与纯 Foundation 原生命令行 `~/.local/bin/dorazoom`，按 `docs/PERSONAL_CONTEXT_PROTOCOL.md` 与 `~/.personal-context/events.jsonl`（权限 `0600`）向 AI Agent 提供脱敏时间线与最新交接标注图；
- 通过权限中心、状态菜单和可配置快捷键管理日常使用。

## 怎么使用

网页可直接在线体验圈画与截图；完整的屏幕缩放、全局快捷键与录屏功能可通过 [GitHub Releases (`latest`)](https://github.com/AdgaiWalker/Dorazoom/releases/latest) 获取最新 Mac 应用（当前 `v1.5.0`），或运行 `brew install --cask AdgaiWalker/tap/dorazoom` 安装。

日常版使用 `Control+1` 到 `Control+8` 进入缩放、绘画、计时、录屏、截图、DemoType 和长截图等功能；点击菜单栏图标左键即可直接进画布。白板、黑板和文字标注是在画布内使用的工具，零散动作收归单一菜单入口。

## 已有证据

- **2026-12-22（`v1.5.0` 发布与复核）**：移除本地 MCP 服务与 `127.0.0.1:47831` 端口，切换为 9 家 AI Harness 静默 Skill 自注册 + 原生零 AppKit CLI（体积缩小 21.6%，`timeline` 实测 `544.8ms → 23.0ms`）；补齐 `⌃4` 后台异步脱敏交接与 Vision 斜杠零修复（8 组深浅色二次 OCR 反测泄露 `0/10`、正常词保留 `23/23`）；`Release (macOS)`（run `51071815631`）通过签名与 Apple 公证，同提交独立 CI（run `51071794141`）中 `Focus OCR (macOS 26)` 通过、`Build, Test & Verify (macOS)` 作业取消。
- **2026-12-21（`v1.4.1` 复核）**：修复应用内自动更新 `codesign -R` 校验（新增 `verify-update-archive.sh` 原包通过 / 篡改拒绝验证）并加入 3× 局部细节 OCR 精修（12 题暗色 13pt 中英混排 1×/2× 均 `F1=1.000 / Leaks=0/4`，30 题消融 `F1=1.000 / Leaks=0/6`）；Universal App 与 DMG 均通过 Developer ID 签名、Apple 公证装订与 Gatekeeper 校验。
- **2026-12-21（`v1.4.0` 复核）**：`Scripts/e2e-live-mac.sh --silent` 全绿（378/378 XCTest、21/21 架构不变量、53/53 扩展断言、27/27 Share Worker 断言、18/18 MCP 断言）；已实跑 `dorazoom_get_timeline` 无界面 DeepSeek Harness MCP 调用留痕验证。
- **2026-08-20（`v1.0.0` 历史记录）**：`swift test` 构建成功，219 项测试全部通过；`v1.0.0` 打通打包、签名验证、交付检查与公开发布流水线。

## 当前边界

- 自动化主要通过进程内模拟边界与静默模式验证，真机系统权限（TCC）、全局快捷键与硬件麦/摄需配合实机手验；
- Mac App Store 商店状态需独立核实，公开发行下载以 GitHub Releases `latest` 与独立 Homebrew Tap（当前均已同步至 `v1.5.0`）为准；
- 本项目保留上游 MIT 许可证与归属。

## 下一步

保持功能面克制，持续按真实日常日志优化标注语义质量与跨模态时间线信噪比，并独立跟进 Mac App Store 发行状态。

关联脉络：桌面与多屏实战环境见 [[dora-gear|我的生产力装备]]，同属本地文件与视觉上下文探索的还有 [[molan-ai-file-assistant|墨览]] 与 [[itab-agent-spaces|iTab Agent Spaces]]。
