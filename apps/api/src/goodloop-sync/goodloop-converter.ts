/**
 * Goodloop（goodloop.si）文章转换器与替换影响扫描器：
 * - 严格使用 js-yaml CORE_SCHEMA 解析 frontmatter，禁止 gray-matter JS 引擎执行；
 * - 仅保留 title 字段，剥离所有 iwalk 专用元数据；
 * - 代码块与行内代码外部执行三类 [[双链]] 转换与相对图片绝对化；
 * - 替换旧页时扫描仓库内对旧页锚点（#anchor）的跨页引用与 MDX 小组件提示。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import yaml from 'js-yaml';
import {
  articleCurrentPath,
  normalizeLf,
  SITE_ORIGIN,
  type GoodloopReferencedAnchor,
  type GoodloopResolvedWikiLink,
  type GoodloopUnresolvedWikiLink,
} from '@walker/shared';

const FRONTMATTER_BLOCK_RE = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/;
const JS_YAML_UNSAFE_TAG_RE = /!!js\//i;
const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i;
const EXTERNAL_URL_RE = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

export interface ParsedFrontmatter {
  data: Record<string, unknown>;
  body: string;
}

/**
 * 纯 YAML 安全 frontmatter 解析（零代码执行）：
 * 仅接受标准 `---` 围栏，拒绝 `---js` / `!!js/` 等可执行标签。
 */
export function parseSafeYamlFrontmatter(raw: string): ParsedFrontmatter {
  const normalized = normalizeLf(raw).replace(/^\uFEFF/, '');
  if (/^---[ \t]*(?:js|javascript|coffee)\b/i.test(normalized)) {
    throw new Error('unsafe-frontmatter-engine');
  }
  const match = normalized.match(FRONTMATTER_BLOCK_RE);
  if (!match) {
    return { data: {}, body: normalized };
  }
  const yamlBlock = match[1] ?? '';
  if (JS_YAML_UNSAFE_TAG_RE.test(yamlBlock)) {
    throw new Error('unsafe-yaml-tag');
  }
  const parsed = yaml.load(yamlBlock, { schema: yaml.CORE_SCHEMA });
  const data =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  const body = normalized.slice(match[0].length);
  return { data, body };
}

export function extractDocTitle(raw: string, fallback: string): string {
  try {
    const { data, body } = parseSafeYamlFrontmatter(raw);
    if (typeof data.title === 'string' && data.title.trim()) {
      return data.title.trim();
    }
    const h1 = body.match(/^#[ \t]+(.+?)[ \t]*$/m);
    if (h1 && h1[1]?.trim()) {
      return h1[1].trim();
    }
  } catch {
    const h1 = normalizeLf(raw).match(/^#[ \t]+(.+?)[ \t]*$/m);
    if (h1 && h1[1]?.trim()) {
      return h1[1].trim();
    }
  }
  return fallback;
}

/** 检测旧页面是否包含 Docusaurus MDX 自定义组件（import 语句或自定义 JSX 标签） */
export function detectMdxComponents(raw: string, isMdxFile = false): boolean {
  const { body } = (() => {
    try {
      return parseSafeYamlFrontmatter(raw);
    } catch {
      return { body: normalizeLf(raw) };
    }
  })();
  const outsideCode = stripCodeBlocksForScan(body);
  if (/^\s*import\s+.+\s+from\s+['"][^'"]+['"]\s*;?\s*$/m.test(outsideCode)) {
    return true;
  }
  if (/<[A-Z][A-Za-z0-9]*(?:\s|\/?>)/.test(outsideCode)) {
    return true;
  }
  return isMdxFile && /\{\s*\/\*/.test(outsideCode) && /<[A-Z]/.test(outsideCode);
}

function stripCodeBlocksForScan(markdown: string): string {
  const lines = normalizeLf(markdown).split('\n');
  const out: string[] = [];
  let fenceChar = '';
  let fenceLen = 0;
  for (const line of lines) {
    const trimmed = line.trimStart();
    if (!fenceChar) {
      const m = trimmed.match(/^(`{3,}|~{3,})/);
      if (m) {
        fenceChar = m[1]![0]!;
        fenceLen = m[1]!.length;
        continue;
      }
      out.push(line.replace(/`[^`\n]+`/g, ''));
    } else {
      const closeRe = new RegExp(`^${fenceChar}{${fenceLen},}[ \\t]*$`);
      if (closeRe.test(trimmed)) {
        fenceChar = '';
        fenceLen = 0;
      }
    }
  }
  return out.join('\n');
}

function toIwalkAssetUrl(src: string, iwalkOrigin: string): string {
  const trimmed = src.trim();
  if (!trimmed || trimmed.startsWith('#') || EXTERNAL_URL_RE.test(trimmed)) {
    return trimmed;
  }
  const base = iwalkOrigin.replace(/\/+$/, '');
  const stripped = trimmed.replace(/^\.\//, '');
  const withSlash = stripped.startsWith('/') ? stripped : `/${stripped}`;
  return `${base}${withSlash.replace(/ /g, '%20')}`;
}

export interface ConvertArticleInput {
  slug: string;
  rawMarkdown: string;
  iwalkOrigin?: string;
  /** Goodloop 中已有的页面映射：iwalk slug -> goodloop doc id */
  goodloopDocByIwalkSlug: ReadonlyMap<string, string>;
  /** Goodloop 中所有存在的 doc id 集合（含本次目标 doc） */
  goodloopDocIds: ReadonlySet<string>;
  /** iwalk 公开站上公开文章 slug 集合 */
  publicIwalkSlugs: ReadonlySet<string>;
}

export interface ConvertArticleResult {
  title: string;
  markdown: string;
  body: string;
  resolvedWikiLinks: GoodloopResolvedWikiLink[];
  unresolvedWikiLinks: GoodloopUnresolvedWikiLink[];
  expectedSnippet: string | null;
}

/**
 * 将一段非围栏代码块文本按行内代码切片后执行回调，确保反引号内代码不被误改。
 */
function transformOutsideInlineCode(line: string, fn: (segment: string) => string): string {
  let out = '';
  let i = 0;
  let plainStart = 0;

  while (i < line.length) {
    if (line[i] === '`') {
      let tickCount = 1;
      while (i + tickCount < line.length && line[i + tickCount] === '`') tickCount++;
      const ticks = '`'.repeat(tickCount);
      const closeIdx = line.indexOf(ticks, i + tickCount);
      if (closeIdx !== -1) {
        if (i > plainStart) out += fn(line.slice(plainStart, i));
        out += line.slice(i, closeIdx + tickCount);
        i = closeIdx + tickCount;
        plainStart = i;
        continue;
      }
      i += tickCount;
      continue;
    }
    i++;
  }
  if (plainStart < line.length) {
    out += fn(line.slice(plainStart));
  }
  return out;
}

function splitTargetAndAnchor(rawTarget: string): { baseTarget: string; anchor: string } {
  const trimmed = rawTarget.trim();
  const hashIdx = trimmed.indexOf('#');
  if (hashIdx === -1) return { baseTarget: trimmed, anchor: '' };
  return {
    baseTarget: trimmed.slice(0, hashIdx).trim(),
    anchor: trimmed.slice(hashIdx).trim(),
  };
}

function extractPlainSnippetFromBody(body: string, title: string): string | null {
  const stripped = stripCodeBlocksForScan(body);
  const lines = stripped.split('\n');
  for (const rawLine of lines) {
    const cleaned = rawLine
      .replace(/^#{1,6}\s+/, '')
      .replace(/^\s*(?:[-*+]|\d+\.)\s+/, '')
      .replace(/^>\s*/, '')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/[*_~]+/g, '')
      .replace(/\{#[^}]+\}/g, '')
      .replace(/<[^>]+>/g, '')
      .trim();
    if (!cleaned || cleaned === title || cleaned.length < 6) continue;
    if (/^[-|:\s]+$/.test(cleaned)) continue;
    return cleaned.slice(0, 48);
  }
  return null;
}

export function convertIwalkArticleToGoodloop(input: ConvertArticleInput): ConvertArticleResult {
  const iwalkOrigin = (input.iwalkOrigin || SITE_ORIGIN).replace(/\/+$/, '');
  const { data, body } = parseSafeYamlFrontmatter(input.rawMarkdown);
  const h1Match = body.match(/^#[ \t]+(.+?)[ \t]*$/m);
  const title =
    typeof data.title === 'string' && data.title.trim()
      ? data.title.trim()
      : h1Match?.[1]?.trim() || input.slug;

  const resolvedWikiLinks: GoodloopResolvedWikiLink[] = [];
  const unresolvedWikiLinks: GoodloopUnresolvedWikiLink[] = [];

  const transformSegment = (segment: string): string => {
    // 1. Obsidian 图片嵌入 ![[foo.png]] / ![[foo.png|alt]]
    let out = segment.replace(
      /!\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/g,
      (full, rawTarget: string, rawAlt?: string) => {
        const target = rawTarget.trim();
        if (!target || !IMAGE_EXT_RE.test(target)) return full;
        const alt = (rawAlt ?? target).trim();
        return `![${alt}](${toIwalkAssetUrl(target, iwalkOrigin)})`;
      },
    );

    // 2. [[双链]] 三类转换
    out = out.replace(
      /(?<!!)\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/g,
      (full, rawTarget: string, rawLabel?: string) => {
        const { baseTarget, anchor } = splitTargetAndAnchor(rawTarget);
        const label = (rawLabel ?? baseTarget).trim();
        if (!baseTarget || !label) return full;

        const goodloopDoc =
          input.goodloopDocByIwalkSlug.get(baseTarget) ??
          (input.goodloopDocIds.has(baseTarget) ? baseTarget : undefined);
        if (goodloopDoc) {
          const href = `/start/${goodloopDoc}${anchor}`;
          resolvedWikiLinks.push({
            raw: full,
            targetSlug: baseTarget,
            label,
            destination: 'goodloop',
            href,
          });
          return `[${label}](${href})`;
        }

        if (input.publicIwalkSlugs.has(baseTarget)) {
          const href = `${iwalkOrigin}${articleCurrentPath(baseTarget)}${anchor}`;
          resolvedWikiLinks.push({
            raw: full,
            targetSlug: baseTarget,
            label,
            destination: 'iwalk',
            href,
          });
          return `[${label}](${href})`;
        }

        unresolvedWikiLinks.push({
          raw: full,
          targetSlug: baseTarget,
          label,
        });
        return label;
      },
    );

    // 3. Markdown 图片相对路径转 iwalk 完整地址
    out = out.replace(
      /!\[([^\]]*)\]\(\s*(<[^>]+>|[^)\s]+)((?:\s+(?:"[^"]*"|'[^']*'))?)\s*\)/g,
      (_full, alt: string, rawSrc: string, titleSuffix: string) => {
        const unwrapped = rawSrc.startsWith('<') && rawSrc.endsWith('>') ? rawSrc.slice(1, -1) : rawSrc;
        const absUrl = toIwalkAssetUrl(unwrapped, iwalkOrigin);
        return `![${alt}](${absUrl}${titleSuffix ?? ''})`;
      },
    );

    // 4. HTML <img src="..."> 相对路径转 iwalk 完整地址
    out = out.replace(
      /(<img\b[^>]*\bsrc=)(["'])([^"']+)\2/gi,
      (_full, prefix: string, quote: string, src: string) => {
        const absUrl = toIwalkAssetUrl(src, iwalkOrigin);
        return `${prefix}${quote}${absUrl}${quote}`;
      },
    );

    return out;
  };

  const lines = normalizeLf(body).split('\n');
  const convertedLines: string[] = [];
  let fenceChar = '';
  let fenceLen = 0;

  for (const line of lines) {
    const trimmed = line.trimStart();
    if (!fenceChar) {
      const m = trimmed.match(/^(`{3,}|~{3,})/);
      if (m) {
        fenceChar = m[1]![0]!;
        fenceLen = m[1]!.length;
        convertedLines.push(line);
        continue;
      }
      convertedLines.push(transformOutsideInlineCode(line, transformSegment));
    } else {
      convertedLines.push(line);
      const closeRe = new RegExp(`^${fenceChar}{${fenceLen},}[ \\t]*$`);
      if (closeRe.test(trimmed)) {
        fenceChar = '';
        fenceLen = 0;
      }
    }
  }

  const convertedBody = convertedLines.join('\n').replace(/^\n+/, '').trimEnd();
  const frontmatterYaml = yaml.dump({ title }, { lineWidth: -1, noRefs: true }).trimEnd();
  const markdown = convertedBody
    ? `---\n${frontmatterYaml}\n---\n\n${convertedBody}\n`
    : `---\n${frontmatterYaml}\n---\n`;

  return {
    title,
    markdown,
    body: convertedBody,
    resolvedWikiLinks,
    unresolvedWikiLinks,
    expectedSnippet: extractPlainSnippetFromBody(convertedBody, title),
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractExplicitAnchors(markdown: string): Set<string> {
  const anchors = new Set<string>();
  const outsideCode = stripCodeBlocksForScan(markdown);
  for (const match of outsideCode.matchAll(/\{(?:\/\*\s*)?#([A-Za-z0-9_\-\u4e00-\u9fff]+)(?:\s*\*\/)?\}/g)) {
    if (match[1]) anchors.add(`#${match[1]}`);
  }
  return anchors;
}

const SCAN_DIRS = ['docs', 'src', 'content'] as const;
const IGNORE_DIRS = new Set(['node_modules', 'build', '.docusaurus', '.vitepress', 'generated']);
const SCAN_EXT_RE = /\.(?:md|mdx|ts|tsx|txt)$/i;

async function collectScanFiles(repoRoot: string): Promise<string[]> {
  const files: string[] = [];

  const walk = async (relDir: string): Promise<void> => {
    const absDir = path.join(repoRoot, relDir);
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (IGNORE_DIRS.has(entry.name)) continue;
      const rel = path.posix.join(relDir, entry.name);
      if (entry.isDirectory()) {
        await walk(rel);
      } else if (entry.isFile() && SCAN_EXT_RE.test(entry.name)) {
        files.push(rel);
      }
    }
  };

  for (const dir of SCAN_DIRS) {
    await walk(dir);
  }
  return files.sort();
}

/**
 * 扫描 Goodloop 仓库其他页面中指向 targetDoc 锚点（如 /start/first-task#assign）的引用，
 * 替换旧页前提醒操作者，避免静默打断跨页锚点链接。
 */
export async function findReferencedAnchorsInRepo(
  repoRoot: string,
  targetDoc: string,
  newMarkdown: string,
): Promise<GoodloopReferencedAnchor[]> {
  const files = await collectScanFiles(repoRoot);
  const selfPaths = new Set([`docs/${targetDoc}.md`, `docs/${targetDoc}.mdx`]);
  const escapedDoc = escapeRegExp(targetDoc);
  const refRe = new RegExp(
    `(?:(?:https?:\\/\\/[^/\\s)'"]+\\/)?|\\.?\\/)start\\/${escapedDoc}\\/?#([A-Za-z0-9_\\-\\u4e00-\\u9fff]+)`,
    'g',
  );

  const byAnchor = new Map<string, Set<string>>();

  for (const relPath of files) {
    if (selfPaths.has(relPath)) continue;
    let raw: string;
    try {
      raw = await fs.readFile(path.join(repoRoot, relPath), 'utf8');
    } catch {
      continue;
    }
    for (const match of raw.matchAll(refRe)) {
      const id = match[1];
      if (!id) continue;
      const anchor = `#${id}`;
      let set = byAnchor.get(anchor);
      if (!set) {
        set = new Set<string>();
        byAnchor.set(anchor, set);
      }
      set.add(relPath);
    }
  }

  const newAnchors = extractExplicitAnchors(newMarkdown);
  return [...byAnchor.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([anchor, refs]) => ({
      anchor,
      referencedBy: [...refs].sort(),
      presentInNew: newAnchors.has(anchor),
    }));
}
