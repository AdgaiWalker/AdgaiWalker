/**
 * run-ci — 并行 CI 门禁编排（替代串行 pnpm && 链）
 * 阶段 1（串行准备）：并行执行 db:generate 与 build:shared，随后执行一次 content:gen
 * 阶段 2（并行扇出）：并发执行全部 typecheck、门禁、五端测试与 build:web --skip-prechecks
 */
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { readApiEnv, repoRoot } from './lib/paths';

type StepCommand = {
  cmd: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
};

type TaskSpec = {
  name: string;
  commands: StepCommand[];
};

type TaskResult = {
  name: string;
  ok: boolean;
  elapsedMs: number;
  output: string;
  exitCode: number;
};

function resolveLocalBin(name: string): string {
  const suffix = process.platform === 'win32' ? '.cmd' : '';
  return path.join(repoRoot, 'node_modules', '.bin', `${name}${suffix}`);
}

function buildGenerateEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  const fileEnv = readApiEnv(repoRoot);
  if (!env.DATABASE_URL && !fileEnv.DATABASE_URL) {
    env.DATABASE_URL = `file:${path.join(os.tmpdir(), 'walker', 'walker-ci.db')}`;
  }
  if (!env.WALKER_DB_PROVIDER && !fileEnv.WALKER_DB_PROVIDER) {
    env.WALKER_DB_PROVIDER = 'sqlite';
  }
  return env;
}

function runCommandBuffered(spec: StepCommand): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(spec.cmd, spec.args, {
      cwd: repoRoot,
      env: spec.env ?? process.env,
      shell: process.platform === 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const chunks: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.on('error', (error) => {
      chunks.push(Buffer.from(`\n[spawn error] ${error.message}\n`, 'utf8'));
      resolve({ code: 1, output: Buffer.concat(chunks).toString('utf8') });
    });
    child.on('close', (code) => {
      resolve({ code: code ?? 1, output: Buffer.concat(chunks).toString('utf8') });
    });
  });
}

async function runTask(task: TaskSpec): Promise<TaskResult> {
  const started = performance.now();
  const outputs: string[] = [];
  for (const command of task.commands) {
    const res = await runCommandBuffered(command);
    if (res.output) outputs.push(res.output);
    if (res.code !== 0) {
      return {
        name: task.name,
        ok: false,
        elapsedMs: performance.now() - started,
        output: outputs.join('\n'),
        exitCode: res.code,
      };
    }
  }
  return {
    name: task.name,
    ok: true,
    elapsedMs: performance.now() - started,
    output: outputs.join('\n'),
    exitCode: 0,
  };
}

function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(2)}s`;
}

async function main(): Promise<void> {
  const totalStart = performance.now();
  const tsxBin = resolveLocalBin('tsx');
  const tscBin = resolveLocalBin('tsc');
  const generateEnv = buildGenerateEnv();

  console.log('[ci] Stage 1: db:generate + build:shared (parallel) -> content:gen');
  const prepResults = await Promise.all([
    runTask({
      name: 'db:generate',
      commands: [{ cmd: 'pnpm', args: ['db:generate'], env: generateEnv }],
    }),
    runTask({
      name: 'build:shared',
      commands: [{ cmd: 'pnpm', args: ['build:shared'] }],
    }),
  ]);
  for (const result of prepResults) {
    console.log(`  [${result.ok ? 'PASS' : 'FAIL'}] ${result.name} (${formatSeconds(result.elapsedMs)})`);
  }
  const prepFailed = prepResults.filter((r) => !r.ok);
  if (prepFailed.length > 0) {
    for (const failed of prepFailed) {
      console.error(`\n=== FAILED: ${failed.name} (exit ${failed.exitCode}) ===\n${failed.output}`);
    }
    process.exit(1);
  }

  const contentGenResult = await runTask({
    name: 'content:gen',
    commands: [{ cmd: 'pnpm', args: ['content:gen'] }],
  });
  console.log(
    `  [${contentGenResult.ok ? 'PASS' : 'FAIL'}] ${contentGenResult.name} (${formatSeconds(contentGenResult.elapsedMs)})`,
  );
  if (!contentGenResult.ok) {
    console.error(
      `\n=== FAILED: ${contentGenResult.name} (exit ${contentGenResult.exitCode}) ===\n${contentGenResult.output}`,
    );
    process.exit(1);
  }

  console.log('[ci] Stage 2: running 10 checks/tests/build in parallel...');
  const stage2Tasks: TaskSpec[] = [
    {
      name: 'typecheck',
      commands: [
        { cmd: 'pnpm', args: ['-r', '--parallel', 'run', 'typecheck'] },
        { cmd: tscBin, args: ['-p', 'scripts/tsconfig.json'] },
      ],
    },
    {
      name: 'check:content-fields',
      commands: [{ cmd: tsxBin, args: ['scripts/check-content-fields.ts'] }],
    },
    {
      name: 'verify:docs',
      commands: [{ cmd: tsxBin, args: ['scripts/verify-doc-links.ts'] }],
    },
    {
      name: 'verify:architecture',
      commands: [{ cmd: tsxBin, args: ['scripts/verify-architecture.ts'] }],
    },
    {
      name: 'verify:invariants',
      commands: [
        { cmd: tsxBin, args: ['scripts/verify-invariants.ts'] },
        { cmd: tsxBin, args: ['--test', 'scripts/verify-invariants.test.ts'] },
      ],
    },
    {
      name: 'test:shared',
      commands: [{ cmd: 'pnpm', args: ['--filter', '@walker/shared', 'test'] }],
    },
    {
      name: 'test:web',
      commands: [{ cmd: 'pnpm', args: ['--filter', '@walker/web', 'test'] }],
    },
    {
      name: 'test:agent',
      commands: [{ cmd: 'pnpm', args: ['--filter', '@walker/agent', 'test'] }],
    },
    {
      name: 'test:admin',
      commands: [{ cmd: 'pnpm', args: ['--filter', '@walker/admin', 'test'] }],
    },
    {
      name: 'test:api',
      commands: [{ cmd: 'pnpm', args: ['--filter', '@walker/api', 'test'] }],
    },
    {
      name: 'build:web',
      commands: [{ cmd: tsxBin, args: ['scripts/build-web.ts', '--skip-prechecks'] }],
    },
  ];

  const stage2Results = await Promise.all(stage2Tasks.map(runTask));
  for (const result of stage2Results) {
    console.log(`  [${result.ok ? 'PASS' : 'FAIL'}] ${result.name.padEnd(22)} ${formatSeconds(result.elapsedMs)}`);
  }

  const failedTasks = stage2Results.filter((r) => !r.ok);
  const totalElapsed = formatSeconds(performance.now() - totalStart);
  if (failedTasks.length > 0) {
    for (const failed of failedTasks) {
      console.error(`\n=== FAILED: ${failed.name} (exit ${failed.exitCode}) ===\n${failed.output}`);
    }
    console.error(`\n[ci] FAILED (${failedTasks.length}/${stage2Results.length} tasks failed) in ${totalElapsed}`);
    process.exit(1);
  }

  console.log(`[ci] ALL PASSED (${stage2Results.length} parallel tasks) in ${totalElapsed}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exit(1);
});
