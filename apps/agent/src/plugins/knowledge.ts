/**
 * knowledge 插件 — 公开上下文只读与 API 同源的已核验公开快照（fail-closed）；
 * 私有开发读取须显式给 contentPath（content.json），两者不混用。
 * 磁盘装载与哈希/撤销校验位于 `./knowledge-loader.js`。
 */
import fs from 'node:fs';
import path from 'node:path';
import { Context, Service } from '@deepseek-ai/cordis';
import {
  buildKnowledgeGraph,
  findGraphNode,
  graphNeighbors,
  noteNodeId,
  type GraphNode,
  type KnowledgeGraph,
} from '@walker/shared';
import type { KnowledgeEntry, MethodologyGroup, SearchHit } from '../types.js';
import {
  readDenyState,
  readPrivateDevEntries,
  readPublicSnapshotEntries,
  type DenyState,
} from './knowledge-loader.js';

export interface KnowledgeConfig {
  /** 私有开发读取：content.json 路径（相对 cwd 或绝对）。显式给出即走开发模式，不应用公开撤销集合。 */
  contentPath?: string;
  /** 公开上下文：已核验公开快照目录（含 active.json / snapshots/ / deny.json）。与 API 同源。 */
  snapshotDir?: string;
  /** 经 ctx.plugin 挂载时是否自动监听磁盘变更并热刷新索引（默认 true）。 */
  watch?: boolean;
  /** 磁盘变更防抖毫秒数（默认 60ms，合并原子写入/重命名抖动）。 */
  watchDebounceMs?: number;
}

export interface KnowledgeVersion {
  collectionHash: string | null;
  revision: number;
  count: number;
}

export interface KnowledgeUpdatedEvent {
  collectionHash: string | null;
  count: number;
  revision: number;
}

export interface KnowledgeReloadFailedEvent {
  reason: string;
}

const DEFAULT_WATCH_DEBOUNCE_MS = 60;
const DEFAULT_SEARCH_LIMIT = 10;
const SEARCH_SCORE_TITLE = 3;
const SEARCH_SCORE_TAG = 2;
const SEARCH_SCORE_SUMMARY = 1;
const METHODOLOGY_MAX_TITLES = 8;

/** 机器面邻居节点：不可引用时只回存在性与位置，不回摘要（PRD-KNOWLEDGE-GRAPH §5.3） */
export type NeighborNode = {
  id: string;
  kind: GraphNode['kind'];
  slug: string;
  title: string;
  /** aiUsePolicy.citable；false 时 summary 一律缺席 */
  citable: boolean;
  summary?: string;
};

export type NeighborsResult = {
  center: NeighborNode;
  depth: number;
  nodes: NeighborNode[];
  edges: Array<{ source: string; target: string; kind: string }>;
};

export class KnowledgeService extends Service {
  static readonly provide = 'knowledge';

  private entries: KnowledgeEntry[] = [];
  /** 互引结构：与 web/API 共用 shared 的同一个建图纯函数 */
  private graph!: KnowledgeGraph;
  /** 公开快照目录（仅快照模式存在）；撤销集合从这里逐问读取 */
  private readonly snapshotDir: string | null = null;
  private readonly contentPath: string | null = null;
  private readonly watchEnabled: boolean;
  private readonly watchDebounceMs: number;
  private collectionHash: string | null = null;
  private fingerprint = '';
  private revision = 0;

  private loadState(): { entries: KnowledgeEntry[]; graph: KnowledgeGraph; collectionHash: string | null; fingerprint: string } {
    const loaded = this.contentPath
      ? readPrivateDevEntries(this.contentPath)
      : readPublicSnapshotEntries(this.snapshotDir!);
    if (loaded.entries.length === 0) throw new Error('knowledge: 可读条目为 0，拒绝空索引启动');

    const graph = buildKnowledgeGraph({
      items: loaded.entries.map((entry) => ({
        slug: entry.slug,
        title: entry.title,
        date: '',
        type: entry.form ?? '',
        domain: entry.domain ?? '',
        tags: entry.tags,
        summary: entry.summary,
        body: entry.body,
      })),
      now: new Date().toISOString(),
    });
    return { ...loaded, graph };
  }

  private denied(state: DenyState, slug: string): boolean {
    return state === 'deny-all' || state.has(slug);
  }

  constructor(ctx: Context, config: KnowledgeConfig) {
    super(ctx, 'knowledge');
    if (config.contentPath) {
      this.contentPath = path.resolve(config.contentPath);
    } else if (config.snapshotDir) {
      this.snapshotDir = path.resolve(config.snapshotDir);
    } else {
      throw new Error('knowledge: 缺少内容来源（contentPath 或 snapshotDir）');
    }
    this.watchEnabled = config.watch ?? true;
    this.watchDebounceMs = Math.max(0, config.watchDebounceMs ?? DEFAULT_WATCH_DEBOUNCE_MS);

    const initial = this.loadState();
    this.entries = initial.entries;
    this.graph = initial.graph;
    this.collectionHash = initial.collectionHash;
    this.fingerprint = initial.fingerprint;
    this.revision = 1;
  }

  /** Cordis 插件激活钩子：用 ctx.effect 托管文件监听，Fiber 卸载时句柄与定时器自动归零。 */
  [Service.init](): void {
    if (!this.watchEnabled) return;
    const watchDir = this.snapshotDir ?? path.dirname(this.contentPath!);
    const targetName = this.snapshotDir ? 'active.json' : path.basename(this.contentPath!);
    const watchBase = path.basename(watchDir);

    this.ctx.effect(() => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let closed = false;
      const scheduleReload = () => {
        if (closed) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = undefined;
          if (!closed) this.reload();
        }, this.watchDebounceMs);
        timer.unref?.();
      };
      const watcher = fs.watch(watchDir, (_eventType, filename) => {
        if (closed) return;
        const name = filename ? filename.toString() : '';
        if (name && name !== targetName && name !== watchBase) return;
        scheduleReload();
      });
      watcher.on('error', (err) => {
        if (!closed) this.ctx.emit('knowledge/reload-failed', { reason: err.message });
      });
      // 闭合 constructor 读取与 fs.watch(FSEvents) 绑定之间的启动窗口竞态；无变更时指纹 O(1) 跳过
      scheduleReload();
      return () => {
        closed = true;
        if (timer) clearTimeout(timer);
        watcher.close();
      };
    }, 'knowledge:watch');
  }

  get version(): KnowledgeVersion {
    return { collectionHash: this.collectionHash, revision: this.revision, count: this.entries.length };
  }

  /** 按需或响应磁盘变更重新加载索引；校验失败保留旧基线（fail-safe retention）。 */
  reload(): boolean {
    try {
      const next = this.loadState();
      if (next.fingerprint === this.fingerprint) return false;
      this.entries = next.entries;
      this.graph = next.graph;
      this.collectionHash = next.collectionHash;
      this.fingerprint = next.fingerprint;
      this.revision += 1;
      this.ctx.emit('knowledge/updated', {
        collectionHash: this.collectionHash,
        count: this.entries.length,
        revision: this.revision,
      });
      return true;
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      this.ctx.emit('knowledge/reload-failed', { reason });
      return false;
    }
  }

  /**
   * 沿正文互引结构导航（MCP `neighbors`）。
   * 只回存在性与位置 + citable 摘要；slug 不在机器可读范围时返回 null。
   */
  neighbors(slug: string, depth = 1): NeighborsResult | null {
    const denyState = readDenyState(this.snapshotDir);
    if (this.denied(denyState, slug)) return null;
    const center = findGraphNode(this.graph, noteNodeId(slug));
    if (!center) return null;
    const hood = graphNeighbors(this.graph, center.id, depth);
    const bySlug = new Map(this.entries.map((entry) => [entry.slug, entry]));

    const toNode = (node: GraphNode): NeighborNode => {
      const entry = node.kind === 'note' ? bySlug.get(node.slug) : undefined;
      const citable = entry?.citable === true && !this.denied(denyState, node.kind === 'note' ? node.slug : '');
      const title =
        node.kind === 'note'
          ? node.title
          : node.kind === 'tag'
            ? `#${node.tag}`
            : node.kind === 'ghost'
              ? node.slug
              : node.path.split('/').pop() ?? node.path;
      return {
        id: node.id,
        kind: node.kind,
        slug: node.kind === 'note' || node.kind === 'ghost' ? node.slug : '',
        title,
        citable,
        ...(citable && entry?.summary ? { summary: entry.summary } : {}),
      };
    };

    return {
      center: toNode(center),
      depth: hood.depth,
      nodes: hood.nodes.map(toNode),
      edges: hood.edges.map((edge) => ({
        source: edge.source,
        target: edge.target,
        kind: edge.kind,
      })),
    };
  }

  /** 检索：只推 citable=true；命中理由随行（诚实出处） */
  search(query: string, limit = DEFAULT_SEARCH_LIMIT): SearchHit[] {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const denyState = readDenyState(this.snapshotDir);
    const scored = this.entries
      .filter((e) => e.citable && !this.denied(denyState, e.slug))
      .map((e) => {
        const title = e.title.toLowerCase();
        const summary = e.summary.toLowerCase();
        const tags = e.tags.map((t) => t.toLowerCase());
        let score = 0;
        const reasons: string[] = [];
        if (title.includes(q)) {
          score += SEARCH_SCORE_TITLE;
          reasons.push('标题命中');
        }
        if (tags.some((t) => t.includes(q) || q.includes(t))) {
          score += SEARCH_SCORE_TAG;
          reasons.push('标签命中');
        }
        if (summary.includes(q)) {
          score += SEARCH_SCORE_SUMMARY;
          reasons.push('摘要命中');
        }
        return { e, score, why: reasons.join('、') || '弱相关' };
      })
      .filter((s) => s.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
    return scored.map(({ e, why }) => ({ slug: e.slug, title: e.title, summary: e.summary, tags: e.tags, why }));
  }

  /** 精读：仅 readable 条目；不存在、不可读或已撤销返回 null */
  get(slug: string): KnowledgeEntry | null {
    if (this.denied(readDenyState(this.snapshotDir), slug)) return null;
    const hit = this.entries.find((e) => e.slug === slug);
    return hit && hit.readable ? hit : null;
  }

  /** 方法论聚合：citable 条目按 domain 分组（站主判断的领域地图） */
  methodology(domain?: string): MethodologyGroup[] {
    const denyState = readDenyState(this.snapshotDir);
    const pool = this.entries.filter((e) => e.citable && !this.denied(denyState, e.slug) && (!domain || e.domain === domain));
    const groups = new Map<string, MethodologyGroup>();
    for (const e of pool) {
      const key = e.domain ?? '未分类';
      const g = groups.get(key) ?? { domain: key, count: 0, intents: [], titles: [] };
      g.count += 1;
      if (e.intent && !g.intents.includes(e.intent)) g.intents.push(e.intent);
      if (g.titles.length < METHODOLOGY_MAX_TITLES) g.titles.push(e.title);
      groups.set(key, g);
    }
    return [...groups.values()].sort((a, b) => b.count - a.count);
  }

  /** citable 清单（MCP 暴露面） */
  citableList(): Array<{ slug: string; title: string; domain?: string }> {
    const denyState = readDenyState(this.snapshotDir);
    return this.entries.filter((e) => e.citable && !this.denied(denyState, e.slug)).map(({ slug, title, domain }) => ({ slug, title, domain }));
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    knowledge: KnowledgeService;
  }
  interface Events {
    'knowledge/updated'(event: KnowledgeUpdatedEvent): void;
    'knowledge/reload-failed'(event: KnowledgeReloadFailedEvent): void;
  }
}
