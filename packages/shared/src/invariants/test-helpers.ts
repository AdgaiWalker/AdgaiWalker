/**
 * 确定性 PRNG 与二进制测试夹具（供 invariants/*.property.test.ts 共用，零 Node I/O）。
 */
export function createRng(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min: number, max: number) => Math.floor(next() * (max - min + 1)) + min,
    bool: (p = 0.5) => next() < p,
    pick: <T>(arr: readonly T[]): T => arr[Math.floor(next() * arr.length)]!,
  };
}

export function makeIsoBox(type: string, payloadLen: number): Uint8Array {
  const total = 8 + payloadLen;
  const buf = new Uint8Array(total);
  new DataView(buf.buffer).setUint32(0, total, false);
  for (let i = 0; i < 4; i += 1) buf[4 + i] = type.charCodeAt(i);
  return buf;
}

export function concatUint8(...parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}
