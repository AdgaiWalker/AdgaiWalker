/**
 * build-web — content:gen → vite build → prerender → pagefind
 * 依赖：paths；调用：prerender-web
 * 触发：pnpm build:web
 */
import { spawnSync } from 'node:child_process';
import { repoRoot } from './lib/paths';

function runOrExit(cmd: string, args: string[]): void {
  const r = spawnSync(cmd, args, {
    cwd: repoRoot,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    encoding: 'utf8',
  });
  if ((r.status ?? 1) !== 0) process.exit(r.status ?? 1);
}

const skipPrechecks = process.argv.includes('--skip-prechecks');

if (!skipPrechecks) {
  runOrExit('pnpm', ['check:content-fields']);
  runOrExit('pnpm', ['content:gen']);
  // 结构体检门禁：排在 vite 之前，违规就别浪费时间打包
  runOrExit('pnpm', ['verify:architecture']);
}
runOrExit('pnpm', ['--filter', '@walker/web', 'build']);
runOrExit('pnpm', ['exec', 'tsx', 'scripts/prerender-web.ts']);
runOrExit('pnpm', ['exec', 'tsx', 'scripts/emit-static-feeds.ts']);
runOrExit('pnpm', ['exec', 'tsx', 'scripts/verify-geo.ts']);
runOrExit('pnpm', ['exec', 'pagefind', '--site', 'apps/web/dist', '--output-path', 'apps/web/dist/pagefind']);
console.log('build:web complete (vite + prerender + feeds + pagefind)');
