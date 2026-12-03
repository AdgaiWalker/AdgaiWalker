/**
 * 部署前内容保护检查
 * 用途：在 git pull / git reset --hard 之前运行，确认 content/ 与生成物没有
 * 未提交修改、也没有未推送的内容提交。Admin 保存的文章直接写 content/log，
 * 一旦 reset --hard 到远端即永久丢失，本脚本把这条人工记忆变成可执行门禁。
 *
 * 触发：pnpm check:content-dirty
 * 退出码：0 = 安全可拉代码；1 = 存在未发布内容，必须先发布或备份，禁止覆盖。
 */
import { runGit } from './lib/exec';

const CONTENT_PATHS = ['content'] as const;

function main(): void {
  let blocked = false;

  // 1) 未提交的内容修改 / 新文件（fail-closed：git 命令失败同样阻断）
  const status = runGit(['status', '--porcelain', ...CONTENT_PATHS], { capture: true });
  if (status.status !== 0) {
    blocked = true;
    console.error(`[内容保护] git status 执行失败（exit=${status.status}）：${status.stderr.trim()}`);
  } else {
    const dirty = status.stdout.split('\n').map((l) => l.trim()).filter(Boolean);
    if (dirty.length > 0) {
      blocked = true;
      console.error(`[内容保护] content/ 下有 ${dirty.length} 条未提交变更：`);
      for (const line of dirty) console.error(`  ${line}`);
      console.error('  → 先发布（pnpm content:publish --push）或备份到 data 目录，再拉代码。');
    }
  }

  // 2) 已提交但未推送的内容提交（fail-closed：origin/main 不可读同样阻断）
  const unpushed = runGit(['log', 'origin/main..HEAD', '--oneline', '--', ...CONTENT_PATHS], { capture: true });
  if (unpushed.status !== 0) {
    blocked = true;
    console.error(`[内容保护] git log 检查未推送提交失败（exit=${unpushed.status}）：${unpushed.stderr.trim()}`);
  } else {
    const unpushedLines = unpushed.stdout.split('\n').map((l) => l.trim()).filter(Boolean);
    if (unpushedLines.length > 0) {
      blocked = true;
      console.error(`[内容保护] 有 ${unpushedLines.length} 个未推送的内容提交：`);
      for (const line of unpushedLines) console.error(`  ${line}`);
      console.error('  → 先 git push origin main（等 Vercel 部署），再拉代码。');
    }
  }

  if (blocked) {
    console.error('\n禁止在本状态下执行 git reset --hard / 强制覆盖——先处理上述内容再继续。');
    process.exit(1);
  }

  console.log('[内容保护] content/ 无未提交、未推送变更，可以安全拉代码。');
}

main();
