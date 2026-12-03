#!/usr/bin/env node
/**
 * 本地内容拉取与同步脚本
 * 用途：一键拉取 GitHub 上的最新文章，并自动重新生成本地静态投影与知识图谱。
 *
 * 用法：
 *   pnpm content:pull
 */
import path from 'node:path';
import { runGit, runPnpm } from './lib/exec';

function main() {
  console.log('== 1/2 从 GitHub 拉取最新提交 ==');

  // 获取拉取前的 HEAD
  const beforeHeadRes = runGit(['rev-parse', 'HEAD'], { capture: true });
  const beforeHead = beforeHeadRes.stdout.trim();
  if (beforeHeadRes.status !== 0 || !beforeHead) {
    console.error('❌ 无法读取当前 HEAD。');
    process.exit(beforeHeadRes.status || 1);
  }

  // 禁止 --autostash 静默合并，使用 fetch + ff-only，遇到本地未提交或分叉明确提示不吞稿
  const fetch = runGit(['fetch', 'origin', 'main']);
  if (fetch.status !== 0) {
    console.error('❌ 无法连接 GitHub 拉取远端提交，请检查网络。');
    process.exit(fetch.status);
  }

  const merge = runGit(['merge', '--ff-only', 'origin/main']);
  if (merge.status !== 0) {
    console.error('❌ 本地与 GitHub 存在未提交改动或提交分叉，已拒绝静默覆盖。');
    console.error('💡 请先提交/处理本地改动后再合并；若要拉取云端未发布草稿，可执行：git fetch origin drafts');
    process.exit(merge.status);
  }

  const afterHeadRes = runGit(['rev-parse', 'HEAD'], { capture: true });
  const afterHead = afterHeadRes.stdout.trim();

  if (beforeHead === afterHead) {
    console.log('\n✨ 本地工作区已是最新，无新增远端提交。');
    return;
  }

  // 查出具体变动了哪些文章
  const diffRes = runGit(['diff', '--name-only', beforeHead, afterHead, '--', 'content/log'], {
    capture: true,
  });
  const changedFiles = diffRes.stdout
    .split('\n')
    .map((f) => f.trim())
    .filter(Boolean)
    .map((f) => path.basename(f));

  console.log('\n== 2/2 更新全站内容投影与知识图谱 ==');
  const gen = runPnpm(['content:gen']);
  if (gen.status !== 0) {
    process.exit(gen.status);
  }

  console.log('\n🎉 同步成功！');
  if (changedFiles.length > 0) {
    console.log(`📄 新增/更新文章：${changedFiles.join('、')}`);
  }
  console.log('💡 本地 Obsidian / VS Code 现在可以直接打开编辑最新内容。\n');
}

main();
