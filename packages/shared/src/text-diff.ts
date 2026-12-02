/**
 * 文本行级差异比对工具（纯函数，LCS + 首尾相同行剥离）。
 */

export type DiffLineType = 'unchanged' | 'added' | 'removed';

export interface DiffLine {
  type: DiffLineType;
  text: string;
  oldLineNumber?: number;
  newLineNumber?: number;
}

export interface TextDiffSummary {
  addedCount: number;
  removedCount: number;
  unchangedCount: number;
  hasChanges: boolean;
  lines: DiffLine[];
}

export function computeTextDiff(oldText: string, newText: string): TextDiffSummary {
  const oldLines = oldText ? oldText.split(/\r?\n/) : [];
  const newLines = newText ? newText.split(/\r?\n/) : [];

  let prefixLen = 0;
  while (prefixLen < oldLines.length && prefixLen < newLines.length && oldLines[prefixLen] === newLines[prefixLen]) {
    prefixLen++;
  }

  let suffixLen = 0;
  while (
    suffixLen < oldLines.length - prefixLen &&
    suffixLen < newLines.length - prefixLen &&
    oldLines[oldLines.length - 1 - suffixLen] === newLines[newLines.length - 1 - suffixLen]
  ) {
    suffixLen++;
  }

  const lines: DiffLine[] = [];
  for (let k = 0; k < prefixLen; k++) {
    lines.push({ type: 'unchanged', text: oldLines[k]!, oldLineNumber: k + 1, newLineNumber: k + 1 });
  }

  const midOld = oldLines.slice(prefixLen, oldLines.length - suffixLen);
  const midNew = newLines.slice(prefixLen, newLines.length - suffixLen);
  const m = midOld.length;
  const n = midNew.length;

  if (m > 0 || n > 0) {
    const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = 0; i < m; i++) {
      for (let j = 0; j < n; j++) {
        dp[i + 1]![j + 1] = midOld[i] === midNew[j]
          ? dp[i]![j]! + 1
          : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
      }
    }
    const midDiff: DiffLine[] = [];
    for (let i = m, j = n; i > 0 || j > 0; ) {
      if (i > 0 && j > 0 && midOld[i - 1] === midNew[j - 1]) {
        midDiff.push({ type: 'unchanged', text: midOld[i - 1]!, oldLineNumber: prefixLen + i, newLineNumber: prefixLen + j });
        i--;
        j--;
      } else if (j > 0 && (i === 0 || dp[i]![j - 1]! >= dp[i - 1]![j]!)) {
        midDiff.push({ type: 'added', text: midNew[j - 1]!, newLineNumber: prefixLen + j });
        j--;
      } else {
        midDiff.push({ type: 'removed', text: midOld[i - 1]!, oldLineNumber: prefixLen + i });
        i--;
      }
    }
    for (let k = midDiff.length - 1; k >= 0; k--) lines.push(midDiff[k]!);
  }

  const oldSuffixStart = oldLines.length - suffixLen;
  const newSuffixStart = newLines.length - suffixLen;
  for (let k = 0; k < suffixLen; k++) {
    lines.push({
      type: 'unchanged',
      text: oldLines[oldSuffixStart + k]!,
      oldLineNumber: oldSuffixStart + k + 1,
      newLineNumber: newSuffixStart + k + 1,
    });
  }

  let addedCount = 0;
  let removedCount = 0;
  let unchangedCount = 0;
  for (const line of lines) {
    if (line.type === 'added') addedCount++;
    else if (line.type === 'removed') removedCount++;
    else unchangedCount++;
  }

  return { addedCount, removedCount, unchangedCount, hasChanges: addedCount > 0 || removedCount > 0, lines };
}
