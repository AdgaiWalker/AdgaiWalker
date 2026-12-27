/**
 * verify-invariants — 仓库工程不变量与 UX 红线的机器校验门禁（取代人工阅读约束文档）。
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { repoRoot } from './lib/paths';

export type InvariantViolation = {
  rule: string;
  file: string;
  detail: string;
};

const BANNED_PACKAGES = new Set([
  'astro',
  'pg',
  'postgres',
  'typeorm',
  'antd',
  'redis',
  'ioredis',
  'bullmq',
]);
const BANNED_PREFIXES = ['@astrojs/', '@ant-design/', '@refinedev/'];

const EXPECTED_MIGRATIONS_COUNT = 27;
const EXPECTED_LATEST_MIGRATION = '20261013230000_article_version_note';
const EXPECTED_MIGRATIONS_SHA256 =
  '57a3005b86cd544dd5247bdddee4d55cf127d8100c7fdb545e180d3477581e63';
const EXPECTED_ACTIVE_MODELS = 21;
const EXPECTED_RETIRED_MODELS = 24;
const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

function walkFiles(
  rootDir: string,
  relDir: string,
  extSet: ReadonlySet<string>,
  options: { skipTests?: boolean; skipGenerated?: boolean } = {},
): string[] {
  const start = path.join(rootDir, relDir);
  if (!fs.existsSync(start)) return [];
  const out: string[] = [];
  const visit = (absDir: string): void => {
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'dist') continue;
      if (options.skipTests && entry.name === 'test-support') continue;
      if (options.skipGenerated && entry.name === 'generated') continue;
      const abs = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        visit(abs);
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name);
      if (!extSet.has(ext)) continue;
      if (options.skipTests && /\.(test|spec)\.(ts|tsx)$/i.test(entry.name)) continue;
      out.push(path.relative(rootDir, abs).split(path.sep).join('/'));
    }
  };
  visit(start);
  return out.sort();
}

function readText(rootDir: string, relPath: string): string {
  return fs.readFileSync(path.join(rootDir, relPath), 'utf8');
}

function checkBannedDependencies(rootDir: string, out: InvariantViolation[]): void {
  const manifests = ['package.json'];
  for (const group of ['apps', 'packages']) {
    const base = path.join(rootDir, group);
    if (!fs.existsSync(base)) continue;
    for (const name of fs.readdirSync(base).sort()) {
      const rel = `${group}/${name}/package.json`;
      if (fs.existsSync(path.join(rootDir, rel))) manifests.push(rel);
    }
  }
  for (const rel of manifests) {
    const pkg = JSON.parse(readText(rootDir, rel)) as Record<string, unknown>;
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      const section = pkg[field];
      if (!section || typeof section !== 'object') continue;
      for (const dep of Object.keys(section as Record<string, unknown>)) {
        if (BANNED_PACKAGES.has(dep) || BANNED_PREFIXES.some((p) => dep.startsWith(p))) {
          out.push({ rule: 'banned-dependencies', file: rel, detail: `禁止依赖 ${dep}` });
        }
      }
    }
  }
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\/|^[ \t]*\/\/.*$/gm, '');
}

function checkSharedPureNoIo(rootDir: string, out: InvariantViolation[]): void {
  const forbidden = /\bfrom\s+['"](?:node:)?(?:fs(?:\/promises)?|child_process|http|https|net|@prisma\/client|react|react-dom)['"]|\bfetch\s*\(/;
  for (const rel of walkFiles(rootDir, 'packages/shared/src', new Set(['.ts']), { skipTests: true })) {
    const src = stripComments(readText(rootDir, rel));
    const match = src.match(forbidden);
    if (match) {
      out.push({ rule: 'shared-pure-no-io', file: rel, detail: `packages/shared 禁止 I/O 或 UI 导入 (${match[0]})` });
    }
  }
}

function checkWebStaticNoFs(rootDir: string, out: InvariantViolation[]): void {
  const forbidden = /\b(?:from|import)\s*\(?\s*['"](?:(?:node:)?(?:fs(?:\/promises)?|child_process)|[^'"]*\/content\/(?:log|versions)\b[^'"]*)['"]/;
  for (const rel of walkFiles(rootDir, 'apps/web/src', new Set(['.ts', '.tsx']), { skipTests: true, skipGenerated: true })) {
    const src = stripComments(readText(rootDir, rel));
    const match = src.match(forbidden);
    if (match) {
      out.push({ rule: 'web-static-no-fs', file: rel, detail: `apps/web 运行时禁止 fs 或直连正文目录 (${match[0]})` });
    }
  }
}

function checkFrontendHttpAndRoutes(rootDir: string, out: InvariantViolation[]): void {
  const rawFetchRe = /\bfetch\s*\(/;
  const hardcodedRouteRe = /(?:\bto|\bnavigate)\s*(?:=|\()\s*["']\/[^"']*["']/;
  for (const app of ['web', 'admin']) {
    for (const sub of ['pages', 'components']) {
      for (const rel of walkFiles(rootDir, `apps/${app}/src/${sub}`, new Set(['.ts', '.tsx']), { skipTests: true })) {
        const src = stripComments(readText(rootDir, rel));
        if (rawFetchRe.test(src)) {
          out.push({ rule: 'frontend-http-facade', file: rel, detail: 'pages/components 禁止裸调 fetch()，须走 api 门面' });
        }
        if (sub === 'pages') {
          const routeHit = src.match(hardcodedRouteRe);
          if (routeHit) {
            out.push({ rule: 'frontend-route-ssot', file: rel, detail: `pages 禁止硬编码路径 (${routeHit[0]})` });
          }
        }
      }
    }
  }
}

function checkViteProxySameOrigin(rootDir: string, out: InvariantViolation[]): void {
  const sharedViteRel = 'scripts/lib/vite-shared.ts';
  if (fs.existsSync(path.join(rootDir, sharedViteRel))) {
    const sharedVite = readText(rootDir, sharedViteRel);
    if (!/changeOrigin:\s*false/.test(sharedVite)) {
      out.push({ rule: 'vite-proxy-same-origin', file: sharedViteRel, detail: 'createApiProxyConfig 必须固定 changeOrigin: false' });
    }
  }
  for (const rel of ['apps/web/vite.config.ts', 'apps/admin/vite.config.ts']) {
    if (!fs.existsSync(path.join(rootDir, rel))) continue;
    if (/changeOrigin:\s*true/.test(readText(rootDir, rel))) {
      out.push({ rule: 'vite-proxy-same-origin', file: rel, detail: 'Vite proxy 禁止设置 changeOrigin: true' });
    }
  }
}

function checkSqliteMigrationsFrozen(rootDir: string, out: InvariantViolation[]): void {
  const migDir = path.join(rootDir, 'apps/api/prisma/migrations');
  if (!fs.existsSync(migDir)) return;
  const dirs = fs.readdirSync(migDir).filter((d) => fs.statSync(path.join(migDir, d)).isDirectory()).sort();
  if (dirs.length !== EXPECTED_MIGRATIONS_COUNT || dirs.at(-1) !== EXPECTED_LATEST_MIGRATION) {
    out.push({
      rule: 'sqlite-migrations-frozen',
      file: 'apps/api/prisma/migrations',
      detail: `期望 ${EXPECTED_MIGRATIONS_COUNT} 条迁移且最新为 ${EXPECTED_LATEST_MIGRATION}，实际 ${dirs.length} (${dirs.at(-1) ?? 'none'})`,
    });
  } else {
    const h = createHash('sha256');
    for (const dir of dirs) {
      const sql = fs.readFileSync(path.join(migDir, dir, 'migration.sql'));
      h.update(`${dir}:${sql.length}:`);
      h.update(sql);
    }
    if (h.digest('hex') !== EXPECTED_MIGRATIONS_SHA256) {
      out.push({
        rule: 'sqlite-migrations-frozen',
        file: 'apps/api/prisma/migrations',
        detail: '既有 27 条 SQLite migration.sql 校验和发生漂移',
      });
    }
  }

  const schemaRel = 'apps/api/prisma/schema.prisma';
  if (fs.existsSync(path.join(rootDir, schemaRel))) {
    const schema = readText(rootDir, schemaRel);
    const marker = '// ========== RETIRED LEGACY MODELS';
    const idx = schema.indexOf(marker);
    if (idx < 0) {
      out.push({ rule: 'sqlite-migrations-frozen', file: schemaRel, detail: '缺少活跃/退役模型分区标记' });
    } else {
      const activeCount = (schema.slice(0, idx).match(/^model\s+\w+\s*\{/gm) ?? []).length;
      const retiredCount = (schema.slice(idx).match(/^model\s+\w+\s*\{/gm) ?? []).length;
      if (activeCount !== EXPECTED_ACTIVE_MODELS || retiredCount !== EXPECTED_RETIRED_MODELS) {
        out.push({
          rule: 'sqlite-migrations-frozen',
          file: schemaRel,
          detail: `模型分区漂移：活跃 ${activeCount}/${EXPECTED_ACTIVE_MODELS}，退役 ${retiredCount}/${EXPECTED_RETIRED_MODELS}`,
        });
      }
    }
  }
}

function checkNoShellInjection(rootDir: string, out: InvariantViolation[]): void {
  const shellRe = /\bexec(?:Sync)?\s*\(|shell\s*:\s*true/;
  for (const app of ['api', 'agent']) {
    for (const rel of walkFiles(rootDir, `apps/${app}/src`, new Set(['.ts']), { skipTests: true })) {
      const hit = stripComments(readText(rootDir, rel)).match(shellRe);
      if (hit) {
        out.push({ rule: 'no-shell-command-injection', file: rel, detail: `禁止 shell 执行 (${hit[0]})，请使用 execFile/spawn + args 数组` });
      }
    }
  }
}

function checkOpsWindowsHygiene(rootDir: string, out: InvariantViolation[]): void {
  const opsDir = path.join(rootDir, 'ops/windows');
  if (fs.existsSync(opsDir)) {
    for (const name of fs.readdirSync(opsDir).sort()) {
      if (!name.endsWith('.ps1')) continue;
      const rel = `ops/windows/${name}`;
      const raw = fs.readFileSync(path.join(rootDir, rel));
      const hasNonAscii = raw.some((byte) => byte > 0x7f);
      const hasBom = raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf;
      if (hasNonAscii && !hasBom) {
        out.push({ rule: 'ops-windows-hygiene', file: rel, detail: '含非 ASCII 字符的 .ps1 必须使用 UTF-8 BOM' });
      }
    }
  }
  const caddyRel = 'ops/windows/Caddyfile';
  if (fs.existsSync(path.join(rootDir, caddyRel))) {
    const caddy = readText(rootDir, caddyRel);
    if (/\bbasic_auth\s+[^\s{]/.test(caddy)) {
      out.push({ rule: 'ops-windows-hygiene', file: caddyRel, detail: 'Caddy basic_auth 仅允许块形式 basic_auth { ... }' });
    }
  }
  try {
    const tracked = execFileSync('git', ['ls-files'], {
      cwd: rootDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).split('\n');
    for (const rel of tracked) {
      if (!rel) continue;
      const base = path.posix.basename(rel);
      if (WINDOWS_RESERVED_RE.test(base)) {
        out.push({ rule: 'ops-windows-hygiene', file: rel, detail: `禁止提交 Windows 保留文件名 (${base})` });
      }
    }
  } catch {
    // 非 Git 临时目录（单元测试夹具）跳过 ls-files 检查
  }
}

function checkUxAndCssTombstones(rootDir: string, out: InvariantViolation[]): void {
  for (const app of ['web', 'admin']) {
    const cssFiles = walkFiles(rootDir, `apps/${app}/src`, new Set(['.css']), { skipGenerated: true });
    const defs = new Set<string>();
    const refs: Array<{ file: string; name: string }> = [];
    for (const rel of cssFiles) {
      const css = readText(rootDir, rel);
      for (const m of css.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) defs.add(m[1]!);
      for (const m of css.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)/g)) refs.push({ file: rel, name: m[1]! });
    }
    for (const ref of refs) {
      if (!defs.has(ref.name)) {
        out.push({ rule: 'ux-css-tombstones', file: ref.file, detail: `未定义 CSS 变量 ${ref.name}` });
      }
    }
  }

  for (const app of ['web', 'admin', 'api', 'agent']) {
    for (const rel of walkFiles(rootDir, `apps/${app}/src`, new Set(['.ts', '.tsx', '.css']), { skipTests: true, skipGenerated: true })) {
      const txt = readText(rootDir, rel);
      if (EMOJI_RE.test(txt)) {
        out.push({ rule: 'ux-css-tombstones', file: rel, detail: '禁止在非测试源码/样式中出现 Emoji' });
      }
      if (app === 'web' || app === 'admin') {
        if (rel.endsWith('.tsx')) {
          for (const match of txt.matchAll(/<form\b[^>]*>/g)) {
            if (!/\bnoValidate\b/.test(match[0])) {
              out.push({ rule: 'ux-css-tombstones', file: rel, detail: '<form> 必须显式设置 noValidate (TB-04)' });
            }
          }
        }
      }
    }
  }

  const quotaRel = 'apps/admin/src/pages/settings/GuestQuotaPanel.tsx';
  if (fs.existsSync(path.join(rootDir, quotaRel))) {
    const quotaSrc = readText(rootDir, quotaRel);
    if (!quotaSrc.includes('id="guest-quota-input"') || !quotaSrc.includes('data-user-dirty')) {
      out.push({ rule: 'ux-css-tombstones', file: quotaRel, detail: '#guest-quota-input 必须保留 data-user-dirty 防轮询覆写 (TB-06)' });
    }
  }
}

const MAX_AGENTS_MD_BYTES = 4096;

const ROOT_BARREL_IMPORT_RE =
  /(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s*|\b(?:vi|jest)\.mock\s*\(\s*)['"]@walker\/shared['"]/;

function checkNoSharedRootBarrel(rootDir: string, out: InvariantViolation[]): void {
  const indexRel = 'packages/shared/src/index.ts';
  if (fs.existsSync(path.join(rootDir, indexRel))) {
    out.push({
      rule: 'no-shared-root-barrel',
      file: indexRel,
      detail: '禁止恢复 @walker/shared 根桶入口，请使用子路径 @walker/shared/*',
    });
  }
  const exts = new Set(['.ts', '.tsx', '.mts', '.cts']);
  for (const dir of ['apps', 'scripts']) {
    for (const rel of walkFiles(rootDir, dir, exts, { skipGenerated: true })) {
      const src = stripComments(readText(rootDir, rel));
      const match = src.match(ROOT_BARREL_IMPORT_RE);
      if (match) {
        out.push({
          rule: 'no-shared-root-barrel',
          file: rel,
          detail: `禁止从 @walker/shared 根桶导入 (${match[0]})，请改为具体子路径 @walker/shared/*`,
        });
      }
    }
  }
}

function checkAgentTextBudget(rootDir: string, out: InvariantViolation[]): void {
  const agentsPath = path.join(rootDir, 'AGENTS.md');
  if (fs.existsSync(agentsPath)) {
    const bytes = fs.statSync(agentsPath).size;
    if (bytes > MAX_AGENTS_MD_BYTES) {
      out.push({
        rule: 'agent-text-budget',
        file: 'AGENTS.md',
        detail: `AGENTS.md (${bytes} B) 超过 ${MAX_AGENTS_MD_BYTES} B 上下文预算；可机械校验的规则必须进入 lint/test`,
      });
    }
  }
  const skillsDir = path.join(rootDir, '.agents/skills');
  if (fs.existsSync(skillsDir)) {
    const entries = fs.readdirSync(skillsDir);
    if (entries.length > 0) {
      out.push({
        rule: 'agent-text-budget',
        file: '.agents/skills',
        detail: `禁止在仓库内堆积 .agents/skills（发现 ${entries.length} 项），避免污染系统提示并挤占工具预算`,
      });
    }
  }
}

export function collectInvariantViolations(rootDir = repoRoot): InvariantViolation[] {
  const out: InvariantViolation[] = [];
  checkBannedDependencies(rootDir, out);
  checkSharedPureNoIo(rootDir, out);
  checkWebStaticNoFs(rootDir, out);
  checkFrontendHttpAndRoutes(rootDir, out);
  checkViteProxySameOrigin(rootDir, out);
  checkSqliteMigrationsFrozen(rootDir, out);
  checkNoShellInjection(rootDir, out);
  checkOpsWindowsHygiene(rootDir, out);
  checkUxAndCssTombstones(rootDir, out);
  checkAgentTextBudget(rootDir, out);
  checkNoSharedRootBarrel(rootDir, out);
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const violations = collectInvariantViolations(repoRoot);
  if (violations.length > 0) {
    console.error(`\n[verify:invariants] FAIL (${violations.length} violations):`);
    for (const v of violations) console.error(`  - [${v.rule}] ${v.file}: ${v.detail}`);
    process.exit(1);
  }
  console.log('[verify:invariants] ALL PASSED (11 invariant suites, 0 violations)');
}
