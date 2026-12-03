---
title: "DoraZoom — macOS 屏幕讲解与标注工具"
date: 2026-08-20
updated: 2026-12-03
tags: [macOS, 屏幕缩放, 标注, 录屏]
type: project
hall: showcase
form: project
domain: product
intent: share
valueMode: utility
published: true
summary: "哆啦个人版 macOS 屏幕讲解工具：快速缩放、圈画、白板/黑板、截图、OCR、录屏、摄像头画中画和滚动长截图。已发布 v1.0.0 安装包，Mac App Store 版本审核中。"
status: verified
series: 桌面项目
seriesOrder: 2
related: [molan-ai-file-assistant, itab-agent-spaces]
url: https://dorazoom.iwalk.pro/
aiUsePolicy:
  level: AI-4
  readable: true
  citable: true
  actionable: true
  reason: 项目已发布 v1.0.0 可安装版本，并提供官方网站与源码仓库，Mac App Store 审核同步推进中。
resources:
  - name: 体验 DoraZoom 官网
    url: https://dorazoom.iwalk.pro/
    type: website
    description: 浏览器圈画体验、标注截图生成与产品演示
  - name: 下载 v1.0.0（GitHub Release）
    url: https://github.com/AdgaiWalker/Dorazoom/releases/tag/v1.0.0
    type: download
    description: DoraZoom 1.0.0 公开发行包与更新说明
  - name: 查看 GitHub 源码
    url: https://github.com/AdgaiWalker/Dorazoom
    type: github
    description: macOS 源码、产品文档、测试与交付脚本
---

## 项目定位

DoraZoom 是哆啦个人版的 macOS 屏幕讲解工具，基于 Microsoft Sysinternals ZoomIt for Mac 官方源码改造。它把 Windows ZoomIt 的高频讲解体验带到 Mac，并针对输入法、权限、剪贴板、录屏和多显示器做原生适配。

**[去官网圈一下 ↗](https://dorazoom.iwalk.pro/)**

无需安装，在线体验圈画和截图，也可以观看产品演示。

## 当前状态

**已发布 v1.0.0。** 日常版与开发版稳定运行，[GitHub Releases (`v1.0.0`)](https://github.com/AdgaiWalker/Dorazoom/releases/tag/v1.0.0) 已提供公开安装包，Mac App Store 版本正在审核。

官网同步开放在线体验，无需安装即可试玩圈画和截图。

## 现在能做什么

- 静态缩放、实时缩放、原比例绘画；
- 自由画笔、直线、矩形、椭圆、箭头、高亮、模糊、实色遮挡和编号标记；
- 使用 AppKit 原生文本系统输入中日韩文字；
- 白板、黑板、休息计时器和 DemoType；
- 全屏、区域和窗口录制，支持摄像头画中画；
- 截图到剪贴板或文件、OCR、滚动长截图；
- 通过权限中心、状态菜单和可配置快捷键管理日常使用。

## 怎么使用

网页可直接在线体验圈画与截图；完整的屏幕缩放、全局快捷键与录屏功能可通过 [GitHub Releases (`v1.0.0`)](https://github.com/AdgaiWalker/Dorazoom/releases/tag/v1.0.0) 获取 Mac 应用，也可等待 Mac App Store 过审后安装。

日常版使用 `Control+1` 到 `Control+8` 进入缩放、绘画、计时、录屏、截图、DemoType 和长截图等功能。白板、黑板和文字标注是在画布内使用的工具，零散动作收归单一菜单入口。

## 已有证据

2026-08-20 本地复核：`swift test` 构建成功，219 项测试全部通过。测试覆盖缩放、标注、隐私遮挡、多显示器、原生文字编辑、截图、录屏、权限、设置、计时、DemoType、产品身份和生命周期。

`v1.0.0` 已打通打包、签名验证、交付检查与公开发布流水线。

## 当前边界

- 自动化主要通过进程内模拟边界验证，真机系统权限（TCC）、全局快捷键与硬件麦/摄需配合实机手验；
- Mac App Store 仍在审核窗口，上架前外部下载以 GitHub Release `v1.0.0` 为准；
- 本项目保留上游 MIT 许可证与归属。

## 下一步

功能面继续保持克制，重点跟进 Mac App Store 审核反馈与首个正式商店版本上架。
