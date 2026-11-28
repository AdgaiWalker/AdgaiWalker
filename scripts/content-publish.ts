/**
 * 内容发布管线
 * 职责：content:gen → 展示 Git 状态 → 可选 commit / push（生产靠 Vercel）。
 *
 * 依赖：git、content:gen
 * 触发：pnpm content:publish [--commit] [--push] [--message "..."] [--json]
 * 实现：子进程；默认只 gen+status，不静默改远程
 *
 * 提交边界：commit 用 pathspec 限定内容路径，且暂存区存在无关文件时明确拒绝——
 * 两者共同保证内容提交永不夹带代码改动上线。
 *
 * --json：给 API 结构化解析用（退出码 / 耗时 / 输出尾部）。
 *   该模式下人读日志不再直接写 stdout，stdout 最后只有一行 JSON：
 *   { "exitCode": number, "elapsedMs": number, "tail": string[] }
 *   **不带 --json 时 stdout 逐字节保持原样**（人读模式是既有契约）。
 *
 * 说明：Admin 保存只写本机 content/log；要上 www 必须走本脚本或手动 git push。
 */
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CONTENT_LOCK_DEFAULT_TTL_MS,
  isContentLockExpired,
  parseContentLockPayload,
  type ContentLockPayload,
} from '@walker/shared';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const CONTENT_PATHS = [
  'content/log',
  'content/versions',
  'content/support-config.json',
] as const;

export function existingContentPaths(repoRoot = root): string[] {
  return CONTENT_PATHS.filter((p) => fs.existsSync(path.join(repoRoot, p)));
}

/** --json 模式下回报的输出尾部行数（够定位失败原因，不塞整段构建日志） */
const JSON_TAIL_LINES = 20;

/** 日志出口：--json 时只进缓冲（stdout 留给唯一的 JSON 行），否则原样打到控制台 */
class Reporter {
  readonly lines: string[] = [];

  constructor(private readonly json: boolean) {}

  log(line: string): void {
    if (this.json) this.lines.push(line);
    else console.log(line);
  }

  error(line: string): void {
    // 错误一律留在 stderr（json 模式也不污染 stdout）
    if (this.json) this.lines.push(line);
    console.error(line);
  }

  /** 子进程输出：非 json 模式走 inherit 不进这里；json 模式收进缓冲 */
  child(output: string): void {
    for (const line of output.split('\n')) {
      const trimmed = line.trimEnd();
      if (trimmed) this.lines.push(trimmed);
    }
  }
}

function isContentPath(file: string): boolean {
  return CONTENT_PATHS.some((p) => file === p || file.startsWith(`${p}/`));
}

function run(
  cmd: string,
  args: string[],
  opts?: { capture?: boolean; shell?: boolean; json?: boolean },
): { status: number; stdout: string } {
  // --json 模式必须捕获子进程输出，否则人读日志会混进 stdout 破坏那一行 JSON
  const capture = opts?.capture ?? opts?.json ?? false;
  const r = spawnSync(cmd, args, {
    cwd: root,
    encoding: 'utf8',
    // git 在 Windows 是 git.exe，一律免 shell；只有 pnpm（.cmd shim）在 win32 需要 shell，
    // 且其参数为固定常量，不含任何外部文本
    shell: opts?.shell ?? false,
    stdio: capture ? 'pipe' : 'inherit',
  });
  return {
    status: r.status ?? 1,
    stdout: (r.stdout ?? '') + (r.stderr ?? ''),
  };
}

export function resolveContentLockPath(repoRoot = root): string {
  const fromEnv = process.env.WALKER_CONTENT_LOCK_PATH?.trim();
  if (fromEnv) return path.resolve(fromEnv);
  // A manual CLI invocation does not inherit apps/api/.env, while WalkerApi does.
  // Read only this one non-secret path so both entrypoints use the same production lock.
  try {
    const lines = fs.readFileSync(path.join(repoRoot, 'apps/api/.env'), 'utf8').split(/\r?\n/);
    const configured = lines.find((line) => /^\s*WALKER_CONTENT_LOCK_PATH\s*=/.test(line));
    const value = configured?.slice(configured.indexOf('=') + 1).trim().replace(/^(["'])(.*)\1$/, '$2');
    if (value) return path.resolve(value);
  } catch {
    // No API env file in a fresh local checkout; both sides use the same local default.
  }
  return path.join(repoRoot, 'apps/api/data/content-publish.lock');
}

function processAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    return (err as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

export function tryAcquireScriptLock(lockPath: string): { lockId: string; delegated: boolean } | null {
  const now = Date.now();
  const delegatedId = process.env.WALKER_CONTENT_LOCK_ID?.trim();
  if (delegatedId) {
    try {
      const existing = parseContentLockPayload(JSON.parse(fs.readFileSync(lockPath, 'utf8')));
      if (!existing || existing.lockId !== delegatedId || !existing.owner.startsWith('api:') || !processAlive(existing.pid)) return null;
      const temp = `${lockPath}.${randomUUID()}.tmp`;
      fs.writeFileSync(temp, JSON.stringify({
        ...existing,
        owner: `script:delegated:${process.pid}`,
        pid: process.pid,
        expiresAt: new Date(now + CONTENT_LOCK_DEFAULT_TTL_MS).toISOString(),
      }, null, 2));
      fs.renameSync(temp, lockPath);
      return { lockId: delegatedId, delegated: true };
    } catch {
      return null;
    }
  }
  const lockId = randomUUID();
  const payload: ContentLockPayload = {
    lockId,
    owner: `script:content-publish:${process.pid}`,
    pid: process.pid,
    acquiredAt: new Date(now).toISOString(),
    expiresAt: new Date(now + CONTENT_LOCK_DEFAULT_TTL_MS).toISOString(),
    targetSlug: null,
    manifestHash: null,
  };
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  if (fs.existsSync(`${lockPath}.recovery`)) return null;
  try {
    fs.writeFileSync(lockPath, JSON.stringify(payload, null, 2), { flag: 'wx' });
    return { lockId, delegated: false };
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  }

  let existingPayload: ContentLockPayload | null = null;
  try {
    const raw = fs.readFileSync(lockPath, 'utf8');
    existingPayload = parseContentLockPayload(JSON.parse(raw));
  } catch {
    return null;
  }

  if (!existingPayload || !isContentLockExpired(existingPayload, now) || processAlive(existingPayload.pid)) return null;
  const recoveryFile = `${lockPath}.recovery`;
  try {
    fs.writeFileSync(recoveryFile, JSON.stringify({ pid: process.pid, at: now }), { flag: 'wx' });
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return null;
    throw err;
  }
  try {
    const current = parseContentLockPayload(JSON.parse(fs.readFileSync(lockPath, 'utf8')));
    if (!current || current.lockId !== existingPayload.lockId ||
        !isContentLockExpired(current, Date.now()) || processAlive(current.pid)) return null;
    const temp = `${lockPath}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temp, JSON.stringify(payload, null, 2));
      fs.renameSync(temp, lockPath);
    } finally {
      fs.rmSync(temp, { force: true });
    }
    return { lockId, delegated: false };
  } finally {
    fs.rmSync(recoveryFile, { force: true });
  }
}

export function releaseScriptLock(lockPath: string, lockId: string): void {
  try {
    const raw = fs.readFileSync(lockPath, 'utf8');
    const existing = parseContentLockPayload(JSON.parse(raw));
    if (existing?.lockId === lockId) {
      fs.rmSync(lockPath, { force: true });
    }
  } catch {
    // ignore
  }
}

function parseArgs(argv: string[]) {
  let commit = false;
  let push = false;
  let json = false;
  let message = `content: 发布内容 ${new Date().toISOString().slice(0, 10)}`;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--commit') commit = true;
    else if (a === '--push') {
      commit = true;
      push = true;
    } else if (a === '--json') json = true;
    else if (a === '--message' || a === '-m') {
      message = argv[++i] ?? message;
    }
  }
  // 环境变量显式打开（CI/习惯）
  if (process.env.CONTENT_PUBLISH_COMMIT === 'true') commit = true;
  if (process.env.CONTENT_PUBLISH_PUSH === 'true') {
    commit = true;
    push = true;
  }
  return { commit, push, json, message };
}

/** 返回退出码（原实现直接 process.exit，改为返回码以便 --json 模式下先输出结构化结果） */
function main(
  reporter: Reporter,
  options: { commit: boolean; push: boolean; json: boolean; message: string },
): number {
  const { commit, push, json, message } = options;
  const lockPath = resolveContentLockPath();
  let lock: { lockId: string; delegated: boolean } | null = null;
  if (commit) {
    lock = tryAcquireScriptLock(lockPath);
    if (!lock) {
      reporter.error('工作区正在发布中（锁已被占用），终止操作以防止混入。');
      return 1;
    }
  }
  try {
    return runPipeline(reporter, options);
  } finally {
    if (lock && !lock.delegated) releaseScriptLock(lockPath, lock.lockId);
  }
}

function runPipeline(
  reporter: Reporter,
  options: { commit: boolean; push: boolean; json: boolean; message: string },
): number {
  const { commit, push, json, message } = options;

  reporter.log('== 1/3 content:backfill-versions & content:gen ==');
  const backfill = run('pnpm', ['content:backfill-versions'], {
    shell: process.platform === 'win32',
    json,
  });
  if (json) reporter.child(backfill.stdout);
  if (backfill.status !== 0) return backfill.status;

  const gen = run('pnpm', ['content:gen'], {
    shell: process.platform === 'win32',
    json,
  });
  if (json) reporter.child(gen.stdout);
  if (gen.status !== 0) return gen.status;

  const activePaths = existingContentPaths();
  if (activePaths.length === 0) {
    reporter.log('\n未检测到磁盘内容路径，跳过 Git 检查。');
    return 0;
  }

  reporter.log('\n== 2/3 Git 状态（内容相关）==');
  const status = run('git', ['status', '--short', ...activePaths], { json });
  if (json) reporter.child(status.stdout);

  const porcelain = run('git', ['status', '--porcelain', ...activePaths], {
    capture: true,
  });
  const dirty = porcelain.stdout
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  if (dirty.length === 0) {
    reporter.log('\n内容路径无未提交变更。生产已与 Git 一致（若已 push）。');
    reporter.log(
      '提示：Admin 保存只写本机磁盘；要上线必须 commit + push 后等 Vercel。',
    );
    return 0;
  }

  reporter.log(`\n检测到 ${dirty.length} 条内容相关变更。`);

  if (!commit) {
    reporter.log(`
== 未提交（安全默认）==
本机已 gen。要同步 GitHub / Vercel，请任选：

  pnpm content:publish --commit
  pnpm content:publish --push

说明：网站 Admin 改文 ≠ 自动进 GitHub；本脚本是同步入口。
`);
    return 0;
  }

  reporter.log('\n== 3/3 commit ==');

  // 暂存区存在内容路径之外的文件时拒绝提交：即使下面用了 pathspec，也先明确停住，
  // 避免无关改动留在暂存区被误认为已随本次发布处理
  const stagedBefore = run('git', ['diff', '--cached', '--name-only'], { capture: true });
  if (stagedBefore.status !== 0) return stagedBefore.status;
  const unrelated = stagedBefore.stdout
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((f) => !isContentPath(f));
  if (unrelated.length > 0) {
    reporter.error(`\n暂存区存在 ${unrelated.length} 个非内容文件，拒绝提交（防止夹带上线）：`);
    for (const f of unrelated) reporter.error(`  ${f}`);
    reporter.error('请先单独处理（git commit 或 git restore --staged），再重跑 content:publish。');
    return 1;
  }

  const add = run('git', ['add', ...activePaths], { json });
  if (json) reporter.child(add.stdout);
  if (add.status !== 0) return add.status;

  const staged = run('git', ['diff', '--cached', '--quiet'], { capture: true });
  // exit 1 means there is a diff
  if (staged.status === 0) {
    reporter.log('暂存区无内容变更，跳过 commit。');
  } else {
    // pathspec 限定提交范围：无论暂存区状态如何，提交永远只包含内容路径
    const c = run('git', ['commit', '-m', message, '--', ...activePaths], { json });
    if (json) reporter.child(c.stdout);
    if (c.status !== 0) return c.status;
  }

  if (push) {
    reporter.log('\n== push origin ==');
    const p = run('git', ['push', 'origin', 'HEAD'], { json });
    if (json) reporter.child(p.stdout);
    if (p.status !== 0) return p.status;
    reporter.log('已 push。Vercel 将自动部署 web。');
  } else {
    reporter.log('\n已 commit。上线请再执行：git push origin main');
  }
  return 0;
}

function cli(): void {
  const startedAt = Date.now();
  const { commit, push, json, message } = parseArgs(process.argv.slice(2));
  const reporter = new Reporter(json);

  let exitCode: number;
  try {
    exitCode = main(reporter, { commit, push, json, message });
  } catch (error) {
    reporter.error(`发布脚本异常：${error instanceof Error ? error.message : String(error)}`);
    exitCode = 1;
  }

  if (json) {
    const result = {
      exitCode,
      elapsedMs: Date.now() - startedAt,
      tail: reporter.lines.slice(-JSON_TAIL_LINES),
    };
    // 同步写：process.exitCode 收尾，避免管道下被截断
    process.stdout.write(`${JSON.stringify(result)}\n`);
  }
  process.exitCode = exitCode;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) cli();
