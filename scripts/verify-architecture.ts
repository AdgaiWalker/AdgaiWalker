/**
 * verify:architecture — 代码结构与架构边界体检门禁
 * 触发：pnpm verify:architecture（ci / build:web 链）
 *
 * 1. 0 环依赖（dependency-cruiser: no-circular）
 * 2. 0 解析不到的引用（dependency-cruiser: not-to-unresolvable）
 * 3. 0 越界 / 反向依赖（dependency-cruiser: packages/* -> apps/*、web <-> admin、web/admin -> api）
 * 4. 0 不可达死文件（knip --include files）
 * 5. 0/24 已退役 Prisma 模型生产调用
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot } from './lib/paths';

function localBin(name: string): string {
  const suffix = process.platform === 'win32' ? '.cmd' : '';
  return path.join(repoRoot, 'node_modules', '.bin', `${name}${suffix}`);
}

function collectCruiseTargets(): string[] {
  const targets: string[] = [];
  for (const group of ['apps', 'packages']) {
    const base = path.join(repoRoot, group);
    if (!fs.existsSync(base)) continue;
    for (const name of fs.readdirSync(base).sort()) {
      if (name === 'dsh-open-design') continue;
      const srcDir = path.join(base, name, 'src');
      if (fs.existsSync(srcDir) && fs.statSync(srcDir).isDirectory()) {
        targets.push(`${group}/${name}/src`);
      }
    }
  }
  if (fs.existsSync(path.join(repoRoot, 'scripts'))) {
    targets.push('scripts');
  }
  return targets;
}

function runCheck(label: string, bin: string, args: string[]): void {
  const res = spawnSync(bin, args, {
    cwd: repoRoot,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if ((res.status ?? 1) !== 0) {
    console.error(`\n✗ ${label} 失败（exit ${res.status ?? 1}）\n`);
    process.exit(res.status ?? 1);
  }
  console.log(`✓ 通过：${label}`);
}

/**
 * 退役 SQLite 模型的生产防倒流检查：
 * 这 24 张表仅因零迁移兼容性留在 apps/api/prisma/schema.prisma 底部，
 * 任何非测试生产代码禁止再通过 Prisma delegate 读写它们。
 */
function verifyNoRetiredPrismaModels(): void {
  const retiredDelegates = [
    'schemaMeta', 'seed', 'seedClueLink', 'execution', 'submission', 'action',
    'reminderOccurrence', 'reviewEntry', 'publication', 'conversationExportJob',
    'insightReport', 'agentUnit', 'agentRevision', 'agentDeployment', 'deploymentMember',
    'executionRun', 'processRecord', 'executionEvent', 'authorizationGrant',
    'executionQuotaHold', 'executionSchedule', 'outbox', 'skillRun', 'agentRun',
  ];
  const pattern = new RegExp(
    `\\.(${retiredDelegates.join('|')})\\.(findMany|findFirst|findFirstOrThrow|findUnique|findUniqueOrThrow|create|createMany|createManyAndReturn|update|updateMany|upsert|delete|deleteMany|count|aggregate|groupBy)\\b`,
    'g',
  );
  const apiSrc = path.join(repoRoot, 'apps/api/src');
  const hits: Array<{ file: string; line: number; call: string }> = [];

  function walk(dir: string): void {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'test-support') continue;
        walk(full);
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith('.ts') || entry.name.endsWith('.test.ts')) continue;
      const lines = fs.readFileSync(full, 'utf8').split('\n');
      for (let i = 0; i < lines.length; i++) {
        for (const match of lines[i].matchAll(pattern)) {
          hits.push({ file: path.relative(repoRoot, full), line: i + 1, call: match[0] });
        }
      }
    }
  }

  walk(apiSrc);
  if (hits.length > 0) {
    console.error(`\n✗ 检测到 ${hits.length} 处对已退役 Prisma 模型的生产代码引用（禁止回流）：`);
    for (const hit of hits) {
      console.error(`  ${hit.file}:${hit.line} -> ${hit.call}`);
    }
    process.exit(1);
  }
  console.log('✓ 通过：生产代码中无任何已退役 Prisma 模型调用（24 张冻结表 0 引用）\n');
}

console.log('\n代码架构与依赖门禁（verify:architecture）');
runCheck(
  'dependency-cruiser（0 环依赖 / 0 未解析引用 / 0 越界依赖）',
  localBin('depcruise'),
  ['--config', '.dependency-cruiser.cjs', ...collectCruiseTargets()],
);
runCheck(
  'knip（0 不可达死文件）',
  localBin('knip'),
  ['--include', 'files', '--no-config-hints'],
);
verifyNoRetiredPrismaModels();
