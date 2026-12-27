/**
 * 文本行级差异比对工具（纯函数，首尾剥离 + Myers O((M+N)·D) 最短编辑脚本 + 线性空间分治兜底）。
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

const MYERS_TRACE_MAX_D = 1024;

function myersForwardTrace(
  oldLines: readonly string[],
  oldStart: number,
  m: number,
  newLines: readonly string[],
  newStart: number,
  n: number,
  out: DiffLine[],
): boolean {
  const maxD = Math.min(m + n, MYERS_TRACE_MAX_D);
  const v = new Int32Array(2 * maxD + 1);
  const trace: Int32Array[] = [];

  let foundD = -1;
  for (let d = 0; d <= maxD; d++) {
    trace.push(v.slice(maxD - d, maxD + d + 1));
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[maxD + k - 1]! < v[maxD + k + 1]!)) {
        x = v[maxD + k + 1]!;
      } else {
        x = v[maxD + k - 1]! + 1;
      }
      let y = x - k;
      while (x < m && y < n && oldLines[oldStart + x] === newLines[newStart + y]) {
        x++;
        y++;
      }
      v[maxD + k] = x;
      if (x >= m && y >= n) {
        foundD = d;
        break;
      }
    }
    if (foundD >= 0) break;
  }

  if (foundD < 0) return false;

  const rev: DiffLine[] = [];
  let x = m;
  let y = n;
  for (let d = foundD; d > 0; d--) {
    const prev = trace[d]!;
    const k = x - y;
    const prevK =
      k === -d || (k !== d && prev[d + k - 1]! < prev[d + k + 1]!)
        ? k + 1
        : k - 1;
    const prevX = prev[d + prevK]!;
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY) {
      rev.push({
        type: 'unchanged',
        text: oldLines[oldStart + x - 1]!,
        oldLineNumber: oldStart + x,
        newLineNumber: newStart + y,
      });
      x--;
      y--;
    }

    if (x === prevX) {
      rev.push({
        type: 'added',
        text: newLines[newStart + y - 1]!,
        newLineNumber: newStart + y,
      });
      y--;
    } else {
      rev.push({
        type: 'removed',
        text: oldLines[oldStart + x - 1]!,
        oldLineNumber: oldStart + x,
      });
      x--;
    }
  }

  while (x > 0 && y > 0) {
    rev.push({
      type: 'unchanged',
      text: oldLines[oldStart + x - 1]!,
      oldLineNumber: oldStart + x,
      newLineNumber: newStart + y,
    });
    x--;
    y--;
  }

  for (let i = rev.length - 1; i >= 0; i--) out.push(rev[i]!);
  return true;
}

/** Myers 线性空间中段寻找（O(M+N) 空间），供极大编辑距离 D > MYERS_TRACE_MAX_D 兜底。 */
function findMiddleSnake(
  oldLines: readonly string[],
  oldStart: number,
  m: number,
  newLines: readonly string[],
  newStart: number,
  n: number,
): { x: number; y: number; u: number; v: number } {
  const delta = m - n;
  const odd = (delta & 1) !== 0;
  const max = Math.ceil((m + n) / 2);
  const size = 2 * max + 3;
  const offset = max + 1;
  const vf = new Int32Array(size);
  const vb = new Int32Array(size);
  vf[offset + 1] = 0;
  vb[offset + 1] = 0;

  for (let d = 0; d <= max; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && vf[offset + k - 1]! < vf[offset + k + 1]!)
          ? vf[offset + k + 1]!
          : vf[offset + k - 1]! + 1;
      let y = x - k;
      const startX = x;
      const startY = y;
      while (x < m && y < n && oldLines[oldStart + x] === newLines[newStart + y]) {
        x++;
        y++;
      }
      vf[offset + k] = x;
      if (odd && k >= delta - (d - 1) && k <= delta + (d - 1)) {
        const backK = delta - k;
        const bx = m - vb[offset + backK]!;
        if (x >= bx && startX >= 0 && startY >= 0 && x <= m && y <= n) {
          return { x: startX, y: startY, u: x, v: y };
        }
      }
    }

    for (let k = -d; k <= d; k += 2) {
      let c =
        k === -d || (k !== d && vb[offset + k - 1]! < vb[offset + k + 1]!)
          ? vb[offset + k + 1]!
          : vb[offset + k - 1]! + 1;
      let r = c - k;
      const endX = m - c;
      const endY = n - r;
      while (c < m && r < n && oldLines[oldStart + m - 1 - c] === newLines[newStart + n - 1 - r]) {
        c++;
        r++;
      }
      vb[offset + k] = c;
      if (!odd && k >= delta - d && k <= delta + d) {
        const fwdK = delta - k;
        const fx = vf[offset + fwdK]!;
        const startX = m - c;
        const startY = n - r;
        if (fx >= startX && startX >= 0 && startY >= 0 && endX <= m && endY <= n) {
          return { x: startX, y: startY, u: endX, v: endY };
        }
      }
    }
  }

  return { x: 0, y: 0, u: 0, v: 0 };
}

function diffRange(
  oldLines: readonly string[],
  oldStart: number,
  m: number,
  newLines: readonly string[],
  newStart: number,
  n: number,
  out: DiffLine[],
): void {
  let prefix = 0;
  while (prefix < m && prefix < n && oldLines[oldStart + prefix] === newLines[newStart + prefix]) {
    out.push({
      type: 'unchanged',
      text: oldLines[oldStart + prefix]!,
      oldLineNumber: oldStart + prefix + 1,
      newLineNumber: newStart + prefix + 1,
    });
    prefix++;
  }
  oldStart += prefix;
  newStart += prefix;
  m -= prefix;
  n -= prefix;

  let suffix = 0;
  while (
    suffix < m &&
    suffix < n &&
    oldLines[oldStart + m - 1 - suffix] === newLines[newStart + n - 1 - suffix]
  ) {
    suffix++;
  }
  const midM = m - suffix;
  const midN = n - suffix;

  if (midM === 0) {
    for (let j = 0; j < midN; j++) {
      out.push({ type: 'added', text: newLines[newStart + j]!, newLineNumber: newStart + j + 1 });
    }
  } else if (midN === 0) {
    for (let i = 0; i < midM; i++) {
      out.push({ type: 'removed', text: oldLines[oldStart + i]!, oldLineNumber: oldStart + i + 1 });
    }
  } else if (!myersForwardTrace(oldLines, oldStart, midM, newLines, newStart, midN, out)) {
    const snake = findMiddleSnake(oldLines, oldStart, midM, newLines, newStart, midN);
    const validSplit =
      snake.x >= 0 &&
      snake.y >= 0 &&
      snake.x <= snake.u &&
      snake.y <= snake.v &&
      snake.u <= midM &&
      snake.v <= midN &&
      snake.x + snake.y < midM + midN &&
      midM - snake.u + (midN - snake.v) < midM + midN;
    if (!validSplit) {
      for (let i = 0; i < midM; i++) {
        out.push({ type: 'removed', text: oldLines[oldStart + i]!, oldLineNumber: oldStart + i + 1 });
      }
      for (let j = 0; j < midN; j++) {
        out.push({ type: 'added', text: newLines[newStart + j]!, newLineNumber: newStart + j + 1 });
      }
    } else {
      diffRange(oldLines, oldStart, snake.x, newLines, newStart, snake.y, out);
      for (let k = 0; k < snake.u - snake.x; k++) {
        out.push({
          type: 'unchanged',
          text: oldLines[oldStart + snake.x + k]!,
          oldLineNumber: oldStart + snake.x + k + 1,
          newLineNumber: newStart + snake.y + k + 1,
        });
      }
      diffRange(oldLines, oldStart + snake.u, midM - snake.u, newLines, newStart + snake.v, midN - snake.v, out);
    }
  }

  for (let k = 0; k < suffix; k++) {
    out.push({
      type: 'unchanged',
      text: oldLines[oldStart + midM + k]!,
      oldLineNumber: oldStart + midM + k + 1,
      newLineNumber: newStart + midN + k + 1,
    });
  }
}

export function computeTextDiff(oldText: string, newText: string): TextDiffSummary {
  const oldLines = oldText ? oldText.split(/\r?\n/) : [];
  const newLines = newText ? newText.split(/\r?\n/) : [];

  const lines: DiffLine[] = [];
  diffRange(oldLines, 0, oldLines.length, newLines, 0, newLines.length, lines);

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
