/**
 * Milkdown Crepe Markdown 往返护栏：
 * - 保护正文 [[wikilink]] 与 [[slug|别名]] 不被 remark-stringify 转义为 \[\[...\]\]
 * - 豁免围栏代码块与行内代码反引号内的原始文本
 */

const FENCE_RE = /^(\s*)(`{3,}|~{3,})/;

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

/** 清理 Milkdown Crepe 导出的 Markdown，保护 [[wikilink]] 与标准换行格式。 */
export function normalizeMilkdownMarkdown(raw: string): string {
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
      lines[i] = unescapeWikiLinksOutsideInlineCode(line);
    }
  }

  return lines.join("\n").replace(/\n+$/, (m) => (m.length > 0 && lines.some((l) => l.length > 0) ? "\n" : ""));
}
