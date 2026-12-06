/**
 * 单线程力导向模拟（mulberry32 定种子 + forceX/Y/Link/ManyBody/Collide）。
 * 站点图谱规模 < 400 节点，直接逐对 O(N²) 计算耗时 < 0.25ms/帧，无需四叉树与 WebWorker。
 */
import {
  ALPHA_DECAY,
  ALPHA_MIN,
  ALPHA_START,
  ALPHA_TARGET,
  COLLIDE_RADIUS,
  COLLIDE_STRENGTH,
  DEFAULT_CENTER_STRENGTH,
  DEFAULT_LINK_DISTANCE,
  DEFAULT_LINK_STRENGTH,
  DEFAULT_REPEL_STRENGTH,
  MANY_BODY_DISTANCE_MIN,
  VELOCITY_DECAY,
} from './constants';

export type SimNode = {
  id: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  fx: number | null;
  fy: number | null;
  index: number;
};

export type SimLink = { source: SimNode; target: SimNode; bias: number; weight: number };

export function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class ForceSimulation {
  nodes: SimNode[];
  links: SimLink[] = [];
  alpha = ALPHA_START;
  alphaMin = ALPHA_MIN;
  alphaDecay = ALPHA_DECAY;
  alphaTarget = ALPHA_TARGET;
  velocityDecay = VELOCITY_DECAY;
  private readonly seed: number;
  private random: () => number;

  constructor(nodes: SimNode[], rawLinks: ReadonlyArray<[SimNode, SimNode]> = [], seed = 1) {
    this.nodes = nodes;
    this.seed = seed;
    this.random = createRandom(seed);
    this.setData(nodes, rawLinks);
  }

  setData(nodes: SimNode[], rawLinks: ReadonlyArray<[SimNode, SimNode]>): void {
    this.nodes = nodes;
    this.random = createRandom(this.seed);
    const degree = new Array<number>(nodes.length).fill(0);
    for (let i = 0; i < nodes.length; i += 1) nodes[i]!.index = i;
    for (const [source, target] of rawLinks) {
      degree[source.index] = (degree[source.index] ?? 0) + 1;
      degree[target.index] = (degree[target.index] ?? 0) + 1;
    }
    this.links = rawLinks.map(([source, target]) => {
      const sd = degree[source.index] ?? 0;
      const td = degree[target.index] ?? 0;
      const total = sd + td;
      return {
        source,
        target,
        bias: total === 0 ? 0.5 : sd / total,
        weight: 1 / Math.min(sd || 1, td || 1),
      };
    });
  }

  private jiggle(): number {
    return 1e-6 * (this.random() - 0.5);
  }

  tick(): void {
    this.alpha += (this.alphaTarget - this.alpha) * this.alphaDecay;
    const a = this.alpha;
    const nodes = this.nodes;
    const links = this.links;
    const n = nodes.length;

    // forceX + forceY
    const centerK = DEFAULT_CENTER_STRENGTH * a;
    for (let i = 0; i < n; i += 1) {
      const node = nodes[i]!;
      node.vx += -node.x * centerK;
      node.vy += -node.y * centerK;
    }

    // forceLink
    const linkStrengthA = a * DEFAULT_LINK_STRENGTH;
    for (let i = 0; i < links.length; i += 1) {
      const link = links[i]!;
      const { source, target, bias, weight } = link;
      let x = target.x + target.vx - source.x - source.vx || this.jiggle();
      let y = target.y + target.vy - source.y - source.vy || this.jiggle();
      let l = Math.sqrt(x * x + y * y) || 1e-6;
      l = ((l - DEFAULT_LINK_DISTANCE) / l) * (linkStrengthA * weight);
      x *= l;
      y *= l;
      target.vx -= x * bias;
      target.vy -= y * bias;
      const rest = 1 - bias;
      source.vx += x * rest;
      source.vy += y * rest;
    }

    // forceManyBody (exact pairwise with distanceMin clamping)
    const min2 = MANY_BODY_DISTANCE_MIN * MANY_BODY_DISTANCE_MIN;
    const strengthA = -DEFAULT_REPEL_STRENGTH * a;
    for (let i = 0; i < n; i += 1) {
      const ni = nodes[i]!;
      const nix = ni.x;
      const niy = ni.y;
      let nivx = ni.vx;
      let nivy = ni.vy;
      for (let j = i + 1; j < n; j += 1) {
        const nj = nodes[j]!;
        let dx = nj.x - nix;
        let dy = nj.y - niy;
        let l = dx * dx + dy * dy;
        if (dx === 0) { dx = this.jiggle(); l += dx * dx; }
        if (dy === 0) { dy = this.jiggle(); l += dy * dy; }
        if (l < min2) l = Math.sqrt(min2 * l);
        const w = strengthA / l;
        nivx += dx * w;
        nivy += dy * w;
        nj.vx -= dx * w;
        nj.vy -= dy * w;
      }
      ni.vx = nivx;
      ni.vy = nivy;
    }

    // forceCollide
    const r = COLLIDE_RADIUS * 2;
    const r2 = r * r;
    const collideK = COLLIDE_STRENGTH * 0.5;
    for (let i = 0; i < n; i += 1) {
      const ni = nodes[i]!;
      const xi = ni.x + ni.vx;
      const yi = ni.y + ni.vy;
      let nivx = ni.vx;
      let nivy = ni.vy;
      for (let j = i + 1; j < n; j += 1) {
        const nj = nodes[j]!;
        let x = xi - nj.x - nj.vx;
        let y = yi - nj.y - nj.vy;
        let l = x * x + y * y;
        if (l < r2) {
          if (x === 0) { x = this.jiggle(); l += x * x; }
          if (y === 0) { y = this.jiggle(); l += y * y; }
          l = ((r - (l = Math.sqrt(l))) / l) * collideK;
          nivx += x * l;
          nivy += y * l;
          nj.vx -= x * l;
          nj.vy -= y * l;
        }
      }
      ni.vx = nivx;
      ni.vy = nivy;
    }

    // integrate
    const decay = this.velocityDecay;
    for (let i = 0; i < n; i += 1) {
      const node = nodes[i]!;
      if (node.fx === null) node.x += (node.vx *= decay);
      else { node.x = node.fx; node.vx = 0; }
      if (node.fy === null) node.y += (node.vy *= decay);
      else { node.y = node.fy; node.vy = 0; }
    }
  }
}
