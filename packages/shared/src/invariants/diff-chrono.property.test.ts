/**
 * Diff 与时间轴排序不变量属性测试（P8, P22）。
 */
import { describe, expect, it } from 'vitest';
import { comparePostsByActivityDesc, type PostChronoItem } from '../entry-content.js';
import { computeTextDiff } from '../text-diff.js';
import { createRng } from './test-helpers.js';

describe('Property-Based Invariants: Text Diff & Chrono Total Order', () => {
  it('P8: computeTextDiff (Myers) 满足精确双向重构、行号单调、最短编辑距离（匹配精确 LCS）及线性空间大编辑兜底', () => {
    const rng = createRng(0x20261226);
    const alphabet = ['A', 'B', 'C', 'D', 'E', 'F'];

    const lcsLength = (a: readonly string[], b: readonly string[]): number => {
      const m = a.length;
      const n = b.length;
      const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
      for (let i = 0; i < m; i += 1) {
        for (let j = 0; j < n; j += 1) {
          dp[i + 1]![j + 1] =
            a[i] === b[j] ? dp[i]![j]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
        }
      }
      return dp[m]![n]!;
    };

    for (let trial = 0; trial < 200; trial += 1) {
      const lenA = rng.int(0, 28);
      const lenB = rng.int(0, 28);
      const oldLines = Array.from({ length: lenA }, () => rng.pick(alphabet));
      const newLines = Array.from({ length: lenB }, () => rng.pick(alphabet));
      const oldText = oldLines.join(rng.bool(0.2) ? '\r\n' : '\n');
      const newText = newLines.join('\n');
      const res = computeTextDiff(oldText, newText);

      const reconstructedOld: string[] = [];
      const reconstructedNew: string[] = [];
      let expectedOldLine = 1;
      let expectedNewLine = 1;
      for (const line of res.lines) {
        if (line.type === 'unchanged') {
          expect(line.oldLineNumber).toBe(expectedOldLine++);
          expect(line.newLineNumber).toBe(expectedNewLine++);
          reconstructedOld.push(line.text);
          reconstructedNew.push(line.text);
        } else if (line.type === 'removed') {
          expect(line.oldLineNumber).toBe(expectedOldLine++);
          expect(line.newLineNumber).toBeUndefined();
          reconstructedOld.push(line.text);
        } else {
          expect(line.newLineNumber).toBe(expectedNewLine++);
          expect(line.oldLineNumber).toBeUndefined();
          reconstructedNew.push(line.text);
        }
      }
      expect(reconstructedOld).toEqual(oldLines);
      expect(reconstructedNew).toEqual(newLines);
      expect(res.hasChanges).toBe(oldLines.join('\n') !== newLines.join('\n'));

      const expectedLcs = lcsLength(oldLines, newLines);
      expect(res.unchangedCount).toBe(expectedLcs);
      expect(res.addedCount + res.removedCount).toBe(lenA + lenB - 2 * expectedLcs);
    }

    const assertExactReconstruction = (oldArr: readonly string[], newArr: readonly string[], expectedUnchanged: number) => {
      const r = computeTextDiff(oldArr.join('\n'), newArr.join('\n'));
      expect(r.unchangedCount).toBe(expectedUnchanged);
      let oi = 1;
      let ni = 1;
      const ro: string[] = [];
      const rn: string[] = [];
      for (const line of r.lines) {
        if (line.type === 'unchanged') {
          expect(line.oldLineNumber).toBe(oi++);
          expect(line.newLineNumber).toBe(ni++);
          ro.push(line.text);
          rn.push(line.text);
        } else if (line.type === 'removed') {
          expect(line.oldLineNumber).toBe(oi++);
          expect(line.newLineNumber).toBeUndefined();
          ro.push(line.text);
        } else {
          expect(line.newLineNumber).toBe(ni++);
          expect(line.oldLineNumber).toBeUndefined();
          rn.push(line.text);
        }
      }
      expect(ro).toEqual(oldArr);
      expect(rn).toEqual(newArr);
    };

    const bigOld = Array.from({ length: 1200 }, (_, i) => (i % 60 === 0 ? `shared-${i}` : `old-${i}`));
    const bigNew = Array.from({ length: 1200 }, (_, i) => (i % 60 === 0 ? `shared-${i}` : `new-${i}`));
    assertExactReconstruction(bigOld, bigNew, 20);

    for (const [m, n] of [
      [512, 511],
      [512, 512],
      [513, 512],
      [513, 513],
      [1500, 3],
      [3, 1500],
      [1500, 4],
      [4, 1500],
    ] as const) {
      const a = Array.from({ length: m }, (_, i) => `a-${i}`);
      const b = Array.from({ length: n }, (_, i) => `b-${i}`);
      assertExactReconstruction(a, b, 0);
    }

    const asymOld = Array.from({ length: 1300 }, (_, i) => (i === 400 ? 'M1' : i === 900 ? 'M2' : `o-${i}`));
    const asymNew = ['n-0', 'M1', 'n-2', 'M2', 'n-4'];
    assertExactReconstruction(asymOld, asymNew, 2);
    assertExactReconstruction(asymNew, asymOld, 2);

    const repOld = ['X', ...Array.from({ length: 12 }, () => 'DUP'), 'Y'];
    const repNew = ['Z', ...Array.from({ length: 12 }, () => 'DUP'), ...Array.from({ length: 1100 }, (_, i) => `ins-${i}`), 'W'];
    assertExactReconstruction(repOld, repNew, 12);
    assertExactReconstruction(repNew, repOld, 12);
  });

  it('P22: comparePostsByActivityDesc 对 300 组同日多系列随机三元组严格满足全序（反自反、反对称、传递性、排列无关与同标题 slug 决胜）', () => {
    const rng = createRng(0x922001);

    // 1) 曾产生 3-环的跨系列同日碰撞样本：如今消除三元环并构成严格全序 a < b < c
    const witnessA: PostChronoItem = { slug: 'a', title: 'Z-title', date: '2026-05-01', series: 'S', seriesOrder: 1 };
    const witnessB: PostChronoItem = { slug: 'b', title: 'A-title', date: '2026-05-01', series: 'S', seriesOrder: 2 };
    const witnessC: PostChronoItem = { slug: 'c', title: 'M-title', date: '2026-05-01', series: '' };
    expect(comparePostsByActivityDesc(witnessA, witnessB)).toBeLessThan(0);
    expect(comparePostsByActivityDesc(witnessB, witnessC)).toBeLessThan(0);
    expect(comparePostsByActivityDesc(witnessA, witnessC)).toBeLessThan(0);

    // 2) 300 组随机同日多系列三元组（含同标题、null/undefined/number seriesOrder、同日时间戳碰撞）
    const days = ['2026-05-01', '2026-05-02'] as const;
    const timestamps = [undefined, '2026-05-01T09:00:00.000Z', '2026-05-01T09:00:00+02:00', '2026-05-02T12:00:00.000Z'] as const;
    const seriesPool = ['', 'S1', 'S2', '系列甲'] as const;
    const orders = [null, undefined, 1, 2, 3, Number.NaN] as const;
    const titles = ['同题文章', '啊前置', '中文标题', 'Z-title', 'A-title'] as const;

    const perms: ReadonlyArray<readonly [number, number, number]> = [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ];

    for (let trial = 0; trial < 300; trial += 1) {
      const triple: [PostChronoItem, PostChronoItem, PostChronoItem] = [0, 1, 2].map((idx) => ({
        slug: `slug-${rng.int(1, 5)}-${idx}`,
        title: rng.pick(titles),
        date: rng.pick(days),
        revisedAt: rng.pick(timestamps),
        series: rng.pick(seriesPool),
        seriesOrder: rng.pick(orders),
      })) as [PostChronoItem, PostChronoItem, PostChronoItem];

      // 反自反 + 反对称
      for (let i = 0; i < 3; i += 1) {
        expect(comparePostsByActivityDesc(triple[i]!, triple[i]!)).toBe(0);
        for (let j = 0; j < 3; j += 1) {
          const ab = comparePostsByActivityDesc(triple[i]!, triple[j]!);
          const ba = comparePostsByActivityDesc(triple[j]!, triple[i]!);
          expect(Math.sign(ab)).toBe(ba === 0 ? 0 : -Math.sign(ba));
        }
      }

      // 传递性（覆盖所有 6 种排列 (x, y, z)）
      for (const [i, j, k] of perms) {
        const xy = comparePostsByActivityDesc(triple[i]!, triple[j]!);
        const yz = comparePostsByActivityDesc(triple[j]!, triple[k]!);
        const xz = comparePostsByActivityDesc(triple[i]!, triple[k]!);
        if (xy <= 0 && yz <= 0) {
          expect(xz).toBeLessThanOrEqual(0);
          if (xy < 0 || yz < 0) expect(xz).toBeLessThan(0);
        }
      }

      // 排列无关性：6 种输入排列 sort 后结果完全一致
      const baseline = [...triple].sort(comparePostsByActivityDesc).map((item) => item.slug);
      for (const [i, j, k] of perms) {
        const sorted = [triple[i]!, triple[j]!, triple[k]!].sort(comparePostsByActivityDesc).map((item) => item.slug);
        expect(sorted).toEqual(baseline);
      }
    }

    // 3) 相同日期、同系列、同序号、相同标题时按 slug 升序决胜
    const sameTitleGroup: PostChronoItem[] = [
      { slug: 'post-c', title: '完全相同标题', date: '2026-08-01', series: 'A', seriesOrder: null },
      { slug: 'post-a', title: '完全相同标题', date: '2026-08-01', series: 'A', seriesOrder: null },
      { slug: 'post-b', title: '完全相同标题', date: '2026-08-01', series: 'A', seriesOrder: null },
    ];
    expect(sameTitleGroup.sort(comparePostsByActivityDesc).map((p) => p.slug)).toEqual(['post-a', 'post-b', 'post-c']);
  });
});
