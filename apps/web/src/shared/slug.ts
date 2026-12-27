/**
 * 安全解码 URL 路径中的文章 slug（纯函数，零重依赖）。
 */
export function safeDecodeSlug(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}
