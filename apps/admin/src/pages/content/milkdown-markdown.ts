/**
 * Milkdown Crepe Markdown 往返护栏：
 * - 保护正文 [[wikilink]] 与 [[slug|别名]] 不被 remark-stringify 转义为 \[\[...\]\]
 * - 保护任务清单 `- [ ]` / `- [x]` 不被 remark-stringify 转义为 `- \[ \]`
 * - 提供工作流投影期本地相对路径行内反引号保护（豁免下划线/星号转义）
 * - 豁免围栏代码块与行内代码反引号内的原始文本
 */

const FENCE_RE = /^(\s*)(`{3,}|~{3,})/;
const ESCAPED_TASK_ITEM_RE = /^(\s*[-*+]\s+)\\\[([ xX])\\?\](\s+)/;
const INLINE_WORKSPACE_PATH_RE =
  /(?<!\]\()(?<![A-Za-z0-9_/.`])\.\/(?:[A-Za-z0-9_-]|\\[_*]|\/|\.(?=[A-Za-z0-9_*\/-])|(?<=\/)\*\*|\*(?!\*))+/g;

/** 还原 remark-stringify 对任务清单 `- [ ]` / `- [x]` 的反斜杠转义（仅处理行首列表项，调用方已豁免围栏代码块）。 */
export function unescapeTaskListMarker(line: string): string {
  return line.replace(ESCAPED_TASK_ITEM_RE, "$1[$2]$3");
}

function unescapeWikiLinksOutsideInlineCode(line: string): string {
  // 按反引号片段切分（偶数为普通文本，奇数为行内代码）
  const parts = line.split(/(`+[^`]*`+)/g);
  for (let i = 0; i < parts.length; i += 2) {
    parts[i] = parts[i]!.replace(
      /\\\[\\\[([^\]\n]+?)\\\]\\\]|\\\[\\\[([^\]\n]+?)\]\]/g,
      (_m, g1: string | undefined, g2: string | undefined) => `[[${g1 ?? g2 ?? ""}]]`,
    );
  }
  return parts.join("");
}

function wrapWorkspacePathsOutsideInlineCode(line: string): string {
  const parts = line.split(/(`+[^`]*`+)/g);
  for (let i = 0; i < parts.length; i += 2) {
    parts[i] = parts[i]!.replace(
      INLINE_WORKSPACE_PATH_RE,
      (rawPath: string) => `\`${rawPath.replace(/\\([_*])/g, "$1")}\``,
    );
  }
  return parts.join("");
}

function mapNonFencedLines(raw: string, transform: (line: string) => string): string {
  const lf = raw.replace(/\r\n?/g, "\n");
  const lines = lf.split("\n");
  let activeFence: { char: string; len: number } | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const fenceMatch = line.match(FENCE_RE);
    if (fenceMatch) {
      const marker = fenceMatch[2]!;
      const char = marker[0]!;
      if (!activeFence) {
        activeFence = { char, len: marker.length };
      } else if (activeFence.char === char && marker.length >= activeFence.len && line.trim() === marker[0]!.repeat(marker.length)) {
        activeFence = null;
      }
      continue;
    }
    if (!activeFence) {
      lines[i] = transform(line);
    }
  }

  return lines.join("\n").replace(/\n+$/, (m) => (m.length > 0 && lines.some((l) => l.length > 0) ? "\n" : ""));
}

function unescapeMediaFragmentOutsideInlineCode(line: string): string {
  const parts = line.split(/(`+[^`]*`+)/g);
  for (let i = 0; i < parts.length; i += 2) {
    parts[i] = parts[i]!.replace(
      /(!\[[^\]]*\]\([^\s)#]+#)([^\s)]+)(\))/g,
      (_m, prefix: string, fragment: string, suffix: string) =>
        `${prefix}${fragment.replace(/\\&/g, "&")}${suffix}`,
    );
  }
  return parts.join("");
}

function unescapeBareUrlsOutsideInlineCode(line: string): string {
  const parts = line.split(/(`+[^`]*`+)/g);
  for (let i = 0; i < parts.length; i += 2) {
    parts[i] = parts[i]!.replace(
      /\bhttps?\\:\/\/[^\s<>)[\]"']+/g,
      (rawUrl: string) => rawUrl.replace(/\\([:._&~?=/-])/g, "$1"),
    );
  }
  return parts.join("");
}

/** 清理 Milkdown Crepe 导出的 Markdown，保护 [[wikilink]]、任务清单 `- [ ]`、富媒体片段 `&`、裸 URL 与标准换行格式。 */
export function normalizeMilkdownMarkdown(raw: string): string {
  return mapNonFencedLines(raw, (line) =>
    unescapeBareUrlsOutsideInlineCode(
      unescapeMediaFragmentOutsideInlineCode(unescapeWikiLinksOutsideInlineCode(unescapeTaskListMarker(line))),
    ),
  );
}

/**
 * 工作流投影编译期本地路径护栏（方案 §2.2 第 2 条）：
 * 将非围栏、非行内代码中的相对工作区路径（如 `./inputs/raw_data/*.md`）统一包入行内反引号，
 * 并还原其中的 `\_` / `\*` 转义，豁免 Markdown 链接目标与代码块。
 */
export function protectInlineWorkspacePaths(raw: string): string {
  return mapNonFencedLines(raw, wrapWorkspacePathsOutsideInlineCode);
}
