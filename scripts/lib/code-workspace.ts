import fs from 'node:fs';
import path from 'node:path';
import {
  parseCodeFile,
  resolveCodeSpecifier,
  type ResolveContext,
  type WorkspacePackage,
} from '@walker/shared/code-analysis';
import { repoRoot } from './paths';

export const CODE_SOURCE = /\.(ts|tsx|mts|cts)$/i;
/** 环境声明：不是模块图的一环，且必然「无人引用」 */
export const DECLARATION = /\.d\.ts$/i;
/** 测试运行器按命名约定发现（各 vitest.config 的 include 皆为 `src/**\/*.test.ts*`） */
export const TEST_FILE = /\.(test|spec)\.(ts|tsx|mts|cts)$/i;
/** 包根级配置文件：事实来源，不是图面节点 */
const CONFIG_FILE = /\.(ts|mts|cts)$/i;
/** 不参与遍历的目录（构建产物、依赖、临时区） */
const PRUNE_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage', 'tmp', '__pycache__']);

export type WorkspaceDir = { dir: string; manifest: string };

export function toRepoPath(absolute: string): string {
  return path.relative(repoRoot, absolute).split(path.sep).join('/');
}

/** 仓库内全部文件（相对仓库根 POSIX），供解析探测用 */
export function listRepoFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!PRUNE_DIRS.has(entry.name)) walk(absolute);
        continue;
      }
      if (entry.isFile()) out.push(toRepoPath(absolute));
    }
  };
  walk(repoRoot);
  return out;
}

/** 工作区目录：apps/<name> 与 packages/<name>（每次抽取只扫一次目录） */
export function workspaceDirs(): WorkspaceDir[] {
  const out: WorkspaceDir[] = [];
  for (const group of ['apps', 'packages']) {
    const base = path.join(repoRoot, group);
    if (!fs.existsSync(base)) continue;
    for (const name of fs.readdirSync(base).sort()) {
      const dir = path.join(base, name);
      const manifest = path.join(dir, 'package.json');
      if (fs.statSync(dir).isDirectory() && fs.existsSync(manifest)) {
        out.push({ dir: toRepoPath(dir), manifest });
      }
    }
  }
  return out;
}

/** 图面节点所在的目录：apps/<pkg>/src、packages/<pkg>/src、scripts */
export function scanRoots(dirs: readonly WorkspaceDir[] = workspaceDirs()): string[] {
  const roots = dirs
    .map(({ dir }) => `${dir}/src`)
    .filter((dir) => fs.existsSync(path.join(repoRoot, dir)));
  if (fs.existsSync(path.join(repoRoot, 'scripts'))) roots.push('scripts');
  return roots;
}

type Manifest = {
  name?: string;
  main?: string;
  types?: string;
  exports?: Record<string, unknown> | string;
  scripts?: Record<string, string>;
};

function readManifest(file: string): Manifest | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Manifest;
  } catch {
    return null;
  }
}

/** `./dist/index.js` → `packages/shared/src/index.ts`（构建产物路径映射回源码） */
function entryToSource(dir: string, target: string): string | null {
  const clean = target.replace(/^\.\//, '');
  if (!clean.startsWith('dist/')) return null;
  const source = clean
    .replace(/^dist\//, 'src/')
    .replace(/\.(d\.ts|d\.mts|ts|mts|cts|js|mjs|cjs)$/i, '.ts');
  return `${dir}/${source}`;
}

function exportTargets(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (!value || typeof value !== 'object') return [];
  return Object.values(value as Record<string, unknown>).filter(
    (item): item is string => typeof item === 'string',
  );
}

/** 由各包的 package.json 建「包名 → 入口候选」映射 */
export function workspacePackages(dirs: readonly WorkspaceDir[] = workspaceDirs()): Map<string, WorkspacePackage> {
  const map = new Map<string, WorkspacePackage>();
  for (const { dir, manifest: manifestPath } of dirs) {
    const manifest = readManifest(manifestPath);
    if (!manifest?.name) continue;

    const entries: string[] = [];
    const subpaths = new Map<string, string[]>();
    for (const target of [manifest.main, manifest.types]) {
      if (target) {
        const source = entryToSource(dir, target);
        if (source) entries.push(source);
      }
    }
    if (typeof manifest.exports === 'string') {
      const source = entryToSource(dir, manifest.exports);
      if (source) entries.push(source);
    } else if (manifest.exports && typeof manifest.exports === 'object') {
      for (const [key, value] of Object.entries(manifest.exports)) {
        const targets = exportTargets(value)
          .map((target) => entryToSource(dir, target))
          .filter((source): source is string => Boolean(source));
        if (key === '.') {
          entries.push(...targets);
        } else if (targets.length > 0) {
          subpaths.set(key, [...new Set(targets)]);
        }
      }
    }
    if (entries.length === 0) entries.push(`${dir}/src/index.ts`);

    map.set(manifest.name, {
      dir,
      entries: [...new Set(entries)],
      ...(subpaths.size > 0 ? { subpaths } : {}),
    });
  }
  return map;
}

/** 解析上下文：仓库全部文件 + 包映射 */
export function resolveContext(
  files: readonly string[],
  dirs: readonly WorkspaceDir[] = workspaceDirs(),
): ResolveContext {
  return { files: new Set(files), workspacePackages: workspacePackages(dirs) };
}

/**
 * 入口集合（可达性的根）—— 全部来自事实，不含任何人工规则：
 * 1. package.json 的脚本命令里写明的 `*.ts`
 * 2. index.html 的 `<script src>`（vite 应用入口）
 * 3. 包根配置文件里的相对引用
 * 4. 测试文件（命名约定发现）
 */
export function collectEntries(
  allFiles: ReadonlySet<string>,
  context: ResolveContext,
  dirs: readonly WorkspaceDir[] = workspaceDirs(),
): Set<string> {
  const entries = new Set<string>();

  const addIfFile = (candidate: string | null): void => {
    if (candidate && allFiles.has(candidate)) entries.add(candidate);
  };

  const addNamedRefs = (from: string, texts: readonly string[]): void => {
    for (const text of texts) {
      if (allFiles.has(text)) {
        entries.add(text);
        continue;
      }
      addIfFile(resolveCodeSpecifier(text, from, context).target);
    }
  };

  const scriptTokens = /[\w./@-]+\.(?:ts|tsx|mts|cts)\b/g;
  const manifests = [path.join(repoRoot, 'package.json')].concat(dirs.map(({ manifest }) => manifest));
  for (const manifestPath of manifests) {
    const manifest = readManifest(manifestPath);
    const manifestDir = toRepoPath(path.dirname(manifestPath));
    const from = manifestDir ? `${manifestDir}/package.json` : 'package.json';
    for (const command of Object.values(manifest?.scripts ?? {})) {
      for (const match of command.matchAll(scriptTokens)) {
        addNamedRefs(from, [match[0].startsWith('.') ? match[0] : `./${match[0]}`]);
      }
    }
  }

  for (const { dir } of dirs) {
    const htmlPath = path.join(repoRoot, dir, 'index.html');
    if (!fs.existsSync(htmlPath)) continue;
    const html = fs.readFileSync(htmlPath, 'utf8');
    for (const match of html.matchAll(/<script[^>]+src=["']([^"']+)["']/g)) {
      const src = (match[1] ?? '').trim();
      if (!src || /^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith('//')) continue;
      addNamedRefs(`${dir}/index.html`, [`./${src.replace(/^\//, '')}`]);
    }
  }

  for (const { dir } of dirs) {
    for (const name of fs.readdirSync(path.join(repoRoot, dir)).sort()) {
      if (!CONFIG_FILE.test(name)) continue;
      const configPath = `${dir}/${name}`;
      if (!allFiles.has(configPath)) continue;
      const parsed = parseCodeFile(
        fs.readFileSync(path.join(repoRoot, configPath), 'utf8'),
        configPath,
      );
      for (const entry of parsed.imports) {
        addIfFile(resolveCodeSpecifier(entry.specifier, configPath, context).target);
      }
      addNamedRefs(configPath, parsed.pathLikeStrings);
    }
  }

  for (const file of allFiles) if (TEST_FILE.test(file)) entries.add(file);

  return entries;
}
