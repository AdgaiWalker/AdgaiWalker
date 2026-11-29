import fs from 'node:fs';
import path from 'node:path';

/**
 * 对比核心载荷后再决定是否写盘：
 * 内容未变时不重写 JSON 文件，避免 generatedAt 时间戳在每次构建制造无意义 diff。
 */
export function writeJsonIfChanged<T>(
  filePath: string,
  next: T,
  selectComparable: (value: unknown) => unknown,
  opts?: { trailingNewline?: boolean },
): boolean {
  try {
    const existing: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (JSON.stringify(selectComparable(existing)) === JSON.stringify(selectComparable(next))) {
      return false;
    }
  } catch {
    /* 无旧文件或旧文件损坏 → 正常写入 */
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const body = JSON.stringify(next, null, 2) + (opts?.trailingNewline ? '\n' : '');
  fs.writeFileSync(filePath, body);
  return true;
}
